// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { retainedAttachmentsFromContent } from '@kiki/session-core/composer';
import type { SessionController, StoppedPromptCandidate } from '@kiki/session-core/session';
import { API_CODES, ApiError } from '@kiki/session-core/transport';

import { browserHost, HostProvider } from '../../host';
import { I18nProvider } from '../../i18n';
import { ConnectionScope, type ConnectionValue } from '../../state/connection';
import { Composer } from '../Composer';
import { composerInput, setComposerInputValue } from '../composerInputTestUtils';
import { clearAllMessageEditDraftsForTests } from './editDraftStore';
import { StoppedPromptSeat } from './StoppedPromptSeat';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CONNECTION = {
  connectionId: null, connectionSource: 'local', scopeId: 'local', localSpaceKey: 'local',
  localScopeId: 'local', spaceKey: 'local', localClient: null, meta: null,
  client: {
    baseUrl: 'http://127.0.0.1:0',
    readingOptions: () => ({}),
    listSkills: async () => ({ items: [] }),
    listPlugins: async () => ({ plugins: [] }),
    listSessions: async () => ({ items: [] }),
  },
} as unknown as ConnectionValue;

const FILE = { type: 'file' as const, file_id: 'file-1', name: 'notes.txt', media_type: 'text/plain', size: 4 };

function candidate(kind: 'edit' | 'retrieve'): StoppedPromptCandidate {
  const base = {
    agentId: 'main', promptId: 'p1', turnId: 3, userMessageId: 'm1',
    content: [{ type: 'text' as const, text: 'sent message M' }, FILE],
  };
  return kind === 'edit' ? { ...base, kind, expectedCursor: { seq: 9, epoch: 'e1' } } : { ...base, kind };
}

function fakeController() {
  let listener: ((value: StoppedPromptCandidate) => void) | undefined;
  const editStoppedMessage = vi.fn(async (..._args: unknown[]) => ({}));
  const sendPrompt = vi.fn(async (..._args: unknown[]) => ({ admission: 'admitted' }));
  const refreshDurablePrompt = vi.fn(async (..._args: unknown[]) => {});
  let ingress: unknown[] = [];
  return {
    controller: {
      subscribeStoppedPrompt: (next: typeof listener) => { listener = next; return () => { listener = undefined; }; },
      editStoppedMessage,
      sendPrompt,
      refreshDurablePrompt,
      getDurableIngress: () => ingress,
    } as unknown as SessionController,
    refreshDurablePrompt,
    hold: (items: unknown[]) => { ingress = items; },
    editStoppedMessage,
    sendPrompt,
    stop: async (value: StoppedPromptCandidate) => { await act(async () => { listener?.(value); }); },
  };
}

describe('StoppedPromptSeat', () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    container?.remove();
    root = undefined;
    clearAllMessageEditDraftsForTests();
  });

  async function render(controller: SessionController, props: { busy?: boolean; held?: boolean } = {}) {
    if (root === undefined) {
      container = document.createElement('div');
      document.body.append(container);
      root = createRoot(container);
    }
    const current = root;
    await act(async () => {
      current.render(
        <MemoryRouter>
          <QueryClientProvider client={new QueryClient()}>
            <HostProvider host={browserHost}>
              <ConnectionScope value={CONNECTION}>
                <I18nProvider>
                  <StoppedPromptSeat
                    controller={controller} sessionId="s1" agentId="main"
                    loadAttachments={async (block) => retainedAttachmentsFromContent(block.queuedContent ?? [])}
                    {...props}
                  >
                    <Composer
                      busy={false} disabled={false} value="unsent draft D" onChange={() => {}}
                      model={undefined} defaultModel={undefined} serverDefaultModel={undefined}
                      modelSource="server-default" agentProfileCatalogMode={{ mode: 'global' }}
                      permissionMode="manual" planMode={false} efforts={undefined} effort={undefined}
                      attachments={[]} onChangeAttachments={() => {}} onSend={() => {}}
                      onChangeModel={() => {}} onChangePermissionMode={() => {}}
                      onChangePlanMode={() => {}} onChangeEffort={() => {}}
                    />
                  </StoppedPromptSeat>
                </I18nProvider>
              </ConnectionScope>
            </HostProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      );
    });
    return container!;
  }

  const editor = () => container!.querySelector<HTMLElement>('[data-stopped-prompt-editor]');
  const ownComposer = () => container!.querySelector<HTMLElement>('[data-stopped-prompt-composer]')!;
  const draftText = () => composerInput(ownComposer()).value;
  const click = async (selector: string) => {
    const node = container!.querySelector<HTMLButtonElement>(selector);
    expect(node, selector).not.toBeNull();
    await act(async () => { node!.click(); });
  };

  it('edits the stopped message in the composer seat, replaces only it and leaves the draft alone', async () => {
    const fake = fakeController();
    await render(fake.controller);
    await fake.stop(candidate('edit'));

    expect(composerInput(editor()!).value).toBe('sent message M');
    expect(editor()!.textContent).toContain('notes.txt');
    expect(ownComposer().className).toBe('hidden');
    expect(draftText()).toBe('unsent draft D');

    await act(async () => { setComposerInputValue(composerInput(editor()!), 'edited M2'); });
    await click('[data-edit-submit]');

    expect(fake.sendPrompt).not.toHaveBeenCalled();
    expect(fake.editStoppedMessage).toHaveBeenCalledTimes(1);
    expect(fake.editStoppedMessage.mock.calls[0]![1]).toMatchObject({
      text: 'edited M2',
      content: [{ type: 'text', text: 'edited M2' }, { type: 'file', file_id: 'file-1' }],
    });
    expect(editor()).toBeNull();
    expect(ownComposer().className).toBe('contents');
    expect(draftText()).toBe('unsent draft D');
  });

  it('keeps path-only files and structured media in the order they were sent', async () => {
    const note = (name: string): { type: 'text'; text: string; presentation: { spans: [{ start: number; end: number; kind: 'attachment'; attachment: { path: string; name: string; mime: string; size: number } }] } } => {
      const text = `Attached file ${name}`;
      return { type: 'text', text, presentation: { spans: [{ start: 0, end: text.length, kind: 'attachment',
        attachment: { path: `/session/attachments/${name}`, name, mime: 'text/plain', size: 4 } }] } };
    };
    const content = [
      { type: 'text' as const, text: 'sent message M' },
      note('first.txt'),
      { type: 'image' as const, source: { kind: 'base64' as const, media_type: 'image/png', data: 'AAAA' }, name: 'shot.png' },
      { type: 'audio' as const, source: { kind: 'file' as const, file_id: 'audio-1' }, name: 'memo.wav' },
      note('last.txt'),
      { type: 'video' as const, source: { kind: 'session_media' as const, file_id: 'video-1' }, name: 'clip.mp4' },
    ];
    const fake = fakeController();
    await render(fake.controller);
    await fake.stop({ ...candidate('edit'), content } as StoppedPromptCandidate);

    expect(composerInput(editor()!).value).toBe('sent message M');
    await act(async () => { setComposerInputValue(composerInput(editor()!), 'edited M2'); });
    await click('[data-edit-submit]');

    const sent = fake.editStoppedMessage.mock.calls[0]![1] as { content: Array<Record<string, unknown>> };
    // Path notes go back verbatim, between the media, in the order they were sent.
    expect(sent.content).toEqual([{ type: 'text', text: 'edited M2' }, ...content.slice(1)]);
  });

  it('cancels back to the draft without sending anything', async () => {
    const fake = fakeController();
    await render(fake.controller);
    await fake.stop(candidate('edit'));
    await click('[data-edit-cancel]');

    expect(editor()).toBeNull();
    expect(container!.querySelector('[data-stopped-prompt-offer]')).toBeNull();
    expect(draftText()).toBe('unsent draft D');
    expect(fake.editStoppedMessage).not.toHaveBeenCalled();
    expect(fake.sendPrompt).not.toHaveBeenCalled();
  });

  it('keeps the edit when the rewrite is refused because newer work arrived', async () => {
    const fake = fakeController();
    fake.editStoppedMessage.mockRejectedValueOnce(new ApiError({ code: API_CODES.SESSION_CURSOR_MISMATCH, msg: 'stale', data: null }));
    await render(fake.controller);
    await fake.stop(candidate('edit'));
    await act(async () => { setComposerInputValue(composerInput(editor()!), 'edited M2'); });
    await click('[data-edit-submit]');

    expect(composerInput(editor()!).value).toBe('edited M2');
    expect(editor()!.querySelector('[data-edit-error]')!.textContent).toContain('newer content or work');
    expect(fake.sendPrompt).not.toHaveBeenCalled();
  });

  it('blocks the replacement while a successor turn runs', async () => {
    const fake = fakeController();
    await render(fake.controller);
    await fake.stop(candidate('edit'));
    await render(fake.controller, { busy: true });

    expect(container!.querySelector<HTMLButtonElement>('[data-edit-submit]')!.disabled).toBe(true);
    expect(editor()!.querySelector('[data-stopped-prompt-stale]')!.textContent).toContain('newer content or work');
    expect(composerInput(editor()!).value).toBe('sent message M');
  });

  it('only offers a manual retrieval for a message that cannot be rewritten', async () => {
    const fake = fakeController();
    await render(fake.controller);
    await fake.stop(candidate('retrieve'));

    expect(editor()).toBeNull();
    expect(draftText()).toBe('unsent draft D');
    await click('[data-stopped-prompt-open]');
    await click('[data-edit-cancel]');
    expect(container!.querySelector('[data-stopped-prompt-offer]')).not.toBeNull();

    await click('[data-stopped-prompt-open]');
    await click('[data-edit-submit]');
    expect(fake.editStoppedMessage).not.toHaveBeenCalled();
    expect(fake.sendPrompt).toHaveBeenCalledTimes(1);
    expect(fake.sendPrompt.mock.calls[0]![0]).toMatchObject({ agentId: 'main', text: 'sent message M' });
    expect(container!.querySelector('[data-stopped-prompt-offer]')).toBeNull();
    expect(draftText()).toBe('unsent draft D');
  });

  it('never posts a second copy of a retrieved message whose answer was lost', async () => {
    const lost = new ApiError({ code: -1, msg: 'connection lost', data: null, source: 'transport' });
    const fake = fakeController();
    fake.sendPrompt.mockRejectedValueOnce(lost).mockRejectedValueOnce(lost);
    await render(fake.controller);
    await fake.stop(candidate('retrieve'));
    await click('[data-stopped-prompt-open]');
    await click('[data-edit-submit]');
    expect(editor()!.querySelector('[data-edit-error]')!.textContent).toContain('may already be sent');

    // Nothing saved yet: the retry carries the same id.
    fake.refreshDurablePrompt.mockRejectedValueOnce(new Error('not found'));
    await click('[data-edit-submit]');
    const ids = fake.sendPrompt.mock.calls.map((call) => (call[0] as { promptId: string }).promptId);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);

    // The server has it: the next press closes without posting.
    fake.hold([{ prompt_id: ids[0], admission: 'admitted' }]);
    await click('[data-edit-submit]');
    expect(fake.sendPrompt).toHaveBeenCalledTimes(2);
    expect(editor()).toBeNull();
    expect(container!.querySelector('[data-stopped-prompt-offer]')).toBeNull();
  });

  it('keeps the composer mounted and the editor with its own conversation across a switch', async () => {
    const first = fakeController();
    const second = fakeController();
    await render(first.controller);
    const mounted = composerInput(ownComposer());
    await first.stop(candidate('edit'));

    await render(second.controller);
    expect(editor()).toBeNull();
    expect(composerInput(ownComposer())).toBe(mounted);

    await render(first.controller);
    expect(composerInput(editor()!).value).toBe('sent message M');
  });

  it('does not take the seat from another edit and ignores other agents', async () => {
    const fake = fakeController();
    await render(fake.controller, { held: true });
    await fake.stop({ ...candidate('edit'), agentId: 'child' } as StoppedPromptCandidate);
    expect(container!.querySelector('[data-stopped-prompt-offer]')).toBeNull();

    await fake.stop(candidate('edit'));
    expect(editor()).toBeNull();
    expect(ownComposer().className).toBe('contents');
    expect(container!.querySelector<HTMLButtonElement>('[data-stopped-prompt-open]')!.disabled).toBe(true);

    await render(fake.controller, { held: false });
    expect(editor()).toBeNull();
    await click('[data-stopped-prompt-open]');
    expect(composerInput(editor()!).value).toBe('sent message M');
  });
});
