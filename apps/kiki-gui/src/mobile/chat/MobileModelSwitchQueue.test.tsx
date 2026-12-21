// @vitest-environment jsdom

/**
 * The mobile switch notice's change action edits the queued operation itself.
 *
 * The bug this pins: "change" on a pending switch only touched the composer's
 * picked model, leaving the queued operation untouched — and once it did open a
 * panel, the target was read-only. These cases drive the real notice button and
 * the real panel, then assert what reaches the wire: one
 * `updateAgentModelSwitch` for the row's own operation, carrying the revision
 * the panel opened on and the target the user picked — no new operation, no
 * settings write, no prompt.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ModelCatalogItem } from '@kiki/protocol';
import { modelSwitchConfigSchema } from '@kiki/protocol/rest/config';
import { translate } from '@kiki/session-core/i18n';
import type { NoticeBlock } from '@kiki/session-core/session';

import { I18nProvider } from '../../i18n';
import type { AgentModelSwitchEvent, KikiClient, ModelSwitchMode, QueuedModelSwitch } from '../../lib/client';
import { clearToasts, getToasts } from '../../lib/toasts';
import { ConnectionScope, type ConnectionValue } from '../../state/connection';
import { ModelSwitchNotice } from '../../components/model-switch/ModelSwitchNotice';
import { ModelDisplayProvider } from '../../components/timeline/ModelDisplayContext';
import { MobileModelSwitchQueue } from './MobileModelSwitchQueue';

const CATALOG = [
  { id: 'example/old', provider_id: 'example', remote_id: 'old', max_context_size: 200_000, support_efforts: ['low', 'high'], default_effort: 'low' },
  { id: 'example/new', provider_id: 'example', remote_id: 'new', max_context_size: 200_000, support_efforts: ['low', 'high'], default_effort: 'low' },
  // A third target with a different effort menu, so retargeting must re-resolve.
  { id: 'example/alt', provider_id: 'example', remote_id: 'alt', max_context_size: 200_000, support_efforts: ['medium'], default_effort: 'medium' },
  { id: 'example/basic', provider_id: 'example', remote_id: 'basic', max_context_size: 200_000, support_efforts: ['low'], default_effort: 'low' },
];

/** The shared picker renders full catalog rows; the flow only needs the narrow subset. */
const PICKER_MODELS = CATALOG as unknown as readonly ModelCatalogItem[];

function queuedEntry(overrides: {
  readonly operationId: string;
  readonly revision?: number;
  readonly state?: QueuedModelSwitch['receipt']['state'];
  readonly toModel?: string;
  readonly mode?: ModelSwitchMode;
  readonly thinking?: string | null;
}): QueuedModelSwitch {
  const model = overrides.toModel ?? 'example/new';
  const mode = overrides.mode ?? 'direct';
  return {
    input: {
      operationId: overrides.operationId,
      model,
      mode,
      ...(overrides.thinking === undefined ? {} : { thinking: overrides.thinking }),
    },
    revision: overrides.revision ?? 0,
    receipt: {
      operationId: overrides.operationId,
      agentId: 'main',
      state: overrides.state ?? 'pending',
      fromModel: 'example/old',
      toModel: model,
      mode,
    },
    originalBinding: { model: 'example/old', thinking: 'low' },
    queueIndex: 0,
  };
}

function noticeFor(entry: QueuedModelSwitch): NoticeBlock {
  return {
    kind: 'notice',
    id: `notice-${entry.input.operationId}`,
    createdAt: '2026-10-03T10:00:00.000Z',
    text: 'model.switch',
    tone: 'neutral',
    modelSwitch: {
      operationId: entry.input.operationId,
      mode: entry.receipt.mode,
      state: entry.receipt.state,
      from: entry.receipt.fromModel,
      to: entry.receipt.toModel,
    },
  };
}

interface SwitchInput {
  readonly operationId: string;
  readonly model: string;
  readonly mode: ModelSwitchMode;
  readonly thinking?: string | null;
}

/** A client answering exactly the switch-queue surface, recording every write. */
function createHarness(entries: readonly QueuedModelSwitch[]) {
  const listeners: Array<(event: AgentModelSwitchEvent) => void> = [];
  const receiptOf = (input: SwitchInput) => ({
    operationId: input.operationId,
    agentId: 'main',
    state: 'pending' as const,
    fromModel: 'example/old',
    toModel: input.model,
    mode: input.mode,
  });
  const harness = {
    entries: [...entries],
    listAgentModelSwitches: vi.fn(async () => harness.entries),
    subscribeAgentModelSwitches: vi.fn(
      (_sessionId: string, _agentId: string, listener: (event: AgentModelSwitchEvent) => void) => {
        listeners.push(listener);
        return {
          ready: Promise.resolve(),
          dispose: () => { listeners.splice(listeners.indexOf(listener), 1); },
        };
      },
    ),
    updateAgentModelSwitch: vi.fn(
      async (_sessionId: string, _agentId: string, input: SwitchInput, _expectedRevision?: number) => receiptOf(input),
    ),
    cancelAgentModelSwitch: vi.fn(async (_sessionId: string, _agentId: string, operationId: string) => ({
      operationId, agentId: 'main', state: 'cancelled' as const,
      fromModel: 'example/old', toModel: 'example/new', mode: 'direct' as const,
    })),
    recoverAgentModelSwitch: vi.fn(),
    preflightAgentModelSwitch: vi.fn(async (_s: string, _a: string, input: import('@kiki/protocol').ModelSwitchPreflightInput) => ({ model: input.model, thinking: input.thinking ?? 'high', source: input.thinking === null || input.thinking === undefined ? 'model_default' as const : 'explicit' as const })),
    switchAgentModel: vi.fn(),
    getConfig: vi.fn(async () => ({})),
    patchConfig: vi.fn(async () => ({ providers: {} })),
  };
  return {
    ...harness,
    emit: (event: AgentModelSwitchEvent) => {
      for (const listener of [...listeners]) listener(event);
    },
  };
}

type Harness = ReturnType<typeof createHarness>;

let root: Root | undefined;

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function render(element: React.ReactNode): Promise<HTMLDivElement> {
  const host = document.createElement('div');
  document.body.append(host);
  const created = createRoot(host);
  root = created;
  await act(async () => { created.render(element); });
  await settle();
  return host;
}

/**
 * The queue reads its client from the chat's own connection scope; the
 * lazily loaded workspace publishes the same shape around it.
 */
function scopedConnection(harness: Harness): ConnectionValue {
  return {
    scopeId: 'local',
    connectionId: null,
    connectionSource: 'app-shell',
    spaceKey: 'local',
    client: harness as unknown as KikiClient,
    klient: { identity: 'switch-queue-test' },
    wsStatus: 'open',
  } as unknown as ConnectionValue;
}

async function mountQueue(
  harness: Harness,
  notices: readonly NoticeBlock[] = harness.entries.map(noticeFor),
): Promise<HTMLDivElement> {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={query}>
      <I18nProvider>
        <ConnectionScope value={scopedConnection(harness)}>
          <MobileModelSwitchQueue
            sessionId="session_mobile"
            client={harness as unknown as KikiClient}
            active
            catalogItems={CATALOG}
            pickerModels={PICKER_MODELS}
            currentModel="example/old"
            carriedThinking="low"
            configModelSwitch={modelSwitchConfigSchema.parse({ default_mode: 'fresh', confirm: true, rules: [] })}
          >
            <ModelDisplayProvider catalog={CATALOG}>
              {notices.map((notice) => (
                <ModelSwitchNotice key={notice.id} block={notice} />
              ))}
            </ModelDisplayProvider>
          </MobileModelSwitchQueue>
        </ConnectionScope>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

async function click(element: Element | null | undefined): Promise<void> {
  if (!(element instanceof HTMLButtonElement)) throw new Error('missing button');
  await act(async () => { element.click(); });
  await settle();
}

function editButton(host: Element, operationId: string): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>(
    `[data-model-switch-operation="${operationId}"] [data-model-switch-action="edit"]`,
  );
}

function cancelButton(host: Element, operationId: string): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>(
    `[data-model-switch-operation="${operationId}"] [data-model-switch-action="cancel"]`,
  );
}

function dialogPanel(): Element | null {
  return document.querySelector('[role="alertdialog"]');
}

function confirmButton(): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>('[data-confirm-action="confirm"]')].at(-1);
}

function dialogCancelButton(): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')]
    .find((button) => button.textContent === translate('en', 'common.cancel'));
}

function modeButton(mode: ModelSwitchMode): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>(`[data-model-switch-mode="${mode}"]`)].at(-1);
}

function effortButton(level: string): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>(`[data-model-switch-effort="${level}"]`);
}

/** The target-model row's trigger inside the edit panel. */
function targetPickerTrigger(): HTMLButtonElement | undefined {
  return document.querySelector<HTMLButtonElement>('[data-model-switch-target] [data-model-picker]') ?? undefined;
}

/** Open the shared picker and choose one catalog model by its option value. */
async function pickTarget(modelId: string): Promise<void> {
  const trigger = targetPickerTrigger();
  if (trigger === undefined) throw new Error('missing target picker');
  await click(trigger);
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((candidate) => candidate.dataset['optionValue'] === modelId);
  if (option === undefined) throw new Error(`missing option ${modelId}`);
  await act(async () => { option.click(); });
  await settle();
}

beforeAll(() => {
  vi.stubGlobal('navigator', { language: 'en-US' });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

afterEach(async () => {
  if (root !== undefined) {
    const current = root;
    await act(async () => { current.unmount(); });
  }
  root = undefined;
  clearToasts();
});

describe('mobile model switch queue', () => {
  it.each([
    { automatic: 'omitted', thinking: undefined },
    { automatic: 'cleared', thinking: null },
  ])('retargets the same operation and revision with $automatic automatic effort', async ({ thinking }) => {
    const harness = createHarness([queuedEntry({ operationId: 'op-retarget', revision: 7, thinking })]);
    const host = await mountQueue(harness);

    await click(editButton(host, 'op-retarget'));

    // The panel starts on the queued target and offers a real model choice.
    expect(dialogPanel()?.textContent).toContain(translate('en', 'modelSwitch.dialog.title', { model: 'example/new' }));
    expect(targetPickerTrigger()).toBeDefined();

    await pickTarget('example/alt');

    // Title, and therefore the whole panel, follows the picked target.
    expect(dialogPanel()?.textContent).toContain(translate('en', 'modelSwitch.dialog.title', { model: 'example/alt' }));
    expect(effortButton('')?.getAttribute('aria-checked')).toBe('true');
    expect(document.querySelector('[data-model-switch-effort-adjusted]')).toBeNull();
    await click(modeButton('compact'));
    await click(confirmButton());

    expect(harness.updateAgentModelSwitch).toHaveBeenCalledTimes(1);
    const [sessionId, agentId, input, revision] = harness.updateAgentModelSwitch.mock.calls[0]!;
    expect(sessionId).toBe('session_mobile');
    expect(agentId).toBe('main');
    // Same operation, same revision guard, new target.
    expect(input).toMatchObject({ operationId: 'op-retarget', model: 'example/alt', mode: 'compact' });
    expect(input.thinking).toBe(thinking);
    expect(revision).toBe(7);
    expect(harness.switchAgentModel).not.toHaveBeenCalled();
    expect(harness.patchConfig).not.toHaveBeenCalled();
    expect(dialogPanel()).toBeNull();
  });

  it.each([
    { target: 'example/old', expectedEffort: 'high' },
    { target: 'example/basic', expectedEffort: 'low' },
  ])('preserves the chosen mode and submits a supported effort when retargeting to $target', async ({ target, expectedEffort }) => {
    const harness = createHarness([queuedEntry({ operationId: 'op-manual', thinking: 'low' })]);
    const host = await mountQueue(harness);
    await click(editButton(host, 'op-manual'));
    await click(modeButton('compact'));
    await click(effortButton('high'));

    await pickTarget(target);

    expect(modeButton('compact')?.getAttribute('aria-checked')).toBe('true');
    expect(effortButton(expectedEffort)?.getAttribute('aria-checked')).toBe('true');
    await click(confirmButton());
    expect(harness.updateAgentModelSwitch).toHaveBeenCalledExactlyOnceWith(
      'session_mobile', 'main', expect.objectContaining({ operationId: 'op-manual', model: target, mode: 'compact', thinking: expectedEffort }), 0,
    );
  });

  it('re-resolves the effort menu for the picked target and sends only a level it supports', async () => {
    const harness = createHarness([
      queuedEntry({ operationId: 'op-effort', revision: 2, toModel: 'example/new', thinking: 'high' }),
    ]);
    const host = await mountQueue(harness);

    await click(editButton(host, 'op-effort'));
    // `example/new` offers low/high, so the queued high level stands.
    expect(effortButton('high')).not.toBeNull();

    await pickTarget('example/alt');

    // `example/alt` only offers medium: the carried high level is substituted
    // and the panel says so instead of sending an unsupported level.
    expect(effortButton('high')).toBeNull();
    expect(effortButton('medium')).not.toBeNull();
    expect(document.querySelector('[data-model-switch-effort-adjusted]')).not.toBeNull();

    await click(modeButton('direct'));
    await click(confirmButton());

    const [, , input] = harness.updateAgentModelSwitch.mock.calls[0]!;
    expect(input).toMatchObject({ operationId: 'op-effort', model: 'example/alt', thinking: 'medium' });
  });

  it('keeps the queued switch untouched when the edit panel is cancelled after retargeting', async () => {
    const harness = createHarness([queuedEntry({ operationId: 'op-keep', revision: 3, toModel: 'example/new' })]);
    const host = await mountQueue(harness);

    await click(editButton(host, 'op-keep'));
    await pickTarget('example/alt');
    expect(dialogPanel()?.textContent).toContain(translate('en', 'modelSwitch.dialog.title', { model: 'example/alt' }));
    await click(dialogCancelButton());

    expect(dialogPanel()).toBeNull();
    expect(harness.updateAgentModelSwitch).not.toHaveBeenCalled();
    expect(harness.cancelAgentModelSwitch).not.toHaveBeenCalled();
    expect(harness.switchAgentModel).not.toHaveBeenCalled();

    // Re-opening starts from the queued target again, not the abandoned pick.
    await click(editButton(host, 'op-keep'));
    expect(dialogPanel()?.textContent).toContain(translate('en', 'modelSwitch.dialog.title', { model: 'example/new' }));
  });

  it('blocks dismissal and retargeting during save, then reopens at the refreshed revision after a conflict', async () => {
    const harness = createHarness([queuedEntry({ operationId: 'op-stale', revision: 2 })]);
    const update = Promise.withResolvers<never>();
    harness.updateAgentModelSwitch.mockReturnValueOnce(update.promise);
    const host = await mountQueue(harness);
    const readsBefore = harness.listAgentModelSwitches.mock.calls.length;

    await click(editButton(host, 'op-stale'));
    await pickTarget('example/alt');
    await click(confirmButton());

    expect(targetPickerTrigger()?.disabled).toBe(true);
    expect(dialogCancelButton()?.disabled).toBe(true);
    expect(confirmButton()?.disabled).toBe(true);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(dialogPanel()).not.toBeNull();
    await act(async () => { dialogPanel()!.parentElement!.click(); });
    expect(dialogPanel()).not.toBeNull();
    expect(harness.updateAgentModelSwitch).toHaveBeenCalledTimes(1);
    expect(harness.updateAgentModelSwitch.mock.calls[0]![3]).toBe(2);

    const snapshot = Promise.withResolvers<QueuedModelSwitch[]>();
    harness.listAgentModelSwitches.mockReturnValueOnce(snapshot.promise);
    await act(async () => { update.reject(new Error('Only an unchanged pending model switch can be edited.')); });
    await settle();

    expect(harness.listAgentModelSwitches.mock.calls.length).toBeGreaterThan(readsBefore);
    expect(confirmButton()?.disabled).toBe(true);
    await click(confirmButton());
    expect(harness.updateAgentModelSwitch).toHaveBeenCalledTimes(1);

    harness.entries[0] = queuedEntry({ operationId: 'op-stale', revision: 3, toModel: 'example/basic' });
    await act(async () => { snapshot.resolve(harness.entries); });
    expect(dialogPanel()).toBeNull();
    expect(harness.switchAgentModel).not.toHaveBeenCalled();
    expect(getToasts()).toContainEqual(expect.objectContaining({
      tone: 'error',
      text: translate('en', 'modelSwitch.updateFailed', {
        detail: 'Only an unchanged pending model switch can be edited.',
      }),
    }));

    await click(editButton(host, 'op-stale'));
    expect(dialogPanel()?.textContent).toContain(translate('en', 'modelSwitch.dialog.title', { model: 'example/basic' }));
    await click(confirmButton());
    expect(harness.updateAgentModelSwitch).toHaveBeenLastCalledWith(
      'session_mobile', 'main', expect.objectContaining({ operationId: 'op-stale', model: 'example/basic' }), 3,
    );
  });

  it('allows retrying the same edit when the save and refresh both fail due to the network', async () => {
    const harness = createHarness([queuedEntry({ operationId: 'op-network', revision: 2 })]);
    const host = await mountQueue(harness);
    await click(editButton(host, 'op-network'));
    await pickTarget('example/alt');
    harness.updateAgentModelSwitch.mockRejectedValueOnce(new Error('Network unavailable'));
    harness.listAgentModelSwitches.mockRejectedValueOnce(new Error('Network unavailable'));

    await click(confirmButton());

    expect(confirmButton()?.disabled).toBe(false);
    await click(confirmButton());
    expect(harness.updateAgentModelSwitch).toHaveBeenCalledTimes(2);
    expect(harness.updateAgentModelSwitch).toHaveBeenLastCalledWith(
      'session_mobile', 'main', expect.objectContaining({ operationId: 'op-network', model: 'example/alt' }), 2,
    );
  });

  it('closes the panel when another surface settles or retargets the queued operation', async () => {
    const harness = createHarness([queuedEntry({ operationId: 'op-remote', revision: 1, toModel: 'example/new' })]);
    const host = await mountQueue(harness);

    await click(editButton(host, 'op-remote'));
    expect(dialogPanel()).not.toBeNull();

    // Same operation, re-targeted elsewhere: this panel's revision is stale.
    await act(async () => {
      harness.emit({
        kind: 'queued',
        queueIndex: 0,
        entry: queuedEntry({ operationId: 'op-remote', revision: 2, toModel: 'example/alt' }),
      });
    });
    await settle();

    expect(dialogPanel()).toBeNull();
    expect(harness.updateAgentModelSwitch).not.toHaveBeenCalled();

    // And again when it settles outright.
    await click(editButton(host, 'op-remote'));
    expect(dialogPanel()).not.toBeNull();
    await act(async () => {
      harness.emit({
        kind: 'status',
        operationId: 'op-remote',
        receipt: {
          operationId: 'op-remote',
          agentId: 'main',
          state: 'completed',
          fromModel: 'example/old',
          toModel: 'example/alt',
          mode: 'direct',
        },
      });
    });
    await settle();

    expect(dialogPanel()).toBeNull();
    expect(harness.updateAgentModelSwitch).not.toHaveBeenCalled();
  });

  it('re-reads the queue instead of opening a panel for a notice whose operation is gone', async () => {
    // A notice from an older transcript page: the engine no longer tracks the
    // operation, so this queue read never returns it.
    const harness = createHarness([]);
    const host = await mountQueue(harness, [noticeFor(queuedEntry({ operationId: 'op-gone' }))]);
    const readsBefore = harness.listAgentModelSwitches.mock.calls.length;

    await click(editButton(host, 'op-gone'));

    expect(dialogPanel()).toBeNull();
    expect(harness.listAgentModelSwitches.mock.calls.length).toBeGreaterThan(readsBefore);
    expect(harness.updateAgentModelSwitch).not.toHaveBeenCalled();
  });

  it('cancels the queued operation the row belongs to', async () => {
    const harness = createHarness([queuedEntry({ operationId: 'op-cancel', revision: 0 })]);
    const host = await mountQueue(harness);

    await click(cancelButton(host, 'op-cancel'));

    expect(harness.cancelAgentModelSwitch).toHaveBeenCalledWith('session_mobile', 'main', 'op-cancel');
    expect(harness.switchAgentModel).not.toHaveBeenCalled();
  });

  it('keeps the notices copy-only when the client cannot answer the switch queue', async () => {
    const harness = createHarness([]);
    const thin = {
      ...harness,
      listAgentModelSwitches: undefined,
      subscribeAgentModelSwitches: undefined,
    } as unknown as KikiClient;
    const host = await render(
      <I18nProvider>
        <ConnectionScope value={scopedConnection(harness)}>
          <MobileModelSwitchQueue sessionId="session_mobile" client={thin} active catalogItems={CATALOG} pickerModels={PICKER_MODELS} currentModel="example/old">
            <ModelDisplayProvider catalog={CATALOG}>
              <ModelSwitchNotice block={noticeFor(queuedEntry({ operationId: 'op-thin' }))} />
            </ModelDisplayProvider>
          </MobileModelSwitchQueue>
        </ConnectionScope>
      </I18nProvider>,
    );

    expect(host.querySelector('[data-model-switch-action="edit"]')).toBeNull();
    expect(harness.listAgentModelSwitches).not.toHaveBeenCalled();
  });
});
