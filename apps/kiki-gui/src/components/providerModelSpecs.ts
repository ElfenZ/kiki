import type { ProviderModelDraft } from '@kiki/session-core/settings';
import type { ModelSpec } from '../lib/useModelSpecs';

// Keep version numbers, variant suffixes and vendor namespaces in the key.
const normalizeId = (value: string) => value.trim().toLowerCase().replaceAll(/[-_\s]+/g, '-');
const ASTRA_ID = 'gpt-6.3-astra';

export function matchModelSpec(specs: readonly ModelSpec[], remoteId: string): ModelSpec | undefined {
  const id = remoteId.trim();
  const normalized = normalizeId(id);
  if (!normalized) return undefined;
  if (normalized === ASTRA_ID || normalized === '6.3-astra') {
    // The verified OpenAI entry owns this alias and its limits; directory
    // rows with the same ID can describe different providers' variants.
    const official = specs.filter((spec) => spec.id === ASTRA_ID && spec.provider === 'openai' && spec.source === 'official');
    if (official.length === 1) return official[0];
  }
  const exact = specs.filter((spec) => spec.id === id);
  if (exact.length > 0) return exact.length === 1 ? exact[0] : undefined;
  const matchId = normalized === '6.3-astra' ? ASTRA_ID : normalized;
  const candidates = specs.filter((spec) => normalizeId(spec.id) === matchId);
  return candidates.length === 1 ? candidates[0] : undefined;
}

export function searchModelSpecs(specs: readonly ModelSpec[], query: string): ModelSpec[] {
  const terms = query.trim().toLowerCase().split(/[\s/_-]+/).filter(Boolean);
  if (terms.length === 0) return [];
  return specs.filter((spec) => {
    const searchable = `${spec.id} ${spec.name} ${spec.provider}`.toLowerCase();
    return terms.every((term) => searchable.includes(term));
  });
}

export const SPEC_FIELDS = ['displayName', 'maxContextSize', 'maxInputSize', 'maxOutputSize', 'capabilities', 'supportEfforts'] as const;
export type SpecField = typeof SPEC_FIELDS[number];
export type SpecValues = Partial<Pick<ProviderModelDraft, SpecField>>;
export type FieldOrigins = Partial<Record<SpecField | 'defaultEffort', ModelSpec['source'] | 'service' | 'manual' | 'default'>>;

export function modelSpecValues(spec: ModelSpec): SpecValues {
  return {
    displayName: spec.name || undefined,
    maxContextSize: spec.context,
    maxInputSize: spec.input,
    maxOutputSize: spec.output,
    capabilities: spec.capabilities?.slice(),
    supportEfforts: spec.efforts?.slice(),
  };
}

export function emptyModelSpecField(model: ProviderModelDraft, field: SpecField, origins: FieldOrigins) {
  if (origins[field] !== undefined) return origins[field] === 'default';
  const value = model[field];
  // The saved draft maps both an omitted list and a deliberately empty one
  // to []. Require explicit selection rather than silently recreating it.
  return value === undefined || value === '' || value === 0 || (model.id === '' && Array.isArray(value) && value.length === 0);
}

export function sameModelSpecValue(a: SpecValues[SpecField], b: SpecValues[SpecField]) {
  return Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((value) => b.includes(value)) : a === b;
}

export function applyModelSpec(
  model: ProviderModelDraft,
  origins: FieldOrigins,
  spec: ModelSpec,
  fields?: ReadonlySet<SpecField>,
): [ProviderModelDraft, FieldOrigins] {
  const next = { ...model };
  const nextOrigins = { ...origins };
  const values = modelSpecValues(spec);
  const apply = <K extends SpecField>(field: K, value: NonNullable<SpecValues[K]>) => {
    next[field] = value;
    nextOrigins[field] = spec.source;
  };
  for (const field of SPEC_FIELDS) {
    const value = values[field];
    if (value === undefined || origins[field] === 'service') continue;
    if (fields === undefined ? !emptyModelSpecField(model, field, origins) : !fields.has(field)) continue;
    apply(field, value);
  }
  return [next, nextOrigins];
}

export function resetAutomaticModelSpec(
  model: ProviderModelDraft, origins: FieldOrigins, fallbackContext: number, replaceSaved: boolean,
): [ProviderModelDraft, FieldOrigins] {
  const next = { ...model };
  const nextOrigins = { ...origins };
  for (const field of [...SPEC_FIELDS, 'defaultEffort'] as const) {
    const origin = origins[field];
    if ((origin === undefined && !replaceSaved) || origin === 'manual' || origin === 'default') continue;
    delete nextOrigins[field];
    switch (field) {
      case 'displayName': next[field] = ''; break;
      case 'maxContextSize': next[field] = fallbackContext; nextOrigins[field] = 'default'; break;
      case 'capabilities':
      case 'supportEfforts': next[field] = []; nextOrigins[field] = 'default'; break;
      default: delete next[field];
    }
  }
  return [next, nextOrigins];
}
