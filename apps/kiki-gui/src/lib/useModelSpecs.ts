import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { ModelSpec, ModelSpecsResponse } from '@kiki/protocol';

import { useConnection } from '../state/connection';
import type { KikiClient } from './client';

export type { ModelSpec } from '@kiki/protocol';

type ModelSpecsState = {
  specs: readonly ModelSpec[];
  lastSuccess: number | null;
  refreshing: boolean;
  failed: boolean;
};

const empty: ModelSpecsState = { specs: [], lastSuccess: null, refreshing: false, failed: false };

function createStore(client: KikiClient) {
  let state = empty;
  let inFlight: Promise<void> | undefined;
  let forcePending = false;
  let requestingRefresh = false;
  const listeners = new Set<() => void>();

  function publish(next: ModelSpecsState) {
    state = next;
    listeners.forEach((listener) => listener());
  }

  function publishResponse(response: ModelSpecsResponse, refreshing: boolean) {
    publish({
      specs: response.specs,
      lastSuccess: response.last_success,
      refreshing,
      failed: response.failed,
    });
  }

  async function load(): Promise<void> {
    const force = forcePending;
    forcePending = false;
    if (force) {
      requestingRefresh = true;
      publishResponse(await client.refreshModelSpecs(true), false);
      return;
    }
    const local = await client.listModelSpecs();
    publishResponse(local, local.refresh_due || local.refreshing || forcePending);
    if (forcePending || local.refresh_due || local.refreshing) {
      const forceRefresh = forcePending;
      forcePending = false;
      requestingRefresh = true;
      publishResponse(await client.refreshModelSpecs(forceRefresh), false);
    }
  }

  function request(force: boolean) {
    if (requestingRefresh) return;
    forcePending ||= force;
    if (inFlight !== undefined) return;
    inFlight = Promise.resolve()
      .then(load)
      .catch(() => publish({ ...state, refreshing: false, failed: true }))
      .finally(() => {
        inFlight = undefined;
        requestingRefresh = false;
        if (forcePending) request(true);
      });
    if (force && !state.refreshing) publish({ ...state, refreshing: true });
  }

  return {
    request,
    getSnapshot: () => state,
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

const stores = new WeakMap<KikiClient, ReturnType<typeof createStore>>();

function storeFor(client: KikiClient) {
  let store = stores.get(client);
  if (store === undefined) {
    store = createStore(client);
    stores.set(client, store);
  }
  return store;
}

export function useModelSpecs(enabled: boolean): ModelSpecsState & { refresh: () => void } {
  const { client } = useConnection();
  const store = storeFor(client);
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, () => empty);
  useEffect(() => {
    if (enabled) store.request(false);
  }, [enabled, store]);
  const refresh = useCallback(() => {
    if (enabled) store.request(true);
  }, [enabled, store]);
  return { ...state, refresh };
}
