/**
 * Inbox triage controller hook — drives `buildUnifiedInbox`, zero-jank
 * `viewingSessionPin`, reversible 10-entry undo stack (`u`), minute-aligned
 * snooze wake timer, and cursor-advance triage cleanup.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import {
  buildUnifiedConversationEntries,
  buildUnifiedInbox,
  EMPTY_UNIFIED_INBOX,
  sessionAttentionCursor,
  type InboxReason,
  type SpaceConversationSource,
  type UnifiedInboxItem,
  type UnifiedInboxModel,
} from '@kiki/session-core/sessions';
import {
  archiveConversationTriage,
  clearChangedTriageMarks,
  clearConversationTriage,
  computeSnoozeUntilMs,
  conversationTriageSnapshot,
  encodeConversationRef,
  isAttentionCursorSame,
  markConversationUnread,
  markSessionUnread,
  nextSnoozeExpiryMs,
  restoreConversationTriage,
  retainPendingConversations,
  sessionSeenSnapshot,
  settleConversation,
  snoozeConversation,
  subscribeConversationTriage,
  subscribeSessionSeen,
  subscribeTemporaryInbox,
  temporaryInboxSnapshot,
  hasTemporaryInboxEntry,
  type ConversationPersistence,
  type SeenRecord,
  type AttentionCursor,
  type ConversationRef,
  type SnoozePreset,
  type TriageCursorEntry,
  type TriageRecord,
} from '@kiki/session-core/settings';

import { useI18n } from '../i18n';
import {
  cancelPendingConversationOpen,
  recordViewedSession,
  useConversationSeen,
  withLegacySeenFallback,
} from './conversationOpen';
import { pushToast, UNDO_TOAST_MS } from './toasts';
import { matchesSpaceScope } from './useMultiSpaceSessions';

interface UndoEntry {
  readonly ref: ConversationRef;
  readonly cursor: AttentionCursor;
  readonly prevRecord: TriageRecord | undefined;
  readonly restoreUnread: boolean;
  readonly currentSpaceKey: string;
  readonly persistence: ConversationPersistence;
}

export interface UseInboxTriageOptions {
  /** All multi-space conversation sources (unfiltered by spaceScope). */
  readonly sources: readonly SpaceConversationSource[];
  /** Currently active connection's `spaceKey` (for v1 mirror & active key). */
  readonly currentSpaceKey: string;
  /** Active sidebar space filter (`'all'`, `'local:...'`, or `'remote:...'`). */
  readonly spaceScope?: string;
  /** Encoded `ConversationRef` key of the currently open conversation route, if any. */
  readonly activeConversationKey?: string;
  /** Whether the sidebar is currently displaying the in-place inbox view. */
  readonly inboxActive?: boolean;
  /** Optional clock override for deterministic tests. */
  readonly nowMs?: number;
}

export interface InboxTriageController {
  /** Scoped unified inbox model for rendering the Inbox view & mode badge. */
  readonly inbox: UnifiedInboxModel;
  /** Unscoped unified inbox model across all spaces (for global badge consistency). */
  readonly allSpacesInbox: UnifiedInboxModel;
  /** Currently pinned viewing key (if an opened idle item is held under pointer). */
  readonly pinnedViewingKey: string | undefined;
  /** Pin a clicked unread/woken item in place so it never jumps away under the pointer. */
  readonly pinViewingItem: (item: UnifiedInboxItem) => void;
  /** Clear the viewing pin. */
  readonly clearViewingPin: () => void;
  /** Mark an idle/woken item done (`e` / `✓`). No-op on unresolved `needsYou`. */
  readonly settleItem: (item: UnifiedInboxItem) => void;
  /** Mark one inbox item as read using its storage class. */
  readonly markItemRead: (item: UnifiedInboxItem) => void;
  /** Mark all unread finished items in `items` as read in one step. */
  readonly markAllRead: (items: readonly UnifiedInboxItem[]) => void;
  /** Snooze an item until a preset (`30m` | `1h` | `3h` | `tomorrow`). */
  readonly snoozeItem: (item: UnifiedInboxItem, preset: SnoozePreset) => void;
  /** Reversible inbox archive (`a`). */
  readonly archiveItem: (item: UnifiedInboxItem) => void;
  /** Wake a snoozed item or restore an inbox-archived item back to active. */
  readonly restoreItem: (item: UnifiedInboxItem) => void;
  /** Pop and reverse the latest triage mutation (`u`). Returns true when undone. */
  readonly undoLast: () => boolean;
  /** Whether an undo entry is currently available. */
  readonly canUndo: boolean;
}

function formatSnoozeTime(untilMs: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(untilMs));
  } catch {
    return new Date(untilMs).toTimeString().slice(0, 5);
  }
}

export function useInboxTriageState({
  sources,
  currentSpaceKey,
  spaceScope = 'all',
  activeConversationKey,
  inboxActive = true,
  nowMs: fixedNowMs,
}: UseInboxTriageOptions): InboxTriageController {
  const { t, locale } = useI18n();
  const seenV2 = useConversationSeen();
  const seenV1 = useSyncExternalStore(subscribeSessionSeen, sessionSeenSnapshot, sessionSeenSnapshot);
  const savedTriage = useSyncExternalStore(
    subscribeConversationTriage,
    conversationTriageSnapshot,
    conversationTriageSnapshot,
  );

  const temporary = useSyncExternalStore(subscribeTemporaryInbox, temporaryInboxSnapshot, temporaryInboxSnapshot);
  const [clockTick, setClockTick] = useState(() => Date.now());
  const nowMs = fixedNowMs ?? clockTick;
  const [pinnedViewingKey, setPinnedViewingKey] = useState<string | undefined>(undefined);
  const previousAttentionKeys = useRef<ReadonlySet<string>>(new Set());
  const [dismissedActiveKey, setDismissedActiveKey] = useState<string | undefined>(undefined);
  const undoStackRef = useRef<UndoEntry[]>([]);
  const [undoDepth, setUndoDepth] = useState(0);

  const allEntries = useMemo(() => buildUnifiedConversationEntries(sources), [sources]);
  const { effectiveSeen, triageMap } = useMemo(() => {
    const savedSeen = withLegacySeenFallback(seenV2, currentSpaceKey, seenV1);
    let seen: Record<string, SeenRecord> | undefined;
    let triage: Record<string, TriageRecord> | undefined;
    for (const entry of allEntries) {
      if (entry.kind !== 'session' || entry.session.ephemeral !== true) continue;
      const key = encodeConversationRef({ spaceKey: entry.spaceKey, kind: 'session', id: entry.session.id });
      seen ??= { ...savedSeen };
      triage ??= { ...savedTriage };
      const seenRecord = temporary.seen[key];
      const triageRecord = temporary.triage[key];
      if (seenRecord === undefined) delete seen[key];
      else seen[key] = seenRecord;
      if (triageRecord === undefined) delete triage[key];
      else triage[key] = triageRecord;
    }
    return { effectiveSeen: seen ?? savedSeen, triageMap: triage ?? savedTriage };
  }, [allEntries, currentSpaceKey, savedTriage, seenV1, seenV2, temporary]);

  const nextExpiry = nextSnoozeExpiryMs(triageMap, nowMs);
  useEffect(() => {
    if (fixedNowMs !== undefined || nextExpiry === undefined) return undefined;
    const delay = Math.max(100, nextExpiry - Date.now() + 50);
    const timer = window.setTimeout(() => {
      setClockTick(Date.now());
    }, Math.min(delay, 2_147_483_647));
    return () => { window.clearTimeout(timer); };
  }, [nextExpiry, fixedNowMs]);

  const scopedEntries = useMemo(
    () => allEntries.filter((entry) => matchesSpaceScope(spaceScope, entry.spaceKey)),
    [allEntries, spaceScope],
  );

  // Clear the viewing pin as soon as the user navigates to another conversation,
  // or the pinned conversation resumes execution (`busy === true`).
  const pinnedEntryBusy = useMemo(() => {
    if (pinnedViewingKey === undefined) return false;
    for (const entry of allEntries) {
      const key = entry.kind === 'session'
        ? encodeConversationRef({ spaceKey: entry.spaceKey, kind: 'session', id: entry.session.id })
        : encodeConversationRef({ spaceKey: entry.spaceKey, kind: 'room', id: entry.room.id });
      if (key === pinnedViewingKey) {
        return entry.kind === 'session' ? entry.session.busy : entry.room.busy;
      }
    }
    return false;
  }, [allEntries, pinnedViewingKey]);

  const prevActiveKeyRef = useRef<string | undefined>(activeConversationKey);
  const pinnedObservedActiveRef = useRef(false);
  useEffect(() => {
    const prevActive = prevActiveKeyRef.current;
    prevActiveKeyRef.current = activeConversationKey;
    if (pinnedViewingKey === undefined) {
      pinnedObservedActiveRef.current = false;
      return;
    }
    if (pinnedEntryBusy) {
      pinnedObservedActiveRef.current = false;
      setPinnedViewingKey(undefined);
      return;
    }
    if (activeConversationKey === pinnedViewingKey) {
      pinnedObservedActiveRef.current = true;
      return;
    }
    // Clear the pin once the pinned conversation was observed active and the
    // user navigated away, or if navigation transitioned to a different
    // conversation while the pinned one was still in flight. Keep it pinned
    // while `activeConversationKey` remains unchanged on the prior conversation
    // during an async cross-space navigation flight.
    if (pinnedObservedActiveRef.current || activeConversationKey !== prevActive) {
      pinnedObservedActiveRef.current = false;
      setPinnedViewingKey(undefined);
    }
  }, [activeConversationKey, pinnedViewingKey, pinnedEntryBusy]);

  // Clear an explicit settle/snooze dismissal on the currently open conversation
  // when navigating to another conversation or when the open conversation starts
  // executing again.
  const activeEntryBusy = useMemo(() => {
    if (activeConversationKey === undefined) return false;
    for (const entry of allEntries) {
      const key = entry.kind === 'session'
        ? encodeConversationRef({ spaceKey: entry.spaceKey, kind: 'session', id: entry.session.id })
        : encodeConversationRef({ spaceKey: entry.spaceKey, kind: 'room', id: entry.room.id });
      if (key === activeConversationKey) {
        return entry.kind === 'session' ? entry.session.busy : entry.room.busy;
      }
    }
    return false;
  }, [allEntries, activeConversationKey]);

  useEffect(() => {
    if (dismissedActiveKey === undefined) return;
    if (dismissedActiveKey !== activeConversationKey || activeEntryBusy) {
      setDismissedActiveKey(undefined);
    }
  }, [activeConversationKey, activeEntryBusy, dismissedActiveKey]);

  const visibleActiveKey =
    activeConversationKey !== undefined && activeConversationKey !== dismissedActiveKey
      ? activeConversationKey
      : undefined;

  useEffect(() => {
    if (!inboxActive) {
      pinnedObservedActiveRef.current = false;
      setPinnedViewingKey(undefined);
    }
  }, [inboxActive]);

  const inbox = useMemo<UnifiedInboxModel>(() => {
    if (scopedEntries.length === 0) return EMPTY_UNIFIED_INBOX;
    return buildUnifiedInbox(scopedEntries, effectiveSeen, triageMap, nowMs, {
      pinnedViewingKey,
      activeConversationKey: visibleActiveKey,
    });
  }, [scopedEntries, effectiveSeen, triageMap, nowMs, pinnedViewingKey, visibleActiveKey]);

  const allSpacesInbox = useMemo<UnifiedInboxModel>(() => {
    if (allEntries.length === 0) return EMPTY_UNIFIED_INBOX;
    if (scopedEntries.length === allEntries.length) return inbox;
    return buildUnifiedInbox(allEntries, effectiveSeen, triageMap, nowMs, {
      pinnedViewingKey,
      activeConversationKey: visibleActiveKey,
    });
  }, [allEntries, scopedEntries.length, inbox, effectiveSeen, triageMap, nowMs, pinnedViewingKey, visibleActiveKey]);

  useEffect(() => {
    const previous = previousAttentionKeys.current;
    const observed = new Set<string>();
    previousAttentionKeys.current = observed;
    if (allEntries.length === 0) return;

    const items = new Map<string, UnifiedInboxItem>();
    for (const bucket of [allSpacesInbox.active, allSpacesInbox.working, allSpacesInbox.snoozed, allSpacesInbox.archived]) {
      for (const item of bucket) {
        items.set(item.encodedKey, item);
        if (item.triageClass === 'active' || item.needsYou || item.reason === 'running') {
          observed.add(item.encodedKey);
        }
      }
    }

    const changedCursors: TriageCursorEntry[] = [];
    const pending: (TriageCursorEntry & { reason?: InboxReason })[] = [];
    for (const entry of allEntries) {
      const conversation = entry.kind === 'session' ? entry.session : entry.room;
      const ref: ConversationRef = { spaceKey: entry.spaceKey, kind: entry.kind, id: conversation.id };
      if (conversation.archived || (entry.kind === 'session' && entry.session.private)) continue;
      const key = encodeConversationRef(ref);
      const persistence = entry.kind === 'session' && entry.session.ephemeral === true ? 'temporary' : 'saved';
      const cursor = entry.kind === 'session'
        ? sessionAttentionCursor(entry.session)
        : { seq: Math.max(0, Math.trunc(entry.room.lastSeq)) };
      const record = triageMap[key];
      const sameCursor = record !== undefined && isAttentionCursorSame(cursor, record);
      if (record !== undefined && !sameCursor) changedCursors.push({ ref, cursor, persistence });
      if (conversation.busy) {
        // A cleanup-only snapshot can be busy without appearing in Working.
        if (previous.has(key)) observed.add(key);
        continue;
      }

      const item = items.get(key);
      if (item?.needsYou || item?.reason === 'running') continue;
      const currentClass = item?.triageClass ?? 'hidden';
      // A turn can finish while being viewed and already be read on the first
      // idle snapshot. Its prior running/gated state still makes it pending.
      if (currentClass !== 'active' && !(currentClass === 'hidden' && previous.has(key))) continue;

      if (sameCursor && record.s === 'pending') continue;
      pending.push({ ref, cursor, reason: item?.reason, persistence });
    }

    clearChangedTriageMarks(changedCursors);
    retainPendingConversations(pending, fixedNowMs ?? Date.now());
  }, [allEntries, allSpacesInbox, triageMap, fixedNowMs]);

  useEffect(() => {
    const remaining = undoStackRef.current.filter((entry) => (
      entry.persistence !== 'temporary' || hasTemporaryInboxEntry(encodeConversationRef(entry.ref))
    ));
    if (remaining.length !== undoStackRef.current.length) {
      undoStackRef.current = remaining;
      setUndoDepth(remaining.length);
    }
    if (pinnedViewingKey !== undefined && !allEntries.some((entry) => encodeConversationRef({
      spaceKey: entry.spaceKey,
      kind: entry.kind,
      id: entry.kind === 'session' ? entry.session.id : entry.room.id,
    }) === pinnedViewingKey)) setPinnedViewingKey(undefined);
  }, [temporary, allEntries, pinnedViewingKey]);

  const pushUndo = useCallback((entry: UndoEntry) => {
    const next = [...undoStackRef.current.slice(-9), entry];
    undoStackRef.current = next;
    setUndoDepth(next.length);
  }, []);

  const undoLast = useCallback((): boolean => {
    const stack = undoStackRef.current;
    if (stack.length === 0) return false;
    const top = stack.at(-1)!;
    undoStackRef.current = stack.slice(0, -1);
    setUndoDepth(undoStackRef.current.length);

    if (top.prevRecord === undefined) {
      clearConversationTriage(top.ref, top.persistence);
    } else {
      restoreConversationTriage(top.ref, top.prevRecord, top.persistence);
    }

    const topKey = encodeConversationRef(top.ref);
    setDismissedActiveKey((current) => (current === topKey ? undefined : current));
    if (top.restoreUnread) {
      cancelPendingConversationOpen(top.ref);
      markConversationUnread(top.ref, top.cursor, top.persistence);
      if (top.persistence === 'saved' && top.ref.spaceKey === top.currentSpaceKey && top.ref.kind === 'session') {
        markSessionUnread(top.ref.id, top.cursor.seq);
      }
    }
    return true;
  }, []);

  const pinViewingItem = useCallback((item: UnifiedInboxItem) => {
    pinnedObservedActiveRef.current = false;
    if (!item.needsYou && !item.busy) {
      setPinnedViewingKey(item.encodedKey);
    } else {
      setPinnedViewingKey(undefined);
    }
  }, []);

  const clearViewingPin = useCallback(() => {
    pinnedObservedActiveRef.current = false;
    setPinnedViewingKey(undefined);
  }, []);

  const markItemRead = useCallback((item: UnifiedInboxItem) => {
    recordViewedSession(item.ref, item.attentionCursor, item.ephemeral === true ? 'temporary' : 'saved', item.spaceKey === currentSpaceKey);
  }, [currentSpaceKey]);

  const settleItem = useCallback((item: UnifiedInboxItem) => {
    if (item.needsYou) return;
    const persistence = item.ephemeral === true ? 'temporary' : 'saved';
    const prevRecord = persistence === 'temporary' ? temporaryInboxSnapshot().triage[item.encodedKey] : conversationTriageSnapshot()[item.encodedKey];
    if (pinnedViewingKey === item.encodedKey) {
      pinnedObservedActiveRef.current = false;
      setPinnedViewingKey(undefined);
    }
    if (activeConversationKey === item.encodedKey) {
      setDismissedActiveKey(item.encodedKey);
    }
    settleConversation(item.ref, item.attentionCursor, item.reason, fixedNowMs ?? Date.now(), persistence);
    markItemRead(item);
    pushUndo({
      ref: item.ref,
      cursor: item.attentionCursor,
      prevRecord,
      restoreUnread: item.unread,
      currentSpaceKey,
      persistence,
    });
    pushToast({
      tone: 'info',
      text: t('sidebar.inbox.settledToast'),
      durationMs: UNDO_TOAST_MS,
      action: { label: t('sidebar.inbox.undo'), run: () => { undoLast(); } },
    });
  }, [activeConversationKey, currentSpaceKey, fixedNowMs, pinnedViewingKey, markItemRead, pushUndo, t, undoLast]);

  const markAllRead = useCallback((items: readonly UnifiedInboxItem[]) => {
    const targets = items.filter((item) => !item.needsYou && !item.busy && item.unread);
    if (targets.length === 0) return;
    for (const item of targets) markItemRead(item);
    pushToast({
      tone: 'info',
      text: t('activity.markAllReadDone'),
    });
  }, [markItemRead, t]);

  const snoozeItem = useCallback((item: UnifiedInboxItem, preset: SnoozePreset) => {
    const persistence = item.ephemeral === true ? 'temporary' : 'saved';
    const prevRecord = persistence === 'temporary' ? temporaryInboxSnapshot().triage[item.encodedKey] : conversationTriageSnapshot()[item.encodedKey];
    const stamp = fixedNowMs ?? Date.now();
    const untilMs = computeSnoozeUntilMs(preset, new Date(stamp));
    if (pinnedViewingKey === item.encodedKey) setPinnedViewingKey(undefined);
    if (activeConversationKey === item.encodedKey) setDismissedActiveKey(item.encodedKey);
    snoozeConversation(item.ref, item.attentionCursor, untilMs, item.reason, stamp, persistence);
    pushUndo({
      ref: item.ref,
      cursor: item.attentionCursor,
      prevRecord,
      restoreUnread: false,
      currentSpaceKey,
      persistence,
    });
    pushToast({
      tone: 'info',
      text: t('sidebar.inbox.snoozedToast', { time: formatSnoozeTime(untilMs, locale) }),
      durationMs: UNDO_TOAST_MS,
      action: { label: t('sidebar.inbox.undo'), run: () => { undoLast(); } },
    });
  }, [activeConversationKey, currentSpaceKey, fixedNowMs, locale, pinnedViewingKey, pushUndo, t, undoLast]);

  const archiveItem = useCallback((item: UnifiedInboxItem) => {
    if (item.needsYou) return;
    const persistence = item.ephemeral === true ? 'temporary' : 'saved';
    const prevRecord = persistence === 'temporary' ? temporaryInboxSnapshot().triage[item.encodedKey] : conversationTriageSnapshot()[item.encodedKey];
    if (pinnedViewingKey === item.encodedKey) setPinnedViewingKey(undefined);
    archiveConversationTriage(item.ref, item.attentionCursor, item.reason, fixedNowMs ?? Date.now(), persistence);
    pushUndo({
      ref: item.ref,
      cursor: item.attentionCursor,
      prevRecord,
      restoreUnread: false,
      currentSpaceKey,
      persistence,
    });
    pushToast({
      tone: 'info',
      text: t('sidebar.inbox.archivedToast'),
      durationMs: UNDO_TOAST_MS,
      action: { label: t('sidebar.inbox.undo'), run: () => { undoLast(); } },
    });
  }, [currentSpaceKey, fixedNowMs, pinnedViewingKey, pushUndo, t, undoLast]);

  const restoreItem = useCallback((item: UnifiedInboxItem) => {
    const persistence = item.ephemeral === true ? 'temporary' : 'saved';
    clearConversationTriage(item.ref, persistence);
    if (!item.needsYou && !item.busy && !item.unread && item.attentionCursor.seq > 0) {
      markConversationUnread(item.ref, item.attentionCursor, persistence);
      if (persistence === 'saved' && item.spaceKey === currentSpaceKey && item.ref.kind === 'session') {
        markSessionUnread(item.ref.id, item.attentionCursor.seq);
      }
    }
    pushToast({
      tone: 'info',
      text: t('sidebar.inbox.restoredToast'),
    });
  }, [currentSpaceKey, t]);

  return {
    inbox,
    allSpacesInbox,
    pinnedViewingKey,
    pinViewingItem,
    clearViewingPin,
    settleItem,
    markItemRead,
    markAllRead,
    snoozeItem,
    archiveItem,
    restoreItem,
    undoLast,
    canUndo: undoDepth > 0,
  };
}
