import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { errorText } from '@kiki/session-core/i18n';
import { useI18n } from '../../../i18n';
import {
  arrangeQuotaSources,
  effectiveEngineQuotaSourceOf,
  HARNESS_QUOTA_UNAVAILABLE_MESSAGE,
  harnessQuotaQueryKey,
  isNativeQuotaNeverFetched,
  isQuotaReadOnly,
  isSourceRefreshable,
  normalizeQuotaSources,
  pluginQuotaNextExpiryMs,
  pluginQuotaSnapshotStatus,
  quotaEngineScopeOf,
  readCachedHarnessQuota,
  signedOutProviderIds,
  useProviderQuotas,
  type HarnessQuotaActionId,
  type PluginHarnessQuotaSnapshot,
} from '../../../lib/providerQuota';
import { useConnection } from '../../../state/connection';
import type { Feedback } from '../../controls';
import { joinQuotaRead, readPluginQuotaSource } from '../../../lib/quotaReads';
import { asConfigRecord, EXECUTORS_QUERY_KEY, useExecutorCatalogQuery } from '../../settings/profileEditor/engines';

const EMPTY_PLUGIN_QUOTA_SOURCES: readonly PluginHarnessQuotaSnapshot[] = [];

export function useQuotaPanelState() {
  const { t, locale } = useI18n();
  const connection = useConnection();
  const { client, scopeId, meta } = connection;
  const readOnly = isQuotaReadOnly(connection);
  const queryClient = useQueryClient();
  const quotas = useProviderQuotas();
  const providersQuery = useQuery({ queryKey: ['providers'], queryFn: () => client.listProviders(), staleTime: 60_000 });
  const configQuery = useQuery({ queryKey: ['config'], queryFn: () => client.getConfig(), staleTime: 60_000, retry: false });
  const executorsQuery = useExecutorCatalogQuery();
  const pluginQuotaKey = harnessQuotaQueryKey(scopeId, meta?.server_id);
  const pluginCatalogEnabled = !readOnly && client.klient?.rest?.harnessQuota !== undefined;
  const harnessQuotaQuery = useQuery({
    queryKey: pluginQuotaKey,
    queryFn: ({ signal }) => readCachedHarnessQuota(client.klient?.rest?.harnessQuota, signal),
    enabled: pluginCatalogEnabled,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const pluginQuotaSources = pluginCatalogEnabled ? harnessQuotaQuery.data?.sources ?? EMPTY_PLUGIN_QUOTA_SOURCES : EMPTY_PLUGIN_QUOTA_SOURCES;
  const pluginCatalogError = harnessQuotaQuery.isError ? errorText(locale, harnessQuotaQuery.error) : undefined;
  const [, setExpiryTick] = useState(0);
  const now = Date.now();
  const nextPluginExpiryMs = pluginQuotaNextExpiryMs(pluginQuotaSources, now);
  useEffect(() => {
    if (nextPluginExpiryMs === undefined) return;
    const delayMs = Math.max(0, nextPluginExpiryMs - Date.now());
    const timer = setTimeout(() => { setExpiryTick((tick) => tick + 1); }, delayMs);
    return () => { clearTimeout(timer); };
  }, [nextPluginExpiryMs]);

  const configRaw = asConfigRecord(configQuery.data?.raw);
  const sources = normalizeQuotaSources(quotas.snapshot);
  const providers = providersQuery.data?.items;
  const signedOut = useMemo(() => signedOutProviderIds(providers), [providers]);
  const engineScope = configQuery.isPending ? 'pending' as const : configQuery.isError ? null : quotaEngineScopeOf(configQuery.data);
  const arranged = arrangeQuotaSources(sources, engineScope, signedOut, {
    configRaw,
    pluginQuotaSources,
    pluginCatalogPending: pluginCatalogEnabled && harnessQuotaQuery.isPending,
  });
  const providerById = (id: string) => providers?.find((provider) => provider.id === id);

  const [sourceFeedbacks, setSourceFeedbacks] = useState<Record<string, Feedback>>({});
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [activeRefreshSourceIds, setActiveRefreshSourceIds] = useState<readonly string[]>([]);
  const [refreshingPluginIds, setRefreshingPluginIds] = useState<ReadonlySet<string>>(() => new Set());
  const [pluginErrors, setPluginErrors] = useState<Record<string, string>>({});
  const [pendingPluginActions, setPendingPluginActions] = useState<ReadonlySet<string>>(() => new Set());
  const [pluginActionFeedbacks, setPluginActionFeedbacks] = useState<Record<string, Feedback>>({});
  const [savingEngineSourceIds, setSavingEngineSourceIds] = useState<ReadonlySet<string>>(() => new Set());
  const autoRefreshedScopeRef = useRef<string | undefined>(undefined);
  const mountedRef = useRef(true);
  const inFlightPluginReadsRef = useRef(new Map<string, Promise<void>>());
  const inFlightNativeReadsRef = useRef(new Map<string, Promise<unknown>>());

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const clearFeedback = useCallback((id: string) => {
    setSourceFeedbacks((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const refreshNativeSource = useCallback((sourceId: string): Promise<unknown> => {
    if (readOnly) return quotas.refetch();
    const existing = inFlightNativeReadsRef.current.get(sourceId);
    if (existing !== undefined) return existing;

    setActiveRefreshSourceIds((prev) => (prev.includes(sourceId) ? prev : [...prev, sourceId]));
    const task = joinQuotaRead({ queryClient, scopeId, serverId: meta?.server_id }, 'native', sourceId, async () => quotas.refreshSource(sourceId)).finally(() => {
      inFlightNativeReadsRef.current.delete(sourceId);
      if (mountedRef.current) {
        setActiveRefreshSourceIds((prev) => prev.filter((id) => id !== sourceId));
      }
    });
    inFlightNativeReadsRef.current.set(sourceId, task);
    return task;
  }, [meta?.server_id, queryClient, quotas, readOnly, scopeId]);

  const refreshPluginSource = useCallback(async (pluginSourceId: string) => {
    if (readOnly) return;
    const api = client.klient?.rest?.harnessQuota;
    if (api === undefined) return;
    const existing = inFlightPluginReadsRef.current.get(pluginSourceId);
    if (existing !== undefined) return existing;

    setRefreshingPluginIds((prev) => new Set(prev).add(pluginSourceId));
    setPluginErrors((prev) => {
      if (!(pluginSourceId in prev)) return prev;
      const next = { ...prev };
      delete next[pluginSourceId];
      return next;
    });
    const task = readPluginQuotaSource({ queryClient, scopeId, serverId: meta?.server_id }, api, pluginSourceId)
      .catch((error: unknown) => {
        if (mountedRef.current) {
          setPluginErrors((prev) => ({ ...prev, [pluginSourceId]: errorText(locale, error) }));
        }
        throw error;
      })
      .finally(() => {
        inFlightPluginReadsRef.current.delete(pluginSourceId);
        if (mountedRef.current) {
          setRefreshingPluginIds((prev) => {
            const next = new Set(prev);
            next.delete(pluginSourceId);
            return next;
          });
        }
      });
    inFlightPluginReadsRef.current.set(pluginSourceId, task);
    return task;
  }, [client, locale, meta?.server_id, queryClient, readOnly, scopeId]);

  const performPluginAction = useCallback(async (
    pluginSourceId: string,
    action: HarnessQuotaActionId,
    accountId?: string,
  ) => {
    if (readOnly) return;
    const api = client.klient?.rest?.harnessQuota;
    if (api === undefined || typeof api.performAction !== 'function') {
      setPluginActionFeedbacks((prev) => ({
        ...prev,
        [pluginSourceId]: { tone: 'error', text: HARNESS_QUOTA_UNAVAILABLE_MESSAGE },
      }));
      return;
    }
    const actionKey = `${pluginSourceId}\0${action}\0${accountId ?? ''}`;
    setPendingPluginActions((prev) => new Set(prev).add(actionKey));
    setPluginActionFeedbacks((prev) => {
      if (!(pluginSourceId in prev)) return prev;
      const next = { ...prev };
      delete next[pluginSourceId];
      return next;
    });
    try {
      const response = await api.performAction(
        pluginSourceId,
        accountId !== undefined ? { action, account_id: accountId } : { action },
      );
      if (!response.ok) {
        setPluginActionFeedbacks((prev) => ({
          ...prev,
          [pluginSourceId]: { tone: 'error', text: response.message ?? HARNESS_QUOTA_UNAVAILABLE_MESSAGE },
        }));
        return;
      }
      if (response.message) {
        setPluginActionFeedbacks((prev) => ({
          ...prev,
          [pluginSourceId]: { tone: 'success', text: response.message! },
        }));
      }
      try {
        await refreshPluginSource(pluginSourceId);
      } catch {
        /* Captured in pluginErrors */
      }
    } catch (error) {
      setPluginActionFeedbacks((prev) => ({
        ...prev,
        [pluginSourceId]: { tone: 'error', text: errorText(locale, error) },
      }));
    } finally {
      setPendingPluginActions((prev) => {
        const next = new Set(prev);
        next.delete(actionKey);
        return next;
      });
    }
  }, [client, locale, readOnly, refreshPluginSource]);

  const handleSelectEngineQuotaSource = useCallback(async (engineId: string, nextSourceId: string) => {
    if (readOnly) return;
    setSavingEngineSourceIds((prev) => new Set(prev).add(engineId));
    clearFeedback(`executor:${engineId}`);
    const engine = sources.find((entry) => entry.kind === 'executor' && entry.provider_id === engineId);
    const hasMatchingPlugin = pluginQuotaSources.some((entry) => entry.engineIds.includes(engineId));
    const persistedValue = nextSourceId === ''
      ? (hasMatchingPlugin && engine?.supported !== true ? 'native' : null)
      : nextSourceId;
    try {
      await client.patchConfig({
        agent_executor_overrides: { [engineId]: { quota_source: persistedValue } },
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['config'] }),
        queryClient.invalidateQueries({ queryKey: EXECUTORS_QUERY_KEY }),
      ]);
    } catch (error) {
      setSourceFeedbacks((prev) => ({
        ...prev,
        [`executor:${engineId}`]: { tone: 'error', text: errorText(locale, error) },
      }));
    } finally {
      setSavingEngineSourceIds((prev) => {
        const next = new Set(prev);
        next.delete(engineId);
        return next;
      });
    }
  }, [clearFeedback, client, locale, pluginQuotaSources, queryClient, readOnly, sources]);

  const seenTargetRevisionsRef = useRef<Map<string, string>>(new Map());
  const initialCacheReady =
    !quotas.loading &&
    quotas.snapshot !== undefined &&
    !arranged.enginesPending &&
    !providersQuery.isPending &&
    (!pluginCatalogEnabled || !harnessQuotaQuery.isPending);

  useEffect(() => {
    if (readOnly || !initialCacheReady) return;
    const scopeKey = `${scopeId}:${meta?.server_id ?? ''}`;
    const isInitialScope = autoRefreshedScopeRef.current !== scopeKey;
    if (isInitialScope) {
      autoRefreshedScopeRef.current = scopeKey;
      seenTargetRevisionsRef.current.clear();
    }

    const revisionChangedTargets = arranged.live.filter((source) => {
      if (source.revision === undefined) return false;
      const prev = seenTargetRevisionsRef.current.get(source.id);
      if (prev === source.revision) return false;
      seenTargetRevisionsRef.current.set(source.id, source.revision);
      return !isInitialScope && isSourceRefreshable(source) && !signedOut.has(source.provider_id);
    });
    const effectiveForEngine = (engine: (typeof arranged.engines)[number]): string =>
      effectiveEngineQuotaSourceOf(
        configRaw,
        engine,
        pluginQuotaSources.filter((s) => s.engineIds.includes(engine.provider_id)),
      );
    const nativeTargets = isInitialScope
      ? [
          ...arranged.live.filter((source) => isNativeQuotaNeverFetched(source, signedOut)),
          ...arranged.engines.filter(
            (engine) => effectiveForEngine(engine) === '' && isNativeQuotaNeverFetched(engine, signedOut),
          ),
        ]
      : revisionChangedTargets;
    const pluginTargets = new Set<string>();
    if (isInitialScope) {
      for (const engine of arranged.engines) {
        const selected = effectiveForEngine(engine);
        if (selected === '') continue;
        const snap = pluginQuotaSources.find((s) => s.id === selected && s.engineIds.includes(engine.provider_id));
        const pStatus = snap !== undefined
          ? pluginQuotaSnapshotStatus(snap, engine.provider_id, pluginErrors[selected], Date.now(), pluginCatalogError !== undefined)
          : undefined;
        if (pStatus === 'unqueried' || pStatus === 'expired') {
          pluginTargets.add(selected);
        }
      }
    }
    if (nativeTargets.length === 0 && pluginTargets.size === 0) return;

    const tasks: Array<Promise<void>> = [
      ...nativeTargets.map(async (target) => {
        try {
          await refreshNativeSource(target.id);
        } catch (error) {
          if (mountedRef.current) {
            setSourceFeedbacks((prev) => ({ ...prev, [target.id]: { tone: 'error', text: errorText(locale, error) } }));
          }
        }
      }),
      ...[...pluginTargets].map(async (pluginId) => {
        try {
          await refreshPluginSource(pluginId);
        } catch {
          /* Captured in pluginErrors */
        }
      }),
    ];
    void Promise.all(tasks);
  }, [
    arranged.engines,
    arranged.enginesPending,
    arranged.live,
    configRaw,
    initialCacheReady,
    locale,
    meta?.server_id,
    pluginCatalogError,
    pluginErrors,
    pluginQuotaSources,
    refreshNativeSource,
    refreshPluginSource,
    readOnly,
    scopeId,
    signedOut,
  ]);

  const handleHeaderRefresh = async () => {
    if (quotas.loading || quotas.isRefetching || refreshingAll) return;
    if (readOnly) { await quotas.refetch(); return; }
    const effectiveForEngine = (engine: (typeof arranged.engines)[number]): string =>
      effectiveEngineQuotaSourceOf(
        configRaw,
        engine,
        pluginQuotaSources.filter((s) => s.engineIds.includes(engine.provider_id)),
      );
    const liveTargets = arranged.live.filter((source) => isSourceRefreshable(source) && !signedOut.has(source.provider_id));
    const nativeEngineTargets = arranged.engines.filter(
      (engine) => effectiveForEngine(engine) === '' && isSourceRefreshable(engine),
    );
    const targets = [...liveTargets, ...nativeEngineTargets];
    const pluginTargets = new Set<string>();
    for (const engine of arranged.engines) {
      const selected = effectiveForEngine(engine);
      if (selected !== '' && pluginQuotaSources.some((s) => s.id === selected && s.engineIds.includes(engine.provider_id))) {
        pluginTargets.add(selected);
      }
    }
    if (targets.length === 0 && pluginTargets.size === 0) {
      await quotas.refetch();
      return;
    }
    setRefreshingAll(true);
    setSourceFeedbacks((prev) => {
      const next = { ...prev };
      for (const target of targets) delete next[target.id];
      return next;
    });
    const tasks: Array<Promise<void>> = [
      ...targets.map(async (target) => {
        try {
          await refreshNativeSource(target.id);
        } catch (error) {
          if (mountedRef.current) {
            setSourceFeedbacks((prev) => ({ ...prev, [target.id]: { tone: 'error', text: errorText(locale, error) } }));
          }
        }
      }),
      ...[...pluginTargets].map(async (pluginId) => {
        try { await refreshPluginSource(pluginId); } catch { /* Captured in pluginErrors */ }
      }),
    ];
    try {
      await Promise.all(tasks);
    } finally {
      if (mountedRef.current) {
        setRefreshingAll(false);
      }
    }
  };

  const showEngineSection =
    !arranged.enginesPending &&
    (configQuery.isError || pluginCatalogError !== undefined || arranged.engines.length > 0 || arranged.hiddenEngines > 0);

  return {
    ...quotas,
    configQuery,
    executorsQuery,
    harnessQuotaQuery,
    configRaw,
    signedOut,
    arranged,
    providerById,
    pluginQuotaSources,
    pluginCatalogError,
    now,
    showEngineSection,
    sourceFeedbacks,
    refreshingAll,
    activeRefreshSourceIds,
    refreshingPluginIds,
    pluginErrors,
    pendingPluginActions,
    pluginActionFeedbacks,
    savingEngineSourceIds,
    clearFeedback,
    refreshSource: refreshNativeSource,
    setSourceEnabled: async (sourceId: string, enabled: boolean) => {
      if (readOnly) throw new Error(t('st.remote.fail.ownerOnly'));
      return quotas.setSourceEnabled(sourceId, enabled);
    },
    refreshPluginSource,
    performPluginAction,
    handleSelectEngineQuotaSource,
    handleHeaderRefresh,
  };
}
