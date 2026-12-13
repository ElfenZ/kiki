import { z } from 'zod';

const maxConcurrentSchema = z.number().int().positive();
const localHeavyTaskRuleSchema = z.object({
  workspace_id: z.string().min(1),
  argv: z.array(z.string()).nonempty().refine(([command]) => (command ?? '').trim().length > 0),
});

export const localHeavyTasksConfigSchema = /* @__PURE__ */ z.object({
  enabled: z.boolean(),
  max_concurrent: maxConcurrentSchema,
  rules: z.array(localHeavyTaskRuleSchema),
});
export type LocalHeavyTasksConfig = z.infer<typeof localHeavyTasksConfigSchema>;
export const localHeavyTasksConfigPatchSchema = /* @__PURE__ */ localHeavyTasksConfigSchema.partial();

export const localHeavyTaskReasonSchema = /* @__PURE__ */ z.enum(['builtin', 'agent', 'rule']);
export type LocalHeavyTaskReason = z.infer<typeof localHeavyTaskReasonSchema>;

export const localHeavyTaskSnapshotSchema = /* @__PURE__ */ z.object({
  enabled: z.boolean(),
  maxConcurrent: maxConcurrentSchema,
  active: z.number().int().nonnegative(),
  queued: z.number().int().nonnegative(),
  items: z.array(z.object({
    sessionId: z.string().min(1),
    agentId: z.string().min(1),
    taskId: z.string().min(1),
    toolCallId: z.string().min(1).optional(),
    sessionTitle: z.string().optional(),
    canCancel: z.literal(true).optional(),
    canRetryCleanup: z.literal(true).optional(),
    phase: z.enum(['queued', 'starting', 'running', 'cleaning']),
    queuedAt: z.number().nonnegative(),
    startedAt: z.number().nonnegative().optional(),
    reason: localHeavyTaskReasonSchema,
  })),
});
export type LocalHeavyTaskSnapshot = z.infer<typeof localHeavyTaskSnapshotSchema>;
