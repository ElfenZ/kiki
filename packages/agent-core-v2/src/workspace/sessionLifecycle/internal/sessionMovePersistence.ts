import { z } from 'zod';
import { SESSION_LOCK_SCOPE, sessionLockKey } from '#/persistence/backends/node-fs/fileLock';
import type { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { StorageError, type IFileSystemStorageService, type IStorageLock } from '#/persistence/interface/storage';
import type { SessionMeta } from '#/session/sessionMetadata/sessionMetadata';
import { legacySessionMetaScopeOf, sessionScopeOf, workspacePersistenceScope } from './addressing';

export const SESSION_MOVE_SCOPE = 'session-moves';
const STATE_KEY = 'state.json';

const pathSegment = z.string().regex(/^[^./\\:\x00-\x1f][^/\\:\x00-\x1f]*$/).refine(value => !/[. ]$/.test(value));
const intentSchema = z.object({
  version: z.literal(1),
  sourceWorkspaceId: pathSegment,
  targetWorkspaceId: pathSegment,
  targetRoot: z.string().min(1),
  legacy: z.boolean(),
});

export type SessionMoveIntent = z.infer<typeof intentSchema>;

export function sessionMoveKey(sessionId: string): string {
  return `${Buffer.from(sessionId).toString('base64url')}.json`;
}

export function sessionIdFromMoveKey(key: string): string | undefined {
  if (!key.endsWith('.json')) return undefined;
  const id = Buffer.from(key.slice(0, -5), 'base64url').toString();
  return sessionMoveKey(id) === key && pathSegment.safeParse(id).success ? id : undefined;
}

export function acquireSessionMoveGuard(storage: IFileSystemStorageService, sessionId: string, waitForMs = 0): Promise<IStorageLock> {
  return storage.acquireLock(SESSION_MOVE_SCOPE, `${sessionMoveKey(sessionId)}.lock`, { waitForMs });
}

export function acquireColdSessionLock(storage: IFileSystemStorageService, scope: string): Promise<IStorageLock> {
  return storage.acquireLock(SESSION_LOCK_SCOPE, sessionLockKey(scope), { waitForMs: 0 });
}

export async function withSessionMoveLocks<T>(
  storage: IFileSystemStorageService,
  source: string,
  target: string,
  run: () => Promise<T>,
): Promise<T> {
  const locks: IStorageLock[] = [];
  try {
    for (const scope of [...new Set([source, target])].sort()) {
      locks.push(await acquireColdSessionLock(storage, scope));
    }
    return await run();
  } finally {
    await Promise.all(locks.reverse().map(lock => lock.release()));
  }
}

export function sessionMoveDirectory(sessionsScope: string, workspaceId: string, sessionId: string): string {
  return sessionScopeOf(workspacePersistenceScope(sessionsScope, workspaceId), sessionId);
}

export async function sessionMoveDirectoryExists(storage: IFileSystemStorageService, sessionsScope: string, workspaceId: string, sessionId: string): Promise<boolean> {
  const parent = workspacePersistenceScope(sessionsScope, workspaceId);
  if (storage.pathFor(parent, sessionId) !== undefined) return await storage.mtime(parent, sessionId) !== undefined;
  const scope = sessionScopeOf(parent, sessionId);
  return (await storage.size(scope, STATE_KEY)) !== undefined ||
    (await storage.size(legacySessionMetaScopeOf(scope), STATE_KEY)) !== undefined;
}

export async function readSessionMoveIntent(docs: IAtomicDocumentStore, sessionId: string): Promise<SessionMoveIntent | undefined> {
  const raw = await docs.get(SESSION_MOVE_SCOPE, sessionMoveKey(sessionId));
  if (raw === undefined) return undefined;
  const parsed = intentSchema.safeParse(raw);
  if (!parsed.success || parsed.data.sourceWorkspaceId === parsed.data.targetWorkspaceId || !pathSegment.safeParse(sessionId).success) {
    throw new StorageError('storage.corrupted', 'Invalid session move intent');
  }
  return parsed.data;
}

export async function settleSessionMove(
  docs: IAtomicDocumentStore,
  storage: IFileSystemStorageService,
  sessionsScope: string,
  sessionId: string,
  intent: SessionMoveIntent,
  publish: (workspaceId: string) => Promise<void>,
): Promise<void> {
  const [sourceExists, targetExists] = await Promise.all([
    sessionMoveDirectoryExists(storage, sessionsScope, intent.sourceWorkspaceId, sessionId),
    sessionMoveDirectoryExists(storage, sessionsScope, intent.targetWorkspaceId, sessionId),
  ]);
  if (sourceExists === targetExists) {
    throw new StorageError('storage.corrupted', 'Session move cannot identify a single session directory');
  }
  if (targetExists) {
    const target = sessionMoveDirectory(sessionsScope, intent.targetWorkspaceId, sessionId);
    const scope = intent.legacy ? legacySessionMetaScopeOf(target) : target;
    const state = await docs.get<SessionMeta>(scope, STATE_KEY);
    if (state === undefined) throw new StorageError('storage.corrupted', 'Moved session has no saved state');
    if (state.cwd !== intent.targetRoot) {
      await docs.set(scope, STATE_KEY, { ...state, cwd: intent.targetRoot }, { cooperative: true });
    }
    await publish(intent.targetWorkspaceId);
  }
  await docs.delete(SESSION_MOVE_SCOPE, sessionMoveKey(sessionId));
}
