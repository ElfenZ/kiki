// @vitest-environment jsdom

import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import { prepareThreadRefContext } from '@kiki/session-core/composer';

import { I18nProvider } from '../../i18n';
import { useQueueEditor, useQueueEditState } from './useQueueEditor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('queue edit of a message that left the queue', () => {
  it('puts back the text as written, without the generated thread_refs block', async () => {
    const written = '    see /s/session_2f0c1c5a-0b6e-4c5e-9d1a-1f2e3d4c5b6a  \n';
    const prepared = prepareThreadRefContext(written, (sessionId) => ({ sessionId, title: 'Example', status: 'idle' }));
    expect(prepared.text).toContain('<thread_refs>');

    const updateDraft = vi.fn();
    const core = {
      composerOwnerActive: { current: true },
      draftRef: { current: written },
      updateDraft,
      setAttachments: vi.fn(),
      annotations: { annotationsRef: { current: [] }, setAnnotations: vi.fn() },
      timeline: { actions: { cancelQueued: vi.fn() } },
    } as unknown as Parameters<typeof useQueueEditor>[1];
    let confirm: ReturnType<typeof useQueueEditor>['handleQueueEditConfirm'] | undefined;
    let started = false;
    function Harness() {
      const editor = useQueueEditState('session-example');
      const queue = useQueueEditor(editor, core, null, { queuedPromptIds: ['p1'], loaded: false } as never, 'main', [], vi.fn() as never);
      confirm = queue.handleQueueEditConfirm;
      useEffect(() => {
        editor.setQueueEdit({
          promptId: 'p1', owner: 'owner', abort: new AbortController(), loading: false, loadError: false,
          attachments: [], initialAttachments: [], initialAnnotations: [], initialBody: 'before',
          savedDraft: '', savedAnnotations: [], original: { text: 'before' },
        });
        started = true;
      }, []);
      return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => { root.render(<I18nProvider><Harness /></I18nProvider>); });
    expect(started).toBe(true);
    await act(async () => { await confirm!(prepared.text, [], prepared.presentation); });
    expect(updateDraft).toHaveBeenLastCalledWith(written);
    await act(async () => { root.unmount(); });
  });
});
