// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_SPACE_PREFERENCES, type SpaceDetail } from '@kiki/protocol';

import type { KikiClient } from './client';
import {
  clearSpaceAuthority,
  configureSpaceAuthority,
  configureSpacePreferencePorts,
  dropCachedSpacePreferences,
  importDevicePreferences,
  loadCachedSpacePreferences,
  resolveSpaceDeviceConflict,
  readSpacePreferenceDetail,
  retrySpacePreferenceItem,
  runSpaceUpdate,
  spaceAuthoritySnapshot,
  spaceDeviceConflictResolved,
  spaceIdentityKey,
  spaceIdentityOf,
  spacePreferenceValue,
  writeSpacePreferenceItem,
} from './spaceAuthority';

const ACME = { serverId: 'server-a', homeId: 'h-acme' };
const OTHER = { serverId: 'server-b', homeId: 'h-acme' };

function detail(fields: Partial<SpaceDetail> = {}): SpaceDetail {
  return {
    schema: 2, id: 'h-acme', name: 'ACME', primary: false, revision: 'r1',
    inherit: {
      config: true, agents: true, instructions: true, skills: true, mcp: true,
      appearance: true, plugins: false, credentials: 'shared', generic_roots: true,
    },
    groups: [], items: [],
    preferences: { ...DEFAULT_SPACE_PREFERENCES, theme: 'dark' },
    preference_authority: true, restart_required: false,
    ...fields,
  };
}

function client(homes: Record<string, unknown>): KikiClient {
  return { klient: { rest: { homes } } } as unknown as KikiClient;
}

beforeEach(() => {
  localStorage.clear();
  clearSpaceAuthority();
  configureSpacePreferencePorts(undefined);
});

describe('space identity', () => {
  it('needs the server, not just the home, before a space has an identity', () => {
    expect(spaceIdentityOf(undefined, 'main')).toBeNull();
    expect(spaceIdentityOf('', 'main')).toBeNull();
    expect(spaceIdentityOf('server-a', 'main')).toEqual({ serverId: 'server-a', homeId: 'main' });
  });

  it('keys the cache by server and home, so one server never reads another’s values', () => {
    expect(spaceIdentityKey(ACME)).not.toBe(spaceIdentityKey(OTHER));
    configureSpaceAuthority(ACME, detail());
    dropCachedSpacePreferences(ACME);
    clearSpaceAuthority();
    // Another server serving a space with the same home id finds nothing.
    loadCachedSpacePreferences('h-acme');
    expect(spaceAuthoritySnapshot().confirmed).toBeNull();
  });
});

describe('confirmed values and the boot cache', () => {
  it('does not resurrect defaults from an unauthoritative or legacy cache on remount', () => {
    configureSpaceAuthority(ACME, detail());
    configureSpaceAuthority(ACME, detail({ preference_authority: false, preferences: { ...DEFAULT_SPACE_PREFERENCES } }));
    clearSpaceAuthority();
    loadCachedSpacePreferences('h-acme', 'server-a');
    expect(spaceAuthoritySnapshot().confirmed).toBeNull();
    clearSpaceAuthority();
    loadCachedSpacePreferences('h-acme');
    expect(spaceAuthoritySnapshot().confirmed).toBeNull();
    const values = { ...DEFAULT_SPACE_PREFERENCES, theme: 'light' };
    localStorage.setItem('kiki.spacePreferences.cache', JSON.stringify({
      entries: { [spaceIdentityKey(ACME)]: values }, lastKnown: { ...ACME, values }, resolved: {},
    }));
    clearSpaceAuthority();
    loadCachedSpacePreferences('h-acme', 'server-a');
    expect(spaceAuthoritySnapshot().confirmed).toBeNull();
  });

  it('accepts a detail as the space’s own values and remembers them for the next launch', () => {
    configureSpaceAuthority(ACME, detail());
    expect(spaceAuthoritySnapshot().authoritative).toBe(true);
    expect(spacePreferenceValue('theme')).toBe('dark');
    clearSpaceAuthority();
    loadCachedSpacePreferences('h-acme');
    expect(spaceAuthoritySnapshot().confirmed?.theme).toBe('dark');
    expect(spaceAuthoritySnapshot().authoritative).toBe(false);
  });

  it('keeps a space without authority visible as such', () => {
    configureSpaceAuthority(ACME, detail({ preference_authority: false, preferences: { ...DEFAULT_SPACE_PREFERENCES } }));
    expect(spaceAuthoritySnapshot().authoritative).toBe(false);
    expect(spacePreferenceValue('theme')).toBe('system');
  });
});

describe('writing one preference', () => {
  const preview = vi.fn();
  const apply = vi.fn();

  beforeEach(() => {
    preview.mockReset();
    apply.mockReset();
    configureSpaceAuthority(ACME, detail());
    configureSpacePreferencePorts({
      client: () => client({ preview, apply }),
      spaceId: () => 'h-acme',
      identity: () => ACME,
    });
  });

  it('sends a preview and its apply, then takes the server’s answer', async () => {
    preview.mockResolvedValue({ token: 't1', rows: [{ id: 'pref:theme', blocked_reason: undefined }] });
    apply.mockResolvedValue({ detail: detail({ preferences: { ...DEFAULT_SPACE_PREFERENCES, theme: 'light' } }), applied: ['pref:theme'] });
    await expect(writeSpacePreferenceItem('theme', 'light')).resolves.toBe(true);
    expect(preview).toHaveBeenCalledWith('h-acme', { action: 'edit', changes: [{ id: 'pref:theme', value: 'light' }] });
    expect(apply).toHaveBeenCalledWith('h-acme', { token: 't1', selected: ['pref:theme'] });
    expect(spacePreferenceValue('theme')).toBe('light');
    expect(spaceAuthoritySnapshot().writes['theme']).toBeUndefined();
  });

  it('keeps the draft and records the failure when the write does not land', async () => {
    preview.mockRejectedValue(new Error('offline'));
    await expect(writeSpacePreferenceItem('theme', 'light')).resolves.toBe(false);
    // The person’s choice is still on screen, marked as not saved.
    expect(spacePreferenceValue('theme')).toBe('light');
    expect(spacePreferenceValue('theme')).not.toBe(spaceAuthoritySnapshot().confirmed?.theme);
    expect(spaceAuthoritySnapshot().writes['theme']?.state).toBe('error');
  });

  it('refuses a row the server blocked instead of writing it anyway', async () => {
    preview.mockResolvedValue({ token: 't1', rows: [{ id: 'pref:theme', blocked_reason: 'Resource content is unavailable' }] });
    await expect(writeSpacePreferenceItem('theme', 'light')).resolves.toBe(false);
    expect(apply).not.toHaveBeenCalled();
  });
});

describe('the device’s other look', () => {
  it('records that this device settled the question', () => {
    configureSpaceAuthority(ACME, detail());
    expect(spaceDeviceConflictResolved(ACME)).toBe(false);
    resolveSpaceDeviceConflict(ACME);
    expect(spaceDeviceConflictResolved(ACME)).toBe(true);
  });

  it('follows the server’s answer on an import, including the conflict it reports', async () => {
    const importPreferences = vi.fn().mockResolvedValue({
      detail: detail({ preferences: { ...DEFAULT_SPACE_PREFERENCES, theme: 'light' } }),
      imported: false,
      device_conflict: true,
    });
    const result = await importDevicePreferences(client({ importPreferences }), ACME, 'device-1', { theme: 'light' });
    expect(result).toEqual({ imported: false, conflict: true });
    expect(spaceAuthoritySnapshot().deviceConflict).toBe(true);
    expect(importPreferences).toHaveBeenCalledWith('h-acme', { values: { theme: 'light' }, device_id: 'device-1' });
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));

function connect(identity = ACME, homes: Record<string, unknown>) {
  configureSpacePreferencePorts({ client: () => client(homes), spaceId: () => identity.homeId, identity: () => identity });
}

describe('authority isolation and response ordering', () => {
  it('uses the exact server cache once the server is known, even with the same home', () => {
    configureSpaceAuthority(OTHER, detail({ preferences: { ...DEFAULT_SPACE_PREFERENCES, theme: 'light' } }));
    configureSpaceAuthority(ACME, detail());
    clearSpaceAuthority();
    loadCachedSpacePreferences('h-acme', 'server-b');
    expect(spaceAuthoritySnapshot().identity).toEqual(OTHER);
    expect(spacePreferenceValue('theme')).toBe('light');
    clearSpaceAuthority();
    loadCachedSpacePreferences('h-acme', 'server-c');
    expect(spaceAuthoritySnapshot().confirmed).toBeNull();
  });

  it('lets A finish its apply without publishing over B or dropping B’s failed draft', async () => {
    const late = deferred<{ detail: SpaceDetail }>();
    const applyA = vi.fn().mockReturnValue(late.promise);
    configureSpaceAuthority(ACME, detail());
    connect(ACME, { preview: vi.fn().mockResolvedValue({ token: 'a', rows: [{ id: 'pref:theme' }] }), apply: applyA });
    const pending = writeSpacePreferenceItem('theme', 'light');
    await Promise.resolve();
    configureSpaceAuthority(OTHER, detail());
    connect(OTHER, { preview: vi.fn().mockRejectedValue(new Error('B offline')) });
    await writeSpacePreferenceItem('theme', 'system');
    const held = spaceAuthoritySnapshot();
    late.resolve({ detail: detail({ preferences: { ...DEFAULT_SPACE_PREFERENCES, theme: 'light' } }) });
    await expect(pending).resolves.toBe(true);
    expect(applyA).toHaveBeenCalledOnce();
    expect(spaceAuthoritySnapshot()).toBe(held);
    clearSpaceAuthority();
    loadCachedSpacePreferences('h-acme', 'server-a');
    expect(spacePreferenceValue('theme')).toBe('light');
  });

  it('keeps B unchanged after an old A import or failure returns', async () => {
    configureSpaceAuthority(ACME, detail({ preference_authority: false }));
    const lateImport = deferred<{ detail: SpaceDetail; imported: boolean; device_conflict: boolean }>();
    const pendingImport = importDevicePreferences(client({ importPreferences: () => lateImport.promise }), ACME, 'device-1', { theme: 'light' });
    const lateFailure = deferred<unknown>();
    connect(ACME, { preview: () => lateFailure.promise });
    const pendingWrite = writeSpacePreferenceItem('theme', 'light');
    configureSpaceAuthority(OTHER, detail());
    const held = spaceAuthoritySnapshot();
    lateImport.resolve({ detail: detail(), imported: true, device_conflict: true });
    lateFailure.reject(new Error('A offline'));
    await pendingImport;
    await pendingWrite;
    expect(spaceAuthoritySnapshot()).toBe(held);
  });

  it('does not let an older same-item response clear a newer failed draft', async () => {
    configureSpaceAuthority(ACME, detail());
    const late = deferred<{ detail: SpaceDetail }>();
    const preview = vi.fn().mockResolvedValueOnce({ token: 'old', rows: [{ id: 'pref:theme' }] }).mockRejectedValueOnce(new Error('new offline'));
    connect(ACME, { preview, apply: () => late.promise });
    const old = writeSpacePreferenceItem('theme', 'light');
    await flushMicrotasks();
    const newer = writeSpacePreferenceItem('theme', 'system');
    late.resolve({ detail: detail({ preferences: { ...DEFAULT_SPACE_PREFERENCES, theme: 'light' } }) });
    await old;
    expect(spacePreferenceValue('theme')).toBe('system');
    await newer;
    expect(spacePreferenceValue('theme')).toBe('system');
    expect(spaceAuthoritySnapshot().writes.theme?.state).toBe('error');
  });

  it('preserves in-flight drafts and errors during background detail refresh', async () => {
    configureSpaceAuthority(ACME, detail());
    const late = deferred<unknown>();
    connect(ACME, { preview: () => late.promise });
    const pending = writeSpacePreferenceItem('theme', 'light');
    configureSpaceAuthority(ACME, detail({ preferences: { ...DEFAULT_SPACE_PREFERENCES, proseFont: 'sans' } }));
    expect(spaceAuthoritySnapshot().drafts.theme).toBe('light');
    expect(spaceAuthoritySnapshot().writes.theme?.state).toBe('saving');
    late.reject(new Error('offline'));
    await pending;
    const held = spaceAuthoritySnapshot();
    configureSpaceAuthority(ACME, detail({ preferences: { ...DEFAULT_SPACE_PREFERENCES, proseFont: 'sans' } }));
    expect(spaceAuthoritySnapshot().drafts).toEqual(held.drafts);
    expect(spaceAuthoritySnapshot().writes).toEqual(held.writes);
    expect(spacePreferenceValue('theme')).toBe('light');
    expect(spacePreferenceValue('proseFont')).toBe('sans');
  });

  it('does not roll back saved fields when a detail read from before them arrives late', async () => {
    configureSpaceAuthority(ACME, detail());
    const lateRead = deferred<SpaceDetail>();
    let stored = { ...DEFAULT_SPACE_PREFERENCES, theme: 'dark' as SpaceDetail['preferences']['theme'] };
    const homes = {
      detail: () => lateRead.promise,
      preview: vi.fn().mockImplementation((_id, request) => Promise.resolve({ token: request.changes[0].id, rows: request.changes.map((change: { id: string }) => ({ id: change.id })) })),
      apply: vi.fn().mockImplementation((_id, request) => {
        stored = request.token === 'pref:theme' ? { ...stored, theme: 'light' } : { ...stored, proseFont: 'sans' };
        return Promise.resolve({ detail: detail({ preferences: stored }) });
      }),
    };
    connect(ACME, homes);
    const read = readSpacePreferenceDetail(client(homes), ACME);
    await writeSpacePreferenceItem('theme', 'light');
    await writeSpacePreferenceItem('proseFont', 'sans');
    lateRead.resolve(detail({ preferences: { ...DEFAULT_SPACE_PREFERENCES, theme: 'dark', proseFont: 'serif' } }));
    expect((await read).preferences).toMatchObject({ theme: 'light', proseFont: 'sans' });
    expect(spaceAuthoritySnapshot().confirmed).toMatchObject({ theme: 'light', proseFont: 'sans' });
  });
});

describe('latest intent and reconnect generation', () => {
  it('holds a newer same-item change until the older one returns, then keeps the newer', async () => {
    configureSpaceAuthority(ACME, detail());
    const oldResult = deferred<{ detail: SpaceDetail }>();
    const newResult = deferred<{ detail: SpaceDetail }>();
    connect(ACME, {
      preview: vi.fn().mockResolvedValueOnce({ token: 'old', rows: [{ id: 'pref:theme' }] }).mockResolvedValueOnce({ token: 'new', rows: [{ id: 'pref:theme' }] }),
      apply: vi.fn().mockImplementation((_id, request) => request.token === 'old' ? oldResult.promise : newResult.promise),
    });
    const old = writeSpacePreferenceItem('theme', 'light');
    await flushMicrotasks();
    const newer = writeSpacePreferenceItem('theme', 'system');
    newResult.resolve({ detail: detail({ preferences: { ...DEFAULT_SPACE_PREFERENCES, theme: 'system' } }) });
    await flushMicrotasks();
    expect(spaceAuthoritySnapshot().drafts.theme).toBe('system');
    oldResult.resolve({ detail: detail({ preferences: { ...DEFAULT_SPACE_PREFERENCES, theme: 'light' } }) });
    await old;
    expect(spacePreferenceValue('theme')).toBe('system');
    await newer;
    expect(spaceAuthoritySnapshot().confirmed?.theme).toBe('system');
    expect(spaceAuthoritySnapshot().drafts).toEqual({});
    expect(spaceAuthoritySnapshot().writes).toEqual({});
  });

  it('does not publish an old A apply into a new A visit after A → B → A', async () => {
    configureSpaceAuthority(ACME, detail());
    const latePreview = deferred<{ token: string; rows: { id: string }[] }>();
    const apply = vi.fn().mockResolvedValue({ detail: detail({ preferences: { ...DEFAULT_SPACE_PREFERENCES, theme: 'light' } }) });
    connect(ACME, { preview: () => latePreview.promise, apply });
    const pending = writeSpacePreferenceItem('theme', 'light');
    configureSpaceAuthority(OTHER, detail());
    configureSpaceAuthority(ACME, detail({ preferences: { ...DEFAULT_SPACE_PREFERENCES, theme: 'system' } }));
    const held = spaceAuthoritySnapshot();
    latePreview.resolve({ token: 'old', rows: [{ id: 'pref:theme' }] });
    await expect(pending).resolves.toBe(true);
    expect(apply).toHaveBeenCalledOnce();
    expect(spaceAuthoritySnapshot()).toBe(held);
  });
});

it('retry while disconnected keeps the unsaved draft and its error visible', async () => {
  configureSpaceAuthority(ACME, detail());
  connect(ACME, { preview: vi.fn().mockRejectedValue(new Error('offline')) });
  await writeSpacePreferenceItem('theme', 'light');
  const held = spaceAuthoritySnapshot();
  configureSpacePreferencePorts(undefined);
  retrySpacePreferenceItem('theme');
  await Promise.resolve();
  expect(spaceAuthoritySnapshot()).toBe(held);
  expect(spaceAuthoritySnapshot().writes.theme?.state).toBe('error');
});

it('records a visible draft and error when writing while ports are active without a confirmed server identity', async () => {
  configureSpacePreferencePorts({
    client: () => ({}) as unknown as KikiClient,
    spaceId: () => 'unidentified',
    identity: () => null,
  });
  await expect(writeSpacePreferenceItem('theme', 'dark')).resolves.toBe(false);
  expect(spaceAuthoritySnapshot().drafts.theme).toBe('dark');
  expect(spaceAuthoritySnapshot().writes.theme?.state).toBe('error');
  loadCachedSpacePreferences(ACME.homeId, ACME.serverId);
  expect(spaceAuthoritySnapshot().identity).toEqual(ACME);
  expect(spaceAuthoritySnapshot().drafts.theme).toBe('dark');
  expect(spaceAuthoritySnapshot().writes.theme?.state).toBe('error');
});

it('preserves pre-meta drafts and write errors when lastKnown boot cache pre-hydrated the same identity', async () => {
  configureSpaceAuthority(ACME, detail());
  clearSpaceAuthority();
  // Boot hydration sets state.identity to ACME with loaded=false before /meta resolves.
  loadCachedSpacePreferences(ACME.homeId);
  expect(spaceAuthoritySnapshot().identity).toEqual(ACME);
  expect(spaceAuthoritySnapshot().loaded).toBe(false);

  configureSpacePreferencePorts({
    client: () => ({}) as unknown as KikiClient,
    spaceId: () => 'unidentified',
    identity: () => null,
  });
  await expect(writeSpacePreferenceItem('theme', 'light')).resolves.toBe(false);
  expect(spaceAuthoritySnapshot().drafts.theme).toBe('light');
  expect(spaceAuthoritySnapshot().writes.theme?.state).toBe('error');

  // Once /meta confirms the same identity, loadCachedSpacePreferences keeps the unsaved draft + error.
  loadCachedSpacePreferences(ACME.homeId, ACME.serverId);
  expect(spaceAuthoritySnapshot().identity).toEqual(ACME);
  expect(spaceAuthoritySnapshot().drafts.theme).toBe('light');
  expect(spaceAuthoritySnapshot().writes.theme?.state).toBe('error');

  // Switching to a different space still resets drafts and writes cleanly.
  loadCachedSpacePreferences(OTHER.homeId, OTHER.serverId);
  expect(spaceAuthoritySnapshot().identity).toEqual(OTHER);
  expect(spaceAuthoritySnapshot().drafts).toEqual({});
  expect(spaceAuthoritySnapshot().writes).toEqual({});
});

// The server takes one non-waiting lock per main home around every apply and
// import; a second writer is refused instead of queued.
function lockingServer(initial: Partial<SpaceDetail['preferences']> = {}, authority = true) {
  let stored = { ...DEFAULT_SPACE_PREFERENCES, ...initial };
  let authoritative = authority;
  let locked = false;
  const plans = new Map<string, Record<string, unknown>>();
  const applied: string[][] = [];
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const snapshot = () => detail({ preferences: stored, preference_authority: authoritative });
  async function held<T>(work: () => T): Promise<T> {
    if (locked) throw new Error('Another space update is in progress; retry after it finishes');
    locked = true;
    try { await tick(); return work(); } finally { locked = false; }
  }
  const homes = {
    preview: vi.fn(async (_id: string, request: { changes: { id: string; value: unknown }[] }) => {
      await tick();
      const token = `t${plans.size}`;
      plans.set(token, Object.fromEntries(request.changes.map((change) => [change.id.slice(5), change.value])));
      return { token, rows: request.changes.map((change) => ({ id: change.id })) };
    }),
    apply: vi.fn(async (_id: string, request: { token: string; selected: string[] }) => held(() => {
      stored = { ...stored, ...plans.get(request.token) };
      authoritative = true;
      applied.push(request.selected);
      return { detail: snapshot(), applied: request.selected };
    })),
    importPreferences: vi.fn(async (_id: string, request: { values: Partial<SpaceDetail['preferences']> }) => held(() => {
      const imported = !authoritative;
      if (imported) { stored = { ...stored, ...request.values }; authoritative = true; }
      return { detail: snapshot(), imported, device_conflict: false };
    })),
  };
  return { homes, applied, snapshot, holdLock: () => { locked = true; }, releaseLock: () => { locked = false; } };
}

describe('one window never contends with itself for the space lock', () => {
  it('sends one click’s skin and background as one change', async () => {
    const server = lockingServer();
    configureSpaceAuthority(ACME, server.snapshot());
    connect(ACME, server.homes);
    const background = { ...DEFAULT_SPACE_PREFERENCES.background, linked: false };
    const results = await Promise.all([
      writeSpacePreferenceItem('skin', { source: 'pack', id: 'dusk' }),
      writeSpacePreferenceItem('background', background),
    ]);
    expect(results).toEqual([true, true]);
    expect(server.applied).toEqual([['pref:skin', 'pref:background']]);
    expect(spaceAuthoritySnapshot().writes).toEqual({});
  });

  it('serializes separate changes and only sends the newest value of a field', async () => {
    const server = lockingServer({ theme: 'system' });
    configureSpaceAuthority(ACME, server.snapshot());
    connect(ACME, server.homes);
    const first = writeSpacePreferenceItem('theme', 'light');
    await Promise.resolve();
    await Promise.resolve();
    const second = writeSpacePreferenceItem('theme', 'dark');
    const font = writeSpacePreferenceItem('proseFont', 'sans');
    const third = writeSpacePreferenceItem('theme', 'light');
    expect(spacePreferenceValue('theme')).toBe('light');
    await expect(Promise.all([first, second, font, third])).resolves.toEqual([true, true, true, true]);
    expect(server.homes.preview.mock.calls.map(([, request]) => request.changes.map((change) => change.value))).toEqual([['light'], ['light', 'sans']]);
    expect(spaceAuthoritySnapshot().confirmed).toMatchObject({ theme: 'light', proseFont: 'sans' });
    expect(spaceAuthoritySnapshot().drafts).toEqual({});
  });

  it('saves the rest of a combined change when the server blocks one field', async () => {
    const server = lockingServer();
    configureSpaceAuthority(ACME, server.snapshot());
    server.homes.preview.mockImplementationOnce(async (_id, request) => {
      await server.homes.preview(_id, request);
      return { token: 't0', rows: request.changes.map((change) => ({ id: change.id, blocked_reason: change.id === 'pref:background' ? 'Resource content is unavailable' : undefined })) };
    });
    connect(ACME, server.homes);
    await Promise.all([
      writeSpacePreferenceItem('theme', 'light'),
      writeSpacePreferenceItem('background', { ...DEFAULT_SPACE_PREFERENCES.background, linked: false }),
    ]);
    expect(server.applied).toEqual([['pref:theme']]);
    expect(spaceAuthoritySnapshot().confirmed?.theme).toBe('light');
    expect(Object.keys(spaceAuthoritySnapshot().drafts)).toEqual(['background']);
    expect(spaceAuthoritySnapshot().writes.background?.state).toBe('error');
  });

  it('keeps sending after another queued space update throws', async () => {
    const server = lockingServer();
    configureSpaceAuthority(ACME, server.snapshot());
    connect(ACME, server.homes);
    const undone = runSpaceUpdate(ACME.serverId, () => { throw new Error('undo refused'); });
    const written = writeSpacePreferenceItem('theme', 'light');
    await expect(undone).rejects.toThrow('undo refused');
    await expect(written).resolves.toBe(true);
  });

  it('keeps every field of a refused change and retries them together', async () => {
    const server = lockingServer();
    configureSpaceAuthority(ACME, server.snapshot());
    connect(ACME, server.homes);
    server.holdLock();
    await Promise.all([
      writeSpacePreferenceItem('theme', 'light'),
      writeSpacePreferenceItem('proseFont', 'sans'),
    ]);
    expect(spaceAuthoritySnapshot().drafts).toEqual({ theme: 'light', proseFont: 'sans' });
    expect(spaceAuthoritySnapshot().writes.theme?.error).toMatchObject({ message: expect.stringContaining('Another space update') });
    expect(server.homes.apply).toHaveBeenCalledTimes(1);
    server.releaseLock();
    retrySpacePreferenceItem('theme');
    await vi.waitFor(() => { expect(spaceAuthoritySnapshot().writes).toEqual({}); });
    expect(server.applied).toEqual([['pref:theme', 'pref:proseFont']]);
  });

  it('runs a change made during the first import after it, without dropping imported values', async () => {
    const server = lockingServer({}, false);
    configureSpaceAuthority(ACME, server.snapshot());
    connect(ACME, server.homes);
    const imported = importDevicePreferences(client(server.homes), ACME, 'device-1', { theme: 'light', proseFont: 'sans' });
    const written = writeSpacePreferenceItem('theme', 'dark');
    await expect(imported).resolves.toEqual({ imported: true, conflict: false });
    await expect(written).resolves.toBe(true);
    expect(spaceAuthoritySnapshot().confirmed).toMatchObject({ theme: 'dark', proseFont: 'sans' });
    expect(spacePreferenceValue('theme')).toBe('dark');
  });

  it('shows a failed first import, keeps the device look and retries it as an import', async () => {
    const server = lockingServer({}, false);
    configureSpaceAuthority(ACME, server.snapshot());
    connect(ACME, server.homes);
    server.holdLock();
    const skin = { source: 'builtin' as const, id: 'inkstone' };
    await expect(importDevicePreferences(client(server.homes), ACME, 'device-1', { theme: 'light', skin, foldSteps: DEFAULT_SPACE_PREFERENCES.foldSteps })).resolves.toBeNull();
    expect(spaceAuthoritySnapshot().drafts).toEqual({ theme: 'light', skin });
    expect(spaceAuthoritySnapshot().writes.skin?.state).toBe('error');
    server.releaseLock();
    retrySpacePreferenceItem('skin');
    expect(spaceAuthoritySnapshot().writes.theme?.state).toBe('saving');
    await vi.waitFor(() => { expect(spaceAuthoritySnapshot().writes).toEqual({}); });
    expect(server.homes.apply).not.toHaveBeenCalled();
    expect(spaceAuthoritySnapshot().confirmed).toMatchObject({ theme: 'light', skin });
    expect(spaceAuthoritySnapshot().drafts).toEqual({});
  });

  it('finishes a failed first import before a later change, so the rest of the device look is not lost', async () => {
    const server = lockingServer({}, false);
    configureSpaceAuthority(ACME, server.snapshot());
    connect(ACME, server.homes);
    server.holdLock();
    await importDevicePreferences(client(server.homes), ACME, 'device-1', { theme: 'light', proseFont: 'sans' });
    server.releaseLock();
    await expect(writeSpacePreferenceItem('theme', 'dark')).resolves.toBe(true);
    expect(server.homes.importPreferences).toHaveBeenCalledTimes(2);
    expect(spaceAuthoritySnapshot().confirmed).toMatchObject({ theme: 'dark', proseFont: 'sans' });
    expect(spaceAuthoritySnapshot().drafts).toEqual({});
    expect(spaceAuthoritySnapshot().writes).toEqual({});
  });

  it('does not let an import that keeps failing block later changes', async () => {
    const server = lockingServer({}, false);
    configureSpaceAuthority(ACME, server.snapshot());
    server.homes.importPreferences.mockRejectedValue(new Error('invalid device value'));
    connect(ACME, server.homes);
    await importDevicePreferences(client(server.homes), ACME, 'device-1', { proseFont: 'serif' });
    await expect(writeSpacePreferenceItem('theme', 'dark')).resolves.toBe(true);
    expect(server.applied).toEqual([['pref:theme']]);
    expect(spaceAuthoritySnapshot().writes.proseFont?.state).toBe('error');
    expect(spaceAuthoritySnapshot().writes.theme).toBeUndefined();
    retrySpacePreferenceItem('proseFont');
    await vi.waitFor(() => { expect(spaceAuthoritySnapshot().writes).toEqual({}); });
    expect(server.applied).toEqual([['pref:theme'], ['pref:proseFont']]);
  });

  it('keeps an unsaved choice when another window settled the space before the import', async () => {
    const server = lockingServer();
    configureSpaceAuthority(ACME, detail({ preference_authority: false, preferences: server.snapshot().preferences }));
    server.homes.preview.mockRejectedValue(new Error('offline'));
    connect(ACME, server.homes);
    await writeSpacePreferenceItem('theme', 'dark');
    await importDevicePreferences(client(server.homes), ACME, 'device-1', { theme: 'light', proseFont: 'serif' });
    expect(spaceAuthoritySnapshot().drafts).toEqual({ theme: 'dark' });
    expect(spaceAuthoritySnapshot().writes.theme?.state).toBe('error');
  });

  it('keeps what a failed import could not save visible once the space has its own preferences', async () => {
    const server = lockingServer({}, false);
    configureSpaceAuthority(ACME, server.snapshot());
    connect(ACME, server.homes);
    server.holdLock();
    await importDevicePreferences(client(server.homes), ACME, 'device-1', { theme: 'light', proseFont: 'serif' });
    configureSpaceAuthority(ACME, detail({ preferences: { ...DEFAULT_SPACE_PREFERENCES, theme: 'light' } }));
    expect(spaceAuthoritySnapshot().drafts).toEqual({ proseFont: 'serif' });
    expect(spaceAuthoritySnapshot().writes.proseFont?.state).toBe('error');
    server.releaseLock();
    retrySpacePreferenceItem('proseFont');
    await vi.waitFor(() => { expect(spaceAuthoritySnapshot().writes).toEqual({}); });
    expect(server.applied).toEqual([['pref:proseFont']]);
    expect(server.homes.importPreferences).toHaveBeenCalledTimes(1);
  });
});
