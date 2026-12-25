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
import { AccountQuotaSection } from './AccountQuotaSection';

const client = {
  getProviderQuotas: vi.fn(),
  refreshProviderQuota: vi.fn(),
  listProviders: vi.fn(),
  getConfig: vi.fn(),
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
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
}

async function mount(queryClient: QueryClient) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/s/one']}>
          <I18nProvider><AccountQuotaSection enabled className="" /></I18nProvider>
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
  connection.current = { client, scopeId: 'space-a', meta: { server_id: 'server-1' }, connectionSource: null };
  client.getProviderQuotas.mockResolvedValue(snapshot(SOURCES));
  client.refreshProviderQuota.mockResolvedValue(snapshot(SOURCES));
  client.listProviders.mockResolvedValue({ items: [] });
  client.getConfig.mockResolvedValue({ raw: {} });
  client.klient.rest.harnessQuota.cached.mockResolvedValue({ sources: [] });
});

afterEach(async () => {
  await act(async () => { for (const root of roots.splice(0)) root.unmount(); });
  for (const container of containers.splice(0)) container.remove();
  environment.IS_REACT_ACT_ENVIRONMENT = false;
});

describe('AccountQuotaSection', () => {
  it('lists allowed sources from the cache, one row per account and window, without contacting a vendor', async () => {
    const { container } = await mount(new QueryClient());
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
    expect(client.klient.rest.harnessQuota.read).not.toHaveBeenCalled();
  });

  it('asks once per space across remounts, keeps spaces apart, and refreshes only on request', async () => {
    const queryClient = new QueryClient();
    const first = await mount(queryClient);
    await first.unmount();
    const second = await mount(queryClient);
    expect(client.getProviderQuotas).toHaveBeenCalledTimes(1);
    expect(client.getConfig).toHaveBeenCalledTimes(1);
    expect(client.listProviders).toHaveBeenCalledTimes(1);

    let finish!: (value: ProviderQuotaSnapshot) => void;
    client.refreshProviderQuota.mockImplementation((id: string) =>
      id === 'codex' ? new Promise((resolve) => { finish = resolve; }) : Promise.resolve(snapshot(SOURCES)));
    // The Quotas page asking for the same source joins the rail's read.
    const elsewhere = refreshProviderQuotaSource({ queryClient, scopeId: 'space-a', serverId: 'server-1' }, client, 'codex');
    await flush();
    await act(async () => { second.container.querySelector<HTMLButtonElement>('[data-rail-quota-refresh]')!.click(); });
    await flush();
    expect(client.refreshProviderQuota.mock.calls.map(([id]) => id).toSorted()).toEqual(['codex', 'deepseek', 'fresh', 'spent']);
    await act(async () => { finish(snapshot(SOURCES)); await elsewhere; });
    await flush();
    await second.unmount();

    client.getProviderQuotas.mockResolvedValue(snapshot([source({ id: 'other-space', meters: [meter('1d', { remaining: 7 })] })]));
    connection.current = { ...connection.current, scopeId: 'space-b' };
    const other = await mount(new QueryClient());
    expect(account(other.container, 'other-space')).not.toBeNull();
    expect(account(other.container, 'codex')).toBeNull();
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

  it('takes no space without an allowed source, and offers retry when the list cannot load', async () => {
    client.getProviderQuotas.mockResolvedValue(snapshot([SOURCES[3]!, SOURCES[4]!, SOURCES[6]!]));
    const empty = await mount(new QueryClient());
    expect(empty.container.querySelector('[data-rail-quota]')).toBeNull();

    client.getProviderQuotas.mockRejectedValueOnce(new Error('offline'));
    connection.current = { ...connection.current, scopeId: 'space-c' };
    const failed = await mount(new QueryClient());
    expect(failed.container.querySelector('[data-rail-quota-error]')).not.toBeNull();
    expect(client.refreshProviderQuota).not.toHaveBeenCalled();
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
