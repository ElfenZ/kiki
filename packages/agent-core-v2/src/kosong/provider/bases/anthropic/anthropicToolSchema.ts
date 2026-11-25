type JsonSchema = Record<string, unknown>;

const COMPOSITION_KEYS = new Set(['oneOf', 'anyOf', 'allOf']);

/** Projects a tool parameter schema onto the Anthropic `input_schema` contract, which rejects
 *  `oneOf`, `anyOf` and `allOf` at the top level: object alternatives become one flattened object
 *  schema, and constraint-only alternatives are dropped. Execution keeps validating against the
 *  original schema. */
export function toAnthropicInputSchema(schema: JsonSchema): JsonSchema {
  const alternatives = [...COMPOSITION_KEYS].flatMap((key) => readAlternatives(schema[key]));
  if (alternatives.length === 0) return schema;

  const flattened: JsonSchema = {};
  for (const [key, value] of Object.entries(schema)) {
    if (!COMPOSITION_KEYS.has(key)) flattened[key] = value;
  }
  flattened['type'] = typeof schema['type'] === 'string' ? schema['type'] : 'object';

  const objectAlternatives = alternatives.filter((alternative) => isRecord(alternative['properties']));
  if (objectAlternatives.length === 0) return flattened;

  const properties = new Map<string, JsonSchema[]>();
  addProperties(properties, schema['properties']);
  const requiredCounts = new Map<string, number>();
  let additionalProperties = schema['additionalProperties'];
  for (const alternative of objectAlternatives) {
    addProperties(properties, alternative['properties']);
    for (const name of readNames(alternative['required'])) {
      requiredCounts.set(name, (requiredCounts.get(name) ?? 0) + 1);
    }
    if (alternative['additionalProperties'] === false) additionalProperties ??= false;
  }

  flattened['properties'] = Object.fromEntries(
    [...properties].map(([name, variants]) => [name, mergeVariants(variants)]),
  );
  const required = new Set(readNames(schema['required']));
  for (const [name, count] of requiredCounts) {
    if (count === objectAlternatives.length) required.add(name);
  }
  if (required.size > 0) flattened['required'] = [...required];
  if (additionalProperties !== undefined) flattened['additionalProperties'] = additionalProperties;
  return flattened;
}

function readAlternatives(value: unknown): JsonSchema[] {
  if (!Array.isArray(value)) return [];
  const alternatives: JsonSchema[] = [];
  for (const entry of value) {
    if (isRecord(entry)) alternatives.push(entry);
  }
  return alternatives;
}

function addProperties(target: Map<string, JsonSchema[]>, properties: unknown): void {
  if (!isRecord(properties)) return;
  for (const [name, node] of Object.entries(properties)) {
    if (!isRecord(node)) continue;
    const variants = target.get(name) ?? [];
    if (!variants.some((variant) => sameJson(variant, node))) variants.push(node);
    target.set(name, variants);
  }
}

function mergeVariants(variants: JsonSchema[]): JsonSchema {
  const first = variants[0];
  if (first === undefined) return {};
  if (variants.length === 1) return first;
  const constants = variants.map((variant) => variant['const']);
  if (constants.every((value) => typeof value === 'string')) {
    const merged: JsonSchema = { ...first };
    delete merged['const'];
    return { ...merged, enum: constants };
  }
  return { anyOf: variants };
}

function readNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const entry of value) {
    if (typeof entry === 'string') names.push(entry);
  }
  return names;
}

function sameJson(left: JsonSchema, right: JsonSchema): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isRecord(value: unknown): value is JsonSchema {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
