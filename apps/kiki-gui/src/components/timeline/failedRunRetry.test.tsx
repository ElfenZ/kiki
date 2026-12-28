// @vitest-environment jsdom

/** The one retry a transient upstream failure offers, on the main turn and on a subagent run. */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createViewState, type SubagentEnding, type TurnTailInfo } from '@kiki/session-core/session';

import { I18nProvider } from '../../i18n';
import { FailedRunSwitchError, UnconfirmedRecoveryError, type FailedRunRecoveryResult } from '../../lib/failedRunRecovery';
import { clearToasts, getToasts } from '../../lib/toasts';
import { SubagentEndedRow } from './FoldRows';
import { resetRecoveryAttempts } from './recoveryAttempts';
import { SubagentRecoveryContext, type SubagentRecoveryScope } from './subagentRecovery';
import { SwitchModelRetry, type SwitchModelRetryRequest } from './SwitchModelRetry';
import { TurnTailSurface, type TurnTailSurfaceProps } from './TurnTailSurface';

const requests = vi.hoisted(() => ({ subagent: vi.fn(), switchAndRecover: vi.fn() }));
const connection = vi.hoisted(() => ({ value: undefined as unknown }));

vi.mock('../../state/connection', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../state/connection')>()),
  useConnection: () => connection.value,
  useOptionalConnection: () => null,
}));

vi.mock('../../lib/failedRunRecovery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/failedRunRecovery')>()),
  recoverFailedSubagentRun: requests.subagent,
  switchAndRecoverFailedRun: requests.switchAndRecover,
}));

const RESET = 'Retry attempts exhausted (5/5). Connection error. (ECONNRESET, stage=socket: read ECONNRESET)';

const roots: Root[] = [];

function mount(node: React.ReactNode): HTMLDivElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => { flushSync(() => { root.render(<I18nProvider>{node}</I18nProvider>); }); });
  return container;
}

beforeEach(() => {
  localStorage.setItem('kiki.locale', 'zh');
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  requests.subagent.mockReset();
  requests.switchAndRecover.mockReset();
  resetRecoveryAttempts();
  clearToasts();
});

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop()!;
    act(() => { root.unmount(); });
  }
  document.body.innerHTML = '';
  localStorage.clear();
  vi.unstubAllGlobals();
});

function failedTail(error: string): TurnTailInfo {
  return {
    turnId: 't4', state: 'failed', error, errorDetails: `{"name":"APIConnectionError"}`, endedAt: '2026-01-01T00:00:00.000Z',
    durationMs: undefined, ttftMs: undefined, usage: undefined, tokensPerSecond: undefined,
  };
}

function tailCard(error: string, props: Partial<TurnTailSurfaceProps> = {}) {
  return mount(
    <TurnTailSurface
      agentId="main"
      tail={failedTail(error)}
      failedHasWork
      hasOriginalRetry
      hasDraftRestore
      onContinueFailed={() => undefined}
      onRetryFailed={() => undefined}
      onRestoreDraft={() => undefined}
      onOpenModelPicker={() => undefined}
      {...props}
    />,
  );
}

const buttonTexts = (container: HTMLElement) =>
  [...container.querySelectorAll('[data-error-action]')].map((button) => button.textContent);

describe('transient failure on the main turn', () => {
  it.each([
    ['continue', '保留已完成的进度，接着做'],
    ['retry', '重试本轮'],
  ] as const)('offers a single retry that reports %s in its tooltip and submits once', async (kind, title) => {
    const submit = vi.fn(async () => 'submitted' as const);
    const card = tailCard(RESET, { transientRecovery: { key: `turn:${kind}`, kind, submit } });
    expect(buttonTexts(card)).toEqual(['重试']);
    const retry = card.querySelector<HTMLButtonElement>('[data-turn-tail-retry-now]')!;
    expect(retry.title).toBe(title);
    expect(card.querySelector('[data-error-raw-toggle]')).not.toBeNull();

    await act(async () => { retry.click(); retry.click(); });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(retry.textContent).toBe('已重试');
    expect(retry.disabled).toBe(true);
  });

  it('says a dispatched agent resumes itself, even when its turn had no output', () => {
    const submit = vi.fn(async () => 'submitted' as const);
    const card = tailCard(RESET, { agentId: 'agent-1', transientRecovery: { key: 'turn:child', kind: 'retry', resumesAgent: true, submit } });
    expect(card.querySelector<HTMLButtonElement>('[data-turn-tail-retry-now]')!.title).toBe('原智能体带着已有上下文接着做');
  });

  it('stays usable after a send that certainly did not happen or a stale run', async () => {
    const submit = vi.fn<() => Promise<'submitted' | 'stale'>>()
      .mockRejectedValueOnce(new Error('could not read the session'))
      .mockResolvedValueOnce('stale');
    const card = tailCard(RESET, { transientRecovery: { key: 'turn:flaky', kind: 'continue', submit } });
    const retry = () => card.querySelector<HTMLButtonElement>('[data-turn-tail-retry-now]')!;

    await act(async () => { retry().click(); });
    expect(card.querySelector('[data-error-note]')?.textContent).toContain('重试没有发出');
    expect(retry().disabled).toBe(false);

    await act(async () => { retry().click(); });
    expect(card.querySelector('[data-error-note]')?.textContent).toContain('这次失败已失效，或已经重试过');
    expect(card.textContent).not.toContain('已重试');
  });

  it.each([
    ['busy', '还有任务在处理或排队'],
    ['unverified', '暂时无法核实当前状态'],
  ] as const)('says nothing was sent on %s and lets the same button send later', async (result, reason) => {
    const submit = vi.fn<() => Promise<FailedRunRecoveryResult>>()
      .mockResolvedValueOnce(result)
      .mockResolvedValueOnce('submitted');
    const card = tailCard(RESET, { transientRecovery: { key: `turn:${result}`, kind: 'continue', submit, switchModel: vi.fn() } });
    const retry = () => card.querySelector<HTMLButtonElement>('[data-turn-tail-retry-now]')!;

    await act(async () => { retry().click(); });
    expect(card.querySelector('[data-error-note]')?.textContent).toContain('重试没有发出');
    expect(card.querySelector('[data-error-note]')?.textContent).toContain(reason);
    expect(retry().textContent).toBe('重试');
    expect(retry().disabled).toBe(false);
    expect(card.querySelector<HTMLButtonElement>('[data-turn-tail-switch-retry]')!.disabled).toBe(false);

    await act(async () => { retry().click(); });
    expect(submit).toHaveBeenCalledTimes(2);
    expect(retry().textContent).toBe('已重试');
    expect(card.querySelector('[data-error-note]')).toBeNull();
  });

  it('locks and keeps the warning when the request may have been delivered', async () => {
    const submit = vi.fn<() => Promise<'submitted'>>().mockRejectedValue(new UnconfirmedRecoveryError(new Error('socket closed')));
    const card = tailCard(RESET, { transientRecovery: { key: 'turn:unknown', kind: 'continue', submit } });
    const retry = card.querySelector<HTMLButtonElement>('[data-turn-tail-retry-now]')!;

    await act(async () => { retry.click(); });
    await act(async () => { retry.click(); });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(retry.disabled).toBe(true);
    expect(card.querySelector('[data-error-note]')?.textContent).toContain('重试送达未确认');
  });

  it('offers nothing that would redo the turn on a read-only or unsupported surface', () => {
    const submit = vi.fn(async () => 'submitted' as const);
    expect(buttonTexts(tailCard(RESET, { readOnly: true, transientRecovery: { key: 'turn:ro', kind: 'retry', submit } }))).toEqual([]);
    // With no way to resend, the text can still be handed back to the composer.
    expect(buttonTexts(tailCard(RESET))).toEqual(['恢复为草稿']);
  });

  it('leaves rate limit and context failures on their own actions', () => {
    const submit = vi.fn(async () => 'submitted' as const);
    const transientRecovery = { key: 'turn:other', kind: 'retry' as const, submit };
    expect(buttonTexts(tailCard('429 too many requests', { transientRecovery }))).toEqual(['继续', '重试', '切换模型']);
    expect(tailCard('context length exceeded', { transientRecovery, onCompactContext: () => undefined })
      .querySelector('[data-turn-tail-compact]')).not.toBeNull();
  });
});

const ENDING: SubagentEnding = {
  kind: 'subagent-ended',
  id: 'ended-task-task-1',
  turnId: 't3',
  agentId: 'agent-1',
  taskId: 'task-1',
  task: { id: 'task-1', agent_id: 'agent-1', status: 'failed', stop_reason: RESET, started_at: '2026-01-01T00:00:00.000Z' },
  outcome: 'failed',
  note: { kind: 'system', id: 'note-1', variant: 'task', text: 'Background agent failed', createdAt: '2026-01-01T00:00:00Z' },
  dispatchOnPage: false,
};

const SCOPE: SubagentRecoveryScope = {
  client: {} as SubagentRecoveryScope['client'],
  sessionId: 'session-1',
  agentId: 'main',
  tasks: [{ id: 'task-1', agent_id: 'agent-1', status: 'failed', started_at: '2026-01-01T00:00:00.000Z' }],
  endedRuns: new Set(['task-1']),
  liveAgents: new Set(),
};

function endedRow(scope: SubagentRecoveryScope | undefined, ending = ENDING) {
  return mount(
    <SubagentRecoveryContext.Provider value={scope}>
      <SubagentEndedRow ending={ending} name="scout" model={undefined} summary={undefined} elapsed="2m"
        onOpenAgent={() => undefined} renderReceipt={(markdown) => <div>{markdown}</div>} />
    </SubagentRecoveryContext.Provider>,
  );
}

const rowRetry = (row: HTMLElement) => row.querySelector<HTMLButtonElement>('[data-subagent-run-retry]');

describe('transient failure of a subagent run', () => {
  it('resumes that agent once and keeps the lock across a remount', async () => {
    requests.subagent.mockResolvedValue('submitted');
    const row = endedRow(SCOPE);
    const retry = rowRetry(row)!;
    expect(retry.textContent).toBe('重试');
    expect(retry.title).toBe('原智能体带着已有上下文接着做');

    await act(async () => { retry.click(); retry.click(); });
    expect(requests.subagent).toHaveBeenCalledTimes(1);
    expect(requests.subagent).toHaveBeenCalledWith(SCOPE.client,
      { sessionId: 'session-1', ownerAgentId: 'main', agentId: 'agent-1', taskId: 'task-1', locale: 'zh' });
    expect(rowRetry(endedRow(SCOPE))!.disabled).toBe(true);
  });

  it('reports a stale run without claiming it was sent', async () => {
    requests.subagent.mockResolvedValue('stale');
    const row = endedRow(SCOPE);
    await act(async () => { rowRetry(row)!.click(); });
    expect(row.querySelector('[data-subagent-retry-note="stale"]')?.textContent).toContain('这次失败已失效');
    expect(row.textContent).not.toContain('已重试');
  });

  it.each(['busy', 'unverified'] as const)('keeps both buttons of a run usable after %s', async (result) => {
    requests.subagent.mockResolvedValue(result);
    const row = endedRow({ ...SCOPE, switchModel: { supports: () => true, open: vi.fn() } });
    await act(async () => { rowRetry(row)!.click(); });
    expect(row.querySelector(`[data-subagent-retry-note="${result}"]`)?.textContent).toContain('重试没有发出');
    expect(rowRetry(row)!.textContent).toBe('重试');
    expect(rowRetry(row)!.disabled).toBe(false);
    expect(row.querySelector<HTMLButtonElement>('[data-subagent-switch-retry]')!.disabled).toBe(false);
    await act(async () => { rowRetry(row)!.click(); });
    expect(requests.subagent).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['read-only surface', undefined],
    ['agent already working', { ...SCOPE, liveAgents: new Set(['agent-1']) }],
    ['newer run of the same agent', { ...SCOPE, tasks: [...SCOPE.tasks, { id: 'task-2', agent_id: 'agent-1', status: 'completed', started_at: '2026-01-01T01:00:00.000Z' }] }],
  ])('offers no retry: %s', (_label, scope) => {
    expect(rowRetry(endedRow(scope))).toBeNull();
  });

  it('offers no retry for a failure that is not a transient upstream one', () => {
    const task = { ...ENDING.task!, stop_reason: '401 invalid api key' };
    expect(rowRetry(endedRow(SCOPE, { ...ENDING, task }))).toBeNull();
  });
});

describe('switching the model before a retry', () => {
  it('sits beside the plain retry on both the turn card and the run row', async () => {
    const switchModel = vi.fn();
    const card = tailCard(RESET, { transientRecovery: { key: 'turn:switch', kind: 'continue', submit: async () => 'submitted', switchModel } });
    expect(buttonTexts(card)).toEqual(['重试', '切换模型重试']);
    const button = card.querySelector<HTMLButtonElement>('[data-turn-tail-switch-retry]')!;
    await act(async () => { button.click(); });
    expect(switchModel).toHaveBeenCalledWith(button);

    const open = vi.fn();
    const row = endedRow({ ...SCOPE, switchModel: { supports: () => true, open } });
    await act(async () => { row.querySelector<HTMLButtonElement>('[data-subagent-switch-retry]')!.click(); });
    expect(open.mock.calls[0]![0]).toMatchObject({
      sessionId: 'session-1', agentId: 'agent-1', target: { kind: 'subagent', taskId: 'task-1', ownerAgentId: 'main' },
    });
    expect(requests.subagent).not.toHaveBeenCalled();
  });

  it('is absent for an agent whose model cannot be changed, and wraps below the row on a narrow screen', () => {
    const external = endedRow({ ...SCOPE, switchModel: { supports: () => false, open: vi.fn() } });
    expect(external.querySelector('[data-subagent-switch-retry]')).toBeNull();
    expect(rowRetry(external)).not.toBeNull();

    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 639px)', media: query,
      addEventListener: () => undefined, removeEventListener: () => undefined,
    }));
    const narrow = endedRow({ ...SCOPE, switchModel: { supports: () => true, open: vi.fn() } });
    const actions = narrow.querySelector('[data-subagent-retry-actions]')!;
    expect([...actions.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['重试', '切换模型重试']);
    expect(narrow.querySelector('[data-activity-row] [data-subagent-run-retry]')).toBeNull();
    // The run time gives up its column so how the run ended stays readable.
    expect(narrow.textContent).not.toContain('2m');
  });
});

const catalog = ['old', 'new'].map((name) => ({
  id: `example/${name}`, provider_id: 'example', remote_id: name, display_name: `Example ${name}`, max_context_size: 100_000,
}));

function panel({ recoveryCapability = true }: { recoveryCapability?: boolean } = {}) {
  const client = {
    klient: {},
    listModels: async () => ({ items: catalog, aliases: [] }),
    listProviders: async () => ({ items: [] }),
    listOAuthMethods: async () => [],
    getConfig: async () => ({ providers: {} }),
    listAgentModelSwitches: async () => [],
    subscribeAgentModelSwitches: () => ({ ready: Promise.resolve(), dispose: () => undefined }),
    preflightAgentModelSwitch: vi.fn(async (_session: string, _agent: string, input: { model: string; thinking?: string | null }) => ({
      model: input.model, thinking: input.thinking ?? 'high', source: 'explicit' as const,
      ...(recoveryCapability ? { failedRunRecovery: true } : {}),
    })),
    switchAgentModel: vi.fn(),
  };
  connection.value = { client, scopeId: 'scope', wsStatus: 'open' };
  const anchor = document.createElement('button');
  document.body.append(anchor);
  const request: SwitchModelRetryRequest = {
    key: 'subagent:session-1:agent-1:task-1', sessionId: 'session-1', agentId: 'agent-1', anchor,
    target: { kind: 'subagent', sessionId: 'session-1', ownerAgentId: 'main', agentId: 'agent-1', taskId: 'task-1' },
  };
  const onDone = vi.fn();
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = mount(
    <QueryClientProvider client={queries}>
      <SwitchModelRetry request={request} client={client as never} state={createViewState('session-1')}
        shownAgentId="main" agentState={{ ...createViewState('session-1'), model: 'example/old' }} onDone={onDone} />
    </QueryClientProvider>,
  );
  return { client, onDone, anchor, host };
}

const option = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  .find((row) => row.textContent?.includes(`Example ${name}`));
const find = (selector: string) => document.body.querySelector<HTMLButtonElement>(selector);
const waitFor = (assertion: () => void) => act(async () => { await vi.waitFor(assertion); });

async function pick(name: string): Promise<void> {
  await waitFor(() => expect(option(name)).toBeDefined());
  await act(async () => { option(name)!.click(); });
}

describe('the switch and retry panel', () => {
  it('switches only the failed agent, once, with the modes that lose the request disabled', async () => {
    requests.switchAndRecover.mockResolvedValue('submitted');
    const { client, onDone } = panel();
    await pick('new');
    await waitFor(() => expect(find('[data-model-switch-mode="direct"]')).not.toBeNull());
    expect(find('[data-model-switch-mode="fresh"]')!.disabled).toBe(true);
    expect(find('[data-model-switch-mode="compact"]')!.disabled).toBe(true);
    expect(requests.switchAndRecover).not.toHaveBeenCalled();
    await waitFor(() => expect(find('[data-confirm-action="confirm"]')!.disabled).toBe(false));
    await act(async () => { find('[data-confirm-action="confirm"]')!.click(); find('[data-confirm-action="confirm"]')?.click(); });
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(requests.switchAndRecover).toHaveBeenCalledTimes(1);
    expect(requests.switchAndRecover.mock.calls[0]![1]).toMatchObject({ kind: 'subagent', agentId: 'agent-1' });
    expect(requests.switchAndRecover.mock.calls[0]![2]).toMatchObject({ fromModel: 'example/old', toModel: 'example/new', mode: 'direct' });
    expect(client.preflightAgentModelSwitch.mock.calls.every((call) => call[1] === 'agent-1')).toBe(true);
    expect(client.switchAgentModel).not.toHaveBeenCalled();
    expect(find('[data-model-switch-mode]')).toBeNull();
  });

  it.each(['cancel', 'escape', 'current model'])('sends nothing on %s', async (way) => {
    const { onDone, anchor, host } = panel();
    if (way === 'current model') {
      await pick('old');
    } else {
      await pick('new');
      await waitFor(() => expect(find('[data-model-switch-mode="direct"]')).not.toBeNull());
      // Portaled out of the timeline, so no scrolling or transformed row can clip it.
      const dialog = find('[role="alertdialog"]')!;
      expect(host.contains(dialog)).toBe(false);
      const cancel = [...dialog.querySelectorAll('button')].find((button) => button.textContent === '取消')!;
      await waitFor(() => expect(document.activeElement).toBe(cancel));
      await act(async () => {
        if (way === 'cancel') cancel.click();
        else cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
    }
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    await waitFor(() => expect(document.activeElement).toBe(anchor));
    expect(requests.switchAndRecover).not.toHaveBeenCalled();
    expect(find('[data-model-switch-mode]')).toBeNull();
  });

  it('leaves the panel after a refused switch so the run can be retried again', async () => {
    requests.switchAndRecover.mockRejectedValue(new FailedRunSwitchError('capacity', 'example/new'));
    const { onDone } = panel();
    await pick('new');
    await waitFor(() => expect(find('[data-confirm-action="confirm"]')?.disabled).toBe(false));
    await act(async () => { find('[data-confirm-action="confirm"]')!.click(); });
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(find('[data-model-switch-mode]')).toBeNull();
    expect(tailCard(RESET, { transientRecovery: { key: 'subagent:session-1:agent-1:task-1', kind: 'continue', submit: async () => 'submitted' } })
      .querySelector<HTMLButtonElement>('[data-turn-tail-retry-now]')!.disabled).toBe(false);
  });

  async function confirmSwitch(): Promise<HTMLButtonElement> {
    const { onDone } = panel();
    await pick('new');
    await waitFor(() => expect(find('[data-confirm-action="confirm"]')?.disabled).toBe(false));
    await act(async () => { find('[data-confirm-action="confirm"]')!.click(); });
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    return tailCard(RESET, { transientRecovery: { key: 'subagent:session-1:agent-1:task-1', kind: 'continue', submit: async () => 'submitted' } })
      .querySelector<HTMLButtonElement>('[data-turn-tail-retry-now]')!;
  }
  const cardNote = () => document.body.querySelector('[data-error-note]')?.textContent;
  const toastTexts = () => getToasts().map((toast) => toast.text);

  it.each([
    ['busy', '还有任务在处理或排队'],
    ['unverified', '暂时无法核实当前状态'],
    ['stale', '这次失败已失效'],
  ] as const)('says neither the switch nor the retry happened on %s', async (result, reason) => {
    requests.switchAndRecover.mockResolvedValue(result);
    const retry = await confirmSwitch();
    expect(toastTexts()).toEqual([expect.stringContaining('模型没有切换，重试也没有发出')]);
    expect(toastTexts()[0]).toContain(reason);
    expect(cardNote()).toContain(reason);
    expect(retry.textContent).toBe('重试');
    expect(retry.disabled).toBe(false);
  });

  it.each([
    ['busy', '还有任务在处理或排队'],
    ['unverified', '暂时无法核实当前状态'],
  ] as const)('says the model switched but the retry was held on %s', async (held, reason) => {
    requests.switchAndRecover.mockRejectedValue(new FailedRunSwitchError('afterSwitch', 'example/new', { reason: held }));
    const retry = await confirmSwitch();
    expect(toastTexts()).toEqual([expect.stringContaining('已切换到 example/new，重试没有发出')]);
    expect(toastTexts()[0]).toContain(reason);
    expect(cardNote()).toContain(reason);
    expect(retry.disabled).toBe(false);
  });

  it('says the model switched and the failure is no longer current', async () => {
    requests.switchAndRecover.mockRejectedValue(new FailedRunSwitchError('afterSwitch', 'example/new', { reason: 'stale' }));
    await confirmSwitch();
    expect(toastTexts()).toEqual([expect.stringContaining('已切换到 example/new，原任务未重试')]);
    expect(cardNote()).toContain('这次失败已失效');
  });

  it('keeps the retry usable when only the model switch is unconfirmed', async () => {
    requests.switchAndRecover.mockRejectedValue(new UnconfirmedRecoveryError(new Error('socket closed')));
    const retry = await confirmSwitch();
    expect(toastTexts()).toEqual([expect.stringContaining('尚未发送重试')]);
    expect(cardNote()).toContain('重试没有发出：无法确认模型是否已切换');
    expect(retry.textContent).toBe('重试');
    expect(retry.disabled).toBe(false);
  });

  it('locks when the retry after a switch may have been delivered', async () => {
    requests.switchAndRecover.mockRejectedValue(
      new UnconfirmedRecoveryError(new FailedRunSwitchError('afterSwitch', 'example/new', new Error('socket closed'))));
    const retry = await confirmSwitch();
    expect(toastTexts()).toEqual([expect.stringContaining('无法确认是否已重试')]);
    expect(cardNote()).toContain('重试送达未确认');
    expect(retry.textContent).toBe('重试');
    expect(retry.disabled).toBe(true);
  });

  it('writes nothing on a server that cannot confirm a safe switch', async () => {
    const { client, onDone } = panel({ recoveryCapability: false });
    await pick('new');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(find('[data-model-switch-mode]')).toBeNull();
    expect(requests.switchAndRecover).not.toHaveBeenCalled();
    expect(client.switchAgentModel).not.toHaveBeenCalled();
  });
});
