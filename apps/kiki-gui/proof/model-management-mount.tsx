import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '../src/i18n';
import { ExecutionSelect } from '../src/components/harness/ExecutionSelect';
import { ProviderFields, blankProviderDraft } from '../src/components/ProviderFields';
import { ConnectionScope, type ConnectionValue } from '../src/state/connection';
import type { KikiClient } from '../src/lib/client';
import type { ModelCatalogItem } from '@kiki/protocol';
import type { ModelProtocolChoice } from '../src/components/settings/modelProtocolDraft';
import '../src/index.css';
import '../src/styles/motion.css';

const groups = ['XTD', 'UM-CC', 'CheapRouter-enterprise-region-East', 'CheapRouter-enterprise-region-West'];
const models = groups.flatMap((provider_id, group) => Array.from({ length: 12 }, (_, index) => ({ id: `${provider_id}/model-${index}`, provider_id, remote_id: `model-${index}`, display_name: `Model ${group + 1}.${index + 1}`, max_context_size: 128000, capabilities: ['text_in', 'text_out'], support_efforts: ['low', 'high'] }))) as ModelCatalogItem[];
const client = {
  listProviders: async () => ({ items: [] }), listOAuthMethods: async () => [], listModels: async () => ({ items: models }),
  getCatalogProvider: async () => ({ models: models.slice(0, 12).map((model) => ({ id: model.remote_id, name: model.display_name, max_context_size: model.max_context_size, capabilities: model.capabilities, support_efforts: model.support_efforts, reasoning: true })) }),
  getConfig: async () => ({}), listIdentityProfiles: async () => ({ items: [] }),
} as unknown as KikiClient;
const connection = { connectionId: 'proof', scopeId: 'proof', client } as ConnectionValue;
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
function Mount() {
  const [model, setModel] = useState(models[24]!.id);
  const [draft, setDraft] = useState(() => ({ ...blankProviderDraft(), id: 'example', baseUrl: 'https://api.example.test/v1', models: [] }));
  const [protocols, setProtocols] = useState<readonly ModelProtocolChoice[]>([]);
  return <main className="mx-auto max-w-4xl p-6 text-ink">
    <section className="relative flex h-[540px] items-end rounded-xl border border-hairline bg-paper p-4">
      <ExecutionSelect choice={{ executor: 'native', profile: undefined, overrides: undefined }} catalog={[]} profiles={[]} nativeLabel="Kiki" models={models} currentModel={model} onChange={() => {}} onChangeModel={(next) => { if (next) setModel(next); }} />
    </section>
    <section className="mt-6 rounded-xl border border-hairline bg-panel p-4"><ProviderFields draft={draft} onChange={setDraft} hasStoredKey={false} modelProtocols={protocols} onModelProtocolsChange={setProtocols} catalogModels={models.slice(0, 12).map((item) => ({ remoteId: item.remote_id, name: item.display_name, maxContextSize: item.max_context_size, capabilities: item.capabilities ?? [], supportEfforts: item.support_efforts ?? [], source: 'directory' }))} /></section>
  </main>;
}
createRoot(document.querySelector('#root')!).render(<QueryClientProvider client={queryClient}><ConnectionScope value={connection}><MemoryRouter><I18nProvider><Mount /></I18nProvider></MemoryRouter></ConnectionScope></QueryClientProvider>);
