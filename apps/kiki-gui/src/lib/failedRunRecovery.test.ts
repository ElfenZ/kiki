import { classifyTransientTurnFailure, turnHasOnlyOriginalInput, type Task } from '@kiki/protocol';
import { createViewState, type TurnTailInfo, type UserBlock } from '@kiki/session-core/session';
import type { TranscriptTurn } from '@kiki/transcript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KikiClient } from './client';
import { FailedRunSwitchError, recoverFailedSubagentRun, recoverFailedTurn, switchAndRecoverFailedRun, UnconfirmedRecoveryError } from './failedRunRecovery';

const endedAt = '2026-12-01T00:00:00.000Z';
const target = { sessionId: 's1', ownerAgentId: 'main', agentId: 'agent-example', taskId: 'agent-task-original' };
const failedTask: Task = {
  id: target.taskId, session_id: target.sessionId, kind: 'subagent', agent_id: target.agentId,
  status: 'failed', description: 'Investigate example', created_at: endedAt, stop_reason: 'ECONNRESET',
};
const tail: TurnTailInfo = {
  turnId: 't2', state: 'failed', error: 'ECONNRESET', endedAt,
  durationMs: undefined, ttftMs: undefined, usage: undefined, tokensPerSecond: undefined,
};
const failedTurn: TranscriptTurn = {
  kind: 'turn', turnId: 't2', ordinal: 2, origin: { kind: 'task', taskId: target.taskId },
  state: 'failed', error: 'ECONNRESET', endedAt, steps: [],
};

interface FailureFixture {
  task?: Partial<Task>;
  latestTask?: string;
  activity?: 'failed' | 'running' | 'completed';
  ownerAgentId?: string;
  releasedOwner?: boolean;
  persistedOwnerAgentId?: string;
  persistedReceipt?: string;
  resultSummary?: string;
  turn?: TranscriptTurn;
  executor?: 'native' | 'external';
  loseResponse?: boolean;
  failReadOnce?: boolean;
  declineWriteOnce?: boolean;
  capacityOnce?: boolean;
  recoveryCapability?: boolean;
  recoveryRead?: 'unverified' | 'busy' | 'old-server';
  selectedAliasTarget?: string;
  switchState?: 'pending' | 'completed' | 'failed';
}

const clients: KikiClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.klient.close();
  vi.unstubAllGlobals();
});

function wireFixture(fixture: FailureFixture = {}) {
  const writes: { route: string; body: Record<string, unknown> }[] = [];
  let failRead = fixture.failReadOnce === true;
  let declineWrite = fixture.declineWriteOnce === true;
  let capacity = fixture.capacityOnce === true;
  let switchInput: Record<string, unknown> | undefined;
  const switchReceipt = (agentId: string) => ({
    operationId: switchInput?.['operationId'], agentId, state: fixture.switchState ?? 'completed',
    fromModel: 'stub', toModel: 'stub-alt', mode: 'direct',
    binding: fixture.switchState === 'pending' || fixture.switchState === 'failed' ? undefined : { model: 'stub-alt', thinking: 'high' },
    error: fixture.switchState === 'failed' ? { code: 'context.overflow', message: 'Context exceeds capacity' } : undefined,
  });
  const ok = (data: unknown) => Response.json({ code: 0, msg: 'success', data });
  const fetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    const route = url.pathname;
    if (route.endsWith('/tasks/agent-task-original')) {
      expect(url.searchParams.get('agent_id')).toBe(fixture.ownerAgentId ?? target.ownerAgentId);
      if (fixture.releasedOwner) return Response.json({ code: 40401, msg: 'Agent not found', data: null }, { status: 404 });
      if (failRead) {
        failRead = false;
        throw new TypeError('task refresh failed');
      }
      return ok({ ...failedTask, ...fixture.task });
    }
    if (route.endsWith('/subagents')) {
      expect(url.searchParams.get('agent_id')).toBe(target.agentId);
      const status = fixture.activity ?? 'failed';
      return ok({ items: [{ ...failedTask, id: target.agentId, status, activity_status: status }], total: 1, matched: 1 });
    }
    if (route.endsWith('/transcript/detail')) {
      expect(url.searchParams.get('agent_id')).toBe(fixture.ownerAgentId);
      expect(url.searchParams.get('id')).toBe(target.taskId);
      return ok({
        session_id: 's1', agent_id: fixture.ownerAgentId, kind: 'task', read: { source: 'cold', readiness: 'ready' },
        task: {
          taskId: target.taskId, ownerAgentId: fixture.persistedOwnerAgentId, agentId: target.agentId,
          kind: 'subagent', state: 'failed', detached: true, outputTail: fixture.persistedReceipt ?? '',
          stateReason: failedTask.stop_reason,
        },
      });
    }
    if (route.endsWith('/failed-run-recovery')) {
      if (fixture.recoveryRead === 'old-server') return new Response(null, { status: 404 });
      if (fixture.recoveryRead !== undefined) return ok({ kind: fixture.recoveryRead });
      const turn = fixture.turn ?? failedTurn;
      if (turn.state === 'running') return ok({ kind: 'busy' });
      const visibleFinal = turn.steps.at(-1)?.frames.some(frame => frame.kind === 'text' && frame.role === 'assistant' && frame.text.trim() !== '');
      if ((turn.state === 'failed' && classifyTransientTurnFailure(turn.error, turn.errorDetails) === undefined) ||
          (turn.state === 'completed' && visibleFinal)) return ok({ kind: 'stale' });
      return ok({ kind: 'eligible', turn_id: turn.ordinal, ended_at: turn.endedAt, state: turn.state,
        replay_message_id: turnHasOnlyOriginalInput(turn) ? turn.message?.messageId : undefined,
        compact_message_id: turn.message?.messageId });
    }
    const body = JSON.parse(init?.body as string);
    if (route.endsWith(`/tasks:recover/${target.taskId}`)) {
      writes.push({ route: 'recovery', body });
      if (capacity) {
        capacity = false;
        return Response.json({ code: 40901, msg: 'Concurrent dispatch limit', data: null });
      }
      if (declineWrite) {
        declineWrite = false;
        return Response.json({ code: 40001, msg: 'Request explicitly rejected', data: null });
      }
      if (fixture.loseResponse) throw new TypeError('response lost after acceptance');
      return ok({ status: 'submitted' });
    }
    if (route.endsWith('/klient/call')) {
      switch (body.procedure.method) {
        case 'read': return ok({ agents: { [target.agentId]: {
          type: 'sub', parentAgentId: fixture.ownerAgentId ?? 'main', executor: fixture.executor === 'external' ? 'codex' : 'native',
          resultSummary: fixture.resultSummary,
          labels: { collaborationLatestTaskId: fixture.latestTask ?? target.taskId },
        } } });
        case 'resume': return ok({ id: 's1', kind: 'session' });
        case 'getAgentExecutor': return ok(fixture.executor === 'external' ? 'codex' : 'native');
        case 'preflightModelSwitch': return ok({
          model: body.params[0].model === 'selected-alias' ? fixture.selectedAliasTarget : body.params[0].model,
          thinking: 'high', source: 'model_default', failedRunRecovery: fixture.recoveryCapability,
        });
        case 'switchModel': {
          switchInput = body.params[0];
          writes.push({ route: 'switch', body: switchInput! });
          const agentId = body.procedure.agentId;
          return ok(switchReceipt(agentId));
        }
        case 'getModelSwitch': return ok(switchReceipt(body.procedure.agentId));
        case 'cancelModelSwitch': {
          writes.push({ route: 'cancel', body: { operationId: body.params[0] } });
          return ok({ ...switchReceipt(body.procedure.agentId), state: 'cancelled', binding: undefined });
        }
        case 'sendUserMessageReceipt': {
          writes.push({ route: 'mailbox', body: body.params[0] });
          if (fixture.loseResponse) throw new TypeError('response lost after acceptance');
          return ok({
            message: { messageId: 'recovery', sessionId: 's1', sourceAgentId: 'main', sourceTaskName: 'user',
              targetAgentId: target.agentId, targetTaskName: 'example', acceptedAt: 1, targetSeq: 1 },
            delivery: 'delivered', deduplicated: false, payloadConflict: false, resumed: true,
          });
        }
      }
    }
    if (route.endsWith('/prompts')) {
      writes.push({ route: 'prompt', body });
      if (declineWrite) {
        declineWrite = false;
        return Response.json({ code: 40001, msg: 'Request explicitly rejected', data: null });
      }
      if (fixture.loseResponse) throw new TypeError('response lost after acceptance');
      return ok({ prompt_id: body.prompt_id, user_message_id: 'u2', status: 'running', content: body.content, created_at: endedAt });
    }
    throw new Error(`Unexpected recovery request: ${route}`);
  });
  vi.stubGlobal('fetch', fetch);
  const client = new KikiClient({ baseUrl: 'http://example.test' });
  clients.push(client);
  return { client, fetch, writes };
}

describe('failed subagent run recovery', () => {
  it.each(['native', 'external'] as const)('targets the original %s agent exactly once', async (executor) => {
    const { client, writes } = wireFixture({ executor });
    await expect(Promise.all([recoverFailedSubagentRun(client, target), recoverFailedSubagentRun(client, target)]))
      .resolves.toEqual(['submitted', 'busy']);
    await expect(recoverFailedSubagentRun(client, target)).resolves.toBe('stale');
    expect(writes).toEqual([{ route: 'recovery', body: { agent_id: target.agentId } }]);
  });

  it.each<FailureFixture>([
    { activity: 'running' },
    { activity: 'completed' },
    { latestTask: 'agent-task-resumed' },
    { task: { status: 'completed' } },
    { task: { agent_id: 'not-the-agent-on-the-card' } },
    { task: { stop_reason: 'Invalid API key' } },
    { turn: { ...failedTurn, turnId: 't3', ordinal: 3, state: 'running' } },
    { turn: { ...failedTurn, errorDetails: 'statusCode=503 · upstream_retryable=false' } },
  ])('does not send when current facts disagree with the card: %j', async (fixture) => {
    const { client, writes } = wireFixture(fixture);
    await expect(recoverFailedSubagentRun(client, target)).resolves.toBe(
      fixture.activity === 'running' || fixture.turn?.state === 'running' ? 'busy' : 'stale');
    expect(writes).toEqual([]);
  });

  it.each(['parent first', 'child first'])('uses the same recovery key for both entries (%s)', async (first) => {
    const { client, writes } = wireFixture();
    const state = { ...createViewState('s1'), turnTail: tail };
    const controller = { sessionId: 's1', getAgentState: () => state, regenerateMessage: vi.fn() };
    const parent = () => recoverFailedSubagentRun(client, target);
    const child = () => recoverFailedTurn(client, { controller, sessionId: 's1', agentId: target.agentId, tail });
    const entries = first === 'parent first' ? [parent, child] : [child, parent];
    await expect(Promise.all(entries.map((entry) => entry()))).resolves.toEqual(['submitted', 'busy']);
    await expect(entries[1]!()).resolves.toBe('stale');
    expect(writes).toEqual([{ route: 'recovery', body: { agent_id: target.agentId } }]);
  });

  it.each(['owner-agent', 'wrong-owner', undefined])('uses exact persisted task evidence for a released owner (%s)', async (persistedOwnerAgentId) => {
    const ownerAgentId = 'owner-agent';
    const { client, writes } = wireFixture({ ownerAgentId, releasedOwner: true, persistedOwnerAgentId });
    const expected = persistedOwnerAgentId === ownerAgentId;
    await expect(recoverFailedSubagentRun(client, { ...target, ownerAgentId })).resolves.toBe(expected ? 'submitted' : 'stale');
    expect(writes).toHaveLength(expected ? 1 : 0);
  });

  it.each(['none', 'persisted receipt', 'assistant response', 'newer task'])('requires evidence of a missing final receipt even when the child turn is completed (%s)', async (evidence) => {
    const receiptMissing = evidence === 'none';
    const { client, writes } = wireFixture({
      activity: 'completed',
      task: { stop_reason: 'The agent ended without a final receipt.', output_preview: evidence === 'persisted receipt' ? 'Valid receipt' : undefined },
      turn: { ...failedTurn, state: 'completed', error: undefined, steps: evidence === 'assistant response' ? [{
        kind: 'step', stepId: 'step', turnId: 't2', ordinal: 1, state: 'completed',
        frames: [{ kind: 'text', frameId: 'final', role: 'assistant', text: 'Already finished' }],
      }] : [] },
      latestTask: evidence === 'newer task' ? 'agent-task-later' : undefined,
    });
    await expect(recoverFailedSubagentRun(client, target)).resolves.toBe(receiptMissing ? 'submitted' : 'stale');
    expect(writes).toHaveLength(receiptMissing ? 1 : 0);
  });

  it('does not read or send from a read-only transcript', async () => {
    const { client, fetch } = wireFixture();
    await expect(recoverFailedSubagentRun(client, { ...target, readOnly: true })).resolves.toBe('stale');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not send again after an unknown delivery result', async () => {
    const { client, writes } = wireFixture({ executor: 'external', loseResponse: true });
    await expect(recoverFailedSubagentRun(client, target)).rejects.toBeInstanceOf(UnconfirmedRecoveryError);
    await expect(recoverFailedSubagentRun(client, target)).resolves.toBe('stale');
    expect(writes).toHaveLength(1);
  });

  it.each([{ failReadOnce: true }, { declineWriteOnce: true }, { capacityOnce: true }])('allows retry after a failed read or explicit rejection: %j', async (fixture) => {
    const { client, writes } = wireFixture(fixture);
    if (fixture.capacityOnce) await expect(recoverFailedSubagentRun(client, target)).resolves.toBe('busy');
    else await expect(recoverFailedSubagentRun(client, target)).rejects.not.toBeInstanceOf(UnconfirmedRecoveryError);
    await expect(recoverFailedSubagentRun(client, target)).resolves.toBe('submitted');
    expect(writes).toEqual(Array.from({ length: fixture.failReadOnce ? 1 : 2 }, () => ({ route: 'recovery', body: { agent_id: target.agentId } })));
  });
});

describe('failed turn recovery', () => {
  const original: UserBlock = { kind: 'user', id: 'u2', userMessageId: 'u2', text: 'Original request', turnId: 't2', createdAt: endedAt };
  const userTurn: TranscriptTurn = {
    ...failedTurn, origin: { kind: 'user' }, message: { messageId: 'u2', role: 'user', revision: 0, provenance: { source: 'engine' } },
  };

  it.each(['busy', 'unverified', 'old-server'] as const)('does not write without current eligibility: %s', async (recoveryRead) => {
    const { client, writes } = wireFixture({ recoveryRead });
    const controller = { sessionId: 's1', getAgentState: () => createViewState('s1'), regenerateMessage: vi.fn() };
    const target = { controller, sessionId: 's1', agentId: 'main', tail };
    const outcome = recoveryRead === 'busy' ? 'busy' : 'unverified';
    await expect(recoverFailedTurn(client, target)).resolves.toBe(outcome);
    await expect(switchAndRecoverFailedRun(client, { kind: 'turn', ...target }, switchChoice,
      new AbortController().signal)).resolves.toBe(outcome);
    expect(writes).toEqual([]);
  });

  it('regenerates the original user message with its session cursor when no work was done', async () => {
    const { client, writes } = wireFixture({ turn: userTurn });
    const cursor = { seq: 7, epoch: 'session-epoch' };
    const state = { ...createViewState('s1'), blocks: [original], turnTail: tail, cursor };
    const regenerateMessage = vi.fn();
    const controller = { sessionId: 's1', getAgentState: () => state, regenerateMessage };
    await expect(recoverFailedTurn(client, { controller, sessionId: 's1', agentId: 'main', tail, userBlock: original })).resolves.toBe('submitted');
    expect(regenerateMessage).toHaveBeenCalledExactlyOnceWith('u2', { agentId: 'main', expectedCursor: cursor, expectedFailedTurnId: 2, model: undefined, thinking: undefined });
    expect(writes).toEqual([]);
  });

  it('continues when fresh transcript shows a tool started even if its result and the local progress view are incomplete', async () => {
    const { client, writes } = wireFixture({ turn: {
      ...userTurn, steps: [{
        kind: 'step', stepId: 'step', turnId: 't2', ordinal: 1, state: 'failed', frames: [
          { kind: 'tool', frameId: 'tool', toolCallId: 'call', name: 'Bash', state: 'interrupted', startedAt: endedAt },
        ],
      }],
    } });
    const state = { ...createViewState('s1'), blocks: [original], turnTail: tail };
    const regenerateMessage = vi.fn();
    const controller = { sessionId: 's1', getAgentState: () => state, regenerateMessage };
    await expect(recoverFailedTurn(client, { controller, sessionId: 's1', agentId: 'main', tail, userBlock: original })).resolves.toBe('submitted');
    expect(regenerateMessage).not.toHaveBeenCalled();
    expect(writes).toMatchObject([{ route: 'prompt', body: {
      content: [{ type: 'text', text: expect.stringContaining('report it without repeating it') }],
    } }]);
  });

  it('retries a normal child in its saved context and follows the conversation locale', async () => {
    const { client, writes } = wireFixture({ turn: userTurn });
    const state = { ...createViewState('s1'), blocks: [original], turnTail: tail };
    const regenerateMessage = vi.fn();
    const controller = { sessionId: 's1', getAgentState: () => state, regenerateMessage };
    await expect(recoverFailedTurn(client, { controller, sessionId: 's1', agentId: target.agentId, tail, userBlock: original, locale: 'zh' })).resolves.toBe('submitted');
    expect(regenerateMessage).not.toHaveBeenCalled();
    expect(writes).toEqual([{ route: 'recovery', body: { agent_id: target.agentId, locale: 'zh' } }]);
  });
  it('continues the main turn that was woken by a task notification without retrying that child', async () => {
    const { client, writes } = wireFixture();
    const state = { ...createViewState('s1'), turnTail: tail };
    const regenerateMessage = vi.fn();
    const controller = { sessionId: 's1', getAgentState: () => state, regenerateMessage };
    await expect(recoverFailedTurn(client, { controller, sessionId: 's1', agentId: 'main', tail })).resolves.toBe('submitted');
    expect(regenerateMessage).not.toHaveBeenCalled();
    expect(writes).toEqual([{ route: 'prompt', body: {
      prompt_id: expect.stringMatching(/^recover-turn:2:/), failed_turn_recovery: { turn_id: 2, ended_at: endedAt },
      content: [{ type: 'text', text: expect.stringContaining('Continue the interrupted work') }],
    } }]);
  });
});

const switchChoice = { fromModel: 'stub', toModel: 'stub-alt', mode: 'direct' } as const;

it('holds both retry paths until the exact child switch completes, then recovers the original task once', async () => {
  const fixture: FailureFixture = { recoveryCapability: true, switchState: 'pending' };
  const { client, writes } = wireFixture(fixture);
  const recovery = switchAndRecoverFailedRun(client, { kind: 'subagent', ...target }, switchChoice, new AbortController().signal);
  await vi.waitFor(() => expect(writes.map(write => write.route)).toEqual(['switch']));
  expect(writes[0]?.body).toMatchObject({ selectedFromModel: 'stub', failedRun: { turnId: 2, taskId: target.taskId } });
  await expect(recoverFailedSubagentRun(client, target)).resolves.toBe('busy');
  await expect(switchAndRecoverFailedRun(client, { kind: 'subagent', ...target }, switchChoice, new AbortController().signal)).resolves.toBe('busy');
  fixture.switchState = 'completed';
  await expect(recovery).resolves.toBe('submitted');
  expect(writes.at(-1)).toEqual({ route: 'recovery', body: { agent_id: target.agentId, model_switch_id: writes[0]?.body['operationId'] } });
  await expect(recoverFailedSubagentRun(client, target)).resolves.toBe('stale');
  expect(writes).toHaveLength(2);
});

it('cancels the queued operation without sending a retry or preventing a later ordinary retry', async () => {
  const { client, writes } = wireFixture({ recoveryCapability: true, switchState: 'pending' });
  const controller = new AbortController();
  const recovery = switchAndRecoverFailedRun(client, { kind: 'subagent', ...target }, switchChoice, controller.signal);
  await vi.waitFor(() => expect(writes.map(write => write.route)).toEqual(['switch']));
  controller.abort();
  await expect(recovery).resolves.toBe('cancelled');
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual({ route: 'cancel', body: { operationId: writes[0]?.body['operationId'] } });
  await expect(recoverFailedSubagentRun(client, target)).resolves.toBe('submitted');
});

it.each(['old server', 'same model', 'context capacity', 'fresh', 'external'] as const)(
  'does not send a retry after %s', async (scenario) => {
    const { client, writes } = wireFixture({ recoveryCapability: scenario !== 'old server',
      executor: scenario === 'external' ? 'external' : 'native', switchState: scenario === 'context capacity' ? 'failed' : undefined });
    const recovery = switchAndRecoverFailedRun(client, { kind: 'subagent', ...target }, {
      ...switchChoice, toModel: scenario === 'same model' ? switchChoice.fromModel : switchChoice.toModel,
      mode: scenario === 'fresh' ? 'fresh' : 'direct',
    }, new AbortController().signal);
    if (scenario === 'same model') await expect(recovery).resolves.toBe('cancelled');
    else await expect(recovery).rejects.toBeInstanceOf(FailedRunSwitchError);
    expect(writes.map(write => write.route)).toEqual(scenario === 'context capacity' ? ['switch'] : []);
  },
);

it('rechecks the original task after the switch and refuses a newer run', async () => {
  const fixture: FailureFixture = { recoveryCapability: true, switchState: 'pending' };
  const { client, writes } = wireFixture(fixture);
  const recovery = switchAndRecoverFailedRun(client, { kind: 'subagent', ...target }, switchChoice, new AbortController().signal);
  const rejected = expect(recovery).rejects.toMatchObject({ reason: 'afterSwitch', model: 'stub-alt' });
  await vi.waitFor(() => expect(writes.map(write => write.route)).toEqual(['switch']));
  fixture.latestTask = 'different-task';
  fixture.switchState = 'completed';
  await rejected;
  expect(writes.map(write => write.route)).toEqual(['switch']);
});

it.each(['original input', 'existing progress', 'streamed tool arguments'] as const)('uses the completed binding to retry a user turn with %s', async (scenario) => {
  const progressed = scenario !== 'original input';
  const userBlock: UserBlock = { kind: 'user', id: 'u2', userMessageId: 'u2', text: 'Original request', turnId: 't2', createdAt: endedAt };
  const turn: TranscriptTurn = {
    ...failedTurn, origin: { kind: 'user' }, message: { messageId: 'u2', role: 'user', revision: 0, provenance: { source: 'engine' } },
    steps: [{ kind: 'step', stepId: 'step', turnId: 't2', ordinal: 1, state: 'failed', frames: [
      { kind: 'text', frameId: 'original', role: 'user', text: 'Original request',
        part: { partId: 'part-1', messageId: 'u2', revision: 0, provenance: { source: 'engine' } } },
      { kind: 'text', frameId: 'setup', role: 'user', text: 'Runtime snapshot',
        delivery: { deliveryId: 'setup-delivery', messageId: 'setup-message', origin: 'injection' },
        origin: { kind: 'injection', variant: 'runtime_snapshot' } },
      ...(progressed ? [{ kind: 'tool', frameId: 'tool', toolCallId: 'call', name: 'Bash',
        startedAt: scenario === 'existing progress' ? endedAt : undefined, inputText: '{', state: 'interrupted' } as const] : []),
    ] }],
  };
  const { client, writes } = wireFixture({ recoveryCapability: true, turn });
  const cursor = { seq: 4, epoch: 'recovery-epoch' };
  const state = { ...createViewState('s1'), blocks: [userBlock], turnTail: tail, cursor };
  const regenerateMessage = vi.fn();
  const controller = { sessionId: 's1', getAgentState: () => state, regenerateMessage };
  await expect(switchAndRecoverFailedRun(client, { kind: 'turn', controller, sessionId: 's1', agentId: 'main', tail, userBlock },
    switchChoice, new AbortController().signal)).resolves.toBe('submitted');
  if (progressed) {
    expect(regenerateMessage).not.toHaveBeenCalled();
    expect(writes[1]).toMatchObject({ route: 'prompt', body: { after_model_switch: writes[0]?.body['operationId'] } });
  } else {
    expect(writes[0]?.body['failedRun']).toEqual({ turnId: 2, originalMessageId: 'u2' });
    expect(regenerateMessage).toHaveBeenCalledExactlyOnceWith('u2', { agentId: 'main', expectedCursor: cursor,
      expectedFailedTurnId: 2, model: 'stub-alt', thinking: 'high' });
    expect(writes).toHaveLength(1);
  }
});

it('commits the exact concrete target verified for a model alias', async () => {
  const { client, writes } = wireFixture({ recoveryCapability: true, selectedAliasTarget: 'stub-alt' });
  await expect(switchAndRecoverFailedRun(client, { kind: 'subagent', ...target }, {
    ...switchChoice, toModel: 'selected-alias',
  }, new AbortController().signal)).resolves.toBe('submitted');
  expect(writes[0]?.body).toMatchObject({ model: 'stub-alt', thinking: 'high' });
  expect(writes[1]?.route).toBe('recovery');
});
