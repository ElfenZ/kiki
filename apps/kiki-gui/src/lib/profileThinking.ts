import { resolveProfileThinkingDefault } from '@kiki/agent-profiles/modelProfileOverlay';
import { resolveEffortWithMismatchPolicy, type EffortMismatchPolicy, type ModelAliasCatalogItem, type ModelCatalogItem, type NamedAgentProfile } from '@kiki/protocol';
import { catalogModelSupportsEffort, resolveCatalogModel } from '@kiki/session-core/settings';

export function profileThinkingDefault(
  profile: Pick<NamedAgentProfile, 'pinned_model_alias' | 'thinking_effort' | 'model_profiles' | 'executor'> | undefined,
  model: string | undefined,
  models: readonly { readonly id: string; readonly remote_id: string; readonly provider_id: string }[],
): string | undefined {
  if (profile === undefined || model === undefined) return undefined;
  return resolveProfileThinkingDefault({
    modelAlias: profile.pinned_model_alias,
    thinkingEffort: profile.thinking_effort,
    modelProfiles: profile.model_profiles?.map((entry) => ({ alias: entry.alias, thinkingEffort: entry.thinking_effort })),
  }, model, (alias) => profile.executor === undefined || profile.executor === 'native'
    ? resolveCatalogModel(models, alias)?.id : alias);
}

export function inheritedAliasThinkingEffort(
  alias: ModelAliasCatalogItem,
  model: ModelCatalogItem | undefined,
  inherited: string | undefined,
  globalMismatch: EffortMismatchPolicy | undefined,
): string | undefined {
  const primary = alias.targets[0];
  const inheritedRequest = inherited?.trim().toLowerCase() || undefined;
  if (inheritedRequest === undefined && primary?.thinking_effort !== undefined) {
    const projectedEffort = alias.effective_effort ?? primary.effective_effort;
    if (projectedEffort !== undefined) return projectedEffort;
  }
  const requested = inheritedRequest ?? primary?.thinking_effort?.toLowerCase();
  if (requested === undefined) return model?.default_effort;
  if (model === undefined) return requested;
  if (requested === 'off' && catalogModelSupportsEffort(model, 'off')) return 'off';
  const efforts = model.support_efforts ?? [];
  if (efforts.length === 0) return catalogModelSupportsEffort(model, 'on') ? 'on' : 'off';
  const modelDefault = model.default_effort ?? efforts[Math.floor(efforts.length / 2)];
  return resolveEffortWithMismatchPolicy(
    requested, efforts, modelDefault, alias.effort_mismatch ?? globalMismatch,
  );
}
