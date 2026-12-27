// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProviderQuotaSnapshot, ProviderQuotaSource } from '@kiki/protocol';
import { I18nProvider } from '../../i18n';
import { invalidatePluginQueries } from '../../lib/pluginFreshness';
import { refreshProviderQuotaSource } from '../../lib/quotaReads';
import { providerQuotaQueryKey } from '../../lib/quotaQueryKeys';
import { mergeProviderQuotaSource } from '../../lib/providerQuota';
import { useRailQuotaEntry, visitRailQuotaSpace } from '../../lib/railQuotaEntry';
import { discoverySnapshotKey } from '../../lib/engineDiscovery';
import { AccountQuotaSection } from './AccountQuotaSection';

const client = {
  getProviderQuotas: vi.fn(),
  refreshProviderQuota: vi.fn(),
  listProviders: vi.fn(),
  getConfig: vi.fn(),
  discoverEngines: vi.fn(),
  listExecutors: vi.fn(),
  getAntigravityBinaries: vi.fn(),
  klient: { rest: { harnessQuota: { cached: vi.fn(), read: vi.fn() } } },
};
const connection = { current: { client, scopeId: 'space-a', meta: { server_id: 'server-1' }, connectionSource: null as string | null } };
vi.mock('../../state/connection', () => ({ useOptionalConnection: () => connection.current }));

const NOW = Date.now();
const later = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();
const meter = (id: string, patch: Record<string, unknown>) => ({
  id, label: id, unit: 'percent' as const, unit_label: '%', used: null, limit: null, remaining: null, scope: 'window' as const, ...patch,
});
function source(patch: Partial<ProviderQuotaSource> & { id: string }): ProviderQuotaSource {
  return {
    label: 'Example', kind: 'provider', provider_id: patch.id, account_label: `${patch.id}@example.test`, enabled: true, supported: true,
    status: 'ready', refreshing: false, refresh_mode: 'explicit', checked_at: later(-1), data_as_of: later(-1),
    auth: { action: 'provider_settings', provider: patch.id }, source: { label: 'Official API' }, meters: [], ...patch,
  };
}
const snapshot = (sources: ProviderQuotaSource[]): ProviderQuotaSnapshot => ({ schema_version: '1', generated_at: later(0), sources });

const SOURCES = [
  source({ id: 'codex', label: 'Shared name', meters: [
    meter('5h', { remaining: 100, window: { label: '5h', reset_at: later(4) } }),
    meter('7d', { remaining: 48, window: { label: '7d', reset_at: later(90) } }),
  ] }),
  source({ id: 'deepseek', label: 'Shared name', meters: [meter('balance', { unit: 'money', unit_label: 'CNY', currency: 'CNY', remaining: 29.02, label: 'CNY balance' })] }),
  source({ id: 'spent', label: 'Spent', status: 'stale', meters: [meter('zero', { remaining: 0 }), meter('unknown', {})] }),
  source({ id: 'disabled', label: 'Turned off', enabled: false, status: 'off' }),
  source({ id: 'unsupported', label: 'No quota API', supported: false, status: 'unsupported' }),
  source({ id: 'fresh', label: 'Never asked', status: 'unknown', checked_at: undefined, data_as_of: undefined }),
  source({ id: 'executor:hidden', label: 'Engine not turned on', kind: 'executor', provider_id: 'hidden' }),
];

const roots: Root[] = [];
const containers: HTMLElement[] = [];
const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };

async function flush() {
  for (let pass = 0; pass < 4; pass++) {
    await act(async () => {
      if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(5);
      else await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
}

function QuotaRail({ openIntent, showRun = true }: { openIntent?: object; showRun?: boolean }) {
  const { scopeId, meta } = connection.current;
  const entry = useRailQuotaEntry(scopeId, meta.server_id, showRun, openIntent);
  return showRun ? <AccountQuotaSection entry={entry} enabled className="" /> : null;
}

async function mount(queryClient: QueryClient, props?: { openIntent?: object; showRun?: boolean }) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/s/one']}>
          <I18nProvider><QuotaRail {...props} /></I18nProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await flush();
  return { container, unmount: async () => { await act(async () => { root.unmount(); }); roots.splice(roots.indexOf(root), 1); } };
}

const account = (container: Element, key: string) => container.querySelector<HTMLElement>(`[data-rail-quota-account="${key}"]`);

beforeEach(() => {
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  localStorage.setItem('kiki.locale', 'en');
  visitRailQuotaSpace('reset');
  connection.current = { client, scopeId: 'space-a', meta: { server_id: 'server-1' }, connectionSource: null };
  client.getProviderQuotas.mockResolvedValue(snapshot(SOURCES));
  client.refreshProviderQuota.mockResolvedValue(snapshot(SOURCES));
  client.listProviders.mockResolvedValue({ items: SOURCES.map(({ provider_id: id }) => ({ id, has_api_key: true })) });
  client.getConfig.mockResolvedValue({ raw: {} });
  client.discoverEngines.mockResolvedValue({ items: [] });
  client.listExecutors.mockResolvedValue({ items: [] });
  client.klient.rest.harnessQuota.cached.mockResolvedValue({ sources: [] });
});

afterEach(async () => {
  await act(async () => { for (const root of roots.splice(0)) root.unmount(); });
  for (const container of containers.splice(0)) container.remove();
  environment.IS_REACT_ACT_ENVIRONMENT = false;
});

describe('AccountQuotaSection', () => {
  it('shows cached windows before entering reads and refreshes folded sources too', async () => {
    let finish!: (value: ProviderQuotaSnapshot) => void;
    client.getProviderQuotas.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const queryClient = new QueryClient();
    queryClient.setQueryData(providerQuotaQueryKey('space-a', 'server-1'), snapshot(SOURCES));
    const { container } = await mount(queryClient);
    expect(container.querySelector('[data-rail-quota-toggle]')?.textContent).toContain('1');
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-rail-quota-toggle]')!.click(); });
    const keys = Array.from(container.querySelectorAll<HTMLElement>('[data-rail-quota-account]')).map((node) => node.dataset['railQuotaAccount']);
    expect(keys).toEqual(['codex', 'deepseek', 'spent', 'fresh']);
    expect(Array.from(account(container, 'codex')!.querySelectorAll('[role="meter"]')).map((bar) => bar.getAttribute('aria-valuenow'))).toEqual(['100', '48']);
    expect(account(container, 'deepseek')!.textContent).toContain('29.02 CNY');
    expect(account(container, 'deepseek')!.querySelector('[role="meter"]')).toBeNull();
    const spent = account(container, 'spent')!;
    expect(spent.textContent).toContain('Out of date');
    expect(spent.textContent).toContain('0%');
    expect(spent.textContent).toContain('Unknown');
    expect(spent.querySelectorAll('[role="meter"]')).toHaveLength(1);
    expect(account(container, 'fresh')!.textContent).toContain('Not queried yet');
    expect(container.querySelector('[data-rail-quota-details]')!.getAttribute('href')).toBe('/usage?panel=quota');
    expect(client.refreshProviderQuota).not.toHaveBeenCalled();
    await act(async () => { finish(snapshot(SOURCES)); });
    await flush();
    expect(client.refreshProviderQuota.mock.calls.map(([id]) => id).toSorted()).toEqual(['codex', 'deepseek', 'fresh', 'spent']);
    expect(client.klient.rest.harnessQuota.read).not.toHaveBeenCalled();
  });

  it('joins a read across surfaces and reopens, without refetching on remount or restoring a Config visit', async () => {
    const only = snapshot([SOURCES[0]!]);
    client.getProviderQuotas.mockResolvedValue(only);
    const queryClient = new QueryClient();
    let finish!: (value: ProviderQuotaSnapshot) => void;
    client.refreshProviderQuota.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const first = await mount(queryClient);
    expect(client.refreshProviderQuota).toHaveBeenCalledExactlyOnceWith('codex');
    const elsewhere = refreshProviderQuotaSource({ queryClient, scopeId: 'space-a', serverId: 'server-1' }, client, 'codex');
    await first.unmount();
    const hidden = await mount(queryClient, { openIntent: {}, showRun: false });
    expect(client.getProviderQuotas).toHaveBeenCalledTimes(1);
    await hidden.unmount();
    const restored = await mount(queryClient);
    expect(client.getProviderQuotas).toHaveBeenCalledTimes(1);
    await restored.unmount();

    const reopen = {};
    const reopened = await mount(queryClient, { openIntent: reopen });
    expect(client.getProviderQuotas).toHaveBeenCalledTimes(2);
    expect(client.refreshProviderQuota).toHaveBeenCalledExactlyOnceWith('codex');
    await act(async () => { finish(only); await elsewhere; });
    await reopened.unmount();
    const layoutRestored = await mount(queryClient, { openIntent: reopen });
    expect(client.getProviderQuotas).toHaveBeenCalledTimes(2);
    expect(client.refreshProviderQuota).toHaveBeenCalledTimes(1);
    await layoutRestored.unmount();

    const otherSource = source({ id: 'other-space', kind: 'external_service', meters: [meter('1d', { remaining: 7 })] });
    const otherSnapshot = snapshot([otherSource]);
    client.getProviderQuotas.mockResolvedValue(otherSnapshot);
    client.refreshProviderQuota.mockResolvedValue(otherSnapshot);
    connection.current = { ...connection.current, scopeId: 'space-b' };
    const other = await mount(queryClient);
    expect(account(other.container, 'other-space')).not.toBeNull();
    expect(account(other.container, 'codex')).toBeNull();
    expect(client.refreshProviderQuota).toHaveBeenLastCalledWith('other-space');
  });

  it('takes engine numbers from the selected plugin source and keeps its accounts apart', async () => {
    client.getProviderQuotas.mockResolvedValue(snapshot([
      source({ id: 'executor:agy', label: 'Engine', kind: 'executor', provider_id: 'agy', supported: false, status: 'unsupported' }),
    ]));
    client.getConfig.mockResolvedValue({ raw: { agent_executor_display: { overrides: { agy: { show_in_profile_list: true } } }, agent_executor_overrides: { agy: { show_in_profile_list: true } } } });
    client.klient.rest.harnessQuota.cached.mockResolvedValue({ sources: [{
      id: 'plugin:p/q', label: 'Pool', engineIds: ['agy'], minRefreshIntervalMs: 300_000, readAt: later(0),
      readings: [
        { accountId: 'a1', accountLabel: 'Team', unit: 'percent', window: '5h', remaining: 30 },
        { accountId: 'a2', accountLabel: 'Team', unit: 'percent', window: '5h' },
      ],
    }] });
    client.klient.rest.harnessQuota.read.mockRejectedValue(new Error('unreachable'));
    const { container } = await mount(new QueryClient());
    expect(account(container, 'plugin:p/q#a1')?.textContent).toContain('30%');
    expect(account(container, 'plugin:p/q#a2')?.textContent).toContain('Unknown');
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-rail-quota-refresh]')!.click(); });
    await flush();
    expect(client.klient.rest.harnessQuota.read).toHaveBeenCalledExactlyOnceWith('plugin:p/q');
    expect(container.querySelector('[data-rail-quota]')?.textContent).toContain("Couldn't read quota");
    expect(container.querySelector('[data-rail-quota]')?.textContent).not.toContain('30%');
  });

  it('holds plugin auto retries for the failure window across entries without blocking manual retry', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW);
    const current = { id: 'plugin:p/q', label: 'Pool', engineIds: ['agy'], minRefreshIntervalMs: 600_000, readAt: later(-1) };
    const plugin = client.klient.rest.harnessQuota;
    client.getProviderQuotas.mockResolvedValue(snapshot([
      source({ id: 'executor:agy', kind: 'executor', provider_id: 'agy', supported: false, status: 'unsupported' }),
    ]));
    client.getConfig.mockResolvedValue({ raw: { agent_executor_overrides: { agy: { show_in_profile_list: true } } } });
    plugin.cached.mockResolvedValueOnce({ sources: [current] }).mockResolvedValue({ sources: [{ ...current, error: 'Unavailable' }] });
    plugin.read.mockRejectedValue(new Error('temporarily offline'));
    const queryClient = new QueryClient();
    try {
      const first = await mount(queryClient);
      expect(plugin.read).toHaveBeenCalledExactlyOnceWith('plugin:p/q');
      await first.unmount();
      clock.mockReturnValue(NOW + 599_999);
      const blocked = await mount(queryClient, { openIntent: {} });
      expect(plugin.read).toHaveBeenCalledTimes(1);
      await act(async () => { account(blocked.container, 'plugin:p/q')!.querySelector<HTMLButtonElement>('[data-rail-quota-read]')!.click(); });
      await flush();
      expect(plugin.read).toHaveBeenCalledTimes(2);
      await blocked.unmount();
      clock.mockReturnValue(NOW + 600_000);
      await mount(queryClient, { openIntent: {} });
      expect(plugin.read).toHaveBeenCalledTimes(3);
    } finally {
      clock.mockRestore();
    }
  });

  it('drops plugin accounts when plugins change, even if the re-read fails or a late read answers', async () => {
    client.getProviderQuotas.mockResolvedValue(snapshot([
      source({ id: 'executor:agy', label: 'Engine', kind: 'executor', provider_id: 'agy', supported: false, status: 'unsupported' }),
    ]));
    client.getConfig.mockResolvedValue({ raw: { agent_executor_overrides: { agy: { show_in_profile_list: true } } } });
    const readings = [{ accountId: 'a1', accountLabel: 'Team', unit: 'percent', window: '5h', remaining: 30 }];
    const snapshotOf = { id: 'plugin:p/q', label: 'Pool', engineIds: ['agy'], minRefreshIntervalMs: 300_000, readAt: later(0), readings };
    client.klient.rest.harnessQuota.cached.mockResolvedValue({ sources: [snapshotOf] });
    let finish!: (value: unknown) => void;
    client.klient.rest.harnessQuota.read.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const queryClient = new QueryClient();
    const { container } = await mount(queryClient);
    // The list, the settings and the plugin cache load one after another.
    await flush();
    expect(account(container, 'plugin:p/q#a1'), container.innerHTML).not.toBeNull();
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-rail-quota-refresh]')!.click(); });

    client.klient.rest.harnessQuota.cached.mockRejectedValue(new Error('plugin host restarting'));
    await act(async () => { await invalidatePluginQueries(queryClient); });
    await flush();
    expect(account(container, 'plugin:p/q#a1')).toBeNull();
    await act(async () => { finish({ sources: [snapshotOf] }); });
    await flush();
    expect(account(container, 'plugin:p/q#a1')).toBeNull();
  });

  it('retries the failed list only after an explicit retry or invalidation, not a same-space remount', async () => {
    client.getProviderQuotas.mockResolvedValue(snapshot([SOURCES[3]!, SOURCES[4]!, SOURCES[6]!]));
    const empty = await mount(new QueryClient());
    expect(empty.container.querySelector('[data-rail-quota]')).toBeNull();

    await empty.unmount();
    client.getProviderQuotas.mockClear();
    client.getProviderQuotas.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('still offline'));
    connection.current = { ...connection.current, scopeId: 'space-c' };
    const queryClient = new QueryClient();
    const failed = await mount(queryClient);
    expect(failed.container.querySelector('[data-rail-quota-error]')).not.toBeNull();
    await failed.unmount();
    const remounted = await mount(queryClient);
    expect(remounted.container.querySelector('[data-rail-quota-error]')).not.toBeNull();
    expect(client.getProviderQuotas).toHaveBeenCalledTimes(1);
    await act(async () => { remounted.container.querySelector<HTMLButtonElement>('[data-rail-quota-error] button')!.click(); });
    await flush();
    expect(client.getProviderQuotas).toHaveBeenCalledTimes(2);
    await act(async () => { await queryClient.invalidateQueries({ queryKey: providerQuotaQueryKey('space-c', 'server-1') }); });
    await flush();
    expect(client.getProviderQuotas).toHaveBeenCalledTimes(3);
    expect(remounted.container.querySelector('[data-rail-quota-error]')).toBeNull();
    expect(client.refreshProviderQuota).not.toHaveBeenCalled();
  });

  it('uses each executor and instance discovery result without gating OAuth, services, or plugin providers on a CLI', async () => {
    const engine = (id: string) => source({ id: `executor:${id}`, kind: 'executor', provider_id: id });
    const oauth = source({ id: 'oauth', auth: { action: 'oauth_login', provider: 'oauth' } });
    const signedOut = source({ id: 'signed-out', auth: { action: 'oauth_login', provider: 'signed-out' } });
    const service = source({ id: 'service', kind: 'external_service' });
    const pluginProvider = source({ id: 'plugin-quota:vendor/source/account', provider_id: 'vendor' });
    const pluginWithoutAccount = source({ id: 'plugin-quota:other/source:signin', provider_id: 'other' });
    const all = snapshot([oauth, signedOut, service, pluginProvider, pluginWithoutAccount, engine('antigravity-acp'),
      engine('instance-work'), engine('instance-disabled'), engine('custom-acp')]);
    client.getProviderQuotas.mockResolvedValue(all);
    client.refreshProviderQuota.mockResolvedValue(all);
    client.getConfig.mockResolvedValue({ raw: {
      agent_executor_overrides: { 'antigravity-acp': { show_in_profile_list: true }, 'instance-disabled': { show_in_profile_list: false } },
      agent_executor_instances: { 'instance-work': { source_executor: 'antigravity-acp' }, 'instance-disabled': { source_executor: 'antigravity-acp' } },
      agent_executors: { 'custom-acp': { command: 'custom' } },
    } });
    client.listProviders.mockResolvedValue({ items: [{ id: 'oauth', oauth: { signed_in: true } }, { id: 'signed-out', oauth: { signed_in: false } }] });
    client.listExecutors.mockResolvedValue({ items: [{ id: 'custom-acp', status: 'ready', connection: { login_status: 'logged_in' } }] });
    client.getAntigravityBinaries.mockResolvedValue({ profile: { signed_in: true } });
    client.discoverEngines.mockResolvedValueOnce({ items: [
      { id: 'antigravity-acp', status: 'missing' }, { id: 'instance-work', status: 'installed' }, { id: 'instance-disabled', status: 'installed' },
    ] });
    const queryClient = new QueryClient();
    const first = await mount(queryClient);
    await act(async () => { first.container.querySelector<HTMLButtonElement>('[data-rail-quota-toggle]')!.click(); });
    expect(account(first.container, 'executor:antigravity-acp')).toBeNull();
    expect(account(first.container, 'executor:instance-work')).not.toBeNull();
    expect(account(first.container, 'executor:instance-disabled')).toBeNull();
    expect(account(first.container, 'executor:custom-acp')).not.toBeNull();
    expect(account(first.container, 'signed-out')?.dataset['quotaStatus']).toBe('signed_out');
    expect(client.getAntigravityBinaries).not.toHaveBeenCalledWith({ instance_id: 'antigravity-acp' });
    expect(client.refreshProviderQuota.mock.calls.map(([id]) => id).toSorted()).toEqual([
      'executor:custom-acp', 'executor:instance-work', 'oauth', 'plugin-quota:vendor/source/account', 'service',
    ]);
    await first.unmount();

    client.refreshProviderQuota.mockClear();
    client.discoverEngines.mockResolvedValueOnce({ items: [
      { id: 'antigravity-acp', status: 'installed' }, { id: 'instance-work', status: 'missing' },
    ] });
    const reinstalled = await mount(queryClient, { openIntent: {} });
    await act(async () => { reinstalled.container.querySelector<HTMLButtonElement>('[data-rail-quota-toggle]')!.click(); });
    expect(account(reinstalled.container, 'executor:antigravity-acp')).not.toBeNull();
    expect(account(reinstalled.container, 'executor:instance-work')).toBeNull();
    expect(client.refreshProviderQuota).toHaveBeenCalledWith('executor:antigravity-acp');
    expect(client.refreshProviderQuota).not.toHaveBeenCalledWith('executor:instance-work');
  });

  it('reads the official aggregate with a non-OAuth instance but not with a disallowed OAuth instance', async () => {
    const engine = (id: string, supported: boolean) => source({ id: `executor:${id}`, kind: 'executor', provider_id: id, supported });
    const official = 'official:antigravity-acp';
    client.getProviderQuotas.mockResolvedValueOnce(snapshot([engine('antigravity-acp', true), engine('instance-api', false)]))
      .mockResolvedValue(snapshot([engine('antigravity-acp', true), engine('instance-api', false), engine('instance-missing', true)]));
    client.getConfig.mockResolvedValue({ raw: {
      agent_executor_overrides: { 'antigravity-acp': { show_in_profile_list: true, quota_source: official } },
      agent_executor_instances: {
        'instance-api': { source_executor: 'antigravity-acp' }, 'instance-missing': { source_executor: 'antigravity-acp' },
      },
    } });
    client.discoverEngines.mockResolvedValue({ items: [
      { id: 'antigravity-acp', status: 'installed' }, { id: 'instance-api', status: 'installed' }, { id: 'instance-missing', status: 'missing' },
    ] });
    client.getAntigravityBinaries.mockResolvedValue({ profile: { signed_in: true } });
    const plugin = client.klient.rest.harnessQuota;
    const definition = { id: official, label: 'Official', engineIds: ['antigravity-acp'], minRefreshIntervalMs: 300_000, readAt: later(-1), readings: [
      { accountId: 'antigravity-acp', accountLabel: 'OAuth', unit: 'percent', remaining: 72 },
      { accountId: 'instance-missing', accountLabel: 'Missing', unit: 'percent', remaining: 89 },
    ] };
    plugin.cached.mockResolvedValue({ sources: [definition] });
    plugin.read.mockResolvedValue({ sources: [definition] });
    const queryClient = new QueryClient();
    const first = await mount(queryClient);
    expect(plugin.read).toHaveBeenCalledExactlyOnceWith(official);
    expect(account(first.container, `${official}#antigravity-acp`)?.textContent).toContain('72%');
    await first.unmount();
    const second = await mount(queryClient, { openIntent: {} });
    const refresh = second.container.querySelector<HTMLButtonElement>('[data-rail-quota-refresh]')!;
    expect(refresh.disabled).toBe(true);
    await act(async () => { refresh.click(); });
    expect(plugin.read).toHaveBeenCalledTimes(1);
    expect(account(second.container, `${official}#instance-missing`)).toBeNull();
  });

  it('keeps eligible stale cache but blocks auto, header refresh, and row retry until installation and credentials are confirmed', async () => {
    const engine = source({ id: 'executor:antigravity-acp', kind: 'executor', provider_id: 'antigravity-acp', status: 'error', meters: [meter('5h', { remaining: 34 })] });
    const oauth = source({ id: 'oauth', status: 'error', auth: { action: 'oauth_login', provider: 'oauth' } });
    const all = snapshot([engine, oauth]);
    client.getProviderQuotas.mockResolvedValue(all);
    client.refreshProviderQuota.mockResolvedValue(all);
    client.getConfig.mockResolvedValue({ raw: { agent_executor_overrides: { 'antigravity-acp': { show_in_profile_list: true } } } });
    const discovered = Promise.withResolvers<unknown>();
    client.discoverEngines.mockReturnValueOnce(discovered.promise);
    let finishProviders!: (value: unknown) => void;
    client.listProviders.mockImplementationOnce(() => new Promise((resolve) => { finishProviders = resolve; }));
    const queryClient = new QueryClient();
    queryClient.setQueryData(discoverySnapshotKey('space-a', 'server-1'), { items: [{ id: 'antigravity-acp', status: 'installed' }] });
    const { container } = await mount(queryClient);
    expect(account(container, 'executor:antigravity-acp')?.textContent).toContain('34%');
    const headerRefresh = container.querySelector<HTMLButtonElement>('[data-rail-quota-refresh]')!;
    expect(headerRefresh.disabled).toBe(true);
    expect(container.querySelector('[data-rail-quota-read]')).toBeNull();
    await act(async () => { headerRefresh.click(); discovered.reject(new Error('discovery unavailable')); });
    await flush();
    expect(account(container, 'executor:antigravity-acp')?.textContent).toContain('34%');
    expect(headerRefresh.disabled).toBe(true);
    expect(client.getAntigravityBinaries).not.toHaveBeenCalled();
    expect(client.refreshProviderQuota).not.toHaveBeenCalled();
    await act(async () => { finishProviders({ items: [{ id: 'oauth', oauth: { signed_in: true } }] }); });
    await flush();
    expect(client.refreshProviderQuota).toHaveBeenCalledExactlyOnceWith('oauth');
    await act(async () => { headerRefresh.click(); });
    await flush();
    expect(client.refreshProviderQuota.mock.calls.map(([id]) => id)).toEqual(['oauth', 'oauth']);
    expect(account(container, 'executor:antigravity-acp')?.querySelector('[data-rail-quota-read]')).toBeNull();
  });

  it('keeps a failed read on the same round across mounts and leaves locked sources to the next entry or manual retry', async () => {
    const failed = source({ id: 'failed', kind: 'external_service' });
    const locked = source({ id: 'locked', kind: 'external_service', refresh_after: later(1) });
    const all = snapshot([failed, locked]);
    client.getProviderQuotas.mockResolvedValue(all);
    client.refreshProviderQuota.mockRejectedValueOnce(new Error('temporarily offline')).mockResolvedValue(all);
    const queryClient = new QueryClient();
    const first = await mount(queryClient);
    expect(client.refreshProviderQuota).toHaveBeenCalledExactlyOnceWith('failed');
    await first.unmount();
    const second = await mount(queryClient);
    expect(account(second.container, 'failed')?.querySelector('[role="alert"]')?.textContent).toContain("Couldn't read quota");
    expect(client.refreshProviderQuota).toHaveBeenCalledTimes(1);
    await act(async () => {
      queryClient.setQueryData(providerQuotaQueryKey('space-a', 'server-1'), snapshot([failed, { ...locked, refresh_after: later(-1) }]));
    });
    await flush();
    expect(client.refreshProviderQuota).toHaveBeenCalledTimes(1);
    await act(async () => { account(second.container, 'failed')?.querySelector<HTMLButtonElement>('[data-rail-quota-read]')!.click(); });
    await flush();
    expect(client.refreshProviderQuota.mock.calls.map(([id]) => id)).toEqual(['failed', 'failed']);
  });

  it('unlocks row retry on its exact deadline and catches up after background throttling without auto reads', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    try {
      const firstDeadline = NOW + 65_000;
      const secondDeadline = NOW + 67_000;
      const locked = snapshot([firstDeadline, secondDeadline].map((at, index) => source({
        id: `retry-${index}`, kind: 'external_service', status: 'error', refresh_after: new Date(at).toISOString(),
      })));
      client.getProviderQuotas.mockResolvedValue(locked);
      client.refreshProviderQuota.mockResolvedValue(locked);
      const { container } = await mount(new QueryClient());
      const retry = (index: number) => account(container, `retry-${index}`)?.querySelector<HTMLButtonElement>('[data-rail-quota-read]');
      expect(retry(0)).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(firstDeadline - Date.now() - 1); });
      expect(retry(0)).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(retry(0)).not.toBeNull();
      expect(retry(1)).toBeNull();
      expect(client.refreshProviderQuota).not.toHaveBeenCalled();
      expect(client.getProviderQuotas).toHaveBeenCalledTimes(1);
      await act(async () => { retry(0)!.click(); });
      await flush();
      expect(client.refreshProviderQuota).toHaveBeenCalledExactlyOnceWith('retry-0');

      hidden.mockReturnValue(true);
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      // The clock jumps while timers are suspended; no timer is run here.
      vi.setSystemTime(secondDeadline + 1);
      expect(retry(1)).toBeNull();
      hidden.mockReturnValue(false);
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      expect(retry(1)).not.toBeNull();
      expect(client.refreshProviderQuota).toHaveBeenCalledTimes(1);
      expect(client.getProviderQuotas).toHaveBeenCalledTimes(1);
    } finally {
      hidden.mockRestore();
      vi.useRealTimers();
    }
  });

  it('uses the wall clock on the first header refresh even before a delayed timer has painted', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    try {
      const refreshAfter = NOW + 61_000;
      const locked = snapshot(['one', 'two'].map((id) => source({
        id, kind: 'external_service', status: 'error', refresh_after: new Date(refreshAfter).toISOString(),
      })));
      client.getProviderQuotas.mockResolvedValue(locked);
      client.refreshProviderQuota.mockResolvedValue(locked);
      const { container } = await mount(new QueryClient());
      expect(client.refreshProviderQuota).not.toHaveBeenCalled();
      vi.setSystemTime(refreshAfter + 6_000);
      expect(container.querySelector('[data-rail-quota-read]')).toBeNull();
      await act(async () => { container.querySelector<HTMLButtonElement>('[data-rail-quota-refresh]')!.click(); });
      await flush();
      expect(client.refreshProviderQuota.mock.calls.map(([id]) => id).toSorted()).toEqual(['one', 'two']);
      expect(client.getProviderQuotas).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('accepts a new revocation without checked_at and rejects older or different-revision responses', () => {
    const target = source({ id: 'revoked', revision: 'rev-1' });
    const before = { ...snapshot([target]), generated_at: later(-1) };
    const disabled = snapshot([{ ...target, enabled: false, status: 'off', checked_at: undefined, data_as_of: undefined }]);
    expect(mergeProviderQuotaSource(before, disabled, target.id)?.sources).toEqual(disabled.sources);
    expect(mergeProviderQuotaSource(disabled, before, target.id)).toBe(disabled);
    const newer = { ...before, generated_at: later(1) };
    expect(mergeProviderQuotaSource(newer, disabled, target.id)).toBe(newer);
    const reenabled = { ...newer, sources: [{ ...target, checked_at: undefined }] };
    expect(mergeProviderQuotaSource(reenabled, before, target.id)).toBe(reenabled);
    const changed = { ...before, sources: [{ ...target, revision: 'rev-2' }] };
    expect(mergeProviderQuotaSource(changed, disabled, target.id)).toBe(changed);
  });

  it('does not restore a revoked native source or cross a server incarnation when a read returns late', async () => {
    const first = snapshot([source({ id: 'old', kind: 'external_service' })]);
    const revoked = snapshot([{ ...first.sources[0]!, enabled: false, status: 'off' }]);
    const newServer = snapshot([source({ id: 'new', kind: 'external_service' })]);
    client.getProviderQuotas.mockResolvedValueOnce(first).mockResolvedValue(newServer);
    let finish!: (value: ProviderQuotaSnapshot) => void;
    client.refreshProviderQuota.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; })).mockResolvedValue(newServer);
    const queryClient = new QueryClient();
    const old = await mount(queryClient);
    await act(async () => { queryClient.setQueryData(providerQuotaQueryKey('space-a', 'server-1'), revoked); });
    await old.unmount();
    connection.current = { ...connection.current, meta: { server_id: 'server-2' } };
    const fresh = await mount(queryClient);
    await act(async () => { finish(first); });
    await flush();
    expect(account(fresh.container, 'old')).toBeNull();
    expect(account(fresh.container, 'new')).not.toBeNull();
    expect(queryClient.getQueryData(providerQuotaQueryKey('space-a', 'server-1'))).toEqual(revoked);
  });

  it('keeps paired-space quota cache read-only without other quota metadata or vendor requests', async () => {
    connection.current = { ...connection.current, connectionSource: 'remote' };
    const { container } = await mount(new QueryClient());
    expect(account(container, 'codex')?.querySelector('[role="meter"]')).not.toBeNull();
    const refresh = container.querySelector<HTMLButtonElement>('[data-rail-quota-refresh]')!;
    expect(refresh.disabled).toBe(true);
    await act(async () => { refresh.click(); });
    expect(client.getProviderQuotas).toHaveBeenCalledTimes(1);
    expect(client.listProviders).not.toHaveBeenCalled();
    expect(client.getConfig).not.toHaveBeenCalled();
    expect(client.discoverEngines).not.toHaveBeenCalled();
    expect(client.klient.rest.harnessQuota.cached).not.toHaveBeenCalled();
    expect(client.refreshProviderQuota).not.toHaveBeenCalled();
    expect(container.querySelector('[data-rail-quota-read]')).toBeNull();
  });

  it('does not widen the engine query when settings cannot be read', async () => {
    client.getProviderQuotas.mockResolvedValue(snapshot([source({ id: 'executor:agy', kind: 'executor', provider_id: 'agy' })]));
    client.getConfig.mockRejectedValue(new Error('denied'));
    const { container } = await mount(new QueryClient());
    expect(container.querySelector('[data-rail-quota]')).toBeNull();
    expect(client.klient.rest.harnessQuota.read).not.toHaveBeenCalled();
    expect(client.refreshProviderQuota).not.toHaveBeenCalled();
  });
});
