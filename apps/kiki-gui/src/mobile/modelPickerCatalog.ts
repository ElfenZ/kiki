import type { KikiClient } from '../lib/client';

export async function loadMobileModelPicker(client: KikiClient) {
  const [models, providers] = await Promise.all([client.listModels(), client.listProviders()]);
  const disabledProviders = new Set(providers.items.filter((provider) => provider.enabled === false).map((provider) => provider.id));
  return models.items.map((model) => disabledProviders.has(model.provider_id) ? { ...model, enabled: false } : model);
}
