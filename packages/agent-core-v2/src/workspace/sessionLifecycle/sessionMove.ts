import { appendSessionLocation } from '#/persistence/sessionLocationLog';
import { attachedSessionParent } from '#/app/sessionIndex/sessionArchiveFamily';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join, relative, sep } from 'node:path';
import { moveSessionResponseSchema, type MoveSessionRequest, type MoveSessionResponse } from '@kiki/protocol';
import { z } from 'zod';
import type { ServicesAccessor } from '#/_base/di/instantiation';
import { isWorkDirKeyForRoot, workspaceRootKey, workDirKeyAliases } from '#/_base/utils/workdir-slug';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEventService } from '#/app/event/event';
import { ISessionIndex, ISessionIndexMirror } from '#/app/sessionIndex/sessionIndex';
import { buildSessionSummary, SESSION_STAGING_MARKER_KEY } from '#/app/sessionIndex/sessionIndexSource';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IWorkspaceService } from '#/app/workspace/workspace';
import { readSessionIndexEntries } from '#/app/workspace/workspaceAlias';
import { ErrorCodes, isError2 } from '#/errors';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { SESSION_LOCK_SCOPE, sessionLockKey } from '#/persistence/backends/node-fs/fileLock';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IFileSystemStorageService, type IStorageLock } from '#/persistence/interface/storage';
import { subagentWorkspaceRoots } from '#/session/agentLifecycle/subagentMetadata';
import { readSessionMoveAgentState } from '#/session/sessionMoveAgentState';
import { SessionMetaUpdated } from '#/session/sessionMetadata/sessionMetaEvents';
import type { SessionMeta } from '#/session/sessionMetadata/sessionMetadata';
import { normalizeSessionMeta, encodeSessionMeta } from '#/session/sessionMetadata/sessionMetadataService';
import { agentScopeOf, legacySessionMetaScopeOf, sessionScopeOf, workspacePersistenceScope } from './internal/addressing';
import { SESSION_MOVE_SCOPE, sessionMoveIntentKey, type SessionMoveMetadata } from './sessionMoveIntent';

const scopePart = z.string().regex(/^[\w.-]+$/).refine((part) => part !== '.' && part !== '..');
const intentSchema = z.object({ id: scopePart, from: scopePart, to: scopePart, token: z.uuid(), cwd: z.string(), root: z.string() })
  .refine((intent) => intent.from !== intent.to && isAbsolute(intent.cwd) && isAbsolute(intent.root));
type Intent = z.infer<typeof intentSchema>;
type Blocker = MoveSessionResponse['blockers'][number];
type Metadata = SessionMeta & SessionMoveMetadata & { readonly workDir?: string };

function services(accessor: ServicesAccessor) {
  return {
    log: accessor.get(ILogService), manager: accessor.get(ISessionManager), index: accessor.get(ISessionIndex), mirror: accessor.get(ISessionIndexMirror),
    docs: accessor.get(IAtomicDocumentStore), storage: accessor.get(IFileSystemStorageService), fs: accessor.get(IHostFileSystem),
    workspaces: accessor.get(IWorkspaceService), bootstrap: accessor.get(IBootstrapService), events: accessor.get(IEventService),
  };
}

type Services = ReturnType<typeof services>;
const scopeFor = (s: Services, workspace: string, id: string): string =>
  sessionScopeOf(workspacePersistenceScope(s.bootstrap.scope('sessions'), workspace), id);

export function sessionMoveRelativePath(root: string, cwd: string): string | undefined {
  if (!isAbsolute(root) || !isAbsolute(cwd)) return undefined;
  const suffix = relative(root, cwd);
  const normalized = relative(workspaceRootKey(root) + sep, workspaceRootKey(cwd) + sep);
  return isAbsolute(normalized) || normalized.split(sep)[0] === '..' || isAbsolute(suffix) || suffix.split(sep)[0] === '..'
    ? undefined : suffix;
}

async function exists(s: Services, scope: string): Promise<boolean> {
  try { await s.fs.lstat(join(s.bootstrap.homeDir, scope)); return true; }
  catch (error) {
    if (isError2(error) && error.code === ErrorCodes.OS_FS_NOT_FOUND) return false;
    throw error;
  }
}

async function locked<T>(s: Services, intent: Pick<Intent, 'id' | 'from' | 'to'>, work: () => Promise<T>): Promise<T | undefined> {
  const locks: IStorageLock[] = [];
  try {
    const roots = [...new Set([intent.from, intent.to])].map((workspaceId) => {
      const scope = scopeFor(s, workspaceId, intent.id);
      return { workspaceId, scope, key: sessionLockKey(scope) };
    }).sort((a, b) => a.key.localeCompare(b.key));
    for (const { key, ...owner } of roots) {
      try {
        locks.push(await s.storage.acquireLock(SESSION_LOCK_SCOPE, key, { waitForMs: 0, owner: { ...owner, sessionId: intent.id } }));
      } catch (error) {
        if (isError2(error) && error.code === ErrorCodes.STORAGE_LOCKED) return undefined;
        throw error;
      }
    }
    try {
      locks.push(await s.storage.acquireLock(SESSION_LOCK_SCOPE, sessionLockKey(`prompt-ingress/${intent.id}`), { waitForMs: 0 }));
    } catch (error) {
      if (isError2(error) && error.code === ErrorCodes.STORAGE_LOCKED) return undefined;
      throw error;
    }
    return await work();
  } finally {
    const releases = await Promise.allSettled(locks.reverse().map((lock) => lock.release()));
    for (const release of releases) {
      if (release.status === 'rejected') s.log.error('Session move lock release failed', { error: String(release.reason) });
    }
  }
}

async function readMeta(s: Services, scope: string): Promise<{ metadata: Metadata; scope: string } | undefined> {
  for (const candidate of [scope, legacySessionMetaScopeOf(scope)]) {
    const metadata = await s.docs.get<Metadata>(candidate, 'state.json');
    if (metadata !== undefined) return { metadata, scope: candidate };
  }
  return undefined;
}

async function pendingIngress(s: Services, scope: string): Promise<boolean> {
  const pending = `${scope}/prompt-ingress/requests`;
  for (const key of await s.storage.list(pending)) {
    if (!key.endsWith('.json')) continue;
    const entry = await s.docs.get<{ version?: number; admission?: string; stage?: string }>(pending, key);
    if (entry?.version !== 1 || !['admitted', 'cancelled', 'failed'].includes(entry.admission ?? '')) return true;
  }
  return false;
}

async function eligibility(s: Services, scope: string, workspace: string, id: string, raw: Metadata): Promise<Blocker[]> {
  const blockers: Blocker[] = [];
  const meta = normalizeSessionMeta(raw, id);
  if (meta.interruptedWork !== undefined || meta.activeRunBootId !== undefined || meta.executionPhase === 'pausing' || meta.executionPhase === 'resuming') blockers.push({ code: 'interrupted' });
  if (meta.worktree !== undefined) blockers.push({ code: 'worktree' });
  if (meta.custom?.['local_session'] !== undefined) blockers.push({ code: 'external_runtime' });
  const control = await s.docs.get<{ state?: { phase?: string }; points?: Record<string, unknown>; requiredAgents?: string[] }>(scope, 'execution-control.json');
  if (control !== undefined && (control.state?.phase !== 'running' || Object.keys(control.points ?? {}).length > 0 || (control.requiredAgents?.length ?? 0) > 0)) blockers.push({ code: 'pending_work' });
  if (await pendingIngress(s, scope)) blockers.push({ code: 'pending_work' });
  const agents = new Set([...Object.keys(meta.agents ?? {}), ...await s.storage.list(`${scope}/agents`)]);
  const sourceRoot = (await s.workspaces.findRegisteredById(workspace))?.root;
  const cronScopes = new Set([workspace, ...(sourceRoot === undefined ? [] : workDirKeyAliases(sourceRoot))]);
  for (const bucket of cronScopes) {
    for (const key of await s.storage.list(`cron/${bucket}`)) {
      if (!key.endsWith('.json')) continue;
      const task = await s.docs.get<{ tags?: Record<string, unknown> }>(`cron/${bucket}`, key);
      if (task?.tags?.['sessionId'] === id) blockers.push({ code: 'attached_cron' });
    }
  }
  for (const agent of agents) {
    if (!scopePart.safeParse(agent).success) return [...blockers, { code: 'incomplete_state' }];
    const savedAgent = meta.agents?.[agent];
    if (subagentWorkspaceRoots(savedAgent, agent) !== undefined ||
      (savedAgent?.executor ?? 'native') !== 'native' || (savedAgent?.execution?.selection.executor ?? 'native') !== 'native') blockers.push({ code: 'external_runtime' });
    const agentScope = agentScopeOf(scope, agent);
    if ((await s.storage.list(`${agentScope}/cron`)).length > 0) blockers.push({ code: 'attached_cron' });
    const facts = await readSessionMoveAgentState(s.storage, agentScope);
    if (facts === undefined) blockers.push({ code: 'incomplete_state' });
    else {
      if (facts.pending) blockers.push({ code: 'pending_work' });
      if (facts.runtimeId !== 'local') blockers.push({ code: 'external_runtime' });
    }
  }
  const family = (await s.index.archiveFamily(id, [])).map((member) => member.id).filter((member) => member !== id);
  const parent = attachedSessionParent(buildSessionSummary({ ...meta, workspaceId: workspace }));
  if (parent !== undefined && await s.index.get(parent) !== undefined) family.push(parent);
  if (family.length > 0) blockers.push({ code: 'attached_family', members: [...new Set(family)].sort() });
  return [...new Map(blockers.map((blocker) => [blocker.code, blocker])).values()];
}

async function destination(s: Services, from: string, input: MoveSessionRequest, cwd: string | undefined): Promise<{ cwd: string; root: string } | Blocker> {
  const target = await s.workspaces.findRegisteredById(input.target_workspace_id);
  if (target === undefined || target.id === from || !isAbsolute(target.root) || s.fs.assertReadableWritableDirectory === undefined) return { code: 'target_invalid' };
  let source = (await s.workspaces.findRegisteredById(from))?.root;
  if (source === undefined) {
    const roots = new Map<string, string>();
    for (const entry of await readSessionIndexEntries(s.storage)) {
      const root = entry.sourceRoot ?? entry.workDir;
      if (entry.sessionDir.replaceAll('\\', '/').split('/').at(-2) === from && isWorkDirKeyForRoot(from, root)) roots.set(workspaceRootKey(root), root);
    }
    if (roots.size === 1) source = roots.values().next().value;
  }
  let newCwd: string;
  if (source === undefined) {
    if (input.confirm_cwd === undefined) return { code: 'confirm_cwd_required' };
    newCwd = input.confirm_cwd;
  } else {
    const suffix = cwd === undefined ? undefined : sessionMoveRelativePath(source, cwd);
    if (suffix === undefined) return { code: 'source_cwd_outside' };
    newCwd = join(target.root, suffix);
  }
  if (sessionMoveRelativePath(target.root, newCwd) === undefined) return { code: 'target_invalid' };
  try {
    await s.fs.assertReadableWritableDirectory(target.root);
    await s.fs.assertReadableWritableDirectory(newCwd);
    if (sessionMoveRelativePath(await s.fs.realpath(target.root), await s.fs.realpath(newCwd)) === undefined) return { code: 'target_invalid' };
  } catch { return { code: 'target_invalid' }; }
  return { cwd: newCwd, root: target.root };
}

async function finishMove(s: Services, intent: Intent): Promise<boolean> {
  const scope = scopeFor(s, intent.to, intent.id);
  const marker = await s.docs.get<{ token?: string }>(scope, SESSION_STAGING_MARKER_KEY);
  const saved = await readMeta(s, scope);
  if (saved === undefined || (marker?.token !== intent.token && saved.metadata.workspaceMove?.token !== intent.token)) return false;
  const raw = saved.metadata;
  const origins = [...new Set([...(raw.workspaceMove?.origins ?? []), intent.from])];
  const metadata: Metadata = {
    ...raw, cwd: intent.cwd, workDir: intent.cwd, custom: { ...raw.custom, cwd: intent.cwd },
    workspaceMove: { token: intent.token, origins },
    agents: raw.agents === undefined ? undefined : Object.fromEntries(Object.entries(raw.agents).map(([id, agent]) => [
      id, { ...agent, homedir: join(s.bootstrap.homeDir, agentScopeOf(scope, id)) },
    ])),
  };
  if ((await s.workspaces.findRegisteredById(intent.to))?.root !== intent.root) return false;
  await s.docs.set(scope, 'state.json', metadata, { cooperative: true });
  await s.docs.delete(legacySessionMetaScopeOf(scope), 'state.json');
  const summary = buildSessionSummary({ ...encodeSessionMeta(normalizeSessionMeta(metadata, intent.id)), id: intent.id, workspaceId: intent.to });
  if (s.mirror.publishMove === undefined) return false;
  await s.mirror.publishMove(summary, async () => {
    const row = { sessionId: intent.id, sessionDir: join(s.bootstrap.homeDir, scope), workDir: intent.cwd, sourceRoot: intent.root };
    await appendSessionLocation(s.storage, row, true);
    await s.storage.delete(scope, SESSION_STAGING_MARKER_KEY);
    await s.storage.write(SESSION_MOVE_SCOPE, 'revision', new TextEncoder().encode(randomUUID()), { atomic: true });
    await s.docs.delete(SESSION_MOVE_SCOPE, sessionMoveIntentKey(intent.id));
  });
  s.events.publish(new SessionMetaUpdated({ payload: { sessionId: intent.id, agentId: 'main', patch: {} } }));
  return true;
}

async function recoverLocked(s: Services, id: string): Promise<boolean> {
  const key = sessionMoveIntentKey(id);
  const raw = await s.docs.get<unknown>(SESSION_MOVE_SCOPE, key).catch(() => null);
  if (raw === undefined) return true;
  const parsed = intentSchema.safeParse(raw);
  if (!parsed.success || parsed.data.id !== id) return false;
  const intent = parsed.data;
  return (await locked(s, intent, async () => {
    const current = intentSchema.safeParse(await s.docs.get(SESSION_MOVE_SCOPE, key));
    if (!current.success || current.data.token !== intent.token) return false;
    const source = scopeFor(s, intent.from, id);
    const from = await exists(s, source);
    const to = await exists(s, scopeFor(s, intent.to, id));
    if (from === to) return false;
    if (!from) return finishMove(s, intent);
    const marker = await s.docs.get<{ token?: string }>(source, SESSION_STAGING_MARKER_KEY);
    if (marker !== undefined && marker.token !== intent.token) return false;
    if (marker !== undefined) await s.storage.delete(source, SESSION_STAGING_MARKER_KEY);
    await s.docs.delete(SESSION_MOVE_SCOPE, key);
    return true;
  })) ?? false;
}

export function recoverSessionMove(accessor: ServicesAccessor, id: string): Promise<boolean> {
  return recoverLocked(services(accessor), id);
}

export async function recoverSessionMoves(accessor: ServicesAccessor): Promise<void> {
  const s = services(accessor);
  for (const key of await s.storage.list(SESSION_MOVE_SCOPE)) {
    const id = key.endsWith('.json') ? key.slice(0, -5) : undefined;
    if (id !== undefined && scopePart.safeParse(id).success) {
      try { await s.manager.withLifecycleSerialization(id, () => recoverLocked(s, id)); }
      catch (error) { s.log.warn('Session move recovery remains pending', { sessionId: id, error: String(error) }); }
    }
  }
}

export function moveColdSession(accessor: ServicesAccessor, id: string, input: MoveSessionRequest): Promise<MoveSessionResponse> {
  const s = services(accessor);
  const to = input.target_workspace_id;
  const reply = (status: MoveSessionResponse['status'], blockers: Blocker[], source_workspace_id?: string, cwd?: string): MoveSessionResponse =>
    moveSessionResponseSchema.parse({ status, blockers, source_workspace_id, target_workspace_id: to, cwd });
  return s.manager.withLifecycleSerialization(id, async () => {
    if (!scopePart.safeParse(id).success) return reply('blocked', [{ code: 'source_missing' }]);
    if (!scopePart.safeParse(to).success) return reply('blocked', [{ code: 'target_invalid' }]);
    if (s.manager.get(id) !== undefined) return reply('blocked', [{ code: 'live' }]);
    const existing = await s.docs.get<unknown>(SESSION_MOVE_SCOPE, sessionMoveIntentKey(id)).catch(() => null);
    if (existing !== undefined) {
      const parsed = intentSchema.safeParse(existing);
      if (input.dry_run || !parsed.success || parsed.data.id !== id || parsed.data.to !== to) return reply('blocked', [{ code: 'move_pending' }]);
      const pending = parsed.data;
      if (!(await recoverLocked(s, id))) return reply('publication_pending', [{ code: 'move_pending' }], pending.from, pending.cwd);
      if ((await s.index.get(id))?.workspaceId === to) return reply('moved', [], pending.from, pending.cwd);
    }
    const summary = await s.index.get(id);
    if (summary === undefined) return reply('blocked', [{ code: 'source_missing' }]);
    const from = summary.workspaceId;
    if (!scopePart.safeParse(from).success) return reply('blocked', [{ code: 'incomplete_state' }]);
    const source = scopeFor(s, from, id);
    const target = scopeFor(s, to, id);
    return (await locked(s, { id, from, to }, async () => {
      if ((await s.index.get(id))?.workspaceId !== from || !(await exists(s, source))) return reply('blocked', [{ code: 'source_missing' }], from);
      if (from !== to && await exists(s, target)) return reply('blocked', [{ code: 'target_exists' }], from);
      const saved = await readMeta(s, source);
      if (saved === undefined) return reply('blocked', [{ code: 'incomplete_state' }], from);
      let blockers: Blocker[];
      try { blockers = await eligibility(s, source, from, id, saved.metadata); }
      catch { blockers = [{ code: 'incomplete_state' }]; }
      const normalized = normalizeSessionMeta(saved.metadata, id);
      const customCwd = normalized.custom?.['cwd'];
      const mapped = await destination(s, from, input, normalized.cwd ?? (typeof customCwd === 'string' ? customCwd : undefined));
      if ('code' in mapped) return reply('blocked', [...blockers, mapped], from);
      if (blockers.length > 0 || input.dry_run) return reply(blockers.length > 0 ? 'blocked' : 'ready', blockers, from, mapped.cwd);
      if (input.confirm_cwd !== undefined && workspaceRootKey(input.confirm_cwd) !== workspaceRootKey(mapped.cwd)) return reply('blocked', [{ code: 'preview_changed' }], from, mapped.cwd);
      if ((await s.workspaces.findRegisteredById(to))?.root !== mapped.root) return reply('blocked', [{ code: 'target_invalid' }], from);
      const intent: Intent = { ...mapped, id, from, to, token: randomUUID() };
      await s.docs.set(SESSION_MOVE_SCOPE, sessionMoveIntentKey(id), intent);
      await s.docs.set(source, SESSION_STAGING_MARKER_KEY, { token: intent.token });
      try { await s.storage.moveDirectory(source, target); }
      catch (error) {
        if (await exists(s, source) && !(await exists(s, target))) {
          await s.storage.delete(source, SESSION_STAGING_MARKER_KEY);
          await s.docs.delete(SESSION_MOVE_SCOPE, sessionMoveIntentKey(id));
          throw error;
        }
        return reply('publication_pending', [{ code: 'move_pending' }], from, mapped.cwd);
      }
      try {
        if (await finishMove(s, intent)) return reply('moved', [], from, mapped.cwd);
      } catch {
        return reply('publication_pending', [{ code: 'move_pending' }], from, mapped.cwd);
      }
      return reply('publication_pending', [{ code: 'move_pending' }], from, mapped.cwd);
    })) ?? reply('blocked', [{ code: 'locked' }], from);
  });
}
