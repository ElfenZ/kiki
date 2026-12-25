import type { Klient } from '@kiki/klient';
import type { QueryClient } from '@tanstack/react-query';

import { HARNESS_QUOTA_QUERY_KEY } from './quotaQueryKeys';

const PLUGIN_QUERY_ROOTS = [
  ['plugin'],
  ['plugin-usage'],
  ['plugin-panels'],
  ['plugin-commands'],
  ['plugin-panel-document'],
  ['plugin-marketplace'],
  ['plugin-recommendations'],
  ['plugins'],
  ['skins'],
  ['appearance-packs'],
  ['plugin-appearances'],
  ['agentCapabilities'],
  ['workspace-skills'],
  ['mcp-servers'],
  ['mcp-managed-servers'],
  ['provider-quotas'],
] as const;

/** Re-read plugin consumers without assuming a change has already finished applying. */
export async function invalidatePluginQueries(queries: QueryClient): Promise<void> {
  // Plugin quota readings are dropped, not just marked stale: a disabled or
  // removed source must not keep showing its accounts while (or if) the re-read fails.
  await Promise.all([
    queries.resetQueries({ queryKey: [...HARNESS_QUOTA_QUERY_KEY] }),
    ...PLUGIN_QUERY_ROOTS.map((queryKey) => queries.invalidateQueries({ queryKey: [...queryKey] })),
  ]);
}

/** The server publishes reload, workspace choice and application completion on this bus event. */
export function subscribePluginFreshness(klient: Pick<Klient, 'events'>, queries: QueryClient): () => void {
  let active = true;
  const refresh = () => {
    void invalidatePluginQueries(queries).catch(() => undefined);
  };
  const subscription = klient.events.on('plugins.changed', () => {
    if (active) refresh();
  });
  void subscription.ready.then(() => {
    if (active) refresh();
  }).catch(() => undefined);
  return () => { active = false; subscription.dispose(); };
}
