import { join } from 'node:path';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';

import {
  AgentTaskPersistence,
  ErrorCodes,
  isCodedError,
  isError2,
  IAtomicDocumentStore,
  IFileSystemStorageService,
  IBootstrapService,
  agentScopeOf,
  sessionScopeOf,
  workspacePersistenceScope,
  IAgentLifecycleService,
  IAgentTaskService,
  ISessionContext,
  ILocalHeavyTaskService,
  ISessionIndex,
  ISessionDispatchService,
  ISessionMetadata,
  MAIN_AGENT_ID,
  getLiveSessionById,
  type AgentTaskInfo,
  type Scope,
} from '@kiki/agent-core-v2';
import { COLLABORATION_LATEST_TASK_LABEL } from '@kiki/agent-core-v2/session/agentCollaboration/registry';
import { failedTaskRecoveryOperationId } from '@kiki/agent-core-v2/session/dispatch/resume';
import { delegatorRef } from '@kiki/agent-core-v2/session/agentLifecycle/subagentMetadata';
import {
  listAgentTasksQuerySchema,
  listAgentTasksResponseSchema,
  ErrorCode,
  cancelTaskQuerySchema,
  cancelTaskResultSchema,
  getTaskQuerySchema,
  getTaskResponseSchema,
  listTasksQuerySchema,
  listTasksResponseSchema,
  recoverSubagentTaskRequestSchema,
  recoverSubagentTaskResultSchema,
  type CancelTaskQuery,
  type Task,
  type TaskKind,
  type TaskStatus,
} from '@kiki/protocol';
import { AgentTasksPageTokenError, readSessionAgentTasks } from '../services/sessionAgentTasks';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import { requestLog } from '../lib/requestLog';
import { ensureSessionAgent } from '../lib/sessionAgent';
import { withSessionOperation } from '../lib/sessionOperationLease';
import { ensurePromptAuthReady } from '../lib/promptAuth';
import { defineRoute } from '../middleware/defineRoute';
import { mountRoute, type RouteHost } from '../middleware/routeHost';
import { parseActionSuffix } from './action-suffix';

const DEFAULT_TASK_OUTPUT_PREVIEW_BYTES = 32 * 1024;

const sessionIdParamSchema = z.object({
  session_id: z.string().min(1),
});

const sessionAndTaskIdParamSchema = z.object({
  session_id: z.string().min(1),
  task_id: z.string().min(1),
});

const detailsSchema = z.array(z.object({ path: z.string(), message: z.string() }));

export function registerTasksRoutes(app: RouteHost, core: Scope): void {
  const agentTasksRoute = defineRoute({
    method: 'GET', path: '/sessions/{session_id}/agent-tasks',
    params: sessionIdParamSchema, querystring: listAgentTasksQuerySchema,
    success: { data: listAgentTasksResponseSchema },
    errors: { [ErrorCode.VALIDATION_FAILED]: { detailsSchema }, [ErrorCode.SESSION_NOT_FOUND]: {} },
    description: 'Read task metadata across live and persisted session owners without opening agents',
    tags: ['tasks'],
  }, async (req, reply) => {
    const live = getLiveSessionById(core.accessor, req.params.session_id);
    const target = live !== undefined
      ? { id: req.params.session_id, workspaceId: live.accessor.get(ISessionContext).workspaceId }
      : await core.accessor.get(ISessionIndex).get(req.params.session_id);
    if (target === undefined) { reply.send(sessionNotFound(req.params.session_id, req.id)); return; }
    try {
      reply.send(okEnvelope(await readSessionAgentTasks(core, target, req.query), req.id));
    } catch (error) {
      if (!(error instanceof AgentTasksPageTokenError)) throw error;
      reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, error.message, req.id));
    }
  });
  mountRoute(app, agentTasksRoute);

  const listRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/tasks',
      params: sessionIdParamSchema,
      querystring: listTasksQuerySchema,
      success: { data: listTasksResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.SESSION_NOT_FOUND]: {},
      },
      description: 'List tasks for a session',
      tags: ['tasks'],
    },
    async (req, reply) => {
      const { session_id } = req.params;
      const resolved = await resolveSessionTasks(core, session_id);
      if (resolved.kind === 'session_not_found') {
        reply.send(sessionNotFound(session_id, req.id));
        return;
      }
      if (resolved.kind === 'agent_not_found') {
        reply.send(agentNotFound(session_id, resolved.agentId, req.id));
        return;
      }

      const query = req.query as { status?: TaskStatus; page_size?: number; offset?: number };
      const pageSize = query.page_size ?? 100;
      const offset = query.offset ?? 0;
      if (resolved.persisted !== undefined) {
        const page = await resolved.persisted.list(pageSize, offset, query.status);
        reply.send(okEnvelope({
          items: page.items.map((info) => toWireTask(session_id, info)),
          has_more: page.hasMore,
          next_offset: page.hasMore ? page.nextOffset : undefined,
        }, req.id));
        return;
      }
      const all = resolved.tasks?.list(false, query.status === undefined ? offset + pageSize + 1 : undefined) ?? [];
      const matching = query.status === undefined ? all : all.filter((task) => mapStatus(task.status) === query.status);
      const page = matching.slice(offset, offset + pageSize);
      const has_more = matching.length > offset + pageSize;
      const fresh = await mapBounded(page, LIVE_TASK_SNAPSHOT_CONCURRENCY, async (info) =>
        (await resolved.tasks?.getTaskSnapshot(info.taskId)) ?? info);
      reply.send(okEnvelope({
        items: fresh.map((info) => toWireTask(session_id, info)),
        has_more,
        next_offset: has_more ? offset + pageSize : undefined,
      }, req.id));
    },
  );
  mountRoute(app, listRoute);

  const getRoute = defineRoute(
    {
      method: 'GET',
      path: '/sessions/{session_id}/tasks/{task_id}',
      params: sessionAndTaskIdParamSchema,
      querystring: getTaskQuerySchema,
      success: { data: getTaskResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.TASK_NOT_FOUND]: {},
      },
      description: 'Get a task by ID',
      tags: ['tasks'],
    },
    async (req, reply) => {
      const { session_id, task_id } = req.params;
      const query = req.query as {
        with_output?: boolean;
        output_bytes?: number;
        agent_id?: string;
      };
      const resolved = await resolveSessionTasks(core, session_id, query.agent_id);
      if (resolved.kind === 'session_not_found') {
        reply.send(sessionNotFound(session_id, req.id));
        return;
      }
      if (resolved.kind === 'agent_not_found') {
        reply.send(agentNotFound(session_id, resolved.agentId, req.id));
        return;
      }

      const found = resolved.persisted === undefined ? await resolved.tasks?.getTaskSnapshot(task_id)
        : await resolved.persisted.read(task_id);
      if (found === undefined) {
        reply.send(taskNotFound(session_id, task_id, req.id));
        return;
      }

      let output: { preview: string; bytes: number } | undefined;
      if (query.with_output === true && found.receiptVerification !== 'invalid') {
        const tailBytes = query.output_bytes ?? DEFAULT_TASK_OUTPUT_PREVIEW_BYTES;
        try {
          const preview = resolved.persisted === undefined ? await resolved.tasks!.readOutput(task_id, tailBytes)
            : (await resolved.persisted.persistence.readTaskOutputSnapshot(task_id, tailBytes))?.preview ?? '';
          if (preview.length > 0) {
            output = { preview, bytes: Buffer.byteLength(preview, 'utf-8') };
          }
        } catch {
        }
      }

      reply.send(okEnvelope(toWireTask(session_id, found, output), req.id));
    },
  );
  mountRoute(app, getRoute);

  const cancelRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/tasks/{tail}',
      querystring: cancelTaskQuerySchema,
      success: { data: cancelTaskResultSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: { detailsSchema },
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.TASK_NOT_FOUND]: {},
        [ErrorCode.TASK_ALREADY_FINISHED]: {
          dataSchema: z.object({ cancelled: z.literal(false) }),
          detailsSchema: z.object({ current_status: z.string() }),
        },
      },
      description: 'Cancel a task',
      tags: ['tasks'],
      operationId: 'cancelTask',
    },
    async (req, reply) => {
      const { session_id, tail } = req.params as {
        session_id: string;
        tail: string;
      };
      const parsed = parseActionSuffix({
        tail,
        allowedActions: ['cancel'] as const,
        resourceLabel: 'task',
      });
      if (parsed.kind === 'invalid') {
        reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, parsed.reason, req.id));
        return;
      }
      if (parsed.kind === 'bare') {
        reply.send(
          errEnvelope(ErrorCode.VALIDATION_FAILED, `unsupported action: ${tail}`, req.id),
        );
        return;
      }
      const task_id = parsed.id;
      if (!session_id || !task_id) {
        reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, 'invalid path params', req.id));
        return;
      }

      const query = req.query as CancelTaskQuery;
      const resolved = await resolveSessionTasks(core, session_id, query.agent_id);
      if (resolved.kind === 'session_not_found') {
        reply.send(sessionNotFound(session_id, req.id));
        return;
      }
      if (resolved.kind === 'agent_not_found') {
        reply.send(agentNotFound(session_id, resolved.agentId, req.id));
        return;
      }

      const found = resolved.tasks?.getTask(task_id);
      if (found === undefined) {
        reply.send(taskNotFound(session_id, task_id, req.id));
        return;
      }
      const wireStatus = mapStatus(found.status);
      if (query.queued_only === true && (found.status !== 'queued' ||
        !core.accessor.get(ILocalHeavyTaskService).snapshot().items.some((item) =>
          item.sessionId === session_id && item.agentId === (query.agent_id ?? MAIN_AGENT_ID) &&
          item.taskId === task_id && item.phase === 'queued'
        ))) {
        reply.send(taskAlreadyFinished(session_id, task_id, wireStatus, req.id, `Task ${task_id} is no longer waiting to start`));
        return;
      }
      if ((query.cleanup_only === true || isTerminalStatus(wireStatus)) && found.cleanupPending !== true) {
        reply.send(taskAlreadyFinished(session_id, task_id, wireStatus, req.id));
        return;
      }

      await resolved.tasks?.stopByUser(task_id);
      requestLog(req)?.info({ session_id, task_id }, 'task cancelled');
      reply.send(okEnvelope({ cancelled: true as const }, req.id));
    },
  );
  mountRoute(app, cancelRoute);

  const recoverRoute = defineRoute({
    method: 'POST', path: '/sessions/{session_id}/tasks::recover/{task_id}',
    params: sessionAndTaskIdParamSchema,
    body: recoverSubagentTaskRequestSchema,
    success: { data: recoverSubagentTaskResultSchema },
    errors: { [ErrorCode.VALIDATION_FAILED]: { detailsSchema }, [ErrorCode.SESSION_BUSY]: {} },
    description: 'Recover the latest transiently failed task in its original subagent',
    tags: ['tasks'],
  }, async (req, reply) => {
    const { session_id, task_id } = req.params;
    const { agent_id, locale, model_switch_id } = req.body;
    const status = await withSessionOperation(core, session_id, async (session) => {
      if (session === undefined || agent_id === MAIN_AGENT_ID) return 'stale';
      const meta = (await session.accessor.get(ISessionMetadata).read()).agents?.[agent_id];
      const owner = meta === undefined ? undefined : delegatorRef(meta);
      if (meta?.type !== 'sub' || meta.labels?.['branch'] === 'true' || owner?.kind !== 'agent' ||
          meta.labels?.[COLLABORATION_LATEST_TASK_LABEL] !== task_id) return 'stale';
      try {
        const requester = await ensureSessionAgent(core, session, owner.agentId);
        const task = await requester.accessor.get(IAgentTaskService).getTaskSnapshot(task_id);
        if (task?.kind !== 'agent' || task.agentId !== agent_id || task.status !== 'failed') return 'stale';
        const dispatch = session.accessor.get(ISessionDispatchService);
        const child = await dispatch.resolveOwnedChild(owner, agent_id);
        if (child.agentId !== agent_id) return 'stale';
        const prompt = locale === 'zh'
          ? '接着刚才的任务继续，保留已完成的工作。先核查结果未知的工具操作；无法确认就说明，不要重做。'
          : 'Continue the interrupted assignment and preserve completed work. Check any tool action with an unknown result first; if it cannot be verified, report it without repeating it.';
        const run = await dispatch.runOnExisting(child, prompt, {
          operationId: failedTaskRecoveryOperationId(task_id, model_switch_id),
          recoverFailedTaskId: task_id,
          recoverModelSwitchId: model_switch_id,
          requesterAgentId: owner.agentId,
          ownerTurnId: task.ownerTurnId,
          idlePolicy: 'quiescent',
          signal: new AbortController().signal,
          onBeforeRun: async () => { await ensurePromptAuthReady(session, child.agent.accessor, { hasMedia: false }); },
        });
        const started = await run.started;
        void started.completion.catch(() => {});
        return 'submitted';
      } catch (error) {
        if (isError2(error) && error.code === ErrorCodes.AGENT_ALREADY_RUNNING && error.details?.['reason'] === 'busy') return 'busy';
        if (isCodedError(error) && (error.code === ErrorCodes.AGENT_ALREADY_RUNNING || error.code === ErrorCodes.AGENT_NOT_FOUND || error.code === ErrorCodes.AGENT_NOT_OWNED)) return 'stale';
        if (isCodedError(error) && (error.code === ErrorCodes.REQUEST_INVALID || error.code === ErrorCodes.CONFIG_INVALID)) return 'rejected';
        if (isCodedError(error) && error.code === ErrorCodes.DISPATCH_LIMIT_EXCEEDED) return 'capacity';
        throw error;
      }
    });
    if (status === 'busy') {
      reply.send(errEnvelope(ErrorCode.SESSION_BUSY, 'The target agent is busy. Retry when its current work finishes.', req.id));
      return;
    }
    if (status === 'capacity') {
      reply.send(errEnvelope(ErrorCode.SESSION_BUSY, 'The original requester has reached its concurrent dispatch limit. Retry when a task finishes.', req.id));
      return;
    }
    if (status === 'rejected') {
      reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, 'The original agent binding or dispatch policy did not allow recovery.', req.id));
      return;
    }
    reply.send(okEnvelope({ status }, req.id));
  });
  mountRoute(app, recoverRoute);
}

const VALID_TASK_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*-[0-9a-z]{8}$/;
const PERSISTED_TASK_READ_CONCURRENCY = 16;
const LIVE_TASK_SNAPSHOT_CONCURRENCY = 16;
const MAX_CACHED_PERSISTED_TASKS = 4096;
const MAX_CACHED_PERSISTED_TASK_METADATA = 16384;
const PERSISTED_METADATA_CACHE_MIN_AGE_MS = 2_000;
const PERSISTED_METADATA_CACHE_TTL_MS = 60_000;
const TERMINAL_AGENT_TASK_STATUSES = new Set<AgentTaskInfo['status']>([
  'completed',
  'failed',
  'killed',
  'timed_out',
  'lost',
]);

async function mapBounded<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = Array.from<R>({ length: items.length });
  if (items.length === 0) return results;
  let cursor = 0;
  let completed = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await mapper(items[index]!, index);
      completed++;
      if (completed % 64 === 0) await yieldToEventLoop();
    }
  });
  await Promise.all(workers);
  return results;
}

interface CachedPersistedTaskEntry {
  readonly revision: string;
  readonly task: AgentTaskInfo | undefined;
}

interface CachedPersistedTaskMetadataEntry {
  readonly dirRevision: string;
  readonly cachedAt: number;
  readonly task: AgentTaskInfo | undefined;
}

const persistedTaskCaches = new WeakMap<Scope, Map<string, CachedPersistedTaskEntry>>();
const persistedTaskMetadataCaches = new WeakMap<Scope, Map<string, CachedPersistedTaskMetadataEntry>>();

function getPersistedTaskCache(core: Scope): Map<string, CachedPersistedTaskEntry> {
  let cache = persistedTaskCaches.get(core);
  if (cache === undefined) {
    cache = new Map();
    persistedTaskCaches.set(core, cache);
  }
  return cache;
}

function getPersistedTaskMetadataCache(core: Scope): Map<string, CachedPersistedTaskMetadataEntry> {
  let cache = persistedTaskMetadataCaches.get(core);
  if (cache === undefined) {
    cache = new Map();
    persistedTaskMetadataCaches.set(core, cache);
  }
  return cache;
}

function formatStatToken(stat: { readonly size: number; readonly identity?: string; readonly revision?: string } | undefined): string {
  return stat === undefined ? '-' : `${stat.size}:${stat.identity ?? ''}:${stat.revision ?? ''}`;
}

class PersistedTasksReader {
  private readonly cache: Map<string, CachedPersistedTaskEntry>;
  private readonly metadataCache: Map<string, CachedPersistedTaskMetadataEntry>;
  private readonly cacheScopePrefix: string;

  constructor(
    core: Scope,
    readonly persistence: AgentTaskPersistence,
    private readonly docs: IAtomicDocumentStore,
    private readonly storage: IFileSystemStorageService,
    private readonly scopes: readonly string[],
    private readonly ownerId: string,
  ) {
    this.cache = getPersistedTaskCache(core);
    this.metadataCache = getPersistedTaskMetadataCache(core);
    this.cacheScopePrefix = `${this.scopes.join('|')}::${this.ownerId}::`;
  }

  private async tasksDirRevision(): Promise<string | undefined> {
    const statFn = this.storage.stat?.bind(this.storage);
    if (statFn === undefined) return undefined;
    const stats = await Promise.all(
      this.scopes.map((scope) => statFn(`${scope}/tasks`, '').catch(() => undefined)),
    );
    if (stats.every((stat) => stat === undefined)) return undefined;
    return stats.map((stat) => formatStatToken(stat)).join(';');
  }

  private async taskRevision(taskId: string): Promise<string | undefined> {
    const statFn = this.storage.stat?.bind(this.storage);
    if (statFn === undefined) return undefined;
    const key = `${taskId}.json`;
    for (let idx = 0; idx < this.scopes.length; idx++) {
      const scope = this.scopes[idx]!;
      const jsonStat = await statFn(`${scope}/tasks`, key).catch(() => undefined);
      if (jsonStat === undefined) continue;
      const outStat = await statFn(`${scope}/tasks/${taskId}`, 'output.log').catch(() => undefined);
      return `${idx}|${formatStatToken(jsonStat)}#${formatStatToken(outStat)}`;
    }
    return undefined;
  }

  async read(taskId: string): Promise<AgentTaskInfo | undefined> {
    if (!VALID_TASK_ID.test(taskId)) return undefined;
    const revision = await this.taskRevision(taskId);
    const cacheKey = `${this.cacheScopePrefix}${taskId}`;
    if (revision !== undefined) {
      const cached = this.cache.get(cacheKey);
      if (cached !== undefined && cached.revision === revision) {
        this.cache.delete(cacheKey);
        this.cache.set(cacheKey, cached);
        return cached.task;
      }
    }
    const raw = await this.persistence.readTask(taskId);
    const task = raw?.ownerAgentId !== undefined && raw.ownerAgentId !== this.ownerId ? undefined : raw;
    const cachedMeta = this.metadataCache.get(cacheKey);
    if (cachedMeta !== undefined && cachedMeta.task?.status !== task?.status) {
      this.metadataCache.delete(cacheKey);
    }
    if (revision !== undefined) {
      const postRevision = await this.taskRevision(taskId);
      if (postRevision === revision) {
        if (this.cache.size >= MAX_CACHED_PERSISTED_TASKS) {
          const oldest = this.cache.keys().next().value;
          if (oldest !== undefined) this.cache.delete(oldest);
        }
        this.cache.set(cacheKey, { revision, task });
      }
    } else {
      this.cache.delete(cacheKey);
      this.metadataCache.delete(cacheKey);
    }
    return task;
  }

  private async readMetadata(taskId: string, dirRevision?: string): Promise<AgentTaskInfo | undefined> {
    if (!VALID_TASK_ID.test(taskId)) return undefined;
    const cacheKey = `${this.cacheScopePrefix}${taskId}`;
    const now = Date.now();
    if (dirRevision !== undefined) {
      const cached = this.metadataCache.get(cacheKey);
      if (
        cached !== undefined &&
        cached.dirRevision === dirRevision &&
        now - cached.cachedAt < PERSISTED_METADATA_CACHE_TTL_MS
      ) {
        this.metadataCache.delete(cacheKey);
        this.metadataCache.set(cacheKey, cached);
        return cached.task;
      }
    }
    const raw = await this.persistence.readTaskMetadata(taskId);
    const task = raw?.ownerAgentId !== undefined && raw.ownerAgentId !== this.ownerId ? undefined : raw;
    if (dirRevision !== undefined) {
      const cacheable = task === undefined || (
        TERMINAL_AGENT_TASK_STATUSES.has(task.status) &&
        task.endedAt !== null &&
        now - task.endedAt >= PERSISTED_METADATA_CACHE_MIN_AGE_MS
      );
      if (cacheable) {
        if (this.metadataCache.size >= MAX_CACHED_PERSISTED_TASK_METADATA) {
          const oldest = this.metadataCache.keys().next().value;
          if (oldest !== undefined) this.metadataCache.delete(oldest);
        }
        this.metadataCache.set(cacheKey, { dirRevision, cachedAt: now, task });
      }
    }
    return task;
  }

  async list(
    limit: number,
    offset: number,
    status?: TaskStatus,
  ): Promise<{ readonly items: readonly AgentTaskInfo[]; readonly hasMore: boolean; readonly nextOffset: number }> {
    const ids = new Set<string>();
    const [lists, dirRevision] = await Promise.all([
      Promise.all(this.scopes.map((scope) => this.docs.list(`${scope}/tasks`))),
      status === undefined ? Promise.resolve(undefined) : this.tasksDirRevision(),
    ]);
    for (const keys of lists) {
      for (const key of keys) {
        if (key.endsWith('.json') && VALID_TASK_ID.test(key.slice(0, -5))) ids.add(key.slice(0, -5));
      }
    }
    const ordered = [...ids].toSorted();
    if (status === undefined) {
      const end = Math.min(ordered.length, offset + limit);
      const pageIds = ordered.slice(offset, end);
      const resolved = await mapBounded(pageIds, PERSISTED_TASK_READ_CONCURRENCY, async (id) => {
        try { return await this.read(id); } catch { return undefined; }
      });
      const items = resolved.filter((task): task is AgentTaskInfo => task !== undefined);
      return { items, hasMore: end < ordered.length, nextOffset: end };
    }
    const needed = offset + limit + 1;
    const matchedIds: string[] = [];
    let batches = 0;
    for (let batchStart = 0; batchStart < ordered.length && matchedIds.length < needed; batchStart += PERSISTED_TASK_READ_CONCURRENCY) {
      const batch = ordered.slice(batchStart, batchStart + PERSISTED_TASK_READ_CONCURRENCY);
      const resolved = await Promise.all(batch.map(async (id) => {
        try { return await this.readMetadata(id, dirRevision); } catch { return undefined; }
      }));
      for (const task of resolved) {
        if (task !== undefined && mapStatus(task.status) === status) {
          matchedIds.push(task.taskId);
          if (matchedIds.length >= needed) break;
        }
      }
      batches++;
      if (batches % 4 === 0) await yieldToEventLoop();
    }
    const pageIds = matchedIds.slice(offset, offset + limit);
    const verified = await mapBounded(pageIds, PERSISTED_TASK_READ_CONCURRENCY, async (id) => {
      try { return await this.read(id); } catch { return undefined; }
    });
    const items = verified.filter((task): task is AgentTaskInfo => task !== undefined);
    const hasMore = matchedIds.length > offset + limit;
    return { items, hasMore, nextOffset: offset + limit };
  }
}

type ResolvedTasks =
  | { readonly kind: 'session_not_found' }
  | { readonly kind: 'agent_not_found'; readonly agentId: string }
  | { readonly kind: 'resolved'; readonly tasks: IAgentTaskService | undefined; readonly persisted?: PersistedTasksReader };

async function resolveSessionTasks(
  core: Scope,
  sid: string,
  agentId?: string,
): Promise<ResolvedTasks> {
  let session = getLiveSessionById(core.accessor, sid);
  const summary = session === undefined ? await core.accessor.get(ISessionIndex).get(sid) : undefined;
  if (session === undefined && summary === undefined) {
    session = getLiveSessionById(core.accessor, sid);
    if (session === undefined) return { kind: 'session_not_found' };
  }

  const ownerId = agentId ?? MAIN_AGENT_ID;
  const agent = session?.accessor.get(IAgentLifecycleService).get(ownerId);
  if (session === undefined || (ownerId === MAIN_AGENT_ID && agent === undefined)) {
    if (ownerId === '.' || ownerId === '..' || /[/\\\0]/.test(ownerId) || ownerId.length === 0) {
      return { kind: 'agent_not_found', agentId: ownerId };
    }
    const bootstrap = core.accessor.get(IBootstrapService);
    const scope = session !== undefined
      ? session.accessor.get(ISessionContext).scope()
      : sessionScopeOf(workspacePersistenceScope(bootstrap.scope('sessions'), summary!.workspaceId), sid);
    const ownerScope = agentScopeOf(scope, ownerId);
    const docs = core.accessor.get(IAtomicDocumentStore);
    const storage = core.accessor.get(IFileSystemStorageService);
    const fallback = ownerId === MAIN_AGENT_ID ? { dir: join(bootstrap.homeDir, scope), scope } : undefined;
    const persistence = new AgentTaskPersistence(join(bootstrap.homeDir, ownerScope), ownerScope, docs,
      storage, fallback);
    const persisted = new PersistedTasksReader(core, persistence, docs, storage, fallback === undefined ? [ownerScope] : [ownerScope, scope], ownerId);
    return { kind: 'resolved', tasks: undefined, persisted };
  }
  if (agent === undefined) return { kind: 'agent_not_found', agentId: ownerId };
  return { kind: 'resolved', tasks: agent.accessor.get(IAgentTaskService) };
}

function mapKind(k: AgentTaskInfo['kind']): TaskKind {
  switch (k) {
    case 'process':
      return 'bash';
    case 'agent':
      return 'subagent';
    case 'question':
    case 'media':
      return 'tool';
  }
}

function mapStatus(s: AgentTaskInfo['status']): TaskStatus {
  switch (s) {
    case 'queued':
    case 'running':
      return s;
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'timed_out':
      return 'failed';
    case 'killed':
      return 'cancelled';
    case 'lost':
      return 'failed';
  }
}

const TERMINAL_WIRE_STATUSES: ReadonlySet<TaskStatus> = new Set([
  'completed',
  'failed',
  'cancelled',
]);

function isTerminalStatus(status: TaskStatus): boolean {
  return TERMINAL_WIRE_STATUSES.has(status);
}

function toWireTask(
  sessionId: string,
  info: AgentTaskInfo,
  output?: { preview: string; bytes: number },
): Task {
  const status = mapStatus(info.status);
  const startedIso = info.startedAt === undefined ? undefined : new Date(info.startedAt).toISOString();
  const process = info.kind === 'process' ? info : undefined;
  const queuedIso = process?.queuedAt === undefined ? undefined : new Date(process.queuedAt).toISOString();
  const createdIso = queuedIso ?? startedIso;
  if (createdIso === undefined) throw new Error('Missing task creation timestamp');
  const base: Task = {
    id: info.taskId,
    session_id: sessionId,
    kind: mapKind(info.kind),
    description: info.description,
    status,
    created_at: createdIso,
    started_at: startedIso,
    queued_at: queuedIso,
    heavy_reason: process?.heavyReason,
    tool_call_id: info.kind === 'process' ? info.toolCallId : undefined,
    run_in_background: info.detached ?? true,
    cleanup_pending: info.cleanupPending,
    receipt: info.receipt,
    receipt_verification: info.receiptVerification,
    total_bytes: info.receipt?.bytes,
    source_ref: info.kind === 'agent' ? info.sourceRef : undefined,
  };
  if (info.endedAt !== null && info.endedAt !== undefined) {
    base.completed_at = new Date(info.endedAt).toISOString();
  }
  if (info.kind === 'process' && 'command' in info && typeof info.command === 'string') {
    base.command = info.command;
  }
  if (info.kind === 'process') {
    base.exit_code = info.exitCode;
  }
  if (info.stopReason !== undefined) {
    base.stop_reason = info.stopReason;
  }
  if (info.kind === 'agent' && info.model !== undefined) {
    base.model = info.model;
  }
  if (info.kind === 'agent' && info.thinkingEffort !== undefined) {
    base.thinking_effort = info.thinkingEffort;
  }
  if (info.kind === 'agent' && info.agentId !== undefined) {
    base.agent_id = info.agentId;
  }
  if (info.kind === 'agent' && info.profile !== undefined) {
    base.profile = info.profile;
  }
  if (info.kind === 'agent' && info.parentToolCallId !== undefined) {
    base.parent_tool_call_id = info.parentToolCallId;
  }
  if (output !== undefined) {
    base.output_preview = output.preview;
    base.output_bytes = output.bytes;
  }
  return base;
}

function sessionNotFound(sid: string, requestId: string): unknown {
  return errEnvelope(ErrorCode.SESSION_NOT_FOUND, `session ${sid} does not exist`, requestId);
}

function agentNotFound(sid: string, agentId: string, requestId: string): unknown {
  return errEnvelope(
    ErrorCode.SESSION_NOT_FOUND,
    `agent ${agentId} does not exist in session ${sid}`,
    requestId,
  );
}

function taskNotFound(sid: string, tid: string, requestId: string): unknown {
  return errEnvelope(
    ErrorCode.TASK_NOT_FOUND,
    `task ${tid} does not exist in session ${sid}`,
    requestId,
  );
}

function taskAlreadyFinished(
  sid: string,
  tid: string,
  currentStatus: TaskStatus,
  requestId: string,
  message = `task ${tid} already finished (status: ${currentStatus})`,
): unknown {
  return {
    code: ErrorCode.TASK_ALREADY_FINISHED,
    msg: message,
    data: { cancelled: false },
    request_id: requestId,
    details: { current_status: currentStatus },
  };
}
