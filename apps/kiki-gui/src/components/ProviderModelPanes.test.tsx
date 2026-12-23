// @vitest-environment jsdom

import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiscoveredModel, RefreshProviderModelsResponse } from '@kiki/protocol';
import type { ProviderDraft } from '@kiki/session-core/settings';
import { I18nProvider } from '../i18n';
import type { ModelSpec } from '../lib/useModelSpecs';
import { blankProviderDraft, ProviderFields, useProviderFieldNavigation } from './ProviderFields';
import { matchModelSpec } from './providerModelSpecs';
import type { ModelProtocolChoice } from './settings/modelProtocolDraft';

const { discover, refreshProvider } = vi.hoisted(() => ({
  discover: vi.fn<() => Promise<DiscoveredModel[]>>(),
  refreshProvider: vi.fn<() => Promise<RefreshProviderModelsResponse>>(),
}));
const astra: ModelSpec = { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', provider: 'openai', source: 'official', context: 1_050_000, input: 922_000, output: 128_000, capabilities: ['thinking'] };
const sol: ModelSpec = { id: 'gpt-6.3-sol', name: 'GPT-6.3 Sol', provider: 'openai', source: 'models.dev', context: 500_000, output: 64_000 };
const shadowAstra: ModelSpec = { ...astra, provider: 'gateway', source: 'models.dev', context: 500_000, output: 32_000 };
const sol62: ModelSpec = { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', provider: 'openai', source: 'models.dev', context: 1_050_000, input: 922_000, output: 128_000 };
const vivgridSol: ModelSpec = { ...sol62, provider: 'vivgrid', context: 1_000_000, input: undefined };
const conflicting: ModelSpec[] = [
  { id: 'vendor/chat-v1', name: 'Gateway A', provider: 'gateway-a', source: 'models.dev', context: 100_000 },
  { id: 'vendor/chat-v1', name: 'Gateway B', provider: 'gateway-b', source: 'models.dev', context: 200_000 },
];
const specs = [shadowAstra, astra, sol, vivgridSol, sol62, ...conflicting];
vi.mock('../lib/useModelSpecs', () => ({ useModelSpecs: () => ({ specs }) }));
vi.mock('../state/connection', () => {
  const connection = { client: { discoverProviderDraft: discover, refreshProvider } };
  return { useConnection: () => connection };
});

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
let current: ProviderDraft;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('navigator', { language: 'en-US' });
  discover.mockReset();
  refreshProvider.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  queryClient.clear();
  vi.unstubAllGlobals();
});

function Harness({ start, initialModelId, managed, oauthRefresh, onRefreshed }: {
  start: ProviderDraft;
  initialModelId?: string;
  managed?: boolean;
  oauthRefresh?: boolean;
  onRefreshed?: () => Promise<void>;
}) {
  const [draft, setDraft] = useState(start);
  const [protocols, setProtocols] = useState<readonly ModelProtocolChoice[]>([]);
  const navigation = useProviderFieldNavigation('models');
  current = draft;
  return <QueryClientProvider client={queryClient}><I18nProvider>
    <ProviderFields draft={draft} baseline={start} navigation={navigation} hasStoredKey={initialModelId !== undefined} refreshProviderId={initialModelId || managed || oauthRefresh ? draft.id : undefined}
      managed={managed} oauthRefresh={oauthRefresh} onRefreshed={onRefreshed}
      initialModelId={initialModelId} modelProtocols={protocols} onModelProtocolsChange={setProtocols} onChange={setDraft}
      renderModelToggle={(id) => <div data-extra-settings={id} />} />
  </I18nProvider></QueryClientProvider>;
}

const byText = (text: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === text)!;
const inputFor = (label: string, scope: ParentNode = container) => [...scope.querySelectorAll('label')].find((node) => (node.control?.getAttribute('aria-label') === label || node.textContent?.trim() === label || node.querySelector('span')?.textContent?.trim() === label))!.control as HTMLInputElement;
const addInput = () => container.querySelector<HTMLInputElement>('[aria-label="Search models or enter an ID"]')!;
const click = async (button: HTMLElement) => { await act(async () => button.click()); };
const type = async (input: HTMLInputElement, value: string) => {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setValue.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const blank = () => ({ ...blankProviderDraft(), id: 'edge', baseUrl: 'https://example.test/v1' });

describe('ProviderFields model management', () => {
  it('updates the draft on each check or uncheck and leaves directory IDs off the available list', async () => {
    discover.mockResolvedValue([
      { remote_id: '6.3 Astra', max_input_size: 64_000, max_output_size: 64_000, capabilities: [] },
      { remote_id: 'third-party/model' },
    ]);
    await act(async () => root.render(<Harness start={blank()} />));
    await click(byText('Get models'));
    const search = addInput();
    await type(search, 'astra');
    await click(inputFor('6.3 Astra'));
    await type(search, 'third-party');
    await click(inputFor('third-party/model'));
    expect(inputFor('third-party/model').checked).toBe(true);
    expect(container.querySelector('[data-provider-model-detail-view]')).toBeNull();
    expect(current.models).toHaveLength(2);
    expect(current.models.find((item) => item.remoteId === '6.3 Astra')).toMatchObject({
      displayName: astra.name, maxContextSize: 1_050_000, maxInputSize: 64_000, maxOutputSize: 64_000, capabilities: [],
    });
    expect(current.models.some((item) => item.remoteId === sol.id)).toBe(false);
    const summary = () => container.querySelector('[data-model-spec-comparison] summary')?.textContent;
    expect(inputFor('third-party/model').labels?.[0]?.textContent).toBe('third-party/model');
    await click([...container.querySelectorAll<HTMLElement>('[data-provider-model-row]')].find((button) => button.textContent?.includes(astra.name))!);
    const workbench = container.querySelector('[data-provider-model-workbench]')!;
    expect(workbench.nextElementSibling?.getAttribute('data-provider-model-detail-view')).toBe('active');
    // Discovery supplied different input/output ceilings and an explicit empty capabilities list.
    expect(summary()).toContain('3 fields differ from the reference specs');
    await click(inputFor('third-party/model'));
    expect(current.models.map((model) => model.remoteId)).toEqual(['6.3 Astra']);
    expect(workbench.nextElementSibling?.getAttribute('data-provider-model-detail-view')).toBe('active');
    expect(container.querySelector('[data-extra-settings]')).toBeNull();
    expect(container.querySelector('[aria-label="Apply: Maximum input"]')).toBeNull();
    expect(container.querySelector('[aria-label="Apply: Capabilities"]')).toBeNull();
  });

  it.each(['button', 'Enter'])('adds the real remote ID for an exact display-name match via %s', async (method) => {
    discover.mockResolvedValue([{ remote_id: astra.id, display_name: astra.name }]);
    await act(async () => root.render(<Harness start={blank()} />));
    await click(byText('Get models'));
    await type(addInput(), astra.name);
    expect(container.querySelector('[data-provider-model-results] label')?.textContent).toBe(`${astra.name}${astra.id}`);
    const add = container.querySelector<HTMLButtonElement>(`button[aria-label="Add ${astra.id}"]`)!;
    expect(add).not.toBeNull();
    if (method === 'button') await click(add);
    else await act(async () => { addInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(current.models.map(({ remoteId }) => remoteId)).toEqual([astra.id]);
  });

  it('requires a choice for identical names or partial searches, and prefers an exact ID over a namesake', async () => {
    discover.mockResolvedValue([
      { remote_id: 'vendor/a', display_name: 'Same model' },
      { remote_id: 'vendor/b', display_name: 'Same model' },
      { remote_id: 'vendor/c', display_name: 'vendor/a' },
    ]);
    await act(async () => root.render(<Harness start={blank()} />));
    await click(byText('Get models'));
    for (const query of ['Same model', 'Same']) {
      await type(addInput(), query);
      expect(container.querySelector('[role="status"]')?.textContent).toContain(query === 'Same model' ? 'Multiple models share this name' : 'Select a model from the results');
      expect(byText('Add')).toBeUndefined();
      expect(byText('Add ID')).toBeUndefined();
      await act(async () => { addInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
      expect(current.models).toHaveLength(0);
    }
    await type(addInput(), 'vendor/a');
    await click(byText('Add'));
    expect(current.models.map(({ remoteId }) => remoteId)).toEqual(['vendor/a']);
  });

  it('lists omitted reference capacities separately from compared fields and names the community reference', async () => {
    const start = blank();
    start.models = [{ id: 'edge/partial', remoteId: 'gpt-6.3-sol', displayName: sol.name, maxContextSize: sol.context!, maxOutputSize: sol.output!,
      capabilities: [], supportEfforts: [], requestIdentityChoice: 'inherit', requestIdentityOverridesJson: '', imageAcceptedTypes: null, imageConvertUnsupported: null }];
    await act(async () => root.render(<Harness start={start} initialModelId="edge/partial" />));
    const summary = container.querySelector('[data-model-spec-comparison] summary')?.textContent;
    expect(summary).toContain('Compared fields match');
    expect(summary).toContain('Reference does not provide: Maximum input');
    expect(summary).toContain(`${sol.name} (${sol.id}) · OpenAI · models.dev`);
    expect(summary).not.toContain('Official');
  });

  it('opens the stored detail, protects manual values when retargeting and applies only an explicitly checked difference', async () => {
    const start = { ...blank(), baseUrl: '' };
    start.models = [{ id: 'edge/saved', remoteId: 'unmatched', maxContextSize: 24_000, displayName: '', capabilities: [], supportEfforts: [],
      requestIdentityChoice: 'inherit', requestIdentityOverridesJson: '', imageAcceptedTypes: null, imageConvertUnsupported: null }];
    await act(async () => root.render(<Harness start={start} initialModelId="edge/saved" />));
    const detail = container.querySelector('[data-provider-model-detail]')!;
    expect(inputFor('Model ID', detail).value).toBe('unmatched');
    expect(container.querySelectorAll('[data-extra-settings="edge/saved"]').length).toBe(1);
    discover.mockResolvedValue([]);
    await click(byText('Get models'));
    expect(discover).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'edge', baseUrl: '', apiKey: '' }));
    expect(refreshProvider).not.toHaveBeenCalled();
    await type(inputFor('Display name', detail), 'My model');
    await type(inputFor('Model ID', detail), astra.id);
    expect(current.models[0]?.remoteId).toBe('unmatched');
    await click(byText('Keep saved values'));
    expect(current.models[0]).toMatchObject({ remoteId: astra.id, maxContextSize: 24_000, capabilities: [] });
    expect(current.models[0]?.maxInputSize).toBeUndefined();
    await click(byText('Fill empty fields'));
    expect(current.models[0]).toMatchObject({ maxInputSize: 922_000, maxContextSize: 24_000, capabilities: [] });
    await type(inputFor('Model ID', detail), '6.3 Astra');
    await click(byText('Apply new specifications'));
    expect(current.models[0]).toMatchObject({ id: 'edge/saved', remoteId: '6.3 Astra', displayName: 'My model', maxContextSize: 1_050_000, maxInputSize: 922_000, maxOutputSize: 128_000 });
    await type(inputFor('Maximum output', detail), '');
    await type(inputFor('Model ID', detail), 'gpt-6.3-sol');
    await click(byText('Use this ID'));
    expect(current.models[0]).toMatchObject({ id: 'edge/saved', remoteId: sol.id, displayName: 'My model', maxContextSize: 500_000 });
    expect(current.models[0]?.maxInputSize).toBeUndefined();
    expect(current.models[0]?.maxOutputSize).toBeUndefined();
    const apply = byText('Apply checked fields');
    expect(apply.disabled).toBe(true);
    expect(byText('Fill empty fields')).toBeUndefined(); // The empty output is an explicit manual edit.
    expect(detail.querySelector('[data-model-spec-comparison] summary')?.textContent).toContain('View differences');
    await click(container.querySelector('[aria-label="Apply: Display name"]')!);
    await click(apply);
    expect(current.models[0]?.displayName).toBe(sol.name);
    await click(container.querySelector<HTMLButtonElement>('[aria-label="Collapse"]')!);
    expect(container.querySelector('[data-provider-model-detail-view=active]')).toBeNull();
    expect(document.activeElement?.textContent).toContain(sol.name);
  });

  it('reserves a retargeted saved model’s local ID against additions and new-model ID edits', async () => {
    discover.mockResolvedValue([{ remote_id: 'old' }, { remote_id: 'new' }]);
    const start = { ...blank(), models: [{ id: 'edge/old', remoteId: 'old', maxContextSize: 24_000, displayName: 'Original',
      capabilities: [], supportEfforts: [], requestIdentityChoice: 'inherit' as const, requestIdentityOverridesJson: '',
      imageAcceptedTypes: null, imageConvertUnsupported: null }] };
    await act(async () => root.render(<Harness start={start} initialModelId="edge/old" />));
    await click(byText('Get models'));
    const detail = container.querySelector('[data-provider-model-detail]')!;
    await type(inputFor('Model ID', detail), 'new');
    await click(byText('Keep saved values'));
    expect(current.models[0]).toMatchObject({ id: 'edge/old', remoteId: 'new', maxContextSize: 24_000 });
    await click(container.querySelector('[data-provider-model-remove]')!);
    expect(inputFor('old').disabled).toBe(true);
    await click(inputFor('old'));
    await type(addInput(), 'old');
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Add old"]')?.disabled).toBe(true);
    await act(async () => { addInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(current.models).toHaveLength(0);
    expect(container.textContent).toContain('Undo its removal');

    await type(addInput(), 'another-model');
    await click(byText('Add ID'));
    const newId = inputFor('Model ID', container.querySelector('[data-provider-model-detail-view="active"]')!);
    await type(newId, ' old ');
    expect(newId.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(newId.getAttribute('aria-describedby')!)?.textContent).toContain('Undo its removal');
    expect(byText('Use this ID').disabled).toBe(true);
    await act(async () => { newId.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(current.models.map((model) => model.remoteId)).toEqual(['another-model']);

    await click(byText('Undo'));
    const original = [...container.querySelectorAll<HTMLButtonElement>('[data-provider-model-row]')]
      .find((row) => row.textContent?.includes('Original'))!;
    await click(original);
    const savedId = inputFor('Model ID', container.querySelector('[data-provider-model-detail-view="active"]')!);
    await type(savedId, 'old');
    expect(savedId.hasAttribute('aria-invalid')).toBe(false);
    await click(byText('Keep saved values'));
    expect(current.models).toHaveLength(2);
    expect(current.models.find((model) => model.id === 'edge/old')).toMatchObject({ remoteId: 'old', maxContextSize: 24_000 });
  });

  it('pulls managed Codex suggestions from the local OAuth cache without API-key discovery', async () => {
    const id = 'managed:openai-codex';
    refreshProvider.mockResolvedValue({
      changed: [], failed: [], unchanged: [],
      discovered: [{ provider_id: id, source: 'local_codex_cache', fetched_at: null, attempted_at: 1, models: [{ remote_id: sol62.id, max_input_size: 64_000 }] }],
    });
    queryClient.setQueryData(['discovered-models'], { items: [] });
    await act(async () => root.render(<Harness start={{ ...blank(), id, baseUrl: '' }} managed />));
    await click(byText('Get models'));
    expect(discover).not.toHaveBeenCalled();
    expect(refreshProvider).toHaveBeenCalledWith(id, undefined);
    expect(queryClient.getQueryState(['discovered-models'])?.isInvalidated).toBe(true);
    expect(container.textContent).toMatch(/Codex.{0,25}cache/i);
    await click(inputFor(sol62.id));
    expect(current.models[0]).toMatchObject({ remoteId: sol62.id, maxContextSize: 1_050_000, maxInputSize: 64_000, maxOutputSize: 128_000 });
  });

  it('reports saved OAuth model additions and removals and refreshes the provider list', async () => {
    const id = 'account';
    const onRefreshed = vi.fn(async () => {});
    refreshProvider.mockResolvedValue({ changed: [{ provider_id: id, provider_name: 'Account', added: 2, removed: 1 }], failed: [], unchanged: [] });
    await act(async () => root.render(<Harness start={{ ...blank(), id }} oauthRefresh onRefreshed={onRefreshed} />));
    await type(addInput(), 'unsaved-model');
    await click(byText('Add ID'));
    const unsaved = current;
    await click(byText('Get models'));
    expect(discover).not.toHaveBeenCalled();
    expect(refreshProvider).toHaveBeenCalledWith(id, undefined);
    expect(onRefreshed).toHaveBeenCalledOnce();
    expect(current).toBe(unsaved);
    expect(container.textContent).toMatch(/2 added.*1 removed/i);
  });

  it('leaves conflicting model specs for the user to choose', async () => {
    await act(async () => root.render(<Harness start={blank()} />));
    await type(addInput(), 'vendor/chat-v1');
    await click(byText('Add ID'));
    expect(current.models[0]).toMatchObject({ remoteId: 'vendor/chat-v1', maxContextSize: 250_000, displayName: '' });
    expect(container.querySelectorAll('[data-model-spec-comparison] [role="group"] button')).toHaveLength(2);
  });

  it('shows Chinese capability and effort labels, formatted capacities, and a toggleable default star', async () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    discover.mockResolvedValue([{ remote_id: astra.id, support_efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }]);
    await act(async () => root.render(<Harness start={blank()} />));
    await click(byText('获取模型'));
    await click(inputFor(astra.id));
    await click(container.querySelector('[data-provider-model-row]')!);
    const detail = container.querySelector('[data-provider-model-detail]')!;
    expect(inputFor('上下文窗口', detail).value).toBe('1,050,000');
    expect(inputFor('最大输入', detail).value).toBe('922,000');
    expect(inputFor('最大输出', detail).value).toBe('128,000');
    const specSummary = detail.querySelector('[data-model-spec-comparison] summary');
    expect(specSummary?.textContent).toContain('已对照字段一致');
    expect(specSummary?.textContent).toContain(`${astra.name} (${astra.id}) · OpenAI · 官方`);
    expect(specSummary?.textContent).not.toContain('参考未提供');
    expect(specSummary?.textContent).toContain('更换规格');
    const advanced = detail.querySelector<HTMLButtonElement>('[data-provider-model-tab="advanced"]')!;
    await click(advanced);
    expect(advanced.getAttribute('aria-selected')).toBe('true');
    const panel = document.getElementById(advanced.getAttribute('aria-controls')!)!;
    expect(panel.textContent).toContain('沿用供应商协议');
    expect(panel.textContent).toContain('继承供应商设置');
    expect(panel.textContent).not.toContain('提供商');
    expect(panel.textContent).toContain('先保存新模型，再回来编辑用量');
    await click(detail.querySelector('[data-provider-model-tab="basic"]')!);
    expect(detail.textContent).toContain('≈ 1.05M');
    expect(byText('始终思考').title).toBe('always_thinking');
    expect(byText('动态加载工具').title).toBe('dynamically_loaded_tools');
    expect(['低', '中', '高', '很高', '最高'].map((label) => byText(label).getAttribute('aria-pressed'))).toEqual(Array(5).fill('true'));
    const star = container.querySelector<HTMLButtonElement>('[data-provider-default-model]')!;
    await click(star);
    expect(star.getAttribute('aria-pressed')).toBe('true');
    expect(current.defaultModel).toBe(astra.id);
    await click(star);
    expect(star.getAttribute('aria-pressed')).toBe('false');
    expect(current.defaultModel).toBe('');
  });

  it('makes row removal keyboard-focusable, moves focus, and restores saved rows with Undo', async () => {
    const start = blank();
    start.models = ['a-first', 'b-last'].map((remoteId) => ({
      id: `edge/${remoteId}`, remoteId, maxContextSize: 250_000,
      displayName: '', capabilities: [], supportEfforts: [], requestIdentityChoice: 'inherit',
      requestIdentityOverridesJson: '', imageAcceptedTypes: null, imageConvertUnsupported: null,
    }));
    await act(async () => root.render(<Harness start={start} />));
    const row = (name: string) => [...container.querySelectorAll<HTMLButtonElement>('[data-provider-model-row]')]
      .find((item) => item.textContent?.startsWith(name))!;
    const remove = (name: string) => container.querySelector<HTMLButtonElement>(`[aria-label="Remove ${name}"]`)!;
    const first = row('a-first');
    await click(first);
    await vi.waitFor(() => expect(document.activeElement).toBe(container.querySelector('[data-provider-model-heading]')));
    const button = remove('a-first');
    expect(button.tabIndex).toBe(0);
    await act(async () => button.focus());
    expect(document.activeElement).toBe(button);
    await click(button);
    expect(document.activeElement).toBe(row('b-last'));
    expect(inputFor('a-first').checked).toBe(false);
    expect(container.querySelector('[data-provider-model-removed]')?.textContent).toContain('Removed');
    await click(byText('Undo'));
    expect(inputFor('a-first').checked).toBe(true);
    expect(document.activeElement).toBe(row('a-first'));
    await click(remove('b-last'));
    expect(document.activeElement?.textContent).toBe('Added models 1');
  });

  it('pages the added list without mounting thousands of rows', async () => {
    const start = blank();
    start.models = Array.from({ length: 10_000 }, (_, index) => ({
      id: `edge/model-${index}`, remoteId: `model-${index}`, maxContextSize: 250_000,
      displayName: '', capabilities: [], supportEfforts: [], requestIdentityChoice: 'inherit',
      requestIdentityOverridesJson: '', imageAcceptedTypes: null, imageConvertUnsupported: null,
    }));
    await act(async () => root.render(<Harness start={start} />));
    const rows = () => container.querySelectorAll('[data-provider-model-row]');
    expect(rows()).toHaveLength(60);
    const left = () => container.querySelectorAll('[data-provider-model-results] input[type=checkbox]');
    expect(left()).toHaveLength(60);
    const added = rows()[0]!.closest('section')!;
    await click([...added.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Show more')!);
    expect(rows()).toHaveLength(120);
    expect(left()).toHaveLength(60);
    await act(async () => root.render(<Harness start={start} initialModelId="edge/model-9999" />));
    await vi.waitFor(() => expect(document.activeElement).toBe(container.querySelector('[data-provider-model-heading]')));
    expect(container.querySelector('[data-provider-model-row][aria-current]')?.textContent).toContain('model-9999');
    expect(rows()).toHaveLength(121);
    await click(container.querySelector<HTMLButtonElement>('[aria-label="Collapse"]')!);
    expect(document.activeElement?.textContent).toContain('model-9999');
  });

  it('drops a late discovery for the previous target and still allows manual add', async () => {
    let finish!: (models: DiscoveredModel[]) => void;
    discover.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    await act(async () => root.render(<Harness start={blank()} />));
    await click(byText('Get models'));
    await click(byText('API & keys'));
    const base = container.querySelector<HTMLInputElement>('#provider-field-base-url')!;
    await type(base, 'https://replacement.example.test/v1');
    await act(async () => finish([{ remote_id: 'stale-model' }]));
    expect(container.textContent).not.toContain('stale-model');
    await click(byText('Models'));
    await type(addInput(), 'manual-id');
    await click(byText('Add ID'));
    expect(current.models[0]?.remoteId).toBe('manual-id');
  });
});

it('only auto-matches exact IDs, the verified alias, or a unique normalized ID', () => {
  expect(matchModelSpec(specs, '6.3 Astra')).toBe(astra);
  expect(matchModelSpec(specs, 'GPT_6.3-ASTRA')).toBe(astra);
  expect(matchModelSpec(specs, 'gpt-6.2-astra')).toBeUndefined();
  expect(matchModelSpec(specs, 'astra')).toBeUndefined();
  expect(matchModelSpec(specs, astra.id)).toBe(astra);
  expect(matchModelSpec([astra, { ...astra, context: 500_000 }], astra.id)).toBeUndefined();
});

it('prefers the unique first-party Sol entry for exact and normalized IDs without crossing versions or variants', () => {
  for (const id of [sol62.id, 'GPT-6.2 Sol', '6.2 sol']) expect(matchModelSpec(specs, id)).toBe(sol62);
  expect(matchModelSpec(specs, '6.3 sol')).toBe(sol);
  expect(matchModelSpec(specs, '6.2 terra')).toBeUndefined();
  for (const suffix of ['pro', 'fast', 'healthcare']) expect(matchModelSpec(specs, `6.2 sol ${suffix}`)).toBeUndefined();
});

it('accepts matching limits without a first-party record, but treats each missing or conflicting limit as ambiguous', () => {
  const row = { ...sol62, provider: 'gateway' };
  const others = { ...row, provider: 'other' };
  expect(matchModelSpec([row, others], 'GPT-6.2 Sol')).toBe(row);
  for (const limit of ['context', 'input', 'output'] as const) {
    expect(matchModelSpec([row, { ...others, [limit]: undefined }], row.id)).toBeUndefined();
  }
});
