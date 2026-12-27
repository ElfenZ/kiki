export const HARNESS_QUOTA_QUERY_KEY = ['harness-quota'] as const;

export function providerQuotaQueryKey(scopeId: string, serverId?: string) {
  return ['provider-quotas', scopeId, serverId] as const;
}

export function harnessQuotaQueryKey(scopeId: string, serverId?: string) {
  return [...HARNESS_QUOTA_QUERY_KEY, scopeId, serverId] as const;
}
