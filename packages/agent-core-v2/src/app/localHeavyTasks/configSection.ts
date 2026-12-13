import { z } from 'zod';
import { registerConfigSection } from '#/app/config/configSectionContributions';
import { isPlainObject, plainObjectToToml, transformPlainObject } from '#/app/config/toml';

export const LOCAL_HEAVY_TASKS_SECTION = 'localHeavyTasks';

export const LocalHeavyTasksConfigSchema = z.object({
  enabled: z.boolean().default(false),
  maxConcurrent: z.number().int().positive().default(2),
  rules: z.array(z.object({
    workspaceId: z.string().min(1),
    argv: z.array(z.string()).min(1).refine(([program]) => program!.length > 0),
  }).strict()).default([]),
}).strict();

export type LocalHeavyTasksConfig = z.infer<typeof LocalHeavyTasksConfigSchema>;
export const DEFAULT_LOCAL_HEAVY_TASKS_CONFIG = LocalHeavyTasksConfigSchema.parse({});

registerConfigSection(LOCAL_HEAVY_TASKS_SECTION, LocalHeavyTasksConfigSchema, {
  defaultValue: DEFAULT_LOCAL_HEAVY_TASKS_CONFIG,
  syncScope: 'machine',
  fromToml(raw) {
    if (!isPlainObject(raw)) return raw;
    const value = transformPlainObject(raw);
    if (Array.isArray(value['rules'])) {
      value['rules'] = value['rules'].map((rule) => isPlainObject(rule) ? transformPlainObject(rule) : rule);
    }
    return value;
  },
  toToml(value, raw) {
    if (!isPlainObject(value)) return value;
    const converted = plainObjectToToml(value, raw);
    if (Array.isArray(value['rules'])) {
      converted['rules'] = value['rules'].map((rule) => isPlainObject(rule) ? plainObjectToToml(rule, undefined) : rule);
    }
    return converted;
  },
});
