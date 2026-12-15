export const PROVIDER_ID = 'edge-z';
export const ASTRA_ID = 'gpt-6.3-astra';
export const ASTRA_LIMITS = { context: 1_050_000, input: 922_000, output: 128_000 };
export const SOL_ID = 'gpt-6.3-sol';
// Synthetic Sol values distinguish it from Astra without claiming vendor limits.
export const SOL_LIMITS = { context: 200_000, input: 168_000, output: 32_000 };
export const NEW_PROVIDER_URL = 'https://proof-new.example.test/v1';
export const newProviderModels = [{ remote_id: 'proof-new-chat', display_name: 'Proof New Chat' }];
export const PROVIDER_ORDER = ['edge-cn-an', 'edge-cn', 'edge-z', 'edge-a', 'edge-b', 'edge-g', 'edge-paused', 'edge-paused-d'];
export const SAVED_MODEL = { remote_id: 'gpt-6.2-astra', display_name: 'GPT‑6.2 Astra', max_context_size: 262_144 };
export const ALTERNATE_MODEL = { id: 'edge-a/proof-default', provider_id: 'edge-a', remote_id: 'proof-default', display_name: 'Proof Alternate Default', max_context_size: 65_536, enabled: true };

const pickerModels = [ALTERNATE_MODEL, ...Array.from({ length: 6 }, (_, index) => ({
  ...ALTERNATE_MODEL, id: `edge-a/proof-option-${index + 1}`, remote_id: `proof-option-${index + 1}`, display_name: `Proof Option ${index + 1}`,
}))];

const providers = [
  { id: 'edge-a', label: 'Atlas 10', enabled: true, status: 'connected' },
  { id: 'edge-paused', label: 'Atlas 1', enabled: false, status: 'connected' },
  { id: 'edge-cn', label: '北辰', enabled: true, status: 'connected' },
  { id: 'edge-cn-an', label: '安澜', enabled: true, status: 'connected' },
  { id: 'edge-paused-d', label: 'Delta', enabled: false, status: 'connected' },
  { id: 'edge-g', label: 'Gemini Edge', enabled: true, status: 'connected' },
  { id: 'edge-b', label: 'Beacon', enabled: true, status: 'connected' },
  { id: PROVIDER_ID, label: 'atlas 2', enabled: true, status: 'error' },
].map((provider) => ({
  ...provider,
  type: 'openai_responses',
  base_url: `https://${provider.id}.example.test/v1`,
  has_api_key: true,
  model_source: 'discover',
  models: provider.id === PROVIDER_ID ? [`${PROVIDER_ID}/${SAVED_MODEL.remote_id}`]
    : provider.id === ALTERNATE_MODEL.provider_id ? pickerModels.map(({ id }) => id) : [],
}));
const defaultModel = `${PROVIDER_ID}/${SAVED_MODEL.remote_id}`;
const fixtureCatalogTime = Date.UTC(2026, 11, 13, 4);

// Discovery supplies IDs and names, deliberately without limits. Only the
// separate specs endpoint can supply the three Astra values to the draft.
const discovered = [
  { remote_id: SOL_ID, display_name: 'GPT-6.3 Sol' },
  { remote_id: ASTRA_ID, display_name: 'GPT-6.3 Astra' },
  ...Array.from({ length: 125 }, (_, index) => {
    const n = 125 - index;
    return { remote_id: `fixture-model-${n}`, display_name: `Fixture Model ${n}` };
  }),
];
export const modelSpecs = {
  specs: [
    { id: SAVED_MODEL.remote_id, name: SAVED_MODEL.display_name, provider: 'OpenAI', context: SAVED_MODEL.max_context_size, source: 'models.dev' },
    { id: ASTRA_ID, name: 'GPT-6.3 Astra', provider: 'OpenAI', ...ASTRA_LIMITS, capabilities: ['thinking', 'tool_use', 'image_in'], efforts: ['medium', 'high'], source: 'official' },
    { id: SOL_ID, name: 'GPT-6.3 Sol', provider: 'Fixture', ...SOL_LIMITS, source: 'models.dev' },
  ],
  last_success: fixtureCatalogTime,
  refresh_due: false,
  refreshing: false,
  failed: false,
};

export default {
  config: {
    default_provider: PROVIDER_ID,
    default_model: defaultModel,
    default_permission_mode: 'manual',
    providers: Object.fromEntries(providers.map(({ id, type, base_url, enabled, has_api_key }) => [id, { type, base_url, enabled, has_api_key }])),
  },
  providers,
  models: [{ id: defaultModel, provider_id: PROVIDER_ID, ...SAVED_MODEL, enabled: true }, ...pickerModels],
  discoveredModels: [{ provider_id: PROVIDER_ID, fetched_at: fixtureCatalogTime, attempted_at: fixtureCatalogTime, models: discovered }],
  providerHealth: [{ provider_id: PROVIDER_ID, model_id: defaultModel, ok: false, checked_at: fixtureCatalogTime, duration_ms: 200, error_code: 'request_failed', http_status: 401 }],
  catalogProviders: [],
  oauthMethods: [],
  auth: { ready: true, providers_count: providers.length, default_model: defaultModel, managed_provider: null },
  workspaces: [],
  sessions: [],
  snapshots: {},
};
