import { availableParallelism } from 'node:os';
import { ref, type LiveRef } from '#/_base/di/instantiation';
import { ILogService } from '#/_base/log/log';
import { IAgentGoalService } from '#/agent/goal/goal';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentTaskService } from '#/agent/task/task';
import {
  attachForegroundSteerDetach,
  resolveForegroundAutoDetachTimeoutMs,
  resolveForegroundCallerPolicy,
} from '#/agent/task/foregroundPolicy';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentPermissionPolicyService } from '#/agent/permissionPolicy/permissionPolicy';
import { IAgentPermissionRulesService } from '#/agent/permissionRules/permissionRules';
import { IAgentPlanService } from '#/features/plan/plan';
import { ILocalHeavyTaskService, type LocalHeavyTaskReason } from '#/app/localHeavyTasks/localHeavyTasks';
import type { RuntimeLease } from '#/runtime/runtime';
import { QueuedBashProcess } from './queuedBashProcess';
import { LOOP_CONTROL_SECTION, type LoopControl } from '#/agent/loop/configSection';
import { resolveAgentTaskConfig } from '#/agent/task/configSection';
import { IConfigService } from '#/app/config/config';
import { IFlagService } from '#/app/flag/flag';
import { TASK_WAIT_FLAG_ID } from '#/agent/tools/task/task-wait/flag';
import type { HostEnvironmentInfo } from '#/os/interface/hostEnvironment';
import type { IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { IAgentRuntimeService, inspectAgentRuntime, inspectAgentWorkspaceRoots } from '#/agent/runtimeBinding/agentRuntime';
import { RuntimeWorkspaceView, runtimeShellPathBridge } from '#/runtime/runtimeWorkspaceView';
import { acquireToolRuntime, prepareToolRuntime, resolveSshToolTarget, tagSshResult, toolApprovalRule, hostToolParameters } from '#/agent/tools/os/sshToolTarget';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { getShellPathBridge } from '@kiki/kaos/exec-env';
import { sliceUtf16 } from '#/_base/text/utf16';
import {
  DEFAULT_TOOL_RESULT_MAX_CHARS,
  ToolAccesses,
  type ExecutableToolResult,
  type ExecutableToolContext,
  type RunnableToolExecution,
  type ToolExecution,
  type ToolUpdate,
} from '#/tool/toolContract';
import {
  type ToolOutputAccumulatorResult,
  ToolOutputAccumulator,
} from '#/tool/output-accumulator';
import { registerAgentToolService } from '#/agent/toolRegistry/toolContribution';
import { matchesBashRuleSubject } from '#/tool/bash-rule-match';
import { renderPrompt } from '@kiki/agent-profiles/renderPrompt';
import { abortable, userCancellationReason } from '#/_base/utils/abort';
import bashDescriptionTemplate from './bash.md?raw';
import { ProcessTask } from './process-task';
import { bashFileToolHint } from './bashFileToolHints';
import { isConcurrencySafeBash } from './bashConcurrency';
import {
  type BashInput,
  BashInputSchema,
  DEFAULT_BACKGROUND_TIMEOUT_S,
  DEFAULT_TIMEOUT_S,
  IBashTool,
  MAX_BACKGROUND_TIMEOUT_S,
  MAX_TIMEOUT_S,
} from './bash';

const MS_PER_SECOND = 1000;
export const BASH_SPAWN_HANDSHAKE_TIMEOUT_MS = 30_000;

const SHELL_TIMEOUT_VARS = {
  DEFAULT_TIMEOUT_S,
  DEFAULT_BACKGROUND_TIMEOUT_S,
  MAX_TIMEOUT_S,
  MAX_BACKGROUND_TIMEOUT_S,
};

function timeoutCapS(isBackground: boolean): number {
  return isBackground ? MAX_BACKGROUND_TIMEOUT_S : MAX_TIMEOUT_S;
}

function timeoutClampNote(args: BashInput): string | undefined {
  if (args.timeout === undefined) return undefined;
  const isBackground = args.run_in_background === true;
  if (isBackground && args.disable_timeout === true) return undefined;
  const cap = timeoutCapS(isBackground);
  if (args.timeout <= cap) return undefined;
  return `<system>timeout ${String(args.timeout)} is above the ${String(cap)}-second limit for a ${isBackground ? 'background' : 'foreground'} command, so ${String(cap)} seconds was used.</system>`;
}

function normalizeTimeoutMs(timeout: number | undefined, isBackground: boolean): number {
  const defaultSeconds = isBackground ? DEFAULT_BACKGROUND_TIMEOUT_S : DEFAULT_TIMEOUT_S;
  const value = timeout ?? defaultSeconds;
  return Math.min(value, timeoutCapS(isBackground)) * MS_PER_SECOND;
}

async function disposeProcess(proc: IHostProcess): Promise<void> {
  try {
    await proc.dispose();
  } catch {
  }
}

function renderBashDescription(shellName: string): string {
  return renderPrompt(bashDescriptionTemplate, { ...SHELL_TIMEOUT_VARS, SHELL_NAME: shellName });
}

function withoutBackgroundDescription(description: string): string {
  return `${withoutAutoBackgroundOnTimeout(description)
    .replace(/Use `run_in_background=true`.*?`TaskStop`\. /, '')}\nBackground execution is disabled for this agent; omit run_in_background.`;
}

function withoutAutoBackgroundOnTimeout(description: string): string {
  return description.replace('may move to background on timeout', 'are killed on timeout');
}

const MAX_CONCURRENT_LOCAL_FOREGROUND_BASH = Math.max(4, Math.min(6, Math.floor(availableParallelism() / 3)));
let activeLocalForegroundBash = 0;
const localForegroundBashWaitQueue: Array<() => void> = [];
const localForegroundSlotWakes = new Set<() => void>();

function tryLocalForegroundBashSlot(): (() => void) | undefined {
  if (activeLocalForegroundBash >= MAX_CONCURRENT_LOCAL_FOREGROUND_BASH) return undefined;
  activeLocalForegroundBash++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseLocalForegroundBashCount();
  };
}

function releaseLocalForegroundBashCount(): void {
  const next = localForegroundBashWaitQueue.shift();
  if (next !== undefined) {
    next();
  } else {
    activeLocalForegroundBash = Math.max(0, activeLocalForegroundBash - 1);
    for (const wake of localForegroundSlotWakes) wake();
  }
}

type LocalForegroundBashSlotResult =
  | { readonly kind: 'acquired'; readonly release: () => void }
  | { readonly kind: 'aborted' }
  | { readonly kind: 'timed_out' };

async function acquireLocalForegroundBashSlot(
  signal: AbortSignal,
  timeoutMs?: number,
): Promise<LocalForegroundBashSlotResult> {
  if (signal.aborted) return { kind: 'aborted' };
  if (activeLocalForegroundBash >= MAX_CONCURRENT_LOCAL_FOREGROUND_BASH) {
    const outcome = await new Promise<'acquired' | 'aborted' | 'timed_out'>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      };
      const onWake = (): void => {
        cleanup();
        resolve('acquired');
      };
      const onAbort = (): void => {
        cleanup();
        const idx = localForegroundBashWaitQueue.indexOf(onWake);
        if (idx !== -1) localForegroundBashWaitQueue.splice(idx, 1);
        resolve('aborted');
      };
      const onTimeout = (): void => {
        cleanup();
        const idx = localForegroundBashWaitQueue.indexOf(onWake);
        if (idx !== -1) localForegroundBashWaitQueue.splice(idx, 1);
        resolve('timed_out');
      };
      localForegroundBashWaitQueue.push(onWake);
      signal.addEventListener('abort', onAbort, { once: true });
      if (timeoutMs !== undefined && timeoutMs > 0) {
        timer = setTimeout(onTimeout, timeoutMs);
        timer.unref?.();
      }
    });
    if (outcome !== 'acquired') return { kind: outcome };
    if (signal.aborted) {
      releaseLocalForegroundBashCount();
      return { kind: 'aborted' };
    }
  } else {
    activeLocalForegroundBash += 1;
  }
  let released = false;
  return {
    kind: 'acquired',
    release: (): void => {
      if (released) return;
      released = true;
      releaseLocalForegroundBashCount();
    },
  };
}

export class BashTool implements IBashTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'Bash' as const;
  readonly foregroundPolicy = 'detachable_task' as const;
  get parameters(): Record<string, unknown> {
    return hostToolParameters(BashInputSchema, this.runtime.nativeSshEnabled?.() === true);
  }

  constructor(
    @IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
    @ISessionContext private readonly ctx: ISessionContext,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @IAgentTaskService private readonly tasks: IAgentTaskService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @IConfigService private readonly config: IConfigService,
    @IFlagService private readonly flags: IFlagService,
    @IAgentPermissionModeService private readonly permissionMode: IAgentPermissionModeService,
    @ref(IAgentScopeContext) private readonly scope?: LiveRef<IAgentScopeContext>,
    @ref(IAgentGoalService) private readonly goals?: LiveRef<IAgentGoalService>,
    @ref(ILogService) private readonly log?: LiveRef<ILogService>,
    @ref(ILocalHeavyTaskService) private readonly heavyTasks?: LiveRef<ILocalHeavyTaskService>,
    @ref(IAgentPermissionRulesService) private readonly permissionRules?: LiveRef<IAgentPermissionRulesService>,
    @ref(IAgentPlanService) private readonly plan?: LiveRef<IAgentPlanService>,
    @ref(IAgentPermissionPolicyService) private readonly permissionPolicy?: LiveRef<IAgentPermissionPolicyService>,
  ) {}

  private allowBackground(): boolean {
    return resolveForegroundCallerPolicy({
      scope: this.scope?.current,
      goals: this.goals?.current,
      toolPolicy: this.toolPolicy,
    }).canRunInBackground;
  }

  private autoBackgroundOnTimeout(): boolean {
    return resolveAgentTaskConfig(this.config)?.bashAutoBackgroundOnTimeout ?? true;
  }

  private skipUnstartedToolsOnInputEnabled(): boolean {
    return this.config.get<LoopControl>(LOOP_CONTROL_SECTION)?.skipUnstartedToolsOnInput === true;
  }

  private detachTimeoutMs(): number {
    const configuredS = resolveAgentTaskConfig(this.config)?.bashTaskTimeoutS;
    if (configuredS === undefined) return DEFAULT_BACKGROUND_TIMEOUT_S * MS_PER_SECOND;
    return configuredS * MS_PER_SECOND;
  }

  get description(): string {
    const base = renderBashDescription(inspectAgentRuntime(this.runtime).environment.shellName);
    const renderedDescription = this.runtime.nativeSshEnabled?.() === true
      ? `${base}\nFor SSH Windows hosts, this tool executes PowerShell with native Windows paths, not Bash. Use PowerShell syntax (Get-ChildItem, $env:NAME; which and && may be unavailable). Results identify the remote platform and shell.`
      : base;
    if (!this.allowBackground()) return withoutBackgroundDescription(renderedDescription);
    const description = this.autoBackgroundOnTimeout()
      ? renderedDescription
      : withoutAutoBackgroundOnTimeout(renderedDescription);
    return this.flags.enabled(TASK_WAIT_FLAG_ID) && this.toolPolicy.isToolActive('TaskWait')
      ? description
      : `${description}\nNo blocking task-wait tool is available to this agent. Keep finite delivery dependencies in bounded foreground calls when possible. TaskOutput does not wait; do not poll it to keep a turn open or claim a detached dependency completed. Use automatic completion notifications when available, and report a remaining dependency honestly if no supported completion path exists.`;
  }

  async resolveExecution(args: BashInput): Promise<ToolExecution> {
    const target = resolveSshToolTarget(args.host, args.cwd);
    const input = { ...args, host: target.host, cwd: target.path };
    const runtime = await prepareToolRuntime(this.runtime, target.host);
    let cwd: string;
    try {
      const view = new RuntimeWorkspaceView(runtime, inspectAgentWorkspaceRoots(this.runtime, this.workspaceCtx));
      cwd = runtime.path.resolve(view.workDir, runtimeShellPathBridge(runtime).fromShellPath(target.path ?? view.workDir));
    } catch (error) {
      return { isError: true, output: error instanceof Error ? error.message : String(error) };
    }
    const shellContext = { runtimeId: runtime.identity.runtimeId, cwd, pathClass: runtime.environment.pathClass };
    const preview = args.command.length > 50 ? `${sliceUtf16(args.command, 0, 50)}…` : args.command;
    const execution: RunnableToolExecution = {
      accesses: runtime.environment.shellName === 'bash' && isConcurrencySafeBash(args.command)
        ? ToolAccesses.readAll() : ToolAccesses.all(),
      description: args.run_in_background
        ? `Starting background: ${preview}`
        : `Running: ${preview}`,
      display: {
        kind: 'command',
        command: args.command,
        cwd: runtime.identity.runtimeId.startsWith('ssh:') ? `ssh://${runtime.identity.runtimeId.slice(4)}${cwd}` : cwd,
        description: args.description,
        language: 'bash',
      },
      approvalRule: toolApprovalRule(this.name, args.command, runtime, target.host),
      sessionApprovalRule: JSON.stringify(['Bash', shellContext.runtimeId, cwd, args.command]),
      revalidatePermissionOnDeferredStart: runtime.identity.runtimeId === 'local' && input.lifetime !== 'service',
      shellContext,
      matchesRule: (ruleArgs, mode = 'all') => matchesBashRuleSubject(ruleArgs, args.command, mode),
      execute: async (context) => {
        const { signal, steerSignal, skipUnstartedToolsOnInput, onUpdate, onForegroundTaskStart, callerKind, foregroundStartedAt } = context;
        const scheduler = this.heavyTasks?.current;
        const reason = runtime.identity.runtimeId === 'local' && input.lifetime !== 'service'
          ? scheduler?.classify(runtime.identity.workspaceId, input.command, input.heavy === true)
          : undefined;
        const result = scheduler !== undefined && reason !== undefined
          ? await this.runHeavy(input, context, scheduler, reason, runtime.identity.workspaceId, execution)
          : await this.execution(input, signal, steerSignal, onUpdate, onForegroundTaskStart, callerKind, foregroundStartedAt, skipUnstartedToolsOnInput);
        const enabled = resolveAgentTaskConfig(this.config)?.bashFileToolHints === true;
        const hint = target.host === undefined && !this.runtime.inspect().identity.runtimeId.startsWith('ssh:')
          ? bashFileToolHint(args.command, this.ctx, enabled) : undefined;
        const withHint = hint !== undefined && typeof result.output === 'string'
          ? { ...result, output: `${result.output}\n${hint}` }
          : result;
        const clampNote = timeoutClampNote(args);
        const noted = clampNote === undefined
          ? withHint
          : { ...withHint, note: withHint.note === undefined ? clampNote : `${withHint.note}\n${clampNote}` };
        return tagSshResult(noted, runtime);
      },
    };
    return execution;
  }

  private spawn(
    processService: IHostProcessService,
    env: HostEnvironmentInfo,
    effectiveCwd: string,
    command: string,
    local: boolean,
    signal?: AbortSignal,
    confirmLaunchCleanup?: true,
  ): Promise<IHostProcess> {
    if (!local && env.shellName === 'powershell') {
      return processService.spawn(env.shellPath, ['-Command', command], {
        cwd: effectiveCwd,
        env: { NO_COLOR: '1', TERM: 'dumb' },
        signal,
      });
    }
    const shellCwd = getShellPathBridge(env).toShellPath(effectiveCwd);
    const shellCommand = `cd ${shellQuote(shellCwd)} && ${command}`;
    const noninteractiveEnv: Record<string, string> = {
      NO_COLOR: '1',
      TERM: 'dumb',
      GIT_TERMINAL_PROMPT: process.env['GIT_TERMINAL_PROMPT'] ?? '0',
      SHELL: env.shellPath,
    };

    return processService.spawn(env.shellPath, ['-c', shellCommand], {
      env: noninteractiveEnv,
      ownedProcessTree: env.osKind === 'Windows',
      ownedProcessLifetime: local && env.osKind === 'Windows' ? 'owner' : undefined,
      confirmLaunchCleanup,
      signal,
    });
  }

  private async execution(
    args: BashInput,
    signal: AbortSignal,
    steerSignal?: AbortSignal,
    onUpdate?: (update: ToolUpdate) => void,
    onForegroundTaskStart?: (taskId: string, options?: { readonly steerDetachable?: boolean }) => void,
    callerKind?: 'model' | 'user_shell',
    foregroundStartedAt?: number,
    skipUnstartedToolsOnInput?: boolean,
  ): Promise<ExecutableToolResult> {
    const callStartedAt = foregroundStartedAt ?? Date.now();
    const validationError = this.validateRunRequest(args, signal);
    if (validationError !== undefined) return validationError;

    const startsInBackground = args.run_in_background === true;
    const steer = !startsInBackground && this.allowBackground() ? steerSignal : undefined;
    const skipUnstartedOnInput = skipUnstartedToolsOnInput ?? this.skipUnstartedToolsOnInputEnabled();
    if (skipUnstartedOnInput && !startsInBackground && !signal.aborted && steer?.aborted === true) {
      return {
        isError: false,
        output: 'New input arrived before this command started; it was not started. Read the new input before deciding whether to run it.',
      };
    }
    const foregroundTimeoutMs = normalizeTimeoutMs(args.timeout, false);
    const callerPolicy = resolveForegroundCallerPolicy({
      scope: this.scope?.current,
      goals: this.goals?.current,
      toolPolicy: this.toolPolicy,
      callerKind,
    });
    const autoBackgroundEnabled = callerPolicy.canRunInBackground && this.autoBackgroundOnTimeout();
    const effectiveForegroundTimeoutMs =
      resolveForegroundAutoDetachTimeoutMs(
        foregroundTimeoutMs,
        !startsInBackground && callerPolicy.autoBackgroundMainWait && autoBackgroundEnabled,
      ) ?? foregroundTimeoutMs;
    const description = taskDescription(args);
    const timeoutMs = startsInBackground
      ? args.disable_timeout
        ? undefined
        : normalizeTimeoutMs(args.timeout, true)
      : effectiveForegroundTimeoutMs;

    const builder = new ToolOutputAccumulator();
    try {
      await abortable(
        prepareToolRuntime(this.runtime, args.host),
        AbortSignal.any([signal, AbortSignal.timeout(BASH_SPAWN_HANDSHAKE_TIMEOUT_MS)]),
      );
    } catch (error) {
      if (signal.aborted) {
        return { isError: true, output: 'Aborted before command started' };
      }
      return {
        isError: true,
        output:
          error instanceof Error && error.name === 'TimeoutError'
            ? `Command failed to prepare execution runtime within ${Math.ceil(BASH_SPAWN_HANDSHAKE_TIMEOUT_MS / MS_PER_SECOND)}s`
            : error instanceof Error
              ? error.message
              : String(error),
      };
    }
    if (signal.aborted) {
      return { isError: true, output: 'Aborted before command started' };
    }
    const lease = args.host === undefined
      ? this.runtime.acquire(['process']) : acquireToolRuntime(this.runtime, args.host, ['process']);
    const isLocalForeground = !startsInBackground && lease.runtime.identity.runtimeId === 'local';
    const canAutoDetachWait = !startsInBackground && autoBackgroundEnabled && callerPolicy.autoBackgroundMainWait;
    let releaseBashSlot: () => void = () => {};
    let autoDetachedOnSlotWait = false;
    if (isLocalForeground) {
      const slotSignal = steer === undefined ? signal : AbortSignal.any([signal, steer]);
      const slotWaitBudgetMs = Math.max(
        1,
        effectiveForegroundTimeoutMs - Math.max(0, Date.now() - callStartedAt),
      );
      const acquired = await acquireLocalForegroundBashSlot(slotSignal, slotWaitBudgetMs);
      if (acquired.kind === 'timed_out') {
        if (canAutoDetachWait) {
          autoDetachedOnSlotWait = true;
        } else {
          lease.dispose();
          const timeoutLabel = formatTimeoutLabel(effectiveForegroundTimeoutMs);
          return {
            isError: true,
            output: `Timed out waiting for a local foreground Bash slot (${timeoutLabel})`,
          };
        }
      } else if (acquired.kind !== 'acquired') {
        if (signal.aborted) {
          lease.dispose();
          return { isError: true, output: 'Aborted before command started' };
        }
        if (skipUnstartedOnInput && steer?.aborted === true) {
          lease.dispose();
          return {
            isError: false,
            output: 'New input arrived before this command started; it was not started. Read the new input before deciding whether to run it.',
          };
        }
        if (steer?.aborted !== true) {
          lease.dispose();
          return { isError: true, output: 'Aborted before command started' };
        }
      } else {
        releaseBashSlot = acquired.release;
      }
      if (signal.aborted) {
        releaseBashSlot();
        lease.dispose();
        return { isError: true, output: 'Aborted before command started' };
      }
      if (skipUnstartedOnInput && steer?.aborted === true) {
        releaseBashSlot();
        lease.dispose();
        return {
          isError: false,
          output: 'New input arrived before this command started; it was not started. Read the new input before deciding whether to run it.',
        };
      }
      if (steer?.aborted === true) {
        releaseBashSlot();
        releaseBashSlot = () => {};
      }
    } else if (skipUnstartedOnInput && !startsInBackground && !signal.aborted && steer?.aborted === true) {
      lease.dispose();
      return {
        isError: false,
        output: 'New input arrived before this command started; it was not started. Read the new input before deciding whether to run it.',
      };
    }
    let proc: IHostProcess;
    let command: string;
    let isReadOnlyBash = false;
    let isRemote = false;
    let targetPlatform: 'posix' | 'win32' = process.platform === 'win32' ? 'win32' : 'posix';
    const spawnBudgetMs =
      startsInBackground || canAutoDetachWait
        ? BASH_SPAWN_HANDSHAKE_TIMEOUT_MS
        : Math.min(BASH_SPAWN_HANDSHAKE_TIMEOUT_MS, effectiveForegroundTimeoutMs);
    const spawnDeadline = new AbortController();
    let spawnTimedOut = false;
    const spawnTimer = setTimeout(() => {
      spawnTimedOut = true;
      spawnDeadline.abort(
        new DOMException(
          `Command failed to start process within ${formatTimeoutLabel(spawnBudgetMs)}`,
          'TimeoutError',
        ),
      );
    }, spawnBudgetMs);
    spawnTimer.unref?.();
    let lateCleanup: Promise<void> | undefined;
    let lateCleanupError: unknown;
    let lateCleanupObserved = false;
    try {
      const view = new RuntimeWorkspaceView(lease.runtime, inspectAgentWorkspaceRoots(this.runtime, this.workspaceCtx));
      const env = lease.runtime.environment;
      isRemote = lease.runtime.identity.runtimeId !== 'local';
      targetPlatform = env.pathClass;
      isReadOnlyBash = env.shellName === 'bash' && isConcurrencySafeBash(args.command);
      command = env.osKind === 'Windows' && env.shellName === 'bash' ? rewriteWindowsNullRedirect(args.command) : args.command;
      const effectiveCwd = view.resolve(args.cwd ?? view.workDir, view.workDir, this.permissionMode.mode === 'yolo');
      const spawnSignal = AbortSignal.any([signal, spawnDeadline.signal]);
      const spawnPromise = this.spawn(
        lease.runtime.process!,
        env,
        effectiveCwd,
        command,
        lease.runtime.identity.runtimeId === 'local',
        spawnSignal,
      );
      void spawnPromise.then(
        (spawned) => {
          if (spawnTimedOut || signal.aborted) {
            lateCleanup = killSpawnedProcess(spawned).catch((cleanupError: unknown) => {
              lateCleanupError = cleanupError;
              if (!lateCleanupObserved) {
                this.log?.current?.error('failed to clean up late-spawned bash process after abort or timeout', {
                  command,
                  error: cleanupError,
                });
              }
            });
          }
        },
        () => undefined,
      );
      proc = lease.track(await abortable(spawnPromise, spawnSignal));
    } catch (error) {
      if (lateCleanup !== undefined) {
        lateCleanupObserved = true;
        await lateCleanup;
      }
      releaseBashSlot();
      lease.dispose();
      const cleanupSuffix = lateCleanupError === undefined
        ? ''
        : `; cleanup failed: ${formatCleanupError(lateCleanupError)}`;
      if (signal.aborted) {
        return { isError: true, output: `Aborted before command started${cleanupSuffix}` };
      }
      if (spawnTimedOut) {
        return {
          isError: true,
          output: `Command failed to start process within ${formatTimeoutLabel(spawnBudgetMs)}${cleanupSuffix}`,
        };
      }
      return {
        isError: true,
        output: `${error instanceof Error ? error.message : String(error)}${cleanupSuffix}`,
      };
    } finally {
      clearTimeout(spawnTimer);
    }
    closeProcessStdin(proc);

    let collectForegroundOutput = !startsInBackground;
    let foregroundOutputPersisted = false;
    let foregroundTaskId: string | undefined;
    const onProcessOutput = startsInBackground
      ? undefined
      : (kind: 'stdout' | 'stderr', text: string): void => {
          if (!collectForegroundOutput) return;
          onUpdate?.({ kind, text });
          builder.write(text);
          if (
            !foregroundOutputPersisted &&
            builder.totalChars > DEFAULT_TOOL_RESULT_MAX_CHARS &&
            foregroundTaskId !== undefined
          ) {
            this.tasks.persistOutput(foregroundTaskId);
            foregroundOutputPersisted = true;
          }
        };

    if (!startsInBackground && signal.aborted) {
      collectForegroundOutput = false;
      let cleanupError: unknown;
      try {
        await killSpawnedProcess(proc);
      } catch (error) {
        cleanupError = error;
      } finally {
        releaseBashSlot();
        lease.dispose();
      }
      return {
        isError: true,
        output: cleanupError === undefined
          ? 'Aborted before command started'
          : `Aborted before command started; cleanup failed: ${formatCleanupError(cleanupError)}`,
      };
    }

    const preRegisterElapsedMs = Math.max(0, Date.now() - callStartedAt);
    const steeredAfterSpawn = !startsInBackground && !signal.aborted && steer?.aborted === true;
    const remainingFgTimeoutMs = effectiveForegroundTimeoutMs - preRegisterElapsedMs;
    const autoDetachedBeforeRegister =
      autoDetachedOnSlotWait ||
      (!startsInBackground &&
        !signal.aborted &&
        autoBackgroundEnabled &&
        callerPolicy.autoBackgroundMainWait &&
        remainingFgTimeoutMs <= 0);
    const startDetached = startsInBackground || steeredAfterSpawn || autoDetachedBeforeRegister;
    const registeredTimeoutMs = startDetached
      ? (startsInBackground ? timeoutMs : this.detachTimeoutMs())
      : (!startsInBackground && autoBackgroundEnabled && callerPolicy.autoBackgroundMainWait
          ? Math.max(1, remainingFgTimeoutMs)
          : timeoutMs);

    let taskId: string;
    try {
      taskId = this.tasks.registerTask(
        new ProcessTask(
          proc,
          command,
          description,
          onProcessOutput,
          () => {
            releaseBashSlot();
            if (!isReadOnlyBash) lease.runtime.pathIndex?.notifyExternalChange();
            lease.dispose();
          },
          { targetPlatform, remote: isRemote },
        ),
        {
          detached: startDetached,
          lifetime: startsInBackground ? (args.lifetime ?? 'finite') : undefined,
          timeoutMs: registeredTimeoutMs,
          detachTimeoutMs: this.detachTimeoutMs(),
          autoBackgroundOnTimeout: autoBackgroundEnabled,
          signal: startDetached ? undefined : signal,
          steerSignal: startDetached ? undefined : steer,
        },
      );
      foregroundTaskId = startDetached ? undefined : taskId;
    } catch (error) {
      collectForegroundOutput = false;
      let cleanupError: unknown;
      try {
        await killSpawnedProcess(proc);
      } catch (killError) {
        cleanupError = killError;
      } finally {
        releaseBashSlot();
        lease.dispose();
      }
      const baseMessage = error instanceof Error ? error.message : String(error);
      return {
        isError: true,
        output: cleanupError === undefined
          ? baseMessage
          : `${baseMessage} (cleanup failed: ${formatCleanupError(cleanupError)})`,
      };
    }

    if (!startDetached) {
      if (callerPolicy.canRunInBackground) onForegroundTaskStart?.(taskId);
      else onForegroundTaskStart?.(taskId, { steerDetachable: false });
    }

    if (startDetached) {
      collectForegroundOutput = false;
      releaseBashSlot();
      const labels = startsInBackground
        ? {
            title: 'Background task started',
            brief: `Started ${taskId}`,
          }
        : autoDetachedBeforeRegister
          ? {
              title: 'Command timed out and moved to background',
              brief: `Backgrounded ${taskId} after timeout`,
            }
          : {
              title: 'New input moved task to background',
              brief: `Backgrounded ${taskId} on new input`,
            };
      return this.backgroundStartedResult(
        taskId,
        proc.pid,
        description,
        labels,
        startsInBackground ? undefined : builder,
        startsInBackground ? 'background_started' : autoDetachedBeforeRegister ? 'foreground_detached' : 'steer_detached',
      );
    }

    const disposeSteerDetach = attachForegroundSteerDetach(this.tasks, taskId, {
      signal,
      steerSignal: steer,
    });
    try {
      const release = await this.tasks.waitForForegroundRelease(taskId);
      if (release === 'detached' || release === 'timeout_detached') {
        collectForegroundOutput = false;
        const steered = release === 'detached' && steer?.aborted === true;
        const labels =
          release === 'timeout_detached'
            ? {
                title: 'Command timed out and moved to background',
                brief: `Backgrounded ${taskId} after timeout`,
              }
            : steered
              ? {
                  title: 'New input moved task to background',
                  brief: `Backgrounded ${taskId} on new input`,
                }
              : {
                  title: 'Task moved to background',
                  brief: `Backgrounded ${taskId}`,
                };
        return this.backgroundStartedResult(
          taskId,
          proc.pid,
          description,
          labels,
          builder,
          steered ? 'steer_detached' : 'foreground_detached',
        );
      }

      return await this.foregroundCompletionResult(taskId, proc, builder, foregroundTimeoutMs);
    } finally {
      disposeSteerDetach();
      collectForegroundOutput = false;
      releaseBashSlot();
    }
  }

  private async runHeavy(
    args: BashInput,
    context: ExecutableToolContext,
    scheduler: ILocalHeavyTaskService,
    reason: LocalHeavyTaskReason,
    workspaceId: string,
    execution: RunnableToolExecution,
  ): Promise<ExecutableToolResult> {
    const validation = this.validateRunRequest(args, context.signal);
    if (validation !== undefined) return validation;
    const startsInBackground = args.run_in_background === true;
    const callerPolicy = resolveForegroundCallerPolicy({
      scope: this.scope?.current,
      goals: this.goals?.current,
      toolPolicy: this.toolPolicy,
      callerKind: context.callerKind,
    });
    const skip = context.skipUnstartedToolsOnInput ?? this.skipUnstartedToolsOnInputEnabled();
    const steer = !startsInBackground && (skip || callerPolicy.canRunInBackground) ? context.steerSignal : undefined;
    const skipResult = { isError: false, output: 'New input arrived before this command started; it was not started. Read the new input before deciding whether to run it.' } as const;
    if (skip && steer?.aborted === true) return skipResult;
    const autoBackground = callerPolicy.canRunInBackground && this.autoBackgroundOnTimeout();
    const foregroundTimeoutMs = normalizeTimeoutMs(args.timeout, false);
    const timeoutMs = startsInBackground
      ? args.disable_timeout ? undefined : normalizeTimeoutMs(args.timeout, true)
      : resolveForegroundAutoDetachTimeoutMs(foregroundTimeoutMs, callerPolicy.autoBackgroundMainWait && autoBackground) ?? foregroundTimeoutMs;
    const spawnBudgetMs = startsInBackground || (autoBackground && callerPolicy.autoBackgroundMainWait)
      ? BASH_SPAWN_HANDSHAKE_TIMEOUT_MS
      : Math.min(BASH_SPAWN_HANDSHAKE_TIMEOUT_MS, foregroundTimeoutMs);
    const description = taskDescription(args);
    const toolCallId = context.callerKind === 'user_shell' ? undefined : context.toolCallId;
    const taskId = this.tasks.allocateTaskId!('bash');
    const queuedAt = Date.now();
    const builder = new ToolOutputAccumulator();
    const approvedMode = this.permissionMode.mode;
    const approvalBasis = () => JSON.stringify([
      this.plan?.current?.isActive,
      this.permissionRules?.current?.rules,
      this.permissionRules?.current?.sessionApprovalRulePatterns,
      this.config.get('permission'),
    ]);
    const approvedRules = approvalBasis();
    const toolCall = { type: 'function', id: context.toolCallId, name: this.name, arguments: JSON.stringify(args) } as const;
    const evaluate = (signal: AbortSignal) => this.permissionPolicy?.current?.evaluate({
      args, execution, signal, toolCall, toolCalls: [toolCall], tool: this,
      turnId: context.turnId, trace: context.trace,
      permissionAuthority: context.callerKind === 'user_shell' ? 'owner' : undefined,
    });
    const before = context.revalidatePermission === undefined ? await evaluate(context.signal) : undefined;
    if (before?.result.kind === 'deny') return { isError: true, output: before.result.message ?? 'Command denied.' };
    if (context.signal.aborted) return { isError: true, output: 'Aborted before command started' };
    if (skip && steer?.aborted === true) return skipResult;
    let lease: RuntimeLease | undefined;
    let admitted = false;
    const queuedSubscriptions: Array<{ dispose(): void }> = [];
    let releaseForeground: (() => void) | undefined;
    let updates = !startsInBackground;
    const releaseSlot = () => { releaseForeground?.(); releaseForeground = undefined; };
    let admission;
    try {
      admission = scheduler.enqueue({
        sessionId: this.ctx.sessionId, agentId: this.scope!.current!.agentId,
        taskId, toolCallId, queuedAt, reason,
      });
    } catch (error) {
      return { isError: true, output: error instanceof Error ? error.message : String(error) };
    }
    const wake = () => scheduler.wake();
    const release = () => {
      for (const subscription of queuedSubscriptions.splice(0)) subscription.dispose();
      localForegroundSlotWakes.delete(wake);
      releaseSlot();
      if (lease !== undefined) {
        if (!isConcurrencySafeBash(args.command)) lease.runtime.pathIndex?.notifyExternalChange();
        lease.dispose();
        lease = undefined;
      }
    };
    const processTask = new QueuedBashProcess(args.command, description, queuedAt, reason, toolCallId, admission, release,
      () => { releaseSlot(); wake(); },
      (kind, text) => {
        if (!updates) return;
        context.onUpdate?.({ kind, text });
        builder.write(text);
        if (builder.totalChars > DEFAULT_TOOL_RESULT_MAX_CHARS) this.tasks.persistOutput(taskId);
      });
    const assertAuthority = (detached: boolean) => {
      if (!this.toolPolicy.isToolActive('Bash') || this.permissionMode.mode !== approvedMode || approvalBasis() !== approvedRules ||
          (detached && !this.allowBackground())) {
        throw new Error('Command authorization changed while queued; it was not started.');
      }
    };
    const cancelIfRevoked = () => {
      const current = this.tasks.getTask(taskId);
      if (admitted || current?.status !== 'queued') return;
      try {
        assertAuthority(current.detached === true);
      } catch (error) {
        void this.tasks.stop(taskId, error instanceof Error ? error.message : String(error)).catch(() => {});
      }
    };
    const stopBeforeReceipt = () => { void this.tasks.stop(taskId, 'Aborted before command started').catch(() => {}); };
    if (startsInBackground) context.signal.addEventListener('abort', stopBeforeReceipt, { once: true });
    try {
      await this.tasks.queueProcessTask!(processTask, {
        taskId, queuedAt, detached: startsInBackground, lifetime: 'finite', timeoutMs,
        autoBackgroundOnTimeout: autoBackground, detachTimeoutMs: this.detachTimeoutMs(),
        signal: context.signal, steerSignal: steer, skipSteerBeforeStart: skip,
        steerDetachable: callerPolicy.canRunInBackground,
      }, (sink, control) => {
        localForegroundSlotWakes.add(wake);
        queuedSubscriptions.push(this.permissionMode.onDidChangeMode(cancelIfRevoked));
        queuedSubscriptions.push(this.config.onDidSectionChange(({ domain }) => {
          if (domain === 'permission' || domain === 'permissionRules' || domain === 'toolPolicy') queueMicrotask(cancelIfRevoked);
        }));
        admission.ready(() => {
          sink.signal.throwIfAborted();
          const detached = this.tasks.getTask(taskId)?.detached === true;
          if (!detached) {
            releaseForeground = tryLocalForegroundBashSlot();
            if (releaseForeground === undefined) return false;
          }
          try {
            assertAuthority(detached);
            control.reserve();
            admitted = true;
            for (const subscription of queuedSubscriptions.splice(0)) subscription.dispose();
            return true;
          } catch (error) {
            releaseSlot();
            throw error;
          }
        });
        return processTask.launch(sink, control, async (signal) => {
          if (context.revalidatePermission !== undefined) {
            await abortable(context.revalidatePermission(signal), signal);
          } else {
            const evaluation = await abortable(Promise.resolve(evaluate(signal)), signal);
            if (evaluation?.result.kind === 'deny') throw new Error(evaluation.result.message ?? 'Command denied.');
            if (evaluation?.result.kind !== 'approve' && (evaluation?.policyName !== before?.policyName ||
                evaluation?.result.kind !== before?.result.kind || JSON.stringify(evaluation?.result.reason) !== JSON.stringify(before?.result.reason))) {
              throw new Error('Command authorization changed while queued; it was not started.');
            }
          }
          assertAuthority(this.tasks.getTask(taskId)?.detached === true);
        }, (spawnSignal) => {
          lease = acquireToolRuntime(this.runtime, args.host, ['process']);
          const view = new RuntimeWorkspaceView(lease.runtime, inspectAgentWorkspaceRoots(this.runtime, this.workspaceCtx));
          const effectiveCwd = view.resolve(args.cwd ?? view.workDir, view.workDir, this.permissionMode.mode === 'yolo');
          if (lease.runtime.identity.runtimeId !== 'local' || lease.runtime.identity.workspaceId !== workspaceId || effectiveCwd !== execution.shellContext?.cwd) {
            throw new Error('Command workspace changed while queued; it was not started.');
          }
          spawnSignal.throwIfAborted();
          const env = lease.runtime.environment;
          const command = env.osKind === 'Windows' && env.shellName === 'bash' ? rewriteWindowsNullRedirect(args.command) : args.command;
          return this.spawn(lease.runtime.process!, env, effectiveCwd, command, true, undefined, true);
        }, spawnBudgetMs, startsInBackground ? undefined : () => {
          if (this.tasks.getTask(taskId)?.detached !== true) {
            context.onForegroundTaskStart?.(taskId, callerPolicy.canRunInBackground ? undefined : { steerDetachable: false });
          }
        });
      });
    } catch (error) {
      release();
      admission.release();
      return { isError: true, output: error instanceof Error ? error.message : String(error) };
    } finally {
      if (startsInBackground) context.signal.removeEventListener('abort', stopBeforeReceipt);
    }

    if (startsInBackground) {
      if (context.signal.aborted) return { isError: true, output: 'Aborted before command started' };
      return this.queuedResult(taskId, false);
    }
    context.onUpdate?.({ kind: 'status', text: `Local heavy task queued: ${taskId}` });
    if (steer !== undefined && this.tasks.getTask(taskId)?.status === 'queued') context.onForegroundTaskQueued?.();
    try {
      const releaseReason = await this.tasks.waitForForegroundRelease(taskId);
      const current = this.tasks.getTask(taskId);
      if (releaseReason === 'detached' || releaseReason === 'timeout_detached') {
        if (current?.kind === 'process' && current.pid !== undefined) {
          return this.backgroundStartedResult(taskId, current.pid, description, { title: 'Moved to background', brief: `Backgrounded ${taskId}` }, builder,
            steer?.aborted === true ? 'steer_detached' : 'foreground_detached');
        }
        return this.queuedResult(taskId, true);
      }
      if (skip && steer?.aborted === true && current?.startedAt === undefined && current?.cleanupPending !== true) return skipResult;
      return await this.foregroundCompletionResult(taskId, undefined, builder, foregroundTimeoutMs);
    } finally {
      updates = false;
      releaseSlot();
      scheduler.wake();
    }
  }

  private queuedResult(taskId: string, detachedForeground: boolean): ExecutableToolResult & { readonly brief: string } {
    return {
      isError: false,
      allowsTurnEndWithSendMessage: detachedForeground ? undefined : true,
      output: `task_id: ${taskId}\nstatus: queued\nLocal heavy task accepted; process start has not been confirmed. Completion arrives automatically.`,
      brief: `Queued ${taskId}`,
    };
  }

  private validateRunRequest(
    args: BashInput,
    signal: AbortSignal,
  ): ExecutableToolResult | undefined {
    if (signal.aborted) return { isError: true, output: 'Aborted before command started' };
    if (args.command.length === 0) return { isError: true, output: 'Command cannot be empty.' };
    if (args.run_in_background !== true) return undefined;
    if (!this.allowBackground()) {
      return {
        isError: true,
        output:
          'Background execution is not available for this agent because TaskOutput and TaskStop are not enabled.',
      };
    }
    return undefined;
  }

  private async foregroundCompletionResult(
    taskId: string,
    proc: IHostProcess | undefined,
    builder: ToolOutputAccumulator,
    foregroundTimeoutMs: number,
  ): Promise<ExecutableToolResult> {
    const current = this.tasks.getTask(taskId);
    const exitCode = current?.kind === 'process' ? current.exitCode : proc?.exitCode ?? null;
    let result: ToolOutputAccumulatorResult;
    if (current?.cleanupPending === true) {
      const reason =
        current.stopReason ??
        `Task cleanup is unconfirmed; retry TaskStop for the same task (${taskId}) before replacing its work.`;
      const detail = reason.includes(taskId) ? reason : `task_id: ${taskId}\n${reason}`;
      result = builder.error(detail, { brief: reason });
    } else if (current?.status === 'timed_out') {
      const timeoutLabel = formatTimeoutLabel(foregroundTimeoutMs);
      result = builder.error(`Command killed by timeout (${timeoutLabel})`, {
        brief: `Killed by timeout (${timeoutLabel})`,
      });
    } else if (
      current?.status === 'killed' &&
      current.stopReason === userCancellationReason().message
    ) {
      result = builder.error('Interrupted by user', { brief: 'Interrupted by user' });
    } else if (
      (current?.status === 'failed' || current?.status === 'killed') &&
      current.stopReason !== undefined
    ) {
      result = builder.error(current.stopReason, { brief: current.stopReason });
    } else if (exitCode === 0) {
      result = builder.ok('Command executed successfully.');
    } else {
      if (builder.nChars === 0) builder.write(`Process exited with code ${String(exitCode)}`);
      result = builder.error(`Command failed with exit code: ${String(exitCode)}.`, {
        brief: `Failed with exit code: ${String(exitCode)}`,
      });
    }
    return this.addForegroundOutputReference(taskId, result, builder.totalChars);
  }

  private async addForegroundOutputReference(
    taskId: string,
    result: ToolOutputAccumulatorResult,
    totalChars: number,
  ): Promise<ExecutableToolResult> {
    if (totalChars <= DEFAULT_TOOL_RESULT_MAX_CHARS) return result;
    const output = await this.tasks.getOutputSnapshot(taskId, 0);
    if (!output.fullOutputAvailable || output.outputPath === undefined) {
      return result;
    }

    const taskInfo = `task_id: ${taskId}\noutput_size_bytes: ${String(output.outputSizeBytes)}`;
    const existingSuffix = result.spill?.suffix;
    return {
      ...result,
      spill: {
        outputPath: output.outputPath,
        totalChars,
        suffix: existingSuffix !== undefined ? `${existingSuffix}\n${taskInfo}` : taskInfo,
      },
    };
  }

  private backgroundStartedResult(
    taskId: string,
    pid: number,
    description: string,
    labels: { title: string; brief: string },
    builder = new ToolOutputAccumulator(),
    scenario: 'background_started' | 'foreground_detached' | 'steer_detached' = 'background_started',
  ): ExecutableToolResult {
    const status = this.tasks.getTask(taskId)?.status ?? 'running';
    const metadata =
      `task_id: ${taskId}\n` +
      `pid: ${String(pid)}\n` +
      `description: ${description}\n` +
      `status: ${status}\n` +
      `automatic_notification: true\n` +
      this.nextStepLines(scenario);

    const foregroundResult = builder.ok('');
    const retainedOutput = foregroundResult.output.length > 0 ? foregroundResult.output : '';
    const foregroundOutput = sliceUtf16(retainedOutput, 0, DEFAULT_TOOL_RESULT_MAX_CHARS);
    let truncationNotice = '';
    if (foregroundOutput.length < retainedOutput.length) {
      const fullOutputHint = this.allowBackground()
        ? `use TaskOutput(task_id="${taskId}") to read the full output, including output produced after this message`
        : 'you will be automatically notified when it completes';
      truncationNotice =
        `\n[foreground output truncated: ${String(builder.totalChars)} characters were produced ` +
        `before this task moved to the background; only the first ${String(foregroundOutput.length)} are shown. ` +
        `The task is still running and its output keeps growing — ${fullOutputHint}.]`;
    }
    const result: ExecutableToolResult & {
      readonly brief: string;
    } = {
      isError: false,
      allowsTurnEndWithSendMessage: scenario === 'background_started' ? true : undefined,
      output:
        foregroundOutput.length === 0
          ? metadata
          : `${metadata}\n\nforeground_output:\n${foregroundOutput}${truncationNotice}`,
      brief: labels.brief,
    };
    return result;
  }

  private nextStepLines(
    scenario: 'background_started' | 'foreground_detached' | 'steer_detached',
  ): string {
    if (scenario === 'steer_detached') {
      return 'next_step: New input ended this foreground wait. Read the new input before deciding what to do next; the command continues in the background and completion arrives automatically.\n';
    }
    if (scenario === 'foreground_detached') {
      return 'next_step: Continue your current work; completion arrives automatically.\n';
    }
    return 'next_step: Completion arrives automatically.\n';
  }
}

registerAgentToolService(IBashTool, BashTool, {
  name: 'Bash',
  domain: 'os/backends',
  requiredRuntimeCapabilities: ['process'],
});

function formatTimeoutLabel(timeoutMs: number): string {
  return timeoutMs % 1000 === 0 ? `${String(timeoutMs / 1000)}s` : `${String(timeoutMs)}ms`;
}

function taskDescription(args: BashInput): string {
  const explicit = args.description?.trim();
  if (explicit !== undefined && explicit.length > 0) return explicit;
  const preview = args.command.length > 60 ? `${sliceUtf16(args.command, 0, 60)}…` : args.command;
  return `Bash: ${preview}`;
}

function closeProcessStdin(proc: IHostProcess): void {
  try {
    proc.stdin.end();
  } catch {
  }
}

function isAlreadyExitedKillError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const record = error as { code?: unknown; cause?: unknown; details?: { errno?: unknown } };
  if (record.code === 'ESRCH' || record.details?.errno === 'ESRCH') return true;
  if (typeof record.cause === 'object' && record.cause !== null) {
    return (record.cause as { code?: unknown }).code === 'ESRCH';
  }
  return false;
}

async function killSpawnedProcess(proc: IHostProcess): Promise<void> {
  let termError: unknown;
  try {
    try {
      await proc.kill('SIGTERM');
    } catch (error) {
      if (!isAlreadyExitedKillError(error)) {
        termError = error;
      }
    }
    if (proc.exitCode === null || termError !== undefined) {
      try {
        await proc.kill('SIGKILL');
        termError = undefined;
      } catch (error) {
        if (!isAlreadyExitedKillError(error)) {
          throw error;
        }
      }
    }
    if (termError !== undefined) {
      throw termError instanceof Error ? termError : new Error(formatCleanupError(termError));
    }
  } finally {
    await disposeProcess(proc);
  }
}

function formatCleanupError(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : 'Unknown cleanup error';
}

function shellQuote(s: string): string {
  return `'${s.replaceAll("'", "'\\''")}'`;
}

const WINDOWS_NUL_REDIRECT = /(\d?&?>+\s*)[Nn][Uu][Ll](?=\s|$|[|&;)\n])/g;

function rewriteWindowsNullRedirect(command: string): string {
  return command.replace(WINDOWS_NUL_REDIRECT, '$1/dev/null');
}
