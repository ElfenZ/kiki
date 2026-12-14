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
    <ProviderFields draft={draft} navigation={navigation} hasStoredKey={initialModelId !== undefined} refreshProviderId={initialModelId || managed || oauthRefresh ? draft.id : undefined}
      managed={managed} oauthRefresh={oauthRefresh} onRefreshed={onRefreshed}
      initialModelId={initialModelId} modelProtocols={protocols} onModelProtocolsChange={setProtocols} onChange={setDraft}
      renderModelToggle={(id) => <div data-extra-settings={id} />} />
  </I18nProvider></QueryClientProvider>;
}

const byText = (text: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === text)!;
const inputFor = (label: string, scope: ParentNode = container) => [...scope.querySelectorAll('label')].find((node) => (node.textContent?.trim() === label || node.querySelector('span')?.textContent?.trim() === label))!.control as HTMLInputElement;
const addInput = () => container.querySelector<HTMLInputElement>('[aria-label="Search or enter a model ID"]')!;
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
  it('keeps multi-selection across searches, applies individual specs and leaves directory IDs off the available list', async () => {
    discover.mockResolvedValue([
      { remote_id: '6.3 Astra', max_input_size: 64_000, max_output_size: 64_000, capabilities: [] },
      { remote_id: 'third-party/model' },
    ]);
    await act(async () => root.render(<Harness start={blank()} />));
    await click(byText('Get model list'));
    const search = addInput();
    await type(search, 'astra');
    await click(inputFor('6.3 Astra'));
    await type(search, 'third-party');
    await click(inputFor('third-party/model'));
    await click(byText('Add selected (2)'));
    expect(byText('Model list results (0)').getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[data-provider-model-detail-view=preview] [data-provider-model-heading]')?.textContent).toBe(astra.name);
    expect(current.models).toHaveLength(2);
    expect(current.models.find((item) => item.remoteId === '6.3 Astra')).toMatchObject({
      displayName: astra.name, maxContextSize: 1_050_000, maxInputSize: 64_000, maxOutputSize: 64_000, capabilities: [],
    });
    expect(current.models.some((item) => item.remoteId === sol.id)).toBe(false);
    await click([...container.querySelectorAll('button')].find((button) => button.textContent?.includes(astra.name))!);
    expect(container.querySelector('[data-extra-settings]')).toBeNull();
    expect(container.querySelector('[aria-label="Apply: Maximum input"]')).toBeNull();
    expect(container.querySelector('[aria-label="Apply: Capabilities"]')).toBeNull();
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
    await click(byText('Get model list'));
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
    await click(byText('Back to added models'));
    expect(container.querySelector('[data-provider-model-detail-view=active]')).toBeNull();
    expect(document.activeElement?.textContent).toContain(sol.name);
  });

  it('pulls managed Codex suggestions from the local OAuth cache without API-key discovery', async () => {
    const id = 'managed:openai-codex';
    refreshProvider.mockResolvedValue({
      changed: [], failed: [], unchanged: [],
      discovered: [{ provider_id: id, source: 'local_codex_cache', fetched_at: null, attempted_at: 1, models: [{ remote_id: sol62.id, max_input_size: 64_000 }] }],
    });
    queryClient.setQueryData(['discovered-models'], { items: [] });
    await act(async () => root.render(<Harness start={{ ...blank(), id, baseUrl: '' }} managed />));
    await click(byText('Get model list'));
    expect(discover).not.toHaveBeenCalled();
    expect(refreshProvider).toHaveBeenCalledWith(id, undefined);
    expect(queryClient.getQueryState(['discovered-models'])?.isInvalidated).toBe(true);
    expect(container.textContent).toMatch(/Codex.{0,25}cache/i);
    await click(inputFor(sol62.id));
    await click(byText('Add selected (1)'));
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
    await click(byText('Get model list'));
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
    await click(byText('获取模型列表'));
    await click(inputFor(astra.id));
    await click(byText('添加所选 (1)'));
    const detail = container.querySelector('[data-provider-model-detail]')!;
    expect(inputFor('上下文窗口', detail).value).toBe('1,050,000');
    expect(inputFor('最大输入', detail).value).toBe('922,000');
    expect(inputFor('最大输出', detail).value).toBe('128,000');
    const specSummary = detail.querySelector('[data-model-spec-comparison] summary');
    expect(specSummary?.textContent).toContain('参数已与参考规格一致');
    expect(specSummary?.textContent).not.toContain('查看并套用');
    expect(container.querySelector('[data-provider-model-add]')?.classList.contains('hidden')).toBe(true);
    const moreSettings = detail.querySelector<HTMLDetailsElement>('[data-provider-model-more]')!;
    await act(async () => { moreSettings.open = true; });
    expect(moreSettings.textContent).toContain('沿用供应商协议');
    expect(moreSettings.textContent).toContain('继承供应商设置');
    expect(moreSettings.textContent).not.toContain('提供商');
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

  it('focuses the next added row after menu removal, or the list heading after the last row', async () => {
    const start = blank();
    start.models = ['a-first', 'b-last'].map((remoteId) => ({
      id: `edge/${remoteId}`, remoteId, maxContextSize: 250_000,
      displayName: '', capabilities: [], supportEfforts: [], requestIdentityChoice: 'inherit',
      requestIdentityOverridesJson: '', imageAcceptedTypes: null, imageConvertUnsupported: null,
    }));
    await act(async () => root.render(<Harness start={start} />));
    const row = (name: string) => [...container.querySelectorAll<HTMLButtonElement>('[data-provider-model-row]')]
      .find((item) => item.textContent?.startsWith(name))!;
    const removeActive = async () => {
      const more = container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!;
      await click(more);
      const remove = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === 'Remove')!;
      await act(async () => remove.click());
    };
    const first = row('a-first');
    await click(first);
    await vi.waitFor(() => expect(document.activeElement).toBe(container.querySelector('[data-provider-model-heading]')));
    expect(first.closest('section')?.classList.contains('hidden')).toBe(true);
    await removeActive();
    expect(document.activeElement).toBe(row('b-last'));
    await click(row('b-last'));
    await removeActive();
    expect(document.activeElement?.textContent).toBe('Added models 0');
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
    await click(byText('Show more'));
    expect(rows()).toHaveLength(120);
  });

  it('drops a late discovery for the previous target and still allows manual add', async () => {
    let finish!: (models: DiscoveredModel[]) => void;
    discover.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    await act(async () => root.render(<Harness start={blank()} />));
    await click(byText('Get model list'));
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
