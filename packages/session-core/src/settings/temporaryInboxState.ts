import type { TemporaryInboxUpdate } from '@kiki/protocol';
import type { ConversationSeenMap, ConversationSeenRecord } from './sessionReadState';
import type { ConversationTriageMap, TriageRecord } from './sessionTriage';

export type ConversationPersistence = 'saved' | 'temporary' | 'unknown';

export interface TemporaryInboxState {
  readonly seen?: ConversationSeenRecord;
  readonly triage?: TriageRecord;
}

const emptyState: TemporaryInboxState = {};
const entries = new Map<string, TemporaryInboxState>();
const viewOverlays = new Map<string, ConversationSeenRecord>();
const listeners = new Set<() => void>();
const writers = new Set<(key: string, update: TemporaryInboxUpdate) => void>();
let snapshot: { readonly seen: ConversationSeenMap; readonly triage: ConversationTriageMap } | undefined;

function publish(): void {
  snapshot = undefined;
  for (const listener of listeners) listener();
}

export function temporaryInboxSnapshot(): { readonly seen: ConversationSeenMap; readonly triage: ConversationTriageMap } {
  if (snapshot !== undefined) return snapshot;
  const seen: Record<string, ConversationSeenRecord> = {};
  const triage: Record<string, TriageRecord> = {};
  for (const [key, state] of entries) {
    if (state.seen !== undefined) seen[key] = state.seen;
    if (state.triage !== undefined) triage[key] = state.triage;
    const overlay = viewOverlays.get(key);
    if (overlay !== undefined && (state.seen?.epoch !== overlay.epoch || (state.seen?.seq ?? -1) < overlay.seq)) seen[key] = overlay;
  }
  snapshot = { seen, triage };
  return snapshot;
}

export function subscribeTemporaryInbox(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function subscribeTemporaryInboxMutations(writer: (key: string, update: TemporaryInboxUpdate) => void): () => void {
  writers.add(writer);
  return () => { writers.delete(writer); };
}

export function hasTemporaryInboxEntry(key: string): boolean {
  return entries.has(key);
}

export function applyTemporaryInboxSnapshot(
  previousKeys: ReadonlySet<string>,
  next: ReadonlyMap<string, TemporaryInboxState | undefined>,
): void {
  let changed = false;
  for (const key of previousKeys) {
    if (!next.has(key)) {
      viewOverlays.delete(key);
      changed = entries.delete(key) || changed;
    }
  }
  for (const [key, state] of next) {
    const current = entries.get(key);
    const incoming = state ?? current ?? emptyState;
    if (current !== undefined && JSON.stringify(current) === JSON.stringify(incoming)) continue;
    entries.set(key, incoming);
    changed = true;
  }
  if (changed) publish();
}

export function showTemporaryInboxOpen(key: string, seen: ConversationSeenRecord): () => boolean {
  if (!entries.has(key)) return () => false;
  viewOverlays.set(key, seen);
  publish();
  return () => {
    if (viewOverlays.get(key) !== seen) return false;
    viewOverlays.delete(key);
    publish();
    return true;
  };
}

export function updateTemporaryInbox(
  key: string,
  change: (state: TemporaryInboxState) => TemporaryInboxState,
): void {
  const current = entries.get(key);
  if (current === undefined) return;
  const next = change(current);
  if (next === current) return;
  entries.set(key, next);
  const update: TemporaryInboxUpdate = {};
  if (next.seen !== current.seen) update.seen = next.seen ?? null;
  if (next.triage !== current.triage) update.triage = next.triage ?? null;
  for (const writer of writers) writer(key, update);
  publish();
}
