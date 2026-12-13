import type { AgentTaskSettlement, AgentTaskSink, ProcessTaskInfo, ProcessTaskInfoBase, QueuedProcessTask } from '#/agent/task/types';
import type { QueuedProcessTaskControl } from '#/agent/task/task';
import type { LocalHeavyTaskAdmission, LocalHeavyTaskReason } from '#/app/localHeavyTasks/localHeavyTasks';
import { HostProcessError, HostProcessErrorCode, HostProcessLaunchCleanupError, type IHostProcess } from '#/os/interface/hostProcess';
import { abortable } from '#/_base/utils/abort';
import { ProcessTask, type ProcessTaskOutputCallback } from './process-task';

export class QueuedBashProcess implements QueuedProcessTask {
  readonly kind = 'process' as const;
  readonly idPrefix = 'bash';
  private process?: ProcessTask;
  private pendingSpawn = false;
  private retryLaunchCleanup?: () => Promise<void>;
  private cleanup?: Promise<void>;
  private observed?: AgentTaskSettlement;

  constructor(
    readonly command: string,
    readonly description: string,
    private readonly queuedAt: number,
    private readonly heavyReason: LocalHeavyTaskReason,
    private readonly toolCallId: string | undefined,
    private readonly admission: LocalHeavyTaskAdmission,
    private readonly releaseResources: () => void,
    readonly onDetach: () => void,
    private readonly onOutput?: ProcessTaskOutputCallback,
  ) {}

  start(sink: AgentTaskSink): Promise<void> {
    return this.process!.start(sink);
  }

  async launch(
    sink: AgentTaskSink,
    control: QueuedProcessTaskControl,
    beforeLaunch: (signal: AbortSignal) => Promise<void>,
    spawn: (signal: AbortSignal) => Promise<IHostProcess>,
    budgetMs: number,
    onStarted?: () => void,
  ): Promise<void> {
    const signal = AbortSignal.any([sink.signal, this.admission.signal]);
    const onAbort = () => {
      if (this.pendingSpawn || this.process !== undefined) this.admission.cleaning();
      else this.releaseResources();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      signal.throwIfAborted();
      await abortable(this.admission.admitted, signal);
      signal.throwIfAborted();
      await beforeLaunch(signal);
      signal.throwIfAborted();
      this.pendingSpawn = true;
      const deadline = AbortSignal.timeout(budgetMs);
      const spawnSignal = AbortSignal.any([signal, deadline]);
      let proc: IHostProcess;
      let spawnPromise: Promise<IHostProcess>;
      try {
        spawnPromise = spawn(spawnSignal);
      } catch (error) {
        this.pendingSpawn = false;
        throw error;
      }
      try {
        proc = await abortable(spawnPromise, spawnSignal);
      } catch (error) {
        if (!spawnSignal.aborted) {
          this.pendingSpawn = false;
          this.retainLaunchCleanup(error);
          throw error;
        }
        this.observed = signal.aborted ? { status: 'killed' } : {
          status: 'failed', stopReason: `Command failed to start process within ${budgetMs / 1000}s`,
        };
        this.admission.cleaning();
        await control.unconfirmedCleanup(this.pendingSpawnError());
        const late = await spawnPromise.catch((error: unknown) => {
          this.pendingSpawn = false;
          if (this.retainLaunchCleanup(error)) throw error;
          return undefined;
        });
        this.pendingSpawn = false;
        if (late !== undefined) {
          this.ownProcess(late);
          await this.forceStop();
        }
        if (late === undefined) this.releaseResources();
        control.confirmedCleanup();
        await sink.settle(this.observed);
        return;
      }
      this.pendingSpawn = false;
      this.ownProcess(proc);
      if (signal.aborted) {
        this.observed = { status: 'killed' };
        this.admission.cleaning();
        await this.forceStop();
        await sink.settle(this.observed);
        return;
      }
      try {
        this.admission.running(control.started());
        onStarted?.();
        await this.start({ ...sink, signal });
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === HostProcessErrorCode.KillFailed) throw error;
        this.observed = { status: signal.aborted ? 'killed' : 'failed', stopReason: error instanceof Error ? error.message : String(error) };
        await this.forceStop();
        throw error;
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      if (!this.pendingSpawn && this.process === undefined && this.retryLaunchCleanup === undefined) this.releaseResources();
    }
  }

  private ownProcess(proc: IHostProcess): void {
    this.process = new ProcessTask(proc, this.command, this.description, this.onOutput, this.releaseResources,
      { onCleaning: () => this.admission.cleaning() });
    try { proc.stdin.end(); } catch {}
  }

  releaseAdmission(): void {
    this.admission.release();
  }

  private retainLaunchCleanup(error: unknown): boolean {
    if (!(error instanceof HostProcessLaunchCleanupError)) return false;
    this.observed ??= { status: 'failed', stopReason: 'Process launch failed.' };
    this.retryLaunchCleanup = error.retryCleanup;
    this.admission.cleaning();
    return true;
  }

  forceStop(): Promise<void> {
    if (this.pendingSpawn) return Promise.reject(this.pendingSpawnError());
    if (this.cleanup !== undefined) return this.cleanup;
    const retry = this.retryLaunchCleanup;
    if (this.process === undefined && retry === undefined) return Promise.resolve();
    this.admission.cleaning();
    const stopping = retry === undefined ? this.process!.forceStop() : retry().then(() => {
      this.retryLaunchCleanup = undefined;
      this.releaseResources();
    });
    const cleanup = stopping.catch((error: unknown) => {
      throw new HostProcessError(HostProcessErrorCode.KillFailed, 'Could not confirm cleanup of a local heavy command.', { cause: error });
    }).finally(() => { this.cleanup = undefined; });
    this.cleanup = cleanup;
    return cleanup;
  }

  settledOutcome(): AgentTaskSettlement | undefined {
    return this.observed ?? this.process?.settledOutcome();
  }

  toInfo(base: ProcessTaskInfoBase): ProcessTaskInfo {
    return {
      ...(this.process?.toInfo(base) ?? { ...base, kind: 'process', command: this.command, exitCode: null }),
      queuedAt: this.queuedAt,
      heavyReason: this.heavyReason,
      toolCallId: this.toolCallId,
    };
  }

  private pendingSpawnError(): HostProcessError {
    return new HostProcessError(HostProcessErrorCode.KillFailed, 'Still waiting to confirm whether the process started.');
  }
}
