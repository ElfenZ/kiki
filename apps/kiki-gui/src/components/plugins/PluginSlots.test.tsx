// @vitest-environment jsdom

import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PluginGuiSlotContribution } from '@kiki/protocol';
import { LOCALE_STORAGE_KEY } from '@kiki/session-core/i18n';
import { subscribePluginPromptInserts, type PluginPromptInsertRequest } from '@kiki/session-core';
import { createKlientFromChannel, type KlientChannel } from '@kiki/klient';
import { subscribePluginFreshness } from '../../lib/pluginFreshness';

import { I18nProvider } from '../../i18n';
import { MediaPreviewContext, type MediaPreviewApi } from '../mediaPreviewContext';
import { registerSessionPluginPanelOpener } from '../../lib/pluginPanelPreview';
import { PluginComposerSlots, buildPluginPanelHref, fetchPluginGuiSlots } from './PluginComposerSlots';
import { PluginStatusCapsules } from './PluginStatusCapsules';
import { PluginMessageActions } from './PluginMessageActions';
import { PluginSettingsSectionSlotList } from './PluginSettingsSectionCard';
import { PluginToolCardBody, resolvePluginToolTargetNode } from './PluginToolCardBody';

const connection = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('../../state/connection', () => ({
  useOptionalConnection: () => connection.value,
  useConnection: () => connection.value,
}));

let container: HTMLDivElement;
let root: Root;

function LocationEcho() {
  const location = useLocation();
  return <div data-location={`${location.pathname}${location.search}${location.hash}`} />;
}

function renderWithProviders(ui: React.ReactNode, locale: 'en' | 'zh' = 'en', path = '/s/sess-1') {
  localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider>
          <MemoryRouter initialEntries={[path]}>
            {ui}
            <LocationEcho />
          </MemoryRouter>
        </I18nProvider>
      </QueryClientProvider>,
    );
  });
}

beforeEach(() => {
  (globalThis as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  localStorage.removeItem(LOCALE_STORAGE_KEY);
  connection.value = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SAMPLE_SLOTS: readonly PluginGuiSlotContribution[] = [
  {
    slot: 'composer-toolbar',
    pluginId: 'cordis-git',
    id: 'stage-review',
    label: { default: 'Stage review', zh: '暂存审阅' },
    badgeText: '3',
    tone: 'accent',
    order: 10,
    action: {
      kind: 'insert_prompt',
      text: 'Review staged hunks for $ARGUMENTS',
      submit: false,
    },
  },
  {
    slot: 'composer-toolbar',
    pluginId: 'cordis-git',
    id: 'open-board',
    label: { default: 'Open panel', zh: '打开面板' },
    tone: 'neutral',
    order: 20,
    action: {
      kind: 'open_plugin_panel',
      panelId: 'overview',
    },
  },
  {
    slot: 'status-capsule',
    pluginId: 'cordis-lsp',
    id: 'tsserver',
    label: { default: 'TS Server', zh: '类型服务' },
    valueText: '14ms',
    dotTone: 'ok',
    order: 5,
    action: {
      kind: 'open_settings_section',
      sectionId: 'plugins',
    },
  },
  {
    slot: 'message-action',
    pluginId: 'cordis-notes',
    id: 'save-answer',
    label: { default: 'Pin to notes', zh: '收入笔记' },
    appliesToRoles: ['assistant'],
    order: 10,
    action: {
      kind: 'insert_prompt',
      text: 'Summarize pinned note',
      submit: true,
    },
  },
  {
    slot: 'settings-section',
    pluginId: 'cordis-lsp',
    id: 'language-servers',
    title: { default: 'Language server diagnostics', zh: '语言服务诊断' },
    subtitle: { default: 'Workspace hover & symbol indexing', zh: '工作区悬停与符号索引' },
    order: 10,
  },
];

describe('E12 declarative plugin GUI slot components', () => {
  it('renders Slot 1 composer toolbar chips, dispatches prompt inserts, and navigates to plugin panels', () => {
    const received: PluginPromptInsertRequest[] = [];
    const unsubscribe = subscribePluginPromptInserts('sess-1', (req) => {
      received.push(req);
      return true;
    });

    renderWithProviders(
      <PluginComposerSlots
        slots={SAMPLE_SLOTS}
        sessionId="sess-1"
        workspaceId="ws-1"
      />,
      'zh',
    );

    const chips = container.querySelectorAll<HTMLButtonElement>('[data-plugin-composer-slot]');
    expect(chips).toHaveLength(2);
    expect(chips[0]?.getAttribute('aria-label')).toContain('暂存审阅');
    expect(chips[0]?.textContent).toContain('3');

    act(() => {
      chips[0]?.click();
    });
    expect(received).toEqual([{ text: 'Review staged hunks for $ARGUMENTS', submit: false, args: undefined }]);

    act(() => {
      chips[1]?.click();
    });
    const loc = container.querySelector('[data-location]')?.getAttribute('data-location');
    expect(loc).toBe(
      buildPluginPanelHref({
        pluginId: 'cordis-git',
        panelId: 'overview',
        sessionId: 'sess-1',
        workspaceId: 'ws-1',
      }),
    );

    unsubscribe();
  });

  it.each(['ws-selected', undefined])('passes workspace %s to the local preview without navigation or another session opener', (workspaceId) => {
    const openPluginPanel = vi.fn();
    const otherOpen = vi.fn();
    const handle = registerSessionPluginPanelOpener({ sessionId: 'other-session', open: otherOpen });
    renderWithProviders(
      <MediaPreviewContext.Provider value={{ openPluginPanel } as unknown as MediaPreviewApi}>
        <PluginComposerSlots slots={SAMPLE_SLOTS} workspaceId={workspaceId} />
      </MediaPreviewContext.Provider>, 'en', '/new',
    );
    act(() => { container.querySelector<HTMLButtonElement>('[data-plugin-composer-slot="cordis-git:open-board"]')!.click(); });
    expect(openPluginPanel).toHaveBeenCalledWith('cordis-git', 'overview', 'Open panel', workspaceId);
    expect(otherOpen).not.toHaveBeenCalled();
    expect(container.querySelector<HTMLElement>('[data-location]')?.dataset['location']).toBe('/new');
    handle.unregister();
  });

  it('uses compact icon controls, bounds multiple slots, preserves stable keys, and dismisses the overflow menu by keyboard', async () => {
    const base = SAMPLE_SLOTS[1]!;
    const many = Array.from({ length: 5 }, (_, index) => ({ ...base, id: `panel-${index}` }));
    let update: (slots: readonly PluginGuiSlotContribution[]) => void = () => {};
    function Harness() {
      const [slots, setSlots] = useState<readonly PluginGuiSlotContribution[]>([]);
      update = setSlots;
      return <PluginComposerSlots slots={slots} />;
    }
    renderWithProviders(<Harness />);
    expect(container.querySelector('[data-plugin-composer-slots]')).toBeNull();
    await act(async () => { update(many.slice(0, 1)); });
    const first = container.querySelector<HTMLButtonElement>('[data-plugin-composer-slot]')!;
    expect(first.title).toBe('Open panel');
    expect(first.getAttribute('aria-label')).toBe('Open panel');
    expect(first.querySelector('svg[data-icon="plugin"]')).not.toBeNull();
    expect(first.querySelector('svg')?.classList.contains('h-3.5')).toBe(true);
    expect(first.textContent).toBe('');
    first.focus();
    await act(async () => { update(many); });
    expect(container.querySelector('[data-plugin-composer-slot]')).toBe(first);
    expect(document.activeElement).toBe(first);
    expect(container.querySelectorAll('[data-plugin-composer-slot]')).toHaveLength(1);
    const more = container.querySelector<HTMLButtonElement>('[data-plugin-composer-more]')!;
    await act(async () => { more.click(); });
    expect(container.querySelectorAll('[data-plugin-composer-slot]')).toHaveLength(5);
    const rows = container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    expect(rows).toHaveLength(4);
    expect(document.activeElement).toBe(rows[0]);
    await act(async () => { rows[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
    expect(document.activeElement).toBe(rows[1]);
    await act(async () => { rows[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(more);
    await act(async () => { update([]); });
    expect(container.querySelector('[data-plugin-composer-slots]')).toBeNull();
    await act(async () => { update(many.slice(0, 1)); });
    expect(container.querySelectorAll('[data-plugin-composer-slot]')).toHaveLength(1);
    expect(container.querySelector('[data-plugin-composer-more]')).toBeNull();
  });

  it('shows busy and disabled feedback while a plugin action is pending', async () => {
    let finish: (response: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    connection.value = { config: { url: 'http://example.test', token: '' }, scopeId: 'busy-proof' };
    vi.stubGlobal('fetch', vi.fn((url: URL) => url.pathname.includes('/routes/') ? pending : Promise.resolve(new Response(JSON.stringify({ code: 0, data: { slots: [] } })))));
    const slots: readonly PluginGuiSlotContribution[] = [{
      slot: 'composer-toolbar', pluginId: 'example-tool', id: 'refresh', tone: 'neutral', order: 0,
      label: { default: 'Refresh' }, action: { kind: 'invoke_plugin_route', method: 'POST', subpath: 'refresh' },
    }];
    renderWithProviders(<PluginComposerSlots slots={slots} />);
    const button = container.querySelector<HTMLButtonElement>('[data-plugin-composer-slot]')!;
    await act(async () => { button.click(); });
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    await act(async () => { finish(new Response(JSON.stringify({ code: 0, data: { ok: true } }))); });
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-busy')).toBeNull();
  });

  it('folds multiple shortcuts into one menu on narrow screens and respects disabled state', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    renderWithProviders(<PluginComposerSlots slots={SAMPLE_SLOTS} disabled />);
    expect(container.querySelectorAll('[data-plugin-composer-slot]')).toHaveLength(0);
    expect(container.querySelector<HTMLButtonElement>('[data-plugin-composer-more]')?.disabled).toBe(true);
    renderWithProviders(<PluginComposerSlots slots={SAMPLE_SLOTS} />);
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-plugin-composer-more]')!.click(); });
    expect(container.querySelectorAll('[role="menuitem"]')).toHaveLength(2);
  });

  it('updates queried shortcuts after plugin enable/disable freshness events without placeholders or duplicates', async () => {
    const handlers = new Set<(event: unknown) => void>();
    const channel: KlientChannel = {
      call: async () => undefined,
      stream: async function* () {},
      listen: (_scope, _source, handler, _error, ready) => {
        handlers.add(handler);
        queueMicrotask(() => { ready?.(); });
        return { dispose: () => { handlers.delete(handler); } };
      },
      close: async () => { handlers.clear(); },
    };
    const klient = createKlientFromChannel(channel);
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let slots: readonly PluginGuiSlotContribution[] = [];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 0, data: { slots } }), { status: 200 })));
    connection.value = { config: { url: 'http://example.test', token: '' }, scopeId: 'slots-proof' };
    const off = subscribePluginFreshness(klient, queries);
    const witness = klient.events.on('plugins.changed', () => {});
    try {
      await act(async () => {
        root.render(<QueryClientProvider client={queries}><I18nProvider><MemoryRouter><PluginComposerSlots workspaceId="ws-current" /></MemoryRouter></I18nProvider></QueryClientProvider>);
        await witness.ready;
      });
      const settle = async (count: number) => {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
        expect(container.querySelectorAll('[data-plugin-composer-slot]')).toHaveLength(count);
      };
      await settle(0);
      slots = [SAMPLE_SLOTS[1]!];
      await act(async () => { for (const handler of handlers) handler({ type: 'event.plugin.changed', payload: {} }); });
      await settle(1);
      slots = [];
      await act(async () => { for (const handler of handlers) handler({ type: 'event.plugin.changed', payload: {} }); });
      await settle(0);
      expect(container.querySelector('[data-plugin-composer-slots]')).toBeNull();
      slots = [SAMPLE_SLOTS[1]!];
      await act(async () => { for (const handler of handlers) handler({ type: 'event.plugin.changed', payload: {} }); });
      await settle(1);
    } finally { witness.dispose(); off(); queries.clear(); await klient.close(); }
  });

  it('renders Slot 2 status capsules with semantic dot tone and settings deep link', () => {
    renderWithProviders(
      <PluginStatusCapsules
        slots={SAMPLE_SLOTS}
        sessionId="sess-1"
        workspaceId="ws-1"
      />,
      'en',
    );

    const group = container.querySelector('[data-plugin-status-capsules]');
    expect(group?.className).toContain('@max-[32rem]/toolbar:hidden');
    const capsule = container.querySelector<HTMLButtonElement>('[data-plugin-status-capsule="cordis-lsp:tsserver"]');
    expect(capsule).not.toBeNull();
    expect(capsule?.textContent).toContain('TS Server');
    expect(capsule?.textContent).toContain('14ms');
    expect(capsule?.querySelector('[data-plugin-capsule-value]')?.className).toContain('@max-[38rem]/toolbar:hidden');
    expect(container.querySelector('[data-plugin-capsule-dot="ok"]')).not.toBeNull();

    act(() => {
      capsule?.click();
    });
    const loc = container.querySelector('[data-location]')?.getAttribute('data-location');
    expect(loc).toBe('/settings/plugins?plugin=cordis-lsp');
  });

  it('filters Slot 3 message actions strictly by role (user vs assistant)', () => {
    renderWithProviders(
      <div>
        <div data-user-menu>
          <PluginMessageActions role="user" slots={SAMPLE_SLOTS} sessionId="sess-1" />
        </div>
        <div data-assistant-menu>
          <PluginMessageActions role="assistant" slots={SAMPLE_SLOTS} sessionId="sess-1" />
        </div>
      </div>,
      'zh',
    );

    expect(container.querySelector('[data-user-menu] [data-plugin-message-action]')).toBeNull();
    const assistantItem = container.querySelector<HTMLButtonElement>(
      '[data-assistant-menu] [data-plugin-message-action="cordis-notes:save-answer"]',
    );
    expect(assistantItem).not.toBeNull();
    expect(assistantItem?.textContent).toContain('收入笔记');
  });

  it('renders Slot 5 settings section cards with flat SectionCard header and plugin settings link', () => {
    renderWithProviders(<PluginSettingsSectionSlotList slots={SAMPLE_SLOTS} />, 'en');

    const card = container.querySelector('[data-settings-card="st-card-plugin-slot-cordis-lsp-language-servers"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('Language server diagnostics');
    expect(card?.textContent).toContain('Workspace hover & symbol indexing');
    const link = container.querySelector<HTMLAnchorElement>('[data-plugin-settings-slot-link="cordis-lsp:language-servers"]');
    expect(link?.getAttribute('href')).toBe('/settings/plugins?plugin=cordis-lsp');
  });

  it('renders Slot 6 declarative tool card fields safely and blocks prototype traversal', () => {
    const toolSlot: Extract<PluginGuiSlotContribution, { slot: 'tool-card-renderer' }> = {
      slot: 'tool-card-renderer',
      pluginId: 'cordis-search',
      id: 'symbol-query',
      toolNames: ['symbol_search'],
      actionVerb: { default: 'Query symbols', zh: '检索符号' },
      targetFieldPath: 'args.file',
      summaryFields: [
        { label: { default: 'Matches', zh: '命中' }, sourcePath: 'result.count', format: 'badge' },
        { label: { default: 'Blocked', zh: '拦截' }, sourcePath: 'args.__proto__.polluted', format: 'inline-text' },
      ],
      detailFields: [
        { label: { default: 'Snippet', zh: '代码片段' }, sourcePath: 'result.preview', format: 'code' },
      ],
    };

    const sources = {
      args: { file: 'src/routes/pluginBroker.ts' },
      result: { count: 4, preview: '<script>alert(1)</script>\nexport function registerPluginBrokerRoutes() {}' },
    };

    renderWithProviders(
      <div>
        <div data-target-preview>{resolvePluginToolTargetNode(toolSlot, sources)}</div>
        <PluginToolCardBody
          slot={toolSlot}
          sources={sources}
          rawFallback={<div data-raw-fallback>raw</div>}
        />
      </div>,
      'en',
    );

    expect(container.querySelector('[data-plugin-tool-target]')?.textContent).toContain('src/routes/pluginBroker.ts');
    expect(container.querySelector('[data-plugin-tool-summary]')?.textContent).toContain('Matches');
    expect(container.querySelector('[data-plugin-tool-summary]')?.textContent).toContain('4');
    expect(container.querySelector('[data-plugin-tool-summary]')?.textContent).not.toContain('Blocked');
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('[data-plugin-tool-details] pre')?.textContent).toContain('<script>alert(1)</script>');
  });

  it('throws on non-404 broker failures in fetchPluginGuiSlots instead of silently returning an empty slot array', async () => {
    const fakeConnection = {
      config: { url: 'http://127.0.0.1:49732', token: 'tok' },
    } as unknown as Parameters<typeof fetchPluginGuiSlots>[0];

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(new Response('not found', { status: 404 }));
    await expect(fetchPluginGuiSlots(fakeConnection, { sessionId: 'sess-1' })).resolves.toEqual([]);

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 50001, msg: 'server busy', data: null }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await expect(fetchPluginGuiSlots(fakeConnection, { sessionId: 'sess-1' })).rejects.toThrow('server busy');

    fetchSpy.mockResolvedValueOnce(new Response('bad gateway', { status: 502 }));
    await expect(fetchPluginGuiSlots(fakeConnection, { sessionId: 'sess-1' })).rejects.toThrow(/HTTP 502/);

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 0, data: { slots: [] } }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await expect(fetchPluginGuiSlots(fakeConnection, { sessionId: 'sess-1' })).rejects.toThrow(/HTTP 503/);
  });
});
