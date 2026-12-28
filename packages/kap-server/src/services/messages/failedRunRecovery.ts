import {
  IAgentLifecycleService, ISessionContext, ISessionIndex, ISessionManager, MAIN_AGENT_ID,
  type IAgentScopeHandle, type ISessionScopeHandle, type Scope,
} from '@kiki/agent-core-v2';
import { hasUnfinishedTurn, turnKey } from '@kiki/agent-core-v2/agent/loop/turnOps';
import { IAgentStateService } from '@kiki/agent-core-v2/agent/state/agentState';
import { readPersistedAgentRuntimeFacts } from '@kiki/agent-core-v2/session/agentRuntimeFacts';
import { classifyTransientTurnFailure, turnHasOnlyOriginalInput, type FailedRunRecoveryQuery, type FailedRunRecoveryResponse } from '@kiki/protocol';
import type { TranscriptTurn } from '@kiki/transcript';
import { readSessionViewTranscriptPage } from '../../transport/klient/sessionViewReads';
import { CanonicalEntityPreparingError } from '../history/historyCanonicalReader';
import type { PromptIngress } from '../promptIngress';
import type { TranscriptService } from '../transcript/transcriptService';
import { nonPreemptiveBusyReason } from './stoppedPrompt';

export function liveRecoveryState(session: ISessionScopeHandle, agent: IAgentScopeHandle) {
  const turns = agent.accessor.get(IAgentStateService).get(turnKey);
  return {
    lastEnded: turns.lastEnded,
    busy: hasUnfinishedTurn(turns) || nonPreemptiveBusyReason(session, agent) !== undefined,
  };
}

export async function readFailedRunRecovery(
  core: Scope, transcripts: TranscriptService, ingress: PromptIngress, sessionId: string,
  query: FailedRunRecoveryQuery, signal: AbortSignal,
  checkIngress: (agentId: string) => Promise<{ blocker: 'busy' | 'unverified' | undefined }> =
    (agentId) => ingress.checkRecovery(sessionId, agentId, signal),
): Promise<FailedRunRecoveryResponse> {
  const agentId = query.agent_id ?? MAIN_AGENT_ID;
  const manager = core.accessor.get(ISessionManager);
  const session = manager.get(sessionId);
  const lifecycle = session?.accessor.get(IAgentLifecycleService);
  const agent = lifecycle?.get(agentId);
  const context = session?.accessor.get(ISessionContext);
  const identify = async () => {
    if (agent !== undefined && session !== undefined) return liveRecoveryState(session, agent);
    const workspaceId = context?.workspaceId ?? (await core.accessor.get(ISessionIndex).get(sessionId, undefined, signal))?.workspaceId;
    if (workspaceId === undefined || context?.ephemeral === true) return undefined;
    return (await readPersistedAgentRuntimeFacts(core, workspaceId, sessionId, agentId, undefined, signal,
      { includeRecovery: true, sessionScope: context?.scope() })).recovery;
  };
  const initial = await identify();
  if (initial === undefined) return { kind: 'unverified' };
  if (initial.busy) return { kind: 'busy' };
  const ended = initial.lastEnded;
  if (ended === undefined || (query.turn_id !== undefined && query.turn_id !== ended.turnId) ||
      (ended.reason !== 'failed' && (ended.reason !== 'completed' || query.turn_id !== undefined)) ||
      (ended.reason === 'failed' && classifyTransientTurnFailure(ended.error?.message, ended.error) === undefined)) return { kind: 'stale' };

  const id = `t${ended.turnId}`;
  let page: Awaited<ReturnType<typeof readSessionViewTranscriptPage>>;
  let turn: TranscriptTurn | undefined;
  try {
    page = await readSessionViewTranscriptPage(transcripts, sessionId, { agentId, signal });
    turn = page?.items.find((item): item is TranscriptTurn => item.kind === 'turn' && item.turnId === id);
    const needsHeader = turn?.state !== ended.reason || turn.endedAt === undefined;
    if (needsHeader || (turn !== undefined && !hasCompleteStructure(turn))) {
      try {
        const exact = await transcripts.readCanonicalEntity(sessionId, agentId, { kind: 'turn', id }, signal) as TranscriptTurn | undefined;
        if (exact !== undefined && (needsHeader ||
            (exact.state === turn?.state && exact.endedAt === turn?.endedAt))) turn = exact;
      } catch (error) {
        if (needsHeader || !(error instanceof CanonicalEntityPreparingError) || signal.aborted) throw error;
      }
    }
  } catch (error) {
    if (error instanceof CanonicalEntityPreparingError && !signal.aborted) return { kind: 'unverified' };
    throw error;
  }
  const ingressCheck = context?.ephemeral === true ? undefined : await checkIngress(agentId);
  const ingressBlocker = ingressCheck?.blocker;
  if (ingressBlocker !== undefined) return { kind: ingressBlocker };
  if (manager.get(sessionId) !== session || lifecycle?.get(agentId) !== agent) return { kind: 'unverified' };
  const current = await identify();
  if (manager.get(sessionId) !== session || lifecycle?.get(agentId) !== agent || current === undefined) return { kind: 'unverified' };
  if (current.busy) return { kind: 'busy' };
  if (current.lastEnded?.turnId !== ended.turnId || current.lastEnded.reason !== ended.reason) return { kind: 'stale' };
  if (turn?.state !== ended.reason || turn.endedAt === undefined) return { kind: 'unverified' };
  if (query.ended_at !== undefined && turn.endedAt !== query.ended_at) return { kind: 'stale' };

  const hasStructure = hasCompleteStructure(turn);
  const provenHistory = page !== undefined && page.read?.readiness === 'ready' && page.coverage.kind !== 'unknown';
  if (ended.reason === 'completed') {
    if (!hasStructure) return { kind: 'unverified' };
    const hasResponse = turn.steps.at(-1)?.frames.some(frame => frame.kind === 'text' && frame.role === 'assistant' && (
      frame.text.trim() !== '' || (frame.attachmentIds?.length ?? 0) > 0 || frame.resourceLink !== undefined ||
      frame.contentRefs?.some(ref => ref.path[0] === 'text' || ref.path[0] === 'attachmentIds') === true));
    if (hasResponse) return { kind: 'stale' };
  }
  const messageId = hasStructure && turn.origin.kind === 'user'
    ? page?.prompts.find(prompt => prompt.promptId === turn.promptId)?.userMessageId ?? turn.message?.messageId : undefined;
  const replayMessageId = messageId !== undefined && page !== undefined && provenHistory && turnHasOnlyOriginalInput(turn) &&
    !page.tasks.some(task => task.ownerTurnId === turn.ordinal) ? messageId : undefined;
  return { kind: 'eligible', turn_id: ended.turnId, ended_at: turn.endedAt, state: ended.reason,
    replay_message_id: replayMessageId, compact_message_id: messageId };
}

function hasCompleteStructure(turn: TranscriptTurn): boolean {
  return turn.stepsPartial !== true && !turn.contentRefs?.some(ref => ref.path[0] === 'steps');
}
