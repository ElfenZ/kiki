import type { KikiClient } from '../lib/client';
import { disabledModelPickerProviders, isModelPickerEnabled } from '../components/modelSelectOptions';

export async function loadMobileModelPicker(client: KikiClient) {
  const [models, providers] = await Promise.all([client.listModels(), client.listProviders()]);
  const disabledProviders = disabledModelPickerProviders(providers.items);
  return models.items.map((model) => isModelPickerEnabled(model, disabledProviders) ? model : { ...model, enabled: false });
}
