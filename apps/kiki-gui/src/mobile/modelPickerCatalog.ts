import type { KikiClient } from '../lib/client';
import { disabledModelPickerProviders, groupPickerModels, isModelPickerEnabled, resolveProviderGroupLabel } from '../components/modelSelectOptions';

export async function loadMobileModelPicker(client: KikiClient) {
  const [models, providers, methods] = await Promise.all([
    client.listModels(),
    client.listProviders(),
    // Sign-in labels are optional; a failure here doesn't make model availability unknown.
    client.listOAuthMethods().catch(() => undefined),
  ]);
  const disabledProviders = disabledModelPickerProviders(providers.items);
  const items = models.items.map((model) => isModelPickerEnabled(model, disabledProviders) ? model : { ...model, enabled: false });
  const groups = groupPickerModels(items.filter((model) => model.enabled !== false), resolveProviderGroupLabel(providers.items, methods), disabledProviders);
  return { items, groups };
}
