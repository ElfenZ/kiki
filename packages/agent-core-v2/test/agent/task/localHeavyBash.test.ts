import { availableParallelism } from 'node:os';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Event } from '#/_base/event';
import { IAgentRuntimeService } from '#/agent/runtimeBinding/agentRuntime';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentProfileService } from '#/agent/profile/profile';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { IAgentToolExecutorService, type ToolExecutorExecuteOptions } from '#/agent/toolExecutor/toolExecutor';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { HostProcessLaunchCleanupError } from '#/os/interface/hostProcess';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentTaskService } from '#/agent/task/task';
import { AgentTaskPersistence } from '#/agent/task/persist';
import { IBashTool, type BashInput } from '#/agent/tools/os/bash/bash';
import { ConfigTarget, IConfigService } from '#/app/config/config';
import { classifyLocalHeavyCommand } from '#/app/localHeavyTasks/classify';
import { ILocalHeavyTaskService } from '#/app/localHeavyTasks/localHeavyTasks';
import { LOCAL_HEAVY_TASKS_SECTION } from '#/app/localHeavyTasks/configSection';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { IHostEnvironment } from '#/os/interface/hostEnvironment';
import type { ExecutableToolContext } from '#/tool/toolContract';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { LocalRuntime } from '#/runtime/localRuntime';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { appService, agentService, createTestAgent, sessionService, taskServices } from '../../harness';
import { executeTool } from '../../tools/fixtures/execute-tool';
import { createFakeHostFs } from '../../tools/fixtures/fake-exec';

const env: IHostEnvironment = {
  _serviceBrand: undefined,
  osKind: 'Linux', osArch: 'x64', osVersion: 'test', pathClass: 'posix', homeDir: '/home/test', shellPath: '/bin/bash', shellName: 'bash',
  ready: Promise.resolve(),
};

function controlledProcess(pid: number) {
  const completed = Promise.withResolvers<number>();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const finish = () => { stdout.end(); stderr.end(); completed.resolve(0); };
  return {
    proc: { _serviceBrand: undefined, pid, exitCode: 0, stdin: new PassThrough(), stdout, stderr,
      wait: () => completed.promise, kill: async () => { finish(); }, dispose: vi.fn(), },
    finish,
  };
}

const fixtures: ReturnType<typeof createTestAgent>[] = [];
afterEach(async () => {
  for (const fixture of fixtures.splice(0).toReversed()) await fixture.dispose();
  vi.useRealTimers();
});

function session(sessionId: string, spawn: (command: string, argv?: readonly string[]) => Promise<ReturnType<typeof controlledProcess>['proc']>,
  shared?: ILocalHeavyTaskService, storage?: { docs: IAtomicDocumentStore; fs: IFileSystemStorageService }, fs?: IHostFileSystem) {
  const runtime = new LocalRuntime('test-workspace', env, fs, { _serviceBrand: undefined, spawn }, undefined, undefined);
  const fx = createTestAgent(
    { sessionId, initialConfig: { [LOCAL_HEAVY_TASKS_SECTION]: { enabled: true, maxConcurrent: 1, rules: [] }, task: { maxRunningTasks: 1 } } },
    taskServices(),
    agentService(IAgentRuntimeService, { _serviceBrand: undefined, onDidChange: Event.None as Event<void>, isAvailable: () => true,
      inspect: () => runtime, acquire: () => ({ runtime, track: (resource) => resource, dispose: () => {} }), }),
    ...(shared === undefined ? [] : [appService(ILocalHeavyTaskService, shared)]),
    ...(storage === undefined ? [] : [sessionService(IAtomicDocumentStore, storage.docs), sessionService(IFileSystemStorageService, storage.fs)]),
  );
  fixtures.push(fx);
  const tasks = fx.get(IAgentTaskService);
  const bash = fx.get(IBashTool);
  const run = (toolCallId: string, args: BashInput, extra: Partial<Pick<ExecutableToolContext, 'steerSignal' | 'signal' | 'skipUnstartedToolsOnInput' | 'callerKind'>> = {}) =>
    executeTool(bash, { args, toolCallId, turnId: 1, signal: AbortSignal.any([]), ...extra });
  return { fx, tasks, run };
}

function receiptId(result: Awaited<ReturnType<ReturnType<typeof session>['run']>>): string {
  expect(result.isError).toBe(false);
  if (typeof result.output !== 'string') throw new Error('Expected a text task receipt.');
  const id = /^task_id: (bash-[0-9a-z]+)$/m.exec(result.output)?.[1];
  expect(id).toBeDefined();
  return id!;
}

async function executeBash(executor: IAgentToolExecutorService, id: string, args: BashInput, options: Partial<ToolExecutorExecuteOptions> = {}) {
  for await (const item of executor.execute([{ type: 'function', id, name: 'Bash', arguments: JSON.stringify(args) }], {
    turnId: 1, signal: AbortSignal.any([]), ...options,
  })) return item.result;
  throw new Error('Bash did not return a result.');
}

function storage(fx: ReturnType<typeof createTestAgent>) {
  return { docs: fx.get(IAtomicDocumentStore), fs: fx.get(IFileSystemStorageService) };
}

describe('local heavy Bash', () => {
  it('matches static execution segments and scoped argv prefixes without promoting help, data strings or watchers', () => {
    const rules = [{ workspaceId: 'test', argv: ['python', 'scripts/build all.py'] }];
    const classify = (command: string, marked = false, workspaceId = 'test') => classifyLocalHeavyCommand(workspaceId, command, marked, rules);
    expect(classify('echo "dotnet build"')).toBeUndefined();
    expect(classify('dotnet test --list-tests', true)).toBeUndefined();
    expect(classify('pnpm run dev', true)).toBeUndefined();
    expect(classify('pnpm exec tsc --project "$TS_CONFIG" --watch', true)).toBeUndefined();
    expect(classify('python "$DYNAMIC" \'scripts/build all.py\'')).toBeUndefined();
    expect(classify('cd src && pnpm exec playwright test')).toBe('builtin');
    expect(classify('pnpm run build')).toBe('builtin');
    expect(classify("python 'scripts/build all.py' target")).toBe('rule');
    expect(classify("python 'scripts/build all.py' target", false, 'other')).toBeUndefined();
    expect(classify('python script.py', true)).toBe('agent');
  });

  it('retains a foreground command through detach, queues another session durably, and preserves its ID and run budget', async () => {
    const build = controlledProcess(101);
    const spawnA = vi.fn(async () => build.proc);
    const a = session('heavy-a', spawnA);
    const shared = a.fx.get(ILocalHeavyTaskService);
    const test = controlledProcess(102);
    const query = controlledProcess(103);
    const spawnB = vi.fn(async (_shell: string, argv?: readonly string[]) => argv?.[1]?.includes('echo quick') ? query.proc : test.proc);
    const b = session('heavy-b', spawnB, shared);
    const steer = new AbortController();
    const foreground = a.run('call-build', { command: 'dotnet build' }, { steerSignal: steer.signal });
    await vi.waitFor(() => expect(shared.snapshot()).toMatchObject({ active: 1, items: [{ phase: 'running', toolCallId: 'call-build' }] }));
    steer.abort();
    receiptId(await foreground);
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      const queued = await b.run('call-test', { command: 'dotnet test', timeout: 1, run_in_background: true });
      const id = receiptId(queued);
      expect(queued.output).toContain('status: queued');
      const bytes = storage(b.fx);
      const onDisk = new AgentTaskPersistence(b.fx.get(ISessionContext).sessionDir, b.fx.get(IAgentScopeContext).scope(), bytes.docs, bytes.fs);
      expect(await onDisk.readTask(id)).toMatchObject({ taskId: id, status: 'queued', toolCallId: 'call-test' });
      expect((await onDisk.readTask(id))?.startedAt).toBeUndefined();
      expect(b.tasks.hasUnfinishedWork()).toBe(true);
      expect(shared.snapshot()).toMatchObject({ active: 1, queued: 1 });
      expect(JSON.stringify(shared.snapshot())).not.toContain('dotnet');
      expect(spawnB).not.toHaveBeenCalled();

      const lightweight = b.run('call-query', { command: 'echo quick' });
      query.finish();
      expect((await lightweight).isError).toBe(false);
      const queuedAt = shared.snapshot().items.find((item) => item.taskId === id)!.queuedAt;
      const waiting = b.tasks.wait(id, 10);
      await vi.advanceTimersByTimeAsync(301_001);
      expect(await waiting).toMatchObject({ status: 'queued' });
      expect(spawnB).toHaveBeenCalledTimes(1);
      build.finish();
      await vi.waitFor(() => expect(b.tasks.getTask(id)).toMatchObject({ taskId: id, status: 'running', pid: 102,
        startedAt: expect.any(Number), toolCallId: 'call-test' }));
      expect(b.tasks.getTask(id)!.startedAt! - queuedAt).toBeGreaterThan(300_000);
      test.finish();
      expect(await b.tasks.wait(id, 500)).toMatchObject({ status: 'completed' });
      expect(spawnB).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('cancels a queued ID without spawning, and treats an interrupted durable queue as lost on restoration', async () => {
    const build = controlledProcess(201);
    const a = session('restart-a', vi.fn(async () => build.proc));
    const shared = a.fx.get(ILocalHeavyTaskService);
    receiptId(await a.run('blocking', { command: 'dotnet build', run_in_background: true }));
    await vi.waitFor(() => expect(shared.snapshot().active).toBe(1));
    const spawn = vi.fn(async () => controlledProcess(202).proc);
    const b = session('restart-b', spawn, shared);
    const cancelId = receiptId(await b.run('cancel', { command: 'dotnet test', run_in_background: true }));
    const lostId = receiptId(await b.run('lost', { command: 'dotnet test', run_in_background: true }));
    expect(await b.tasks.stop(cancelId)).toMatchObject({ status: 'killed', startedAt: undefined });
    expect(shared.snapshot()).toMatchObject({ queued: 1 });
    const originalStorage = storage(b.fx);
    const cold = session('restart-b', spawn, undefined, originalStorage);
    cold.fx.mockNextResponse({ type: 'text', text: 'Acknowledged.' });
    await cold.fx.restore(await b.fx.persistedWireRecords());
    expect(await cold.tasks.getTaskSnapshot(lostId)).toMatchObject({ status: 'lost', stopReason: expect.stringContaining('will not be replayed') });
    expect(spawn).not.toHaveBeenCalled();
    await b.tasks.stop(lostId);
    build.finish();
  });

  it('holds the permit during a late spawn and the first failed cleanup, then retries by original ID', async () => {
    const late = controlledProcess(401);
    const pending = Promise.withResolvers<typeof late.proc>();
    const kill = vi.fn(async () => { late.finish(); }).mockRejectedValueOnce(new Error('temporary cleanup failure'));
    const a = session('late-a', () => pending.promise);
    const shared = a.fx.get(ILocalHeavyTaskService);
    const next = controlledProcess(402);
    const spawnB = vi.fn(async () => next.proc);
    const b = session('late-b', spawnB, shared);
    const first = a.run('late', { command: 'dotnet build', timeout: 1 }, { callerKind: 'user_shell' });
    await vi.waitFor(() => expect(shared.snapshot().items[0]?.phase).toBe('starting'));
    const id = shared.snapshot().items[0]!.taskId;
    const waitingId = receiptId(await b.run('waiting', { command: 'dotnet test', run_in_background: true }));
    expect(await first).toMatchObject({ isError: true, output: expect.stringContaining('cleanup is unconfirmed') });
    pending.resolve({ ...late.proc, kill });
    await vi.waitFor(() => expect(kill).toHaveBeenCalledOnce());
    expect(shared.snapshot()).toMatchObject({ active: 1, queued: 1, items: [{ taskId: id, phase: 'cleaning' }, { taskId: waitingId, phase: 'queued' }] });
    expect(spawnB).not.toHaveBeenCalled();
    expect(await a.tasks.stop(id)).toMatchObject({ status: 'failed', cleanupPending: undefined });
    await vi.waitFor(() => expect(b.tasks.getTask(waitingId)).toMatchObject({ status: 'running', pid: 402 }));
    next.finish();
  });

  it('lets a runnable background task pass a foreground blocked on its original Bash slot', async () => {
    const count = Math.max(4, Math.min(6, Math.floor(availableParallelism() / 3)));
    const holders = Array.from({ length: count }, (_, i) => controlledProcess(500 + i));
    let started = 0;
    const spawnLight = vi.fn(async () => holders[started++]!.proc);
    const a = session('slots-a', spawnLight);
    const shared = a.fx.get(ILocalHeavyTaskService);
    const foregrounds = holders.map((_, i) => a.run(`holder-${i}`, { command: 'echo waiting' }));
    await vi.waitFor(() => expect(spawnLight).toHaveBeenCalledTimes(count));
    const process = controlledProcess(501 + count);
    const spawnB = vi.fn(async () => process.proc);
    const b = session('slots-b', spawnB, shared);
    const steer = new AbortController();
    await b.fx.ready;
    b.fx.get(IAgentPermissionModeService).setMode('yolo', 'runtime');
    const executor = b.fx.get(IAgentToolExecutorService);
    const waiting = executeBash(executor, 'foreground', { command: 'dotnet build', timeout: 1 }, {
      steerSignal: steer.signal, skipUnstartedToolsOnInput: true,
    });
    await vi.waitFor(() => expect(shared.snapshot()).toMatchObject({ active: 0, queued: 1 }));
    const foregroundId = shared.snapshot().items[0]!.taskId;
    expect(executor.hasPreemptibleForegroundWork?.(1)).toBe(true);
    const id = receiptId(await b.run('background', { command: 'dotnet test', run_in_background: true }));
    await vi.waitFor(() => expect(b.tasks.getTask(id)).toMatchObject({ status: 'running' }));
    const overBackgroundLimit = await b.run('overflow', { command: 'dotnet test', run_in_background: true });
    expect(overBackgroundLimit).toMatchObject({ isError: true, output: expect.stringContaining('Too many background tasks') });
    const revokedId = receiptId(await a.run('revoked', { command: 'dotnet build', run_in_background: true }));
    const mode = a.fx.get(IAgentPermissionModeService);
    mode.setMode(mode.mode === 'manual' ? 'auto' : 'manual', 'runtime');
    expect(await a.tasks.wait(revokedId, 500)).toMatchObject({ status: 'killed', stopReason: expect.stringContaining('authorization changed') });
    expect(spawnLight).toHaveBeenCalledTimes(count);
    steer.abort();
    const skipped = await waiting;
    expect(skipped?.isError).not.toBe(true);
    expect(skipped?.output).toContain('it was not started');
    expect(b.tasks.getTask(foregroundId)).toMatchObject({ status: 'killed', startedAt: undefined, detached: false });
    process.finish();
    for (const holder of holders) holder.finish();
    await Promise.all(foregrounds);
    expect(spawnB).toHaveBeenCalledOnce();
  });

  it('skips a queued foreground command with TaskStop disabled but keeps a started command in the foreground', async () => {
    const blocker = controlledProcess(590);
    const host = session('steer-host', async () => blocker.proc);
    const proc = controlledProcess(591);
    const spawn = vi.fn(async () => proc.proc);
    const shared = host.fx.get(ILocalHeavyTaskService);
    const owner = session('steer-owner', spawn, shared);
    await owner.fx.ready;
    await owner.fx.get(IAgentProfileService).bind({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'mock-model' });
    const policy = owner.fx.get(IAgentToolPolicyService);
    await policy.setSessionDisabledTools(['TaskStop']);
    expect(policy.isToolActive('TaskStop')).toBe(false);
    owner.fx.get(IAgentPermissionModeService).setMode('yolo', 'runtime');
    const executor = owner.fx.get(IAgentToolExecutorService);
    const run = (id: string, steerSignal: AbortSignal) => executeBash(executor, id, { command: 'dotnet build' }, {
      steerSignal, skipUnstartedToolsOnInput: true,
    });

    receiptId(await host.run('hold', { command: 'dotnet build', run_in_background: true }));
    await vi.waitFor(() => expect(shared.snapshot().active).toBe(1));
    try {
      const beforeStart = new AbortController();
      const skipped = run('skip', beforeStart.signal);
      await vi.waitFor(() => expect(executor.hasPreemptibleForegroundWork?.(1)).toBe(true));
      const skippedId = shared.snapshot().items.find((item) => item.toolCallId === 'skip')!.taskId;
      beforeStart.abort();
      expect((await skipped).output).toContain('it was not started');
      expect(owner.tasks.getTask(skippedId)).toMatchObject({ status: 'killed', detached: false, startedAt: undefined });
      expect(spawn).not.toHaveBeenCalled();

      const afterStart = new AbortController();
      const running = run('run', afterStart.signal);
      await vi.waitFor(() => expect(executor.hasPreemptibleForegroundWork?.(1)).toBe(true));
      const runningId = shared.snapshot().items.find((item) => item.toolCallId === 'run')!.taskId;
      blocker.finish();
      await vi.waitFor(() => expect(owner.tasks.getTask(runningId)).toMatchObject({ status: 'running', detached: false }));
      expect(executor.hasPreemptibleForegroundWork?.(1)).toBe(false);
      afterStart.abort();
      expect(owner.tasks.getTask(runningId)).toMatchObject({ status: 'running', detached: false });
      proc.finish();
      expect((await running).isError).not.toBe(true);
      expect(owner.tasks.getTask(runningId)).toMatchObject({ status: 'completed', detached: false });
      expect(spawn).toHaveBeenCalledOnce();
    } finally {
      blocker.finish();
      proc.finish();
    }
  });

  it('runs two same-agent queued commands in order with one background slot', async () => {
    const blocker = controlledProcess(601);
    const host = session('order-host', async () => blocker.proc);
    const shared = host.fx.get(ILocalHeavyTaskService);
    const a = controlledProcess(602);
    const b = controlledProcess(603);
    const spawn = vi.fn().mockResolvedValueOnce(a.proc).mockResolvedValueOnce(b.proc);
    const owner = session('order-owner', spawn, shared);
    receiptId(await host.run('blocker', { command: 'dotnet build', run_in_background: true }));
    await vi.waitFor(() => expect(shared.snapshot().active).toBe(1));
    const first = receiptId(await owner.run('a', { command: 'dotnet build', run_in_background: true }));
    const second = receiptId(await owner.run('b', { command: 'dotnet test', run_in_background: true }));
    blocker.finish();
    await vi.waitFor(() => expect(owner.tasks.getTask(first)).toMatchObject({ status: 'running', pid: 602 }));
    expect(owner.tasks.getTask(second)?.status).toBe('queued');
    a.finish();
    await vi.waitFor(() => expect(owner.tasks.getTask(second)).toMatchObject({ status: 'running', pid: 603 }));
    b.finish();
    expect(await owner.tasks.wait(second, 500)).toMatchObject({ status: 'completed' });
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('rechecks new worktree protection while queued and cancels unstarted work on keep-alive close', async () => {
    const blocker = controlledProcess(610);
    const host = session('policy-host', async () => blocker.proc);
    const shared = host.fx.get(ILocalHeavyTaskService);
    const spawn = vi.fn(async () => controlledProcess(611).proc);
    const realpath = vi.fn(async (path: string) => path === '/alias/build.log' ? '/source/build.log' : path);
    const owner = session('policy-owner', spawn, shared, undefined, createFakeHostFs({ realpath }));
    receiptId(await host.run('blocker', { command: 'dotnet build', run_in_background: true }));
    await vi.waitFor(() => expect(shared.snapshot().active).toBe(1));
    await owner.fx.ready;
    owner.fx.get(IAgentPermissionModeService).setMode('yolo', 'runtime');
    const protectedResult = await executeBash(owner.fx.get(IAgentToolExecutorService), 'policy', { command: 'dotnet build > /alias/build.log', run_in_background: true });
    expect(protectedResult.isError).not.toBe(true);
    const protectedId = shared.snapshot().items.find((item) => item.toolCallId === 'policy')!.taskId;
    await owner.fx.get(ISessionMetadata).update({ worktree: { worktreeId: 'wt_test', branch: 'example/test', sourceRoot: '/source', baseRef: 'HEAD' } });
    const closing = session('closing-owner', spawn, shared);
    await closing.fx.get(IConfigService).set('task', { keepAliveOnExit: true }, ConfigTarget.Memory);
    const closingId = receiptId(await closing.run('closing', { command: 'dotnet build', run_in_background: true }));
    expect(await closing.tasks.stopAllOnExit('Session closed')).toEqual([expect.objectContaining({ taskId: closingId, status: 'killed', startedAt: undefined })]);
    blocker.finish();
    expect(await owner.tasks.wait(protectedId, 1000)).toMatchObject({ status: 'failed', stopReason: expect.stringContaining('"/source/build.log"') });
    expect(realpath).toHaveBeenCalledWith('/alias/build.log');
    expect(spawn).not.toHaveBeenCalled();
  });

  it('holds an unconfirmed launch rejection until its owning cleanup callback succeeds', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof controlledProcess>['proc']>();
    const host = session('launch-rejection-host', () => pending.promise);
    const shared = host.fx.get(ILocalHeavyTaskService);
    const next = controlledProcess(620);
    const spawn = vi.fn(async () => next.proc);
    const owner = session('launch-rejection-owner', spawn, shared);
    const pendingTool = host.run('late-rejection', { command: 'dotnet build', timeout: 1 }, { callerKind: 'user_shell' });
    await vi.waitFor(() => expect(shared.snapshot().items[0]?.phase).toBe('starting'));
    const id = shared.snapshot().items[0]!.taskId;
    const nextId = receiptId(await owner.run('next', { command: 'dotnet test', run_in_background: true }));
    expect(await pendingTool).toMatchObject({ isError: true });
    const retry = vi.fn(async () => {});
    pending.reject(new HostProcessLaunchCleanupError(new Error('test failure'), retry));
    await vi.waitFor(() => expect(host.tasks.getTask(id)?.stopReason).toContain('process launch failed'));
    expect(shared.snapshot()).toMatchObject({ active: 1, queued: 1 });
    expect(spawn).not.toHaveBeenCalled();
    expect(await host.tasks.stop(id)).toMatchObject({ status: 'failed' });
    expect(retry).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(owner.tasks.getTask(nextId)).toMatchObject({ status: 'running' }));
    next.finish();
  });

  it('releases a waiting session when the limit is raised and keeps existing permits on disable/re-enable', async () => {
    const p = controlledProcess(301);
    const q = controlledProcess(302);
    const a = session('reload-a', vi.fn(async () => p.proc));
    const shared = a.fx.get(ILocalHeavyTaskService);
    const b = session('reload-b', vi.fn(async () => q.proc), shared);
    receiptId(await a.run('a', { command: 'dotnet build', run_in_background: true }));
    const id = receiptId(await b.run('b', { command: 'dotnet test', run_in_background: true }));
    expect(shared.snapshot()).toMatchObject({ active: 1, queued: 1 });
    const config = a.fx.get(IConfigService);
    await config.set(LOCAL_HEAVY_TASKS_SECTION, { maxConcurrent: 2 }, ConfigTarget.Memory);
    await vi.waitFor(() => expect(b.tasks.getTask(id)).toMatchObject({ status: 'running' }));
    await config.set(LOCAL_HEAVY_TASKS_SECTION, { enabled: false }, ConfigTarget.Memory);
    expect(shared.snapshot()).toMatchObject({ enabled: false, active: 2 });
    await config.set(LOCAL_HEAVY_TASKS_SECTION, { enabled: true, maxConcurrent: 1 }, ConfigTarget.Memory);
    expect(shared.snapshot()).toMatchObject({ enabled: true, active: 2, maxConcurrent: 1 });
    p.finish(); q.finish();
  });
});
