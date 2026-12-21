import { describe, expect, it } from 'vitest';

import {
  CUSTOM_REGISTRY_MODEL_FIELDS,
  MANAGED_KIMI_MODEL_FIELDS,
  mergeRefreshedModelAlias,
} from '../src/model-alias-merge';

describe('mergeRefreshedModelAlias', () => {
  it.each(['low', undefined])('keeps catalog-authored efforts and the stored default %s across refresh', (defaultEffort) => {
    const remote = { provider: 'example', model: 'chat', maxContextSize: 262144, supportEfforts: ['high'], defaultEffort: 'high' };
    const merged = mergeRefreshedModelAlias({
      provider: 'example', model: 'chat', maxContextSize: 131072,
      thinkingEffortsConfigured: true, supportEfforts: ['low'], defaultEffort,
    }, remote, MANAGED_KIMI_MODEL_FIELDS);
    expect(merged.maxContextSize).toBe(262144);
    expect(merged.supportEfforts).toEqual(['low']);
    expect(merged.defaultEffort).toBe(defaultEffort);
    if (defaultEffort === undefined) expect(merged).not.toHaveProperty('defaultEffort');
  });
  it('preserves overrides while refreshing managed fields', () => {
    const merged = mergeRefreshedModelAlias(
      {
        provider: 'managed:kimi-code',
        model: 'kimi-k2',
        maxContextSize: 262144,
        supportEfforts: ['low'],
        overrides: { supportEfforts: ['low'] },
      },
      {
        provider: 'managed:kimi-code',
        model: 'kimi-k2',
        maxContextSize: 262144,
        supportEfforts: ['low', 'high', 'max'],
      },
      MANAGED_KIMI_MODEL_FIELDS,
    );

    expect(merged.supportEfforts).toEqual(['low', 'high', 'max']);
    expect(merged.overrides).toEqual({ supportEfforts: ['low'] });
  });

  it('drops managed top-level fields when upstream stops declaring them', () => {
    const merged = mergeRefreshedModelAlias(
      {
        provider: 'managed:kimi-code',
        model: 'kimi-k2',
        maxContextSize: 262144,
        supportEfforts: ['low'],
      },
      {
        provider: 'managed:kimi-code',
        model: 'kimi-k2',
        maxContextSize: 262144,
      },
      MANAGED_KIMI_MODEL_FIELDS,
    );

    expect(merged.supportEfforts).toBeUndefined();
  });

  it('refreshes custom-registry supportEfforts from upstream', () => {
    const merged = mergeRefreshedModelAlias(
      {
        provider: 'registry',
        model: 'gpt-5.5',
        maxContextSize: 131072,
        supportEfforts: ['low', 'high'],
      },
      {
        provider: 'registry',
        model: 'gpt-5.5',
        maxContextSize: 131072,
        supportEfforts: ['low', 'high', 'max'],
        defaultEffort: 'high',
      },
      CUSTOM_REGISTRY_MODEL_FIELDS,
    );

    expect(merged.supportEfforts).toEqual(['low', 'high', 'max']);
    expect(merged.defaultEffort).toBe('high');
  });

  it('drops custom-registry effort fields when upstream stops declaring them', () => {
    const merged = mergeRefreshedModelAlias(
      {
        provider: 'registry',
        model: 'gpt-5.5',
        maxContextSize: 131072,
        supportEfforts: ['low', 'high'],
        defaultEffort: 'high',
      },
      {
        provider: 'registry',
        model: 'gpt-5.5',
        maxContextSize: 131072,
      },
      CUSTOM_REGISTRY_MODEL_FIELDS,
    );

    expect(merged.supportEfforts).toBeUndefined();
    expect(merged.defaultEffort).toBeUndefined();
  });
});
