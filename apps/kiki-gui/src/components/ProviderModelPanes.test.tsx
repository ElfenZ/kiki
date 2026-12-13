// @vitest-environment jsdom

import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiscoveredModel } from '@kiki/protocol';
import type { ProviderDraft } from '@kiki/session-core/settings';
import { I18nProvider } from '../i18n';
import type { ModelSpec } from '../lib/useModelSpecs';
import { blankProviderDraft, ProviderFields } from './ProviderFields';
import { matchModelSpec } from './providerModelSpecs';
import type { ModelProtocolChoice } from './settings/modelProtocolDraft';

const { discover } = vi.hoisted(() => ({ discover: vi.fn<() => Promise<DiscoveredModel[]>>() }));
const astra: ModelSpec = { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', provider: 'openai', source: 'official', context: 1_050_000, input: 922_000, output: 128_000, capabilities: ['thinking'] };
const sol: ModelSpec = { id: 'gpt-6.3-sol', name: 'GPT-6.3 Sol', provider: 'openai', source: 'models.dev', context: 500_000, output: 64_000 };
const shadowAstra: ModelSpec = { ...astra, provider: 'gateway', source: 'models.dev', context: 500_000, output: 32_000 };
const specs = [shadowAstra, astra, sol];
vi.mock('../lib/useModelSpecs', () => ({ useModelSpecs: () => ({ specs }) }));
vi.mock('../state/connection', () => {
  const connection = { client: { discoverProviderDraft: discover } };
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

function Harness({ start, initialModelId }: { start: ProviderDraft; initialModelId?: string }) {
  const [draft, setDraft] = useState(start);
  const [protocols, setProtocols] = useState<readonly ModelProtocolChoice[]>([]);
  current = draft;
  return <QueryClientProvider client={queryClient}><I18nProvider>
    <ProviderFields draft={draft} hasStoredKey={initialModelId !== undefined} refreshProviderId={initialModelId ? draft.id : undefined}
      initialModelId={initialModelId} modelProtocols={protocols} onModelProtocolsChange={setProtocols} onChange={setDraft}
      renderModelSettings={(id) => <div data-extra-settings={id} />} />
  </I18nProvider></QueryClientProvider>;
}

const byText = (text: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === text)!;
const inputFor = (label: string, scope: ParentNode = container) => [...scope.querySelectorAll('label')].find((node) => node.textContent?.trim() === label)!.control as HTMLInputElement;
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
    await click(byText('Test connection & pull models'));
    const search = inputFor('Search available models');
    await type(search, 'astra');
    await click(inputFor('6.3 Astra'));
    await type(search, 'third-party');
    await click(inputFor('third-party/model'));
    await click(byText('Add selected (2)'));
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
    await click(byText('Test connection & pull models'));
    expect(discover).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'edge', baseUrl: '', apiKey: '' }));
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
    expect(byText('Fill empty fields').disabled).toBe(true); // The empty output is an explicit manual edit.
    await click(container.querySelector('[aria-label="Apply: Display name"]')!);
    await click(apply);
    expect(current.models[0]?.displayName).toBe(sol.name);
    await click(byText('Back to selected models'));
    expect(container.querySelector('[data-provider-model-detail]')).toBeNull();
    expect(document.activeElement?.textContent).toContain(sol.name);
  });

  it('drops a late discovery for the previous target and still allows manual add', async () => {
    let finish!: (models: DiscoveredModel[]) => void;
    discover.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    await act(async () => root.render(<Harness start={blank()} />));
    await click(byText('Test connection & pull models'));
    const base = container.querySelector<HTMLInputElement>('#provider-field-base-url')!;
    await type(base, 'https://replacement.example.test/v1');
    await act(async () => finish([{ remote_id: 'stale-model' }]));
    expect(container.textContent).not.toContain('stale-model');
    await type(inputFor('Model ID'), 'manual-id');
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
  expect(matchModelSpec([sol, { ...sol, provider: 'another', context: 800_000 }], sol.id)).toBeUndefined();
});
