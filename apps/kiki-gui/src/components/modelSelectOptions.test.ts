import type { ModelCatalogItem } from '@kiki/protocol';
import { describe, expect, it } from 'vitest';

import { buildCatalogModelOptions } from './modelSelectOptions';

const models: ModelCatalogItem[] = [
  { id: 'bound', provider_id: 'hidden', remote_id: 'bound', max_context_size: 8192 },
  { id: 'sibling', provider_id: 'hidden', remote_id: 'sibling', max_context_size: 8192 },
  { id: 'disabled', provider_id: 'visible', remote_id: 'disabled', max_context_size: 8192, enabled: false },
  { id: 'available', provider_id: 'visible', remote_id: 'available', max_context_size: 8192 },
];
const t = (key: string) => key;

describe('conversation model picker availability', () => {
  it('hides disabled entries, retaining an unavailable current model without allowing selection', () => {
    const currentId = 'bound';
    const disabledProviders = new Set(['hidden']);
    const options = buildCatalogModelOptions(models, t, { currentId, disabledProviders });
    expect(options.map(({ value }) => value)).toEqual(['bound', 'available']);
    expect(options[0]).toMatchObject({ disabled: true, group: undefined, badges: expect.arrayContaining([
      expect.objectContaining({ label: 'composer.modelDisabled' }),
    ]) });
    expect(options[1]).toMatchObject({ group: 'visible' });
    expect(buildCatalogModelOptions(models, t, { currentId, disabledProviders: new Set() }).map(({ value }) => value))
      .toEqual(['bound', 'sibling', 'available']);
  });
});
