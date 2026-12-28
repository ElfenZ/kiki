import { ErrorCode, type FailedRunModelSwitch, type FailedRunRecoveryResponse, type ModelSwitchThinkingPreview } from '@kiki/protocol';
import { randomUuid } from '@kiki/session-core/util';
import type { Locale } from '@kiki/session-core/i18n';
import {
  classifyTransientTurnFailure,
  failedTurnRecoveryKind,
  readInHistoryLane,
  type SessionController,
  type TurnTailInfo,
  type UserBlock,
} from '@kiki/session-core/session';
import { API_CODES, extractApiErrorCode, isUnconfirmedTransportError } from '@kiki/session-core/transport';
import type { KikiClient, ModelSwitchInput, ModelSwitchMode, ModelSwitchReceipt } from './client';

export interface FailedSubagentRun {
  readonly sessionId: string;
  readonly ownerAgentId: string;
  readonly agentId: string;
  readonly taskId: string;
  readonly locale?: Locale;
  readonly readOnly?: boolean;
}

interface FailedTurnTarget {
  readonly controller: Pick<SessionController, 'sessionId' | 'getAgentState' | 'regenerateMessage'>;
  readonly sessionId: string;
  readonly agentId: string;
  readonly tail: TurnTailInfo;
  readonly userBlock?: UserBlock;
  readonly locale?: Locale;
  readonly readOnly?: boolean;
}

export type FailedRunTarget = (FailedTurnTarget & { readonly kind: 'turn' }) | (FailedSubagentRun & { readonly kind: 'subagent' });
export type FailedRunRecoveryResult = 'submitted' | 'stale' | 'cancelled' | 'busy' | 'unverified';
type RecoveryBlocker = 'stale' | 'busy' | 'unverified';
type EligibleRecovery = Extract<FailedRunRecoveryResponse, { kind: 'eligible' }>;

export class FailedRunSwitchError extends Error {
  constructor(readonly reason: 'unsupported' | 'incompatible' | 'capacity' | 'afterSwitch',
    readonly model?: string, cause?: unknown) {
    super(reason, { cause });
    this.name = 'FailedRunSwitchError';
  }
}

export class UnconfirmedRecoveryError extends Error {
  constructor(cause: unknown) {
    super('Recovery delivery could not be confirmed', { cause });
    this.name = 'UnconfirmedRecoveryError';
  }
}

function recoveryPrompt(locale: Locale = 'en'): string {
  return locale === 'zh'
    ? '接着刚才的工作继续，保留已完成的部分。先核查结果未知的工具操作；无法确认就说明，不要重做。'
    : 'Continue the interrupted work and keep what is already done. Check any tool action with an unknown result first; if it cannot be verified, report it without repeating it.';
}

interface CompletedRecoverySwitch {
  readonly operationId: string;
  readonly model: string;
  readonly thinking: string;
}

interface RecoveryPlan {
  readonly promptId: string;
  readonly turn: EligibleRecovery;
  readonly taskId?: string;
  readonly replayMessageId?: string;
  readonly compactMessageId?: string;
  readonly submit: (switched?: CompletedRecoverySwitch) => Promise<FailedRunRecoveryResult>;
}

const recoveries = new WeakMap<KikiClient['klient'], { activeAgents: Set<string>; incidents: Set<string> }>();

export function canRecoverFailedSubagentRun(target: FailedSubagentRun, error?: string, errorDetails?: string): boolean {
  return hasSubagentRunIdentity(target) && classifyTransientTurnFailure(error, errorDetails) !== undefined;
}

function hasSubagentRunIdentity(target: FailedSubagentRun): boolean {
  const { readOnly, sessionId, ownerAgentId, agentId, taskId } = target;
  return !readOnly && sessionId !== '' && ownerAgentId !== '' && agentId !== '' && agentId !== 'main' && agentId !== ownerAgentId && taskId !== '';
}

async function runOnce(
  client: KikiClient,
  target: { sessionId: string; agentId: string },
  validate: () => Promise<RecoveryPlan | RecoveryBlocker>,
  switchForRetry?: (plan: RecoveryPlan, assertCurrent: (allowCancelled?: boolean) => void) => Promise<CompletedRecoverySwitch | 'cancelled'>,
  signal?: AbortSignal,
): Promise<FailedRunRecoveryResult> {
  let recovery = recoveries.get(client.klient);
  if (recovery === undefined) {
    recovery = { activeAgents: new Set(), incidents: new Set() };
    recoveries.set(client.klient, recovery);
  }
  const agentKey = JSON.stringify([client.baseUrl, target.sessionId, target.agentId]);
  if (recovery.activeAgents.has(agentKey)) return 'busy';
  recovery.activeAgents.add(agentKey);
  let incidentKey: string | undefined;
  let switched: CompletedRecoverySwitch | undefined;
  try {
    const assertConnection = client.klient.captureOperation?.();
    const assertCurrent = (allowCancelled = false) => {
      assertConnection?.();
      if (!allowCancelled) signal?.throwIfAborted();
    };
    assertCurrent();
    const plan = await validate();
    assertCurrent();
    if (typeof plan === 'string') return plan;
    const key = JSON.stringify([agentKey, plan.promptId]);
    if (recovery.incidents.has(key)) return 'stale';
    let ready = plan;
    if (switchForRetry !== undefined) {
      const result = await switchForRetry(plan, assertCurrent);
      if (result === 'cancelled') return 'cancelled';
      switched = result;
      assertCurrent();
      const current = await validate();
      assertCurrent();
      if (typeof current === 'string') throw new FailedRunSwitchError('afterSwitch', switched.model, { reason: current });
      if (current.promptId !== plan.promptId || current.turn.turn_id !== plan.turn.turn_id ||
          current.turn.ended_at !== plan.turn.ended_at) throw new FailedRunSwitchError('afterSwitch', switched.model);
      ready = current;
    }
    recovery.incidents.add(key);
    incidentKey = key;
    const result = await ready.submit(switched);
    if (switched !== undefined && result !== 'submitted') throw new FailedRunSwitchError('afterSwitch', switched.model, { reason: result });
    return result;
  } catch (error) {
    const code = extractApiErrorCode(error);
    const uncertain = code === ErrorCode.PROMPT_ID_CONFLICT || isUnconfirmedTransportError(error) ||
      code === undefined || code <= 0 || (code >= 500 && code < 600) || code >= 50000;
    // An uncertain delivery may already be running. A fresh connection also uses the same server key.
    if (incidentKey !== undefined) {
      if (uncertain && !(error instanceof FailedRunSwitchError)) {
        throw new UnconfirmedRecoveryError(switched === undefined ? error : new FailedRunSwitchError('afterSwitch', switched.model, error));
      }
      recovery.incidents.delete(incidentKey);
    }
    let blocker: RecoveryBlocker | undefined;
    if (code === ErrorCode.SESSION_BUSY) {
      const details = (error as { details?: { recovery?: string } }).details;
      blocker = details?.recovery === 'unverified' ? 'unverified' : 'busy';
    } else if (isMissingTaskEvidence(code) || code === API_CODES.MESSAGE_ACTION_UNAVAILABLE || code === API_CODES.SESSION_CURSOR_MISMATCH) {
      blocker = 'stale';
    }
    if (switched !== undefined) {
      if (error instanceof FailedRunSwitchError) throw error;
      throw new FailedRunSwitchError('afterSwitch', switched.model, blocker === undefined ? error : { reason: blocker, cause: error });
    }
    if (signal?.aborted && !(error instanceof UnconfirmedRecoveryError)) return 'cancelled';
    if (blocker !== undefined) return blocker;
    throw error;
  } finally {
    recovery.activeAgents.delete(agentKey);
  }
}

function isMissingTaskEvidence(code: number | undefined): boolean {
  return code === 404 || code === ErrorCode.SESSION_NOT_FOUND || code === ErrorCode.TASK_NOT_FOUND;
}

async function readRecoveryEvidence(client: KikiClient, sessionId: string, agentId: string, tail?: TurnTailInfo, signal?: AbortSignal): Promise<FailedRunRecoveryResponse> {
  try {
    return await client.readFailedRunRecovery(sessionId, { agent_id: agentId,
      turn_id: tail === undefined ? undefined : Number(canonicalTurnId(tail.turnId)), ended_at: tail?.endedAt }, signal);
  } catch (error) {
    const code = extractApiErrorCode(error);
    if (code === 404) return { kind: 'unverified' };
    if (code === ErrorCode.SESSION_NOT_FOUND) return { kind: 'stale' };
    throw error;
  }
}

type SubagentRunBinding = NonNullable<Awaited<ReturnType<KikiClient['getSubagentRunBinding']>>>;

async function readFailedTask(client: KikiClient, target: FailedSubagentRun): Promise<{ error?: string; receiptPresent: boolean } | undefined> {
  const { sessionId, ownerAgentId, agentId, taskId } = target;
  try {
    const task = await client.getTask(sessionId, taskId, { agent_id: ownerAgentId, with_output: true, output_bytes: 1024 });
    if (task.id !== taskId || task.session_id !== sessionId || task.kind !== 'subagent' || task.agent_id !== agentId ||
        task.status !== 'failed' || task.cleanup_pending === true) return undefined;
    return {
      error: task.stop_reason,
      receiptPresent: (task.output_preview?.trim() ?? '') !== '' || (task.output_bytes ?? 0) > 0 ||
        (task.total_bytes ?? 0) > 0 || (task.receipt?.bytes ?? 0) > 0 || task.receipt_verification === 'invalid',
    };
  } catch (error) {
    if (!isMissingTaskEvidence(extractApiErrorCode(error))) throw error;
    if (ownerAgentId === 'main') return undefined;
  }

  // A released nested owner cannot always answer getTask. Its exact transcript detail
  // can still read the persisted task, without waking the owner or scanning other tasks.
  const { transcript } = client.sessionView(sessionId);
  const read = transcript.detail?.bind(transcript);
  if (read === undefined) return undefined;
  const detail = await readInHistoryLane(client.sessions, () => read({ agentId: ownerAgentId, id: taskId, kind: 'task' }), undefined, 'high');
  if (detail.kind !== 'task' || detail.session_id !== sessionId || detail.agent_id !== ownerAgentId || detail.read?.readiness !== 'ready') return undefined;
  const task = detail.task;
  if (task.taskId !== taskId || task.ownerAgentId !== ownerAgentId || task.kind !== 'subagent' || task.agentId !== agentId || task.state !== 'failed') return undefined;
  return {
    error: task.stateReason ?? task.error,
    receiptPresent: task.outputTail.trim() !== '' || (task.resultSummary?.trim() ?? '') !== '' || (task.receipt?.bytes ?? 0) > 0 ||
      task.receiptVerification === 'invalid' || task.contentRefs?.some((ref) => ref.path[0] === 'resultSummary' || ref.path[0] === 'outputTail') === true,
  };
}

async function subagentRecoveryPlan(
  client: KikiClient, target: FailedSubagentRun, binding: SubagentRunBinding, turnEvidence?: EligibleRecovery, signal?: AbortSignal,
): Promise<RecoveryPlan | RecoveryBlocker> {
  const { sessionId, ownerAgentId, agentId, taskId } = target;
  if (binding.ownerAgentId !== ownerAgentId || binding.latestTaskId !== taskId) return 'stale';
  const view = client.sessionView(sessionId);
  if (view.subagents === undefined) return 'unverified';
  const [task, roster] = await Promise.all([readFailedTask(client, target), view.subagents({ agentId, limit: 1 })]);
  const row = roster.items.find((item) => item.agent_id === agentId);
  if (task === undefined || row === undefined || row.session_id !== sessionId) return 'stale';
  if (row.refreshing === true) return 'unverified';
  const error = task.error ?? binding.error;
  if (classifyTransientTurnFailure(error) === undefined) return 'stale';
  const status = row.activity_status ?? row.status;
  if (status === 'running') return 'busy';
  const emptyReceipt = /\bended without a final receipt\b/i.test(error ?? '') &&
    !task.receiptPresent && (binding.resultSummary?.trim() ?? '') === '' && (row.output_preview?.trim() ?? '') === '';
  const failed = row.status === 'failed' && status === 'failed';
  const completedWithoutReceipt = row.status === 'completed' && status === 'completed' && emptyReceipt;
  if (!failed && !completedWithoutReceipt) return 'stale';
  const turn = turnEvidence ?? await readRecoveryEvidence(client, sessionId, agentId, undefined, signal);
  if (turn.kind !== 'eligible') return turn.kind;
  if (turn.state !== (completedWithoutReceipt ? 'completed' : 'failed')) return 'stale';
  const promptId = `recover-subagent:${encodeURIComponent(taskId)}`;
  return { promptId, turn, taskId, submit: async (switched) => (await client.recoverSubagentTask(sessionId, taskId, {
    agent_id: agentId, locale: target.locale, model_switch_id: switched?.operationId,
  })).status };
}

export function recoverFailedSubagentRun(client: KikiClient, target: FailedSubagentRun): Promise<FailedRunRecoveryResult> {
  if (!hasSubagentRunIdentity(target)) return Promise.resolve('stale');
  return runOnce(client, target, () => readSubagentRecoveryPlan(client, target));
}

async function readSubagentRecoveryPlan(client: KikiClient, target: FailedSubagentRun, signal?: AbortSignal): Promise<RecoveryPlan | RecoveryBlocker> {
  if (!hasSubagentRunIdentity(target)) return 'stale';
  const binding = await client.getSubagentRunBinding(target.sessionId, target.agentId);
  return binding === undefined ? 'stale' : subagentRecoveryPlan(client, target, binding, undefined, signal);
}

export function recoverFailedTurn(client: KikiClient, target: FailedTurnTarget): Promise<FailedRunRecoveryResult> {
  return runOnce(client, target, () => readTurnRecoveryPlan(client, target));
}

async function readTurnRecoveryPlan(client: KikiClient, target: FailedTurnTarget, withModelSwitch = false, signal?: AbortSignal): Promise<RecoveryPlan | RecoveryBlocker> {
  const { controller, sessionId, agentId, tail, userBlock, readOnly } = target;
  if (readOnly || controller.sessionId !== sessionId || tail.state !== 'failed' ||
      classifyTransientTurnFailure(tail.error, tail.errorDetails) === undefined || !/^\d+$/.test(canonicalTurnId(tail.turnId))) return 'stale';
  const turn = await readRecoveryEvidence(client, sessionId, agentId, tail, signal);
  if (turn.kind !== 'eligible') return turn.kind;
  if (turn.state !== 'failed' || String(turn.turn_id) !== canonicalTurnId(tail.turnId) || turn.ended_at !== tail.endedAt) return 'stale';
  const state = controller.getAgentState(agentId);
  const promptId = `recover-turn:${turn.turn_id}:${encodeURIComponent(turn.ended_at)}`;

  if (agentId !== 'main') {
    const binding = await client.getSubagentRunBinding(sessionId, agentId);
    if (binding !== undefined) {
      if (binding.latestTaskId === undefined || binding.ownerAgentId === undefined) return 'stale';
      return subagentRecoveryPlan(client, {
        sessionId, agentId, ownerAgentId: binding.ownerAgentId, taskId: binding.latestTaskId, locale: target.locale,
      }, binding, turn, signal);
    }
  }

  const desired = failedTurnRecoveryKind(state, tail);
  const messageId = userBlock?.userMessageId ?? (withModelSwitch ? turn.replay_message_id : undefined);
  const rewritable = agentId === 'main' || state.snapshotSubagents.some((row) => row.agent_id === agentId && row.is_branch === true && (row.executor_id ?? 'native') === 'native');
  if (desired === 'retry' && rewritable && messageId !== undefined && turn.replay_message_id === messageId) {
    if (state.resyncing || state.resyncFailed) return 'unverified';
    return { promptId, turn, replayMessageId: messageId, submit: async (switched) => {
      await controller.regenerateMessage(messageId, { agentId, expectedCursor: state.cursor, expectedFailedTurnId: turn.turn_id,
        model: switched?.model, thinking: switched?.thinking });
      return 'submitted';
    } };
  }
  const native = agentId === 'main' || await client.isNativeAgent(sessionId, agentId);
  const compactMessageId = withModelSwitch && rewritable ? turn.compact_message_id : undefined;
  return { promptId, turn, compactMessageId, submit: (switched) => sendRecoveryPrompt(client, sessionId, agentId, native,
    recoveryPrompt(target.locale), promptId, turn, switched) };
}

async function sendRecoveryPrompt(client: KikiClient, sessionId: string, agentId: string, native: boolean, text: string, promptId: string,
  turn: EligibleRecovery, switched?: CompletedRecoverySwitch): Promise<FailedRunRecoveryResult> {
  if (!native) {
    if (switched !== undefined) return 'stale';
    const receipt = await client.sendExternalAgentMessage(sessionId, agentId, text, promptId);
    return receipt.payloadConflict ? 'stale' : 'submitted';
  }
  await client.submitPrompt(sessionId, {
    agent_id: agentId === 'main' ? undefined : agentId,
    content: [{ type: 'text', text }],
    prompt_id: promptId,
    failed_turn_recovery: { turn_id: turn.turn_id, ended_at: turn.ended_at },
    after_model_switch: switched?.operationId,
  });
  return 'submitted';
}

export function failedRunSwitchModeAllowed(target: FailedRunTarget, mode: ModelSwitchMode): boolean {
  if (mode === 'direct') return true;
  if (mode === 'fresh' || target.kind !== 'turn' || target.userBlock?.userMessageId === undefined) return false;
  const state = target.controller.getAgentState(target.agentId);
  if (target.agentId !== 'main' && !state.snapshotSubagents.some(row => row.agent_id === target.agentId && row.is_branch)) return false;
  return failedTurnRecoveryKind(state, target.tail) === 'continue';
}

export interface FailedRunSwitchChoice {
  readonly fromModel: string;
  readonly toModel: string;
  readonly mode: ModelSwitchMode;
  readonly effort?: string;
  readonly expectedThinking?: ModelSwitchThinkingPreview;
}

export function switchAndRecoverFailedRun(client: KikiClient, target: FailedRunTarget, choice: FailedRunSwitchChoice,
  signal: AbortSignal): Promise<FailedRunRecoveryResult> {
  if (!failedRunSwitchModeAllowed(target, choice.mode)) return Promise.reject(new FailedRunSwitchError('incompatible'));
  const validate = () => target.kind === 'subagent' ? readSubagentRecoveryPlan(client, target, signal) : readTurnRecoveryPlan(client, target, true, signal);
  return runOnce(client, target, validate, async (plan, assertCurrent) => {
    const { sessionId, agentId } = target;
    if (!await client.isNativeAgent(sessionId, agentId)) throw new FailedRunSwitchError('unsupported');
    const turnId = plan.turn.turn_id;
    if (choice.mode === 'compact' && plan.compactMessageId === undefined) throw new FailedRunSwitchError('incompatible');
    const requestedThinking = choice.effort ?? null;
    const picked = choice.expectedThinking?.failedRunRecovery === true ? choice.expectedThinking
      : await client.preflightAgentModelSwitch(sessionId, agentId, { model: choice.toModel, thinking: requestedThinking, failedRunRecovery: true }, signal);
    assertCurrent();
    if (picked.failedRunRecovery !== true) throw new FailedRunSwitchError('unsupported');
    if (picked.model === choice.fromModel) return 'cancelled';
    // Retry and subsequent turns keep the concrete model verified by the switch, even when it was picked through an alias.
    const thinking = picked.model === choice.toModel ? requestedThinking : picked.thinking;
    const preview = picked.model === choice.toModel ? picked
      : await client.preflightAgentModelSwitch(sessionId, agentId, { model: picked.model, thinking, failedRunRecovery: true }, signal);
    assertCurrent();
    if (preview.failedRunRecovery !== true) throw new FailedRunSwitchError('unsupported');
    if (preview.model !== picked.model || preview.thinking !== picked.thinking) throw new FailedRunSwitchError('incompatible');
    const failedRun: FailedRunModelSwitch = { turnId, taskId: plan.taskId,
      originalMessageId: choice.mode === 'compact' ? plan.compactMessageId : plan.replayMessageId };
    const input: ModelSwitchInput = { operationId: randomUuid(), model: preview.model, mode: choice.mode, thinking,
      selectedFromModel: choice.fromModel, expectedThinking: { model: preview.model, thinking: preview.thinking, source: preview.source }, failedRun };
    const receipt = await submitRecoverySwitch(client, target, input, assertCurrent, signal);
    if (receipt.state === 'cancelled') return 'cancelled';
    if (receipt.state === 'failed') {
      if (receipt.error?.code === 'context.overflow') throw new FailedRunSwitchError('capacity', preview.model, new Error(receipt.error.message));
      throw new Error(receipt.error?.message ?? 'Model switch failed');
    }
    if (receipt.state !== 'completed' || receipt.mode !== choice.mode || receipt.fromModel !== choice.fromModel ||
        receipt.binding?.model !== preview.model || receipt.binding.thinking !== preview.thinking || receipt.toModel !== preview.model) {
      throw new UnconfirmedRecoveryError(new Error('Model switch receipt did not confirm the selected binding and context mode'));
    }
    return { operationId: receipt.operationId, model: receipt.binding.model, thinking: receipt.binding.thinking };
  }, signal);
}

async function submitRecoverySwitch(client: KikiClient, { sessionId, agentId }: FailedRunTarget, input: ModelSwitchInput,
  assertCurrent: (allowCancelled?: boolean) => void, signal: AbortSignal): Promise<ModelSwitchReceipt> {
  const { operationId } = input;
  const assertReceipt = (receipt: ModelSwitchReceipt | null): ModelSwitchReceipt => {
    if (receipt?.operationId !== operationId || receipt.agentId !== agentId) {
      throw new UnconfirmedRecoveryError(new Error('The selected model switch operation was not confirmed'));
    }
    return receipt;
  };
  let receipt: ModelSwitchReceipt;
  try {
    receipt = assertReceipt(await client.switchAgentModel(sessionId, agentId, input));
  } catch (error) {
    const code = extractApiErrorCode(error);
    if (code !== undefined && code > 0 && !(code >= 500 && code < 600) && code < 50000 && !isUnconfirmedTransportError(error)) throw error;
    try {
      assertCurrent();
      receipt = assertReceipt(await client.getAgentModelSwitch(sessionId, agentId, operationId));
    } catch {
      throw new UnconfirmedRecoveryError(error);
    }
  }

  const deadline = Date.now() + 60_000;
  let delay = 150;
  while (receipt.state === 'pending' || receipt.state === 'preparing') {
    if (Date.now() >= deadline) throw new UnconfirmedRecoveryError(new Error('Model switch is still awaiting confirmation'));
    await new Promise<void>((resolve) => {
      const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(); };
      const timer = setTimeout(finish, delay);
      signal.addEventListener('abort', finish, { once: true });
      if (signal.aborted) finish();
    });
    try {
      if (signal.aborted) {
        assertCurrent(true);
        return assertReceipt(await client.cancelAgentModelSwitch(sessionId, agentId, operationId));
      }
      assertCurrent();
      receipt = assertReceipt(await client.getAgentModelSwitch(sessionId, agentId, operationId));
    } catch (error) {
      throw new UnconfirmedRecoveryError(error);
    }
    delay = Math.min(delay * 2, 2000);
  }
  return receipt;
}

function canonicalTurnId(turnId: string): string {
  return turnId.replace(/^t(?=\d+$)/, '');
}
