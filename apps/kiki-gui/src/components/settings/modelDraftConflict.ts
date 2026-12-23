import type { ModelEntity } from '@kiki/protocol';
import { LocalizedError } from '@kiki/session-core/i18n';
import type { ProviderModelDraft } from '@kiki/session-core/settings';
import { bodySlotForKey, isModelDraftRecord, modelDraftEqual, type ModelDetailsDraft, type ModelDetailTab } from './modelDetailsDraft';
import { initialSlotText, slotView } from './modelCognitionBodies';
import { ModelEngineFieldError, modelEnginePatch } from './ModelEngineFields';
import { cognitionDraft, promptOverridesDraft, promptTableDraft } from './promptIdentityDraft';
import { steerSourcesPatch } from './modelSteerSourceDraft';
import type { ModelProtocolChoice } from './modelProtocolDraft';

export type ModelForm = {
  fields: ProviderModelDraft;
  protocol: ModelProtocolChoice;
  enabled: boolean;
  details: ModelDetailsDraft;
};

export type ModelDraftConflict = {
  path: readonly string[];
  before: unknown;
  local: unknown;
  server: unknown;
  replacement?: unknown;
};

export function conflictTab(path: readonly string[]): ModelDetailTab {
  if (path[0] === 'fields') {
    return ['imageAcceptedTypes', 'imageConvertUnsupported', 'requestIdentityChoice', 'requestIdentityOverridesJson',
      'contextStrategy', 'switchMode', 'pricingModel', 'autoCompact'].includes(path[1] ?? '') ? 'advanced' : 'basic';
  }
  if (path[0] === 'enabled' || path[0] === 'remove') return 'basic';
  if (path[1] === 'recipe') return 'recipe';
  if (['prompts', 'steerSources', 'bodySaves'].includes(path[1] ?? '')
    || path[1] === 'engine' && (path[2] === 'cognition' || path[2] === 'promptOverrides')) return 'prompts';
  return 'advanced';
}

/** Rebase onto the read-back state; same-field edits stay unresolved until chosen. */
export function rebaseModelForm(before: ModelForm, local: ModelForm, server: ModelForm, oldEntity: ModelEntity, freshEntity: ModelEntity) {
  const conflicts: ModelDraftConflict[] = [];
  const turnedOff = (scope: 'main' | 'independent') => oldEntity.cognition?.[scope] !== 'off' && freshEntity.cognition?.[scope] === 'off';
  const localSources = local.details.steerSources;
  const sourcePatch = steerSourcesPatch(localSources, before.details.steerSources);
  const reenableWithSources = (['main', 'independent'] as const).filter((scope) => turnedOff(scope) && sourcePatch?.[scope] !== undefined);
  const sourcesForMerge = { ...localSources };
  for (const scope of reenableWithSources) sourcesForMerge[scope] = before.details.steerSources[scope];
  const merge = (original: unknown, pending: unknown, latest: unknown, path: string[]): unknown => {
    if (modelDraftEqual(pending, original)) return latest;
    if (modelDraftEqual(latest, original) || modelDraftEqual(pending, latest)) return pending;
    const recipeChanged = path.join('.') === 'details.recipe' &&
      (local.details.recipe.reference !== before.details.recipe.reference || server.details.recipe.reference !== before.details.recipe.reference);
    const variantChanged = isModelDraftRecord(original) && isModelDraftRecord(pending) && isModelDraftRecord(latest) &&
      (original['kind'] !== pending['kind'] || original['kind'] !== latest['kind'] || original['mode'] !== pending['mode'] || original['mode'] !== latest['mode']);
    if (!recipeChanged && !variantChanged && isModelDraftRecord(pending) && isModelDraftRecord(latest)
      && (original === undefined || isModelDraftRecord(original))) {
      return Object.fromEntries(Object.keys({ ...original, ...pending, ...latest }).map((key) => [key, merge(original?.[key], pending[key], latest[key], [...path, key])]));
    }
    conflicts.push({ path, before: original, local: pending, server: latest });
    return pending;
  };
  // Prompt tables have both a wire object and a presentation draft. Compare
  // the authored leaves, not the raw textarea or the form's duplicate state.
  const result = merge(before, { ...local, details: { ...local.details, steerSources: sourcesForMerge, engine: {
    ...local.details.engine, cognition: before.details.engine.cognition, promptOverrides: before.details.engine.promptOverrides,
  } } }, server, []) as ModelForm;
  // A source patch can also turn an off identity back on. Keep the local patch
  // visible until the user decides whether to discard it or re-enable the branch.
  const steerSources = { ...result.details.steerSources };
  for (const scope of reenableWithSources) {
    steerSources[scope] = localSources[scope];
    conflicts.push({ path: ['details', 'steerSources', scope], before: oldEntity.cognition?.[scope],
      local: sourcePatch?.[scope], server: 'off', replacement: server.details.steerSources[scope] });
  }
  const mergePromptTable = (key: 'cognition' | 'promptOverrides', wire: 'cognition' | 'prompt_overrides') => {
    const path = ['details', 'engine', key];
    const baseline = before.details.engine;
    const draft = local.details.engine[key];
    try {
      const authored = modelEnginePatch({ ...baseline, [key]: draft }, baseline)[wire];
      return { invalid: false, value: merge(oldEntity[wire], authored === undefined ? oldEntity[wire] : authored ?? undefined,
        freshEntity[wire], path) };
    } catch (error) {
      if (!(error instanceof ModelEngineFieldError || error instanceof LocalizedError || error instanceof Error && error.name === 'ZodError')) throw error;
      // A removed model was not validated for this save. Keep unfinished text
      // editable; if the server changed the table too, resolve it as a whole.
      if (!modelDraftEqual(oldEntity[wire], freshEntity[wire])) {
        const latest = server.details.engine[key];
        conflicts.push({ path, before: baseline[key].raw, local: draft.raw, server: latest.raw, replacement: latest });
      }
      return { invalid: true, value: undefined };
    }
  };
  const cognition = mergePromptTable('cognition', 'cognition');
  const promptOverrides = mergePromptTable('promptOverrides', 'prompt_overrides');
  result.details = { ...result.details, steerSources, engine: {
    ...result.details.engine,
    cognition: cognition.invalid ? local.details.engine.cognition
      : modelDraftEqual(cognition.value, freshEntity.cognition) ? server.details.engine.cognition
        : { ...promptTableDraft(cognition.value, cognitionDraft), rawActive: local.details.engine.cognition.rawActive },
    promptOverrides: promptOverrides.invalid ? local.details.engine.promptOverrides
      : modelDraftEqual(promptOverrides.value, freshEntity.prompt_overrides) ? server.details.engine.promptOverrides
        : { ...promptTableDraft(promptOverrides.value, promptOverridesDraft), rawActive: local.details.engine.promptOverrides.rawActive },
  } };
  const bodySaves: Record<string, string> = {};
  for (const [key, text] of Object.entries(local.details.bodySaves)) {
    const [scope, slot] = bodySlotForKey(key);
    const original = slotView(oldEntity.cognition_bodies, scope, slot);
    const latest = slotView(freshEntity.cognition_bodies, scope, slot);
    const branch = scope === 'shared' ? freshEntity.cognition : freshEntity.cognition?.[scope];
    if (isModelDraftRecord(branch) && isModelDraftRecord(branch[slot]) && branch[slot]['text'] === text) continue;
    bodySaves[key] = text;
    // Writing identity prose creates a custom branch. An explicit server-side
    // off must be resolved even if neither projection includes this slot.
    const branchTurnedOff = scope !== 'shared' && turnedOff(scope);
    if (branchTurnedOff || !modelDraftEqual(original, latest)) {
      conflicts.push({ path: ['details', 'bodySaves', key], before: initialSlotText(original), local: text,
        server: branchTurnedOff ? 'off' : initialSlotText(latest), replacement: undefined });
    }
  }
  return { form: { ...result, details: { ...result.details, bodySaves } }, conflicts };
}

export function chooseServerModelField(model: ModelForm, conflict: ModelDraftConflict): ModelForm {
  const value = 'replacement' in conflict ? conflict.replacement : conflict.server;
  const replace = (node: unknown, depth: number): unknown => {
    if (depth === conflict.path.length) return value;
    const key = conflict.path[depth]!;
    const record = isModelDraftRecord(node) ? node : {};
    const next = { ...record };
    if (depth === conflict.path.length - 1 && value === undefined) delete next[key];
    else next[key] = replace(record[key], depth + 1);
    return next;
  };
  const [section, group, key] = conflict.path;
  if (!('replacement' in conflict) && section === 'details' && group === 'engine' && (key === 'cognition' || key === 'promptOverrides')) {
    const table = model.details.engine[key];
    const raw = table.raw.trim() === '' ? undefined : JSON.parse(table.raw);
    const next = replace(raw, 3);
    const engine = key === 'cognition'
      ? { ...model.details.engine, cognition: { ...promptTableDraft(next, cognitionDraft), rawActive: table.rawActive } }
      : { ...model.details.engine, promptOverrides: { ...promptTableDraft(next, promptOverridesDraft), rawActive: table.rawActive } };
    return { ...model, details: { ...model.details, engine } };
  }
  return replace(model, 0) as ModelForm;
}
