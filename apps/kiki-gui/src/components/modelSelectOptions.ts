import { useQuery } from '@tanstack/react-query';
import type { ModelAliasCatalogItem, ModelCatalogItem, ProviderCatalogItem } from '@kiki/protocol';
import { useMemo } from 'react';
import type { OAuthMethodStatus } from '@kiki/klient';
import type { I18nKey } from '@kiki/session-core/i18n';
import { formatTokens } from '@kiki/session-core/util';

import { fallbackOnEmbedForbidden, shouldRetryInEmbed, useEmbedMode } from '../embed/embedContext';
import { compareProviderOrder } from '../lib/providerOrder';
import { useConnection } from '../state/connection';
import { vendorLabelFor } from './providerPresets';
import type { SearchableSelectOption, SearchableSelectOptionBadge } from './SearchableSelect';

const OAUTH_METHODS_QUERY_KEY = ['oauth-methods'] as const;

type Translate = (key: I18nKey, params?: Record<string, string | number>) => string;

/** Picker-scale context size: 262144 → "262k", 1048576 → "1M", 1500000 → "1.5M". */
export function formatContextSize(tokens: number): string {
  if (tokens < 1_000) return String(tokens);
  if (tokens < 1_000_000) {
    const k = Math.round(tokens / 1000);
    if (k < 1_000) return `${k}k`;
  }
  const millions = Math.round(tokens / 100_000) / 10;
  if (millions < 1_000) return `${Number.isInteger(millions) ? millions.toFixed(0) : millions.toFixed(1)}M`;
  return formatTokens(tokens);
}

/**
 * The facts that change which model to pick: the context window, the model's
 * own auto-compaction point, and a missing vision input. Thinking, tool use and
 * effort levels stay out — the effort control owns depth, and tool use is on
 * for every model the agent can drive. Vision is flagged only when the catalog
 * declares capabilities without `image_in`; an undeclared list is unknown.
 */
export function modelFactBadges(item: ModelCatalogItem, t: Translate): SearchableSelectOptionBadge[] {
  const badges: SearchableSelectOptionBadge[] = [];
  if (item.max_context_size > 0) badges.push({ label: formatContextSize(item.max_context_size) });
  if (item.auto_compact !== undefined) {
    badges.push({ label: t('composer.modelCompactAt', { tokens: formatContextSize(item.auto_compact) }) });
  }
  const capabilities = item.effective_capabilities ?? item.capabilities;
  if (capabilities !== undefined && !capabilities.includes('image_in')) {
    badges.push({ label: t('composer.modelNoVision'), tone: 'caution' });
  }
  return badges;
}

/** Local alias and remote id, minus whatever the label already says. */
function modelIdHint(item: ModelCatalogItem, label: string): string | undefined {
  const parts = [...new Set([item.id, item.remote_id])].filter((part) => part !== label);
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

/** Row tooltip: the full name, then the alias → remote id it sends upstream. */
export function modelTooltip(item: ModelCatalogItem): string {
  const label = item.display_name ?? item.id;
  const ids = item.remote_id === item.id ? item.id : `${item.id} → ${item.remote_id}`;
  return label === item.id ? ids : `${label}\n${ids}`;
}

const identityGroupLabel = (providerId: string): string => providerId;

export function groupPickerModels(
  models: readonly ModelCatalogItem[],
  groupLabel: (providerId: string) => string,
  disabledProviders: ReadonlySet<string>,
) {
  const groups = new Map<string, { id: string; name: string; enabled: boolean; models: ModelCatalogItem[] }>();
  for (const model of models) {
    const id = model.provider_id;
    const group = groups.get(id);
    if (group === undefined) {
      groups.set(id, { id, name: groupLabel(id), enabled: !disabledProviders.has(id), models: [model] });
    } else {
      group.models.push(model);
    }
  }
  return [...groups.values()].toSorted(compareProviderOrder).map((group) => ({
    ...group,
    models: group.models.map((model) => ({ model, id: model.id, name: model.display_name ?? model.id, enabled: model.enabled !== false }))
      .toSorted(compareProviderOrder).map(({ model }) => model),
  }));
}

interface CachedCatalogOptionsEntry {
  readonly t: Translate;
  readonly groupLabel: (providerId: string) => string;
  readonly currentId: string | undefined;
  readonly disabledProviders: ReadonlySet<string> | undefined;
  readonly availabilityUnknown: boolean;
  readonly retainIds: ReadonlySet<string> | undefined;
  readonly options: readonly SearchableSelectOption[];
}

const catalogOptionsCache = new WeakMap<readonly ModelCatalogItem[], CachedCatalogOptionsEntry[]>();

/**
 * Construct SearchableSelect options for virtual model aliases in a dedicated
 * top-level Aliases group (never a synthetic provider).
 */
export function buildAliasModelOptions(
  aliases: readonly ModelAliasCatalogItem[],
  models: readonly ModelCatalogItem[],
  t: Translate,
  {
    groupLabel = identityGroupLabel,
    currentId,
  }: {
    readonly groupLabel?: (providerId: string) => string;
    readonly currentId?: string;
  } = {},
): SearchableSelectOption[] {
  if (aliases.length === 0) return [];
  const modelById = new Map<string, ModelCatalogItem>();
  for (const item of models) modelById.set(item.id, item);
  const aliasGroup = t('composer.alias.group');
  return aliases.map((alias) => {
    const primaryTarget = alias.targets.find((target) => target.model === alias.primary_model) ?? alias.targets[0];
    const primaryCatalog = primaryTarget !== undefined ? modelById.get(primaryTarget.model) : undefined;
    const primaryName = primaryTarget?.display_name ?? primaryCatalog?.display_name ?? primaryTarget?.model ?? alias.primary_model;
    const primaryProvider = primaryTarget?.provider_id ?? primaryCatalog?.provider_id;
    const primaryLabel = primaryName !== undefined && primaryName !== ''
      ? `${alias.name} → ${primaryName}`
      : alias.name;
    const hintParts: string[] = [];
    if (primaryProvider !== undefined) hintParts.push(groupLabel(primaryProvider));
    if (alias.strategy === 'script' && alias.script !== undefined) {
      hintParts.push(t('st.modelAliases.strategyScriptBadge', { script: alias.script }));
    }
    const targetCount = alias.targets.length;
    const targetCountBadge = t(
      targetCount === 1 ? 'composer.alias.targetCount.one' : 'composer.alias.targetCount.other',
      { count: targetCount },
    );
    const contextSize = primaryTarget?.max_context_size ?? primaryCatalog?.max_context_size ?? 0;
    const badges: SearchableSelectOptionBadge[] = [
      ...(alias.name === currentId ? [{ label: t('composer.modelCurrentBadge'), accent: true }] : []),
      { label: targetCountBadge },
      ...(contextSize > 0 ? [{ label: formatContextSize(contextSize) }] : []),
      ...(primaryTarget !== undefined && !primaryTarget.resolved
        ? [{ label: t('st.modelAliases.unresolvedTarget'), tone: 'caution' as const }]
        : []),
    ];
    const targetKeywords = alias.targets.map((target) => `${target.model} ${target.display_name ?? ''}`).join(' ');
    const titleLines = [
      primaryLabel,
      ...(hintParts.length > 0 ? [hintParts.join(' · ')] : []),
      ...alias.targets.map((target) => target.model),
    ];
    return {
      value: alias.name,
      label: primaryLabel,
      hint: hintParts.length > 0 ? hintParts.join(' · ') : undefined,
      group: aliasGroup,
      badges,
      keywords: `${alias.name} ${alias.primary_model ?? ''} ${targetKeywords}`,
      title: titleLines.join('\n'),
      dataAttrs: { 'data-model-alias-option': alias.name },
    };
  });
}

/**
 * Construct SearchableSelect options for catalog models: provider grouping,
 * an id hint, the decision facts as badges, and ids as search keywords.
 */
export function buildCatalogModelOptions(
  models: readonly ModelCatalogItem[],
  t: Translate,
  {
    groupLabel = identityGroupLabel,
    currentId,
    disabledProviders,
    availabilityUnknown = false,
    retainIds,
  }: {
    /** Provider display label for group headers; defaults to the provider id. */
    readonly groupLabel?: (providerId: string) => string;
    /** Marks the row the session is already using. */
    readonly currentId?: string;
    readonly disabledProviders?: ReadonlySet<string>;
    readonly availabilityUnknown?: boolean;
    /** Selected ids kept visible (as stopped rows) even when their provider or model is off. */
    readonly retainIds?: ReadonlySet<string>;
  } = {},
): SearchableSelectOption[] {
  const bucket = catalogOptionsCache.get(models);
  const hit = bucket?.find(
    (entry) => entry.t === t && entry.groupLabel === groupLabel && entry.currentId === currentId && entry.disabledProviders === disabledProviders && entry.availabilityUnknown === availabilityUnknown && entry.retainIds === retainIds,
  );
  if (hit !== undefined) {
    return [...hit.options];
  }

  const ordered = disabledProviders === undefined ? models
    : groupPickerModels(models, groupLabel, disabledProviders).flatMap((group) => group.models);
  const built = ordered.flatMap((item): SearchableSelectOption[] => {
    const hidden = disabledProviders !== undefined && !isModelPickerEnabled(item, disabledProviders);
    if ((hidden || availabilityUnknown) && item.id !== currentId && retainIds?.has(item.id) !== true) return [];
    const label = item.display_name ?? item.id;
    return [{
      value: item.id,
      disabled: hidden || availabilityUnknown || undefined,
      label,
      hint: modelIdHint(item, label),
      group: hidden || availabilityUnknown ? undefined : groupLabel(item.provider_id),
      groupId: hidden || availabilityUnknown ? undefined : item.provider_id,
      badges: [
        ...(item.id === currentId ? [{ label: t('composer.modelCurrentBadge'), accent: true }] : []),
        ...(hidden ? [{ label: t('composer.modelDisabled'), tone: 'caution' as const }] : []),
        ...modelFactBadges(item, t),
      ],
      keywords: `${item.id} ${item.remote_id} ${item.provider_id}`,
      title: modelTooltip(item),
    }];
  });

  // Keep the diagnostic current row outside the sorted provider groups.
  const inactiveIndex = built.findIndex((option) => option.disabled);
  if (inactiveIndex > 0) built.unshift(built.splice(inactiveIndex, 1)[0]!);

  if (models.length > 0) {
    const nextBucket = bucket === undefined ? [] : bucket.slice(-3);
    nextBucket.push({ t, groupLabel, currentId, disabledProviders, availabilityUnknown, retainIds, options: built });
    catalogOptionsCache.set(models, nextBucket);
  }
  return [...built];
}

let cachedGroupLabelSource: {
  providers: readonly ProviderCatalogItem[] | undefined;
  methods: readonly OAuthMethodStatus[] | undefined;
  fn: (providerId: string) => string;
} | null = null;

export function resolveProviderGroupLabel(
  providers: readonly ProviderCatalogItem[] | undefined,
  methods?: readonly OAuthMethodStatus[],
): (providerId: string) => string {
  if (
    cachedGroupLabelSource !== null
    && cachedGroupLabelSource.providers === providers
    && cachedGroupLabelSource.methods === methods
  ) {
    return cachedGroupLabelSource.fn;
  }
  const labels = new Map<string, string>();
  for (const method of methods ?? []) labels.set(method.provider, method.label);
  for (const provider of providers ?? []) {
    const label = provider.label ?? labels.get(provider.id) ?? vendorLabelFor(provider.base_url);
    if (label !== undefined) labels.set(provider.id, label);
  }
  const fn = (providerId: string) => labels.get(providerId) ?? providerId;
  cachedGroupLabelSource = { providers, methods, fn };
  return fn;
}

/**
 * Provider id → display label, with the same precedence as provider management:
 * catalog label, account sign-in label, vendor, then the provider id.
 */
export function useModelPickerProviders() {
  const { client } = useConnection();
  const embedMode = useEmbedMode();
  const embedRetry = embedMode === null
    ? {}
    : { retry: (failureCount: number, error: unknown) => shouldRetryInEmbed(embedMode, error, failureCount < 3) };
  const providersQuery = useQuery({
    queryKey: ['providers'],
    queryFn: () => fallbackOnEmbedForbidden(embedMode, () => client.listProviders(), () => ({ items: [] })),
    staleTime: 60_000,
    enabled: typeof client.listProviders === 'function',
    ...embedRetry,
  });
  const methodsQuery = useQuery({
    queryKey: OAUTH_METHODS_QUERY_KEY,
    queryFn: () => fallbackOnEmbedForbidden(embedMode, () => client.listOAuthMethods(), () => []),
    staleTime: 60_000,
    enabled: typeof client.listOAuthMethods === 'function',
    ...embedRetry,
  });
  const providers = providersQuery.data?.items;
  return {
    groupLabel: resolveProviderGroupLabel(providers, methodsQuery.data),
    disabledProviders: useMemo(() => disabledModelPickerProviders(providers), [providers]),
    availabilityUnknown: providers === undefined && providersQuery.isError,
  };
}

export function useProviderGroupLabel(): (providerId: string) => string {
  return useModelPickerProviders().groupLabel;
}

export function disabledModelPickerProviders(providers?: readonly ProviderCatalogItem[]): ReadonlySet<string> {
  return new Set(providers?.filter((provider) => provider.enabled === false).map((provider) => provider.id));
}

export function isModelPickerEnabled(model: ModelCatalogItem, disabledProviders: ReadonlySet<string>): boolean {
  return model.enabled !== false && !disabledProviders.has(model.provider_id);
}
