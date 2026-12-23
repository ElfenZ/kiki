import { generationParametersPatchSchema, type GenerationParametersWire, type ModelEntity, type PatchModelRequest, type RecipeOptionValues } from '@kiki/protocol';
import type { I18nKey } from '@kiki/session-core/i18n';
import { ModelEngineFieldError, modelEngineDraft, modelEnginePatch } from './ModelEngineFields';
import { cognitionSlotPatchAtScope, initialSlotText, slotView, type CognitionSlot } from './modelCognitionBodies';
import type { EditScope } from './modelEditScope';
import { modelPromptsDraft, modelPromptsPatch } from './modelPromptsDraft';
import { modelSteerSourcesDraft, steerCadenceProblem, steerSourceDraft, steerSourcesPatch, STEER_SCOPES, STEER_SOURCES } from './modelSteerSourceDraft';
import { EMPTY_USAGE_BRANCH, USAGE_POSITIONS, usageBranchDraft, usageBranchProblem, usagePolicyPatch, type UsagePolicyDraft } from './mainUsagePolicyDraft';
import { guardDraftFromModelBehavior, guardDraftProblem, questionGuardModelPatch } from './questionGuardDraft';

export type ModelDetailTab = 'basic' | 'prompts' | 'recipe' | 'advanced';
export type RecipeBindingDraft = { reference?: string; options?: RecipeOptionValues };

export function activeModelRecipe(reference: string | null | undefined): string | undefined {
  return reference === 'off' ? undefined : reference ?? undefined;
}

export function recipeBindingDraft(entity: ModelEntity): RecipeBindingDraft {
  return { reference: entity.recipe, options: activeModelRecipe(entity.recipe) === undefined ? undefined : entity.recipe_options };
}

export function changeRecipeBinding(current: RecipeBindingDraft, reference: string | null): RecipeBindingDraft {
  return (reference ?? undefined) === activeModelRecipe(current.reference) ? current : { reference: reference ?? undefined };
}

export function recipeBindingPatch(draft: RecipeBindingDraft, baseline: RecipeBindingDraft): PatchModelRequest {
  if (draft.reference !== baseline.reference) return { recipe: draft.reference ?? null, recipe_options: draft.options ?? null };
  return modelDraftEqual(draft.options, baseline.options) ? {} : { recipe_options: draft.options ?? null };
}

export function isModelDraftRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function modelDraftEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => modelDraftEqual(item, right[index]));
  }
  if (!isModelDraftRecord(left) || !isModelDraftRecord(right)) return false;
  return Object.keys({ ...left, ...right }).every((key) => modelDraftEqual(left[key], right[key]));
}

export function modelDetailsDraft(entity: ModelEntity) {
  return {
    engine: modelEngineDraft(entity),
    prompts: modelPromptsDraft(entity),
    bodySaves: {} as Record<string, string>,
    steerSources: modelSteerSourcesDraft(entity),
    usage: Object.fromEntries(USAGE_POSITIONS.map((position) => [position, usageBranchDraft(entity, position)])) as UsagePolicyDraft,
    generation: entity.parameters ?? {},
    behavior: guardDraftFromModelBehavior(entity.behavior),
    recipe: recipeBindingDraft(entity),
  };
}

export type ModelDetailsDraft = ReturnType<typeof modelDetailsDraft>;

export class ModelDetailsError extends Error {
  constructor(readonly tab: ModelDetailTab, readonly field: string, readonly key: I18nKey, options?: ErrorOptions) {
    super(field, options);
  }
}

export function bodySlotForKey(key: string): [EditScope, CognitionSlot] {
  const [scope, slot] = key.split(':');
  return [scope as EditScope, slot as CognitionSlot];
}

export function editBodySlot(entity: ModelEntity, current: ModelDetailsDraft, scope: EditScope, slot: CognitionSlot, text: string) {
  const key = `${scope}:${slot}`;
  const bodySaves = { ...current.bodySaves };
  if (text === initialSlotText(slotView(entity.cognition_bodies, scope, slot))) delete bodySaves[key];
  else bodySaves[key] = text;
  return { ...current, bodySaves };
}

export function modelDetailsPatch(entity: ModelEntity, draft: ModelDetailsDraft, baseline: ModelDetailsDraft): PatchModelRequest {
  let engine: PatchModelRequest;
  try {
    engine = modelEnginePatch(draft.engine, baseline.engine);
  } catch (error) {
    if (error instanceof ModelEngineFieldError) {
      const tab = error.field === 'cognition' || error.field === 'promptOverrides' ? 'prompts' : 'advanced';
      throw new ModelDetailsError(tab, error.field, error.key === 'count' ? 'st.modelEngine.issueCount'
        : error.key === 'json' ? 'st.modelEngine.issueJson' : 'st.modelEngine.issueObject', { cause: error });
    }
    throw new ModelDetailsError('prompts', 'promptStructure', 'st.modelEngine.issueObject', { cause: error });
  }
  for (const position of USAGE_POSITIONS) {
    const problem = usageBranchProblem(draft.usage[position] ?? EMPTY_USAGE_BRANCH);
    if (problem !== undefined) throw new ModelDetailsError('advanced', `usage:${position}:${problem}`, 'st.usagePolicy.issueCount');
  }
  const guardProblem = guardDraftProblem(draft.behavior, () => '');
  if (guardProblem !== null) throw new ModelDetailsError('advanced', `guard:${guardProblem.field.wire}`, 'st.modelEditor.invalidField');
  for (const source of STEER_SOURCES) {
    for (const scope of STEER_SCOPES) {
      const entry = steerSourceDraft(draft.steerSources, scope, source);
      if (entry.mode === 'custom' && steerCadenceProblem(entry.custom.cadence.intervalSteps) !== undefined) {
        throw new ModelDetailsError('prompts', `steer:${scope}:${source}`, 'st.steerSource.cadenceCount');
      }
    }
  }
  const parameters: Record<string, GenerationParametersWire[keyof GenerationParametersWire] | null> = {};
  for (const key of ['thinking_effort', 'service_tier', 'max_completion_tokens', 'temperature', 'top_p'] as const) {
    if (!modelDraftEqual(draft.generation[key], baseline.generation[key])) parameters[key] = draft.generation[key] ?? null;
  }
  const checkedParameters = generationParametersPatchSchema.safeParse(parameters);
  if (!checkedParameters.success) {
    const field = checkedParameters.error.issues[0]?.path[0];
    throw new ModelDetailsError('advanced', `generation:${String(field)}`, 'st.modelEditor.invalidField');
  }
  const promptBase = {
    ...entity,
    cognition: engine.cognition === undefined ? entity.cognition : engine.cognition ?? undefined,
    prompt_overrides: engine.prompt_overrides === undefined ? entity.prompt_overrides : engine.prompt_overrides ?? undefined,
  };
  const prompts = modelPromptsPatch(promptBase, draft.prompts, baseline.prompts);
  const patch = {
    ...engine,
    ...usagePolicyPatch(draft.usage, baseline.usage),
    ...prompts,
    ...(Object.keys(parameters).length === 0 ? {} : { parameters: checkedParameters.data }),
    ...recipeBindingPatch(draft.recipe, baseline.recipe),
  };
  const behavior = questionGuardModelPatch(draft.behavior, baseline.behavior);
  if (behavior !== undefined) patch.behavior = behavior;
  const steerPatch = steerSourcesPatch(draft.steerSources, baseline.steerSources);
  if (steerPatch !== undefined) patch.steering_sources_patch = steerPatch;
  let cognition = prompts.cognition ?? promptBase.cognition;
  for (const [key, text] of Object.entries(draft.bodySaves)) {
    const [scope, slot] = bodySlotForKey(key);
    cognition = cognitionSlotPatchAtScope({ ...entity, cognition }, scope, slot, text).cognition;
  }
  if (Object.keys(draft.bodySaves).length > 0) patch.cognition = cognition;
  return patch;
}
