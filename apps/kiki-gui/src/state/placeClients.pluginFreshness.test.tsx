// @vitest-environment jsdom

/**
 * A pooled place (remote computer or local child space) keeps its own query
 * cache, so plugin changes published there must reach that cache.
 */

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';

import { harnessQuotaQueryKey } from '../lib/providerQuota';
import { PlaceClientProvider, PlaceClientsProvider } from './placeClients';

const listeners = new Set<() => void>();
const meta = { server_id: 'remote-server', server_home_id: 'remote-home', current_space_id: 'main' };
const placeClient = {
  baseUrl: 'http://place.example.test',
  meta: async () => meta,
  dispose: async () => {},
  klient: {
    events: {
      on: (name: string, listener: () => void) => {
        if (name === 'plugins.changed') listeners.add(listener);
        return { ready: Promise.resolve(), dispose: () => { listeners.delete(listener); } };
      },
    },
    terminal: { onStatus: () => () => {}, nudge: () => {} },
  },
};

vi.mock('../lib/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/client')>()),
  createRemoteSpaceClient: () => placeClient,
}));
vi.mock('./connection', () => ({
  ConnectionScope: ({ children }: { children: React.ReactNode }) => children,
  refreshSessionAttention: () => {},
  useConnection: () => ({
    client: { baseUrl: 'http://local.example.test' },
    config: { url: 'http://local.example.test', token: 'token' },
    meta: { server_home_id: 'local-home' },
    scopeId: 'local',
    spaceKey: 'main',
  }),
  useOptionalControllerRegistry: () => null,
}));
vi.mock('../host', () => ({ useHost: () => ({}) }));
vi.mock('../i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
afterEach(() => { environment.IS_REACT_ACT_ENVIRONMENT = false; });

it('drops a pooled place quota cache when that place reports a plugin change', async () => {
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  let queries: QueryClient | undefined;
  function Probe() {
    queries = useQueryClient();
    return null;
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <PlaceClientsProvider>
          <PlaceClientProvider connectionId="11111111-1111-4111-8111-111111111111">
            <Probe />
          </PlaceClientProvider>
        </PlaceClientsProvider>
      </MemoryRouter>,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(queries).toBeDefined();
  expect(listeners.size).toBe(1);

  const key = harnessQuotaQueryKey('remote:11111111-1111-4111-8111-111111111111', 'remote-server');
  queries!.setQueryData(key, { sources: [{ id: 'plugin:p/q' }] });
  await act(async () => { for (const listener of listeners) listener(); });
  expect(queries!.getQueryData(key)).toBeUndefined();

  await act(async () => { root.unmount(); });
  expect(listeners.size).toBe(0);
});
