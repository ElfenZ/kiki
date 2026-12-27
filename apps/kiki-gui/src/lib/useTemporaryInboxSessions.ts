import { useEffect, useMemo, useRef, useState } from 'react';
import type { ListEphemeralSessionsResponse, Session, TemporaryInboxState, TemporaryInboxUpdate } from '@kiki/protocol';
import { applyTemporaryInboxSnapshot, encodeConversationRef, subscribeTemporaryInboxMutations } from '@kiki/session-core/settings';
import { API_CODES, extractApiErrorCode } from '@kiki/session-core/transport';
import type { KikiClient } from './client';
import { cancelPendingConversationOpen } from './conversationOpen';
import { startVisiblePoll } from './visiblePoll';

class TemporaryInventoryChanged extends Error {}

export async function readTemporaryInboxPages(
  list: (beforeId: string | undefined) => Promise<ListEphemeralSessionsResponse>,
  signal: AbortSignal,
): Promise<{ rows: readonly Session[]; states: ReadonlyMap<string, TemporaryInboxState | undefined>; canSync: boolean; lifecycleEvents: boolean }> {
  const rows = new Map<string, Session>();
  const states = new Map<string, TemporaryInboxState | undefined>();
  const cursors = new Set<string>();
  let beforeId: string | undefined;
  let inventoryRevision: number | undefined;
  let canSync = true;
  for (;;) {
    signal.throwIfAborted();
    const page = await list(beforeId);
    signal.throwIfAborted();
    if (beforeId === undefined) inventoryRevision = page.inventory_revision;
    else if (page.inventory_revision !== inventoryRevision) throw new TemporaryInventoryChanged();
    canSync &&= page.inbox_state !== undefined;
    for (const row of page.items) {
      if (row.ephemeral !== true || row.private === true || row.archived === true) continue;
      rows.set(row.id, row);
      states.set(row.id, page.inbox_state === undefined ? undefined : (page.inbox_state[row.id] ?? {}));
    }
    if (!page.has_more) return { rows: [...rows.values()], states, canSync, lifecycleEvents: inventoryRevision !== undefined };
    const next = page.next_cursor ?? page.items.at(-1)?.id;
    if (next === undefined || cursors.has(next)) throw new Error('Temporary session pagination did not advance');
    cursors.add(next);
    beforeId = next;
  }
}

const RETRYABLE_HTTP_STATUS = new Set([408, 429, 502, 503, 504]);

function httpStatusOf(error: unknown): number | undefined {
  return typeof error === 'object' && error !== null ? (error as { httpStatus?: number }).httpStatus : undefined;
}

function requestRejectedByAuthority(error: unknown): boolean {
  const status = httpStatusOf(error);
  // Broker admission and transport failures share a business code; the HTTP status distinguishes them.
  if (status !== undefined && RETRYABLE_HTTP_STATUS.has(status)) return false;
  const code = extractApiErrorCode(error);
  if (status === 401 || status === 403 || code === 401 || code === 403 || (code !== undefined && (
    Math.floor(code / 100) === 401 || Math.floor(code / 100) === 403
  ))) return true;
  if (!(error instanceof Error)) return false;
  const reason = (error as Error & { reason?: string }).reason ?? error.message;
  return /^(?:transport\.connection_(?:blocked|changed)|identity_changed|registered_space_identity_changed|connection_(?:disabled|not_approved)|invalid_owner_credential|grant_not_found)$/.test(reason);
}

function temporaryTransportFailure(error: unknown): boolean {
  if (error instanceof TemporaryInventoryChanged) return true;
  if (!(error instanceof Error) || requestRejectedByAuthority(error)) return false;
  const code = extractApiErrorCode(error);
  const reason = (error as Error & { reason?: string }).reason;
  const status = httpStatusOf(error) ?? code;
  return reason === 'transport.network' || reason === 'transport.timeout' || code === API_CODES.TIMEOUT ||
    (status !== undefined && RETRYABLE_HTTP_STATUS.has(status)) || error.name === 'TimeoutError';
}

export interface TemporaryInboxTarget {
  readonly key: string;
  readonly client: KikiClient | null;
  readonly authority: string;
}

interface TemporaryLifecycleChange {
  readonly saved?: boolean;
  readonly ended?: boolean;
  readonly denied?: boolean;
}

interface Inventory {
  readonly keys: Set<string>;
  readonly rowIds: Map<string, string>;
  readonly pending: Map<string, TemporaryInboxUpdate>;
  readonly read: () => void;
  readonly clear: () => void;
  readonly dispose: () => void;
  readonly client: KikiClient | null;
  readonly authority: string;
}

export function useTemporaryInboxSessions(
  targets: readonly TemporaryInboxTarget[],
  generation: KikiClient | null,
  activeConnection: { readonly spaceKey: string; readonly status: string },
  onLifecycleChanged: (spaceKey: string, change: TemporaryLifecycleChange, signal: AbortSignal) => void,
): ReadonlyMap<string, readonly Session[]> {
  const [rows, setRows] = useState<ReadonlyMap<string, { authority: string; generation: KikiClient | null; sessions: readonly Session[] }>>(() => new Map());
  const inventory = useRef(new Map<string, Inventory>());
  const lifecycleRef = useRef(onLifecycleChanged);
  lifecycleRef.current = onLifecycleChanged;

  useEffect(() => {
    const existing = inventory.current;
    return () => {
      for (const entry of existing.values()) {
        entry.dispose();
        entry.clear();
      }
      existing.clear();
    };
  }, [generation]);

  useEffect(() => {
    const existing = inventory.current;
    const desired = new Map(targets.map((target) => [target.key, target]));
    for (const [key, entry] of existing) {
      const target = desired.get(key);
      if (target?.client === entry.client && target?.authority === entry.authority) continue;
      entry.dispose();
      if (target?.authority === entry.authority) continue;
      existing.delete(key);
      entry.clear();
      setRows((previous) => {
        if (!previous.has(key)) return previous;
        const next = new Map(previous);
        next.delete(key);
        return next;
      });
    }

    for (const { key, client, authority } of targets) {
      const previous = existing.get(key);
      if (previous !== undefined && previous.client === client) continue;
      const rest = client?.klient?.rest?.sessions;
      const keys = previous?.keys ?? new Set<string>();
      const rowIds = previous?.rowIds ?? new Map<string, string>();
      const pending = previous?.pending ?? new Map<string, TemporaryInboxUpdate>();
      const controller = new AbortController();
      let requestGeneration = new AbortController();
      let loading = false;
      let needsRead = false;
      let blocked = false;
      let epoch = 0;
      let canSync = false;
      let lifecycleEvents = false;
      let retryPending = false;
      let eventSocketOpen = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let observedLifecycleEvent = false;
      const writing = new Set<string>();

      const clear = () => {
        for (const id of rowIds.values()) cancelPendingConversationOpen({ spaceKey: key, kind: 'session', id });
        applyTemporaryInboxSnapshot(keys, new Map());
        rowIds.clear();
        keys.clear();
        pending.clear();
        writing.clear();
      };

      const rejectSnapshot = () => {
        if (blocked) return;
        requestGeneration.abort();
        requestGeneration = new AbortController();
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        loading = false;
        needsRead = false;
        blocked = true;
        canSync = false;
        retryPending = false;
        observedLifecycleEvent = false;
        clear();
        setRows((previous) => {
          if (!previous.has(key)) return previous;
          const next = new Map(previous);
          next.delete(key);
          return next;
        });
        lifecycleRef.current(key, { denied: true }, controller.signal);
      };

      const flush = async (id: string) => {
        const signal = requestGeneration.signal;
        if (!canSync || !rest?.updateTemporaryInbox || signal.aborted || writing.has(id)) return;
        const update = pending.get(id);
        if (update === undefined) return;
        pending.delete(id);
        writing.add(id);
        let wrote = false;
        try {
          await rest.updateTemporaryInbox(id, update, { signal });
          if (!signal.aborted) {
            wrote = true;
            epoch += 1;
          }
        } catch (error) {
          if (signal.aborted) return;
          if (requestRejectedByAuthority(error)) rejectSnapshot();
          else if (extractApiErrorCode(error) === API_CODES.SESSION_NOT_FOUND) schedule();
          else if (temporaryTransportFailure(error) && [...rowIds.values()].includes(id)) {
            pending.set(id, { ...update, ...pending.get(id) });
            retryPending = true;
          }
          else schedule();
        } finally {
          if (!signal.aborted) {
            writing.delete(id);
            if (wrote) {
              if (pending.has(id)) void flush(id);
              else schedule();
            }
          }
        }
      };

      const refresh = async () => {
        if (typeof rest?.listEphemeral !== 'function' || controller.signal.aborted || blocked) return;
        if (loading) { needsRead = true; return; }
        loading = true;
        const signal = requestGeneration.signal;
        const startedAt = epoch;
        try {
          const result = await readTemporaryInboxPages((before_id) => rest.listEphemeral({ before_id }, { signal }), signal);
          if (signal.aborted) return;
          const next = new Map<string, TemporaryInboxState | undefined>();
          retryPending = false;
          canSync = result.canSync;
          lifecycleEvents = result.lifecycleEvents;
          for (const id of pending.keys()) {
            if (!result.states.has(id)) pending.delete(id);
          }
          let disappeared = false;
          for (const id of rowIds.values()) {
            if (result.states.has(id)) continue;
            disappeared = true;
            cancelPendingConversationOpen({ spaceKey: key, kind: 'session', id });
          }
          rowIds.clear();
          for (const [id, state] of result.states) {
            const refKey = encodeConversationRef({ spaceKey: key, kind: 'session', id });
            rowIds.set(refKey, id);
            next.set(refKey, epoch !== startedAt || writing.has(id) || pending.has(id) ? undefined : state);
          }
          applyTemporaryInboxSnapshot(keys, next);
          keys.clear();
          for (const refKey of next.keys()) keys.add(refKey);
          setRows((current) => signal.aborted ? current : new Map(current).set(key, { authority, generation, sessions: result.rows }));
          // A reconciliation may discover a save or end after missing its lifecycle event.
          if (disappeared && !observedLifecycleEvent) lifecycleRef.current(key, { saved: true, ended: true }, signal);
          observedLifecycleEvent = false;
          for (const id of pending.keys()) void flush(id);
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof TemporaryInventoryChanged) schedule();
          else if (temporaryTransportFailure(error)) retryPending = true;
          else rejectSnapshot();
        } finally {
          if (!signal.aborted) {
            loading = false;
            if (needsRead) { needsRead = false; schedule(); }
          }
        }
      };

      const schedule = (revalidate = false) => {
        if (revalidate) blocked = false;
        if (rest === undefined || blocked || controller.signal.aborted || timer !== undefined) return;
        timer = setTimeout(() => {
          timer = undefined;
          void refresh();
        }, 100);
      };
      const stopWrites = subscribeTemporaryInboxMutations((refKey, update) => {
        const id = rowIds.get(refKey);
        if (id === undefined || (rest !== undefined && !canSync)) return;
        pending.set(id, { ...pending.get(id), ...update });
        epoch += 1;
        void flush(id);
      });
      const events = client?.klient?.events;
      const subscription = events?.on?.('session.temporaryInboxChanged', ({ saved, ended }) => {
        eventSocketOpen = true;
        if ((saved || ended) && !blocked && !controller.signal.aborted) {
          observedLifecycleEvent = true;
          lifecycleRef.current(key, { saved, ended }, requestGeneration.signal);
        }
        schedule();
      }, { onAttached: () => { eventSocketOpen = true; schedule(true); } });
      void subscription?.ready?.catch((error: unknown) => {
        if (!controller.signal.aborted && requestRejectedByAuthority(error)) rejectSnapshot();
      });
      const stopErrors = events?.onError?.((error) => {
        if (controller.signal.aborted) return;
        const wasAttached = eventSocketOpen;
        eventSocketOpen = false;
        if (requestRejectedByAuthority(error)) rejectSnapshot();
        else if (wasAttached) schedule();
      });
      const stopFallback = rest === undefined ? undefined : startVisiblePoll({
        intervalMs: 60_000,
        async task() {
          if (!lifecycleEvents || !eventSocketOpen || retryPending) schedule();
        },
      });
      existing.set(key, {
        client, authority, keys, rowIds, pending, read: () => { schedule(true); }, clear,
        dispose: () => {
          controller.abort();
          requestGeneration.abort();
          if (timer !== undefined) clearTimeout(timer);
          stopFallback?.();
          stopErrors?.dispose();
          stopWrites();
          subscription?.dispose();
        },
      });
      schedule();
    }
  }, [targets, generation]);

  const { spaceKey: activeSpaceKey, status: connectionStatus } = activeConnection;
  useEffect(() => {
    if (connectionStatus === 'open') inventory.current.get(activeSpaceKey)?.read();
  }, [activeSpaceKey, connectionStatus]);

  useEffect(() => {
    const whenVisible = () => {
      if (document.visibilityState === 'hidden') return;
      for (const entry of inventory.current.values()) entry.read();
    };
    document.addEventListener('visibilitychange', whenVisible);
    window.addEventListener('pageshow', whenVisible);
    window.addEventListener('focus', whenVisible);
    return () => {
      document.removeEventListener('visibilitychange', whenVisible);
      window.removeEventListener('pageshow', whenVisible);
      window.removeEventListener('focus', whenVisible);
    };
  }, []);

  return useMemo(() => {
    const admitted = new Map<string, readonly Session[]>();
    for (const { key, authority } of targets) {
      const snapshot = rows.get(key);
      if (snapshot !== undefined && snapshot.authority === authority && snapshot.generation === generation) admitted.set(key, snapshot.sessions);
    }
    return admitted;
  }, [targets, rows, generation]);
}
