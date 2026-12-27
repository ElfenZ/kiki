import { ErrorCode, type FailedRunModelSwitch, type ModelSwitchThinkingPreview } from '@kiki/protocol';
import { randomUuid } from '@kiki/session-core/util';
import type { Locale } from '@kiki/session-core/i18n';
import {
  canReplayFailedTurn,
  classifyTransientTurnFailure,
  failedTurnRecoveryKind,
  readInHistoryLane,
  type SessionController,
  type TurnTailInfo,
  type UserBlock,
} from '@kiki/session-core/session';
import { API_CODES, extractApiErrorCode, isUnconfirmedTransportError } from '@kiki/session-core/transport';
import type { TranscriptTurn } from '@kiki/transcript';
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
export type FailedRunRecoveryResult = 'submitted' | 'stale' | 'cancelled';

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
  readonly turn: TranscriptTurn;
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
  validate: () => Promise<RecoveryPlan | undefined>,
  switchForRetry?: (plan: RecoveryPlan, assertCurrent: (allowCancelled?: boolean) => void) => Promise<CompletedRecoverySwitch | 'cancelled'>,
  signal?: AbortSignal,
): Promise<FailedRunRecoveryResult> {
  let recovery = recoveries.get(client.klient);
  if (recovery === undefined) {
    recovery = { activeAgents: new Set(), incidents: new Set() };
    recoveries.set(client.klient, recovery);
  }
  const agentKey = JSON.stringify([client.baseUrl, target.sessionId, target.agentId]);
  if (recovery.activeAgents.has(agentKey)) return 'stale';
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
    if (plan === undefined) return 'stale';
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
      if (current === undefined || current.promptId !== plan.promptId || canonicalTurnId(current.turn.turnId) !== canonicalTurnId(plan.turn.turnId) ||
          current.turn.endedAt !== plan.turn.endedAt) throw new FailedRunSwitchError('afterSwitch', switched.model);
      ready = current;
    }
    recovery.incidents.add(key);
    incidentKey = key;
    const result = await ready.submit(switched);
    if (switched !== undefined && result === 'stale') throw new FailedRunSwitchError('afterSwitch', switched.model);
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
    if (switched !== undefined) {
      throw error instanceof FailedRunSwitchError ? error : new FailedRunSwitchError('afterSwitch', switched.model, error);
    }
    if (signal?.aborted && !(error instanceof UnconfirmedRecoveryError)) return 'cancelled';
    if (isMissingTaskEvidence(code) || code === API_CODES.MESSAGE_ACTION_UNAVAILABLE || code === API_CODES.SESSION_CURSOR_MISMATCH) return 'stale';
    throw error;
  } finally {
    recovery.activeAgents.delete(agentKey);
  }
}

function isMissingTaskEvidence(code: number | undefined): boolean {
  return code === 404 || code === ErrorCode.SESSION_NOT_FOUND || code === ErrorCode.TASK_NOT_FOUND;
}

async function readCurrentTurn(client: KikiClient, sessionId: string, agentId: string) {
  const view = client.sessionView(sessionId);
  const page = await readInHistoryLane(client.sessions, () => view.transcript.page({ agentId }), undefined, 'high');
  if (page.session_id !== sessionId || page.agent_id !== agentId || page.coverage.kind === 'unknown' ||
      page.meta.activity === 'turn' || page.meta.activity === 'disposing' ||
      (page.read !== undefined && page.read.readiness !== 'ready') ||
      page.pending_interactions.length > 0 ||
      page.prompts.some((prompt) => prompt.status === 'queued' || prompt.status === 'running')) return undefined;
  const turn = page.items.findLast((item) => item.kind === 'turn');
  return { turn, hasTaskWork: turn !== undefined && page.tasks.some(task => task.ownerTurnId === turn.ordinal) };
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
  client: KikiClient, target: FailedSubagentRun, binding: SubagentRunBinding, currentTurn?: TranscriptTurn,
): Promise<RecoveryPlan | undefined> {
  const { sessionId, ownerAgentId, agentId, taskId } = target;
  if (binding.ownerAgentId !== ownerAgentId || binding.latestTaskId !== taskId) return undefined;
  const view = client.sessionView(sessionId);
  if (view.subagents === undefined) return undefined;
  const [task, roster] = await Promise.all([readFailedTask(client, target), view.subagents({ agentId, limit: 1 })]);
  const row = roster.items.find((item) => item.agent_id === agentId);
  if (task === undefined || row === undefined || row.session_id !== sessionId || row.refreshing === true) return undefined;
  const error = task.error ?? binding.error;
  if (classifyTransientTurnFailure(error) === undefined) return undefined;
  const status = row.activity_status ?? row.status;
  const emptyReceipt = /\bended without a final receipt\b/i.test(error ?? '') &&
    !task.receiptPresent && (binding.resultSummary?.trim() ?? '') === '' && (row.output_preview?.trim() ?? '') === '';
  const failed = row.status === 'failed' && status === 'failed';
  const completedWithoutReceipt = row.status === 'completed' && status === 'completed' && emptyReceipt;
  if (!failed && !completedWithoutReceipt) return undefined;
  const current = currentTurn === undefined ? await readCurrentTurn(client, sessionId, agentId) : { turn: currentTurn };
  if (current === undefined) return undefined;
  const turn = current.turn;
  if (turn === undefined || (completedWithoutReceipt
    ? turn.state !== 'completed' || hasFinalResponse(turn)
    : turn.state !== 'failed' || classifyTransientTurnFailure(turn.error, turn.errorDetails) === undefined)) return undefined;
  const promptId = `recover-subagent:${encodeURIComponent(taskId)}`;
  return { promptId, turn, taskId, submit: async (switched) => (await client.recoverSubagentTask(sessionId, taskId, {
    agent_id: agentId, locale: target.locale, model_switch_id: switched?.operationId,
  })).status };
}

function hasFinalResponse(turn: TranscriptTurn): boolean {
  if (turn.stepsPartial === true || turn.contentRefs?.some((ref) => ref.path[0] === 'steps') === true) return true;
  return turn.steps.at(-1)?.frames.some((frame) => frame.kind === 'text' && frame.role === 'assistant' && (
    frame.text.trim() !== '' || (frame.attachmentIds?.length ?? 0) > 0 || frame.resourceLink !== undefined ||
    frame.contentRefs?.some((ref) => ref.path[0] === 'text' || ref.path[0] === 'attachmentIds') === true
  )) === true;
}

export function recoverFailedSubagentRun(client: KikiClient, target: FailedSubagentRun): Promise<FailedRunRecoveryResult> {
  if (!hasSubagentRunIdentity(target)) return Promise.resolve('stale');
  return runOnce(client, target, () => readSubagentRecoveryPlan(client, target));
}

async function readSubagentRecoveryPlan(client: KikiClient, target: FailedSubagentRun): Promise<RecoveryPlan | undefined> {
  if (!hasSubagentRunIdentity(target)) return undefined;
  const binding = await client.getSubagentRunBinding(target.sessionId, target.agentId);
  return binding === undefined ? undefined : subagentRecoveryPlan(client, target, binding);
}

export function recoverFailedTurn(client: KikiClient, target: FailedTurnTarget): Promise<FailedRunRecoveryResult> {
  return runOnce(client, target, () => readTurnRecoveryPlan(client, target));
}

async function readTurnRecoveryPlan(client: KikiClient, target: FailedTurnTarget, withModelSwitch = false): Promise<RecoveryPlan | undefined> {
  const { controller, sessionId, agentId, tail, userBlock, readOnly } = target;
  if (readOnly || controller.sessionId !== sessionId) return undefined;
  const desired = failedTurnRecoveryKind(controller.getAgentState(agentId), tail);
  if (desired === undefined) return undefined;
  const turnId = canonicalTurnId(tail.turnId);
  const promptId = `recover-turn:${encodeURIComponent(turnId)}:${encodeURIComponent(tail.endedAt)}`;
  const current = await readCurrentTurn(client, sessionId, agentId);
  const turn = current?.turn;
  const state = controller.getAgentState(agentId);
  if (current === undefined || turn?.state !== 'failed' || canonicalTurnId(turn.turnId) !== turnId ||
      turn.endedAt !== tail.endedAt || classifyTransientTurnFailure(turn.error, turn.errorDetails) === undefined ||
      state.busy || state.resyncing || state.resyncFailed || state.queuedPromptIds.length > 0 ||
      state.durableIngress?.some((item) => item.status === 'queued' || item.status === 'running') === true ||
      failedTurnRecoveryKind(state, tail) !== desired) return undefined;

  if (agentId !== 'main') {
    const binding = await client.getSubagentRunBinding(sessionId, agentId);
    if (binding !== undefined) {
      if (binding.latestTaskId === undefined || binding.ownerAgentId === undefined) return undefined;
      return subagentRecoveryPlan(client, {
        sessionId, agentId, ownerAgentId: binding.ownerAgentId, taskId: binding.latestTaskId, locale: target.locale,
      }, binding, turn);
    }
  }

  const retry = desired === 'retry' && !current.hasTaskWork && canReplayFailedTurn(turn, withModelSwitch ? 'non-preemptive' : 'ordinary');
  const messageId = userBlock?.userMessageId ?? (withModelSwitch ? turn.message?.messageId : undefined);
  const rewritable = agentId === 'main' || state.snapshotSubagents.some((row) => row.agent_id === agentId && row.is_branch === true && (row.executor_id ?? 'native') === 'native');
  if (retry && rewritable && messageId !== undefined && turn.message?.messageId === messageId) {
    return { promptId, turn, replayMessageId: messageId, submit: async (switched) => {
      await controller.regenerateMessage(messageId, switched === undefined ? { agentId, expectedCursor: state.cursor } : {
        agentId, expectedCursor: state.cursor, expectedFailedTurnId: Number(turnId), model: switched.model, thinking: switched.thinking,
      });
      return 'submitted';
    } };
  }
  if (withModelSwitch && retry && rewritable) return undefined;
  // Ordinary child turns are not rewritable. Continue with the existing context.
  const native = agentId === 'main' || await client.isNativeAgent(sessionId, agentId);
  const compactMessageId = withModelSwitch && rewritable && !retry && turn.origin.kind === 'user' && turn.stepsPartial !== true &&
    !turn.contentRefs?.some(ref => ref.path[0] === 'steps') ? turn.message?.messageId : undefined;
  return { promptId, turn, compactMessageId, submit: (switched) => sendRecoveryPrompt(client, sessionId, agentId, native,
    recoveryPrompt(target.locale), promptId, switched) };
}

async function sendRecoveryPrompt(client: KikiClient, sessionId: string, agentId: string, native: boolean, text: string, promptId: string,
  switched?: CompletedRecoverySwitch): Promise<FailedRunRecoveryResult> {
  if (!native) {
    if (switched !== undefined) return 'stale';
    const receipt = await client.sendExternalAgentMessage(sessionId, agentId, text, promptId);
    return receipt.payloadConflict ? 'stale' : 'submitted';
  }
  await client.submitPrompt(sessionId, {
    agent_id: agentId === 'main' ? undefined : agentId,
    content: [{ type: 'text', text }],
    prompt_id: promptId,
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
  const validate = () => target.kind === 'subagent' ? readSubagentRecoveryPlan(client, target) : readTurnRecoveryPlan(client, target, true);
  return runOnce(client, target, validate, async (plan, assertCurrent) => {
    const { sessionId, agentId } = target;
    if (!await client.isNativeAgent(sessionId, agentId)) throw new FailedRunSwitchError('unsupported');
    const canonical = canonicalTurnId(plan.turn.turnId);
    const turnId = Number(canonical);
    if (!/^\d+$/.test(canonical) || !Number.isSafeInteger(turnId)) throw new FailedRunSwitchError('incompatible');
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
