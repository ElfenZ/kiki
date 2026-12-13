import { Disposable } from '#/_base/di/lifecycle';
import { IInstantiationService } from '#/_base/di/instantiation';
import { registerScopedService, ScopeActivation } from '#/_base/di/scope';
import { Error2 } from '#/_base/errors/errors';
import { IConfigService } from '#/app/config/config';
import { LifecycleScope } from '#/app/scopes';
import { TaskErrors } from '#/agent/task/errors';
import { classifyLocalHeavyCommand } from './classify';
import { DEFAULT_LOCAL_HEAVY_TASKS_CONFIG, LOCAL_HEAVY_TASKS_SECTION, type LocalHeavyTasksConfig } from './configSection';
import { ILocalHeavyTaskService, type LocalHeavyTaskAdmission, type LocalHeavyTaskSnapshot, type LocalHeavyTaskSnapshotItem } from './localHeavyTasks';

const MAX_WAITING_TASKS = 128;

interface Entry {
  item: LocalHeavyTaskSnapshotItem;
  readonly owner: AbortController;
  readonly deferred: ReturnType<typeof Promise.withResolvers<void>>;
  tryStart?: () => boolean;
}

export class LocalHeavyTaskService extends Disposable implements ILocalHeavyTaskService {
  declare readonly _serviceBrand: undefined;
  private settings: LocalHeavyTasksConfig;
  private readonly entries = new Set<Entry>();
  private waiting = 0;
  private active = 0;
  private closing = false;
  private draining = false;

  constructor(@IConfigService config: IConfigService, @IInstantiationService app: IInstantiationService) {
    super();
    const read = () => config.get<LocalHeavyTasksConfig>(LOCAL_HEAVY_TASKS_SECTION) ?? DEFAULT_LOCAL_HEAVY_TASKS_CONFIG;
    this.settings = read();
    this._register(config.onDidSectionChange(({ domain }) => {
      if (domain !== LOCAL_HEAVY_TASKS_SECTION) return;
      this.settings = read();
      this.wake();
    }));
    this._register(app.onWillDispose(() => this.close()));
  }

  snapshot(): LocalHeavyTaskSnapshot {
    return {
      enabled: this.settings.enabled,
      maxConcurrent: this.settings.maxConcurrent,
      active: this.active,
      queued: this.waiting,
      items: [...this.entries].map(({ item }) => ({ ...item })),
    };
  }

  classify(workspaceId: string, command: string, marked: boolean) {
    if (!this.settings.enabled) return undefined;
    return classifyLocalHeavyCommand(workspaceId, command, marked, this.settings.rules);
  }

  enqueue(identity: Omit<LocalHeavyTaskSnapshotItem, 'phase' | 'startedAt'>): LocalHeavyTaskAdmission {
    if (this.closing) throw new DOMException('Local heavy-task scheduler is shutting down.', 'AbortError');
    if (this.waiting >= MAX_WAITING_TASKS) {
      throw new Error2(TaskErrors.codes.TASK_LIMIT_EXCEEDED, 'The local heavy-task queue is full; command was not started.', {
        details: { queued: this.waiting, max: MAX_WAITING_TASKS },
      });
    }
    const { sessionId, agentId, taskId, toolCallId, queuedAt, reason } = identity;
    const entry: Entry = {
      item: { sessionId, agentId, taskId, toolCallId, queuedAt, reason, phase: 'queued' },
      owner: new AbortController(),
      deferred: Promise.withResolvers(),
    };
    void entry.deferred.promise.catch(() => {});
    this.entries.add(entry);
    this.waiting++;
    const release = () => this.release(entry);
    return {
      signal: entry.owner.signal,
      admitted: entry.deferred.promise,
      ready: (tryStart) => {
        entry.tryStart = tryStart;
        this.wake();
      },
      running: (startedAt) => {
        entry.item = { ...entry.item, phase: 'running', startedAt };
      },
      cleaning: () => {
        entry.item = { ...entry.item, phase: 'cleaning' };
      },
      release,
    };
  }

  wake(): void {
    if (this.closing || this.draining) return;
    this.draining = true;
    try {
      for (const entry of this.entries) {
        if (this.settings.enabled && this.active >= this.settings.maxConcurrent) break;
        if (entry.item.phase !== 'queued' || entry.tryStart === undefined) continue;
        try {
          if (!entry.tryStart()) continue;
          entry.tryStart = undefined;
          entry.item = { ...entry.item, phase: 'starting' };
          this.waiting--;
          this.active++;
          entry.deferred.resolve();
        } catch (error) {
          entry.deferred.reject(error);
          this.release(entry);
        }
      }
    } finally {
      this.draining = false;
    }
  }

  private release(entry: Entry): void {
    if (!this.entries.delete(entry)) return;
    if (entry.item.phase === 'queued') {
      this.waiting--;
      entry.deferred.reject(new DOMException('Command cancelled before admission.', 'AbortError'));
    } else {
      this.active--;
    }
    this.wake();
  }

  private close(): void {
    if (this.closing) return;
    this.closing = true;
    for (const entry of this.entries) {
      entry.owner.abort(new DOMException('Local heavy-task scheduler is shutting down.', 'AbortError'));
      if (entry.item.phase === 'queued') this.release(entry);
    }
  }

  override dispose(): void | Promise<void> {
    this.close();
    return super.dispose();
  }
}

registerScopedService(LifecycleScope.App, ILocalHeavyTaskService, LocalHeavyTaskService, ScopeActivation.OnScopeCreated, 'localHeavyTasks');
