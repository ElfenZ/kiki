// @vitest-environment jsdom

import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_SHORTCUT_PREFERENCES } from '@kiki/session-core/settings/shortcuts';

import { OPEN_MODEL_PICKER_EVENT, useModelPickerShortcut } from './modelPickerShortcut';
import { applyShortcutPreferences, resetShortcutRuntime, shortcutState } from './shortcuts';
import { registerOverlay } from './uiBusy';

let root: Root;
let container: HTMLDivElement;
const opened = vi.fn();

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

/** A trigger with a box: jsdom lays nothing out, so visibility is declared. */
function Trigger({ name, visible }: { name: string; visible: boolean }) {
  return (
    <button
      type="button"
      aria-expanded="false"
      data-execution-trigger={name === 'execution' ? '' : undefined}
      data-compact-model-sheet-trigger={name === 'compact' ? '' : undefined}
      data-model-picker={name === 'fallback' ? '' : undefined}
      data-name={name}
      ref={(node) => {
        if (node === null) return;
        node.getClientRects = () => (visible ? [new DOMRect()] : []) as unknown as DOMRectList;
        // The compact entry answers the shortcut with its own event, not a click.
        if (name === 'compact') {
          node.addEventListener(OPEN_MODEL_PICKER_EVENT, () => {
            node.setAttribute('aria-expanded', 'true');
            opened('compact-direct');
          });
        }
      }}
      onClick={(event) => {
        event.currentTarget.setAttribute('aria-expanded', 'true');
        opened(name);
      }}
    />
  );
}

function Seat({ visible, seated = true }: { visible: readonly string[]; seated?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useModelPickerShortcut(ref);
  const composer = (
    <div ref={ref}>
      <div data-composer tabIndex={0} />
      {['execution', 'compact', 'fallback'].map((name) => <Trigger key={name} name={name} visible={visible.includes(name)} />)}
      <input data-other-composer-field />
    </div>
  );
  return (
    <div className="conversation-center">
      <p tabIndex={0} data-transcript>body</p>
      <input data-outside />
      <div className="xterm"><textarea data-terminal /></div>
      {seated ? <div data-composer-seat="">{composer}</div> : composer}
    </div>
  );
}

beforeEach(() => {
  resetShortcutRuntime('windows');
  opened.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

const render = async (props: Parameters<typeof Seat>[0]) => {
  await act(async () => { root.render(<Seat {...props} />); });
};
const at = (selector: string) => container.querySelector<HTMLElement>(selector)!;

function press(target: Element, init: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent('keydown', { key: 'j', ctrlKey: true, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('model picker shortcut', () => {
  it('opens the one visible entry from the input and the conversation body', async () => {
    await render({ visible: ['execution'] });
    expect(press(at('[data-composer]'))).toBe(true);
    expect(press(at('[data-transcript]'))).toBe(true);
    expect(press(document.body)).toBe(true);
    expect(opened.mock.calls.map(([name]) => name)).toEqual(['execution', 'execution', 'execution']);
  });

  it('asks the compact entry for the model options instead of clicking its menu', async () => {
    await render({ visible: ['compact'] });
    expect(press(at('[data-composer]'))).toBe(true);
    expect(opened.mock.calls).toEqual([['compact-direct']]);
  });

  it('returns focus to where it was when the picker closes', async () => {
    await render({ visible: ['execution'] });
    at('[data-composer]').focus();
    press(at('[data-composer]'));
    expect(document.activeElement).toBe(at('[data-name="execution"]'));
    await act(async () => {
      at('[data-name="execution"]').setAttribute('aria-expanded', 'false');
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(document.activeElement).toBe(at('[data-composer]'));
  });

  it('leaves other fields, the terminal, IME input, dialogs and hidden entries alone', async () => {
    await render({ visible: ['execution'] });
    for (const selector of ['[data-outside]', '[data-terminal]', '[data-other-composer-field]']) {
      expect(press(at(selector)), selector).toBe(false);
    }
    expect(press(at('[data-composer]'), { isComposing: true })).toBe(false);
    expect(press(at('[data-composer]'), { keyCode: 229 })).toBe(false);
    expect(press(at('[data-composer]'), { shiftKey: true })).toBe(false);
    const release = registerOverlay('example-dialog');
    expect(press(at('[data-composer]'))).toBe(false);
    release();
    await render({ visible: [] });
    expect(press(at('[data-composer]'))).toBe(false);
    expect(opened).not.toHaveBeenCalled();
  });

  it('answers only its own input when the composer is not the seated one', async () => {
    await render({ visible: ['fallback'], seated: false });
    expect(press(at('[data-transcript]'))).toBe(false);
    expect(press(at('[data-composer]'))).toBe(true);
    expect(opened).toHaveBeenCalledWith('fallback');
  });

  it('swallows a repeat inside its own picker but not in the profile path field', async () => {
    await render({ visible: ['execution'] });
    const panels = document.createElement('div');
    panels.innerHTML = '<div data-select-panel data-execution-panel><input data-model-search></div>'
      + '<div data-execution-panel><input data-execution-file-path></div>';
    container.append(panels);
    applyShortcutPreferences({
      ...DEFAULT_SHORTCUT_PREFERENCES,
      overrides: { [shortcutState().platform]: { 'model-picker': [{ key: 'a', modifier: 'ctrl', shift: false, alt: false }] } },
    });
    expect(press(at('[data-execution-file-path]'), { key: 'a' })).toBe(false);
    expect(press(at('[data-model-search]'), { key: 'a' })).toBe(true);
    expect(opened).not.toHaveBeenCalled();
  });

  it('follows the saved binding', async () => {
    await render({ visible: ['execution'] });
    applyShortcutPreferences({
      ...DEFAULT_SHORTCUT_PREFERENCES,
      overrides: { [shortcutState().platform]: { 'model-picker': [{ key: 'm', modifier: 'ctrl', shift: false, alt: true }] } },
    });
    expect(press(at('[data-composer]'))).toBe(false);
    expect(press(at('[data-composer]'), { key: 'm', altKey: true })).toBe(true);
  });
});
