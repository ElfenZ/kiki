import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createKlient } from '@kiki/klient/http';
import { stringify } from 'smol-toml';
import { expect, it } from 'vitest';

import { startServer, type RunningServer } from '../src/start';
import { authedFetch } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

it('reads inherited Recipe options after local clears and masks the parent Recipe only with off', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kiki-recipe-inheritance-'));
  let server: RunningServer | undefined;
  try {
    const home = join(root, 'space');
    const spaceId = 'h-recipe-test';
    const pricingCache = join(home, 'model-pricing');
    await mkdir(pricingCache, { recursive: true });
    const pricingFile = 'model_prices_and_context_window.json';
    await copyFile(new URL(`../vendor/litellm/${pricingFile}`, import.meta.url), join(pricingCache, pricingFile));
    await writeFile(join(home, 'home.toml'), stringify({
      schema: 1, id: spaceId, name: 'Recipe test', base: root,
      inherit: { config: true, credentials: 'isolated' },
    }));
    const model = 'sample';
    const sourceA = './a.toml';
    const sourceB = './b.toml';
    const baseConfig = stringify({
      default_provider: 'example', default_model: model, recipes: { markets: [] },
      providers: { example: { type: 'openai', base_url: 'http://127.0.0.1:1/v1', api_key: 'EXAMPLE_TEST_KEY' } },
      models: { [model]: {
        provider: 'example', model, max_context_size: 32768, parameters: { temperature: 0.1 },
        recipe: sourceA, recipe_options: { research: true },
      } },
    });
    await writeFile(join(root, 'config.toml'), baseConfig);
    const homeConfig = join(home, 'config.toml');
    await writeFile(homeConfig, stringify({ search: { enabled: false } }));
    const missingHeading = [{ slot: 'common.system', section: 'Missing heading', action: 'remove' }];
    const manifest = (id: string, temperature: number, checkResearch = false) => stringify({
      schema_version: 1, id, name: id, version: '1.0.0',
      model: { parameters: { temperature } },
      prompts: { system: { text: '# Present heading\n\nRecipe prompt' } },
      options: {
        research: { name: 'Research', default: false, ...(checkResearch ? { patch: missingHeading } : {}) },
        'remove-missing': { name: 'Remove missing heading', default: false, patch: missingHeading },
      },
    });
    const constrained = './constrained.toml';
    await writeFile(join(root, sourceA), manifest('recipe-a', 0.6));
    await writeFile(join(home, sourceB), manifest('recipe-b', 0.4));
    await writeFile(join(home, constrained), manifest('recipe-constrained', 0.3, true));

    server = await startServer({ hostIdentity: TEST_HOST_IDENTITY, host: '127.0.0.1', port: 0, homeDir: home, logLevel: 'silent', runtimeManaged: false, env: { KIKI_DISABLE_LAN_PEER_LISTENERS: '1' } });
    const base = `http://127.0.0.1:${server.port}`;
    const client = createKlient({ endpoint: base, token: server.localOwnerToken });
    const models = client.global.kosong;
    const runningServer = server;
    async function modelOrigins() {
      const response = await authedFetch(runningServer, base, '/api/config');
      expect(response.status).toBe(200);
      const envelope = await response.json() as { code: number; data: { origins?: { models?: Record<string, string> } } };
      expect(envelope.code).toBe(0);
      return envelope.data.origins?.models;
    }

    const inherited = await models.readModel(model);
    expect(inherited).toMatchObject({
      recipe: sourceA, recipe_options: { research: true },
      recipe_model_binding: { option_values: { research: true, 'remove-missing': false } }, effective_parameters: { temperature: 0.6 },
    });
    expect(await modelOrigins()).toMatchObject({ 'sample.recipe': 'base', 'sample.recipeOptions.research': 'base' });

    const beforeInvalid = await readFile(homeConfig, 'utf8');
    await expect(models.updateModel(model, {
      recipe_options: { 'remove-missing': true }, base_revision: inherited.revision,
    })).rejects.toThrow("section 'Missing heading' matched 0 headings");
    await expect(models.updateModel(model, {
      recipe: sourceB, recipe_options: { 'remove-missing': true }, base_revision: inherited.revision,
    })).rejects.toThrow("section 'Missing heading' matched 0 headings");
    await expect(models.updateModel(model, {
      recipe: constrained, recipe_options: null, base_revision: inherited.revision,
    })).rejects.toThrow("Recipe option 'research' section 'Missing heading' matched 0 headings");
    expect(await models.readModel(model)).toEqual(inherited);
    expect(await readFile(homeConfig, 'utf8')).toBe(beforeInvalid);

    const switched = await models.updateModel(model, { recipe: sourceB, recipe_options: null, base_revision: inherited.revision });
    expect(await models.readModel(model)).toEqual(switched);
    expect(switched).toMatchObject({
      recipe: sourceB, recipe_options: { research: true }, effective_parameters: { temperature: 0.4 },
      recipe_model_binding: {
        options: expect.arrayContaining([expect.objectContaining({ id: 'research', default: false })]),
        option_values: { research: true, 'remove-missing': false },
      },
    });
    expect(await modelOrigins()).toMatchObject({ 'sample.recipe': 'home', 'sample.recipeOptions.research': 'base' });

    const empty = await models.updateModel(model, { recipe_options: {}, base_revision: switched.revision });
    expect(empty.recipe_model_binding?.option_values).toEqual({ research: true, 'remove-missing': false });
    const pinned = await models.updateModel(model, { recipe_options: { research: false }, base_revision: empty.revision });
    expect(await models.readModel(model)).toEqual(pinned);
    expect(pinned.recipe_options).toEqual({ research: false });
    expect(pinned.recipe_model_binding?.option_values).toEqual({ research: false, 'remove-missing': false });
    expect(await modelOrigins()).toMatchObject({ 'sample.recipe': 'home', 'sample.recipeOptions.research': 'home' });
    const space = await client.rest?.homes.detail(spaceId);
    expect(space?.inherit.config).toBe(true);
    expect(space?.groups.find((group) => group.domain === 'config')?.mode).toBe('follow');
    expect(space?.items.find((item) => item.id === 'config:models.sample.recipe')).toMatchObject({ stored: sourceB, effective: sourceB, main: sourceA });
    expect(space?.items.find((item) => item.id === 'config:models.sample.recipe_options.research')).toMatchObject({ stored: false, effective: false, main: true });

    const cleared = await models.updateModel(model, { recipe: null, recipe_options: null, base_revision: pinned.revision });
    expect(await models.readModel(model)).toEqual(cleared);
    expect(cleared.recipe).toBe(sourceA);
    expect(cleared.recipe_options).toEqual({ research: true });
    expect(cleared.recipe_model_binding?.option_values).toEqual({ research: true, 'remove-missing': false });
    expect(cleared.effective_parameters.temperature).toBe(0.6);
    expect(await modelOrigins()).toMatchObject({ 'sample.recipe': 'base', 'sample.recipeOptions.research': 'base' });

    const disabled = await models.updateModel(model, { recipe: 'off', recipe_options: null, base_revision: cleared.revision });
    expect(await models.readModel(model)).toEqual(disabled);
    expect(disabled.recipe).toBe('off');
    expect(disabled.recipe_options).toEqual({ research: true });
    expect(disabled.recipe_model_binding).toBeUndefined();
    expect(disabled.effective_parameters.temperature).toBe(0.1);
    expect(disabled.issues.some((issue) => issue.code === 'recipe-selected')).toBe(true);
    expect(await modelOrigins()).toMatchObject({ 'sample.recipe': 'home', 'sample.recipeOptions.research': 'base' });
    expect(await readFile(join(root, 'config.toml'), 'utf8')).toBe(baseConfig);
  } finally {
    await server?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
