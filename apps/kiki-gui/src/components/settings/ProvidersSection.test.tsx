// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../i18n';
import { AiSection } from './AiSection';
import { DefaultModelBar } from './DefaultModelBar';
import { ProvidersSection } from './ProvidersSection';
import { resetListPrefsCache } from './list';

const listProviders = vi.fn();
const listModels = vi.fn();
const listOAuthMethods = vi.fn();
const listDiscoveredModels = vi.fn();
const getConfig = vi.fn();
const listExecutors = vi.fn();
const getCatalogProvider = vi.fn();
const getProviderEntity = vi.fn();
const getModel = vi.fn();
const setDefaultModel = vi.fn();
const listCatalogProviders = vi.fn();
const importCatalogProvider = vi.fn();
const createProvider = vi.fn();
const listRecipes = vi.fn();
const getRequestGovernance = vi.fn();
const getMemoryAdvisorSettings = vi.fn();
const updateProvider = vi.fn();
const updateModel = vi.fn();
const deleteProviderEntity = vi.fn();
const probeDecisionSource = vi.fn();

vi.mock('../../state/connection', () => {
  const connection = () => ({
    client: {
      listProviders,
      listModels,
      listOAuthMethods,
      listDiscoveredModels,
      getConfig,
      listExecutors,
      getCatalogProvider,
      getProviderEntity,
      getModel,
      setDefaultModel,
      listCatalogProviders,
      importCatalogProvider,
      createProvider,
      listRecipes,
      getRequestGovernance,
      getMemoryAdvisorSettings,
      updateProvider,
      updateModel,
      deleteProviderEntity,
      probeDecisionSource,
      listModelSpecs: async () => ({ specs: [], last_success: null, refresh_due: false, refreshing: false, failed: false }),
    },
  });
  let current: ReturnType<typeof connection>;
  return { useConnection: () => current ??= connection() };
});

const containers: HTMLDivElement[] = [];
const roots: Root[] = [];
const reactAct = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };

beforeAll(() => {
  vi.stubGlobal('navigator', { language: 'en-US' });
  reactAct.IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  localStorage.clear();
  resetListPrefsCache();
  listDiscoveredModels.mockReset().mockResolvedValue({ items: [] });
  listCatalogProviders.mockReset().mockResolvedValue({ items: [] });
  importCatalogProvider.mockReset();
  createProvider.mockReset();
  listRecipes.mockReset().mockResolvedValue([]);
  getRequestGovernance.mockReset().mockResolvedValue({ revision: 'rev-1', rules: [], runtime: { inflight: [], queued: [] } });
  getMemoryAdvisorSettings.mockReset().mockResolvedValue({
    enabled: true, approval: 'auto', budget: 2000, workspaces: {}, effective_enabled: true,
    advisor: { mode: 'off' },
    advisor_status: { state: 'off', consent_required: false, logical_calls: 0, requests: 0, retries: 0, displaced_ids: [], unjudged_count: 0 },
  });
  updateProvider.mockReset();
  updateModel.mockReset();
  deleteProviderEntity.mockReset().mockResolvedValue(undefined);
  probeDecisionSource.mockReset();
  listProviders.mockReset().mockResolvedValue({
    items: [
      { id: 'openai-api', type: 'openai', status: 'connected', base_url: 'https://api.openai.com/v1', has_api_key: true },
    ],
  });
  listModels.mockReset().mockResolvedValue({
    items: [
      { id: 'gpt-4o', provider_id: 'openai-api', remote_id: 'gpt-4o', display_name: 'GPT-4o', max_context_size: 128000 },
    ],
  });
  listOAuthMethods.mockReset().mockResolvedValue([
    {
      id: 'kimi',
      provider: 'kimi',
      label: 'Kimi Code',
      signed_in: true,
      connection_state: 'ready',
      account: { state: 'known', id: 'user@example.test' },
      quota: { state: 'unknown' },
    },
  ]);
  getConfig.mockReset().mockResolvedValue({
    default_model: 'gpt-4o',
    agent_executors: [],
    agent_executor_display: { externals_visible: true },
  });
  listExecutors.mockReset().mockResolvedValue([]);
  getCatalogProvider.mockReset().mockResolvedValue({ id: 'openai-api', models: [] });
  getProviderEntity.mockReset().mockResolvedValue({
    id: 'openai-api',
    type: 'openai',
    has_api_key: true,
    status: 'connected',
    revision: 'rev-1',
    custom_header_keys: [],
    env_keys: [],
  });
  getModel.mockReset().mockImplementation(async (id: string) => ({
    ...(await listModels()).items.find((item: { id: string }) => item.id === id), revision: 'model-rev-1',
    max_input_size: 922000, max_output_size: 128000, issues: [],
  }));
});

afterEach(() => {
  for (const root of roots.splice(0)) root.unmount();
  for (const container of containers.splice(0)) container.remove();
  vi.unstubAllGlobals();
  vi.stubGlobal('navigator', { language: 'en-US' });
});

afterAll(() => {
  reactAct.IS_REACT_ACT_ENVIRONMENT = false;
  vi.unstubAllGlobals();
});

async function render(node: React.ReactElement = <ProvidersSection />, initialEntries: string[] = ['/settings/ai']): Promise<HTMLDivElement> {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const root = createRoot(container);
  roots.push(root);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider>
          <MemoryRouter initialEntries={initialEntries}>
            {node}
          </MemoryRouter>
        </I18nProvider>
      </QueryClientProvider>,
    );
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  return container;
}

function installPhoneTouchMatchMedia(): () => void {
  const prev = window.matchMedia;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes('pointer: coarse') && query.includes('max-width: 639px'),
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  return () => { window.matchMedia = prev; };
}

const API_PROVIDER = {
  id: 'openai-api', type: 'openai', status: 'connected', base_url: 'https://api.openai.com/v1', has_api_key: true,
};
const MISSING_KEY_PROVIDER = {
  id: 'alt-api', type: 'openai', status: 'unconfigured', base_url: 'https://api.alt.example.test/v1', has_api_key: false,
};
const ACCOUNT_PROVIDER = {
  id: 'copilot', type: 'openai', status: 'connected', base_url: 'https://api.githubcopilot.com',
};
const LOCAL_PROVIDER = {
  id: 'ollama', type: 'openai', status: 'connected', base_url: 'http://127.0.0.1:11434/v1',
};
const CONFIGURED_ACCOUNT = {
  id: 'github-copilot',
  provider: 'copilot',
  label: 'GitHub Copilot',
  signed_in: true,
  connection_state: 'ready',
  account: { state: 'known', id: 'octo@example.test' },
  quota: { state: 'unknown' },
};
const FRESH_ACCOUNT = {
  id: 'grok-build',
  provider: 'grok-build',
  label: 'Grok Build',
  signed_in: false,
  account: { state: 'unknown' },
  quota: { state: 'unknown' },
};
const SEARCHABLE_FILLERS = Array.from({ length: 6 }, (_, index) => ({
  id: `search-fixture-${index + 1}`,
  type: 'openai',
  status: 'connected',
  base_url: `https://search-fixture-${index + 1}.example.test/v1`,
  has_api_key: true,
}));

function connectionRows(container: ParentNode): string[] {
  return [...container.querySelectorAll('[data-providers-zone="connections"] [data-connection-row]')]
    .map((row) => row.getAttribute('data-connection-row') ?? '');
}

async function typeSearch(container: HTMLElement, value: string) {
  const input = container.querySelector<HTMLInputElement>('[data-list-search]');
  if (input === null) throw new Error('missing search');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('Models status card, attention, and tabs', () => {
  it('shows the status card first with default model and attention count, and all three tabs on AiSection', async () => {
    listProviders.mockResolvedValue({ items: [API_PROVIDER, MISSING_KEY_PROVIDER] });
    const container = await render(<AiSection />);

    const statusCard = container.querySelector('[data-ai-status-card]')!;
    expect(statusCard).not.toBeNull();
    expect(statusCard.querySelector('#st-default-model')?.textContent).toContain('GPT-4o');
    expect(statusCard.textContent).toContain('2 connections, 1 needs attention');

    const tabs = [...container.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent?.trim());
    expect(tabs).toEqual(['Connections', 'Defaults', 'Recipes']);

    // Fewer than 8 connections: no search, filter, or sort clutter.
    expect(container.querySelector('[data-list-search]')).toBeNull();
    expect(container.querySelector('[data-list-filter]')).toBeNull();
  });

  it('shows the empty status message and inline three-lane add card when nothing is connected', async () => {
    listProviders.mockResolvedValue({ items: [] });
    listModels.mockResolvedValue({ items: [] });
    getConfig.mockResolvedValue({ default_model: '', agent_executors: [] });
    const container = await render(<AiSection />);

    const statusCard = container.querySelector('[data-ai-status-card]')!;
    expect(statusCard.textContent).toContain('No model connected yet. Connect one so Kiki can answer.');
    expect(container.querySelector('[data-connections-empty]')).toBeNull();
    expect(container.querySelector('[data-first-run-card="lanes"]')).not.toBeNull();
  });

  it('opens a model draft from the empty settings catalog and writes only on Save', async () => {
    listProviders.mockResolvedValue({ items: [] });
    listModels.mockResolvedValue({ items: [] });
    listCatalogProviders.mockResolvedValue({ items: [{
      id: 'example', name: 'Example service', wire_type: 'openai', base_url: 'https://api.example.test/v1',
      needs_base_url: false, rejected: false, models: [{ id: 'example-model', name: 'Example model', max_context_size: 128000 }],
    }] });
    createProvider.mockResolvedValue({ id: 'example', revision: 'created' });
    const container = await render();
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-first-run-lane="key"]')!.click(); });
    const serviceTrigger = () => container.querySelector<HTMLButtonElement>('#first-run-key-service-select');
    await vi.waitFor(() => expect(serviceTrigger()).not.toBeNull());
    await act(async () => { serviceTrigger()!.click(); });
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((element) => element.textContent?.includes('Example service'))!;
    await act(async () => { option.click(); });
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-first-run-key-connect]')!.click(); });
    const dialog = document.querySelector<HTMLElement>('[data-add-connection-panel] [role="dialog"]')!;
    expect(dialog.querySelector('[data-provider-model-panes]')).not.toBeNull();
    expect(importCatalogProvider).not.toHaveBeenCalled();
    expect(createProvider).not.toHaveBeenCalled();
    const action = (label: string) => [...dialog.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === label)!;
    await act(async () => { action('Next: choose models').click(); });
    const model = [...dialog.querySelectorAll('label')].find((label) => label.textContent === 'example-model')!;
    await act(async () => { model.querySelector('input')!.click(); });
    expect(dialog.querySelector('[data-provider-model-row]')?.textContent).toContain('example-model');
    expect(createProvider).not.toHaveBeenCalled();
    await act(async () => { action('Create provider').click(); });
    expect(createProvider).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      id: 'example', models: [expect.objectContaining({ remote_id: 'example-model' })],
    }));
    expect(importCatalogProvider).not.toHaveBeenCalled();
  });

  it('surfaces a missing-key connection in Needs attention with Add key opening and focusing its key input', async () => {
    listProviders.mockResolvedValue({ items: [API_PROVIDER, MISSING_KEY_PROVIDER] });
    getProviderEntity.mockImplementation(async (id: string) => ({
      id,
      type: 'openai',
      has_api_key: id === 'openai-api',
      status: id === 'openai-api' ? 'connected' : 'unconfigured',
      revision: 'rev-1',
      custom_header_keys: [],
      env_keys: [],
    }));
    const container = await render(<ProvidersSection />);

    const attention = container.querySelector('[data-connections-attention]')!;
    expect(attention).not.toBeNull();
    expect(attention.textContent).toContain('Needs attention');
    expect(attention.textContent).toContain('alt-api');
    expect(attention.textContent).toContain('Needs a key');

    const addKeyButton = attention.querySelector<HTMLButtonElement>('[data-attention-row="alt-api"] [data-attention-fix]')!;
    expect(addKeyButton.textContent).toBe('Add key');
    expect(addKeyButton.className).not.toContain('text-accent-ink');

    await act(async () => { addKeyButton.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    const dialog = document.querySelector('[data-edit-connection-panel] [role="dialog"]')!;
    expect(dialog.getAttribute('aria-label')).toBe('Manage alt-api');
    const keyInput = dialog.querySelector<HTMLInputElement>('[data-secret-field] input')!;
    expect(keyInput).not.toBeNull();
    expect(dialog.querySelector('[data-provider-tab="connection"]')?.getAttribute('aria-selected')).toBe('true');
    expect(dialog.querySelector('[data-provider-tab="connection"] [data-provider-tab-error]')).not.toBeNull();
    expect(document.activeElement).toBe(keyInput);
  });

  it('renders every connection row with its visible status word on phone touch mode', async () => {
    const restoreMatchMedia = installPhoneTouchMatchMedia();
    try {
      listProviders.mockResolvedValue({ items: [API_PROVIDER, MISSING_KEY_PROVIDER] });
      const container = await render(<ProvidersSection />);

      const rows = [...container.querySelectorAll<HTMLElement>('[data-providers-zone="connections"] [data-connection-row]')];
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        const statusEl = row.querySelector<HTMLElement>('[data-connection-status]')!;
        expect(statusEl).not.toBeNull();
        expect(statusEl.querySelector('.sr-only')).toBeNull();
        expect(statusEl.querySelector('.hidden')).toBeNull();
      }
      const byId = new Map(rows.map((row) => [row.dataset['connectionRow'], row.querySelector('[data-connection-status]')!.textContent]));
      expect(byId.get('openai-api')).toContain('Connected');
      expect(byId.get('alt-api')).toContain('Needs a key');
    } finally {
      restoreMatchMedia();
    }
  });

  it('shows the Who decides and Concurrency cards on Defaults tab, and redirects legacy #st-card-decision-connections links', async () => {
    const container = await render(<AiSection />, ['/settings/ai?tab=defaults']);
    const judgesCard = container.querySelector('#st-card-decision-judges');
    expect(judgesCard).not.toBeNull();
    expect(judgesCard!.textContent).toContain('Who decides');
    const concurrencyCard = container.querySelector('#st-card-concurrency');
    expect(concurrencyCard).not.toBeNull();
    expect(concurrencyCard!.textContent).toContain('Concurrency limits');

    const legacy = await render(<AiSection />, ['/settings/ai?tab=providers#st-card-decision-connections']);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(legacy.querySelector('#st-card-decision-judges')).not.toBeNull();
  });

  it('shows SettingsLoadFailure with Retry when listOAuthMethods fails in the account lane', async () => {
    listProviders.mockResolvedValue({ items: [] });
    listOAuthMethods.mockRejectedValue(new Error('oauth backend offline'));
    const container = await render(<ProvidersSection />);

    await act(async () => { container.querySelector<HTMLButtonElement>('[data-first-run-lane="account"]')!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(container.textContent).toContain("Couldn't load the available sign-in methods: oauth backend offline");
    listOAuthMethods.mockResolvedValue([FRESH_ACCOUNT]);
    const retry = [...container.querySelectorAll<HTMLButtonElement>('button')].find((btn) => btn.textContent === 'Retry')!;
    expect(retry).toBeDefined();
    await act(async () => { retry.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(container.querySelector('[data-oauth-method="grok-build"]')).not.toBeNull();
  });
});

describe('ProvidersSection unified connections list and folds', () => {
  it('toggles model and provider visibility without removing either row', async () => {
    const provider = (await listProviders()).items[0];
    const model = (await listModels()).items[0];
    updateProvider.mockImplementation(async (_id, patch) => {
      const saved = { ...provider, ...patch };
      listProviders.mockResolvedValue({ items: [saved] });
      return saved;
    });
    updateModel.mockImplementation(async (_id, patch) => {
      const saved = { ...model, ...patch };
      listModels.mockResolvedValue({ items: [saved] });
      return { ...saved, revision: 'model-rev-2', issues: [] };
    });
    const container = await render();
    const providerSwitch = () => container.querySelector<HTMLElement>('[data-provider-picker-toggle="openai-api"]');
    await act(async () => { providerSwitch()!.click(); });
    await vi.waitFor(() => expect(providerSwitch()?.getAttribute('aria-checked')).toBe('false'));
    const manager = container.querySelector<HTMLButtonElement>('[data-provider-manage="openai-api"]')!;
    await act(async () => { manager.click(); });
    const selectedModel = [...document.querySelectorAll<HTMLButtonElement>('[data-provider-model-panes] li button')]
      .find((button) => button.querySelector('[data-provider-model-row-name]')?.textContent?.startsWith('GPT-4o'))!;
    await act(async () => { selectedModel.click(); });
    const modelSwitch = () => document.querySelector<HTMLElement>('[data-model-picker-toggle="gpt-4o"]');
    await vi.waitFor(() => expect(modelSwitch()?.getAttribute('aria-checked')).toBe('true'));
    await act(async () => { modelSwitch()!.click(); });
    expect(modelSwitch()?.getAttribute('aria-checked')).toBe('false');
    expect(updateModel).not.toHaveBeenCalled();
    const save = [...document.querySelectorAll<HTMLButtonElement>('[data-edit-connection-panel] footer button')]
      .find((button) => button.textContent === 'Save')!;
    await act(async () => { save.click(); });
    expect(updateModel).toHaveBeenCalledWith(model.id, { enabled: false, base_revision: 'model-rev-1' });
    expect(connectionRows(container)).toEqual(['openai-api']);
    expect((await listModels()).items).toEqual([{ ...model, enabled: false, base_revision: 'model-rev-1' }]);
  });

  it('focuses the deep-linked model heading, shows full limits, and discards without writing', async () => {
    await render(<ProvidersSection />, ['/settings/ai?tab=providers&model=gpt-4o']);
    const dialog = () => document.querySelector<HTMLElement>('[data-edit-connection-panel] [role="dialog"]');
    await vi.waitFor(() => {
      const heading = dialog()?.querySelector('[data-provider-model-heading]');
      expect(heading?.textContent).toBe('GPT-4o');
      expect(heading?.closest('[hidden]')).toBeNull();
      expect(document.activeElement).toBe(heading);
    });
    const inputs = [...dialog()!.querySelectorAll<HTMLInputElement>('[data-provider-model-detail] input')];
    expect(inputs.some((input) => input.value === '922,000')).toBe(true);
    const input = inputs.find((candidate) => candidate.value === 'GPT-4o')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(input, 'draft-only'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    const cancel = [...dialog()!.querySelectorAll<HTMLButtonElement>('footer button')].find((button) => button.textContent === 'Cancel');
    await act(async () => { cancel?.click(); });
    const confirm = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')]
      .find((button) => button.textContent === 'Discard and leave');
    expect(confirm).toBeDefined();
    await act(async () => { confirm?.click(); });
    expect(dialog()).toBeNull();
    expect(updateProvider).not.toHaveBeenCalled();
    expect(updateModel).not.toHaveBeenCalled();
  });

  it('opens advanced model settings inside the provider dialog without navigating', async () => {
    await render(<ProvidersSection />, ['/settings/ai?tab=providers&model=gpt-4o']);
    const dialog = () => document.querySelector<HTMLElement>('[data-edit-connection-panel] [role="dialog"]');
    const advanced = () => dialog()?.querySelector<HTMLButtonElement>('[data-provider-model-tab="advanced"]');
    await vi.waitFor(() => expect(advanced()).toBeDefined());
    await act(async () => { advanced()!.click(); });
    expect(advanced()?.getAttribute('aria-selected')).toBe('true');
    expect(dialog()?.querySelector('[data-generation-editor="model:gpt-4o"]')).not.toBeNull();
    expect(dialog()?.querySelector('[data-model-pricing-model="gpt-4o"]')).not.toBeNull();
    expect(document.querySelector('[data-model-detail="gpt-4o"]')).toBeNull();
  });

  it('still opens the global editor through the model-advanced deep link', async () => {
    await render(<ProvidersSection />, ['/settings/ai?tab=providers&model-advanced=gpt-4o']);
    await vi.waitFor(() => expect(document.querySelector('[data-model-detail="gpt-4o"]')).not.toBeNull());
    expect(document.querySelector('[data-edit-connection-panel]')).toBeNull();
  });

  it('renders unified connections list followed by Command-line agents without a buried decision fold', async () => {
    listProviders.mockResolvedValue({ items: [LOCAL_PROVIDER, ACCOUNT_PROVIDER, API_PROVIDER] });
    listModels.mockResolvedValue({ items: [] });
    listOAuthMethods.mockResolvedValue([CONFIGURED_ACCOUNT, FRESH_ACCOUNT]);
    const container = await render();

    const zones = [...container.querySelectorAll('[data-providers-zone]')].map((z) => z.getAttribute('data-providers-zone'));
    expect(zones).toEqual(['connections', 'harnesses']);
    expect(container.querySelector('[data-decision-fold]')).toBeNull();
    expect(container.querySelector('#st-card-auth')).toBeNull();
    expect(container.querySelectorAll('[data-oauth-method]')).toHaveLength(0);

    expect(connectionRows(container)).toEqual(['copilot', 'ollama', 'openai-api']);
    expect(container.querySelector('[data-engines-fold] summary')!.textContent)
      .toContain('Command-line agents (on the computer running Kiki)');

    // No external engines configured: the visibility switch does not show inside the engines fold.
    expect(container.querySelector('[data-external-engines-visibility]')).toBeNull();
  });

  it('lists a standalone decision service directly in Connections with a Decision badge and attaches capabilities on chat connections', async () => {
    const chatWithCap = {
      ...API_PROVIDER,
      decision_capabilities: { openai_decisions: { model: 'decisions-alpha' } },
    };
    listProviders.mockResolvedValue({ items: [
      chatWithCap,
      { id: 'typesafe', type: 'system_one', service: 'decision', status: 'connected', base_url: 'https://api.typesafe.ai/v1', default_model: 'jev-latest', api_key_env: 'TYPESAFE_API_KEY', has_api_key: true },
    ] });
    getProviderEntity.mockImplementation(async (id: string) => (id === 'typesafe'
      ? { id: 'typesafe', type: 'system_one', service: 'decision', status: 'connected', base_url: 'https://api.typesafe.ai/v1', default_model: 'jev-latest', api_key_env: 'TYPESAFE_API_KEY', has_api_key: true, revision: 'rev-1', custom_header_keys: [], env_keys: [] }
      : { ...chatWithCap, revision: 'rev-1', custom_header_keys: [], env_keys: [] }));
    probeDecisionSource.mockResolvedValue({ ok: true, duration_ms: 42, status: { state: 'ready' } });

    const container = await render(<ProvidersSection />, ['/settings/ai?tab=providers&decision=typesafe#st-card-providers']);
    expect(connectionRows(container)).toEqual(['openai-api', 'typesafe']);
    const decisionRow = container.querySelector<HTMLDetailsElement>('[data-connection-row="typesafe"]')!;
    expect(decisionRow.open).toBe(true);
    expect(decisionRow.querySelector('[data-decision-badge]')?.textContent).toBe('Decision');

    await act(async () => { container.querySelector<HTMLButtonElement>('[data-provider-manage="openai-api"]')!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-provider-tab=advanced]')!.click(); });
    const capPanel = document.querySelector('[data-provider-decision-capabilities="openai-api"]')!;
    expect(capPanel).not.toBeNull();
    const modelInput = capPanel.querySelector<HTMLInputElement>('[data-decision-capability-model="openai_decisions"]')!;
    expect(modelInput.value).toBe('decisions-alpha');
    const testBtn = capPanel.querySelector<HTMLButtonElement>('[data-decision-capability-test="openai_decisions"]')!;
    await act(async () => { testBtn.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(probeDecisionSource).toHaveBeenCalledWith(
      { kind: 'connection', connection: 'openai-api', protocol: 'openai_decisions' },
      'openai-api@https://api.openai.com',
    );
    expect(capPanel.textContent).toContain('Answered in 42 ms.');
  });

  it('shows a failed connection list read with Retry and falls back to Default (unknown) on the status card when default model cannot resolve', async () => {
    listProviders.mockRejectedValue(new Error('fixture connection list failed'));
    getConfig.mockResolvedValue({ default_model: '', agent_executors: [] });
    listModels.mockResolvedValue({ items: [] });
    const container = await render(
      <>
        <DefaultModelBar />
        <ProvidersSection />
      </>,
    );
    expect(container.querySelector('[data-ai-status-card]')!.textContent).toContain('Default (unknown)');
    const error = await vi.waitFor(() => {
      const notice = container.querySelector('[data-providers-read-error]');
      expect(notice?.textContent).toContain("Couldn't load the connection list: fixture connection list failed");
      return notice!;
    });

    listProviders.mockResolvedValue({ items: [API_PROVIDER] });
    const retry = [...error.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Retry')!;
    expect(retry).toBeDefined();
    await act(async () => { retry.click(); });
    await vi.waitFor(() => expect(connectionRows(container)).toEqual(['openai-api']));
  });

  it('searches across connections at >= 8 rows and finds by model display name', async () => {
    listProviders.mockResolvedValue({ items: [
      { id: 'acme', type: 'openai', status: 'connected', base_url: 'https://api.openai.com/v1', has_api_key: true },
      { id: 'other', type: 'openai', status: 'connected', base_url: 'https://other.example.test/v1', has_api_key: true },
      ...SEARCHABLE_FILLERS,
    ] });
    listModels.mockResolvedValue({ items: [
      { id: 'acme/zz-local', provider_id: 'acme', remote_id: 'zz-remote', display_name: 'Northwind Writer', max_context_size: 8000 },
      { id: 'other/plain', provider_id: 'other', remote_id: 'plain', display_name: 'Plain', max_context_size: 8000 },
    ] });
    const container = await render();
    await typeSearch(container, 'Northwind');
    expect(connectionRows(container)).toEqual(['acme']);
    await typeSearch(container, 'zzzz-no-match');
    expect(connectionRows(container)).toEqual([]);
    expect(container.querySelector('[data-list-empty="no-match"]')).not.toBeNull();
  });

  it('deletes an unauthenticated managed:kimi-code provider and offers Kimi Code again in Add connection', async () => {
    let providers = [
      API_PROVIDER,
      { id: 'managed:kimi-code', type: 'kimi', status: 'unconfigured', managed: true, has_api_key: false, models: ['kimi-code/kimi-k2'] },
    ];
    let models = [
      { id: 'gpt-4o', provider_id: 'openai-api', remote_id: 'gpt-4o', display_name: 'GPT-4o', max_context_size: 128000 },
      { id: 'kimi-code/kimi-k2', provider_id: 'managed:kimi-code', remote_id: 'kimi-k2', display_name: 'Kimi K2', max_context_size: 262144 },
    ];
    listProviders.mockImplementation(async () => ({ items: providers }));
    listModels.mockImplementation(async () => ({ items: models }));
    listOAuthMethods.mockResolvedValue([
      {
        id: 'kimi-code',
        provider: 'managed:kimi-code',
        label: 'Kimi Code',
        protocol: 'openai',
        signed_in: false,
        connection_state: 'signed_out',
        account: { state: 'unknown' },
        quota: { state: 'unknown' },
      },
    ]);
    getProviderEntity.mockImplementation(async (id: string) => (
      id === 'managed:kimi-code'
        ? { id: 'managed:kimi-code', type: 'kimi', status: 'unconfigured', managed: true, has_api_key: false, revision: 'rev-kimi', custom_header_keys: [], env_keys: [] }
        : { ...API_PROVIDER, revision: 'rev-1', custom_header_keys: [], env_keys: [] }
    ));
    deleteProviderEntity.mockImplementation(async (id: string) => {
      providers = providers.filter((p) => p.id !== id);
      models = models.filter((m) => m.provider_id !== id);
    });

    const container = await render();
    expect(connectionRows(container)).toEqual(['managed:kimi-code', 'openai-api']);
    expect(container.querySelector('[data-attention-row="managed:kimi-code"]')).not.toBeNull();

    const manage = container.querySelector<HTMLButtonElement>('[data-provider-manage="managed:kimi-code"]')!;
    await act(async () => { manage.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    await act(async () => { document.querySelector<HTMLButtonElement>('[data-provider-tab=advanced]')!.click(); });
    const removeBtn = document.querySelector<HTMLButtonElement>('[data-provider-remove="managed:kimi-code"]')!;
    expect(removeBtn).not.toBeNull();
    await act(async () => { removeBtn.click(); });
    const dialog = document.body.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(dialog).not.toBeNull();
    const confirmBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Remove this provider')!;
    await act(async () => { confirmBtn.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(deleteProviderEntity).toHaveBeenCalledWith('managed:kimi-code');
    expect(connectionRows(container)).toEqual(['openai-api']);
    expect(container.querySelector('[data-connections-attention]')).toBeNull();

    await act(async () => { container.querySelector<HTMLButtonElement>('[data-add-connection]')!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const addPanel = document.body.querySelector<HTMLElement>('[data-add-connection-panel]')!;
    expect(addPanel).not.toBeNull();
    await act(async () => { addPanel.querySelector<HTMLButtonElement>('[data-first-run-lane="account"]')!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(addPanel.querySelector('[data-oauth-method="kimi-code"]')).not.toBeNull();
  });

  it('renders plugin-owned providers with readiness states, plugin filter chip, read-only model rows, panel links, and zero API-key inputs', async () => {
    listProviders.mockResolvedValue({
      items: [
        API_PROVIDER,
        {
          id: 'acme-ready',
          type: 'plugin',
          label: 'Acme Ready Bridge',
          status: 'connected',
          has_api_key: false,
          models: ['acme-ready/alpha-1'],
          plugin: {
            plugin_id: 'acme-bridge-plugin',
            panel_id: 'accounts',
            readiness: 'ready',
            account_summary: 'alice@example.test',
            status_text: 'Connected',
            model_count: 1,
          },
        },
        {
          id: 'acme-auth',
          type: 'plugin',
          label: 'Acme Sign-In Bridge',
          status: 'unconfigured',
          has_api_key: false,
          models: [],
          plugin: {
            plugin_id: 'acme-auth-plugin',
            panel_id: 'login',
            readiness: 'auth_required',
            status_text: 'Sign in via plugin panel',
            model_count: 0,
          },
        },
        ...SEARCHABLE_FILLERS,
      ],
    });
    listModels.mockResolvedValue({
      items: [
        { id: 'gpt-4o', provider_id: 'openai-api', remote_id: 'gpt-4o', display_name: 'GPT-4o', max_context_size: 128000 },
        {
          id: 'acme-ready/alpha-1',
          provider_id: 'acme-ready',
          remote_id: 'alpha-1',
          display_name: 'Acme Alpha 1',
          max_context_size: 200000,
          effective_protocol: 'plugin',
          protocol_source: 'plugin',
        },
      ],
    });

    const container = await render();
    const readyRow = container.querySelector<HTMLDetailsElement>('[data-plugin-provider-row="acme-ready"]')!;
    const authRow = container.querySelector<HTMLDetailsElement>('[data-plugin-provider-row="acme-auth"]')!;
    expect(readyRow).not.toBeNull();
    expect(authRow).not.toBeNull();
    expect(readyRow.dataset['connectionKind']).toBe('plugin');
    expect(authRow.dataset['connectionKind']).toBe('plugin');
    expect(readyRow.querySelector('input[type="password"]')).toBeNull();
    expect(authRow.querySelector('input[type="password"]')).toBeNull();
    expect(readyRow.querySelector<HTMLAnchorElement>('[data-plugin-provider-action="acme-ready"]')?.getAttribute('href'))
      .toBe('/settings/plugins?plugin=acme-bridge-plugin&panel=accounts');
    expect(authRow.querySelector<HTMLAnchorElement>('[data-plugin-provider-action="acme-auth"]')?.getAttribute('href'))
      .toBe('/settings/plugins?plugin=acme-auth-plugin&panel=login');

    expect(readyRow.querySelector('[data-plugin-provider-status="ready"] .rounded-full')).toBeNull();
    expect(authRow.querySelector('[data-plugin-provider-status="auth_required"] .bg-amber-rule')).not.toBeNull();

    const attentionRow = container.querySelector<HTMLElement>('[data-attention-row="acme-auth"]');
    expect(attentionRow).not.toBeNull();
    expect(attentionRow?.querySelector<HTMLAnchorElement>('[data-attention-fix="acme-auth"]')?.getAttribute('href'))
      .toBe('/settings/plugins?plugin=acme-auth-plugin&panel=login');
    expect(container.querySelector('[data-attention-row="acme-ready"]')).toBeNull();

    const pluginChip = container.querySelector<HTMLButtonElement>('[data-list-filter="plugin"]');
    const apiChip = container.querySelector<HTMLButtonElement>('[data-list-filter="api"]');
    expect(pluginChip).not.toBeNull();
    expect(apiChip).not.toBeNull();
    await act(async () => { pluginChip!.click(); });
    expect(connectionRows(container)).toEqual(['acme-ready', 'acme-auth']);
    await act(async () => { apiChip!.click(); });
    expect(connectionRows(container)).not.toContain('acme-ready');
    expect(connectionRows(container)).not.toContain('acme-auth');
    expect(connectionRows(container)).toContain('openai-api');
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-list-filter="all"]')!.click(); });

    setDefaultModel.mockResolvedValue({ default_model: 'acme-ready/alpha-1' });
    const readyRowAfterFilter = container.querySelector<HTMLDetailsElement>('[data-plugin-provider-row="acme-ready"]')!;
    await act(async () => { readyRowAfterFilter.open = true; });
    const modelRow = readyRowAfterFilter.querySelector<HTMLElement>('[data-plugin-model-row="acme-ready/alpha-1"]')!;
    expect(modelRow).not.toBeNull();
    expect(modelRow.querySelector('[data-detail-trigger]')).toBeNull();
    const starBtn = modelRow.querySelector<HTMLButtonElement>('button[aria-pressed]')!;
    expect(starBtn).not.toBeNull();
    await act(async () => { starBtn.click(); });
    expect(setDefaultModel).toHaveBeenCalledWith('acme-ready/alpha-1');
    expect(getModel).not.toHaveBeenCalled();

    const deepLinked = await render(<ProvidersSection />, ['/settings/ai?tab=providers&model=acme-ready%2Falpha-1']);
    expect(deepLinked.querySelector('[data-model-row-editor]')).toBeNull();
    expect(getModel).not.toHaveBeenCalled();
  });
});
