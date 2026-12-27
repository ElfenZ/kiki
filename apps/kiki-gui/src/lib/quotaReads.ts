/**
 * Quota reads shared by every surface that shows account allowance.
 * One read per source is in flight at a time, whoever asked for it, and results
 * land in the query cache both the Quotas page and the inspector rail render.
 * Nothing here decides *when* to read: callers do that.
 */

import { useCallback, useSyncExternalStore } from 'react';
import type { QueryClient } from '@tanstack/react-query';

import {
  effectivePluginQuotaIntervalMs, QUOTA_REFRESH_CONCURRENCY, mergeProviderQuotaSource, mergeHarnessQuotaSnapshots,
  HARNESS_QUOTA_UNAVAILABLE_MESSAGE, type PluginHarnessQuotaSnapshot, type ProviderQuotaSnapshot,
} from './providerQuota';
import { harnessQuotaQueryKey, providerQuotaQueryKey } from './quotaQueryKeys';
import { runInQuotaScopeRefreshSlot } from '../components/usage/quota/quotaModel';

interface Flights {
  readonly reads: Map<string, Promise<unknown>>;
  readonly pluginFailures: Map<string, number>;
  readonly listeners: Set<() => void>;
  keys: ReadonlySet<string>;
}

/** Keyed by query cache, so each connected space keeps its own in-flight set. */
const registry = new WeakMap<QueryClient, Flights>();

function flightsOf(queryClient: QueryClient): Flights {
  let flights = registry.get(queryClient);
  if (flights === undefined) {
    flights = { reads: new Map(), pluginFailures: new Map(), listeners: new Set(), keys: new Set() };
    registry.set(queryClient, flights);
  }
  return flights;
}

function publish(flights: Flights): void {
  flights.keys = new Set(flights.reads.keys());
  for (const listener of flights.listeners) listener();
}

export interface QuotaReadScope {
  readonly queryClient: QueryClient;
  readonly scopeId: string;
  readonly serverId: string | undefined;
}

export function quotaReadKey(scope: Pick<QuotaReadScope, 'scopeId' | 'serverId'>, kind: 'native' | 'plugin', sourceId: string): string {
  return `${scope.scopeId}\0${scope.serverId ?? ''}\0${kind}\0${sourceId}`;
}

/** Join the read already running for this source, or start one under the shared concurrency limit. */
export function joinQuotaRead<T>(scope: QuotaReadScope, kind: 'native' | 'plugin', sourceId: string, work: () => Promise<T>): Promise<T> {
  const flights = flightsOf(scope.queryClient);
  const key = quotaReadKey(scope, kind, sourceId);
  const existing = flights.reads.get(key);
  if (existing !== undefined) return existing as Promise<T>;
  const task = runInQuotaScopeRefreshSlot(`${scope.scopeId}:${scope.serverId ?? ''}`, work, QUOTA_REFRESH_CONCURRENCY)
    .finally(() => {
      flights.reads.delete(key);
      publish(flights);
    });
  flights.reads.set(key, task);
  publish(flights);
  return task;
}

export function useQuotaReadsInFlight(queryClient: QueryClient): ReadonlySet<string> {
  const subscribe = useCallback((listener: () => void) => {
    const flights = flightsOf(queryClient);
    flights.listeners.add(listener);
    return () => { flights.listeners.delete(listener); };
  }, [queryClient]);
  const snapshot = () => flightsOf(queryClient).keys;
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function refreshProviderQuotaSource(
  scope: QuotaReadScope,
  client: { refreshProviderQuota(sourceId: string): Promise<ProviderQuotaSnapshot> },
  sourceId: string,
): Promise<unknown> {
  return joinQuotaRead(scope, 'native', sourceId, async () => {
    const data = await client.refreshProviderQuota(sourceId);
    scope.queryClient.setQueryData<ProviderQuotaSnapshot>(providerQuotaQueryKey(scope.scopeId, scope.serverId),
      (current) => mergeProviderQuotaSource(current, data, sourceId));
    return data;
  });
}

type HarnessCache = { readonly sources: readonly PluginHarnessQuotaSnapshot[] } | undefined;

export function isPluginQuotaFailureLocked(scope: QuotaReadScope, source: PluginHarnessQuotaSnapshot): boolean {
  const failures = flightsOf(scope.queryClient).pluginFailures;
  const key = quotaReadKey(scope, 'plugin', source.id);
  const now = Date.now();
  let failedAt = failures.get(key);
  if (failedAt === undefined && source.error !== undefined) {
    // The wire readAt is the last success. For a failure we did not start, use
    // the first time we saw it as a conservative bound, without extending it on re-entry.
    failedAt = now;
    failures.set(key, failedAt);
  }
  return failedAt !== undefined && now < failedAt + effectivePluginQuotaIntervalMs(source.minRefreshIntervalMs);
}

/** A failed read drops the cached numbers and marks the source, so no surface keeps showing them as current. */
export function readPluginQuotaSource(
  scope: QuotaReadScope,
  api: { read(source: string): Promise<{ readonly sources: readonly PluginHarnessQuotaSnapshot[] }> },
  sourceId: string,
): Promise<void> {
  const queryKey = harnessQuotaQueryKey(scope.scopeId, scope.serverId);
  return joinQuotaRead(scope, 'plugin', sourceId, async () => {
    const failures = flightsOf(scope.queryClient).pluginFailures;
    const failureKey = quotaReadKey(scope, 'plugin', sourceId);
    try {
      const updated = await api.read(sourceId);
      failures.delete(failureKey);
      // Only replace what the cache still lists: a plugin disabled while this read
      // was running must not bring its accounts back.
      scope.queryClient.setQueryData(queryKey, (current: HarnessCache) => current === undefined ? current : mergeHarnessQuotaSnapshots(
        current,
        updated.sources.filter((entry) => entry.id === sourceId && current.sources.some((existing) => existing.id === entry.id)),
      ));
    } catch (error) {
      scope.queryClient.setQueryData(queryKey, (current: HarnessCache) => {
        const source = current?.sources.find((entry) => entry.id === sourceId);
        if (current === undefined || source === undefined) return current;
        const now = Date.now();
        const failedAt = failures.get(failureKey);
        if (failedAt === undefined || now >= failedAt + effectivePluginQuotaIntervalMs(source.minRefreshIntervalMs)) {
          failures.set(failureKey, now);
        }
        return { sources: current.sources.map((entry) =>
          entry.id === sourceId ? { ...entry, readings: undefined, error: HARNESS_QUOTA_UNAVAILABLE_MESSAGE } : entry) };
      });
      throw error;
    }
  });
}
