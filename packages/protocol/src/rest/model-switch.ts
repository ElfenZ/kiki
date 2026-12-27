import { z } from 'zod';

import { modelSwitchModeSchema } from './config';

export const modelSwitchThinkingPreviewSchema = /* @__PURE__ */ z.object({
  model: z.string(),
  thinking: z.string(),
  source: z.enum(['explicit', 'profile', 'route', 'persona', 'alias_target', 'retained', 'model_usage',
    'model_override', 'model_default', 'non_thinking', 'global_default', 'forced']),
  failedRunRecovery: z.literal(true).optional(),
  failedRunDefaultMode: modelSwitchModeSchema.optional(),
});
export type ModelSwitchThinkingPreview = z.infer<typeof modelSwitchThinkingPreviewSchema>;

export const modelSwitchPreflightInputSchema = /* @__PURE__ */ z.object({
  model: z.string().min(1),
  thinking: z.string().nullable().optional(),
  failedRunRecovery: z.literal(true).optional(),
});
export type ModelSwitchPreflightInput = z.infer<typeof modelSwitchPreflightInputSchema>;

export const failedRunModelSwitchSchema = /* @__PURE__ */ z.object({
  turnId: z.number().int().nonnegative(),
  taskId: z.string().min(1).optional(),
  originalMessageId: z.string().min(1).optional(),
});
export type FailedRunModelSwitch = z.infer<typeof failedRunModelSwitchSchema>;

export const modelSwitchInputSchema = /* @__PURE__ */ z.object({
  operationId: z.string().min(1),
  model: z.string().min(1),
  mode: modelSwitchModeSchema,
  thinking: z.string().nullable().optional(),
  selectedFromModel: z.string().optional(),
  expectedThinking: modelSwitchThinkingPreviewSchema.optional(),
  failedRun: failedRunModelSwitchSchema.optional(),
});

export const modelSwitchReceiptSchema = /* @__PURE__ */ z.object({
  operationId: z.string(),
  agentId: z.string(),
  state: z.enum(['pending', 'preparing', 'completed', 'failed', 'cancelled']),
  fromModel: z.string(),
  toModel: z.string(),
  mode: modelSwitchModeSchema,
  binding: z.object({ model: z.string(), thinking: z.string() }).optional(),
  windowEpoch: z.number().int().nonnegative().optional(),
  summaryGenerated: z.boolean().optional(),
  notice: z.string().optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
});

export const queuedModelSwitchSchema = /* @__PURE__ */ z.object({
  input: modelSwitchInputSchema,
  receipt: modelSwitchReceiptSchema,
  revision: z.number().int().nonnegative(),
  originalBinding: z.object({ model: z.string(), thinking: z.string() }),
  queueIndex: z.number().int(),
  quarantineReason: z.literal('interrupted_turn').optional(),
});

export const modelSwitchActionSchema = /* @__PURE__ */ z.discriminatedUnion('action', [
  z.object({
    action: z.literal('update'),
    input: modelSwitchInputSchema.omit({ operationId: true }),
    expectedRevision: z.number().int().nonnegative().optional(),
  }),
  z.object({ action: z.literal('retry'), mode: modelSwitchModeSchema.optional() }),
  z.object({ action: z.literal('keep_original'), mode: z.undefined().optional() }),
  z.object({ action: z.literal('cancel'), mode: z.undefined().optional() }),
  z.object({ action: z.literal('move'), targetIndex: z.number().int().nonnegative() }),
  z.object({ action: z.literal('hold'), held: z.boolean() }),
]);
