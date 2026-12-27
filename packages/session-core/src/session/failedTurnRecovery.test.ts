import { turnHasOnlyOriginalInput } from '@kiki/protocol';
import type { TextFrame, TranscriptTurn } from '@kiki/transcript';
import { describe, expect, it } from 'vitest';
import { canReplayFailedTurn, classifyTransientTurnFailure, failedTurnRecoveryKind } from './failedTurnRecovery';
import type { Block, TurnTailInfo } from './transcript/types';

const tail: TurnTailInfo = {
  turnId: 't2', state: 'failed', error: 'ECONNRESET', endedAt: '2026-01-02T00:00:00Z',
  durationMs: undefined, ttftMs: undefined, usage: undefined, tokensPerSecond: undefined,
};
const original: Block = { kind: 'user', id: 'u2', text: 'Original request', turnId: '2', createdAt: tail.endedAt };

function recovery(blocks: readonly Block[], incompleteTurnIds: readonly string[] = []) {
  return failedTurnRecoveryKind({ blocks, incompleteTurnIds, turnTail: tail });
}

describe('classifyTransientTurnFailure', () => {
  it.each([
    ['ECONNRESET', undefined, 'connection_reset'],
    ['Connection closed', 'code=provider.connection_error', 'connection_reset'],
    ['APIConnectionError', undefined, 'connection_reset'],
    ['OpenAI Responses stream ended before a terminal response event.', undefined, 'connection_reset'],
    ['Connection timed out', undefined, 'timeout'],
    ['Request timed out.', undefined, 'timeout'],
    ['APIStatusError', 'code=provider.api_error · statusCode=502', 'service_unavailable'],
    ['Provider error: {"error":{"message":"busy","status":503}}', undefined, 'service_unavailable'],
    ['Provider temporarily unavailable', 'upstreamStatus=504', 'timeout'],
    ['The API returned an empty response (no content, no tool calls).', undefined, 'empty_response'],
    ['ECONNRESET', 'code=provider.connection_error · upstream_retryable=false', undefined],
    ['Service unavailable', '{"error":{"statusCode":503,"upstream_retryable":false}}', undefined],
    ['Service unavailable', 'statusCode=503 · upstream_retryable=true', 'service_unavailable'],
    ['An upstream request failed', 'Request ID: 503', undefined],
    ['Request timed out', 'code=request.queue_timeout', undefined],
    ['Service unavailable', 'statusCode=429 · code=provider.rate_limit', undefined],
    ['Model is unavailable', 'code=config.invalid', undefined],
    ['Context length exceeded', undefined, undefined],
    ['Only thinking content without any text or tool calls', undefined, undefined],
  ] as const)('classifies %s without treating permanent errors as transient', (error, details, kind) => {
    expect(classifyTransientTurnFailure(error, details)).toBe(kind);
  });

  it('honors an explicit upstream denial in the durable cause even when the outer error is retryable', () => {
    expect(classifyTransientTurnFailure('Service unavailable', {
      code: 'provider.api_error', message: 'Service unavailable', retryable: true,
      details: { statusCode: 503 },
      cause: { code: 'provider.connection_error', message: 'ECONNRESET', retryable: true, details: { upstream_retryable: false } },
    })).toBeUndefined();
  });
});

describe('failed turn recovery', () => {
  it('ignores only known setup reminders in an interrupted turn without assistant output', () => {
    const reminders: TextFrame[] = ['runtime_snapshot', 'permission_mode', 'capability_delta', 'plan_mode', 'date_change'].map(variant => ({
      kind: 'text', frameId: variant, role: 'user', text: variant,
      delivery: { deliveryId: variant, messageId: `setup:${variant}`, origin: 'injection' },
      origin: { kind: 'injection', variant },
    }));
    const turn: TranscriptTurn = {
      kind: 'turn', turnId: 't2', ordinal: 2, state: 'cancelled', cancellation: 'user', origin: { kind: 'user' },
      message: { messageId: 'u2', revision: 0, role: 'user', provenance: { source: 'engine' } },
      steps: [{ kind: 'step', stepId: 's2', turnId: 't2', ordinal: 1, state: 'interrupted', frames: reminders }],
    };
    expect(turnHasOnlyOriginalInput(turn)).toBe(true);
    expect(canReplayFailedTurn({ ...turn, state: 'failed' }, 'non-preemptive')).toBe(true);

    const withLaterFrame = (frame: TextFrame): TranscriptTurn => ({
      ...turn, steps: [{ ...turn.steps[0]!, frames: [...reminders, frame] }],
    });
    const later: TextFrame = { kind: 'text', frameId: 'later', role: 'user', text: 'Later input',
      delivery: { deliveryId: 'later', messageId: 'u3', origin: 'user' }, origin: { kind: 'user' } };
    expect(turnHasOnlyOriginalInput(withLaterFrame(later))).toBe(false);
    expect(turnHasOnlyOriginalInput(withLaterFrame({ ...later, taskId: 'task-1', origin: { kind: 'injection', variant: 'permission_mode' } }))).toBe(false);
    expect(turnHasOnlyOriginalInput(withLaterFrame({ ...later, origin: { kind: 'injection', variant: 'plan_mode', ownerPromptId: 'another-prompt' } }))).toBe(false);
    expect(turnHasOnlyOriginalInput(withLaterFrame({ ...later, origin: { kind: 'injection', variant: 'background_task_status' } }))).toBe(false);
  });
  it('keeps ordinary retry semantics for partial tool arguments but refuses conditional history rewrites', () => {
    const turn = {
      kind: 'turn', turnId: 't2', ordinal: 2, state: 'failed', origin: { kind: 'user' },
      steps: [{ kind: 'step', stepId: 's2', turnId: 't2', ordinal: 1, state: 'failed', frames: [
        { kind: 'tool', frameId: 'tool', toolCallId: 'call', name: 'Bash', state: 'interrupted', inputText: '{' },
      ] }],
    } satisfies import('@kiki/transcript').TranscriptTurn;
    expect(canReplayFailedTurn(turn)).toBe(true);
    expect(canReplayFailedTurn(turn, 'non-preemptive')).toBe(false);
  });
  it('ignores reasoning, argument deltas, blank output and completed work in older turns', () => {
    const blocks: Block[] = [original,
      { kind: 'assistant', id: 'a1', turnId: 't1', text: 'Older reply', createdAt: undefined, streaming: false },
      { kind: 'assistant', id: 'a2', turnId: 't2', text: '  ', createdAt: undefined, streaming: false },
      { kind: 'thinking', id: 'think', turnId: 't2', text: 'Reasoning alone', createdAt: undefined, streaming: false },
      { kind: 'tool', id: 'tool', turnId: 't2', name: 'Bash', toolCallId: 'call', argsText: '{', args: undefined,
        display: undefined, description: undefined, status: 'running', output: undefined, isError: undefined,
        durationMs: undefined, progressText: undefined },
    ];
    expect(recovery(blocks)).toBe('retry');
    expect(recovery([...blocks, { kind: 'assistant', id: 'a3', turnId: 't2', text: 'Partial answer', createdAt: undefined, streaming: false }])).toBe('continue');
    expect(recovery(blocks.map((block) => block.kind === 'tool' ? { ...block, startedAt: 1, status: 'stopped' } : block))).toBe('continue');
  });

  it('preserves an incomplete turn and continues a notification-only turn without resending the notification', () => {
    expect(recovery([original], ['t2'])).toBe('continue');
    expect(recovery([{ kind: 'system', id: 'note', variant: 'task', text: 'Child run failed', taskId: 'child-task', turnId: 't2', createdAt: undefined }])).toBe('continue');
    expect(failedTurnRecoveryKind({ blocks: [original], incompleteTurnIds: [], turnTail: { ...tail, turnId: 't3' } }, tail)).toBeUndefined();
  });
});
