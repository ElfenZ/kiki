import { ErrorCodes, ISessionActivityView, ISessionIndex, ISessionManager, isError2, type Scope, type SessionSummary } from '@kiki/agent-core-v2';
import type { DeleteArchivedSessionsResponse } from '@kiki/protocol';

export async function deleteArchivedSessions(
  core: Scope,
  rootId?: string,
  excludedIds: readonly string[] = [],
  archiveAttached = false,
  includeIdleRoot = false,
): Promise<DeleteArchivedSessionsResponse> {
  const index = core.accessor.get(ISessionIndex);
  const manager = core.accessor.get(ISessionManager);
  const result: DeleteArchivedSessionsResponse = { deleted_ids: [], failed: [] };
  let candidates: SessionSummary[];
  if (rootId !== undefined) {
    const root = await index.get(rootId);
    if (root === undefined || (!root.archived && !includeIdleRoot)) {
      return { deleted_ids: [], failed: [{ id: rootId, title: root?.title, message: root === undefined ? 'Conversation no longer exists.' : 'Conversation is no longer archived.' }] };
    }
    try {
      candidates = await index.archiveFamily(rootId, excludedIds);
    } catch (error) {
      if (isError2(error) && error.code === ErrorCodes.SESSION_INDEX_BUILDING) {
        return { deleted_ids: [], failed: [{ id: rootId, title: root.title, message: error.message }] };
      }
      throw error;
    }
  } else {
    candidates = [];
    let before: string | undefined;
    const cursors = new Set<string>();
    const deadline = Date.now() + 30_000;
    do {
      let page: Awaited<ReturnType<ISessionIndex['listRecent']>>;
      try {
        page = await index.listRecent({ includeArchived: true, limit: 100, before });
      } catch (error) {
        if (isError2(error) && error.code === ErrorCodes.SESSION_INDEX_BUILDING) {
          return { deleted_ids: [], failed: [{ id: '*', message: error.message }] };
        }
        throw error;
      }
      candidates.push(...page.items.filter((item) => item.archived));
      before = page.nextCursor;
      if (candidates.length > 100_000 || Date.now() > deadline || (before !== undefined && cursors.has(before))) {
        throw new Error('Archived conversation discovery exceeded its budget; nothing was deleted.');
      }
      if (before !== undefined) cursors.add(before);
    } while (before !== undefined);
  }
  const guarded = archiveAttached || includeIdleRoot;
  const idleRequired = 'Only idle conversations without a worktree can be permanently deleted.';
  const targets = candidates.filter((item) => item.archived || archiveAttached || (includeIdleRoot && item.id === rootId));
  const isBusy = (session: SessionSummary): boolean => {
    const activity = manager.get(session.id)?.accessor.get(ISessionActivityView).state();
    return session.worktree !== undefined || activity?.busy === true || activity?.executing === true
      || (activity !== undefined && activity.pendingInteraction !== 'none');
  };
  if (guarded) {
    for (const target of targets) {
      await manager.withLifecycleSerialization(target.id, async () => {
        const fresh = await index.get(target.id);
        if (fresh === undefined) {
          result.failed.push({ id: target.id, title: target.title, message: 'Conversation no longer exists.' });
        } else if (target.id === rootId && !includeIdleRoot && !fresh.archived) {
          result.failed.push({ id: target.id, title: target.title, message: 'Conversation is no longer archived.' });
        } else if (isBusy(fresh)) {
          result.failed.push({ id: target.id, title: target.title, message: idleRequired });
        }
      });
    }
    if (result.failed.length > 0) return result;
  }
  for (const candidate of targets.toReversed()) {
    if (guarded && candidate.id === rootId && result.failed.length > 0) {
      result.failed.push({ id: candidate.id, title: candidate.title, message: 'An attached conversation could not be deleted.' });
      continue;
    }
    try {
      await manager.withLifecycleSerialization(candidate.id, async (lifecycle) => {
        const fresh = await index.get(candidate.id);
        if (fresh === undefined) throw new Error('Conversation no longer exists.');
        if (guarded && isBusy(fresh)) throw new Error(idleRequired);
        const archivedOnly = candidate.id === rootId ? !includeIdleRoot : !archiveAttached;
        if (!fresh.archived && archivedOnly) throw new Error('Conversation is no longer archived.');
        await lifecycle.delete(guarded ? { archivedOnly } : undefined);
      });
      result.deleted_ids.push(candidate.id);
    } catch (error) {
      result.failed.push({ id: candidate.id, title: candidate.title, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
}
