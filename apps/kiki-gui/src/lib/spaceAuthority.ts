/**
 * Space preference authority (spaces semantics design 2026-10-02 §6.1, §6.2).
 *
 * A space's appearance and reading choices belong to the space, not to the
 * machine showing them: `SpaceDetail.preferences` from the server is the fact,
 * and everything in this module is either a cache of it or a draft a save is
 * still carrying. Nothing here writes back to the older device-global settings.
 *
 * Two identities matter and they are not the same: `homeId` says which space,
 * and `serverId` says which server serves it. The cache is keyed by both, so
 * two connections that happen to use the same home id never read each other's
 * values. At boot only the home is known, so a "last known" entry is used until
 * `/meta` and the space detail arrive; the confirmed values then replace it.
 */

import type { SpaceDetail, SpacePreferenceValues } from '@kiki/protocol';


import type { KikiClient } from './client';
import { SPACE_ITEM_IDS, spaceSettingsApi, type SpacePreferenceItem } from './spaceSettings';

type PreferenceFrame = Pick<SpaceDetail, 'preferences' | 'preference_authority'>;

export interface SpaceIdentity {
  readonly serverId: string;
  readonly homeId: string;
}

export function spaceIdentityKey(identity: SpaceIdentity): string {
  return `${identity.serverId}|${identity.homeId}`;
}

/** `null` until `/meta` identifies the server; the home alone is not enough. */
export function spaceIdentityOf(serverId: string | undefined, homeId: string): SpaceIdentity | null {
  return serverId === undefined || serverId === '' ? null : { serverId, homeId };
}

// ---------------------------------------------------------------------------
// The device cache, keyed by server + home.
// ---------------------------------------------------------------------------

const CACHE_KEY = 'kiki.spacePreferences.cache';

interface SpacePreferenceCache {
  readonly entries: Record<string, SpacePreferenceValues>;
  /** Only values read with explicit server authority may paint before the next read. */
  readonly authorities: Record<string, boolean>;
  /** Written on every confirm so the next launch paints before the server answers. */
  readonly lastKnown: { readonly homeId: string; readonly serverId: string; readonly values: SpacePreferenceValues } | null;
  /** Spaces whose "which look is mine" question this device has already settled. */
  readonly resolved: Record<string, true>;
}

const EMPTY_CACHE: SpacePreferenceCache = { entries: {}, authorities: {}, lastKnown: null, resolved: {} };

function readCache(): SpacePreferenceCache {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw === null) return EMPTY_CACHE;
    const parsed = JSON.parse(raw) as Partial<SpacePreferenceCache>;
    return {
      entries: typeof parsed.entries === 'object' && parsed.entries !== null ? parsed.entries : {},
      authorities: typeof parsed.authorities === 'object' && parsed.authorities !== null ? parsed.authorities : {},
      lastKnown: parsed.lastKnown ?? null,
      resolved: typeof parsed.resolved === 'object' && parsed.resolved !== null ? parsed.resolved : {},
    };
  } catch {
    return EMPTY_CACHE;
  }
}

function writeCache(next: SpacePreferenceCache): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(next));
  } catch {
    // The cache is a convenience; the server stays authoritative.
  }
}

/** Forget this device's cached copy for one space (tests and explicit resets). */
export function dropCachedSpacePreferences(identity: SpaceIdentity): void {
  const cache = readCache();
  const entries = { ...cache.entries };
  delete entries[spaceIdentityKey(identity)];
  const authorities = { ...cache.authorities };
  delete authorities[spaceIdentityKey(identity)];
  const resolved = { ...cache.resolved };
  delete resolved[spaceIdentityKey(identity)];
  const matchesLastKnown = cache.lastKnown?.homeId === identity.homeId && cache.lastKnown.serverId === identity.serverId;
  writeCache({ ...cache, entries, authorities, resolved, lastKnown: matchesLastKnown ? null : cache.lastKnown });
}

// ---------------------------------------------------------------------------
// Live state
// ---------------------------------------------------------------------------

/** How a preference item's write is going, per item. */
export interface SpaceWriteState {
  readonly state: 'saving' | 'error';
  readonly error?: unknown;
}

export interface SpaceAuthorityState {
  readonly identity: SpaceIdentity | null;
  /** The server's own preferences for this space; `null` before the first read. */
  readonly confirmed: SpacePreferenceValues | null;
  /** False while only the boot cache is known, or the space has no authority yet. */
  readonly authoritative: boolean;
  /** The value a person just asked for, before the server confirmed it. */
  readonly drafts: Readonly<Partial<Record<SpacePreferenceItem, unknown>>>;
  readonly writes: Readonly<Partial<Record<SpacePreferenceItem, SpaceWriteState>>>;
  /** This device kept a different appearance than the space's own. */
  readonly deviceConflict: boolean;
  /** Set once a detail has been read, so surfaces can tell "empty" from "unread". */
  readonly loaded: boolean;
}

const IDLE: SpaceAuthorityState = {
  identity: null, confirmed: null, authoritative: false,
  drafts: {}, writes: {}, deviceConflict: false, loaded: false,
};

let state: SpaceAuthorityState = IDLE;
let generation = 0;
let writeSequence = 0;
let confirmedVersion = 0;
let latestWrites: Partial<Record<SpacePreferenceItem, number>> = {};
let fieldVersions: Partial<Record<SpacePreferenceItem, number>> = {};
let deviceImport: DeviceImport | undefined;
const listeners = new Set<() => void>();

function holdsIdentity(identity: SpaceIdentity): boolean {
  return state.identity !== null && spaceIdentityKey(state.identity) === spaceIdentityKey(identity);
}

function resetGeneration(): void {
  generation += 1;
  latestWrites = {};
  fieldVersions = {};
  deviceImport = undefined;
}

export function subscribeSpaceAuthority(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Stable identity between changes, for `useSyncExternalStore`. */
export function spaceAuthoritySnapshot(): SpaceAuthorityState {
  return state;
}

/** First-render snapshot for the same hook. */
export function spaceAuthorityServerSnapshot(): SpaceAuthorityState {
  return IDLE;
}

function publish(next: SpaceAuthorityState): void {
  state = next;
  for (const listener of listeners) listener();
  notifySinks();
}

/** Remember one space's values for the next launch, without touching the rest. */
function rememberValues(identity: SpaceIdentity, detail: PreferenceFrame, lastKnown = true): void {
  const cache = readCache();
  const values = detail.preferences;
  writeCache({
    ...cache,
    entries: { ...cache.entries, [spaceIdentityKey(identity)]: values },
    authorities: { ...cache.authorities, [spaceIdentityKey(identity)]: detail.preference_authority },
    lastKnown: lastKnown ? { homeId: identity.homeId, serverId: identity.serverId, values } : cache.lastKnown,
  });
}

/** True once this device has settled the "which look is mine" question here. */
export function spaceDeviceConflictResolved(identity: SpaceIdentity): boolean {
  return readCache().resolved[spaceIdentityKey(identity)] === true;
}

/** Home-only fallback is for boot; a known server reads only its own entry. */
export function loadCachedSpacePreferences(homeId: string, serverId?: string): void {
  const cache = readCache();
  const boot = cache.lastKnown?.homeId === homeId ? cache.lastKnown : null;
  const identity = serverId === undefined ? (boot === null ? null : { serverId: boot.serverId, homeId }) : { serverId, homeId };
  if (identity === null || (holdsIdentity(identity) && state.loaded)) return;
  const cached = serverId === undefined ? boot?.values ?? null : cache.entries[spaceIdentityKey(identity)] ?? null;
  const confirmed = cache.authorities[spaceIdentityKey(identity)] === true ? cached : null;
  const preserveDrafts =
    (state.identity === null || holdsIdentity(identity)) &&
    (Object.keys(state.drafts).length > 0 || Object.keys(state.writes).length > 0);
  if (!holdsIdentity(identity)) resetGeneration();
  publish({
    ...IDLE,
    identity,
    confirmed,
    ...(preserveDrafts ? { drafts: state.drafts, writes: state.writes } : {}),
  });
}

/** Accept a fresh detail without discarding this identity's unsaved edits. */
export function configureSpaceAuthority(identity: SpaceIdentity, detail: PreferenceFrame | SpaceDetail): void {
  const same = holdsIdentity(identity);
  if (!same) resetGeneration();
  rememberValues(identity, detail);
  let base = same ? state : IDLE;
  // The space got its own values some other way: what a failed import was
  // carrying is saved where it matches, and stays an unsaved choice where not.
  if (detail.preference_authority && deviceImport?.error !== undefined) {
    base = withoutUnsaved(base, ownedImportItems(deviceImport).filter((item) => sameValue(base.drafts[item], detail.preferences[item])));
    deviceImport = undefined;
  }
  publish({
    ...base,
    identity,
    confirmed: detail.preferences,
    authoritative: detail.preference_authority,
    loaded: true,
  });
}

/** No detail (browser host, or a server without the route): back to device values. */
export function clearSpaceAuthority(): void {
  if (state === IDLE) return;
  resetGeneration();
  publish(IDLE);
}

/**
 * This device kept a different appearance than the space's own. Raised once per
 * device and space, never as a silent overwrite: the person chooses which one
 * the space uses.
 */
export function markSpaceDeviceConflict(): void {
  if (state.deviceConflict) return;
  publish({ ...state, deviceConflict: true });
}

export function resolveSpaceDeviceConflict(identity?: SpaceIdentity): void {
  const target = identity ?? state.identity;
  if (target !== null) {
    const cache = readCache();
    writeCache({ ...cache, resolved: { ...cache.resolved, [spaceIdentityKey(target)]: true } });
  }
  if (target !== null && holdsIdentity(target) && state.deviceConflict) publish({ ...state, deviceConflict: false });
}

/** The value to show or apply: the draft if a save is carrying one, else confirmed. */
export function spacePreferenceValue<K extends SpacePreferenceItem>(item: K): SpacePreferenceValues[K] | undefined {
  const draft = state.drafts[item];
  if (draft !== undefined) return draft as SpacePreferenceValues[K];
  return state.confirmed === null ? undefined : state.confirmed[item];
}

/** The value the server confirmed — never a draft. */
export function spaceConfirmedValue<K extends SpacePreferenceItem>(item: K): SpacePreferenceValues[K] | undefined {
  return state.confirmed === null ? undefined : state.confirmed[item];
}

export function spacePreferenceEnabled(): boolean {
  return state.confirmed !== null || ports !== undefined;
}

// ---------------------------------------------------------------------------
// Writing: every change is a preview and its apply, never a direct write.
// ---------------------------------------------------------------------------

export interface SpacePreferencePorts {
  /** The connected client, or `null` while disconnected. */
  readonly client: () => KikiClient | null;
  /** The space whose preferences are on screen (`main` included). */
  readonly spaceId: () => string;
  readonly identity: () => SpaceIdentity | null;
  /** The detail an apply returned, so the page's query shows the real result. */
  readonly onDetail?: (detail: SpaceDetail) => void;
}

let ports: SpacePreferencePorts | undefined;
/** Sinks run on every state change; the detail surface refreshes its query here. */
const sinks = new Set<() => void>();

export function configureSpacePreferencePorts(next?: SpacePreferencePorts): void {
  ports = next;
}

export function subscribeSpacePreferenceSinks(listener: () => void): () => void {
  sinks.add(listener);
  return () => { sinks.delete(listener); };
}

function notifySinks(): void {
  for (const sink of sinks) sink();
}

/** Preserve fields saved since a request began; revisions on the wire are opaque. */
function reconcileDetail<T extends PreferenceFrame>(identity: SpaceIdentity, detail: T, version: number, stale: readonly SpacePreferenceItem[] = []): T {
  if (!holdsIdentity(identity) || state.confirmed === null) return detail;
  const preferences = { ...detail.preferences };
  for (const item of Object.keys(SPACE_ITEM_IDS) as SpacePreferenceItem[]) {
    if ((fieldVersions[item] ?? 0) > version || stale.includes(item)) {
      Object.assign(preferences, { [item]: state.confirmed[item] });
    }
  }
  const savedWhilePending = Object.values(fieldVersions).some((saved) => saved > version);
  return { ...detail, preferences, preference_authority: savedWhilePending ? state.authoritative : detail.preference_authority };
}

export async function readSpacePreferenceFrame(client: KikiClient, identity: SpaceIdentity): Promise<PreferenceFrame> {
  const version = confirmedVersion;
  const values = await spaceSettingsApi(client).preferences(identity.homeId);
  return reconcileDetail(identity, values, version);
}

/** A background detail read must not undo a save completed while it was pending. */
export async function readSpacePreferenceDetail(client: KikiClient, identity: SpaceIdentity): Promise<SpaceDetail> {
  const version = confirmedVersion;
  const detail = await spaceSettingsApi(client).detail(identity.homeId);
  return reconcileDetail(identity, detail, version);
}

/**
 * Write one preference through preview → apply. A failure keeps the draft and
 * records the error. Only this identity's latest operation may settle its draft.
 */
export async function writeSpacePreferenceItem<K extends SpacePreferenceItem>(
  item: K,
  value: SpacePreferenceValues[K],
): Promise<boolean> {
  return writeSpacePreferenceBatch({ [item]: value });
}

/** Write multiple space preferences in one atomic preview → apply round-trip. */
export async function writeSpacePreferenceBatch(
  values: Partial<SpacePreferenceValues>,
): Promise<boolean> {
  const active = ports;
  if (active === undefined) return false;
  const items = preferenceItems(values);
  if (items.length === 0) return false;
  const client = active.client();
  const identity = active.identity();
  if (client === null || identity === null || identity.serverId === '' || active.spaceId() !== identity.homeId) {
    const drafts = { ...state.drafts };
    const writes = { ...state.writes };
    const error = new Error('Space server is unidentified');
    for (const item of items) {
      drafts[item] = values[item];
      writes[item] = { state: 'error' as const, error };
    }
    publish({ ...state, drafts, writes });
    return false;
  }
  if (!holdsIdentity(identity)) {
    loadCachedSpacePreferences(identity.homeId, identity.serverId);
  }
  return writeSpacePreferenceValues(client, identity, values);
}

/** The explicit device-look choice uses the same guarded write path as one item. */
export async function writeSpacePreferenceValues(
  client: KikiClient,
  identity: SpaceIdentity,
  values: Partial<SpacePreferenceValues>,
): Promise<boolean> {
  if (!holdsIdentity(identity)) return false;
  const items = preferenceItems(values);
  if (items.length === 0) return false;
  // A first import that failed goes first: applying one edit to a space with no
  // preferences of its own closes the door on the rest of this device's look.
  resumeFailedImport();
  const sequence = markSaving(items, values);
  return queueWrite(client, identity, items, values, sequence);
}

// ---------------------------------------------------------------------------
// One update at a time per server. The server holds a single lock around every
// apply, import and undo, and refuses a second caller instead of queueing it.
// ---------------------------------------------------------------------------

interface QueuedWrite {
  client: KikiClient;
  readonly identity: SpaceIdentity;
  readonly generation: number;
  readonly ports: SpacePreferencePorts | undefined;
  readonly values: Partial<Record<SpacePreferenceItem, unknown>>;
  readonly sequences: Partial<Record<SpacePreferenceItem, number>>;
  readonly waiters: ((saved: boolean) => void)[];
}

type QueuedJob = { readonly write: QueuedWrite } | { readonly task: () => Promise<void> };

const queues = new Map<string, QueuedJob[]>();

function enqueue(serverId: string, job: QueuedJob): void {
  const queue = queues.get(serverId);
  if (queue !== undefined) {
    queue.push(job);
    return;
  }
  const started = [job];
  queues.set(serverId, started);
  void drain(serverId, started);
}

async function drain(serverId: string, queue: QueuedJob[]): Promise<void> {
  // Yield once so the fields one click writes leave as one change.
  await Promise.resolve();
  for (let job = queue.shift(); job !== undefined; job = queue.shift()) {
    if ('task' in job) {
      await job.task();
    } else {
      const saved = await sendWrite(job.write);
      for (const settle of job.write.waiters) settle(saved);
    }
  }
  queues.delete(serverId);
}

/** Run any other change that takes the server's space lock in the same order. */
export function runSpaceUpdate<T>(serverId: string, work: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    enqueue(serverId, { task: async () => { try { resolve(await work()); } catch (error) { reject(error); } } });
  });
}

/** An unsent change takes newer values, so only the latest of each field goes out. */
function queueWrite(
  client: KikiClient,
  identity: SpaceIdentity,
  items: readonly SpacePreferenceItem[],
  values: Partial<SpacePreferenceValues>,
  sequence: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    const tail = queues.get(identity.serverId)?.at(-1);
    const joined = tail !== undefined && 'write' in tail && tail.write.generation === generation
      && spaceIdentityKey(tail.write.identity) === spaceIdentityKey(identity)
      ? tail.write
      : undefined;
    const write: QueuedWrite = joined
      ?? { client, identity, generation, ports, values: {}, sequences: {}, waiters: [] };
    write.client = client;
    write.waiters.push(resolve);
    for (const item of items) {
      write.values[item] = values[item];
      write.sequences[item] = sequence;
    }
    if (joined === undefined) enqueue(identity.serverId, { write });
  });
}

async function sendWrite(write: QueuedWrite): Promise<boolean> {
  const { client, identity, sequences, ports: active, generation: startedGeneration } = write;
  const values = write.values as Partial<SpacePreferenceValues>;
  const items = preferenceItems(values);
  const version = confirmedVersion;
  const current = () => generation === startedGeneration && holdsIdentity(identity);
  const latest = () => items.filter((item) => latestWrites[item] === sequences[item]);
  const blocked = new Map<SpacePreferenceItem, Error>();
  const markFailed = (failed: readonly SpacePreferenceItem[], error: (item: SpacePreferenceItem) => unknown) => {
    const owned = latest().filter((item) => failed.includes(item));
    if (!current() || owned.length === 0) return;
    const nextWrites = { ...state.writes };
    for (const item of owned) nextWrites[item] = { state: 'error', error: error(item) };
    publish({ ...state, writes: nextWrites });
  };
  try {
    const api = spaceSettingsApi(client);
    const changes = items.map((item) => ({ id: SPACE_ITEM_IDS[item], value: values[item] }));
    const preview = await api.preview(identity.homeId, { action: 'edit', changes });
    // A refused field must not take the others that share this change down with it.
    for (const item of items) {
      const row = preview.rows.find((candidate) => candidate.id === SPACE_ITEM_IDS[item]);
      if (row === undefined || row.blocked_reason !== undefined) {
        blocked.set(item, new Error(row?.blocked_reason ?? `The server returned no plan for ${SPACE_ITEM_IDS[item]}`));
      }
    }
    markFailed([...blocked.keys()], (item) => blocked.get(item));
    const accepted = items.filter((item) => !blocked.has(item));
    if (accepted.length === 0) return false;
    const result = await api.apply(identity.homeId, { token: preview.token, selected: accepted.map((item) => SPACE_ITEM_IDS[item]) });
    if (!current()) {
      // A legal old-space apply can finish, but not replace a newer visit's cache.
      if (!holdsIdentity(identity)) rememberValues(identity, result.detail, false);
      return blocked.size === 0;
    }
    const settled = latest().filter((item) => !blocked.has(item));
    if (settled.length === 0) return blocked.size === 0;
    const next = reconcileDetail(identity, result.detail, version, items.filter((item) => !settled.includes(item)));
    const nextDrafts = { ...state.drafts };
    const nextWrites = { ...state.writes };
    confirmedVersion += 1;
    for (const item of settled) {
      fieldVersions[item] = confirmedVersion;
      delete nextDrafts[item];
      delete nextWrites[item];
    }
    rememberValues(identity, next);
    publish({ ...state, confirmed: next.preferences, authoritative: next.preference_authority, loaded: true, drafts: nextDrafts, writes: nextWrites });
    const sinkIdentity = active?.identity();
    if (current() && sinkIdentity !== null && sinkIdentity !== undefined && spaceIdentityKey(sinkIdentity) === spaceIdentityKey(identity)) active?.onDetail?.(next);
    return blocked.size === 0;
  } catch (error) {
    markFailed(items.filter((item) => !blocked.has(item)), () => error);
    return false;
  }
}

function preferenceItems(values: Partial<Record<SpacePreferenceItem, unknown>>): SpacePreferenceItem[] {
  return (Object.keys(SPACE_ITEM_IDS) as SpacePreferenceItem[]).filter((item) => values[item] !== undefined);
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Show these values as being saved, and make this the latest intent for them. */
function markSaving(items: readonly SpacePreferenceItem[], values: Partial<Record<SpacePreferenceItem, unknown>>): number {
  const sequence = ++writeSequence;
  const drafts = { ...state.drafts };
  const writes = { ...state.writes };
  for (const item of items) {
    latestWrites[item] = sequence;
    drafts[item] = values[item];
    writes[item] = { state: 'saving' };
  }
  publish({ ...state, drafts, writes });
  return sequence;
}

function withoutUnsaved(from: SpaceAuthorityState, items: readonly SpacePreferenceItem[]): SpaceAuthorityState {
  const drafts = { ...from.drafts };
  const writes = { ...from.writes };
  for (const item of items) {
    delete drafts[item];
    delete writes[item];
  }
  return { ...from, drafts, writes };
}

/** Send the draft again after a failed write, with whatever failed alongside it. */
export function retrySpacePreferenceItem(item: SpacePreferenceItem): void {
  if (state.drafts[item] === undefined || ports === undefined) return;
  if (state.authoritative && deviceImport?.error !== undefined) deviceImport = undefined;
  const error = state.writes[item]?.error;
  const failed = error === undefined
    ? [item]
    : preferenceItems(state.drafts).filter((other) => state.writes[other]?.error === error);
  const imported = deviceImport?.error === undefined ? [] : ownedImportItems(deviceImport);
  const edits = Object.fromEntries(failed.filter((other) => !imported.includes(other)).map((other) => [other, state.drafts[other]]));
  if (preferenceItems(edits).length > 0) void writeSpacePreferenceBatch(edits);
  else resumeFailedImport();
}

// ---------------------------------------------------------------------------
// Importing what this device already had (§6.2 step three)
// ---------------------------------------------------------------------------

interface DeviceImport {
  client: KikiClient;
  readonly identity: SpaceIdentity;
  readonly deviceId: string;
  readonly values: Partial<SpacePreferenceValues>;
  /** The values that differ from what the space showed: unsaved until it lands. */
  readonly items: readonly SpacePreferenceItem[];
  sequence: number;
  error?: unknown;
}

type ImportResult = { imported: boolean; conflict: boolean } | null;

/** The imported fields that no later edit has taken over. */
function ownedImportItems(record: DeviceImport): SpacePreferenceItem[] {
  return record.items.filter((item) => latestWrites[item] === record.sequence);
}

function resumeFailedImport(): void {
  const record = deviceImport;
  if (record?.error === undefined) return;
  // An import is refused once the space has preferences; what it still carries
  // stays as ordinary unsaved choices, sent by their own retry.
  if (state.authoritative) {
    deviceImport = undefined;
    return;
  }
  record.error = undefined;
  record.client = ports?.client() ?? record.client;
  record.sequence = markSaving(ownedImportItems(record), record.values);
  void runSpaceUpdate(record.identity.serverId, () => sendImport(record));
}

/**
 * Only a space without its own authority accepts an import, and only this
 * device's older values go with it. Once authority exists the server refuses,
 * which is what `device_conflict` reports back. A failure resolves to `null`
 * and stays on the affected items, to be retried like any other write.
 */
export function importDevicePreferences(
  client: KikiClient,
  identity: SpaceIdentity,
  deviceId: string,
  values: Partial<SpacePreferenceValues>,
): Promise<ImportResult> {
  if (state.identity === null) {
    resetGeneration();
    publish({ ...state, identity });
  }
  if (!holdsIdentity(identity)) {
    const record: DeviceImport = { client, identity, deviceId, values, items: [], sequence: 0 };
    return runSpaceUpdate(identity.serverId, () => sendImport(record));
  }
  // This attempt replaces an earlier one. A choice still unsaved in this window
  // is newer than the device's older value, and stays with its own write.
  if (deviceImport !== undefined) publish(withoutUnsaved(state, ownedImportItems(deviceImport)));
  const wanted = { ...values, ...state.drafts } as Partial<SpacePreferenceValues>;
  const items = preferenceItems(wanted).filter(
    (item) => state.drafts[item] === undefined && !sameValue(wanted[item], state.confirmed?.[item]),
  );
  const record: DeviceImport = { client, identity, deviceId, values: wanted, items, sequence: 0 };
  deviceImport = record;
  record.sequence = markSaving(items, wanted);
  return runSpaceUpdate(identity.serverId, () => sendImport(record));
}

async function sendImport(record: DeviceImport): Promise<ImportResult> {
  const { client, identity, deviceId, values } = record;
  const startedGeneration = generation;
  const version = confirmedVersion;
  const active = ports;
  try {
    const result = await spaceSettingsApi(client).importPreferences(identity.homeId, { values, device_id: deviceId });
    if (generation !== startedGeneration || (state.identity !== null && !holdsIdentity(identity))) {
      if (!holdsIdentity(identity)) rememberValues(identity, result.detail, false);
      return { imported: result.imported, conflict: result.device_conflict };
    }
    const next = reconcileDetail(identity, result.detail, version);
    confirmedVersion += 1;
    for (const item of Object.keys(SPACE_ITEM_IDS) as SpacePreferenceItem[]) fieldVersions[item] = confirmedVersion;
    rememberValues(identity, next);
    // A failed edit whose value the import carried in is saved after all.
    const carried = preferenceItems(state.drafts).filter(
      (item) => state.writes[item]?.state === 'error' && sameValue(state.drafts[item], next.preferences[item]),
    );
    const settled = withoutUnsaved(state, [...ownedImportItems(record), ...carried]);
    if (deviceImport === record) deviceImport = undefined;
    publish({
      ...settled,
      identity,
      confirmed: next.preferences,
      authoritative: next.preference_authority,
      deviceConflict: result.device_conflict,
      loaded: true,
    });
    const sinkIdentity = active?.identity();
    if (holdsIdentity(identity) && sinkIdentity !== null && sinkIdentity !== undefined && spaceIdentityKey(sinkIdentity) === spaceIdentityKey(identity)) active?.onDetail?.(next);
    return { imported: result.imported, conflict: result.device_conflict };
  } catch (error) {
    if (generation === startedGeneration && deviceImport === record) {
      record.error = error;
      const writes = { ...state.writes };
      for (const item of ownedImportItems(record)) writes[item] = { state: 'error', error };
      publish({ ...state, writes });
    }
    return null;
  }
}

/** A stable per-device id for the import handshake; not a secret. */
export function spaceDeviceId(): string {
  const key = 'kiki.deviceId';
  try {
    const stored = localStorage.getItem(key);
    if (stored !== null && stored !== '') return stored;
    const created = globalThis.crypto?.randomUUID?.() ?? `device-${Date.now().toString(36)}`;
    localStorage.setItem(key, created);
    return created;
  } catch {
    return 'device-unknown';
  }
}
