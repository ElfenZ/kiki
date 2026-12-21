import * as hostPath from 'node:path';
import { composeRecipeLayers } from '#/app/recipes/recipeOverlay';
import { isRecipeFileReference, resolveRecipeFileLocator } from '#/app/recipes/recipePrimitives';
import { resolveModelRecipeReference } from '#/app/recipes/recipeReferenceResolution';
import type { IRecipeService } from '#/app/recipes/recipes';
import type { IConfigService } from '#/app/config/config';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { IModelService } from '#/kosong/model/model';
import { Error2 } from '#/errors';
import { mergeRecipeOptions, modelPromptLayers, resolveModelProfileEntry } from '#/app/agentProfileCatalog/modelProfileOverlay';
import type { BoundProfile } from './boundProfile';
import { ProfileError, ProfileErrors } from './profile';

export async function resolveBindingRecipe(alias: string, profile: Omit<BoundProfile, 'endpoint'> | undefined, input: {
  models: IModelService;
  recipes?: IRecipeService;
  config: IConfigService;
  bootstrap: IBootstrapService;
  onError?: (message: string, details: Record<string, unknown>) => Promise<void>;
}): Promise<import('@kiki/protocol').ResolvedRecipe | undefined> {
  const { models, recipes, config, bootstrap, onError } = input;
  const model = models.get(alias);
  const resolveId = (profile?.executor ?? 'native') === 'native' ? (id: string) => models.resolveId(id) : (id: string) => id;
  const matchedRecipeOptions = profile === undefined
    ? undefined
    : mergeRecipeOptions(...modelPromptLayers(profile).map((layer) => resolveModelProfileEntry(layer.entries, alias, resolveId)?.recipeOptions));
  const modelOptions = mergeRecipeOptions(model?.recipeOptions, profile?.recipe === undefined ? profile?.recipeOptions : undefined, matchedRecipeOptions);
  const profileOptions = mergeRecipeOptions(profile?.recipeOptions, matchedRecipeOptions);
  const references = [{ surface: 'model' as const, id: model?.recipe, options: modelOptions }, { surface: 'profile' as const, id: profile?.recipe, options: profileOptions }].filter((entry) => entry.id !== undefined && entry.id !== 'off');
  if (references.length === 0) return undefined;
  const profileBase = profile?.sourcePath === undefined ? undefined : hostPath.dirname(profile.sourcePath);
  const layers: import('@kiki/protocol').RecipeResolvedLayer[] = [];
  for (const reference of references) {
    const raw = reference.id!;
    try {
      if (recipes === undefined) throw new ProfileError(ProfileErrors.codes.MODEL_CONFIG_INVALID, 'Recipe service is unavailable');
      const file = isRecipeFileReference(raw);
      const installation_id = file ? reference.surface === 'profile'
        ? resolveRecipeFileLocator(raw, profileBase) : resolveModelRecipeReference(raw, alias, config, bootstrap)
        : raw.trim().replace(/^installation:/u, '');
      layers.push({ surface: reference.surface, installation_id, resolved: await recipes.resolve(installation_id, undefined, reference.options) });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const details = { ...(error instanceof Error2 ? error.details : undefined), profile: profile?.name, profilePath: profile?.sourcePath, surface: reference.surface, reference: raw, model: alias, reason };
      const message = `Profile "${profile?.name ?? 'agent'}" could not apply ${reference.surface} Recipe "${raw}": ${reason}`;
      await onError?.(message, details);
      throw new Error2(error instanceof Error2 ? error.code : ProfileErrors.codes.MODEL_CONFIG_INVALID, message, { cause: error, details });
    }
  }
  return composeRecipeLayers(layers, model?.overrides);
}
