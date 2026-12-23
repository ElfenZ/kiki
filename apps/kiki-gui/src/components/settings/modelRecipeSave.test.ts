import { expect, it, vi } from 'vitest';
import type { ModelEntity, SpaceItem } from '@kiki/protocol';
import type { ConnectionValue } from '../../state/connection';
import { recipeWritesFor } from './modelRecipeSave';

const model = (id: string): ModelEntity => ({
  id, provider_id: 'fixture-provider', provider_source: 'provider', revision: 'model-rev', issues: [],
  effective_parameters: {}, parameter_sources: {}, recipe: 'current', recipe_options: { research: true },
});

function fixture(group: 'follow' | 'fixed', items: readonly Pick<SpaceItem, 'id' | 'selection' | 'stored'>[]) {
  const detail = vi.fn(async () => ({ id: 'h-recipe-test', inherit: { config: group === 'follow' }, groups: [{ domain: 'config', mode: group }], items }));
  const client = {
    klient: { rest: { homes: { detail } } },
    getRecipe: vi.fn(async () => ({ summary: { health: 'ready' }, resolved: { options: [{ id: 'research', default: false }] } })),
  };
  const connection = { client, meta: { server_id: 'fixture-server', current_space_id: 'h-recipe-test' } } as unknown as ConnectionValue;
  return { prepare: recipeWritesFor(connection), detail };
}

it.each([
  { group: 'fixed', selection: { mode: 'follow' } },
  { group: 'follow', selection: { mode: 'fixed', reason: 'frozen' } },
] as const)('applies exact model and option selections even when the group is $group', async ({ group, selection }) => {
  const { prepare, detail } = fixture(group, [
    { id: 'config:models.sample.recipe', selection, stored: null },
    { id: 'config:models.sample.recipe_options.research', selection, stored: null },
  ]);
  const changed = { recipe: 'next', recipe_options: null };
  const manual = { recipe: null, recipe_options: null };
  const pinned = { recipe: 'next', recipe_options: { research: false } };
  const masked = { recipe: 'off', recipe_options: null };
  expect(await prepare(model('sample'), changed)).toEqual(group === 'fixed' ? pinned : changed);
  expect(await prepare(model('sample'), manual)).toEqual(group === 'fixed' ? masked : manual);
  expect(await prepare(model('other'), changed)).toEqual(group === 'fixed' ? changed : pinned);
  expect(await prepare(model('other'), manual)).toEqual(group === 'fixed' ? manual : masked);
  expect(detail).toHaveBeenCalledExactlyOnceWith('h-recipe-test');
});

it('separates the binding selection from the option selection on the same model', async () => {
  const { prepare } = fixture('fixed', [
    { id: 'config:models.sample.recipe', selection: { mode: 'fixed', reason: 'frozen' }, stored: 'current' },
    { id: 'config:models.sample.recipe_options.research', selection: { mode: 'follow' }, stored: null },
  ]);
  expect(await prepare(model('sample'), { recipe: null, recipe_options: null })).toEqual({ recipe: null, recipe_options: null });
  expect(await prepare(model('sample'), { recipe: 'next', recipe_options: null })).toEqual({ recipe: 'next', recipe_options: { research: false } });
});

it('writes off and pins new defaults when local edits could mask a followed parent', async () => {
  const { prepare } = fixture('fixed', [
    { id: 'config:models.sample.recipe', selection: { mode: 'fixed', reason: 'edited' }, stored: 'local' },
    { id: 'config:models.sample.recipe_options.research', selection: { mode: 'fixed', reason: 'edited' }, stored: true },
  ]);
  expect(await prepare(model('sample'), { recipe: null, recipe_options: null }))
    .toEqual({ recipe: 'off', recipe_options: null });
  expect(await prepare(model('sample'), { recipe: 'next', recipe_options: null }))
    .toEqual({ recipe: 'next', recipe_options: { research: false } });
});
