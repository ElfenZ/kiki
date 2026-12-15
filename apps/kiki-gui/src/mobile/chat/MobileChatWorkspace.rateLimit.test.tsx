// @vitest-environment jsdom

/**
 * The rate-limit error card's "switch model" action has to end in an open,
 * usable model picker inside the real mobile chat workspace.
 *
 * The regression this pins: the mobile workspace resolved its composer trigger
 * through a ref, but the ref was never attached to the dock after a refactor —
 * so the card's click focused nothing, opened nothing, and a user stuck on a 429
 * had no way to change model. Asserting on the shared composer in desktop
 * `phoneMode` cannot catch that; this renders `MobileChatWorkspace` itself.
 */

import { act } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createViewState, type SessionViewState } from '@kiki/session-core/session';
import { clearComposerState, writeDraft } from '@kiki/session-core/composer';

import { I18nProvider } from '../../i18n';
import type { KikiClient } from '../../lib/client';
import type { MobileSessionStreamResult } from './useMobileSessionStream';
import MobileChatWorkspace from './MobileChatWorkspace';

const CATALOG = [
  { id: 'example/model', provider_id: 'example', remote_id: 'model', max_context_size: 200_000, support_efforts: ['high'], default_effort: 'high' },
  { id: 'example/other', provider_id: 'example', remote_id: 'other', max_context_size: 200_000, support_efforts: ['high'], default_effort: 'high' },
];

const DRAFT_KEY = 'local-session_test';
const roots: Root[] = [];
const containers: HTMLDivElement[] = [];

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

afterEach(async () => {
  while (roots.length > 0) {
    const root = roots.pop()!;
    await act(async () => { root.unmount(); });
  }
  while (containers.length > 0) containers.pop()?.remove();
  writeDraft(DRAFT_KEY, '');
  clearComposerState(DRAFT_KEY);
});

function stubClient(): KikiClient {
  const noop = () => {};
  return {
    baseUrl: 'http://127.0.0.1:0',
    getConfig: () => Promise.resolve({}),
    listModels: () => Promise.resolve({ items: CATALOG }),
    listAgentModelSwitches: () => Promise.resolve([]),
    subscribeAgentModelSwitches: () => ({ ready: Promise.resolve(), dispose: noop }),
    getModels: () => Promise.resolve({ models: [] }),
    getGitDiff: () => Promise.resolve({ files: [] }),
  } as unknown as KikiClient;
}

/**
 * The stream the workspace receives at runtime: a loaded session whose last turn
 * died on HTTP 429. This is the documented `stream` prop, so the whole tree
 * below it — transcript, turn tail, composer dock — stays real.
 */
function rateLimitedStream(): MobileSessionStreamResult {
  const base = createViewState('session_test');
  const noopAsync = async () => {};
  const state: SessionViewState = {
    ...base,
    loaded: true,
    transcriptReady: true,
    busy: false,
    model: 'example/model',
    turnTail: {
      turnId: 'rate-limited-turn',
      state: 'failed',
      error: '429 Too Many Requests',
      endedAt: '2026-11-23T00:00:05Z',
      durationMs: undefined,
      ttftMs: undefined,
      usage: undefined,
      tokensPerSecond: undefined,
    },
    blocks: [{
      kind: 'user',
      id: 'rate-limited-prompt',
      turnId: 'rate-limited-turn',
      text: 'Try this request',
      createdAt: '2026-11-23T00:00:00Z',
    }],
    session: {
      id: 'session_test',
      workspace_id: 'wd_test_000000000000',
      title: 'Rate limited session',
      created_at: '2026-11-23T00:00:00Z',
      updated_at: '2026-11-23T00:00:05Z',
      busy: false,
      metadata: { cwd: '/repo' },
      agent_config: { model: 'example/model' },
      usage: {
        input_tokens: 10,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_creation_tokens: 0,
        total_cost_usd: 0,
        context_tokens: 10,
        context_limit: 200_000,
        turn_count: 1,
      },
      permission_rules: [],
      message_count: 1,
      last_seq: 3,
    },
  };
  return {
    controller: null,
    state,
    loadingOlder: false,
    loadOlder: async () => false,
    retryLoad: noopAsync,
    sendPrompt: async () => false,
    abort: noopAsync,
    resolveApproval: noopAsync as unknown as MobileSessionStreamResult['resolveApproval'],
    answerQuestion: noopAsync,
    dismissQuestion: noopAsync,
    regenerateMessage: noopAsync,
    resync: noopAsync,
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
}

async function mountWorkspace(): Promise<HTMLDivElement> {
  const client = stubClient();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  containers.push(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    flushSync(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <I18nProvider>
            <MemoryRouter>
              <MobileChatWorkspace
                spaceKey="local"
                spaceName="Main space"
                sessionId="session_test"
                client={client}
                stream={rateLimitedStream()}
                messageMode={false}
                personaNameHint="Main space"
                onSelectModel={() => {}}
                planMode={false}
                onPlanModeChange={() => {}}
                recoveringInterruption={false}
                inspectorOpen={false}
                onInspectorOpenChange={() => {}}
                onContinueFailedTurn={() => {}}
                onRetryFailedTurn={() => {}}
                onOpenProviderSettings={() => {}}
              />
            </MemoryRouter>
          </I18nProvider>
        </QueryClientProvider>,
      );
    });
  });
  await settle();
  return container;
}

describe('mobile chat workspace rate-limit hand-off', () => {
  it('opens a usable model panel from the 429 card inside the real workspace', { timeout: 30_000 }, async () => {
    const container = await mountWorkspace();

    // The failed turn renders its card with a model hand-off.
    const handOff = await vi.waitFor(() => {
      const button = container.querySelector<HTMLButtonElement>('[data-turn-tail-switch-model]');
      expect(button, container.textContent ?? '').not.toBeNull();
      return button!;
    }, { timeout: 15_000 });

    // The dock is the element the workspace measures for this action; without the
    // ref attaching to it, the action could only fall back to a document guess.
    const dock = container.querySelector<HTMLElement>('[data-mobile-composer-dock]');
    expect(dock).not.toBeNull();
    const trigger = dock!.querySelector<HTMLButtonElement>(
      'button:is([data-execution-trigger], [data-compact-model-sheet-trigger], [data-model-picker])',
    );
    expect(trigger, 'the dock must actually contain a model trigger').not.toBeNull();
    // jsdom has no layout, so only the visibility probe needs a rect.
    trigger!.getClientRects = () => [new DOMRect(0, 0, 24, 24)] as unknown as DOMRectList;

    const wasClicked = vi.fn();
    trigger!.addEventListener('click', wasClicked);

    await act(async () => { handOff.click(); });
    await settle();

    // The click must end in an opened picker, not just a focused button.
    expect(wasClicked).toHaveBeenCalledOnce();
    expect(trigger!.getAttribute('aria-expanded')).toBe('true');
    // The picker's own panel — whatever surface it uses on this viewport — must
    // be open and still offer models.
    const panel = document.body.querySelector<HTMLElement>('[data-select-body]');
    expect(panel, 'a model panel must be open after the card action').not.toBeNull();
    expect(panel!.querySelectorAll('[role="option"]').length).toBeGreaterThan(0);
  });
});
