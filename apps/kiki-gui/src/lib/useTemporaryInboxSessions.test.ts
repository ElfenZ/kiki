// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { ListEphemeralSessionsResponse, Session } from '@kiki/protocol';
import { RPCError } from '@kiki/klient';
import { encodeConversationRef, markConversationSeen, temporaryInboxSnapshot } from '@kiki/session-core/settings';
import { ApiError } from '@kiki/session-core/transport';
import { buildUnifiedConversationEntries, buildUnifiedInbox, combineInboxSources } from '@kiki/session-core/sessions';
import type { KikiClient } from './client';
import { readTemporaryInboxPages, useTemporaryInboxSessions } from './useTemporaryInboxSessions';

function row(id: string, fields: Partial<Session> = {}): Session {
  return {
    id,
    title: id,
    workspace_id: 'workspace',
    created_at: '2026-12-27T00:00:00Z',
    updated_at: '2026-12-27T00:00:00Z',
    busy: false,
    last_seq: 0,
    pending_interaction: 'none',
    ephemeral: true,
    ...fields,
  } as Session;
}

const source = (spaceKey: string, sessions: readonly Session[] = []) => ({
  spaceKey, spaceName: spaceKey, isRemote: spaceKey !== 'main', sessions,
});

describe('temporary inbox sources', () => {
  it('keeps the 51st temporary session, filters private rows and isolates duplicate IDs by space', async () => {
    const older = row('shared', { busy: true, pending_interaction: 'approval' });
    const rows = Array.from({ length: 50 }, (_, index) => row(`temp-${index}`));
    const requested: (string | undefined)[] = [];
    const result = await readTemporaryInboxPages(async (cursor) => {
      requested.push(cursor);
      return cursor === undefined
        ? { items: rows, has_more: true, next_cursor: 'temp-49', inbox_state: {} }
        : { items: [older, row('secret', { private: true })], has_more: false, inbox_state: {} };
    }, new AbortController().signal);
    expect(requested).toEqual([undefined, 'temp-49']);
    expect(result.rows).toHaveLength(51);
    expect(result.states.has('secret')).toBe(false);

    const regular = [source('main', [row('saved', { ephemeral: undefined })]), source('remote:lab')];
    const temporary = new Map([['main', result.rows], ['remote:lab', [row('shared', { busy: true, pending_interaction: 'question' })]]]);
    const inbox = buildUnifiedInbox(buildUnifiedConversationEntries(combineInboxSources(regular, temporary)), {}, {});
    expect(inbox.total).toBe(2);
    expect(inbox.active).toEqual(expect.arrayContaining([
      expect.objectContaining({ spaceKey: 'main', sessionId: 'shared', reason: 'approval', ephemeral: true }),
      expect.objectContaining({ spaceKey: 'remote:lab', sessionId: 'shared', reason: 'question', ephemeral: true }),
    ]));
    expect(regular[0]?.sessions.map(({ id }) => id)).toEqual(['saved']);

    const promoted = row('shared', { ephemeral: undefined, last_seq: 1, last_turn_reason: 'failed' });
    const afterSave = combineInboxSources([source('main', [promoted])], temporary);
    expect(afterSave[0]?.sessions.filter(({ id }) => id === 'shared')).toEqual([promoted]);
  });

  it('keeps a transient failure, but disposes revoked space state and ignores an in-flight page', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const root = createRoot(document.createElement('div'));
    const makeClient = (id: string, legacy = false) => {
      const page = { items: [row(id)], has_more: false, inbox_state: {}, inventory_revision: legacy ? undefined : 0 };
      const list = vi.fn(async (): Promise<ListEphemeralSessionsResponse> => page);
      const update = vi.fn(async () => ({ updated: true as const }));
      let lifecycle!: (change: { saved?: boolean; ended?: boolean }) => void;
      let attached!: () => void;
      const client = { klient: {
        events: {
          on: (_event: string, handler: typeof lifecycle, options: { onAttached: () => void }) => {
            lifecycle = handler;
            attached = options.onAttached;
            attached();
            return { ready: Promise.resolve(), dispose() {} };
          },
          onError: () => ({ dispose() {} }),
        },
        rest: { sessions: { listEphemeral: list, updateTemporaryInbox: update } },
      } } as unknown as KikiClient;
      return { client, list, update, page, changed: (change: Parameters<typeof lifecycle>[0]) => lifecycle(change), reattach: () => attached() };
    };
    const revoked = makeClient('revoked-session');
    const unaffected = makeClient('other-session', true);
    const targets = [
      { key: 'remote:revoked', client: revoked.client, authority: 'first' },
      { key: 'remote:other', client: unaffected.client, authority: 'second' },
    ];
    const changes = vi.fn();
    let inventory!: ReadonlyMap<string, readonly Session[]>;
    function Probe() {
      inventory = useTemporaryInboxSessions(targets, null, { spaceKey: 'remote:revoked', status: 'open' }, changes);
      return null;
    }
    const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const ref = { spaceKey: 'remote:revoked', kind: 'session', id: 'revoked-session' } as const;
    try {
      await act(async () => { root.render(createElement(Probe)); });
      await tick(100);
      expect(revoked.list).toHaveBeenCalledTimes(1);
      expect(unaffected.list).toHaveBeenCalledTimes(1);
      await act(async () => { markConversationSeen(ref, { seq: 2 }, 'temporary'); });
      expect(temporaryInboxSnapshot().seen[encodeConversationRef(ref)]?.seq).toBe(2);

      revoked.list.mockRejectedValueOnce(new RPCError(40101, 'connection_timeout', undefined, undefined, undefined, null, undefined, 504));
      revoked.changed({ ended: true });
      expect(changes).toHaveBeenCalledWith('remote:revoked', { ended: true }, expect.any(AbortSignal));
      await tick(100);
      expect(inventory.has('remote:revoked')).toBe(true);
      const readCount = revoked.list.mock.calls.length;
      await tick(60_000);
      expect(revoked.list).toHaveBeenCalledTimes(readCount + 1);
      await tick(60_000);
      expect(revoked.list).toHaveBeenCalledTimes(readCount + 1);
      expect(unaffected.list.mock.calls.length).toBeGreaterThan(1);
      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      const legacyCount = unaffected.list.mock.calls.length;
      await tick(120_000);
      expect(unaffected.list).toHaveBeenCalledTimes(legacyCount);

      let replyLate!: (page: ListEphemeralSessionsResponse) => void;
      revoked.list.mockImplementationOnce(() => new Promise((resolve) => { replyLate = resolve; }));
      revoked.reattach();
      await tick(100);
      revoked.update.mockRejectedValueOnce(new ApiError({ code: 40301, msg: 'forbidden', data: null }));
      await act(async () => { markConversationSeen(ref, { seq: 3 }, 'temporary'); });
      expect(inventory.has('remote:revoked')).toBe(false);
      expect(temporaryInboxSnapshot().seen[encodeConversationRef(ref)]).toBeUndefined();
      expect(inventory.get('remote:other')?.[0]?.id).toBe('other-session');
      await act(async () => { replyLate(revoked.page); });
      expect(inventory.has('remote:revoked')).toBe(false);
    } finally {
      await act(async () => { root.unmount(); });
      visibility.mockRestore();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }

  });
});
