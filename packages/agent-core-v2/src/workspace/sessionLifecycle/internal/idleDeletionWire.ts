import type { Draft } from 'immer';
import { z } from 'zod';

import { ContextAppendLoopEvent, ContextAppendMessage } from '#/agent/contextMemory/contextEvents';
import { ExternalActivity } from '#/agent/execution/externalClientEvents';
import { GoalForked } from '#/agent/goal/goalOps';
import { PromptOutcomeCommitted } from '#/agent/prompt/promptReplay';
import { PromptAborted, PromptCompleted, PromptLaunchCommitted, PromptSteered } from '#/agent/prompt/promptService';
import { hasUnfinishedTurn, turnKey, TurnEnded, TurnPrompt, TurnSteer, type TurnModelState } from '#/agent/loop/turnOps';
import { event2FromRecord } from '#/app/event/event2';
import type { FoldContext } from '#/state/state';
import type { WireRecord } from '#/wire/record';

const turnFolds = new Map([...turnKey.replayable.folds].map(([event, fold]) => [event.type, { event, fold }]));
const replayContext: FoldContext = {
  silent: true,
  emit: () => {},
  checkpoint: () => {},
  clearCheckpoints: () => {},
  undoToCheckpoint: () => {},
};

const idleDeletionExecutionTypes = new Set([
  ...turnFolds.keys(),
  PromptLaunchCommitted.type,
  PromptAborted.type,
  PromptCompleted.type,
  PromptOutcomeCommitted.type,
  PromptSteered.type,
]);

const promptOutcomeTerminalSchema = z.object({
  promptId: z.string().min(1),
  state: z.enum(['completed', 'failed', 'cancelled', 'blocked']),
  turnId: z.number().int().nonnegative().optional(),
  result: z.object({ type: z.enum(['completed', 'failed', 'cancelled']) }).optional(),
}).refine(terminal => terminal.result === undefined || terminal.result.type === terminal.state);

function promptIdOf(record: WireRecord): string | undefined {
  const id = record['promptId'] === undefined ? record['id'] : record['promptId'];
  if (typeof id !== 'string' || id.length === 0) return undefined;
  return record['id'] === undefined || record['id'] === id ? id : undefined;
}

export interface IdleDeletionForkBoundary {
  readonly messageId: string;
  readonly forkedAt: number;
}

export class IdleDeletionWireExecution {
  private turnState = turnKey.initial();
  private readonly unmatchedLaunches = new Set<string>();
  private readonly activePromptTurns = new Map<string, number>();
  private forkInput: { readonly line: number; readonly turnId: number } | undefined;
  private forkBoundaryConsumed = false;
  private inheritedForkTurnVerified = false;
  private inheritedForkCutAt: number | undefined;

  constructor(private readonly queuedPrompts: Set<string>, private readonly forkBoundary?: IdleDeletionForkBoundary) {}

  acceptsType(type: string): boolean {
    return idleDeletionExecutionTypes.has(type) || (this.forkBoundary !== undefined && !this.forkBoundaryConsumed &&
      (type === ContextAppendMessage.type || type === GoalForked.type));
  }

  accept(record: WireRecord, line: number): boolean {
    if (this.forkBoundary !== undefined && !this.forkBoundaryConsumed) {
      if (record.type === ContextAppendMessage.type) {
        const event = event2FromRecord(ContextAppendMessage, record) as ContextAppendMessage | undefined;
        if (event?.message.role === 'user' && event.message.id === this.forkBoundary.messageId) {
          const turnId = event.delivery?.turnId ?? this.activePromptTurns.get(this.forkBoundary.messageId);
          if (turnId !== undefined) this.forkInput = { line, turnId };
        }
        return true;
      }
      if (record.type === GoalForked.type) {
        const input = this.forkInput;
        if (input?.line === line - 1 && typeof record.time === 'number' && Number.isFinite(record.time) &&
          record.time >= 0 && record.time <= this.forkBoundary.forkedAt) {
          const open = this.turnState.openTurnIds;
          if (open?.includes(input.turnId) === true) {
            this.turnState = { ...this.turnState, openTurnIds: open.filter(id => id !== input.turnId) };
            for (const [promptId, turnId] of this.activePromptTurns) {
              if (turnId === input.turnId) this.activePromptTurns.delete(promptId);
            }
            this.inheritedForkTurnVerified = true;
            this.inheritedForkCutAt = record.time;
          }
          this.forkBoundaryConsumed = true;
        }
        return true;
      }
    }
    if (record.type === PromptLaunchCommitted.type || record.type === TurnPrompt.type || record.type === TurnSteer.type ||
      record.type === ContextAppendLoopEvent.type || record.type === ExternalActivity.type) this.inheritedForkCutAt = undefined;
    const turnFold = turnFolds.get(record.type);
    if (turnFold !== undefined) {
      const event = event2FromRecord(turnFold.event, record);
      if (event === undefined) return false;
      const assignedId = event instanceof TurnPrompt ? event.turnId ?? this.turnState.nextTurnId
        : event instanceof TurnSteer ? event.turnId : undefined;
      const completedOwnTurnAt = this.inheritedForkTurnVerified && event instanceof TurnEnded && event.reason === 'completed' &&
        this.turnState.openTurnIds?.includes(event.turnId) === true && typeof record.time === 'number' &&
        Number.isFinite(record.time) && record.time >= 0 ? record.time : undefined;
      this.turnState = turnFold.fold(this.turnState as Draft<TurnModelState>, event, replayContext) ?? this.turnState;
      if (completedOwnTurnAt !== undefined && !hasUnfinishedTurn(this.turnState)) {
        this.inheritedForkCutAt = completedOwnTurnAt;
      }
      const open = this.turnState.openTurnIds;
      if (assignedId !== undefined && open?.includes(assignedId) === true &&
        (event instanceof TurnPrompt || event instanceof TurnSteer) && event.promptId !== undefined) {
        this.transferToTurn(event.promptId, assignedId);
      }
      for (const [promptId, turnId] of this.activePromptTurns) {
        if (open?.includes(turnId) !== true) this.activePromptTurns.delete(promptId);
      }
      return true;
    }

    if (record.type === PromptSteered.type) {
      const event = event2FromRecord(PromptSteered, record) as PromptSteered | undefined;
      if (event === undefined) return false;
      const turnId = this.activePromptTurns.get(event.activePromptId)
        ?? event.promptIds.map(id => this.activePromptTurns.get(id)).find(id => id !== undefined);
      if (turnId !== undefined) {
        for (const promptId of event.promptIds) this.transferToTurn(promptId, turnId);
      }
      return true;
    }

    if (record.type === PromptOutcomeCommitted.type) {
      const terminal = promptOutcomeTerminalSchema.safeParse(record['terminal']);
      if (!terminal.success) return false;
      const id = terminal.data.promptId;
      if ((record['promptId'] !== undefined || record['id'] !== undefined) && promptIdOf(record) !== id) return false;
      this.settlePrompt(id);
    } else if (record.type === PromptLaunchCommitted.type || record.type === PromptCompleted.type || record.type === PromptAborted.type) {
      const id = promptIdOf(record);
      if (id === undefined) return false;
      const eventClass = record.type === PromptLaunchCommitted.type ? PromptLaunchCommitted
        : record.type === PromptCompleted.type ? PromptCompleted : PromptAborted;
      if (!eventClass.schema.safeParse({ ...record, promptId: id }).success) return false;
      if (record.type === PromptLaunchCommitted.type) {
        this.queuedPrompts.delete(id);
        this.unmatchedLaunches.add(id);
      } else {
        this.settlePrompt(id);
      }
    }
    return true;
  }

  inheritedForkInterruptionCutoff(): number | undefined {
    return this.inheritedForkCutAt;
  }

  unsettledReasons(): string[] {
    const reasons: string[] = [];
    if (this.unmatchedLaunches.size > 0) reasons.push(`unmatched_prompt_launches:${this.unmatchedLaunches.size}`);
    if (hasUnfinishedTurn(this.turnState)) reasons.push('open_turns');
    return reasons;
  }

  private settlePrompt(promptId: string): void {
    this.queuedPrompts.delete(promptId);
    this.unmatchedLaunches.delete(promptId);
  }

  private transferToTurn(promptId: string, turnId: number): void {
    this.settlePrompt(promptId);
    this.activePromptTurns.set(promptId, turnId);
  }
}
