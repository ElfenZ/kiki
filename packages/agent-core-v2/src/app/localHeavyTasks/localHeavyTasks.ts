import { createDecorator } from '#/_base/di/instantiation';

export type LocalHeavyTaskReason = 'builtin' | 'agent' | 'rule';
export type LocalHeavyTaskPhase = 'queued' | 'starting' | 'running' | 'cleaning';

export interface LocalHeavyTaskSnapshotItem {
  readonly sessionId: string;
  readonly agentId: string;
  readonly taskId: string;
  readonly toolCallId?: string;
  readonly phase: LocalHeavyTaskPhase;
  readonly queuedAt: number;
  readonly startedAt?: number;
  readonly reason: LocalHeavyTaskReason;
}

export interface LocalHeavyTaskSnapshot {
  readonly enabled: boolean;
  readonly maxConcurrent: number;
  readonly active: number;
  readonly queued: number;
  readonly items: readonly LocalHeavyTaskSnapshotItem[];
}

export interface LocalHeavyTaskAdmission {
  readonly signal: AbortSignal;
  readonly admitted: Promise<void>;
  ready(tryStart: () => boolean): void;
  running(startedAt: number): void;
  cleaning(): void;
  release(): void;
}

export interface ILocalHeavyTaskService {
  readonly _serviceBrand: undefined;
  snapshot(): LocalHeavyTaskSnapshot;
  classify(workspaceId: string, command: string, marked: boolean): LocalHeavyTaskReason | undefined;
  enqueue(item: Omit<LocalHeavyTaskSnapshotItem, 'phase' | 'startedAt'>): LocalHeavyTaskAdmission;
  wake(): void;
}

export const ILocalHeavyTaskService = createDecorator<ILocalHeavyTaskService>('localHeavyTaskService');
