import type { ModelCatalogItem } from '@kiki/protocol';
import { describe, expect, it } from 'vitest';

import { buildCatalogModelOptions, groupPickerModels } from './modelSelectOptions';

const models: ModelCatalogItem[] = [
  { id: 'bound', provider_id: 'hidden', remote_id: 'bound', max_context_size: 8192 },
  { id: 'sibling', provider_id: 'hidden', remote_id: 'sibling', max_context_size: 8192 },
  { id: 'disabled', provider_id: 'visible', remote_id: 'disabled', max_context_size: 8192, enabled: false },
  { id: 'available', provider_id: 'visible', remote_id: 'available', max_context_size: 8192 },
];
const t = (key: string) => key;

describe('conversation model picker catalog', () => {
  it('sorts provider and model display copies by picker switch, natural full name and ID', () => {
    const names = new Map([
      ['a10', 'Acme Cloud 10'], ['a2-z', 'acme cloud 2'], ['a2-a', 'Acme Cloud 2'],
      ['zhang', '张家'], ['chen', '陈家'], ['disabled-provider', 'AAA'],
    ]);
    const catalog = [
      ['disabled-provider', 'unavailable', 'AAA'], ['zhang', 'zhang-1', 'Z1'],
      ['a2-z', 'other-account', 'M1'], ['a2-a', 'm10', 'Model 10'],
      ['a2-a', 'm2-z', 'model 2'], ['chen', 'chen-1', 'C1'], ['a10', 'acme-ten', 'M1'],
      ['a2-a', 'm2-a', 'Model 2'], ['a2-a', 'disabled-model', 'AAA'],
    ].map(([provider, id, name]): ModelCatalogItem => ({
      id: id!, provider_id: provider!, remote_id: id!, display_name: name, max_context_size: 8192,
      enabled: id !== 'disabled-model',
    }));
    const originalIds = catalog.map(({ id }) => id);
    const groupLabel = (providerId: string) => names.get(providerId)!;
    const disabledProviders = new Set(['disabled-provider']);
    const groups = groupPickerModels(catalog, groupLabel, disabledProviders);
    expect(groups.map(({ id }) => id)).toEqual(['chen', 'zhang', 'a2-a', 'a2-z', 'a10', 'disabled-provider']);
    expect(groups.find(({ id }) => id === 'a2-a')?.models.map(({ id }) => id)).toEqual(['m2-a', 'm2-z', 'm10', 'disabled-model']);
    expect(buildCatalogModelOptions(catalog, t, { groupLabel, disabledProviders }).map(({ value }) => value)).toEqual([
      'chen-1', 'zhang-1', 'm2-a', 'm2-z', 'm10', 'other-account', 'acme-ten',
    ]);
    expect(catalog.map(({ id }) => id)).toEqual(originalIds);
  });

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
