// @vitest-environment jsdom

/** Live Markdown in the composer editor: decoration only, over the raw draft. */

import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { forceParsing } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { writeSettings } from '@kiki/session-core/settings';

import type { ComposerInputHandle } from '../lib/composerInput';
import { ComposerCodeMirror } from './ComposerCodeMirror';

let root: Root;
let container: HTMLDivElement;
const onChange = vi.fn();
const onKeyDown = vi.fn();

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (typeof Range.prototype.getClientRects !== 'function') {
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] });
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() });
  }
});

beforeEach(() => {
  localStorage.clear();
  writeSettings({ composerMarkdown: true });
  onChange.mockReset();
  onKeyDown.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

async function mount(value: string): Promise<EditorView> {
  const inputRef = createRef<ComposerInputHandle | null>();
  await act(async () => {
    root.render(
      <ComposerCodeMirror
        inputRef={inputRef} value={value} externalRevision={0} references={[]} disabled={false}
        label="Message" placeholder="Type" agentId="main"
        onChange={onChange} onSelection={() => {}} onKeyDown={onKeyDown}
        onFocus={() => {}} onBlur={() => {}} onCompositionStart={() => {}} onCompositionEnd={() => {}} onPaste={() => {}}
      />,
    );
  });
  return EditorView.findFromDOM(container.querySelector<HTMLElement>('[data-composer-input]')!)!;
}

const content = (view: EditorView): string => view.contentDOM.textContent ?? '';
const found = (view: EditorView, selector: string): Element | null => view.contentDOM.querySelector(selector);

async function focusAt(view: EditorView, anchor: number): Promise<void> {
  await act(async () => {
    view.contentDOM.focus();
    view.dispatch({ selection: { anchor } });
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

async function press(view: EditorView, init: KeyboardEventInit): Promise<void> {
  await act(async () => {
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  });
}

/** Enter at the end of `before`, as typed text. */
async function newline(view: EditorView, before: string): Promise<string> {
  await act(async () => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: before }, selection: { anchor: before.length } });
  });
  await press(view, { key: 'Enter', keyCode: 13, shiftKey: true });
  return view.state.sliceDoc();
}

const MIXED = [
  '# Heading', '', 'Setext', '===', '', '**bold** *italic* ~~gone~~ `code` \\* [link](https://example.test/a) <https://example.test>',
  '', '> quoted', '> > nested', '', '- [x] done', '- [ ] open', '  - child', '1. first', '', '---', '',
  '| a | b |', '| --- | ---: |', '| `x` | **y** |', '', '![diagram](./shot.png)', '', '<script>alert(1)</script>', '',
  '```ts', 'const n = 1;', '```', 'tail',
].join('\n');

describe('composer live Markdown', () => {
  it('formats a mixed draft without changing it, and never loads or injects its content', async () => {
    const view = await mount(MIXED);
    // A busy machine can leave the tail of the draft to the background parse.
    await act(async () => { forceParsing(view, view.state.doc.length, 10_000); });
    expect(view.state.sliceDoc()).toBe(MIXED);
    for (const selector of [
      '.cm-md-h1', '.cm-md-strong', '.cm-md-em', '.cm-md-strike', '.cm-md-code', '.cm-md-link', '.cm-md-quote',
      '.cm-md-bullet', '.cm-md-rule', '[data-markdown-table] th', '[data-markdown-image]', '.cm-md-html', '.cm-md-codeblock',
    ]) expect(found(view, selector), selector).not.toBeNull();
    expect(found(view, '[data-markdown-task][aria-checked="true"]')).not.toBeNull();
    // The editor's own cursor buffers are source-less images.
    expect(found(view, 'img[src], img:not(.cm-widgetBuffer), script, iframe, a[href]')).toBeNull();
    expect(content(view)).not.toContain('**');
    expect(content(view)).not.toContain('```');
    expect(content(view)).toContain('<script>alert(1)</script>');
    expect([...view.contentDOM.querySelectorAll('[data-markdown-table] td')].map((cell) => cell.textContent)).toEqual(['x', 'y']);
  });

  it('shows the source of the structure holding the caret and restores it on leaving', async () => {
    const view = await mount('**bold** and\n\n| a |\n| - |\n| 1 |\n\nend');
    expect(content(view)).not.toContain('**');
    await focusAt(view, 3);
    expect(content(view)).toContain('**bold**');
    expect(found(view, '[data-markdown-table]')).not.toBeNull();

    await act(async () => {
      found(view, '[data-markdown-table] td')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });
    expect(found(view, '[data-markdown-table]')).toBeNull();
    expect(content(view)).toContain('| 1 |');
    expect(view.state.selection.main.head).toBe(view.state.sliceDoc().indexOf('1'));
    expect(content(view)).not.toContain('**');

    await focusAt(view, view.state.doc.length);
    expect(found(view, '[data-markdown-table]')).not.toBeNull();
  });

  it('keeps an unclosed or undefined construct as written', async () => {
    const view = await mount('[TODO] **open\n\n```\n**literal**\n\ntail');
    expect(content(view)).toContain('[TODO] **open');
    expect(content(view)).toContain('```');
    expect(content(view)).toContain('**literal**');
    expect(found(view, '.cm-md-strong')).toBeNull();
  });

  it('toggles a task box in the source as one undo step', async () => {
    const view = await mount('- [ ] ship\n\nend');
    await act(async () => {
      found(view, '[data-markdown-task]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });
    expect(view.state.sliceDoc()).toBe('- [x] ship\n\nend');
    expect(onChange).toHaveBeenLastCalledWith('- [x] ship\n\nend', expect.any(Number));
  });

  it.each([
    ['- item', '- item\n- '],
    ['2. item', '2. item\n3. '],
    ['- [x] done', '- [x] done\n- [ ] '],
    ['1. [x] done', '1. [x] done\n2. [ ] '],
    ['> quote', '> quote\n> '],
    ['  - child', '  - child\n  - '],
    ['- parent\n  - ', '- parent\n- '],
    ['- item\n- ', '- item\n'],
    ['1. [ ] a\n2. [ ] ', '1. [ ] a\n'],
    ['> quote\n> ', '> quote\n'],
    ['    code', '    code\n    '],
    ['```\n- literal', '```\n- literal\n'],
    ['plain', 'plain\n'],
  ])('continues %j on a newline', async (before, after) => {
    const view = await mount('');
    expect(await newline(view, before)).toBe(after);
    // One change for the draft, one for the newline: one undo step each.
    expect(onChange).toHaveBeenCalledTimes(before === '' ? 1 : 2);
  });

  it('breaks a line literally inside a code span in a list, and continues the list after it', async () => {
    const view = await mount('- see `ab cd` end');
    await focusAt(view, '- see `ab'.length);
    await press(view, { key: 'Enter', keyCode: 13, shiftKey: true });
    expect(view.state.sliceDoc()).toBe('- see `ab\n cd` end');
    expect(await newline(view, '- `code`')).toBe('- `code`\n- ');
  });

  it('cuts and pads table rows to the header columns without touching the source', async () => {
    const source = '| a | b |\n| --- | --- |\n| 1 |\n| 2 | 3 | 4 |\n\nend';
    const view = await mount(source);
    const rows = [...view.contentDOM.querySelectorAll('[data-markdown-table] tr')]
      .map((row) => [...row.children].map((cell) => cell.textContent));
    expect(rows).toEqual([['a', 'b'], ['1', ''], ['2', '3']]);
    expect(view.state.sliceDoc()).toBe(source);
  });

  it('gives Enter to the composer first and never doubles it through beforeinput', async () => {
    const view = await mount('- item');
    await focusAt(view, 6);
    onKeyDown.mockImplementationOnce((event: KeyboardEvent) => { event.preventDefault(); });
    await press(view, { key: 'Enter', keyCode: 13 });
    expect(view.state.sliceDoc()).toBe('- item');

    await press(view, { key: 'Enter', keyCode: 13, shiftKey: true });
    await act(async () => {
      view.contentDOM.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertLineBreak', bubbles: true, cancelable: true }));
    });
    expect(view.state.sliceDoc()).toBe('- item\n- ');
  });

  it('leaves an IME Enter and the composing DOM alone', async () => {
    const view = await mount('- item');
    await focusAt(view, 6);
    await act(async () => { view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); });
    await press(view, { key: 'Enter', keyCode: 229, isComposing: true });
    expect(view.state.sliceDoc()).toBe('- item');
    expect(onKeyDown).not.toHaveBeenCalled();
    const bullet = found(view, '.cm-md-marker');
    await act(async () => { view.dispatch({ changes: { from: 6, insert: ' **x**' } }); });
    expect(found(view, '.cm-md-marker')).toBe(bullet);
    expect(found(view, '.cm-md-strong')).toBeNull();
    await act(async () => {
      view.contentDOM.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(found(view, '.cm-md-strong')).not.toBeNull();
  });

  it('switches off and on live, keeping the draft and caret and reporting no edit', async () => {
    const view = await mount('**b**\n- item');
    await focusAt(view, 12);
    await act(async () => { writeSettings({ composerMarkdown: false }); });
    expect(view.contentDOM.querySelector('[class*="cm-md-"]')).toBeNull();
    expect(view.dom.hasAttribute('data-composer-markdown')).toBe(false);
    expect(content(view)).toContain('**b**');
    expect(view.state.selection.main.head).toBe(12);
    await press(view, { key: 'Enter', keyCode: 13, shiftKey: true });
    expect(view.state.sliceDoc()).toBe('**b**\n- item\n');

    onChange.mockReset();
    await act(async () => { writeSettings({ composerMarkdown: true }); });
    expect(view.dom.hasAttribute('data-composer-markdown')).toBe(true);
    expect(found(view, '.cm-md-strong')).not.toBeNull();
    expect(view.state.sliceDoc()).toBe('**b**\n- item\n');
    expect(onChange).not.toHaveBeenCalled();
  });
});
