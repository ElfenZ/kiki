import type { ExecutorDiscoveryResponse, ExecutorDiscoveryStatus } from '@kiki/protocol';

export const ANTIGRAVITY_ID = 'antigravity-acp';

export function discoverySnapshotKey(scopeId: string | undefined, serverId: string | undefined) {
  return ['engine-discovery', scopeId ?? '', serverId ?? ''] as const;
}

/** Instances are discovered separately from the executor they are based on. */
export function discoveryOf(snapshot: ExecutorDiscoveryResponse | undefined, engineId: string): ExecutorDiscoveryStatus | undefined {
  return snapshot?.items.find((entry) => entry.id === engineId);
}
