import type { DiscoveredModel } from '@kiki/protocol';
import type { ProviderModelDraft } from '@kiki/session-core/settings';
import type { ModelSpec } from '../lib/useModelSpecs';

// Keep version numbers, variant suffixes and vendor namespaces in the key.
const normalizeId = (value: string) => value.trim().toLowerCase().replaceAll(/[-_\s]+/g, '-');
const ASTRA_ID = 'gpt-6.3-astra';
const FIRST_PARTY_PROVIDERS = [
  [/^(?:gpt-|o\d|chatgpt|codex)/, 'openai'],
  [/^claude/, 'anthropic'],
  [/^(?:gemini|gemma)/, 'google'],
  [/^grok/, 'xai'],
  [/^deepseek/, 'deepseek'],
  [/^kimi/, 'moonshotai'],
  [/^glm/, 'zai'],
  [/^qwen/, 'alibaba'],
  [/^(?:mistral|codestral|magistral)/, 'mistral'],
] as const;

function chooseModelSpec(candidates: readonly ModelSpec[], normalizedId: string): ModelSpec | undefined {
  const first = candidates[0];
  if (first === undefined || candidates.length === 1) return first;
  const provider = FIRST_PARTY_PROVIDERS.find(([prefix]) => prefix.test(normalizedId))?.[1];
  const originals = candidates.filter((spec) => spec.provider === provider);
  if (originals.length === 1) return originals[0];
  return candidates.every((spec) => spec.context === first.context && spec.input === first.input && spec.output === first.output)
    ? first : undefined;
}

export function matchModelSpec(specs: readonly ModelSpec[], remoteId: string): ModelSpec | undefined {
  const id = remoteId.trim();
  const normalized = normalizeId(id);
  if (!normalized) return undefined;
  if (normalized === ASTRA_ID || normalized === '6.3-astra') {
    // The verified OpenAI entry owns this alias and its limits.
    const official = specs.filter((spec) => spec.id === ASTRA_ID && spec.provider === 'openai' && spec.source === 'official');
    if (official.length === 1) return official[0];
  }
  const exact = specs.filter((spec) => spec.id === id);
  if (exact.length > 0) return chooseModelSpec(exact, normalized);
  const candidates = specs.filter((spec) => normalizeId(spec.id) === normalized);
  if (candidates.length > 0) return chooseModelSpec(candidates, normalized);
  // Accept shorthand such as “6.2 Sol” only against the full versioned GPT ID.
  if (!/^\d+\.\d+-[a-z][a-z0-9-]*$/.test(normalized)) return undefined;
  const gptId = `gpt-${normalized}`;
  return chooseModelSpec(specs.filter((spec) => normalizeId(spec.id) === gptId), gptId);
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
export type FieldOrigins = Partial<Record<SpecField, ModelSpec['source'] | 'service' | 'manual' | 'default'>> & {
  defaultEffort?: 'service' | 'manual';
};

/** Only a provider's declared default, never an effective catalog value or a reference spec. */
export function discoveredDefaultEffort(model: DiscoveredModel | undefined): string | undefined {
  const effort = model?.default_effort;
  return effort !== undefined && model?.support_efforts?.includes(effort) ? effort : undefined;
}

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
  if (nextOrigins.defaultEffort === 'service') {
    delete next.defaultEffort;
    delete nextOrigins.defaultEffort;
  }
  for (const field of SPEC_FIELDS) {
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
