import { produce } from 'immer';
import type { SessionMoveBlocker } from '@kiki/protocol';
import { modelSwitchQueueKey } from '#/agent/prompt/modelSwitchQueueOps';
import { promptQueueKey } from '#/agent/prompt/promptService';
import { runtimeBindingKey } from '#/agent/runtimeBinding/runtimeBindingOps';
import type { ServicesAccessor } from '#/_base/di/instantiation';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { CRON_SESSION_TAG } from '#/app/cron/cronTask';
import { ICronTaskPersistence } from '#/app/cron/cronTaskPersistence';
import { event2FromRecord } from '#/app/event/event2';
import { listWorkspaceIds, probeSessionSummaryResult, reanchorSessionMove } from '#/app/sessionIndex/sessionIndexSource';
import { ISessionIndex, ISessionIndexMirror, type SessionSummary } from '#/app/sessionIndex/sessionIndex';
import { IWorkspaceService } from '#/app/workspace/workspace';
import type { MoveColdSessionOptions, MoveColdSessionResult } from '#/app/sessionManager/sessionManager';
import { isError2 } from '#/errors';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { logicalByteSize } from '#/persistence/coldSegmentLog';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { subagentWorkspaceRoots } from '#/session/agentLifecycle/subagentMetadata';
import { interactionKey } from '#/session/interaction/interactionOps';
import { readPersistedAgentCheckpoint } from '#/session/persistedAgentCheckpoint';
import type { SessionMeta } from '#/session/sessionMetadata/sessionMetadata';
import { expandedStateFolds } from '#/state/state';
import { AGENT_WIRE_RECORD_KEY, isWireRecord } from '#/wire/record';
import { agentScopeOf, legacySessionMetaScopeOf } from './internal/addressing';
import {
  acquireSessionMoveGuard, readSessionMoveIntent, sessionMoveDirectory, sessionMoveDirectoryExists,
  sessionIdFromMoveKey, sessionMoveKey, SESSION_MOVE_SCOPE, settleSessionMove, withSessionMoveLocks,
  type SessionMoveIntent,
} from './internal/sessionMovePersistence';

const keys = [runtimeBindingKey, promptQueueKey, modelSwitchQueueKey, interactionKey] as const;
const names = new Set<string>(keys.map(key => key.name));
const folds = keys.map(key => ({ key, events: new Map([...expandedStateFolds(key)].map(([event, fold]) => [event.type, { event, fold }])) }));
const foldContext = { silent: true, emit: () => {}, checkpoint: () => {}, clearCheckpoints: () => {}, undoToCheckpoint: () => {} };
const TAIL_BUDGET = 8 << 20;

async function readAgentBlockers(
  docs: IAtomicDocumentStore,
  storage: IFileSystemStorageService,
  appendLog: IAppendLogStore,
  scope: string,
  blockers: Set<SessionMoveBlocker>,
): Promise<void> {
  const size = await logicalByteSize(storage, scope, AGENT_WIRE_RECORD_KEY);
  if (size === undefined || size === 0) return;
  const modified = await storage.mtime(scope, AGENT_WIRE_RECORD_KEY);
  const checkpoint = await readPersistedAgentCheckpoint(docs, storage, scope, size, modified ?? 0, names);
  const usable = checkpoint !== undefined && keys.every(key => checkpoint.states.has(key.name));
  const offset = usable ? checkpoint.offset : 0;
  if (size - offset > TAIL_BUDGET) {
    blockers.add('unverified_history');
    return;
  }
  const states = usable ? checkpoint.states : new Map<string, unknown>(keys.map(key => [key.name, key.initial()]));
  let position = offset;
  if (offset < size) {
    for await (const record of appendLog.read<unknown>(scope, AGENT_WIRE_RECORD_KEY, {
      startOffset: offset,
      onPosition: end => { position = end; },
      onTruncate: () => { blockers.add('unverified_history'); },
    })) {
      if (!isWireRecord(record)) {
        blockers.add('unverified_history');
        continue;
      }
      for (const { key, events } of folds) {
        const entry = events.get(record.type);
        if (entry === undefined) continue;
        const event = event2FromRecord(entry.event, record);
        if (event === undefined) {
          blockers.add('unverified_history');
          continue;
        }
        states.set(key.name, produce(states.get(key.name), (draft: unknown) => entry.fold(draft as never, event as never, foldContext)));
      }
    }
  }
  if (position !== size) blockers.add('unverified_history');
  const runtime = states.get(runtimeBindingKey.name) as ReturnType<typeof runtimeBindingKey.initial>;
  if (runtime !== undefined && runtime.runtimeId !== 'local') blockers.add('remote_runtime');
  const interactions = states.get(interactionKey.name) as ReturnType<typeof interactionKey.initial>;
  if ([...interactions.values()].some(item => !item.resolved)) blockers.add('pending_interaction');
  const queue = states.get(promptQueueKey.name) as ReturnType<typeof promptQueueKey.initial>;
  const switches = states.get(modelSwitchQueueKey.name) as ReturnType<typeof modelSwitchQueueKey.initial>;
  if (queue.order.length !== 0 || switches.size !== 0) blockers.add('pending_queue');
}

function moveStores(accessor: ServicesAccessor) {
  return {
    storage: accessor.get(IFileSystemStorageService),
    docs: accessor.get(IAtomicDocumentStore),
    index: accessor.get(ISessionIndex),
    mirror: accessor.get(ISessionIndexMirror),
    appendLog: accessor.get(IAppendLogStore),
    sessionsScope: accessor.get(IBootstrapService).scope('sessions'),
  };
}

type MoveStores = ReturnType<typeof moveStores>;
const recoveries = new WeakMap<IFileSystemStorageService, Map<string, Promise<void>>>();

async function finishMove(stores: MoveStores, sessionId: string, intent: SessionMoveIntent): Promise<void> {
  const { storage, docs, sessionsScope, mirror } = stores;
  await settleSessionMove(docs, storage, sessionsScope, sessionId, intent, async workspaceId => {
    await reanchorSessionMove(docs, storage, mirror, sessionsScope, workspaceId, sessionId);
  });
}

async function recoverSessionMove(stores: MoveStores, sessionId: string): Promise<void> {
  const { storage, docs, sessionsScope } = stores;
  if (await readSessionMoveIntent(docs, sessionId) === undefined) return;
  let flights = recoveries.get(storage);
  if (flights === undefined) {
    flights = new Map();
    recoveries.set(storage, flights);
  }
  const existing = flights.get(sessionId);
  if (existing !== undefined) return existing;
  const flight = (async () => {
    const guard = await acquireSessionMoveGuard(storage, sessionId);
    try {
      const intent = await readSessionMoveIntent(docs, sessionId);
      if (intent === undefined) return;
      const source = sessionMoveDirectory(sessionsScope, intent.sourceWorkspaceId, sessionId);
      const target = sessionMoveDirectory(sessionsScope, intent.targetWorkspaceId, sessionId);
      await withSessionMoveLocks(storage, source, target, () => finishMove(stores, sessionId, intent));
    } finally {
      await guard.release();
    }
  })().finally(() => flights.delete(sessionId));
  flights.set(sessionId, flight);
  return flight;
}

export function recoverColdSessionMoves(accessor: ServicesAccessor): Promise<void> {
  const stores = moveStores(accessor);
  return (async () => {
    for (const key of await stores.storage.list(SESSION_MOVE_SCOPE)) {
      const id = sessionIdFromMoveKey(key);
      if (id === undefined) continue;
      try {
        await recoverSessionMove(stores, id);
      } catch (error) {
        if (!isError2(error) || error.code !== 'storage.locked') throw error;
      }
    }
  })();
}

export function readColdSessionMoveSummary(accessor: ServicesAccessor, id: string): Promise<SessionSummary | undefined> {
  return readCurrentSummary(moveStores(accessor), id);
}

async function readCurrentSummary(stores: MoveStores, id: string): Promise<SessionSummary | undefined> {
  await recoverSessionMove(stores, id);
  const { index, storage, docs, sessionsScope, mirror } = stores;
  const summary = await index.get(id);
  if (summary === undefined || await sessionMoveDirectoryExists(storage, sessionsScope, summary.workspaceId, id)) return summary;
  for (const workspaceId of await listWorkspaceIds(storage, sessionsScope)) {
    const result = await probeSessionSummaryResult(storage, docs, sessionsScope, workspaceId, id);
    if (result.kind === 'error') throw result.error;
    if (result.kind === 'found') {
      mirror.record(result.summary);
      return result.summary;
    }
  }
  return undefined;
}

export function moveColdSession(
  accessor: ServicesAccessor,
  sessionId: string,
  options: MoveColdSessionOptions,
  isLoaded: () => boolean,
): Promise<MoveColdSessionResult> {
  const stores = moveStores(accessor);
  const { storage, docs, sessionsScope, appendLog } = stores;
  const workspaces = accessor.get(IWorkspaceService);
  const host = accessor.get(IHostFileSystem);
  const cron = accessor.get(ICronTaskPersistence);
  return run();

  async function run(): Promise<MoveColdSessionResult> {
    const { targetWorkspaceId, dryRun } = options;
    const blockers = new Set<SessionMoveBlocker>();
    const [summary, target] = await Promise.all([
      readCurrentSummary(stores, sessionId).catch((error: unknown) => {
        if (!isError2(error) || error.code !== 'storage.locked') throw error;
        blockers.add('session_locked');
        return undefined;
      }),
      workspaces.findRegisteredById(targetWorkspaceId),
    ]);
    const result = (moved = false): MoveColdSessionResult => ({
      moved, blockers: [...blockers], sourceWorkspaceId: summary?.workspaceId, targetWorkspaceId, cwd: target?.root,
    });
    if (isLoaded()) blockers.add('session_loaded');
    else if (summary === undefined && !blockers.has('session_locked')) blockers.add('session_not_found');
    if (target === undefined) blockers.add('target_not_registered');
    if (summary === undefined || target === undefined) return result();
    if (summary.workspaceId === target.id) blockers.add('same_workspace');
    if (summary.worktree !== undefined) blockers.add('worktree');
    if (summary.interruptedWork !== undefined || summary.activeRunBootId !== undefined ||
      summary.executionPhase === 'pausing' || summary.executionPhase === 'resuming') blockers.add('interrupted_work');
    if (blockers.has('session_loaded') || blockers.has('same_workspace')) return result();

    const sourceScope = sessionMoveDirectory(sessionsScope, summary.workspaceId, sessionId);
    const targetScope = sessionMoveDirectory(sessionsScope, target.id, sessionId);
    const guard = await acquireSessionMoveGuard(storage, sessionId).catch((error: unknown) => {
      if (isError2(error) && error.code === 'storage.locked') return undefined;
      throw error;
    });
    if (guard === undefined) {
      blockers.add('session_locked');
      return result();
    }
    let commitStarted = false;
    try {
      return await withSessionMoveLocks(storage, sourceScope, targetScope, async () => {
        if (await readSessionMoveIntent(docs, sessionId) !== undefined) {
          blockers.add('session_locked');
          return result();
        }
        const direct = await docs.get<SessionMeta>(sourceScope, 'state.json');
        const raw = direct ?? await docs.get<SessionMeta>(legacySessionMetaScopeOf(sourceScope), 'state.json');
        if (raw === undefined) {
          blockers.add('session_not_found');
          return result();
        }
        try {
          if (!(await host.stat(target.root)).isDirectory) blockers.add('target_unavailable');
          else await host.readdir(target.root);
        } catch {
          blockers.add('target_unavailable');
        }
        if (await sessionMoveDirectoryExists(storage, sessionsScope, target.id, sessionId)) blockers.add('target_exists');
        if (raw.worktree !== undefined) blockers.add('worktree');
        if (raw.interruptedWork !== undefined || raw.activeRunBootId !== undefined ||
          raw.executionPhase === 'pausing' || raw.executionPhase === 'resuming') blockers.add('interrupted_work');
        if (raw.custom?.['local_session'] !== undefined) blockers.add('external_session');
        const agentIds = new Set(['main', ...Object.keys(raw.agents ?? {}), ...await storage.list(`${sourceScope}/agents`)]);
        for (const agentId of agentIds) {
          if (subagentWorkspaceRoots(raw.agents?.[agentId], agentId) !== undefined) blockers.add('custom_workspace_roots');
          await readAgentBlockers(docs, storage, appendLog, agentScopeOf(sourceScope, agentId), blockers);
        }
        if ((await cron.list({ workspaceId: summary.workspaceId })).some(task => task.tags?.[CRON_SESSION_TAG] === sessionId)) blockers.add('cron');
        if (await options.hasPendingIngress?.(sourceScope)) blockers.add('pending_queue');
        const currentTarget = await workspaces.findRegisteredById(target.id);
        if (currentTarget?.root !== target.root) blockers.add('target_not_registered');
        if (blockers.size !== 0 || dryRun === true) return result();

        const intent = { version: 1, sourceWorkspaceId: summary.workspaceId, targetWorkspaceId, targetRoot: target.root, legacy: direct === undefined } as const;
        commitStarted = true;
        await docs.set(SESSION_MOVE_SCOPE, sessionMoveKey(sessionId), intent);
        await storage.moveDirectory(sourceScope, targetScope);
        await finishMove(stores, sessionId, intent);
        return result(true);
      });
    } catch (error) {
      if (commitStarted || !isError2(error) || error.code !== 'storage.locked') throw error;
      blockers.add('session_locked');
      return result();
    } finally {
      await guard.release();
    }
  }
}
