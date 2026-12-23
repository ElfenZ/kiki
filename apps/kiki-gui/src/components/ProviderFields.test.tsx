// @vitest-environment jsdom

/**
 * Provider-form save regressions, exercised through the shared klient client:
 *
 *  - an unchanged colon id (`managed:kimi-code`) saves other fields — no
 *    create-time id pattern is applied to an existing entity;
 *  - the provider patch never carries a model list;
 *  - a model row is saved as its own entity, so hidden fields such as
 *    `max_output_size` and `adaptive_thinking` survive a display-name edit;
 *  - a local alias whose text says nothing about the remote model
 *    (`fast` → `vendor/model:v1`) keeps its identity;
 *  - the real OAuth-generated shape (`managed:kimi-code` with `kimi-code/...`
 *    aliases) round-trips without being rewritten.
 */

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModelCatalogItem, ProviderCatalogItem, RecipeDetail, RecipeSaveLocalInput } from '@kiki/protocol';
import { ApiError } from '@kiki/session-core/transport';
import type { OAuthMethodStatus } from '@kiki/klient';

import { I18nProvider } from '../i18n';
import { withPortalQueries } from '../test/portalQuery';
import { accountState, needsSignInAction } from './accountSignInState';
import { AccountConnectionPanel } from './AccountConnectionPanel';
import { NewProviderWizard, ProviderEditor } from './ProviderFields';
import { ConnectionsTab } from './settings/ProvidersSection';
import { SettingsCardMountContext } from './settings/SectionCard';
import { pickValue, selectText } from './settings/testControls';
import { RouterDirtyGuard } from './settings/testDirtyGuard';

const listDiscoveredModels = vi.fn(async () => ({ items: [] as Array<{ provider_id: string; fetched_at: number | null; attempted_at: number; models: Array<{ remote_id: string }> }> }));
const refreshProvider = vi.fn();
const discoverProviderDraft = vi.fn();
const getCatalogProvider = vi.fn();
const getProviderEntity = vi.fn();
const getModel = vi.fn();
const listRecipes = vi.fn();
const getRecipe = vi.fn();
const saveLocalRecipe = vi.fn();
const readSpace = vi.fn();
let recipeSpaceMeta: { server_id: string; current_space_id?: string };
const updateProvider = vi.fn();
const updateModel = vi.fn();
const createModel = vi.fn();
const deleteModel = vi.fn();
const deleteProviderEntity = vi.fn();
const createProvider = vi.fn();
const getConfig = vi.fn();
const listProviders = vi.fn();
const listModels = vi.fn();
const getAuth = vi.fn();
const getOAuthStatus = vi.fn();
const startOAuthLogin = vi.fn();
const cancelOAuthLogin = vi.fn(async () => ({ cancelled: true, status: 'cancelled' }));
const listOAuthMethods = vi.fn(async (): Promise<unknown[]> => []);
const probeOriginalOAuth = vi.fn(async (): Promise<unknown> => ({}));
const connectOriginalOAuth = vi.fn(async (_request?: Record<string, unknown>): Promise<unknown> => ({}));
const SIGNED_IN_KIMI = [
  { id: 'kimi-code', label: 'Kimi Code', provider: 'managed:kimi-code', protocol: 'openai', signed_in: true,
    account: { state: 'unknown' }, quota: { state: 'unknown' } },
];
const listProviderHealth = vi.fn(async (): Promise<{ items: unknown[] }> => ({ items: [] }));
const testProviderConnection = vi.fn();
const logoutOAuth = vi.fn(async () => ({ logged_out: true }));
const reportDirty = vi.fn();
const revealSecret = vi.fn();
const connectionClientOverride = vi.hoisted(() => ({ current: null as object | null, scopeId: null as string | null }));

// One client for the whole run, like the app's connection context: a fresh
// object per render would renew every callback that depends on it.
vi.mock('../state/connection', () => {
  let connection: ReturnType<typeof build>;
  const build = () => ({
    config: {},
    scopeId: 'scope-a',
    client: {
      klient: { rest: { homes: { detail: readSpace } } },
      listDiscoveredModels,
      refreshProvider,
      discoverProviderDraft,
      getCatalogProvider,
      getProviderEntity,
      getModel,
      listRecipes,
      getRecipe,
      saveLocalRecipe,
      updateProvider,
      updateModel,
      createModel,
      deleteModel,
      deleteProviderEntity,
      createProvider,
      getConfig,
      listProviders,
      listModels,
      getAuth,
      getOAuthStatus,
      startOAuthLogin,
      cancelOAuthLogin,
      listOAuthMethods,
      logoutOAuth,
      probeOriginalOAuth,
      connectOriginalOAuth,
      listProviderHealth,
      testProviderConnection,
      revealSecret,
    },
  });
  return { useConnection: () => {
    connection ??= build();
    return {
      ...connection,
      meta: recipeSpaceMeta,
      client: connectionClientOverride.current ?? connection.client,
      scopeId: connectionClientOverride.scopeId ?? connection.scopeId,
    };
  } };
});
vi.mock('../host', () => ({
  useHost: () => ({ kind: 'browser' }),
}));

const MANAGED_PROVIDER: ProviderCatalogItem = {
  id: 'managed:kimi-code',
  type: 'kimi',
  base_url: 'https://api.managed.example.test/v1',
  default_model: 'kimi-code/kimi-k2',
  has_api_key: false,
  status: 'connected',
  models: ['kimi-code/kimi-k2'],
};

const MANAGED_MODELS: ModelCatalogItem[] = [
  {
    id: 'kimi-code/kimi-k2',
    provider_id: 'managed:kimi-code',
    remote_id: 'kimi-k2',
    display_name: 'Kimi K2',
    max_context_size: 262144,
    capabilities: ['chat'],
    support_efforts: ['high'],
  },
];

const COLON_PROVIDER: ProviderCatalogItem = {
  id: 'edge:gateway',
  type: 'openai',
  base_url: 'https://edge.example.test/v1',
  default_model: 'fast',
  has_api_key: true,
  status: 'connected',
  models: ['fast'],
};

const FAST_MODELS: ModelCatalogItem[] = [
  {
    id: 'fast',
    provider_id: 'edge:gateway',
    remote_id: 'vendor/model:v1',
    display_name: 'Fast',
    max_context_size: 200000,
  },
];

const containers: HTMLDivElement[] = [];
const roots: Root[] = [];
const reactActEnvironment = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT: boolean;
};

beforeAll(() => {
  vi.stubGlobal('navigator', { language: 'en-US' });
  if (HTMLElement.prototype.scrollIntoView === undefined) HTMLElement.prototype.scrollIntoView = () => {};
  reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  connectionClientOverride.current = null;
  connectionClientOverride.scopeId = null;
  recipeSpaceMeta = { server_id: 'fixture-server', current_space_id: 'main' };
  readSpace.mockReset();
  listDiscoveredModels.mockReset().mockResolvedValue({ items: [] });
  listProviderHealth.mockReset().mockResolvedValue({ items: [] });
  testProviderConnection.mockReset();
  refreshProvider.mockReset();
  discoverProviderDraft.mockReset().mockResolvedValue([]);
  getCatalogProvider.mockReset().mockImplementation(async (id: string) => {
    if (id !== 'edge:gateway') throw new Error('catalog entry not found');
    return {
      id,
      name: 'Edge Gateway',
      wire_type: 'openai',
      guessed: false,
      needs_base_url: false,
      rejected: false,
      reject_reason: null,
      env_key: null,
      models: [
        {
          id: 'vendor/model:v2',
          name: 'Vendor Model V2',
          max_context_size: 1048576,
          capabilities: ['tool_use', 'thinking'],
          support_efforts: ['low', 'high'],
          reasoning: true,
        },
      ],
    };
  });
  getProviderEntity.mockReset().mockImplementation(async (id: string) => ({
    ...((await listProviders()).items.find((provider: ProviderCatalogItem) => provider.id === id) ?? COLON_PROVIDER),
    revision: 'provider-rev-1',
  }));
  getModel.mockReset().mockImplementation(async (id: string) => {
    const model = (await listModels()).items.find((candidate: ModelCatalogItem) => candidate.id === id)!;
    return { ...model, provider_source: 'provider', revision: `${id}-rev-1`, issues: [] };
  });
  listRecipes.mockReset().mockResolvedValue([]);
  getRecipe.mockReset();
  saveLocalRecipe.mockReset();
  updateProvider.mockReset().mockResolvedValue({ ...COLON_PROVIDER, revision: 'provider-rev-2' });
  updateModel.mockReset().mockImplementation(async (id: string) => ({
    ...(await getModel(id)),
    revision: `${id}-rev-2`,
  }));
  createModel.mockReset().mockResolvedValue({
    ...FAST_MODELS[0],
    id: 'edge:gateway/new-model',
    provider_source: 'provider',
    revision: 'new-model-rev-1',
    issues: [],
  });
  deleteModel.mockReset().mockResolvedValue(undefined);
  deleteProviderEntity.mockReset().mockResolvedValue(undefined);
  createProvider.mockReset().mockImplementation(async (body) => ({ ...body, revision: 'created-rev' }));
  getConfig.mockReset().mockResolvedValue({});
  listProviders.mockReset().mockResolvedValue({ items: [COLON_PROVIDER, MANAGED_PROVIDER] });
  listModels.mockReset().mockResolvedValue({ items: [...FAST_MODELS, ...MANAGED_MODELS] });
  getAuth.mockReset().mockResolvedValue({ ready: true, providers_count: 2 });
  getOAuthStatus.mockReset().mockResolvedValue(null);
  startOAuthLogin.mockReset().mockResolvedValue({
    flow_id: 'flow-1', provider: 'managed:openai-codex', status: 'pending',
    verification_uri: 'https://auth.example.test/device',
    verification_uri_complete: 'https://auth.example.test/device?code=WXYZ-1234',
    user_code: 'WXYZ-1234', expires_in: 900, interval: 5,
    expires_at: new Date(Date.now() + 900_000).toISOString(),
  });
  cancelOAuthLogin.mockClear();
  logoutOAuth.mockClear();
  probeOriginalOAuth.mockReset().mockResolvedValue({
    provider: 'openai-codex', home_dir: '/home/dev/.codex', storage_backend: 'file',
    state: 'ready', account: { state: 'known', id: 'dev@example.test' }, can_connect: true,
  });
  connectOriginalOAuth.mockReset().mockResolvedValue({
    provider: 'openai-codex', home_dir: '/home/dev/.codex', storage_backend: 'file',
    state: 'ready', account: { state: 'known', id: 'dev@example.test' }, can_connect: true,
  });
  reportDirty.mockClear();
  revealSecret.mockReset().mockResolvedValue({ source: 'kiki', value: 'sk-stored' });
});

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount();
  });
  for (const container of containers.splice(0)) container.remove();
});

afterAll(() => {
  reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
  vi.unstubAllGlobals();
});

async function renderSurface(children: ReactNode) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const root = createRoot(container);
  roots.push(root);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rerender = async (content: ReactNode) => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <QueryClientProvider client={client}>
            <I18nProvider>
              <RouterDirtyGuard reportDirty={reportDirty}>
                {content}
              </RouterDirtyGuard>
            </I18nProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      );
    });
  };
  await rerender(children);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  return { container: withPortalQueries(container), client, rerender };
}

async function renderEditor(
  provider: ProviderCatalogItem,
  models: readonly ModelCatalogItem[],
  managed: boolean,
  onSaved: () => Promise<void>,
): Promise<HTMLDivElement> {
  return (await renderSurface(
    <ProviderEditor provider={provider} models={models} managed={managed} onSaved={onSaved} />,
  )).container;
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** The provider key field; a stored key has to be opened for editing first. */
function keyInput(container: ParentNode): HTMLInputElement {
  return container.querySelector<HTMLInputElement>('[data-secret-field] input')!;
}
async function typeKey(container: ParentNode, value: string): Promise<void> {
  if (container instanceof HTMLElement) await openTab(container, 'connection');
  const edit = container.querySelector<HTMLButtonElement>('[data-secret-field] [data-secret-edit]');
  if (edit !== null) await act(async () => { edit.click(); });
  await act(async () => { setInputValue(keyInput(container), value); });
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const button = (text === 'Save' ? container.querySelector<HTMLButtonElement>('[data-provider-save]') : null) ?? [...container.querySelectorAll('button')].find(
    (candidate) => candidate.textContent === text,
  );
  if (button === undefined) throw new Error(`button not found: ${text}`);
  return button;
}

async function openTab(container: HTMLElement, tab: 'models' | 'connection' | 'advanced') {
  const trigger = container.querySelector<HTMLButtonElement>(`[data-provider-tab="${tab}"]`)!;
  await act(async () => { trigger.click(); });
}

async function selectOpenAiPreset(container: HTMLElement) {
  await act(async () => { container.querySelector<HTMLButtonElement>('[data-connection-source-choice="manual"]')!.click(); });
  await act(async () => { container.querySelector<HTMLButtonElement>('[data-provider-template="openai"]')!.click(); });
}

async function addManualModel(container: HTMLElement, id: string) {
  await openTab(container, 'models');
  const input = container.querySelector<HTMLInputElement>('[data-provider-model-panes] input[aria-label="Search models or enter an ID"]')!;
  await act(async () => { setInputValue(input, id); });
  await act(async () => { buttonByText(container, 'Add ID').click(); });
}

async function manageConnection(container: HTMLElement, id: string) {
  const button = container.querySelector<HTMLButtonElement>(`[data-provider-manage="${id}"]`)!;
  await act(async () => { button.focus(); button.click(); });
  return document.body.querySelector<HTMLElement>('[data-edit-connection-panel] [role="dialog"]')!;
}

describe('ProviderEditor save channel', () => {
  it('masks a stored key, reveals it on request, and only sends a changed key', async () => {
    const container = await renderEditor(COLON_PROVIDER, FAST_MODELS, false, async () => {});
    expect(keyInput(container).value).not.toContain('sk-stored');
    expect(container.textContent).toContain('Saved in Kiki');
    expect(revealSecret).not.toHaveBeenCalled();
    expect(buttonByText(container, 'Save').disabled).toBe(true);
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-secret-reveal]')!.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(revealSecret).toHaveBeenCalledWith({ kind: 'provider_api_key', provider_id: COLON_PROVIDER.id });
    expect(keyInput(container).value).toBe('sk-stored');

    const url = [...container.querySelectorAll('input')].find((input) => input.value === COLON_PROVIDER.base_url)!;
    await act(async () => { setInputValue(url, 'https://edge-2.example.test/v1'); });
    await act(async () => { buttonByText(container, 'Save').click(); });
    expect(updateProvider).toHaveBeenLastCalledWith(COLON_PROVIDER.id, {
      base_url: 'https://edge-2.example.test/v1', base_revision: 'provider-rev-1',
    });

    await typeKey(container, 'sk-new');
    await act(async () => { buttonByText(container, 'Save').click(); });
    expect(updateProvider).toHaveBeenLastCalledWith(COLON_PROVIDER.id, { api_key: 'sk-new', base_revision: 'provider-rev-2' });
    // After a save the field returns to the masked, stored state.
    expect(keyInput(container).value).not.toContain('sk-new');
  });

  it('updates the provider entity cache and revision for back-to-back field saves', async () => {
    updateProvider
      .mockImplementationOnce(async (_id: string, patch: Record<string, unknown>) => ({
        ...COLON_PROVIDER,
        base_url: patch['base_url'] as string,
        revision: 'provider-rev-2',
      }))
      .mockImplementationOnce(async (_id: string, patch: Record<string, unknown>) => ({
        ...COLON_PROVIDER,
        base_url: patch['base_url'] as string,
        revision: 'provider-rev-3',
      }));
    const { container, client } = await renderSurface(
      <ProviderEditor provider={COLON_PROVIDER} models={FAST_MODELS} onSaved={async () => {}} />,
    );
    const baseUrl = [...container.querySelectorAll('input')].find((input) => input.value === COLON_PROVIDER.base_url)!;

    await act(async () => { setInputValue(baseUrl, 'https://edge-2.example.test/v1'); });
    await act(async () => { buttonByText(container, 'Save').click(); });

    expect(client.getQueryData(['provider-entity', COLON_PROVIDER.id])).toMatchObject({
      base_url: 'https://edge-2.example.test/v1',
      revision: 'provider-rev-2',
    });
    const nextBaseUrl = [...container.querySelectorAll('input')].find((input) => input.value === 'https://edge-2.example.test/v1')!;
    await act(async () => { setInputValue(nextBaseUrl, 'https://edge-3.example.test/v1'); });
    await act(async () => { buttonByText(container, 'Save').click(); });

    expect(updateProvider).toHaveBeenNthCalledWith(2, COLON_PROVIDER.id, {
      base_url: 'https://edge-3.example.test/v1',
      base_revision: 'provider-rev-2',
    });
    expect(client.getQueryData(['provider-entity', COLON_PROVIDER.id])).toMatchObject({
      base_url: 'https://edge-3.example.test/v1',
      revision: 'provider-rev-3',
    });
  });

  it('shows an edited key as saved after the save, and reveals the new value', async () => {
    // Replacing one stored key with another leaves `has_api_key` and a
    // content-hashed revision unchanged; the field must still settle.
    updateProvider.mockResolvedValue({ ...COLON_PROVIDER, revision: 'provider-rev-1' });
    const container = await renderEditor(COLON_PROVIDER, FAST_MODELS, false, async () => {});
    await typeKey(container, 'sk-new');
    await act(async () => { buttonByText(container, 'Save').click(); });
    expect(updateProvider).toHaveBeenLastCalledWith(COLON_PROVIDER.id, { api_key: 'sk-new', base_revision: 'provider-rev-1' });

    const field = container.querySelector<HTMLElement>('[data-secret-field]')!;
    expect(field.dataset['secretMode']).toBe('keep');
    expect(field.dataset['secretSource']).toBe('kiki');
    expect(keyInput(container).readOnly).toBe(true);
    expect(keyInput(container).value).not.toBe('');
    expect(field.textContent).toContain('Saved in Kiki');
    expect(field.querySelector('[data-secret-edit]')).not.toBeNull();
    expect(buttonByText(container, 'Save').disabled).toBe(true);

    revealSecret.mockResolvedValue({ source: 'kiki', value: 'sk-new' });
    await act(async () => { field.querySelector<HTMLButtonElement>('[data-secret-reveal]')!.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(keyInput(container).value).toBe('sk-new');
  });

  it('shows a cleared key as not set after the save, with nothing to reveal', async () => {
    let provider = COLON_PROVIDER;
    const { container } = await renderSurface(<></>);
    const root = roots.at(-1)!;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const render = async () => {
      await act(async () => {
        root.render(
          <MemoryRouter>
            <QueryClientProvider client={client}>
              <I18nProvider>
                <RouterDirtyGuard reportDirty={reportDirty}>
                  <ProviderEditor provider={provider} models={FAST_MODELS} onSaved={onSaved} />
                </RouterDirtyGuard>
              </I18nProvider>
            </QueryClientProvider>
          </MemoryRouter>,
        );
      });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    };
    const onSaved = async () => {};
    await render();

    await act(async () => { container.querySelector<HTMLButtonElement>('[data-secret-clear]')!.click(); });
    updateProvider.mockResolvedValueOnce({ ...COLON_PROVIDER, has_api_key: false, revision: 'provider-rev-2' });
    await act(async () => { buttonByText(container, 'Save').click(); });
    expect(updateProvider).toHaveBeenLastCalledWith(COLON_PROVIDER.id, { api_key: '', base_revision: 'provider-rev-1' });
    // The mutation response and the list re-read both show the clear.
    provider = { ...provider, has_api_key: false };
    await render();

    const field = container.querySelector<HTMLElement>('[data-secret-field]')!;
    expect(field.dataset['secretSource']).toBe('none');
    expect(field.dataset['secretMode']).toBe('keep');
    expect(field.textContent).toContain('Not set');
    expect(keyInput(container).value).toBe('');
    expect(field.querySelector<HTMLButtonElement>('[data-secret-reveal]')!.disabled).toBe(true);
    expect(field.querySelector('[data-secret-edit]')).toBeNull();
    revealSecret.mockClear();
    await act(async () => { field.querySelector<HTMLButtonElement>('[data-secret-reveal]')!.click(); });
    expect(revealSecret).not.toHaveBeenCalled();
  });

  it('shows an environment key by name, reveals it, and saves a Kiki override', async () => {
    const envProvider: ProviderCatalogItem = { ...COLON_PROVIDER, has_api_key: true, api_key_env: 'OPENAI_API_KEY' };
    getProviderEntity.mockResolvedValue({ ...envProvider, revision: 'provider-rev-1' });
    revealSecret.mockResolvedValue({ source: 'environment', env_name: 'OPENAI_API_KEY', value: 'sk-from-env' });
    const container = await renderEditor(envProvider, FAST_MODELS, false, async () => {});
    expect(container.textContent).toContain('From environment variable OPENAI_API_KEY');
    expect(container.querySelector('[data-secret-clear]')).toBeNull();
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-secret-reveal]')!.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(keyInput(container).value).toBe('sk-from-env');
    await typeKey(container, 'sk-inline');
    expect(container.textContent).toContain('Saving stores this value in Kiki and uses it instead');
    await act(async () => { buttonByText(container, 'Save').click(); });
    expect(updateProvider).toHaveBeenCalledWith(envProvider.id, { api_key: 'sk-inline', base_revision: 'provider-rev-1' });
  });

  it('saves provider defaults as a scoped sparse patch and clears only the selected field', async () => {
    getProviderEntity.mockResolvedValue({ ...COLON_PROVIDER, revision: 'provider-rev-1', defaults: { temperature: 0, max_completion_tokens: 8192 } });
    const container = await renderEditor(COLON_PROVIDER, FAST_MODELS, false, async () => {});
    const editor = container.querySelector<HTMLElement>('[data-generation-editor="provider:edge:gateway"]')!;
    expect(editor.textContent).toContain('Default request parameters');
    // The provider defaults entrance keeps all five parameters; on a model row
    // three of them move to the identity section's usage fields.
    for (const label of ['Temperature mode', 'Top P mode', 'Max generated tokens mode', 'Thinking mode / effort mode', 'Service tier mode']) {
      expect(editor.querySelector(`button[aria-label="${label}"]`), label).not.toBeNull();
    }
    await pickValue(editor.querySelector('button[aria-label="Temperature mode"]')!, 'data-param-mode', 'inherit');
    await pickValue(editor.querySelector('button[aria-label="Max generated tokens mode"]')!, 'data-param-mode', 'custom');
    await act(async () => { [...editor.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Save parameters')!.click(); });
    expect(updateProvider).toHaveBeenCalledWith('edge:gateway', { base_revision: 'provider-rev-1', defaults: { temperature: null } });
    expect(updateModel).not.toHaveBeenCalled();
  });

  it.each(['connection first', 'parameters first'])('keeps both drafts and uses the acknowledged provider revision: %s', async (order) => {
    let revision = 1;
    let stored = { ...COLON_PROVIDER, revision: 'provider-rev-1', defaults: { temperature: 0 } };
    getProviderEntity.mockImplementation(async () => stored);
    updateProvider.mockImplementation(async (_id, patch) => {
      if (patch.base_revision !== stored.revision) throw new Error('revision conflict');
      stored = { ...stored, base_url: patch.base_url ?? stored.base_url, defaults: { ...stored.defaults, ...patch.defaults }, revision: `provider-rev-${++revision}` };
      return stored;
    });
    const { container, client } = await renderSurface(<ConnectionsTab />);
    const dialog = await manageConnection(container, COLON_PROVIDER.id);
    await openTab(dialog, 'advanced');
    const advanced = dialog.querySelector<HTMLElement>('[data-generation-editor="provider:edge:gateway"]')!;
    const temperature = advanced.querySelector<HTMLInputElement>('input[type="number"]')!;
    const address = dialog.querySelector<HTMLInputElement>('[data-provider-focus="baseUrl"]')!;
    await act(async () => { setInputValue(temperature, '0.4'); });
    await openTab(dialog, 'connection');
    await act(async () => { setInputValue(address, 'https://address.example.test/v1'); });
    const saveParameters = async () => {
      await openTab(dialog, 'advanced');
      expect(temperature.value).toBe('0.4');
      await act(async () => { buttonByText(advanced, 'Save parameters').click(); });
    };
    const saveConnection = async () => {
      await openTab(dialog, 'connection');
      expect(address.value).toBe('https://address.example.test/v1');
      await act(async () => { buttonByText(dialog, 'Save').click(); });
    };
    if (order === 'connection first') {
      await saveConnection();
      expect(dialog.isConnected).toBe(true);
      expect(dialog.querySelector('[data-provider-tab="advanced"] [data-provider-tab-dirty]')).not.toBeNull();
      await act(async () => {
        client.setQueryData(['provider-entity', COLON_PROVIDER.id], { ...stored, revision: 'unrelated-read' });
      });
      await saveParameters();
    } else {
      await saveParameters();
      expect(dialog.isConnected).toBe(true);
      await saveConnection();
    }
    const addressPatch = { base_url: 'https://address.example.test/v1' };
    const defaultsPatch = { defaults: { temperature: 0.4 } };
    const writes = order === 'connection first' ? [addressPatch, defaultsPatch] : [defaultsPatch, addressPatch];
    expect(updateProvider.mock.calls).toEqual(writes.map((patch, index) => [COLON_PROVIDER.id, { ...patch, base_revision: `provider-rev-${index + 1}` }]));
    expect(stored.defaults.temperature).toBe(0.4);
    expect(stored.base_url).toBe('https://address.example.test/v1');
  });

  it('blocks a same-turn bottom Save and dismissal during Save parameters, then writes using the new revision', async () => {
    const pending = Promise.withResolvers<void>();
    let stored = { ...COLON_PROVIDER, revision: 'provider-rev-1', defaults: { temperature: 0 } };
    getProviderEntity.mockImplementation(async () => stored);
    updateProvider.mockImplementation(async (_id, patch) => {
      if (patch.base_revision !== stored.revision) throw new Error('revision conflict');
      if (patch.defaults !== undefined) await pending.promise;
      stored = { ...stored, ...patch, revision: `provider-rev-${updateProvider.mock.calls.length + 1}` };
      return stored;
    });
    const { container } = await renderSurface(<ConnectionsTab />);
    const dialog = await manageConnection(container, COLON_PROVIDER.id);
    await openTab(dialog, 'connection');
    const address = dialog.querySelector<HTMLInputElement>('[data-provider-focus="baseUrl"]')!;
    await act(async () => { setInputValue(address, 'https://updated.example.test/v1'); });
    await openTab(dialog, 'advanced');
    const parameters = dialog.querySelector<HTMLElement>('[data-generation-editor]')!;
    await act(async () => { setInputValue(parameters.querySelector<HTMLInputElement>('input[type="number"]')!, '0.4'); });
    const saveProvider = buttonByText(dialog, 'Save');
    const close = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
    const cancel = buttonByText(dialog, 'Cancel');
    await act(async () => {
      buttonByText(parameters, 'Save parameters').click();
      saveProvider.click();
      cancel.click();
    });
    expect(updateProvider).toHaveBeenCalledExactlyOnceWith(COLON_PROVIDER.id, { base_revision: 'provider-rev-1', defaults: { temperature: 0.4 } });
    expect([saveProvider.disabled, close.disabled, cancel.disabled]).toEqual([true, true, true]);
    await act(async () => {
      close.click();
      cancel.click();
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(dialog.isConnected).toBe(true);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    await act(async () => { pending.resolve(); });
    expect(saveProvider.disabled).toBe(false);
    expect(cancel.disabled).toBe(false);
    await act(async () => { saveProvider.click(); });
    expect(updateProvider).toHaveBeenNthCalledWith(2, COLON_PROVIDER.id, { base_revision: 'provider-rev-2', base_url: 'https://updated.example.test/v1' });
  });

  it('saves details, sampling and billing in one write under the original revision', async () => {
    const pending = Promise.withResolvers<void>();
    let stored = { ...(await getModel('fast')), revision: 'fast-rev-1', parameters: { temperature: 0.2 }, pricing_model: '' };
    getModel.mockImplementation(async () => stored);
    updateModel.mockImplementation(async (_id, patch) => {
      await pending.promise;
      stored = { ...stored, ...patch, revision: 'fast-rev-2' };
      return stored;
    });
    const { container } = await renderSurface(<ConnectionsTab />);
    const dialog = await manageConnection(container, COLON_PROVIDER.id);
    await openSelectedModel(dialog, 'Fast');
    const detail = dialog.querySelector<HTMLElement>('[data-provider-model-detail-view="active"]')!;
    const name = [...detail.querySelectorAll<HTMLInputElement>('input')].find((input) => input.value === 'Fast')!;
    await act(async () => { setInputValue(name, 'Edited Fast'); });
    await act(async () => { detail.querySelector<HTMLButtonElement>('[data-provider-model-tab="advanced"]')!.click(); });
    const parameters = detail.querySelector<HTMLElement>('[data-generation-editor="model:fast"]')!;
    await act(async () => {
      setInputValue(parameters.querySelector<HTMLInputElement>('input[type="number"]')!, '0.6');
      setInputValue(detail.querySelector<HTMLInputElement>('[data-model-pricing-model="fast"] input')!, 'billing/fast');
    });
    expect(updateModel).not.toHaveBeenCalled();
    const save = buttonByText(dialog, 'Save');
    await act(async () => { save.click(); save.click(); buttonByText(dialog, 'Cancel').click(); });
    expect(updateModel.mock.calls).toEqual([['fast', {
      display_name: 'Edited Fast', pricing_model: 'billing/fast', parameters: { temperature: 0.6 }, base_revision: 'fast-rev-1',
    }]]);
    expect(save.disabled).toBe(true);
    expect(buttonByText(dialog, 'Cancel').disabled).toBe(true);
    await act(async () => { pending.resolve(); });
    expect(dialog.isConnected).toBe(false);
  });

  it('preserves a model draft through another alias, removal, an interrupted save, and undo at the same remote ID', async () => {
    const fast = FAST_MODELS[0]!;
    const alias = { ...fast, id: 'also-fast', display_name: 'Separate alias' };
    listModels.mockResolvedValue({ items: [fast, alias] });
    getModel.mockImplementation(async (id: string) => ({ ...(id === fast.id ? fast : alias), revision: `${id}-rev-1`, issues: [], parameters: { temperature: 0.2 } }));
    updateModel.mockRejectedValueOnce(new Error('Alias update stopped'));
    const { container } = await renderSurface(<ConnectionsTab />);
    const dialog = await manageConnection(container, COLON_PROVIDER.id);
    const openFast = async () => {
      await openSelectedModel(dialog, 'Fast');
      const detail = dialog.querySelector<HTMLElement>('[data-provider-model-detail-view="active"]')!;
      await act(async () => { detail.querySelector<HTMLButtonElement>('[data-provider-model-tab="advanced"]')!.click(); });
      return {
        temperature: detail.querySelector<HTMLInputElement>('[data-generation-editor="model:fast"] input[type="number"]')!,
        billing: detail.querySelector<HTMLInputElement>('[data-model-pricing-model="fast"] input')!,
      };
    };
    const first = await openFast();
    await act(async () => { setInputValue(first.temperature, '0.6'); setInputValue(first.billing, 'billing/fast'); });
    await openSelectedModel(dialog, 'Separate alias');
    const aliasDetail = dialog.querySelector<HTMLElement>('[data-provider-model-detail-view="active"]')!;
    await act(async () => { aliasDetail.querySelector<HTMLButtonElement>('[data-provider-model-tab="advanced"]')!.click(); });
    const aliasTemperature = aliasDetail.querySelector<HTMLInputElement>('[data-generation-editor] input[type="number"]')!;
    expect(aliasTemperature.value).toBe('0.2');
    await act(async () => { setInputValue(aliasTemperature, '0.4'); });
    await act(async () => { dialog.querySelector<HTMLButtonElement>('[data-provider-model-remove][aria-label="Remove Fast"]')!.click(); });
    await act(async () => { buttonByText(dialog, 'Save').click(); });
    const confirmation = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    await act(async () => { buttonByText(confirmation, 'Save').click(); });
    expect(updateModel).toHaveBeenCalledExactlyOnceWith(alias.id, { base_revision: 'also-fast-rev-1', parameters: { temperature: 0.4 } });
    expect(dialog.textContent).toContain('Stored values have been checked.');
    expect(deleteModel).not.toHaveBeenCalled();
    await act(async () => { buttonByText(dialog, 'Undo').click(); });
    const restored = await openFast();
    expect(restored.temperature.value).toBe('0.6');
    expect(restored.billing.value).toBe('billing/fast');
    await act(async () => { buttonByText(dialog, 'Save').click(); });
    expect(updateModel).toHaveBeenCalledWith('fast', {
      base_revision: 'fast-rev-1', parameters: { temperature: 0.6 }, pricing_model: 'billing/fast',
    });
    expect(deleteModel).not.toHaveBeenCalled();
  });

  it.each(['keep the model', 'reaffirm removal and undo'])('merges the pre-removal draft after a remote edit: %s', async (decision) => {
    const fast = FAST_MODELS[0]!;
    const other = { ...fast, id: 'other', display_name: 'Other model' };
    const entities = new Map([fast, other].map((row) => [row.id, { ...row, revision: `${row.id}-rev-1`, issues: [], parameters: { temperature: 0.2 } }]));
    listModels.mockResolvedValue({ items: [fast, other] });
    getModel.mockImplementation(async (id: string) => entities.get(id));
    updateModel.mockRejectedValueOnce(new Error('The other model write stopped'));
    updateModel.mockImplementation(async (id, { base_revision, ...patch }) => ({ ...entities.get(id), ...patch, revision: `${id}-saved` }));
    const editor = await renderEditor(COLON_PROVIDER, [fast, other], false, async () => {});
    const detail = () => editor.querySelector<HTMLElement>('[data-provider-model-detail-view="active"]')!;
    const click = async (selector: string, scope: ParentNode = editor) => { await act(async () => { scope.querySelector<HTMLButtonElement>(selector)!.click(); }); };
    await openSelectedModel(editor, 'Fast');
    const name = [...detail().querySelectorAll<HTMLInputElement>('input')].find((input) => input.value === 'Fast')!;
    const input = detail().querySelector<HTMLInputElement>('[data-provider-focus="modelInput"]')!;
    await act(async () => { setInputValue(name, 'My name'); setInputValue(input, '123456'); });
    await click('[data-provider-model-tab="advanced"]', detail());
    await act(async () => { setInputValue(detail().querySelector<HTMLInputElement>('[data-generation-editor] input[type="number"]')!, '0.6'); });
    await click('[data-provider-model-remove][aria-label="Remove My name"]');
    await openSelectedModel(editor, 'Other model');
    const otherName = [...detail().querySelectorAll<HTMLInputElement>('input')].find((input) => input.value === 'Other model')!;
    await act(async () => { setInputValue(otherName, 'Other draft'); });
    const original = entities.get('fast')!;
    entities.set('fast', { ...original, display_name: 'Server name', revision: 'fast-rev-2' });
    await click('[data-provider-save]');
    const confirmation = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    await act(async () => { buttonByText(confirmation, 'Save').click(); });
    expect(updateModel).toHaveBeenCalledExactlyOnceWith('other', { display_name: 'Other draft', base_revision: 'other-rev-1' });
    const removal = detail().querySelector<HTMLElement>('[data-model-conflict="remove"]')!;
    expect(removal).not.toBeNull();
    if (decision === 'keep the model') {
      await act(async () => { buttonByText(removal, 'Use server value').click(); });
    } else {
      await act(async () => { buttonByText(removal, 'Keep my change').click(); });
      expect(buttonByText(editor, 'Save').disabled).toBe(false);
      await act(async () => { buttonByText(editor, 'Undo').click(); });
    }
    const nameConflict = detail().querySelector<HTMLElement>('[data-model-conflict="fields.displayName"]')!;
    expect(nameConflict.textContent).toContain('My name');
    expect(nameConflict.textContent).toContain('Server name');
    expect(buttonByText(editor, 'Save').disabled).toBe(true);
    await act(async () => { buttonByText(nameConflict, 'Use server value').click(); });
    expect(detail().querySelector<HTMLInputElement>('[data-provider-focus="modelInput"]')?.value.replaceAll(',', '')).toBe('123456');
    await click('[data-provider-model-tab="advanced"]', detail());
    expect(detail().querySelector<HTMLInputElement>('[data-generation-editor] input[type="number"]')?.value).toBe('0.6');
    await click('[data-provider-save]');
    expect(updateModel).toHaveBeenCalledWith('fast', { max_input_size: 123456, parameters: { temperature: 0.6 }, base_revision: 'fast-rev-2' });
    expect(deleteModel).not.toHaveBeenCalled();
  });

  it('reviews a concurrent field change without re-sending it or dropping independent edits', async () => {
    const original = await getModel('fast');
    let stored = { ...original, revision: 'fast-rev-1', pricing_model: 'old-price', parameters: { temperature: 0.2, top_p: 0.8 } };
    getModel.mockImplementation(async () => stored);
    updateModel.mockImplementation(async (_id, patch) => {
      if (patch.base_revision !== stored.revision) throw Object.assign(new Error('model revision conflict'), { status: 409, code: 40941 });
      stored = { ...stored, ...patch, parameters: { ...stored.parameters, ...patch.parameters }, revision: 'fast-rev-3' };
      return stored;
    });
    const { container } = await renderSurface(<ConnectionsTab />);
    const dialog = await manageConnection(container, COLON_PROVIDER.id);
    await openSelectedModel(dialog, 'Fast');
    const detail = dialog.querySelector<HTMLElement>('[data-provider-model-detail-view="active"]')!;
    await act(async () => { detail.querySelector<HTMLButtonElement>('[data-provider-model-tab="advanced"]')!.click(); });
    await act(async () => {
      setInputValue(detail.querySelector<HTMLInputElement>('[data-generation-editor] input[type="number"]')!, '0.6');
      setInputValue(detail.querySelector<HTMLInputElement>('[data-model-pricing-model="fast"] input')!, 'my-price');
    });
    stored = { ...stored, revision: 'fast-rev-2', pricing_model: 'server-price', parameters: { ...stored.parameters, top_p: 0.9 } };
    await act(async () => { buttonByText(dialog, 'Save').click(); });
    const conflict = detail.querySelector<HTMLElement>('[data-model-conflict="fields.pricingModel"]')!;
    expect(conflict.textContent).toContain('old-price');
    expect(conflict.textContent).toContain('my-price');
    expect(conflict.textContent).toContain('server-price');
    expect(buttonByText(dialog, 'Save').disabled).toBe(true);
    expect(updateModel.mock.calls.map(([, patch]) => patch.base_revision)).toEqual(['fast-rev-1']);
    await act(async () => { buttonByText(conflict, 'Use server value').click(); });
    expect(updateModel).toHaveBeenCalledTimes(1);
    await act(async () => { buttonByText(dialog, 'Save').click(); });
    expect(updateModel).toHaveBeenLastCalledWith('fast', { base_revision: 'fast-rev-2', parameters: { temperature: 0.6 } });
    expect(stored.parameters).toEqual({ temperature: 0.6, top_p: 0.9 });
    expect(stored.pricing_model).toBe('server-price');
  });

  it.each(['Use server value', 'Keep my change'])('asks before re-enabling main prose or steering sources turned off by the server: %s', async (choice) => {
    const original = await getModel('fast');
    let stored = { ...original, revision: 'fast-rev-1', cognition: { steering: { text: 'Shared steering' } } };
    getModel.mockImplementation(async () => stored);
    updateModel.mockImplementation(async (_id, { base_revision, ...patch }) => {
      if (base_revision !== stored.revision) throw new ApiError({ code: 40941, msg: 'Model changed', data: null });
      stored = { ...stored, ...patch, revision: 'fast-rev-3' };
      return stored;
    });
    const editor = await renderEditor(COLON_PROVIDER, FAST_MODELS, false, async () => {});
    await openSelectedModel(editor, 'Fast');
    const detail = editor.querySelector<HTMLElement>('[data-provider-model-detail-view="active"]')!;
    const click = async (selector: string) => {
      await act(async () => { detail.querySelector<HTMLButtonElement>(selector)!.click(); });
    };
    await click('[data-provider-model-tab="prompts"]');
    await click('[data-model-scope-choice="main"]');
    const steering = detail.querySelector<HTMLTextAreaElement>('[data-prompt-body-editor="steering"]')!;
    await act(async () => { setInputValue(steering, 'Main draft'); });
    await click('[data-advanced="model-steer-fast"] > button');
    await click('[data-steer-source="cron"] [data-steer-mode="custom"]');
    const cron = detail.querySelector<HTMLTextAreaElement>('[data-steer-body-editor="cron"]')!;
    await act(async () => { setInputValue(cron, 'Cron draft'); });
    stored = { ...stored, revision: 'fast-rev-2', cognition: { ...stored.cognition, main: 'off' } };
    await act(async () => { buttonByText(editor, 'Save').click(); });
    const sourceConflict = detail.querySelector<HTMLElement>('[data-model-conflict="details.steerSources.main"]')!;
    expect(sourceConflict.textContent).toContain('Cron draft');
    expect(sourceConflict.textContent).toContain('off');
    expect(buttonByText(editor, 'Save').disabled).toBe(true);
    await act(async () => { buttonByText(sourceConflict, choice).click(); });
    const bodyConflict = detail.querySelector<HTMLElement>('[data-model-conflict="details.bodySaves.main:steering"]')!;
    expect(bodyConflict.textContent).toContain('off');
    expect(buttonByText(editor, 'Save').disabled).toBe(true);
    await act(async () => { buttonByText(bodyConflict, choice).click(); });
    expect(updateModel).toHaveBeenCalledTimes(1);
    if (choice === 'Use server value') {
      expect(buttonByText(editor, 'Save').disabled).toBe(true);
      expect(stored.cognition.main).toBe('off');
    } else {
      await act(async () => { buttonByText(editor, 'Save').click(); });
      expect(updateModel).toHaveBeenLastCalledWith('fast', { base_revision: 'fast-rev-2',
        cognition: { steering: { text: 'Shared steering' }, main: { steering: { text: 'Main draft' } } },
        steering_sources_patch: { main: { cron: { mode: 'custom', custom: { steering: { text: 'Cron draft' } } } } },
      });
    }
  });

  it('reads back an interrupted model write and does not replay either committed row', async () => {
    const first = FAST_MODELS[0]!;
    const second = { ...first, id: 'second', display_name: 'Second model' };
    listModels.mockResolvedValue({ items: [first, second] });
    const saved = new Map([first, second].map((model) => [model.id, { ...model, revision: `${model.id}-rev-1`, issues: [] }]));
    getModel.mockImplementation(async (id: string) => saved.get(id));
    updateModel.mockImplementation(async (id, { base_revision, ...patch }) => {
      const original = saved.get(id)!;
      expect(base_revision).toBe(original.revision);
      const stored = { ...original, ...patch, revision: `${id}-rev-2` };
      saved.set(id, stored);
      if (id === second.id) throw new TypeError('Response lost');
      return stored;
    });
    const editor = await renderEditor(COLON_PROVIDER, [first, second], false, async () => {});
    for (const model of [first, second]) {
      await openSelectedModel(editor, model.display_name!);
      const detail = editor.querySelector<HTMLElement>('[data-provider-model-detail-view="active"]')!;
      const name = [...detail.querySelectorAll<HTMLInputElement>('input')].find((input) => input.value === model.display_name)!;
      await act(async () => { setInputValue(name, `${model.display_name} saved`); });
    }
    await act(async () => { buttonByText(editor, 'Save').click(); });
    expect(updateModel.mock.calls.map(([id]) => id)).toEqual([first.id, second.id]);
    expect(editor.textContent).toContain('Stored values have been checked.');
    expect(buttonByText(editor, 'Save').disabled).toBe(true);
    expect([...saved.values()].map((model) => model.display_name)).toEqual(['Fast saved', 'Second model saved']);
  });

  it('previews a replacement package, stages new options, then detaches without changing manual prompts', async () => {
    const branches = { main: { fields: {} }, sub: { fields: {} }, independent: { fields: {} } };
    const packageDetail = (id: string, option: string) => ({
      summary: { installation_id: id, manifest_id: id, name: id, revision: `${id}-revision`, version: '1.0.0',
        source: { locator: `https://recipes.example.test/${id}` }, update_mode: 'pinned', health: 'ready' },
      resolved: { revision: `${id}-revision`, branches, options: [{ id: option, name: option, default: false }],
        model: {}, model_origins: {}, dependencies: [], origins: [] }, files: {}, history: [], editable: false, used_by: [],
    });
    const oldPackage = packageDetail('old-recipe', 'old-option');
    const newPackage = packageDetail('new-recipe', 'new-option');
    listRecipes.mockResolvedValue([oldPackage.summary, newPackage.summary]);
    getRecipe.mockImplementation(async (id: string) => id === 'old-recipe' ? oldPackage : newPackage);
    const original = await getModel('fast');
    const manual = { overlay: { text: 'Manual overlay' } };
    let stored = { ...original, cognition: manual, recipe: 'old-recipe', recipe_options: { 'old-option': true },
      recipe_model_binding: { options: oldPackage.resolved.options, option_values: { 'old-option': true } } };
    getModel.mockImplementation(async () => stored);
    updateModel.mockImplementation(async (id, patch) => {
      const packageInfo = patch.recipe === 'new-recipe' ? newPackage : undefined;
      stored = { ...stored, ...patch, id, recipe: patch.recipe ?? undefined, recipe_options: patch.recipe_options ?? undefined,
        revision: `fast-rev-${updateModel.mock.calls.length + 1}`,
        recipe_model_binding: packageInfo === undefined ? undefined : { options: packageInfo.resolved.options, option_values: patch.recipe_options } };
      return stored;
    });
    const editor = await renderEditor(COLON_PROVIDER, FAST_MODELS, false, async () => {});
    await openSelectedModel(editor, 'Fast');
    const click = async (selector: string) => {
      await vi.waitFor(() => expect(editor.querySelector(selector)).not.toBeNull());
      await act(async () => { editor.querySelector<HTMLButtonElement>(selector)!.click(); });
    };
    await click('[data-provider-model-tab="recipe"]');
    await vi.waitFor(() => expect(editor.querySelector('[data-recipe-bound-name]')?.textContent).toBe('old-recipe'));
    expect(editor.querySelector('[data-recipe-option-effective="old-option"]')?.textContent).toBe('Currently on');
    await click('[data-recipe-open-studio]');
    await click('[data-recipe-studio-row="new-recipe"]');
    await click('[data-recipe-apply="new-recipe"]');
    await vi.waitFor(() => expect(editor.querySelector('[data-recipe-option="new-option"]')).not.toBeNull());
    expect(editor.querySelector('[data-recipe-option="old-option"]')).toBeNull();
    expect(editor.querySelector('[data-recipe-state-bound]')?.getAttribute('data-recipe-state-bound')).toBe('draft');
    expect(editor.querySelector('[data-recipe-applied-binding]')?.textContent).toContain('old-recipe');
    await click('[data-recipe-option="new-option"] [role="switch"]');
    expect(updateModel).not.toHaveBeenCalled();
    await click('[data-provider-save]');
    expect(updateModel).toHaveBeenNthCalledWith(1, 'fast', { base_revision: 'fast-rev-1', recipe: 'new-recipe', recipe_options: { 'new-option': true } });
    expect(editor.querySelector('[data-recipe-state-bound]')?.getAttribute('data-recipe-state-bound')).toBe('applied');
    await click('[data-recipe-restore]');
    expect(updateModel).toHaveBeenCalledTimes(1);
    await click('[data-provider-save]');
    expect(updateModel).toHaveBeenNthCalledWith(2, 'fast', { base_revision: 'fast-rev-2', recipe: null, recipe_options: null });
    expect(stored.cognition).toEqual(manual);
    expect(editor.querySelector('[data-recipe-state-manual]')).not.toBeNull();
  });

  it('saves options of a config-relative Recipe against its existing binding', async () => {
    const original = await getModel('fast');
    let stored = { ...original, recipe: './focus/recipe.toml', recipe_options: { quiet: false },
      recipe_model_binding: { installation_id: './focus/recipe.toml', revision: 'pack-1', model: {}, model_origins: {},
        options: [{ id: 'quiet', name: 'Quiet', default: false }], option_values: { quiet: false } } };
    getModel.mockImplementation(async () => stored);
    getRecipe.mockRejectedValue(new Error('The relative recipe needs the model configuration directory.'));
    updateModel.mockImplementation(async (_id, { base_revision, ...patch }) => {
      stored = { ...stored, ...patch, recipe_model_binding: { ...stored.recipe_model_binding, option_values: patch.recipe_options }, revision: 'fast-rev-2' };
      return stored;
    });
    const editor = await renderEditor(COLON_PROVIDER, FAST_MODELS, false, async () => {});
    await openSelectedModel(editor, 'Fast');
    const detail = editor.querySelector<HTMLElement>('[data-provider-model-detail-view="active"]')!;
    await act(async () => { detail.querySelector<HTMLButtonElement>('[data-provider-model-tab="recipe"]')!.click(); });
    expect(detail.querySelector('[data-recipe-state-bound="applied"]')?.textContent).toContain('./focus/recipe.toml');
    expect(detail.querySelector('[data-recipe-state-dangling]')).toBeNull();
    await act(async () => { detail.querySelector<HTMLElement>('[data-recipe-option="quiet"] [role="switch"]')!.click(); });
    await act(async () => { buttonByText(editor, 'Save').click(); });
    expect(getRecipe).not.toHaveBeenCalled();
    expect(updateModel).toHaveBeenCalledExactlyOnceWith('fast', { base_revision: 'fast-rev-1', recipe_options: { quiet: true } });
    expect(stored.recipe).toBe('./focus/recipe.toml');
    expect(detail.querySelector('[data-recipe-option-effective="quiet"]')?.textContent).toBe('Currently on');
  });

  it('keeps each package editor on its own file revision and guards Back after switching models', async () => {
    const first = FAST_MODELS[0]!;
    const second = { ...first, id: 'other', display_name: 'Other model' };
    const installationId = 'shared-recipe';
    let stored: RecipeDetail = {
      summary: { installation_id: installationId, manifest_id: installationId, name: 'Shared recipe', version: '1.0.0',
        revision: 'package-v1', source: { locator: `installation:${installationId}` }, update_mode: 'pinned', health: 'ready' },
      resolved: { revision: 'package-v1', branches: { main: { fields: {} }, sub: { fields: {} }, independent: { fields: {} } },
        dependencies: [], origins: [], model: {}, model_origins: {} },
      files: {
        'recipe.toml': 'schema_version = 1\nid = "shared-recipe"\n\n[prompts]\nsystem = { file = "main.md" }\nsteering = { file = "steer.md" }\n',
        'main.md': 'Original system',
        'steer.md': 'Original steering',
      },
      history: [], editable: true, used_by: ['fast', 'other'],
    };
    listModels.mockResolvedValue({ items: [first, second] });
    listRecipes.mockImplementation(async () => [stored.summary]);
    getRecipe.mockImplementation(async () => stored);
    getModel.mockImplementation(async (id: string) => ({ ...(id === first.id ? first : second), revision: `${id}-rev-1`, issues: [], recipe: installationId }));
    saveLocalRecipe.mockImplementation(async ({ files, expected_revision }: RecipeSaveLocalInput) => {
      if (expected_revision !== stored.summary.revision) throw new ApiError({ code: 40001, msg: 'Recipe changed', data: null, details: { path: 'expected_revision' } });
      const revision = expected_revision === 'package-v1' ? 'package-v2' : 'package-v3';
      stored = { ...stored, summary: { ...stored.summary, revision }, resolved: { ...stored.resolved, revision }, files };
      return stored;
    });
    const { container, client } = await renderSurface(<ConnectionsTab />);
    const dialog = await manageConnection(container, COLON_PROVIDER.id);
    const detail = () => dialog.querySelector<HTMLElement>('[data-provider-model-detail-view="active"]')!;
    const click = async (selector: string) => {
      await vi.waitFor(() => expect(detail().querySelector(selector)).not.toBeNull());
      await act(async () => { detail().querySelector<HTMLButtonElement>(selector)!.click(); });
    };
    const openAuthor = async (name: string) => {
      await openSelectedModel(dialog, name);
      await click('[data-provider-model-tab="recipe"]');
      await click('[data-recipe-open-package]');
      await vi.waitFor(() => expect(detail().querySelector('[data-recipe-author]')).not.toBeNull());
    };
    const prose = (slot: 'system' | 'steering') => detail().querySelector<HTMLTextAreaElement>(`[data-recipe-prose-slot="${slot}"] textarea`)!;
    await openAuthor('Fast');
    await act(async () => { setInputValue(prose('system'), 'First model’s system draft'); });
    await openAuthor('Other model');
    await act(async () => { setInputValue(prose('steering'), 'Other model’s steering edit'); });
    await click('[data-recipe-save-package]');
    await vi.waitFor(() => expect(client.getQueryData<RecipeDetail>(['recipe', installationId])?.summary.revision).toBe('package-v2'));
    await openSelectedModel(dialog, 'Fast');
    expect(prose('system').value).toBe('First model’s system draft');
    await click('[data-recipe-author-back]');
    const confirmation = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(confirmation).not.toBeNull();
    await act(async () => { buttonByText(confirmation, 'Keep editing').click(); });
    await click('[data-recipe-save-package]');
    await vi.waitFor(() => expect(detail().querySelector('[data-recipe-author-conflict]')).not.toBeNull());
    expect(saveLocalRecipe.mock.calls.map(([input]) => input.expected_revision)).toEqual(['package-v1', 'package-v1']);
    expect(stored.files['steer.md']).toBe('Other model’s steering edit');
    await click('[data-recipe-conflict-reload]');
    await vi.waitFor(() => expect(prose('steering').value).toBe('Other model’s steering edit'));
    await click('[data-recipe-save-package]');
    await vi.waitFor(() => expect(stored.summary.revision).toBe('package-v3'));
    expect(saveLocalRecipe).toHaveBeenLastCalledWith({ installation_id: installationId, expected_revision: 'package-v2',
      files: expect.objectContaining({ 'main.md': 'First model’s system draft', 'steer.md': 'Other model’s steering edit' }) });
    expect(updateModel).not.toHaveBeenCalled();
  });

  it('pins followed Recipe defaults on replacement and restores manual when read-back reports a local edit', async () => {
    recipeSpaceMeta = { server_id: 'fixture-server', current_space_id: 'h-recipe-test' };
    const space = { id: 'h-recipe-test', inherit: { config: false }, groups: [{ domain: 'config', mode: 'fixed' }] };
    readSpace.mockResolvedValueOnce({ ...space, items: [
      { id: 'config:models.fast.recipe', origin: 'main', stored: null, main: 'previous', selection: { mode: 'follow' } },
      { id: 'config:models.fast.recipe_options.research', origin: 'main', stored: null, main: true, selection: { mode: 'follow' } },
      { id: 'config:models.fast.recipe_options.brief', origin: 'main', stored: null, main: false, selection: { mode: 'follow' } },
    ] }).mockResolvedValue({ ...space, items: [
      { id: 'config:models.fast.recipe', origin: 'home', stored: 'replacement', main: 'previous', selection: { mode: 'fixed', reason: 'edited' } },
      { id: 'config:models.fast.recipe_options.research', origin: 'home', stored: false, main: true, selection: { mode: 'fixed', reason: 'edited' } },
      { id: 'config:models.fast.recipe_options.brief', origin: 'home', stored: true, main: false, selection: { mode: 'fixed', reason: 'edited' } },
    ] });
    const oldOption = { id: 'research', name: 'Research', default: false };
    const definitions = [oldOption, { id: 'brief', name: 'Brief', default: true }];
    const previous: RecipeDetail['summary'] = { installation_id: 'previous', manifest_id: 'previous', name: 'Previous', version: '1.0.0', revision: 'previous-rev',
      source: { locator: 'installation:previous' }, update_mode: 'pinned', health: 'ready' };
    const replacement: RecipeDetail = {
      summary: { ...previous, installation_id: 'replacement', manifest_id: 'replacement', name: 'Replacement', revision: 'replacement-rev' },
      resolved: { revision: 'replacement-rev', options: definitions, model: {}, model_origins: {}, dependencies: [], origins: [],
        branches: { main: { fields: {} }, sub: { fields: {} }, independent: { fields: {} } } },
      files: {}, history: [], editable: false, used_by: [],
    };
    listRecipes.mockResolvedValue([previous, replacement.summary]);
    getRecipe.mockResolvedValue(replacement);
    const original = await getModel('fast');
    const selectionIssue = { code: 'recipe-selected', path: 'recipe', severity: 'info', message: 'Recipe selected' };
    let stored = { ...original, recipe: 'previous', recipe_options: { research: true, old: true }, issues: [selectionIssue],
      recipe_model_binding: { installation_id: 'previous', revision: 'previous-rev', model: {}, model_origins: {}, options: [oldOption], option_values: { research: true } } };
    getModel.mockImplementation(async () => stored);
    updateModel.mockImplementation(async (_id, { base_revision, ...patch }) => {
      expect(base_revision).toBe(stored.revision);
      stored = { ...stored, ...patch, revision: `fast-rev-${updateModel.mock.calls.length + 1}`,
        recipe_options: patch.recipe === 'off' ? { research: true, old: true } : { old: true, ...patch.recipe_options },
        recipe_model_binding: patch.recipe === 'off' ? undefined
          : { installation_id: 'replacement', revision: 'replacement-rev', model: {}, model_origins: {}, options: definitions, option_values: patch.recipe_options },
      };
      return stored;
    });
    const editor = await renderEditor(COLON_PROVIDER, FAST_MODELS, false, async () => {});
    await openSelectedModel(editor, 'Fast');
    const click = async (selector: string) => {
      await vi.waitFor(() => expect(editor.querySelector(selector)).not.toBeNull());
      await act(async () => { editor.querySelector<HTMLButtonElement>(selector)!.click(); });
    };
    await click('[data-provider-model-tab="recipe"]');
    await click('[data-recipe-open-studio]');
    await click('[data-recipe-studio-row="replacement"]');
    await click('[data-recipe-apply="replacement"]');
    await click('[data-provider-save]');
    expect(readSpace).toHaveBeenCalledExactlyOnceWith('h-recipe-test');
    expect(updateModel).toHaveBeenNthCalledWith(1, 'fast', {
      base_revision: 'fast-rev-1', recipe: 'replacement', recipe_options: { research: false, brief: true },
    });
    expect(editor.querySelector('[data-recipe-option-effective="research"]')?.textContent).toBe('Currently off');
    expect(editor.querySelector('[data-recipe-option="research"] [role="switch"]')?.getAttribute('aria-checked')).toBe('false');
    expect(editor.querySelector('[data-recipe-option="old"]')).toBeNull();
    await click('[data-recipe-restore]');
    await click('[data-provider-save]');
    expect(readSpace.mock.calls).toEqual([['h-recipe-test'], ['h-recipe-test']]);
    expect(updateModel).toHaveBeenNthCalledWith(2, 'fast', { base_revision: 'fast-rev-2', recipe: 'off', recipe_options: null });
    expect(editor.querySelector('[data-recipe-state-manual]')).not.toBeNull();
    expect(editor.querySelector('[data-model-recipe-issue], [data-recipe-options], [data-model-recipe-pending], [data-recipe-state-dangling]')).toBeNull();
    await click('[data-provider-model-tab="prompts"]');
    expect(editor.querySelector('[data-prompts-recipe-note]')).toBeNull();
  });

  it('keeps a pending Recipe removal without writing if space inheritance cannot be verified', async () => {
    recipeSpaceMeta = { server_id: 'fixture-server', current_space_id: 'h-recipe-test' };
    readSpace.mockRejectedValue(new ApiError({ code: 403, msg: 'Space detail is not readable', data: null }));
    const stored = { ...(await getModel('fast')), recipe: 'previous' };
    getModel.mockResolvedValue(stored);
    const editor = await renderEditor(COLON_PROVIDER, FAST_MODELS, false, async () => {});
    await openSelectedModel(editor, 'Fast');
    for (const selector of ['[data-provider-model-tab="recipe"]', '[data-recipe-restore]', '[data-provider-save]']) {
      await act(async () => { editor.querySelector<HTMLButtonElement>(selector)!.click(); });
    }
    expect(readSpace).toHaveBeenCalledExactlyOnceWith('h-recipe-test');
    expect(updateModel).not.toHaveBeenCalled();
    expect(editor.querySelector('[data-model-detail-error]')?.textContent).toContain('Could not verify how this space inherits model settings');
    expect(editor.querySelector('[data-model-recipe-pending]')).not.toBeNull();
  });

  it('unlocks Recipe after creating the model once, without a hidden binding write', async () => {
    createModel.mockImplementation(async (body) => ({ ...body, id: 'edge:gateway/new-model', revision: 'new-rev-1', issues: [] }));
    const editor = await renderEditor(COLON_PROVIDER, FAST_MODELS, false, async () => {});
    const search = editor.querySelector<HTMLInputElement>('[data-provider-model-search]')!;
    await act(async () => { setInputValue(search, 'new-model'); });
    await act(async () => { search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await act(async () => { editor.querySelector<HTMLButtonElement>('[data-provider-model-detail-view="active"] [data-provider-model-tab="recipe"]')!.click(); });
    expect(editor.textContent).toContain('Save the new model, then return here to choose a Recipe.');
    expect(editor.querySelector('[data-recipe-open-studio]')).toBeNull();
    await act(async () => { buttonByText(editor, 'Save').click(); });
    expect(createModel).toHaveBeenCalledTimes(1);
    expect(updateModel).not.toHaveBeenCalled();
    await act(async () => { editor.querySelector<HTMLButtonElement>('[data-provider-model-detail-view="active"] [data-provider-model-tab="recipe"]')!.click(); });
    expect(editor.querySelector('[data-recipe-open-studio]')).not.toBeNull();
  });

  it('serializes successive decision and extras saves without dropping either draft', async () => {
    const pending = Promise.withResolvers<void>();
    let stored = { ...COLON_PROVIDER, revision: 'provider-rev-1' };
    getProviderEntity.mockImplementation(async () => stored);
    updateProvider.mockImplementation(async (_id, patch) => {
      if (patch.base_revision !== stored.revision) throw new Error('revision conflict');
      if (patch.decision_capabilities !== undefined) await pending.promise;
      stored = { ...stored, ...patch, revision: `provider-rev-${updateProvider.mock.calls.length + 1}` };
      return stored;
    });
    const { container } = await renderSurface(<ConnectionsTab />);
    const dialog = await manageConnection(container, COLON_PROVIDER.id);
    await openTab(dialog, 'advanced');
    const decisions = dialog.querySelector<HTMLElement>('[data-provider-decision-capabilities]')!;
    const extras = dialog.querySelector<HTMLElement>('[data-provider-extras]')!;
    const toggle = decisions.querySelector<HTMLButtonElement>('[data-decision-capability="openai_decisions"] [role="switch"]')!;
    await act(async () => { toggle.click(); });
    await pickValue(extras.querySelector('[data-provider-model-source]')!, 'data-provider-model-source', 'static');
    const saveExtras = buttonByText(extras, 'Save');
    await act(async () => {
      buttonByText(decisions, 'Save decision settings').click();
      saveExtras.click();
    });
    expect(updateProvider).toHaveBeenCalledExactlyOnceWith(COLON_PROVIDER.id, {
      base_revision: 'provider-rev-1', decision_capabilities: { openai_decisions: { model: null, endpoint: null } },
    });
    expect(saveExtras.disabled).toBe(true);
    await act(async () => { pending.resolve(); });
    expect(saveExtras.disabled).toBe(false);
    await act(async () => { saveExtras.click(); });
    expect(updateProvider).toHaveBeenNthCalledWith(2, COLON_PROVIDER.id, { base_revision: 'provider-rev-2', model_source: 'static' });
  });

  it('keeps the decision switches as a separate draft even when the provider is saved first', async () => {
    let stored = { ...COLON_PROVIDER, revision: 'provider-rev-1' };
    getProviderEntity.mockImplementation(async () => stored);
    updateProvider.mockImplementation(async (_id, patch) => {
      if (patch.base_revision !== stored.revision) throw new Error('revision conflict');
      stored = { ...stored, ...patch, revision: `provider-rev-${updateProvider.mock.calls.length + 1}` };
      return stored;
    });
    const { container } = await renderSurface(<ConnectionsTab />);
    const dialog = await manageConnection(container, COLON_PROVIDER.id);
    await openTab(dialog, 'advanced');
    const decisions = dialog.querySelector<HTMLElement>('[data-provider-decision-capabilities]')!;
    const toggle = decisions.querySelector<HTMLButtonElement>('[data-decision-capability="openai_decisions"] [role="switch"]')!;
    await act(async () => { toggle.click(); });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(updateProvider).not.toHaveBeenCalled();
    await openTab(dialog, 'connection');
    const address = dialog.querySelector<HTMLInputElement>('[data-provider-focus="baseUrl"]')!;
    await act(async () => { setInputValue(address, 'https://decision.example.test/v1'); });
    await act(async () => { buttonByText(dialog, 'Save').click(); });
    expect(dialog.isConnected).toBe(true);
    expect(updateProvider).toHaveBeenCalledExactlyOnceWith(COLON_PROVIDER.id, {
      base_revision: 'provider-rev-1', base_url: 'https://decision.example.test/v1',
    });
    await openTab(dialog, 'advanced');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await act(async () => { buttonByText(decisions, 'Save decision settings').click(); });
    expect(updateProvider).toHaveBeenNthCalledWith(2, COLON_PROVIDER.id, {
      base_revision: 'provider-rev-2', decision_capabilities: { openai_decisions: { model: null, endpoint: null } },
    });
  });

  it('probes the draft address and protocol without putting the stored key on the wire', async () => {
    const container = await renderEditor(COLON_PROVIDER, FAST_MODELS, false, async () => {});
    const fetchModels = container.querySelector<HTMLButtonElement>('button[data-connection-test]')!;
    await act(async () => { fetchModels.click(); });
    expect(discoverProviderDraft).toHaveBeenLastCalledWith({
      providerId: COLON_PROVIDER.id, type: 'openai', baseUrl: COLON_PROVIDER.base_url, apiKey: '', clearApiKey: false,
    });
    const baseUrl = [...container.querySelectorAll('input')].find((input) => input.value === COLON_PROVIDER.base_url)!;
    await act(async () => { setInputValue(baseUrl, 'https://alternate.example.test/v1'); });
    await typeKey(container, 'sk-new');
    await act(async () => { fetchModels.click(); });
    expect(discoverProviderDraft).toHaveBeenLastCalledWith(expect.objectContaining({
      baseUrl: 'https://alternate.example.test/v1', apiKey: 'sk-new',
    }));
    expect(revealSecret).not.toHaveBeenCalled();
    expect(refreshProvider).not.toHaveBeenCalled();
    expect(updateProvider).not.toHaveBeenCalled();
  });

  it('clears a stored key in the field as a pending change that saves "" and can be undone', async () => {
    const container = await renderEditor(COLON_PROVIDER, FAST_MODELS, false, async () => {});
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-secret-clear]')!.click(); });
    expect(container.textContent).toContain('Will be removed when you save');
    expect(updateProvider).not.toHaveBeenCalled();
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-secret-undo]')!.click(); });
    expect(buttonByText(container, 'Save').disabled).toBe(true);

    await act(async () => { container.querySelector<HTMLButtonElement>('[data-secret-clear]')!.click(); });
    await act(async () => { buttonByText(container, 'Save').click(); });
    expect(updateProvider).toHaveBeenLastCalledWith(COLON_PROVIDER.id, {
      api_key: '', base_revision: 'provider-rev-1',
    });
  });

  it('does not advance a dirty draft revision after the catalog query refreshes', async () => {
    const { container, client } = await renderSurface(<ConnectionsTab />);
    const editor = await manageConnection(container, COLON_PROVIDER.id);
    const baseUrl = [...editor.querySelectorAll('input')].find((input) => input.value === COLON_PROVIDER.base_url)!;
    await act(async () => { setInputValue(baseUrl, 'https://draft.example.test/v1'); });
    const changed = { ...COLON_PROVIDER, base_url: 'https://elsewhere.example.test/v1', revision: 'provider-rev-2' };
    getProviderEntity.mockResolvedValue(changed);
    listProviders.mockResolvedValue({ items: [changed, MANAGED_PROVIDER] });
    await act(async () => { await client.invalidateQueries({ queryKey: ['providers'] }); });
    expect(baseUrl.value).toBe('https://draft.example.test/v1');
    await act(async () => { buttonByText(editor, 'Save').click(); });
    expect(updateProvider).toHaveBeenCalledWith(COLON_PROVIDER.id, {
      base_url: 'https://draft.example.test/v1', base_revision: 'provider-rev-1',
    });
  });

  it.each([401, 403, 500])('advances without a network request and can create by ID after fetch fails with HTTP %i', async (status) => {
    discoverProviderDraft.mockRejectedValueOnce(Object.assign(new Error(`Fetch failed (HTTP ${status}).`), { status }));
    const { container } = await renderSurface(<NewProviderWizard onSaved={async () => {}} />);
    await selectOpenAiPreset(container);
    await act(async () => { buttonByText(container, 'Next: choose models').click(); });
    expect(container.querySelector('[data-provider-tab="models"]')?.getAttribute('aria-selected')).toBe('true');
    expect(discoverProviderDraft).not.toHaveBeenCalled();
    expect(testProviderConnection).not.toHaveBeenCalled();
    expect(createProvider).not.toHaveBeenCalled();
    await act(async () => { container.querySelector<HTMLButtonElement>('button[data-connection-test]')!.click(); });
    const models = container.querySelector<HTMLElement>('[data-provider-panel="models"]')!;
    expect(models.textContent).toContain(`Fetch failed (HTTP ${status}).`);
    const checkKey = [...models.querySelectorAll('button')].find((button) => button.textContent === 'Check your key in API & keys');
    if (status === 500) expect(checkKey).toBeUndefined();
    else {
      await act(async () => { checkKey!.click(); });
      await vi.waitFor(() => expect(document.activeElement).toBe(keyInput(container)));
    }
    await addManualModel(container, 'first-model');
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-provider-default-model]')!.click(); });
    await act(async () => { buttonByText(container, 'Create provider').click(); });
    expect(createProvider).toHaveBeenCalledWith(expect.objectContaining({
      id: 'openai', default_model: 'first-model', models: [expect.objectContaining({ remote_id: 'first-model' })],
    }));
  });

  it('returns to Available and focuses Get models on Next after revisiting API & keys', async () => {
    const { container } = await renderSurface(<NewProviderWizard onSaved={async () => {}} />);
    await selectOpenAiPreset(container);
    const next = async () => { await act(async () => { buttonByText(container, 'Next: choose models').click(); }); };
    await next();
    await addManualModel(container, 'first');
    const available = buttonByText(container, 'Available');
    expect(buttonByText(container, 'Added').getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[data-provider-model-add] [aria-live="polite"]')?.textContent).toBe('1 selected / 1 total');
    await openTab(container, 'connection');
    await next();
    expect(available.getAttribute('aria-pressed')).toBe('true');
    const fetch = container.querySelector('[data-connection-test]');
    expect(fetch?.closest('section')?.classList.contains('hidden')).toBe(false);
    await vi.waitFor(() => expect(document.activeElement).toBe(fetch));
    expect(discoverProviderDraft).not.toHaveBeenCalled();
    expect(createProvider).not.toHaveBeenCalled();
  });

  it.each([false, true])('keeps the first added model as the default unless the star was explicitly cleared: %s', async (cleared) => {
    const { container } = await renderSurface(<NewProviderWizard onSaved={async () => {}} />);
    await selectOpenAiPreset(container);
    await act(async () => { buttonByText(container, 'Next: choose models').click(); });
    await addManualModel(container, 'z-first');
    await addManualModel(container, 'a-second');
    if (cleared) {
      const star = container.querySelector<HTMLButtonElement>('[data-provider-default-model]')!;
      await act(async () => { star.click(); });
      await act(async () => { star.click(); });
    }
    await act(async () => { buttonByText(container, 'Create provider').click(); });
    expect(createProvider).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      default_model: cleared ? undefined : 'z-first',
      models: [expect.objectContaining({ remote_id: 'z-first' }), expect.objectContaining({ remote_id: 'a-second' })],
    }));
  });

  it('creates a provider without any added models', async () => {
    const { container } = await renderSurface(<NewProviderWizard onSaved={async () => {}} />);
    await selectOpenAiPreset(container);
    await act(async () => { buttonByText(container, 'Next: choose models').click(); });
    await act(async () => { buttonByText(container, 'Create provider').click(); });
    expect(createProvider).toHaveBeenCalledWith(expect.objectContaining({ models: [] }));
  });

  it('returns to API & keys and focuses the missing URL or ID when Next is blocked', async () => {
    const { container } = await renderSurface(<NewProviderWizard onSaved={async () => {}} />);
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-connection-source-choice="manual"]')!.click(); });
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-provider-protocol="openai"]')!.click(); });
    const baseUrl = container.querySelector<HTMLInputElement>('#provider-field-base-url')!;
    const id = container.querySelector<HTMLInputElement>('#provider-field-id')!;
    await openTab(container, 'advanced');
    await act(async () => { buttonByText(container, 'Next: choose models').click(); });
    await vi.waitFor(() => expect(document.activeElement).toBe(baseUrl));
    expect(container.querySelector('[data-provider-tab="connection"] [data-provider-tab-error]')).not.toBeNull();
    expect(container.querySelector('#provider-field-base-url-issue')?.textContent).toBe('Fill in the Base URL first.');
    await act(async () => { setInputValue(baseUrl, 'https://api.example.test/v1'); });
    expect(container.querySelector('#provider-field-base-url-issue')).toBeNull();
    expect(id.value).toBe('example');
    await act(async () => { setInputValue(id, ''); });
    await act(async () => { buttonByText(container, 'Next: choose models').click(); });
    await vi.waitFor(() => expect(document.activeElement).toBe(id));
    expect(container.querySelector('#provider-field-id-issue')?.textContent).toBe('Enter a provider ID.');
    expect(createProvider).not.toHaveBeenCalled();
    expect(discoverProviderDraft).not.toHaveBeenCalled();
  });

  it('allows an unrelated key repair even with a dangling provider default', async () => {
    const provider = { ...COLON_PROVIDER, default_model: 'no-such-model' };
    getProviderEntity.mockResolvedValue({ ...provider, revision: 'provider-rev-1' });
    const container = await renderEditor(provider, FAST_MODELS, false, async () => {});
    await typeKey(container, 'sk-repair');
    await act(async () => { buttonByText(container, 'Save').click(); });
    expect(updateProvider).toHaveBeenCalledWith(COLON_PROVIDER.id, { api_key: 'sk-repair', base_revision: 'provider-rev-1' });
  });

  it('patches an unchanged managed:kimi-code id without any model list or id rewrite', async () => {
    const onSaved = vi.fn(async () => {});
    const container = await renderEditor(MANAGED_PROVIDER, MANAGED_MODELS, true, onSaved);

    // An account connection's address and protocol belong to the provider, so
    // the form offers neither: the fields that remain are the ones the person
    // actually owns.
    expect(container.querySelector('#provider-field-base-url')).toBeNull();
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(container.querySelector('#provider-field-id')).toBeNull();

    await openSelectedModel(container, 'Kimi K2');
    const star = container.querySelector<HTMLButtonElement>('[data-provider-default-model]')!;
    expect(star.getAttribute('aria-pressed')).toBe('true');
    await act(async () => { star.click(); });
    await act(async () => {
      buttonByText(container, 'Save').click();
    });

    expect(getProviderEntity).toHaveBeenCalledWith('managed:kimi-code');
    expect(updateProvider).toHaveBeenCalledTimes(1);
    const [providerId, patch] = updateProvider.mock.calls[0] as [string, Record<string, unknown>];
    expect(providerId).toBe('managed:kimi-code');
    expect(patch).toEqual({
      default_model: null,
      base_revision: 'provider-rev-1',
    });
    expect(patch).not.toHaveProperty('models');
    expect(patch).not.toHaveProperty('id');
    expect(patch).not.toHaveProperty('api_key');
    expect(patch).not.toHaveProperty('new_id');
    expect(updateModel).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('Saved provider managed:kimi-code.');
  });

  it('writes changes to a stored model through its revision and leaves its alias untouched', async () => {
    const { container } = await renderSurface(<ConnectionsTab />);
    const editor = await manageConnection(container, MANAGED_PROVIDER.id);
    await openSelectedModel(editor, 'Kimi K2');
    const name = [...editor.querySelectorAll<HTMLInputElement>('[data-provider-model-detail] input')]
      .find((input) => input.value === 'Kimi K2')!;
    await act(async () => { setInputValue(name, 'K2 (mine)'); });
    await act(async () => { buttonByText(editor, 'Save').click(); });
    expect(updateModel).toHaveBeenCalledExactlyOnceWith('kimi-code/kimi-k2', {
      display_name: 'K2 (mine)', base_revision: 'kimi-code/kimi-k2-rev-1',
    });
    expect(updateProvider).not.toHaveBeenCalled();
  });

  it('shows the authored model default rather than its catalog preview and discards unsaved edits', async () => {
    const model = { ...FAST_MODELS[0]!, capabilities: ['thinking'], support_efforts: ['low', 'high'], default_effort: 'high' };
    listModels.mockResolvedValue({ items: [model] });
    getConfig.mockResolvedValue({ thinking: { enabled: true, effort: 'high' } });
    getModel.mockResolvedValue({ ...model, default_effort: undefined, usage: { main: { thinking_effort: 'low' } },
      effective_parameters: {}, parameter_sources: {}, provider_source: 'provider', revision: 'rev', issues: [] });
    const { container } = await renderSurface(<ConnectionsTab />);
    let dialog = await manageConnection(container, COLON_PROVIDER.id);
    await openSelectedModel(dialog, 'Fast');
    expect(selectText(dialog.querySelector('[data-model-default-effort]')!)).toBe('Unspecified');
    expect(dialog.textContent).toContain('Can use the global default: High.');
    expect(dialog.textContent).toContain('Per-agent overrides: Main agent: Low.');
    expect(dialog.querySelector('[data-model-default-effort] [aria-invalid]')).toBeNull();
    await pickValue(dialog.querySelector('[data-model-default-effort]')!, '', 'low');
    expect(selectText(dialog.querySelector('[data-model-default-effort]')!)).toBe('Low');
    await act(async () => { buttonByText(dialog, 'Cancel').click(); });
    await act(async () => { buttonByText(document.body, 'Discard and leave').click(); });
    expect(updateModel).not.toHaveBeenCalled();
    dialog = await manageConnection(container, COLON_PROVIDER.id);
    await openSelectedModel(dialog, 'Fast');
    expect(selectText(dialog.querySelector('[data-model-default-effort]')!)).toBe('Unspecified');
  });

  it('keeps hand-picked effort through a specs refresh and validates a removed support level before clearing it', async () => {
    const model = { ...FAST_MODELS[0]!, capabilities: ['thinking'], support_efforts: ['low', 'high'], default_effort: 'high' };
    listModels.mockResolvedValue({ items: [model] });
    discoverProviderDraft.mockResolvedValue([{ remote_id: model.remote_id, support_efforts: ['high'], default_effort: 'high' }]);
    const container = await renderEditor(COLON_PROVIDER, [model], false, vi.fn());
    await openSelectedModel(container, 'Fast');
    const effort = () => container.querySelector('[data-model-default-effort]')!;
    await pickValue(effort(), '', 'low');
    const fetch = container.querySelector<HTMLButtonElement>('[data-connection-test]')!;
    await act(async () => { fetch.click(); });
    expect(discoverProviderDraft).toHaveBeenCalledTimes(1);
    expect(selectText(effort())).toBe('Low');
    const support = container.querySelector('[role="group"][aria-label="Model 1 efforts"]')!;
    const low = [...support.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Low')!;
    await act(async () => { low.click(); });
    const trigger = effort().querySelector('button')!;
    expect(trigger.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(trigger.getAttribute('aria-describedby')!)?.getAttribute('role')).toBe('alert');
    await act(async () => { buttonByText(container, 'Save').click(); });
    expect(updateModel).not.toHaveBeenCalled();
    await pickValue(effort(), '', '');
    expect(effort().querySelector('[aria-invalid]')).toBeNull();
    await act(async () => { buttonByText(container, 'Save').click(); });
    expect(updateModel).toHaveBeenCalledExactlyOnceWith('fast', { default_effort: null, support_efforts: ['high'], base_revision: 'fast-rev-1' });
  });

  it('confirms saved model removal and only deletes under its read revision', async () => {
    const { container } = await renderSurface(<ConnectionsTab />);
    const editor = await manageConnection(container, COLON_PROVIDER.id);
    const fast = [...editor.querySelectorAll<HTMLLabelElement>('[data-provider-model-results] label')].find((label) => label.textContent?.startsWith('Fast'))!;
    const checkbox = fast.control as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    await act(async () => { checkbox.click(); });
    expect(checkbox.checked).toBe(false);
    expect(editor.querySelector('[data-provider-model-removed="fast"]')?.textContent).toContain('Removed');
    expect(deleteModel).not.toHaveBeenCalled();
    await act(async () => { buttonByText(editor, 'Save').click(); });
    const confirmation = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(confirmation.textContent).toContain('Fast');
    expect(confirmation.textContent).toContain('Available in chats');
    expect(deleteModel).not.toHaveBeenCalled();
    await act(async () => { buttonByText(confirmation, 'Save').click(); });
    expect(deleteModel).toHaveBeenCalledExactlyOnceWith('fast', { baseRevision: 'fast-rev-1' });
  });

  it('re-reads after a partial save and retries only the work that did not land', async () => {
    const onSaved = vi.fn(async () => {});
    const concurrent = { ...COLON_PROVIDER, revision: 'provider-rev-2' };
    updateProvider.mockImplementationOnce(async () => {
      getProviderEntity.mockResolvedValue(concurrent);
      throw new Error('Provider changed since it was read.');
    }).mockResolvedValueOnce({ ...concurrent, revision: 'provider-rev-3' });
    createModel.mockImplementationOnce(async (body) => {
      const model = { ...body, id: 'edge:gateway/new-model', revision: 'new-model-rev-1' };
      listModels.mockResolvedValue({ items: [...FAST_MODELS, model] });
      return model;
    });
    const container = await renderEditor(COLON_PROVIDER, FAST_MODELS, false, onSaved);
    await addManualModel(container, 'new-model');
    const baseUrl = [...container.querySelectorAll('input')].find((input) => input.value === COLON_PROVIDER.base_url)!;
    await act(async () => { setInputValue(baseUrl, 'https://edge-2.example.test/v1'); });
    await act(async () => { buttonByText(container, 'Save').click(); });
    expect(createModel).toHaveBeenCalledTimes(1);
    expect(getModel).toHaveBeenCalledWith('edge:gateway/new-model');
    expect(container.textContent).toContain('Provider changed since it was read.');
    expect(baseUrl.value).toBe('https://edge-2.example.test/v1');
    await act(async () => { buttonByText(container, 'Save').click(); });
    expect(createModel).toHaveBeenCalledTimes(1);
    expect(updateProvider).toHaveBeenNthCalledWith(2, COLON_PROVIDER.id, {
      base_url: 'https://edge-2.example.test/v1', base_revision: 'provider-rev-2',
    });
    expect(container.textContent).toContain('Saved provider edge:gateway.');
  });

  it('retries an Astra ID replacement after conflict and clears the old input and output limits only after an explicit choice', async () => {
    const astra = { ...FAST_MODELS[0]!, remote_id: 'gpt-6.3-astra', display_name: 'Astra', max_context_size: 1050000,
      max_input_size: 922000, max_output_size: 128000, revision: 'astra-rev-1', issues: [] };
    listModels.mockResolvedValue({ items: [astra] });
    let stored = astra;
    getModel.mockImplementation(async () => stored);
    updateModel.mockImplementationOnce(async () => {
      stored = { ...stored, max_input_size: 900000, revision: 'astra-rev-2' };
      throw new Error('revision conflict');
    }).mockImplementationOnce(async (_id, patch) => ({
      ...stored, ...patch, max_input_size: undefined, max_output_size: undefined,
      max_context_size: patch.max_context_size ?? undefined, revision: 'astra-rev-3',
    }));
    const container = await renderEditor(COLON_PROVIDER, [astra], false, async () => {});
    await openSelectedModel(container, 'Astra');
    const model = container.querySelector<HTMLElement>('[data-provider-model-detail]')!;
    const remoteId = model.querySelector<HTMLInputElement>('input[id$="-remote"]')!;
    await act(async () => { setInputValue(remoteId, 'unlisted-example'); });
    await act(async () => { buttonByText(model, 'Apply new specifications').click(); });
    await act(async () => { buttonByText(container, 'Save').click(); });
    expect(updateModel).toHaveBeenNthCalledWith(1, astra.id, expect.objectContaining({
      remote_id: 'unlisted-example', max_input_size: null, max_output_size: null, base_revision: 'astra-rev-1',
    }));
    expect(container.textContent).toContain('Stored values have been checked.');
    expect(buttonByText(container, 'Save').disabled).toBe(true);
    const conflict = container.querySelector<HTMLElement>('[data-model-conflict="fields.maxInputSize"]')!;
    await act(async () => { buttonByText(conflict, 'Keep my change').click(); });
    await act(async () => { buttonByText(container, 'Save').click(); });
    expect(updateModel).toHaveBeenNthCalledWith(2, astra.id, expect.objectContaining({
      remote_id: 'unlisted-example', max_input_size: null, max_output_size: null, base_revision: 'astra-rev-2',
    }));
  });

  it('reconciles a lost create response without replaying it or losing the provider default', async () => {
    createModel.mockImplementationOnce(async (body) => {
      expect(body.capabilities).toBeUndefined();
      listModels.mockResolvedValue({ items: [...FAST_MODELS, {
        ...body, id: 'edge:gateway/new-model', capabilities: ['thinking', 'tool_use'], revision: 'created-rev',
      }] });
      throw new Error('response lost');
    });
    const container = await renderEditor(COLON_PROVIDER, FAST_MODELS, false, async () => {});
    await addManualModel(container, 'new-model');
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Collapse"]')!.click(); });
    await openSelectedModel(container, 'new-model');
    const caps = container.querySelector<HTMLElement>('[data-draft-model-capabilities]')!;
    for (const remove of [...caps.querySelectorAll<HTMLButtonElement>('button[aria-label^="Remove"]')]) {
      await act(async () => { remove.click(); });
    }
    const providerDefault = container.querySelector<HTMLButtonElement>('[data-provider-default-model]')!;
    await act(async () => { providerDefault.click(); });
    expect(providerDefault.getAttribute('aria-pressed')).toBe('true');
    await act(async () => { buttonByText(container, 'Save').click(); });
    expect(createModel).toHaveBeenCalledTimes(1);
    expect(updateProvider).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Stored values have been checked.');
    await act(async () => { buttonByText(container, 'Save').click(); });
    expect(createModel).toHaveBeenCalledTimes(1);
    expect(updateProvider).toHaveBeenCalledWith(COLON_PROVIDER.id, {
      default_model: 'edge:gateway/new-model', base_revision: 'provider-rev-1',
    });
  });

  it('probes only on request and saves the provider default ahead of the global fallback', async () => {
    discoverProviderDraft.mockResolvedValue([{ remote_id: 'remote-suggested', max_context_size: 123456,
      support_efforts: ['low', 'high'], default_effort: 'low' }]);
    getConfig.mockResolvedValue({ thinking: { enabled: true, effort: 'high' } });
    const container = await renderEditor(COLON_PROVIDER, FAST_MODELS, false, async () => {});
    expect(discoverProviderDraft).not.toHaveBeenCalled();
    const fetch = (container.querySelector<HTMLButtonElement>('button[data-connection-test]')!);
    await act(async () => { fetch.click(); });
    const choice = [...container.querySelectorAll('label')].find((item) => item.textContent === 'remote-suggested')!;
    await act(async () => { choice.querySelector('input')!.click(); });
    expect(createModel).not.toHaveBeenCalled();
    await act(async () => { buttonByText(container, 'Save').click(); });
    expect(createModel).toHaveBeenCalledWith(expect.objectContaining({ remote_id: 'remote-suggested', max_context_size: 123456,
      support_efforts: ['low', 'high'], default_effort: 'low' }));
  });

  it('keeps a cleared suggestion default through refresh and a new model ID', async () => {
    discoverProviderDraft.mockResolvedValue([
      { remote_id: 'example-first', support_efforts: ['low', 'high'], default_effort: 'low' },
      { remote_id: 'example-second', support_efforts: ['low', 'high'], default_effort: 'high' },
    ]);
    const container = await renderEditor(COLON_PROVIDER, FAST_MODELS, false, async () => {});
    const fetch = container.querySelector<HTMLButtonElement>('button[data-connection-test]')!;
    await act(async () => { fetch.click(); });
    const choice = [...container.querySelectorAll('label')].find((item) => item.textContent === 'example-first')!;
    await act(async () => { choice.querySelector('input')!.click(); });
    await openSelectedModel(container, 'example-first');
    const field = () => container.querySelector('[data-model-default-effort]')!;
    expect(selectText(field())).toBe('Low');
    await pickValue(field(), '', '');
    await act(async () => { fetch.click(); });
    const id = container.querySelector<HTMLInputElement>('[data-provider-focus="modelId"]')!;
    await act(async () => { setInputValue(id, 'example-second'); });
    await act(async () => { buttonByText(container, 'Use this ID').click(); });
    expect(selectText(field())).toBe('Unspecified');
    await act(async () => { buttonByText(container, 'Save').click(); });
    expect(createModel).toHaveBeenCalledWith(expect.objectContaining({ remote_id: 'example-second', default_effort: undefined }));
  });
});

async function openSelectedModel(container: HTMLElement, name: string) {
  const button = [...container.querySelectorAll<HTMLButtonElement>('[data-provider-model-panes] li button')]
    .find((item) => item.querySelector('[data-provider-model-row-name]')?.textContent?.startsWith(name))!;
  await act(async () => { button.click(); });
}

describe('Connections list', () => {
  const LOCAL_PROVIDER: ProviderCatalogItem = {
    id: 'ollama',
    type: 'openai',
    base_url: 'http://localhost:11434/v1',
    has_api_key: false,
    status: 'connected',
    models: [],
  };

  it('groups connections by how they are reached, not by vendor, and states health in words', async () => {
    listOAuthMethods.mockResolvedValue(SIGNED_IN_KIMI);
    listProviders.mockResolvedValue({ items: [COLON_PROVIDER, LOCAL_PROVIDER, { ...MANAGED_PROVIDER }] });
    const { container } = await renderSurface(<ConnectionsTab />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const rows = [...container.querySelectorAll<HTMLElement>('[data-connection-row]')];
    expect(rows.map((row) => [row.dataset['connectionRow'], row.dataset['connectionKind']])).toEqual([
      ['edge:gateway', 'api'],
      ['managed:kimi-code', 'account'],
      ['ollama', 'local'],
    ]);
    // The account row names the sign-in and its kind, never a wire protocol.
    expect(rows[1]!.textContent).toContain('Kimi Code');
    expect(rows.every((row) => row.querySelector('[data-provider-manage]') !== null)).toBe(true);
    expect(rows[2]!.textContent).toContain('ollama');
    expect(rows[0]!.querySelector('[data-connection-status]')!.textContent).toContain('Connected');
    expect(rows[0]!.textContent).not.toContain('key stored');
  });

  it('shows an error row with the last failure and a fix, and signs an account out from its row', async () => {
    listDiscoveredModels.mockResolvedValue({
      items: [{ provider_id: 'edge:gateway', fetched_at: null, attempted_at: 1, failure_reason: '401 Unauthorized', models: [] }],
    } as never);
    listOAuthMethods.mockResolvedValue(SIGNED_IN_KIMI);
    listProviders.mockResolvedValue({ items: [COLON_PROVIDER, MANAGED_PROVIDER] });
    const { container } = await renderSurface(<ConnectionsTab />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const errored = container.querySelector<HTMLDetailsElement>('[data-connection-row="edge:gateway"]')!;
    expect(errored.dataset['connectionHealth']).toBe('error');
    const edit = await manageConnection(container, 'edge:gateway');
    expect(edit.querySelector('[data-connection-error]')!.textContent).toContain('401 Unauthorized');
    await act(async () => { edit.querySelector<HTMLButtonElement>('button[aria-label=Close]')!.click(); });

    const account = await manageConnection(container, 'managed:kimi-code');
    await act(async () => { buttonByText(account, 'Sign out').click(); });
    expect(logoutOAuth).toHaveBeenCalledWith({ provider: 'kimi-code' });
  });

  it('uses the last connection test over the model fetch and tests again with one request at a time', async () => {
    listDiscoveredModels.mockResolvedValue({
      items: [{ provider_id: 'edge:gateway', fetched_at: null, attempted_at: 1, failure_reason: 'upstream said: secret body', models: [] }],
    } as never);
    listProviderHealth.mockResolvedValue({ items: [{
      provider_id: 'edge:gateway', model_id: 'fast', ok: false, checked_at: Date.now() - 60_000, duration_ms: 734,
      error_code: 'request_failed', http_status: 401, error: 'The test request failed (HTTP 401).',
    }] });
    let finish: (value: unknown) => void = () => {};
    testProviderConnection.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    listProviders.mockResolvedValue({ items: [COLON_PROVIDER] });
    const { container } = await renderSurface(<ConnectionsTab />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const row = await manageConnection(container, 'edge:gateway');
    await openTab(row, 'connection');
    const error = row.querySelector('[data-connection-error]')!;
    // Only the server's generic text, plus a fix keyed by the status.
    expect(error.textContent).toContain('The test request failed (HTTP 401).');
    expect(error.textContent).not.toContain('secret body');
    expect(error.textContent).toContain('The key was refused');
    expect(row.querySelector('[data-connection-last-test]')!.textContent).toContain('734ms');

    const button = row.querySelector<HTMLButtonElement>('[data-connection-test-button]')!;
    await act(async () => { button.click(); });
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('Testing');
    await act(async () => { button.click(); });
    expect(testProviderConnection).toHaveBeenCalledTimes(1);
    await act(async () => { finish({ provider_id: 'edge:gateway', model_id: 'fast', ok: true, checked_at: Date.now(), duration_ms: 212 }); });
    expect(container.querySelector('[data-connection-row="edge:gateway"]')?.getAttribute('data-connection-health')).toBe('ok');
    expect(row.querySelector('[data-connection-error]')).toBeNull();
    expect(row.querySelector('[data-connection-last-test="ok"]')!.textContent).toContain('Test passed');
  });

  it('shows the account and a percent or absolute quota, and nothing for an unknown quota', async () => {
    const codex: ProviderCatalogItem = { ...MANAGED_PROVIDER, id: 'managed:openai-codex', models: [] };
    const copilot: ProviderCatalogItem = { ...MANAGED_PROVIDER, id: 'managed:github-copilot', models: [] };
    listOAuthMethods.mockResolvedValue([
      { id: 'kimi-code', label: 'Kimi Code', provider: 'managed:kimi-code', protocol: 'openai', signed_in: true,
        account: { state: 'known', id: 'dev@example.test' }, quota: { state: 'known', label: 'Weekly limit', remaining: 38.4, unit: 'percent' } },
      { id: 'github-copilot', label: 'GitHub Copilot', provider: 'managed:github-copilot', protocol: 'openai', signed_in: true,
        account: { state: 'known', id: 'octo' }, quota: { state: 'known', label: 'Premium interactions', remaining: 1240, unit: 'count' } },
      { id: 'openai-codex', label: 'ChatGPT', provider: 'managed:openai-codex', protocol: 'openai_responses', signed_in: true,
        account: { state: 'known', id: 'user-1' }, quota: { state: 'unknown' } },
    ]);
    listProviders.mockResolvedValue({ items: [MANAGED_PROVIDER, copilot, codex] });
    const { container } = await renderSurface(<ConnectionsTab />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const kimi = await manageConnection(container, 'managed:kimi-code');
    expect(kimi.querySelector('[data-connection-account]')!.textContent).toBe('dev@example.test');
    expect(kimi.querySelector('[data-connection-quota="percent"]')!.textContent).toBe('Weekly limit: 38% left');
    await act(async () => { kimi.querySelector<HTMLButtonElement>('button[aria-label=Close]')!.click(); });
    const copilotDialog = await manageConnection(container, 'managed:github-copilot');
    expect(copilotDialog.querySelector('[data-connection-quota="count"]')!.textContent).toBe('Premium interactions: 1,240 left');
    await act(async () => { copilotDialog.querySelector<HTMLButtonElement>('button[aria-label=Close]')!.click(); });
    const codexDialog = await manageConnection(container, 'managed:openai-codex');
    expect(codexDialog.querySelector('[data-connection-quota]')).toBeNull();
  });

  it('uses roving tab focus, keeps panels mounted, and marks the draft’s own tab', async () => {
    const container = await renderEditor(COLON_PROVIDER, FAST_MODELS, false, async () => {});
    const tab = (name: string) => container.querySelector<HTMLButtonElement>(`[data-provider-tab="${name}"]`)!;
    const key = async (eventKey: string) => act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: eventKey, bubbles: true }));
    });
    tab('models').focus();
    await key('ArrowRight');
    expect(document.activeElement).toBe(tab('connection'));
    expect(tab('models').tabIndex).toBe(-1);
    const baseUrl = container.querySelector<HTMLInputElement>('[data-provider-focus="baseUrl"]')!;
    await act(async () => { setInputValue(baseUrl, 'https://updated.example.test'); });
    expect(tab('connection').querySelector('[data-provider-tab-dirty]')).not.toBeNull();
    expect(tab('models').querySelector('[data-provider-tab-dirty]')).toBeNull();
    await key('End');
    expect(document.activeElement).toBe(tab('advanced'));
    const advanced = container.querySelector<HTMLElement>('[data-provider-panel="advanced"]')!;
    expect(advanced.hidden).toBe(false);
    expect(advanced.querySelector('[data-request-identity-choice]')?.closest('[hidden]')).toBeNull();
    expect(advanced.querySelector('[data-image-accepted-mode]')?.closest('[hidden]')).toBeNull();
    await key('ArrowRight');
    expect(document.activeElement).toBe(tab('models'));
    expect(advanced.hidden).toBe(true);
    expect(baseUrl.closest('[hidden]')).not.toBeNull();
    await key('ArrowRight');
    expect(container.querySelector('[data-provider-focus="baseUrl"]')).toBe(baseUrl);
    expect(baseUrl.value).toBe('https://updated.example.test');
  });

  it('opens the model’s Advanced tab and focuses the invalid request identity on save', async () => {
    const container = await renderEditor(COLON_PROVIDER, FAST_MODELS, false, async () => {});
    await openSelectedModel(container, 'Fast');
    const advanced = container.querySelector<HTMLButtonElement>('[data-provider-model-tab="advanced"]')!;
    const basic = container.querySelector<HTMLButtonElement>('[data-provider-model-tab="basic"]')!;
    await act(async () => { advanced.click(); });
    const detail = container.querySelector('[data-provider-model-detail]')!;
    await pickValue(detail.querySelector('[data-request-identity-choice]')!, 'data-request-identity-choice', 'custom_overrides');
    const invalid = detail.querySelector<HTMLTextAreaElement>('[data-request-identity-overrides]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(invalid, '[1]');
      invalid.dispatchEvent(new Event('input', { bubbles: true }));
      basic.click();
    });
    await openTab(container, 'connection');
    await act(async () => { buttonByText(container, 'Save').click(); });
    await vi.waitFor(() => expect(document.activeElement).toBe(invalid));
    expect(advanced.getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('[data-provider-tab="models"] [data-provider-tab-error]')).not.toBeNull();
    expect(updateModel).not.toHaveBeenCalled();
  });

  it('offers one add entry — three first-run lanes — directly inline over an empty list without a dashed empty box', async () => {
    listProviders.mockResolvedValue({ items: [] });
    listOAuthMethods.mockResolvedValue([
      { id: 'kimi-code', label: 'Kimi Code', provider: 'managed:kimi-code', protocol: 'openai', signed_in: true,
        account: { state: 'unknown' }, quota: { state: 'unknown' } },
      { id: 'openai-codex', label: 'ChatGPT', provider: 'managed:openai-codex', protocol: 'openai_responses', signed_in: false,
        account: { state: 'unknown' }, quota: { state: 'unknown' } },
    ]);
    const { container } = await renderSurface(<ConnectionsTab />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(container.querySelector('[data-connections-empty]')).toBeNull();

    const card = container.querySelector<HTMLElement>('[data-first-run-card="lanes"]')!;
    expect(card).not.toBeNull();
    expect([...card.querySelectorAll<HTMLElement>('[data-first-run-lane]')].map((lane) => lane.dataset['firstRunLane']))
      .toEqual(['account', 'key', 'local']);

    // Opening the key lane shows the directory picker, and "Another service or a custom address" opens the full form in place.
    await act(async () => { card.querySelector<HTMLButtonElement>('[data-first-run-lane="key"]')!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(container.querySelector('[data-first-run-key]')).not.toBeNull();
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-first-run-switch]')!.click(); });

    // Signing in is the account lane, offering every unconfigured method.
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-first-run-lane="account"]')!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const methods = [...container.querySelectorAll<HTMLElement>('[data-oauth-method]')];
    expect(methods.map((row) => row.getAttribute('data-oauth-method'))).toEqual(['kimi-code', 'openai-codex']);
    expect(methods[1]!.querySelector('[data-account-sign-in-button]')).not.toBeNull();

    // Switching to key lane and pressing "Add it in Settings" opens the full NewProviderWizard inside the same add flow.
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-first-run-switch]')!.click(); });
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-first-run-lane="key"]')!.click(); });
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-first-run-key-elsewhere]')!.click(); });
    const picker = container.querySelector<HTMLElement>('[data-connection-method-picker]')!;
    expect(picker).not.toBeNull();
  });

  it('offers no sign-in for an account the list already has, and leaves that row to recover it', async () => {
    listOAuthMethods.mockResolvedValue([
      { id: 'kimi-code', label: 'Kimi Code', provider: 'managed:kimi-code', protocol: 'openai', signed_in: true,
        connection_state: 'ready', account: { state: 'unknown' }, quota: { state: 'unknown' } },
      { id: 'grok-build', label: 'Grok Build', provider: 'managed:grok-build', protocol: 'openai', signed_in: true,
        connection_state: 'reconnect_required', account: { state: 'known', id: 'team@example.test' }, quota: { state: 'unknown' } },
      { id: 'openai-codex', label: 'ChatGPT', provider: 'managed:openai-codex', protocol: 'openai_responses', signed_in: false,
        account: { state: 'unknown' }, quota: { state: 'unknown' } },
    ]);
    // Both accounts exist as connections, one of them with a spent credential.
    listProviders.mockResolvedValue({ items: [
      { ...MANAGED_PROVIDER, id: 'managed:kimi-code' },
      { ...MANAGED_PROVIDER, id: 'managed:grok-build', status: 'unconfigured', models: [] },
    ] });
    const { container } = await renderSurface(<ConnectionsTab />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    await act(async () => { container.querySelector<HTMLButtonElement>('[data-add-connection]')!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const panel = document.querySelector<HTMLElement>('[data-add-connection-panel]');
    expect(panel, 'the add flow opened').not.toBeNull();
    await act(async () => { panel!.querySelector<HTMLButtonElement>('[data-first-run-lane="account"]')!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    // The filter is the configured provider id, not the credential: a spent
    // Grok token still has a connection, and that row is where it is recovered.
    const offered = [...panel!.querySelectorAll('[data-oauth-method]')].map((row) => row.getAttribute('data-oauth-method'));
    expect(offered).toEqual(['openai-codex']);
    // And both connections are still on the list, Grok among them.
    expect([...container.querySelectorAll('[data-connection-row]')].map((row) => row.getAttribute('data-connection-row')))
      .toEqual(expect.arrayContaining(['managed:kimi-code', 'managed:grok-build']));
  });
  });

  it('keeps an account in one row: its state, its account and the way back in', async () => {
    const codex: ProviderCatalogItem = { ...MANAGED_PROVIDER, id: 'managed:openai-codex', status: 'unconfigured', models: [] };
    listOAuthMethods.mockResolvedValue([
      { id: 'openai-codex', label: 'ChatGPT', provider: 'managed:openai-codex', protocol: 'openai_responses',
        signed_in: true, connection_state: 'reconnect_required', account: { state: 'known', id: 'dev@example.test' }, quota: { state: 'unknown' } },
    ]);
    listProviders.mockResolvedValue({ items: [codex] });
    const { container } = await renderSurface(<ConnectionsTab />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    // A due refresh is still connected: Kiki renews it, so nothing is asked of
    // the person.
    const dueRefresh = accountState({ signed_in: true, connection_state: 'refresh_required' }, undefined);
    expect(dueRefresh.state).toBe('connected');
    expect(needsSignInAction(dueRefresh)).toBe(false);

    // One row holds the whole account: the name a person recognizes, the
    // account behind it, the state, and the one action that changes it.
    const row = container.querySelector<HTMLDetailsElement>('[data-connection-row="managed:openai-codex"]')!;
    expect(row.textContent).toContain('ChatGPT');
    expect(row.dataset['connectionHealth']).toBe('setup');
    expect(row.textContent).toContain('Sign-in expired');
    const edit = await manageConnection(container, 'managed:openai-codex');
    const panel = edit.querySelector<HTMLElement>('[data-connection-account-panel="openai-codex"]')!;
    expect(panel).not.toBeNull();
    expect(panel.textContent).toContain('The provider no longer accepts this sign-in');
    expect(panel.querySelector('[data-connection-sign-in]')!.textContent).toContain('Sign in again');
    // The state is stated once, by the row: the panel adds the action and the
    // reason, not a second copy of the status the header already carries.
    expect(panel.querySelector('[data-account-state]')).toBeNull();
    expect(panel.querySelector('[data-account-state-mark]')).toBeNull();
    // The account it knows is still shown — the sign-in is spent, not the account.
    expect(edit.querySelector('[data-connection-account]')!.textContent).toBe('dev@example.test');
    // A spent credential is neither removed nor replaced by a second row.
    expect(container.querySelectorAll('[data-connection-row]')).toHaveLength(1);
  });

  it('gives a connected account its sign-out on the same row', async () => {
    const kimi: ProviderCatalogItem = { ...MANAGED_PROVIDER, id: 'managed:kimi-code' };
    listOAuthMethods.mockResolvedValue([
      { id: 'kimi-code', label: 'Kimi Code', provider: 'managed:kimi-code', protocol: 'openai', signed_in: true,
        connection_state: 'ready', account: { state: 'known', id: 'dev@example.test' }, quota: { state: 'unknown' } },
    ]);
    listProviders.mockResolvedValue({ items: [kimi] });
    const { container } = await renderSurface(<ConnectionsTab />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    const row = await manageConnection(container, 'managed:kimi-code');
    await openTab(row, 'connection');
    const panel = row.querySelector<HTMLElement>('[data-connection-account-panel="kimi-code"]')!;
    // Connected keeps the green mark on the row; a spent credential is amber.
    expect(panel.querySelector('[data-account-state-mark]')).toBeNull();
    expect(container.querySelector('[data-connection-row="managed:kimi-code"] [data-connection-status]')!.textContent).toContain('Connected');
    await act(async () => { panel.querySelector<HTMLButtonElement>('[data-connection-sign-out]')!.click(); });
    expect(logoutOAuth).toHaveBeenCalledWith({ provider: 'kimi-code' });
    await openTab(row, 'advanced');
    const removeBtn = row.querySelector<HTMLButtonElement>('[data-provider-remove="managed:kimi-code"]')!;
    expect(removeBtn).not.toBeNull();
    await act(async () => { removeBtn.click(); });
    const dialog = document.body.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain('Local Kiki credentials for Kimi Code will be signed out and cleared.');
    expect(dialog.textContent).toContain('You can add this provider again later.');
    await act(async () => { buttonByText(dialog, 'Remove this provider').click(); });
    expect(deleteProviderEntity).toHaveBeenCalledWith('managed:kimi-code');
  });

  it('lets the user remove an unauthenticated managed:kimi-code OAuth connection', async () => {
    const unauthKimi: ProviderCatalogItem = { ...MANAGED_PROVIDER, id: 'managed:kimi-code', status: 'unconfigured', models: ['kimi-code/kimi-k2'] };
    listOAuthMethods.mockResolvedValue([
      { id: 'kimi-code', label: 'Kimi Code', provider: 'managed:kimi-code', protocol: 'openai', signed_in: false,
        connection_state: 'signed_out', account: { state: 'unknown' }, quota: { state: 'unknown' } },
    ]);
    listProviders.mockResolvedValue({ items: [unauthKimi] });
    getProviderEntity.mockResolvedValue({ ...unauthKimi, revision: 'provider-rev-1', custom_header_keys: [], env_keys: [] });
    const { container } = await renderSurface(<ConnectionsTab />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    const row = await manageConnection(container, 'managed:kimi-code');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(document.querySelector('[data-edit-connection-panel] [data-connection-sign-out]')).toBeNull();
    expect(row.querySelector('[data-connection-sign-in]')).not.toBeNull();
    await openTab(row, 'advanced');
    const removeBtn = row.querySelector<HTMLButtonElement>('[data-provider-remove="managed:kimi-code"]')!;
    expect(removeBtn).not.toBeNull();
    await act(async () => { removeBtn.click(); });
    const dialog = document.body.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain('You can add this provider again later.');
    await act(async () => { buttonByText(dialog, 'Remove this provider').click(); });
    expect(deleteProviderEntity).toHaveBeenCalledWith('managed:kimi-code');
  });

  it('states a cancelled sign-in once, and leaves no connection behind', async () => {
    listOAuthMethods.mockResolvedValue([
      { id: 'openai-codex', label: 'ChatGPT', provider: 'managed:openai-codex', protocol: 'openai_responses',
        signed_in: false, account: { state: 'unknown' }, quota: { state: 'unknown' } },
    ]);
    listProviders.mockResolvedValue({ items: [] });
    // The server keeps the flow it issued and answers the poll with it, which
    // is what the real service does while the code is live.
    const flow = (status: string) => ({
      flow_id: 'flow-1', provider: 'managed:openai-codex', status,
      verification_uri: 'https://auth.example.test/device',
      verification_uri_complete: 'https://auth.example.test/device?code=WXYZ-1234',
      user_code: 'WXYZ-1234', expires_in: 900, interval: 5,
      expires_at: new Date(Date.now() + 900_000).toISOString(),
    });
    let issued = false;
    startOAuthLogin.mockImplementation(async () => { issued = true; return flow('pending'); });
    getOAuthStatus.mockImplementation(async () => (issued ? flow('cancelled') : null));
    const { container } = await renderSurface(<ConnectionsTab />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    await act(async () => { container.querySelector<HTMLButtonElement>('[data-first-run-lane="account"]')!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const row = () => container.querySelector<HTMLElement>('[data-oauth-method="openai-codex"]')!;
    await act(async () => { row().querySelector<HTMLButtonElement>('[data-account-sign-in-button]')!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    // The reason is said once: the card names it, the row adds no second copy
    // of it and offers the single retry.
    const terminal = row().querySelector<HTMLElement>('[data-oauth-terminal="cancelled"]')!;
    expect(terminal.textContent).toContain('Sign-in was cancelled.');
    expect(row().querySelector('[data-account-detail="failed"]')).toBeNull();
    expect([...terminal.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Dismiss']);

    // A flow that never completed creates no connection: the list is still
    // empty rather than holding a row pretending to be signed in.
    expect(container.querySelector('[data-connection-list]')).toBeNull();
    expect(createProvider).not.toHaveBeenCalled();

    // Dismissing puts the card away, and the catalog returns to the only fact
    // the server still has: no credential, so "Not signed in" with a fresh
    // Sign in. The row does not keep a remembered failure the server no
    // longer reports — the dismissal is the person closing that thread.
    await act(async () => { terminal.querySelector<HTMLButtonElement>('[data-oauth-dismiss]')!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(row().querySelector('[data-oauth-terminal]')).toBeNull();
    expect(row().querySelector<HTMLElement>('[data-account-state]')!.dataset['accountState']).toBe('signIn');
    expect(row().textContent).not.toContain('You cancelled the sign-in');
  });

  it('opens the sign-in lane for a #st-card-auth deep link, in both list states', async () => {
    // `/new` and settings search both still point at this id. There is no
    // sign-in card any more, so the link has to land on the one add flow and
    // say it is on screen — the page only scrolls to a card that announces
    // itself, so a flow that renders without announcing would be a dead link.
    const announce = vi.fn();
    listOAuthMethods.mockResolvedValue([
      { id: 'openai-codex', label: 'ChatGPT', provider: 'managed:openai-codex', protocol: 'openai_responses',
        signed_in: false, account: { state: 'unknown' }, quota: { state: 'unknown' } },
    ]);

    const renderLinked = async () => {
      const container = document.createElement('div');
      document.body.append(container);
      containers.push(container);
      const root = createRoot(container);
      roots.push(root);
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/settings/ai?tab=providers#st-card-auth']}>
            <QueryClientProvider client={client}>
              <I18nProvider>
                <SettingsCardMountContext.Provider value={announce}>
                  <ConnectionsTab />
                </SettingsCardMountContext.Provider>
              </I18nProvider>
            </QueryClientProvider>
          </MemoryRouter>,
        );
      });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      // The add flow opens in a portal, so tearing the tree down — not just
      // removing the container — is what actually takes the flow off the page.
      return async () => { await act(async () => { root.unmount(); }); };
    };

    // With connections on the page the flow opens beside the list, and the id
    // it carries is the one the link asked for.
    listProviders.mockResolvedValue({ items: [MANAGED_PROVIDER] });
    const unmount = await renderLinked();
    expect(announce).toHaveBeenCalledWith('st-card-auth');
    const flow = document.querySelector<HTMLElement>('[data-first-run-open-lane="account"]');
    expect(flow).not.toBeNull();
    // Exactly one element owns the id, so the page's scroll lands on one place.
    expect(document.querySelectorAll('#st-card-auth')).toHaveLength(1);
    await unmount();

    // With nothing configured the flow is the page, and the link still lands.
    announce.mockClear();
    listProviders.mockResolvedValue({ items: [] });
    const unmountEmpty = await renderLinked();
    expect(announce).toHaveBeenCalledWith('st-card-auth');
    expect(document.querySelector('[data-first-run-open-lane="account"]')).not.toBeNull();
    expect(document.querySelectorAll('#st-card-auth')).toHaveLength(1);
    await unmountEmpty();
  });

  describe('reusing the machine’s own sign-in', () => {
    const CODEX_ROW: ProviderCatalogItem = { ...MANAGED_PROVIDER, id: 'managed:openai-codex' };
    const codexMethod = (extra: Record<string, unknown> = {}) => ({
      id: 'openai-codex', label: 'ChatGPT', provider: 'managed:openai-codex', protocol: 'openai_responses',
      signed_in: true, connection_state: 'ready', account: { state: 'known', id: 'dev@example.test' },
      quota: { state: 'unknown' }, ...extra,
    });
    const panel = () => document.querySelector<HTMLElement>('[data-original-source="openai-codex"]')!;

    it.each(['completed', 'pending'] as const)('invalidates a %s probe when the client changes', async (status) => {
      const method = codexMethod() as OAuthMethodStatus;
      const onChanged = vi.fn();
      const found = {
        provider: 'openai-codex', home_dir: '/server-a/.codex', storage_backend: 'file',
        state: 'ready', account: { state: 'known', id: 'account-a@example.test' }, can_connect: true,
      };
      let release!: (value: unknown) => void;
      if (status === 'pending') {
        probeOriginalOAuth.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
      } else {
        probeOriginalOAuth.mockResolvedValueOnce(found);
      }
      const { rerender } = await renderSurface(<AccountConnectionPanel method={method} onChanged={onChanged} />);
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-probe]')!.click(); });

      const probeB = vi.fn(async () => ({ ...found, home_dir: '/server-b/.codex', account: { state: 'known', id: 'account-b@example.test' } }));
      const connectB = vi.fn(async () => ({ ...found, account: { state: 'known', id: 'account-b@example.test' } }));
      connectionClientOverride.current = { probeOriginalOAuth: probeB, connectOriginalOAuth: connectB };
      await rerender(<AccountConnectionPanel method={method} onChanged={onChanged} />);
      if (status === 'pending') await act(async () => { release(found); });

      expect(panel().querySelector('[data-original-source-result]')).toBeNull();
      expect(panel().querySelector('[data-original-source-connect]')).toBeNull();
      expect(panel().querySelector<HTMLButtonElement>('[data-original-source-probe]')!.disabled).toBe(false);
      expect(connectB).not.toHaveBeenCalled();
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-probe]')!.click(); });
      expect(panel().textContent).toContain('account-b@example.test');
      expect(panel().textContent).not.toContain('account-a@example.test');
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-connect]')!.click(); });
      expect(connectB).toHaveBeenCalledWith({ provider: 'openai-codex', expected_account_id: 'account-b@example.test' });
      expect(connectOriginalOAuth).not.toHaveBeenCalled();
    });

    it.each(['success', 'error'] as const)('ignores server A’s late %s after server B has answered', async (outcome) => {
      const method = codexMethod() as OAuthMethodStatus;
      const onChanged = vi.fn();
      let release!: (value: unknown) => void;
      let reject!: (reason: Error) => void;
      probeOriginalOAuth.mockImplementationOnce(() => new Promise((resolve, fail) => { release = resolve; reject = fail; }));
      const { rerender } = await renderSurface(<AccountConnectionPanel method={method} onChanged={onChanged} />);
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-probe]')!.click(); });
      const foundB = {
        provider: 'openai-codex', home_dir: '/server-b/.codex', storage_backend: 'file',
        state: 'ready', account: { state: 'known', id: 'account-b@example.test' }, can_connect: true,
      };
      const connectB = vi.fn(async () => foundB);
      connectionClientOverride.current = { probeOriginalOAuth: vi.fn(async () => foundB), connectOriginalOAuth: connectB };
      await rerender(<AccountConnectionPanel method={method} onChanged={onChanged} />);
      expect(panel().querySelector<HTMLButtonElement>('[data-original-source-probe]')!.disabled).toBe(false);
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-probe]')!.click(); });
      await act(async () => {
        if (outcome === 'success') release({ ...foundB, account: { state: 'known', id: 'account-a@example.test' } });
        else reject(new Error('server A cannot read its sign-in'));
      });
      expect(panel().textContent).toContain('account-b@example.test');
      expect(panel().textContent).not.toContain('account-a@example.test');
      expect(panel().textContent).not.toContain('server A cannot read its sign-in');
      expect(panel().querySelector('[data-original-source-connect]')).not.toBeNull();
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-connect]')!.click(); });
      expect(connectB).toHaveBeenCalledWith({ provider: 'openai-codex', expected_account_id: 'account-b@example.test' });
    });

    it('invalidates a pending probe when the connection scope changes with the same client', async () => {
      const method = codexMethod() as OAuthMethodStatus;
      const onChanged = vi.fn();
      let release!: (value: unknown) => void;
      probeOriginalOAuth.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
      const { rerender } = await renderSurface(<AccountConnectionPanel method={method} onChanged={onChanged} />);
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-probe]')!.click(); });
      connectionClientOverride.scopeId = 'scope-b';
      await rerender(<AccountConnectionPanel method={method} onChanged={onChanged} />);
      await act(async () => { release({
        provider: 'openai-codex', home_dir: '/server/.codex', storage_backend: 'file',
        state: 'ready', account: { state: 'known', id: 'scope-a@example.test' }, can_connect: true,
      }); });
      expect(panel().querySelector('[data-original-source-result]')).toBeNull();
      expect(panel().querySelector('[data-original-source-connect]')).toBeNull();
      expect(panel().querySelector<HTMLButtonElement>('[data-original-source-probe]')!.disabled).toBe(false);
      expect(connectOriginalOAuth).not.toHaveBeenCalled();
    });

    it('invalidates a pending probe when the account method changes', async () => {
      const method = codexMethod() as OAuthMethodStatus;
      const onChanged = vi.fn();
      let release!: (value: unknown) => void;
      probeOriginalOAuth.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
      const { container, rerender } = await renderSurface(<AccountConnectionPanel method={method} onChanged={onChanged} />);
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-probe]')!.click(); });
      await rerender(<AccountConnectionPanel method={{ ...method, id: 'grok-build', provider: 'managed:grok-build' }} onChanged={onChanged} />);
      await act(async () => { release({
        provider: 'openai-codex', home_dir: '/server/.codex', storage_backend: 'file',
        state: 'ready', account: { state: 'known', id: 'codex@example.test' }, can_connect: true,
      }); });
      const source = container.querySelector('[data-original-source="grok-build"]')!;
      expect(source.querySelector('[data-original-source-result]')).toBeNull();
      expect(source.querySelector('[data-original-source-connect]')).toBeNull();
      expect(source.querySelector<HTMLButtonElement>('[data-original-source-probe]')!.disabled).toBe(false);
      expect(connectOriginalOAuth).not.toHaveBeenCalled();
    });

    it.each(['openai-codex', 'grok-build'] as const)('recovers %s in the attached custom home, not the default home', async (id) => {
      const homeDir = `/srv/custom/${id}`;
      const method = {
        ...codexMethod(), id, provider: `managed:${id}`, connection_state: 'reconnect_required',
        auth_source: { kind: 'local_original', home_dir: homeDir, storage_backend: 'file', source_state: 'account_changed' },
      } as OAuthMethodStatus;
      const ready = {
        provider: id, home_dir: homeDir, storage_backend: 'file', state: 'ready',
        account: { state: 'known', id: 'replacement@example.test' }, can_connect: true,
      };
      probeOriginalOAuth.mockResolvedValue(ready);
      connectOriginalOAuth.mockResolvedValue(ready);
      const onChanged = vi.fn();
      const { container, rerender } = await renderSurface(<AccountConnectionPanel
        method={{ ...method, connection_state: 'ready', auth_source: { kind: 'local_original', home_dir: homeDir, storage_backend: 'file', source_state: 'ready' } }}
        onChanged={onChanged}
      />);
      expect(container.querySelector('[data-original-source-probe]')).toBeNull();
      await rerender(<AccountConnectionPanel method={method} onChanged={onChanged} />);
      const source = container.querySelector<HTMLElement>(`[data-original-source="${id}"]`)!;
      await act(async () => { source.querySelector<HTMLButtonElement>('[data-original-source-advanced]')!.click(); });
      expect(source.querySelector<HTMLInputElement>('[data-original-source-home-dir]')!.value).toBe(homeDir);
      await act(async () => { source.querySelector<HTMLButtonElement>('[data-original-source-probe]')!.click(); });
      expect(probeOriginalOAuth).toHaveBeenCalledWith({ provider: id, home_dir: homeDir });
      expect(probeOriginalOAuth).not.toHaveBeenCalledWith({ provider: id });
      expect(source.querySelector<HTMLElement>('[data-original-source-result]')!.dataset['originalSourceResult']).toBe('connectable');
      await act(async () => { source.querySelector<HTMLButtonElement>('[data-original-source-connect]')!.click(); });
      expect(connectOriginalOAuth).toHaveBeenCalledWith({ provider: id, home_dir: homeDir, expected_account_id: 'replacement@example.test' });
      expect(onChanged).toHaveBeenCalledOnce();
    });

    it('reads the machine before offering to attach, and names the account it found', async () => {
      listOAuthMethods.mockResolvedValue([codexMethod()]);
      listProviders.mockResolvedValue({ items: [CODEX_ROW] });
      const { container } = await renderSurface(<ConnectionsTab />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

      await manageConnection(container, 'managed:openai-codex');

      // Nothing is offered before the machine has been read: attaching to an
      // account nobody has seen is not a decision someone can make.
      expect(panel().querySelector('[data-original-source-result]')).toBeNull();
      expect(panel().querySelector('[data-original-source-connect]')).toBeNull();

      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-probe]')!.click(); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

      expect(panel().querySelector<HTMLElement>('[data-original-source-result]')!.dataset['originalSourceResult']).toBe('connectable');
      expect(panel().textContent).toContain('dev@example.test');
      // A credential in a plain file is a fact about this machine worth saying.
      expect(panel().textContent).toContain('a file on disk');
      // The provider here is the method id, never the managed: provider id.
      expect(probeOriginalOAuth).toHaveBeenCalledWith({ provider: 'openai-codex' });
    });

    it('connects carrying the account it just showed, then re-reads the list', async () => {
      listOAuthMethods.mockResolvedValue([codexMethod()]);
      listProviders.mockResolvedValue({ items: [CODEX_ROW] });
      const { container } = await renderSurface(<ConnectionsTab />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      await manageConnection(container, 'managed:openai-codex');
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-probe]')!.click(); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-connect]')!.click(); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

      // expected_account_id is what stops a credential replaced in the
      // meantime from being adopted silently.
      expect(connectOriginalOAuth).toHaveBeenCalledWith({ provider: 'openai-codex', expected_account_id: 'dev@example.test' });
      // The method list is the authority on what is connected, so it is re-read.
      expect(listOAuthMethods.mock.calls.length).toBeGreaterThan(1);
    });

    it('connects a Kimi Code slot that has no account id, and sends no invented one', async () => {
      const method = {
        id: 'kimi-code', label: 'Kimi Code', provider: 'managed:kimi-code', protocol: 'openai',
        signed_in: true, connection_state: 'ready', account: { state: 'unknown' },
        quota: { state: 'unknown' },
      } as OAuthMethodStatus;
      const found = {
        provider: 'kimi-code', home_dir: '/server/.kimi-code', storage_backend: 'keyring',
        state: 'ready', account: { state: 'unknown' }, can_connect: true,
      };
      probeOriginalOAuth.mockResolvedValue(found);
      connectOriginalOAuth.mockResolvedValue(found);
      const onChanged = vi.fn();
      await renderSurface(<AccountConnectionPanel method={method} onChanged={onChanged} />);
      const source = document.querySelector<HTMLElement>('[data-original-source="kimi-code"]')!;
      await act(async () => { source.querySelector<HTMLButtonElement>('[data-original-source-probe]')!.click(); });

      // Kimi Code keeps a credential slot, not an account: the panel says what
      // was found without naming an account, and connect is still offered.
      expect(source.querySelector<HTMLElement>('[data-original-source-result]')!.dataset['originalSourceResult']).toBe('connectable');
      expect(source.textContent).toContain('Found the sign-in Kimi Code already has on this machine.');
      await act(async () => { source.querySelector<HTMLButtonElement>('[data-original-source-connect]')!.click(); });
      const request = connectOriginalOAuth.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(request).toMatchObject({ provider: 'kimi-code' });
      expect(request['expected_account_id']).toBeUndefined();
      expect(onChanged).toHaveBeenCalled();
    });

    it('still refuses a Codex connect whose probe found no account identity', async () => {
      const method = codexMethod() as OAuthMethodStatus;
      probeOriginalOAuth.mockResolvedValue({
        provider: 'openai-codex', home_dir: '/server/.codex', storage_backend: 'file',
        state: 'ready', account: { state: 'unknown' }, can_connect: true,
      });
      await renderSurface(<AccountConnectionPanel method={method} onChanged={vi.fn()} />);
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-probe]')!.click(); });
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-connect]')!.click(); });
      expect(connectOriginalOAuth).not.toHaveBeenCalled();
    });

    it('refuses a stale check rather than connecting to what the machine no longer has', async () => {
      listOAuthMethods.mockResolvedValue([codexMethod()]);
      listProviders.mockResolvedValue({ items: [CODEX_ROW] });
      const { container } = await renderSurface(<ConnectionsTab />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      await manageConnection(container, 'managed:openai-codex');
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-probe]')!.click(); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(panel().querySelector('[data-original-source-connect]')).not.toBeNull();

      // Pointing the search at a different directory is a different question,
      // so the previous answer stops being offered as the thing to connect to.
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-advanced]')!.click(); });
      const input = panel().querySelector<HTMLInputElement>('[data-original-source-home-dir]')!;
      await act(async () => { setInputValue(input, '/srv/agent-home/.codex'); });

      expect(panel().querySelector('[data-original-source-result]')).toBeNull();
      expect(panel().querySelector('[data-original-source-connect]')).toBeNull();
      expect(connectOriginalOAuth).not.toHaveBeenCalled();
    });

    it('discards a check that answers a directory the person has already left', async () => {
      listOAuthMethods.mockResolvedValue([codexMethod()]);
      listProviders.mockResolvedValue({ items: [CODEX_ROW] });
      // The machine takes its time. The probe is asked about one directory and
      // the person moves back to the default before the answer lands — so the
      // answer is about a folder that is no longer on screen.
      let release: ((value: unknown) => void) | null = null;
      probeOriginalOAuth.mockImplementation(() => new Promise((resolve) => { release = resolve; }));

      const { container } = await renderSurface(<ConnectionsTab />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      await manageConnection(container, 'managed:openai-codex');
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-advanced]')!.click(); });
      const input = panel().querySelector<HTMLInputElement>('[data-original-source-home-dir]')!;
      await act(async () => { setInputValue(input, '/srv/agent-home/.codex'); });
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-probe]')!.click(); });

      // Back to the default before the answer arrives.
      await act(async () => { setInputValue(input, ''); });
      await act(async () => { release!({
        provider: 'openai-codex', home_dir: '/srv/agent-home/.codex', storage_backend: 'file',
        state: 'ready', account: { state: 'known', id: 'other@example.test' }, can_connect: true,
      }); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

      // An answer about a directory nobody is looking at is not an answer about
      // this screen, and it must not become something to connect to.
      expect(panel().querySelector('[data-original-source-result]')).toBeNull();
      expect(panel().querySelector('[data-original-source-connect]')).toBeNull();
    });

    it('sends a pointed-at directory on the next check', async () => {
      listOAuthMethods.mockResolvedValue([codexMethod()]);
      listProviders.mockResolvedValue({ items: [CODEX_ROW] });
      const { container } = await renderSurface(<ConnectionsTab />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      await manageConnection(container, 'managed:openai-codex');
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-advanced]')!.click(); });
      const input = panel().querySelector<HTMLInputElement>('[data-original-source-home-dir]')!;
      await act(async () => { setInputValue(input, '/srv/agent-home/.codex'); });
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-probe]')!.click(); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

      expect(probeOriginalOAuth).toHaveBeenCalledWith({ provider: 'openai-codex', home_dir: '/srv/agent-home/.codex' });
    });

    it('explains a machine whose sign-in was replaced, and attaches nothing', async () => {
      listOAuthMethods.mockResolvedValue([codexMethod()]);
      listProviders.mockResolvedValue({ items: [CODEX_ROW] });
      probeOriginalOAuth.mockResolvedValue({
        provider: 'openai-codex', home_dir: '/home/dev/.codex', storage_backend: 'keyring',
        state: 'account_changed', account: { state: 'known', id: 'other@example.test' },
        can_connect: false, reason: 'account changed on disk',
      });
      const { container } = await renderSurface(<ConnectionsTab />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      await manageConnection(container, 'managed:openai-codex');
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-probe]')!.click(); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

      // The reason a person can act on, not the server's wording of it.
      expect(panel().querySelector<HTMLElement>('[data-original-source-result]')!.dataset['originalSourceResult']).toBe('accountChanged');
      expect(panel().textContent).toContain('now a different account');
      expect(panel().textContent).not.toContain('account changed on disk');
      expect(panel().querySelector('[data-original-source-connect]')).toBeNull();
    });

    it('treats a due renewal as usable rather than as a problem', async () => {
      listOAuthMethods.mockResolvedValue([codexMethod()]);
      listProviders.mockResolvedValue({ items: [CODEX_ROW] });
      probeOriginalOAuth.mockResolvedValue({
        provider: 'openai-codex', home_dir: '/home/dev/.codex', storage_backend: 'encrypted',
        state: 'refresh_required', account: { state: 'known', id: 'dev@example.test' }, can_connect: true,
      });
      const { container } = await renderSurface(<ConnectionsTab />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      await manageConnection(container, 'managed:openai-codex');
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-probe]')!.click(); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

      expect(panel().querySelector<HTMLElement>('[data-original-source-result]')!.dataset['originalSourceResult']).toBe('connectable');
      expect(panel().textContent).toContain('an encrypted store');
      expect(panel().textContent).toContain('Kiki renews it when it runs out');
      expect(panel().querySelector('[data-original-source-connect]')).not.toBeNull();
    });

    it('does not promise a renewal the machine cannot back, and keeps the way back', async () => {
      // Attached, but the credential on the machine has been replaced. The
      // server maps that to a sign-in that must be redone, so the row says so;
      // this panel must not contradict it by promising a renewal.
      listOAuthMethods.mockResolvedValue([codexMethod({
        connection_state: 'reconnect_required',
        auth_source: {
          kind: 'local_original', home_dir: '/home/dev/.codex', storage_backend: 'file', source_state: 'account_changed',
        },
      })]);
      listProviders.mockResolvedValue({ items: [CODEX_ROW] });
      const { container } = await renderSurface(<ConnectionsTab />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      await manageConnection(container, 'managed:openai-codex');

      // The row owns the state, in sign-in words.
      expect(container.querySelector('[data-connection-row="managed:openai-codex"]')!.textContent).toContain('Sign-in expired');
      // The panel says what is actually wrong, in the same vocabulary a check uses.
      expect(panel().querySelector<HTMLElement>('[data-original-source-unusable]')!.dataset['originalSourceUnusable']).toBe('accountChanged');
      expect(panel().textContent).toContain('now a different account');
      // And it does not claim a working credential that Kiki will renew.
      expect(panel().textContent).not.toContain('Kiki renews it when it runs out');
      expect(panel().textContent).not.toContain('This connection now uses the sign-in already on this machine');
      // The description of what reuse is is also a claim about this credential,
      // so it is written as a capability rather than a statement of fact.
      expect(panel().textContent).toContain('Kiki can reuse the Codex sign-in already on this machine');
      expect(panel().textContent).not.toContain('Kiki can use the sign-in Codex has on this machine');
      // Replacing a spent credential is done by checking the machine, so the
      // check stays available beside the way to let go of it.
      expect(panel().querySelector('[data-original-source-probe]')).not.toBeNull();
      expect(panel().querySelector('[data-original-source-detach]')).not.toBeNull();
    });

    it('lets go of the machine’s sign-in without claiming the other app was signed out', async () => {
      listOAuthMethods.mockResolvedValue([codexMethod({
        auth_source: { kind: 'local_original', home_dir: '/home/dev/.codex', storage_backend: 'file', source_state: 'ready' },
      })]);
      listProviders.mockResolvedValue({ items: [CODEX_ROW] });
      const { container } = await renderSurface(<ConnectionsTab />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      await manageConnection(container, 'managed:openai-codex');

      expect(panel().querySelector<HTMLElement>('[data-original-source-state]')!.dataset['originalSourceState']).toBe('ready');
      // The consequence is on screen before the button, because the mistake this
      // prevents is pressing it while expecting to sign out the other app.
      // What will happen, not what has: this connection is still attached, and
      // "Kiki no longer uses that sign-in" would be false until the button is
      // pressed.
      expect(panel().textContent).toContain('Kiki will stop using that sign-in');
      expect(panel().textContent).toContain('Codex is unaffected');
      expect(panel().textContent).not.toContain('Kiki no longer uses that sign-in');
      // One action, one button. A generic "Sign out" beside "Stop using it"
      // would be the same action twice — the mistake this page used to make
      // with two lists — and nothing offers to attach what is already attached.
      expect(panel().querySelectorAll('[data-original-source-detach]')).toHaveLength(1);
      expect(document.querySelector('[data-edit-connection-panel] [data-connection-sign-out]')).toBeNull();
      expect(panel().querySelector('[data-original-source-probe]')).toBeNull();
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-detach]')!.click(); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

      expect(logoutOAuth).toHaveBeenCalledWith({ provider: 'openai-codex' });
      expect(listOAuthMethods.mock.calls.length).toBeGreaterThan(1);
    });

    it('hints each app’s own directory rather than another app’s', async () => {
      listOAuthMethods.mockResolvedValue([codexMethod()]);
      listProviders.mockResolvedValue({ items: [CODEX_ROW] });
      const { container } = await renderSurface(<ConnectionsTab />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      await manageConnection(container, 'managed:openai-codex');
      await act(async () => { panel().querySelector<HTMLButtonElement>('[data-original-source-advanced]')!.click(); });

      // Codex's row hints at Codex's directory. A hint naming another vendor's
      // path sends someone to a folder that is not there.
      expect(panel().querySelector<HTMLInputElement>('[data-original-source-home-dir]')!.placeholder).toBe('~/.codex');
    });

    it('offers no reuse for a method whose machine sign-in is not a thing', async () => {
      listOAuthMethods.mockResolvedValue([{
        id: 'octo', label: 'Octo', provider: 'managed:octo', protocol: 'openai',
        signed_in: true, connection_state: 'ready', account: { state: 'known', id: 'dev@example.test' },
        quota: { state: 'unknown' },
      }]);
      listProviders.mockResolvedValue({ items: [{ ...MANAGED_PROVIDER, id: 'managed:octo' }] });
      const { container } = await renderSurface(<ConnectionsTab />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      await manageConnection(container, 'managed:octo');

      expect(document.querySelector('[data-original-source]')).toBeNull();
      expect(probeOriginalOAuth).not.toHaveBeenCalled();
    });
  });

  it('mounts only the current page of a 10,000-model catalog and searches the entire result', async () => {
    discoverProviderDraft.mockResolvedValue(Array.from({ length: 10_000 }, (_, index) => ({
      remote_id: `model-${index}`, display_name: `Bulk Model ${index}`,
    })));
    const container = await renderEditor(COLON_PROVIDER, FAST_MODELS, false, async () => {});
    await act(async () => { container.querySelector<HTMLButtonElement>('button[data-connection-test]')!.click(); });
    const panes = container.querySelector<HTMLElement>('[data-provider-model-panes]')!;
    const options = () => panes.querySelectorAll('[data-provider-model-results] input[type="checkbox"]');
    expect(options()).toHaveLength(60);
    await act(async () => { setInputValue(panes.querySelector<HTMLInputElement>('input[aria-label="Search models or enter an ID"]')!, 'model-9999'); });
    expect(options()).toHaveLength(1);
    expect(options()[0]?.parentElement?.textContent).toContain('Bulk Model 9999');
  });
