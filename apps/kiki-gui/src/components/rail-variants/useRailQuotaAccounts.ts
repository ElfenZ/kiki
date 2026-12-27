import { useCallback, useEffect, useState } from 'react';
import { useQuery, type QueryKey, type UseQueryOptions } from '@tanstack/react-query';
import { errorText, type Locale } from '@kiki/session-core/i18n';

import { discoveryOf, discoverySnapshotKey } from '../../lib/engineDiscovery';
import { harnessQuotaQueryKey, providerQuotaQueryKey } from '../../lib/quotaQueryKeys';
import { isEngineInQuotaScope, isQuotaReadOnly, quotaEngineScopeOf, readCachedHarnessQuota, signedOutProviderIds } from '../../lib/providerQuota';
import {
  isAntigravityQuotaExecutor, isPluginQuotaPlaceholder, isPluginQuotaTarget, isQuotaAccountReadLocked,
  OFFICIAL_ANTIGRAVITY_QUOTA, selectQuotaAccounts, type QuotaAccount,
} from '../../lib/quotaAccounts';
import {
  isPluginQuotaFailureLocked, quotaReadKey, readPluginQuotaSource, refreshProviderQuotaSource, useQuotaReadsInFlight, type QuotaReadScope,
} from '../../lib/quotaReads';
import { useRailQuotaFailures, type RailQuotaEntry } from '../../lib/railQuotaEntry';
import type { ConnectionValue } from '../../state/connection';
import { asConfigRecord, executorCatalogQueryKey } from '../settings/profileEditor/engines';

type QuotaRead = NonNullable<QuotaAccount['read']>;

/** Observe shared cached data immediately and revalidate once per visible Run entry. */
function useEntryQuery<T, Key extends QueryKey>(
  entry: RailQuotaEntry | undefined,
  options: UseQueryOptions<T, Error, T, Key> & { enabled: boolean },
  observeFailure = true,
) {
  const enabled = options.enabled && entry !== undefined;
  const check = JSON.stringify(options.queryKey);
  const query = useQuery({
    staleTime: Infinity, gcTime: Infinity, retry: false, retryOnMount: false,
    refetchOnMount: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
    // Keep a failed observer enabled for explicit invalidation. A route remount
    // otherwise flips disabled → enabled and bypasses retryOnMount: false.
    ...options, enabled: (query) => enabled || (observeFailure && query.state.status === 'error'),
  });
  const { refetch } = query;
  const [checked, setChecked] = useState<{ entry: RailQuotaEntry; check: string }>();
  useEffect(() => {
    if (!enabled || entry === undefined) return;
    let task = entry.checks.get(check);
    if (task === undefined) {
      // Join an initial load or an invalidation already reading this metadata.
      task = refetch({ cancelRefetch: false }).then(() => {});
      entry.checks.set(check, task);
    }
    let active = true;
    void task.then(() => { if (active) setChecked({ entry, check }); });
    return () => { active = false; };
  }, [check, enabled, entry, refetch]);
  return { ...query, confirmed: enabled && checked?.entry === entry && checked?.check === check && query.isSuccess && !query.isFetching };
}

export function useRailQuotaAccounts(
  connection: ConnectionValue,
  scope: QuotaReadScope,
  enabled: boolean,
  entry: RailQuotaEntry | undefined,
  locale: Locale,
) {
  const { client } = connection;
  const { queryClient, scopeId, serverId } = scope;
  const pluginApi = client.klient?.rest?.harnessQuota;
  const writable = !isQuotaReadOnly(connection);
  const pluginEnabled = writable && pluginApi !== undefined;
  const snapshotQuery = useEntryQuery(entry, {
    queryKey: providerQuotaQueryKey(scopeId, serverId), queryFn: () => client.getProviderQuotas(), enabled,
  });
  const sources = snapshotQuery.data?.sources ?? [];
  const hasEngines = sources.some((source) => source.kind === 'executor' && source.enabled);
  const providersQuery = useEntryQuery(entry, {
    queryKey: ['providers', 'rail-quota', scopeId, serverId], queryFn: () => client.listProviders(),
    enabled: enabled && writable && sources.some((source) => source.kind === 'provider' && source.enabled && source.supported),
  }, writable);
  const configQuery = useEntryQuery(entry, {
    queryKey: ['config', 'rail-quota', scopeId, serverId], queryFn: () => client.getConfig(), enabled: enabled && writable && hasEngines,
  }, writable);
  const discoveryQuery = useEntryQuery(entry, {
    queryKey: discoverySnapshotKey(scopeId, serverId), queryFn: () => client.discoverEngines(),
    enabled: enabled && writable && hasEngines && typeof client.discoverEngines === 'function',
  }, writable);
  const configRaw = asConfigRecord(configQuery.data?.raw);
  const engineScope = configQuery.data === undefined || configQuery.isError ? undefined : quotaEngineScopeOf(configQuery.data);
  const catalogQuery = useEntryQuery(entry, {
    queryKey: executorCatalogQueryKey(scopeId, serverId), queryFn: () => client.listExecutors(),
    enabled: enabled && writable && sources.some((source) => source.kind === 'executor' && source.enabled && source.supported
      && !isAntigravityQuotaExecutor(configRaw, source.provider_id)) && typeof client.listExecutors === 'function',
  }, writable);
  const pluginQuery = useEntryQuery(entry, {
    queryKey: harnessQuotaQueryKey(scopeId, serverId),
    queryFn: () => readCachedHarnessQuota(pluginApi),
    enabled: enabled && hasEngines && pluginEnabled,
  }, pluginEnabled);
  const antigravityIds = sources.filter((source) => source.kind === 'executor' && source.enabled && source.supported
    && engineScope !== undefined && isEngineInQuotaScope(source.provider_id, engineScope)
    && isAntigravityQuotaExecutor(configRaw, source.provider_id)
    && discoveryOf(discoveryQuery.data, source.provider_id)?.status === 'installed')
    .map((source) => source.provider_id).toSorted();
  const loginQuery = useEntryQuery(entry, {
    queryKey: ['rail-quota-antigravity-login', scopeId, serverId, antigravityIds],
    gcTime: 300_000,
    queryFn: async () => {
      const profiles = await Promise.allSettled(antigravityIds.map(async (id) => {
        const { profile } = await client.getAntigravityBinaries({ instance_id: id });
        return profile === undefined ? undefined : [id, { signedIn: profile.signed_in, expired: profile.token_expired === true }] as const;
      }));
      return Object.fromEntries(profiles.flatMap((result) => result.status === 'fulfilled' && result.value !== undefined ? [result.value] : []));
    },
    enabled: enabled && writable && snapshotQuery.confirmed && configQuery.confirmed && discoveryQuery.confirmed
      && antigravityIds.length > 0 && typeof client.getAntigravityBinaries === 'function',
  }, writable);

  const [clockTick, setClockTick] = useState(0);
  const now = Date.now();

  const providers = providersQuery.data?.items;
  const executors = catalogQuery.data?.items ?? [];
  const pluginSources = pluginEnabled && !pluginQuery.isError ? pluginQuery.data?.sources ?? [] : [];
  function permitted(account: QuotaAccount): boolean {
    const { read: target, source } = account;
    if (target === undefined || !writable || !snapshotQuery.confirmed || isPluginQuotaPlaceholder(source)) return false;
    if (source.kind === 'executor') {
      if (!configQuery.confirmed || !discoveryQuery.confirmed || discoveryOf(discoveryQuery.data, source.provider_id)?.status === 'error') return false;
      if (target.kind === 'plugin') {
        return pluginQuery.confirmed && (target.sourceId !== OFFICIAL_ANTIGRAVITY_QUOTA || loginQuery.confirmed);
      }
      if (isAntigravityQuotaExecutor(configRaw, source.provider_id)) {
        const login = loginQuery.data?.[source.provider_id];
        return loginQuery.confirmed && login?.signedIn === true && !login.expired;
      }
      return catalogQuery.confirmed && executors.some((engine) => engine.id === source.provider_id
        && engine.check_stale !== true && engine.connection?.login_status === 'logged_in');
    }
    if (source.kind === 'provider' && !isPluginQuotaTarget(source)) {
      const provider = providers?.find((item) => item.id === source.provider_id);
      return providersQuery.confirmed && (source.auth.action === 'oauth_login'
        ? provider?.oauth?.signed_in === true : provider?.has_api_key === true);
    }
    return true;
  }
  const accounts = selectQuotaAccounts({
    sources, engineScope, configRaw, discovery: discoveryQuery.data, executors,
    antigravityLogin: loginQuery.data ?? {}, pluginSources,
    signedOut: signedOutProviderIds(providers), locale,
    now,
  }).map((account) => account.read === undefined || permitted(account) ? account : { ...account, read: undefined });

  let nextUnlock = Infinity;
  for (const { read } of accounts) {
    const at = read?.refreshAfter;
    if (at !== undefined && at > now && at < nextUnlock) nextUnlock = at;
  }
  useEffect(() => {
    const syncClock = () => {
      if (!document.hidden) setClockTick((tick) => tick + 1);
    };
    // Wake at the next retry deadline, or keep the existing minute cadence
    // for relative times. None of these clock updates starts a quota read.
    const delay = Math.max(0, Math.min(60_000, nextUnlock - Date.now()));
    const timer = document.hidden ? undefined : window.setTimeout(syncClock, delay);
    document.addEventListener('visibilitychange', syncClock);
    window.addEventListener('focus', syncClock);
    window.addEventListener('pageshow', syncClock);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', syncClock);
      window.removeEventListener('focus', syncClock);
      window.removeEventListener('pageshow', syncClock);
    };
  }, [clockTick, nextUnlock]);
  const failures = useRailQuotaFailures(entry);
  const inFlight = useQuotaReadsInFlight(queryClient);
  const isReading = (account: QuotaAccount) => account.read !== undefined
    && (inFlight.has(quotaReadKey(scope, account.read.kind, account.read.sourceId)) || account.source.refreshing);

  const read = useCallback(async (target: QuotaRead) => {
    const clickedAt = Date.now();
    if (!accounts.some((account) => account.read?.kind === target.kind && account.read.sourceId === target.sourceId
      && !isQuotaAccountReadLocked(account.read, clickedAt))) return;
    const key = quotaReadKey({ scopeId, serverId }, target.kind, target.sourceId);
    entry?.setFailure(key, undefined);
    const readScope = { queryClient, scopeId, serverId };
    try {
      if (target.kind === 'native') await refreshProviderQuotaSource(readScope, client, target.sourceId);
      else if (pluginApi !== undefined) await readPluginQuotaSource(readScope, pluginApi, target.sourceId);
    } catch (error) {
      entry?.setFailure(key, errorText(locale, error));
    }
  }, [accounts, client, entry, locale, pluginApi, queryClient, scopeId, serverId]);

  useEffect(() => {
    if (!enabled || entry === undefined || !snapshotQuery.confirmed) return;
    const dispatchAt = Date.now();
    for (const account of accounts) {
      const target = account.read;
      if (target === undefined) continue;
      const key = quotaReadKey({ scopeId, serverId }, target.kind, target.sourceId);
      if (entry.attempted.has(key)) continue;
      // A locked source was considered this round; unblocking does not start an automatic retry.
      entry.attempted.add(key);
      if (isQuotaAccountReadLocked(target, dispatchAt)
        || (target.automaticRefreshAfter !== undefined && target.automaticRefreshAfter > dispatchAt)) continue;
      if (target.kind === 'plugin') {
        const plugin = pluginSources.find((source) => source.id === target.sourceId);
        if (plugin !== undefined && isPluginQuotaFailureLocked({ queryClient, scopeId, serverId }, plugin)) continue;
      }
      void read(target);
    }
  }, [accounts, enabled, entry, pluginSources, queryClient, read, scopeId, serverId, snapshotQuery.confirmed]);

  return { accounts, failures, isReading, read, snapshotQuery, providers, now };
}
