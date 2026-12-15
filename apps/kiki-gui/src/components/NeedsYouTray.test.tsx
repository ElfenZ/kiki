// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ApprovalBlock } from '@kiki/session-core/session';
import { shortcutPreferencesSchema } from '@kiki/session-core/settings/shortcuts';
import { I18nProvider } from '../i18n';
import { applyShortcutPreferences, resetShortcutRuntime } from '../lib/shortcuts';
import { ApprovalCard } from './Interactions';
import { NeedsYouTray } from './NeedsYouTray';

const reactActEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
const roots: Root[] = [];

beforeAll(() => {
  vi.stubGlobal('navigator', { language: 'en-US' });
  reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  act(() => { for (const root of roots.splice(0)) root.unmount(); });
  document.body.innerHTML = '';
});
afterAll(() => {
  reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
  vi.unstubAllGlobals();
});

function approval(id: string, command: string): ApprovalBlock {
  return {
    kind: 'approval',
    id,
    request: {
      approval_id: id,
      session_id: 'session_test',
      tool_call_id: `call-${id}`,
      tool_name: 'Bash',
      action: `Run: ${command}`,
      tool_input_display: { kind: 'command', command },
      created_at: '2026-01-01T00:00:00.000Z',
      expires_at: '2026-01-02T00:00:00.000Z',
    },
    resolution: undefined,
  };
}

describe('NeedsYouTray card placement', () => {
  it('steps through the items with a truthful position', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(
        <I18nProvider>
          <MemoryRouter>
            <NeedsYouTray
              placement="card"
              items={[approval('a1', 'pnpm test'), approval('a2', 'pnpm lint'), approval('a3', 'pnpm build')]}
              agentNames={new Map()}
              onResolveApproval={async () => {}}
              onAnswerQuestion={async () => {}}
              onDismissQuestion={async () => {}}
            />
          </MemoryRouter>
        </I18nProvider>,
      );
    });
    const stepper = () => container.querySelector('[data-tray-stepper]')!;
    const current = () => container.querySelector('[data-tray-current]')!.getAttribute('data-tray-current');
    const [previous, next] = [...stepper().querySelectorAll('button')];
    expect(stepper().textContent).toContain('1 / 3');
    expect(current()).toBe('a1');

    await act(async () => { next!.click(); });
    expect(stepper().textContent).toContain('2 / 3');
    expect(current()).toBe('a2');

    await act(async () => { next!.click(); });
    expect(stepper().textContent).toContain('3 / 3');

    await act(async () => { next!.click(); });
    expect(stepper().textContent).toContain('1 / 3');

    await act(async () => { previous!.click(); });
    expect(stepper().textContent).toContain('3 / 3');
    expect(current()).toBe('a3');
  });

  async function renderApprovalWithFooter(onResolveApproval = vi.fn(async () => {})) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(
        <I18nProvider>
          <MemoryRouter>
            <NeedsYouTray
              placement="card"
              items={[approval('a1', 'pnpm test')]}
              agentNames={new Map()}
              onResolveApproval={onResolveApproval}
              onAnswerQuestion={async () => {}}
              onDismissQuestion={async () => {}}
              footer={<button type="button" data-needs-you-back>Back to input</button>}
            />
          </MemoryRouter>
        </I18nProvider>,
      );
    });
    await act(async () => { await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve(); }); }); });
    return container;
  }

  it('renders approval decisions beside Back to input instead of in the tray scroll area', async () => {
    const container = await renderApprovalWithFooter();
    const backRow = container.querySelector('[data-needs-you-back-row]')!;
    const scroller = container.querySelector('[data-tray-current]')!;
    const decisions = backRow.querySelector('[data-approval-decisions]')!;
    const [reject, approve] = Array.from(decisions.children);
    expect(decisions.children).toHaveLength(2);
    expect(reject?.children).toHaveLength(2);
    expect(reject?.firstElementChild?.textContent?.trim()).toBe('Reject n');
    expect(reject?.lastElementChild?.hasAttribute('data-approval-reject-menu')).toBe(true);
    expect(approve?.children).toHaveLength(2);
    expect(approve?.firstElementChild?.hasAttribute('data-approval-approve')).toBe(true);
    expect(approve?.lastElementChild?.hasAttribute('data-approval-allow-menu')).toBe(true);
    expect(decisions.querySelector('input[type="checkbox"]')).toBeNull();
    expect(scroller.querySelector('[data-approval-decision-bar]')).toBeNull();
  });

  it('approves once from the main segment without opening the menu', async () => {
    const onResolve = vi.fn(async () => {});
    const container = await renderApprovalWithFooter(onResolve);
    const approve = container.querySelector<HTMLButtonElement>('[data-approval-decisions] [data-approval-approve]')!;
    await act(async () => { approve.click(); });
    expect(onResolve).toHaveBeenCalledExactlyOnceWith('a1', 'approved', undefined, undefined, undefined);
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
  });

  it('opens the Always allow menu without submitting and approves for the session from its item', async () => {
    const onResolve = vi.fn(async () => {});
    const container = await renderApprovalWithFooter(onResolve);
    const trigger = container.querySelector<HTMLButtonElement>('[data-approval-allow-menu][aria-label="Always allow"]')!;
    const press = (target: Element, key: string) => act(async () => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
    const item = () => document.body.querySelector<HTMLButtonElement>('[role="menu"] [data-approval-allow-session]');

    await act(async () => { trigger.click(); });
    expect(onResolve).not.toHaveBeenCalled();
    expect(item()?.textContent).toBe('Always allow Bash in this session');
    expect(document.activeElement).toBe(item());
    await press(item()!, 'Escape');
    expect(item()).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(onResolve).not.toHaveBeenCalled();

    await press(trigger, 'ArrowDown');
    await act(async () => { item()!.click(); });
    expect(onResolve).toHaveBeenCalledExactlyOnceWith('a1', 'approved', 'session', undefined, undefined);
    expect(item()).toBeNull();
  });

  it('rejects directly from the main segment without opening the menu', async () => {
    const onResolve = vi.fn(async () => {});
    const container = await renderApprovalWithFooter(onResolve);
    const reject = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-approval-decisions] button'))
      .find((button) => button.textContent?.trim() === 'Reject n')!;
    await act(async () => { reject.click(); });
    expect(onResolve).toHaveBeenCalledExactlyOnceWith('a1', 'rejected', undefined, undefined, undefined);
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
  });

  it('opens the rejection note from the split-button menu and returns focus on Escape', async () => {
    const container = await renderApprovalWithFooter();
    const toggle = container.querySelector<HTMLButtonElement>('button[aria-label="More ways to reject"]')!;
    const press = (target: Element, key: string) => act(async () => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
    const item = () => document.body.querySelector<HTMLButtonElement>('[role="menu"] [data-approval-reject-note]');

    await act(async () => { toggle.click(); });
    expect(item()?.textContent).toBe('Reject with a note');
    expect(document.activeElement).toBe(item());
    await press(item()!, 'Escape');
    expect(item()).toBeNull();
    expect(document.activeElement).toBe(toggle);

    await press(toggle, 'ArrowDown');
    await act(async () => { item()!.click(); });
    const host = container.querySelector('[data-approval-note-host]')!;
    const note = host.querySelector('[data-approval-note]')!;
    expect(item()).toBeNull();
    expect(document.activeElement).toBe(note);
    expect(host.querySelector<HTMLButtonElement>('[data-approval-reject-send]')?.disabled).toBe(false);
    await press(note, 'Escape');
    expect(host.querySelector('[data-approval-note]')).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });
});

describe('NeedsYouTray approval chords', () => {
  afterEach(() => {
    vi.useRealTimers();
    resetShortcutRuntime('windows');
  });

  async function renderTray(items: readonly ApprovalBlock[], onResolveApproval: (id: string, decision: string) => Promise<void>, root?: Root): Promise<Root> {
    let target = root;
    if (target === undefined) {
      const container = document.createElement('div');
      document.body.append(container);
      target = createRoot(container);
      roots.push(target);
    }
    const mounted = target;
    await act(async () => {
      mounted.render(
        <I18nProvider>
          <MemoryRouter>
            <NeedsYouTray
              items={items}
              agentNames={new Map()}
              onResolveApproval={onResolveApproval}
              onAnswerQuestion={async () => {}}
              onDismissQuestion={async () => {}}
            />
          </MemoryRouter>
        </I18nProvider>,
      );
    });
    return mounted;
  }

  // Focus has fallen to <body>, as it does once a sent prompt hides the
  // composer body: the chord is "outside a text field".
  const press = (key: string) => {
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
  };

  it('ignores the chords for a moment after an approval comes to the front, then decides it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    resetShortcutRuntime('windows');
    const onResolveApproval = vi.fn(async () => {});
    const root = await renderTray([approval('a1', 'pnpm test')], onResolveApproval);

    // A follow-up still being typed blind when the card arrives.
    press('n');
    press('y');
    expect(onResolveApproval).not.toHaveBeenCalled();

    vi.advanceTimersByTime(700);
    press('y');
    expect(onResolveApproval).toHaveBeenCalledExactlyOnceWith('a1', 'approved');

    // The next approval to come to the front is disarmed again: a double `y`
    // does not also approve it.
    await renderTray([approval('a2', 'pnpm lint')], onResolveApproval, root);
    press('y');
    expect(onResolveApproval).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(700);
    press('n');
    expect(onResolveApproval).toHaveBeenLastCalledWith('a2', 'rejected');
  });

  it.each(['reject', 'allow'] as const)('suspends approval chords while the child %s menu is open', async (menu) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    resetShortcutRuntime('windows');
    const resolveMain = vi.fn(async () => {});
    const resolveChild = vi.fn(async () => {});
    await renderTray([approval('approval-main', 'pnpm test')], resolveMain);
    const child = document.createElement('div');
    document.body.append(child);
    const childRoot = createRoot(child);
    roots.push(childRoot);
    await act(async () => {
      childRoot.render(
        <MemoryRouter>
          <I18nProvider>
            <ApprovalCard block={{ ...approval('approval-child', 'pnpm lint'), originAgentId: 'agent-child' }}
              originAgentName="Worker" onResolve={resolveChild} />
          </I18nProvider>
        </MemoryRouter>,
      );
    });
    vi.advanceTimersByTime(700);

    const trigger = child.querySelector<HTMLButtonElement>(`[data-approval-${menu}-menu]`)!;
    await act(async () => { trigger.click(); });
    const popup = document.querySelector(`[role="menu"][id="${trigger.getAttribute('aria-controls')}"]`)!;
    const menuItem = popup.querySelector('[role="menuitem"]')!;
    expect(document.activeElement).toBe(menuItem);
    const pressInMenu = (key: string) => act(async () => {
      menuItem.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
    await pressInMenu('y');
    await pressInMenu('n');
    expect(resolveMain).not.toHaveBeenCalled();
    expect(resolveChild).not.toHaveBeenCalled();

    await pressInMenu('Escape');
    expect(popup.isConnected).toBe(false);
    expect(document.activeElement).toBe(trigger);
    press('y');
    expect(resolveMain).toHaveBeenCalledExactlyOnceWith('approval-main', 'approved');

    await act(async () => { trigger.click(); });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    await act(async () => { childRoot.render(null); });
    press('n');
    expect(resolveMain.mock.calls).toEqual([['approval-main', 'approved'], ['approval-main', 'rejected']]);
    expect(resolveChild).not.toHaveBeenCalled();
  });

  it('answers the remapped chords instead of a hardcoded y/n', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    resetShortcutRuntime('windows');
    applyShortcutPreferences(shortcutPreferencesSchema.parse({
      version: 1,
      overrides: { windows: { approve: [{ key: 'a', modifier: 'none', shift: false }], reject: [] } },
    }));
    const onResolveApproval = vi.fn(async () => {});
    await renderTray([approval('a1', 'pnpm test')], onResolveApproval);
    vi.advanceTimersByTime(700);

    press('y');
    press('n');
    expect(onResolveApproval).not.toHaveBeenCalled();
    press('a');
    expect(onResolveApproval).toHaveBeenCalledExactlyOnceWith('a1', 'approved');
  });

  it('prevents keyboard double-submission while an approval decision is in flight and allows retry on failure', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    resetShortcutRuntime('windows');
    let rejectFirst!: (err: Error) => void;
    const onResolveApproval = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectFirst = reject; }))
      .mockResolvedValueOnce(undefined);
    await renderTray([approval('a1', 'pnpm test')], onResolveApproval);
    vi.advanceTimersByTime(700);

    press('y');
    press('y');
    press('n');
    expect(onResolveApproval).toHaveBeenCalledTimes(1);

    await act(async () => {
      rejectFirst(new Error('network blip'));
      await Promise.resolve();
    });

    press('y');
    expect(onResolveApproval).toHaveBeenCalledTimes(2);
  });
});
