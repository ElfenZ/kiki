import type { EffortMismatchPolicy, ModelSwitchThinkingPreview } from '@kiki/protocol';
import type { ResolvedModelAlias } from '#/app/modelAliases/modelAlias';
import type { Model } from '#/kosong/model/catalog';
import { normalizeRequestedThinkingEffort, resolveBindingThinkingEffort,
  resolveThinkingEffortNearestForModel, type ThinkingConfig } from '#/kosong/model/thinking';
import { resolveMainThinkingCandidate } from './mainModelCandidate';
import type { ProfileModelState } from './profileOps';

export function resolveModelSwitchThinking(input: {
  model: string;
  record: Model;
  previous: Partial<Pick<ProfileModelState, 'modelAlias' | 'modelBinding' | 'persona' | 'lockedThinkingEffort' | 'thinkingLevel' | 'thinkingEffortExplicit'>>;
  requestedThinking?: string | null;
  profileThinking?: string;
  resolvedAlias?: ResolvedModelAlias;
  defaults?: ThinkingConfig;
  defaultMismatch?: EffortMismatchPolicy;
}) {
  const { model, record, previous, requestedThinking, profileThinking, resolvedAlias, defaults, defaultMismatch } = input;
  let nextModelBinding: import('./profileOps').ProfileModelBinding;
  let thinkingLevel: string | undefined;
  let resetThinking = false;
  let defaultThinking: string | undefined;
  let thinkingExplicitOverride: boolean | undefined;
  let thinkingEffortAdjustedOverride: boolean | undefined;
  let source: ModelSwitchThinkingPreview['source'] = 'retained';
  const personaThinking = previous.persona?.definition.thinkingEffort;
  const routeThinking = previous.lockedThinkingEffort;
  const agentDefault = resolveMainThinkingCandidate({ personaThinking, routeLockedThinking: routeThinking, profileThinking });
  const agentSource = personaThinking?.trim() ? 'persona' : routeThinking?.trim() ? 'route' : 'profile';
  const resolveDefault = () => {
    const result = resolveBindingThinkingEffort(agentDefault, defaults, record, model);
    source = result.source === 'requested' ? agentSource : result.source;
    return result.effort;
  };

  if (resolvedAlias !== undefined) {
    const sameAlias = previous.modelBinding?.kind === 'alias' && previous.modelBinding.ref === resolvedAlias.aliasName;
    const retainedExplicitEffort =
      typeof requestedThinking === 'string'
        ? requestedThinking
        : requestedThinking === null
          ? undefined
          : sameAlias && previous.modelBinding?.kind === 'alias' && previous.modelBinding.effortSource === 'explicit'
            ? previous.modelBinding.requestedEffort ?? undefined
            : !sameAlias && model === previous.modelAlias && previous.thinkingEffortExplicit
              ? previous.thinkingLevel
              : undefined;
    defaultThinking = agentDefault;
    const mismatchPolicy =
      resolvedAlias.effortMismatch ??
      defaultMismatch ??
      'nearest';
    const candidateEffort = retainedExplicitEffort ?? defaultThinking ?? resolvedAlias.targetThinkingEffort;
    if (typeof requestedThinking === 'string') {
      thinkingLevel = resolveBindingThinkingEffort(requestedThinking, undefined, record, model).effort;
      source = 'explicit';
    } else if (candidateEffort === undefined) {
      thinkingLevel = resolveDefault();
    } else {
      thinkingLevel = resolveThinkingEffortNearestForModel(candidateEffort, record, undefined, mismatchPolicy);
      source = retainedExplicitEffort !== undefined ? 'retained'
        : defaultThinking !== undefined ? agentSource : 'alias_target';
    }
    const effortSource: import('./profileOps').ProfileModelBindingEffortSource =
      retainedExplicitEffort !== undefined
        ? 'explicit'
        : defaultThinking === undefined && resolvedAlias.targetThinkingEffort !== undefined
          ? 'target'
          : 'default';
    nextModelBinding = {
      kind: 'alias',
      ref: resolvedAlias.aliasName,
      revision: resolvedAlias.revision,
      requestedEffort: retainedExplicitEffort ?? null,
      effortSource,
    };
    thinkingExplicitOverride = retainedExplicitEffort !== undefined ? true : requestedThinking === null ? defaultThinking !== undefined : undefined;
    if (candidateEffort !== undefined) {
      const normalizedCandidate = normalizeRequestedThinkingEffort(candidateEffort) ?? candidateEffort.trim().toLowerCase();
      thinkingEffortAdjustedOverride = thinkingLevel !== normalizedCandidate ? true : undefined;
    }
  } else {
    nextModelBinding = { kind: 'concrete', ref: model };
    resetThinking = requestedThinking === null || requestedThinking === undefined && model !== previous.modelAlias;
    defaultThinking = resetThinking ? agentDefault : undefined;
    if (resetThinking) {
      thinkingLevel = resolveDefault();
      thinkingEffortAdjustedOverride = false;
    } else if (typeof requestedThinking === 'string') {
      thinkingLevel = resolveBindingThinkingEffort(requestedThinking, undefined, record, model).effort;
      source = 'explicit';
    }
    thinkingExplicitOverride = requestedThinking === null ? defaultThinking !== undefined : typeof requestedThinking === 'string' ? true : undefined;
  }

  return { nextModelBinding, thinkingLevel, resetThinking, defaultThinking, thinkingExplicitOverride,
    thinkingEffortAdjustedOverride, source };
}
