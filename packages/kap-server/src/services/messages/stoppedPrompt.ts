import {
  IAgentExecutionService, IAgentLoopService, IAgentPromptService, IAgentTaskService, IWireService,
  type IAgentScopeHandle, type ISessionScopeHandle,
} from '@kiki/agent-core-v2';
import { turnKey } from '@kiki/agent-core-v2/agent/loop/turnOps';
import { IAgentStateService } from '@kiki/agent-core-v2/agent/state/agentState';
import { editableMessageContentSchema, turnHasOnlyOriginalInput, type StoppedPromptResponse } from '@kiki/protocol';
import type { AgentTranscript, TranscriptTurn } from '@kiki/transcript';
import type { TranscriptService } from '../transcript/transcriptService';
import { targetAgentBusyReason } from './stopActiveWork';

type StoppedPromptProof = Exclude<StoppedPromptResponse, { kind: 'edit' }>;

export function nonPreemptiveBusyReason(session: ISessionScopeHandle, agent: IAgentScopeHandle): string | undefined {
  const reason = targetAgentBusyReason(session, agent, { includeLaunching: true });
  if (reason !== undefined) return reason;
  const prompts = agent.accessor.get(IAgentPromptService);
  if (prompts.hasQueuedWork() || prompts.list().pending.length > 0) return 'queued_prompt';
  const loop = agent.accessor.get(IAgentLoopService).status();
  if (loop.state !== 'idle' || loop.hasPendingRequests || loop.pendingTurnIds.length > 0 ||
      loop.finalizing || loop.persistenceFailure !== undefined || loop.executionPaused) return 'active_turn';
  if (agent.accessor.get(IAgentExecutionService).status().state !== 'idle') return 'active_execution';
  const tasks = agent.accessor.get(IAgentTaskService);
  if (tasks.hasUnfinishedWork(true) || tasks.hasPendingWakeNotification?.() === true || tasks.list(true).length > 0) {
    return 'background_task';
  }
  return undefined;
}

export function isLatestEndedTurn(agent: IAgentScopeHandle, turnId: number, reason: 'cancelled' | 'failed'): boolean {
  const ended = agent.accessor.get(IAgentStateService).get(turnKey).lastEnded;
  return ended?.turnId === turnId && ended.reason === reason;
}

export function turnHasNoEffectiveProgress(turn: TranscriptTurn, transcript: AgentTranscript): boolean {
  return turnHasOnlyOriginalInput(turn) && ![...transcript.getTasks().values()].some(task => task.ownerTurnId === turn.ordinal);
}

export function isStoppedTurn(
  agent: IAgentScopeHandle,
  transcript: AgentTranscript,
  turn: TranscriptTurn,
  promptId: string,
  userMessageId: string,
): boolean {
  const identity = agent.accessor.get(IAgentPromptService).lookup(promptId);
  const prompt = transcript.getPrompt(promptId);
  return identity?.terminal?.state === 'cancelled' && identity.terminal.result?.type === 'cancelled' &&
    identity.turnId === turn.ordinal && identity.terminal.turnId === turn.ordinal && !identity.steered && !identity.steerAccepted &&
    prompt?.status === 'aborted' && prompt.userMessageId === userMessageId && prompt.steeredAt === undefined &&
    turn.promptId === promptId && turn.state === 'cancelled' && isUserStoppedTurn(turn, transcript) &&
    turnHasNoEffectiveProgress(turn, transcript);
}

function isUserStoppedTurn(turn: TranscriptTurn, transcript: AgentTranscript): boolean {
  if (turn.cancellation !== undefined) return turn.cancellation === 'user';
  return transcript.getItems().some((item) =>
    item.kind === 'marker' && item.markerId === `turn:${turn.ordinal}:interruption` && item.marker === 'interruption');
}

export async function inspectStoppedPrompt(
  transcripts: TranscriptService,
  session: ISessionScopeHandle,
  agent: IAgentScopeHandle,
  promptId: string,
  signal: AbortSignal,
): Promise<StoppedPromptProof> {
  const prompts = agent.accessor.get(IAgentPromptService);
  const identity = prompts.lookup(promptId);
  if (identity === undefined) return { kind: 'unavailable' };
  if (identity.terminal === undefined) return { kind: 'pending' };
  if (identity.terminal.state !== 'cancelled' || identity.steered || identity.steerAccepted) return { kind: 'unavailable' };
  await agent.accessor.get(IWireService).flush();
  if (transcripts.forSessionLive(session.id, { tailFirst: true }) === undefined) return { kind: 'unavailable' };
  const transcript = await transcripts.ensureAgentHistory(session.id, agent.id, { tailFirst: true, signal });
  const prompt = transcript?.getPrompt(promptId);
  if (transcript === undefined || prompt === undefined || prompt.steeredAt !== undefined || prompt.steerAccepted ||
      prompt.originKind === 'cron_job' || prompt.contentRefs?.length) return { kind: 'unavailable' };
  const content = editableMessageContentSchema.array().min(1).safeParse(prompt.content);
  if (!content.success) return { kind: 'unavailable' };
  const result = { kind: 'retrieve' as const, prompt_id: promptId, turn_id: identity.turnId,
    user_message_id: prompt.userMessageId, content: content.data };
  if (identity.turnId === undefined) {
    return prompt.status === 'aborted' && prompt.abortedBeforeStart === true ? result : { kind: 'unavailable' };
  }
  const turnId = `t${identity.turnId}`;
  let turn = transcript.getTurn(turnId);
  if (turn?.state === 'running' || prompt.status === 'running') return { kind: 'pending' };
  if (turn === undefined || turn.stepsPartial === true || turn.contentRefs?.some((ref) => ref.path[0] === 'steps')) {
    turn = await transcripts.readCanonicalEntity(session.id, agent.id, { kind: 'turn', id: turnId }, signal) as TranscriptTurn | undefined;
  }
  if (turn === undefined || prompt.userMessageId === undefined || !isStoppedTurn(agent, transcript, turn, promptId, prompt.userMessageId)) {
    return { kind: 'unavailable' };
  }
  return result;
}
