import { classifyTransientTurnFailure, isTurnSetupInjection, turnHasOnlyOriginalInput } from '@kiki/protocol';
import type { TranscriptTurn } from '@kiki/transcript';
import { normalizeTurnId } from './transcript/project';
import type { SessionViewState } from './transcript/types';

export { classifyTransientTurnFailure, type TransientTurnFailure } from '@kiki/protocol';
export type FailedTurnRecoveryKind = 'retry' | 'continue';

export function failedTurnRecoveryKind(
  state: Pick<SessionViewState, 'blocks' | 'incompleteTurnIds' | 'nonUserTurnIds' | 'turnTail'>,
  tail = state.turnTail,
): FailedTurnRecoveryKind | undefined {
  if (tail?.state !== 'failed' || state.turnTail?.state !== 'failed' || state.turnTail.endedAt !== tail.endedAt ||
      normalizeTurnId(state.turnTail.turnId) !== normalizeTurnId(tail.turnId) ||
      classifyTransientTurnFailure(tail.error, tail.errorDetails) === undefined) return undefined;
  const turnId = normalizeTurnId(tail.turnId);
  if (state.incompleteTurnIds.some((id) => normalizeTurnId(id) === turnId) ||
      state.nonUserTurnIds?.some((id) => normalizeTurnId(id) === turnId) === true) return 'continue';
  let hasOriginalUser = false;
  for (const block of state.blocks) {
    const blockTurnId = block.kind === 'subagent' ? block.parentTurnId : 'turnId' in block ? block.turnId : undefined;
    if (normalizeTurnId(blockTurnId) !== turnId) continue;
    switch (block.kind) {
      case 'assistant':
        if (block.text.trim() !== '' || (block.media?.length ?? 0) > 0) return 'continue';
        break;
      case 'tool':
        // A running tool row can be created by streamed arguments before the tool starts.
        if (block.startedAt !== undefined || block.status === 'done' || block.status === 'error' ||
            block.args !== undefined || (block.agentRefs?.length ?? 0) > 0 ||
            block.output !== undefined || block.outputPending === true || block.progressText !== undefined) return 'continue';
        break;
      case 'shell':
      case 'subagent':
        return 'continue';
      case 'message':
        if (block.origin === 'send_message' || (block.origin === 'ordinary_final' && (block.text.trim() !== '' || block.attachments.length > 0))) return 'continue';
        break;
      case 'user':
        if (hasOriginalUser || block.agentMessage !== undefined) return 'continue';
        hasOriginalUser = true;
        break;
      case 'system':
        if (block.taskId !== undefined) return 'continue';
        break;
    }
  }
  // A task notification that woke the agent is already in its context. It is not a replayable user message.
  return hasOriginalUser ? 'retry' : 'continue';
}

export function canReplayFailedTurn(turn: TranscriptTurn, mode: 'ordinary' | 'non-preemptive' = 'ordinary'): boolean {
  if (mode === 'non-preemptive') return turnHasOnlyOriginalInput(turn);
  if (turn.origin.kind !== 'user' || turn.stepsPartial === true) return false;
  if (turn.contentRefs?.some((ref) => ref.path[0] === 'steps') === true) return false;
  return !turn.steps.some((step) => step.frames.some((frame) => {
    if (frame.kind === 'tool') {
      return frame.startedAt !== undefined || frame.state === 'done' || frame.state === 'error' ||
        frame.input !== undefined || frame.output !== undefined || frame.progress !== undefined ||
        frame.taskId !== undefined || (frame.agentRefs?.length ?? 0) > 0 ||
        frame.contentRefs?.some((ref) => ref.path[0] === 'output') === true;
    }
    if (frame.kind !== 'text') return false;
    if (frame.role === 'user') {
      const messageId = frame.delivery?.messageId ?? frame.part?.messageId;
      if (frame.taskId !== undefined) return true;
      if (isTurnSetupInjection(frame.origin)) return false;
      return messageId === undefined || messageId !== turn.message?.messageId;
    }
    return frame.text.trim() !== '' || (frame.attachmentIds?.length ?? 0) > 0 || frame.resourceLink !== undefined ||
      frame.contentRefs?.some((ref) => ref.path[0] === 'text') === true;
  }));
}
