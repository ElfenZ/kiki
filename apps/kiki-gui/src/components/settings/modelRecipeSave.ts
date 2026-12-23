import type { ModelEntity, PatchModelRequest, SpaceDetail } from '@kiki/protocol';
import { LocalizedError } from '@kiki/session-core/i18n';
import { recipeIsSelectable } from '../../lib/recipes';
import { spaceSettingsApi, spaceSettingsTargetOf, spaceSettingsTargetIsSpace } from '../../lib/spaceSettings';
import type { ConnectionValue } from '../../state/connection';
import { activeModelRecipe } from './modelDetailsDraft';

/** One preflight per save, sharing the space authority check across every changed binding. */
export function recipeWritesFor({ client, meta }: Pick<ConnectionValue, 'client' | 'meta'>) {
  const unknownSpace = () => new LocalizedError({ key: 'st.modelEditor.recipeSpaceUnknown' });
  const readSpace = async (): Promise<SpaceDetail | null> => {
    const target = spaceSettingsTargetOf(client, meta);
    if (target === null) throw unknownSpace();
    if (!spaceSettingsTargetIsSpace(target)) return null;
    try {
      const space = await spaceSettingsApi(target.client).detail(target.identity.homeId);
      if (space.id === target.identity.homeId) return space;
    } catch {
      throw unknownSpace();
    }
    throw unknownSpace();
  };
  let spaceRead: Promise<SpaceDetail | null> | undefined;
  const followsItem = (space: SpaceDetail | null, modelId: string, field: string): boolean => {
    if (space === null) return false;
    const group = space.groups.find(({ domain }) => domain === 'config');
    const item = space.items.find(({ id }) => id === `config:models.${modelId}.${field}`);
    const selection = item?.selection;
    if (selection?.mode === 'follow') return true;
    if (selection?.mode === 'fixed' && selection.reason !== 'migrated') {
      // A local value can make a followed item appear fixed/edited. Write an
      // explicit off or option default so clearing cannot reveal a parent value.
      if (selection.reason === 'edited' && item !== undefined && item.stored !== null && item.stored !== undefined) return true;
      return false;
    }
    // A migrated local value without its own selection still follows the group's
    // rule once that value is cleared.
    return group === undefined ? space.inherit.config : group.mode === 'follow';
  };

  return async (entity: ModelEntity, patch: PatchModelRequest): Promise<PatchModelRequest> => {
    if (patch.recipe === undefined && patch.recipe_options === undefined) return patch;
    if (patch.recipe === null) {
      const space = await (spaceRead ??= readSpace());
      return { ...patch, recipe: followsItem(space, entity.id, 'recipe') ? 'off' : null, recipe_options: null };
    }
    const recipe = activeModelRecipe(patch.recipe ?? entity.recipe);
    if (recipe === undefined) return patch;
    const replacing = patch.recipe !== undefined && patch.recipe !== entity.recipe;
    // The existing binding was resolved in the model's config scope. A
    // standalone package lookup cannot resolve that scope's relative paths.
    const binding = replacing ? undefined : entity.recipe_model_binding;
    let options = binding?.options;
    if (binding === undefined) {
      const detail = await client.getRecipe(recipe, patch.recipe_options ?? undefined);
      if (detail === undefined || detail === null) throw new LocalizedError({ key: 'st.recipe.dangling' });
      if (!recipeIsSelectable(detail.summary)) throw new LocalizedError({ key: 'st.recipe.unavailable' });
      options = detail.resolved.options;
    }
    const values = patch.recipe_options ?? {};
    const definitions = options ?? [];
    const known = new Set(definitions.map((option) => option.id));
    const unknown = Object.keys(values).filter((id) => !known.has(id)
      && (replacing || values[id] !== entity.recipe_options?.[id]));
    if (unknown.length > 0) throw new LocalizedError({ key: 'st.modelEditor.recipeInvalidOptions', params: { options: unknown.join(', ') } });
    const defaults = definitions.filter(({ id }) => values[id] === undefined && (replacing || entity.recipe_options?.[id] !== undefined));
    if (replacing || defaults.length > 0) {
      const space = await (spaceRead ??= readSpace());
      // A clear exposes a followed option's parent value. Pin the selected
      // package's default only for affected leaves that would inherit instead.
      const pins = defaults.filter(({ id }) => followsItem(space, entity.id, `recipe_options.${id}`));
      if (pins.length > 0) return { ...patch, recipe_options: { ...values,
        ...Object.fromEntries(pins.map(({ id, default: initial }) => [id, initial])) } };
    }
    return patch;
  };
}
