import type { ModelSwitchPreflightInput, ModelSwitchThinkingPreview } from '@kiki/protocol';
import type { ServicesAccessor } from '#/_base/di/instantiation';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { THINKING_SECTION } from '#/app/kosongConfig/configSection';
import { resolveProfileThinkingDefault } from '#/app/agentProfileCatalog/modelProfileOverlay';
import { IModelAliasService } from '#/app/modelAliases/modelAlias';
import { MODEL_SWITCH_SECTION, type ModelSwitchPreferencesConfig } from '#/app/modelSwitchPreferences/configSection';
import { IPersonaStore } from '#/app/persona/personaStore';
import { IRecipeService } from '#/app/recipes/recipes';
import { Error2, ErrorCodes } from '#/errors';
import { IModelCatalog } from '#/kosong/model/catalog';
import { IModelService } from '#/kosong/model/model';
import { modelWithUsage } from '#/kosong/model/parameters';
import { drivesThinkingThroughTraits, resolveForcedThinkingEffort, type ThinkingConfig } from '#/kosong/model/thinking';
import type { ThinkingEffort } from '#/kosong/contract/provider';
import type { PersistedAgentProfileSnapshot } from '#/session/agentProfileSnapshot';
import type { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import type { AgentMeta } from '#/session/sessionMetadata/sessionMetadata';
import { assertSubagentModelNotDenied } from '#/session/subagent/configSection';
import { assertRoleBindingConstraints, roleConstraintsFromProfile } from '#/session/subagent/modelConstraints';
import { resolveDelegationPosition } from './delegationContext';
import { resolveBindingRecipe } from './modelSwitchRecipe';
import { resolveSwitchRoleProfile } from './modelSwitchRoleProfile';
import { resolveModelSwitchThinking } from './modelSwitchThinking';

/** Checks a known nonresident binding without constructing or resuming an agent. */
export async function preflightPersistedModelSwitch(accessor: ServicesAccessor, input: ModelSwitchPreflightInput, scope: {
  readonly agentId: string;
  readonly catalog: ISessionAgentProfileCatalog;
  readonly saved?: PersistedAgentProfileSnapshot;
  readonly metadata?: AgentMeta;
  readonly personaId?: string;
  readonly external: boolean;
  readonly signal?: AbortSignal;
}): Promise<ModelSwitchThinkingPreview> {
  const { agentId, catalog, saved, metadata, signal } = scope;
  if (saved?.wireCoverage === 'unscanned' || (agentId !== 'main' && saved?.source !== 'wire')) {
    throw new Error2(ErrorCodes.REQUEST_INVALID, 'The saved agent binding is not available for model-switch preflight.', { details: { thinkingReason: 'agent_unavailable' } });
  }
  const config = accessor.get(IConfigService);
  const models = accessor.get(IModelService);
  await Promise.all([catalog.ready, models.ready]);
  signal?.throwIfAborted();
  const profile = resolveSwitchRoleProfile(saved ?? {}, catalog, models, { useDefaultWhenUnbound: agentId === 'main' });
  const executorId = saved?.executorId ?? saved?.execution?.selection.executor ?? profile?.executor ?? 'native';
  if (scope.external || saved?.driver === 'external' || executorId !== 'native') {
    throw new Error2(ErrorCodes.REQUEST_INVALID, 'Model switch preflight requires a native agent.');
  }
  const position = resolveDelegationPosition(agentId, metadata?.delegator, metadata?.labels);
  const resolvedAlias = accessor.get(IModelAliasService).resolvePrimary(input.model, {
    requestedEffort: input.thinking, effortSource: typeof input.thinking === 'string' ? 'explicit' : 'target',
  });
  const model = resolvedAlias?.concreteModel ?? models.resolveId(input.model) ?? input.model;
  if (position !== 'main') {
    assertSubagentModelNotDenied(config, model, models);
    if (resolvedAlias !== undefined) assertSubagentModelNotDenied(config, resolvedAlias.aliasName, models);
  }
  const recipe = await resolveBindingRecipe(model, profile, { models, config, recipes: accessor.get(IRecipeService), bootstrap: accessor.get(IBootstrapService) });
  const personaId = saved?.personaId ?? scope.personaId;
  const persona = saved?.persona ?? (personaId === undefined ? undefined : await accessor.get(IPersonaStore).get(personaId));
  signal?.throwIfAborted();
  const record = modelWithUsage(accessor.get(IModelCatalog).get(model, recipe?.model), position);
  const thinkingConfig = config.get<ThinkingConfig>(THINKING_SECTION);
  const result = resolveModelSwitchThinking({
    previous: { ...saved, persona }, model, record, requestedThinking: input.thinking, resolvedAlias,
    profileThinking: resolveProfileThinkingDefault(profile, model, (id) => models.resolveId(id)),
    defaults: thinkingConfig, defaultMismatch: config.get<ModelSwitchPreferencesConfig>(MODEL_SWITCH_SECTION)?.effortMismatch,
  });
  const thinking = result.thinkingLevel ?? saved?.thinkingLevel;
  if (thinking === undefined) throw new Error2(ErrorCodes.CONFIG_INVALID, 'The saved binding has no thinking effort. Select an effort explicitly.');
  const forced = resolveForcedThinkingEffort(thinkingConfig?.forcedEffort, thinking as ThinkingEffort, drivesThinkingThroughTraits(record.providerType));
  if (profile !== undefined && (position !== 'main' || agentId !== 'main')) {
    assertRoleBindingConstraints({ model, aliasRef: resolvedAlias?.aliasName, thinking: forced ?? thinking,
      requestedModel: input.model, requestedThinking: typeof input.thinking === 'string' ? input.thinking : undefined,
      constraints: roleConstraintsFromProfile(profile), models, ruleSource: `profile:${profile.name}`,
      modelValueSource: 'runtime-explicit', thinkingValueSource: forced === undefined ? 'runtime-explicit' : 'environment-forced' });
  }
  return { model, thinking: forced ?? thinking, source: forced === undefined ? result.source : 'forced' };
}
