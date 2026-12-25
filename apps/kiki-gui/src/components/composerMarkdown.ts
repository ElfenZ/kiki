/**
 * Live Markdown formatting for the composer. The document stays the raw
 * Markdown source — the only draft, undo and send content; everything here is
 * decoration. Marks are hidden away from the caret and come back the moment
 * the selection touches their structure. Nothing is ever rendered as HTML or
 * fetched: images are placeholders, raw HTML stays text.
 */

import { insertNewline, insertNewlineKeepIndent } from '@codemirror/commands';
import { commonmarkLanguage, insertNewlineContinueMarkupCommand } from '@codemirror/lang-markdown';
import { Language, ensureSyntaxTree, language, syntaxTree } from '@codemirror/language';
import { StateEffect, StateField, type EditorState, type Extension, type Range, type Transaction } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { GFM, type MarkdownParser } from '@lezer/markdown';

type Tree = ReturnType<typeof syntaxTree>;
type SyntaxNode = Tree['topNode'];

/** CommonMark + GFM, without HTML/code sub-parsers, autocompletion or keymaps. */
const gfmParser = (commonmarkLanguage.parser as MarkdownParser).configure(GFM);
const composerLanguage = new Language(commonmarkLanguage.data, gfmParser, [], 'markdown');

const refreshMarkdown = StateEffect.define<null>();
const setMarkdownFocus = StateEffect.define<boolean>();

const focusField = StateField.define<boolean>({
  create: () => false,
  update: (value, transaction) => {
    for (const effect of transaction.effects) if (effect.is(setMarkdownFocus)) return effect.value;
    return value;
  },
});

export interface ComposerMarkdownOptions {
  /** IME composition is running: keep the DOM as it is. */
  readonly isComposing: () => boolean;
  /** Reference chips and skill tokens; Markdown never hides anything under them. */
  readonly protectedSets: (state: EditorState) => readonly DecorationSet[];
}

/** Re-run the formatting after something outside the document changed. */
export function refreshComposerMarkdown(): StateEffect<null> {
  return refreshMarkdown.of(null);
}

/** For a view that already holds focus when the formatting is switched on. */
export function composerMarkdownFocus(focused: boolean): StateEffect<boolean> {
  return setMarkdownFocus.of(focused);
}

// ---- widgets ----

class GlyphWidget extends WidgetType {
  constructor(readonly className: string, readonly text: string) { super(); }
  override eq(other: GlyphWidget): boolean { return other.className === this.className && other.text === this.text; }
  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = this.className;
    span.textContent = this.text;
    return span;
  }
  override ignoreEvent(): boolean { return false; }
}

class TaskWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly label: string) { super(); }
  override eq(other: TaskWidget): boolean { return other.checked === this.checked && other.label === this.label; }
  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('span');
    box.className = 'cm-md-task';
    box.dataset['markdownTask'] = '';
    box.setAttribute('role', 'checkbox');
    box.setAttribute('aria-checked', String(this.checked));
    box.setAttribute('aria-label', this.label);
    box.addEventListener('mousedown', (event) => {
      event.preventDefault();
      if (view.state.readOnly) return;
      const from = view.posAtDOM(box);
      const mark = view.state.sliceDoc(from, from + 3);
      if (!/^\[[ xX]\]$/.test(mark)) return;
      view.dispatch({ changes: { from: from + 1, to: from + 2, insert: mark[1] === ' ' ? 'x' : ' ' }, userEvent: 'input' });
    });
    return box;
  }
  override ignoreEvent(): boolean { return true; }
}

class ImageWidget extends WidgetType {
  constructor(readonly label: string) { super(); }
  override eq(other: ImageWidget): boolean { return other.label === this.label; }
  toDOM(): HTMLElement {
    const chip = document.createElement('span');
    chip.className = 'cm-md-image';
    chip.dataset['markdownImage'] = '';
    chip.textContent = this.label;
    return chip;
  }
  override ignoreEvent(): boolean { return false; }
}

interface TableCellSource {
  readonly text: string;
  /** Offset of the cell content from the start of the table. */
  readonly offset: number;
}

/** GFM splits on every unescaped pipe, inside code spans too. */
function tableCells(line: string, lineOffset: number): TableCellSource[] {
  const cuts = [-1];
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '\\') { i += 1; continue; }
    if (line[i] === '|') cuts.push(i);
  }
  cuts.push(line.length);
  const cells = cuts.slice(0, -1).map((cut, index) => {
    const raw = line.slice(cut + 1, cuts[index + 1]);
    const lead = raw.length - raw.trimStart().length;
    return { text: raw.trim(), offset: lineOffset + cut + 1 + lead };
  });
  if (cells[0]?.text === '') cells.shift();
  if (cells.at(-1)?.text === '') cells.pop();
  return cells;
}

const INLINE_CLASSES: Readonly<Record<string, string>> = {
  Emphasis: 'cm-md-em',
  StrongEmphasis: 'cm-md-strong',
  Strikethrough: 'cm-md-strike',
  InlineCode: 'cm-md-code',
  Link: 'cm-md-link',
  Autolink: 'cm-md-link',
};
const HIDDEN_INLINE = new Set(['EmphasisMark', 'StrikethroughMark', 'CodeMark', 'LinkMark', 'LinkTitle', 'LinkLabel']);

/** A table cell's inline formatting, built as DOM text nodes only. */
function renderInline(target: HTMLElement, source: string): void {
  const tree = gfmParser.parse(source);
  const walk = (node: SyntaxNode, into: HTMLElement) => {
    let cursor = node.from;
    for (let child = node.firstChild; child !== null; child = child.nextSibling) {
      if (child.from > cursor) into.append(source.slice(cursor, child.from));
      cursor = child.to;
      if (HIDDEN_INLINE.has(child.name) || (child.name === 'URL' && node.name === 'Link')) continue;
      if (child.name === 'Escape') { into.append(source.slice(child.from + 1, child.to)); continue; }
      const className = child.name === 'URL' ? 'cm-md-link' : INLINE_CLASSES[child.name];
      if (className === undefined) {
        if (child.firstChild === null) into.append(source.slice(child.from, child.to));
        else walk(child, into);
        continue;
      }
      const span = document.createElement('span');
      span.className = className;
      if (child.firstChild === null) span.textContent = source.slice(child.from, child.to);
      else walk(child, span);
      into.append(span);
    }
    if (node.to > cursor) into.append(source.slice(cursor, node.to));
  };
  // A cell is inline content; skip the Document and Paragraph wrappers so a
  // cell reading `- a` or `# b` stays literal text.
  const paragraph = tree.topNode.firstChild;
  if (paragraph?.name === 'Paragraph' && paragraph.to === source.length) walk(paragraph, target);
  else target.textContent = source;
}

class TableWidget extends WidgetType {
  constructor(readonly source: string) { super(); }
  override eq(other: TableWidget): boolean { return other.source === this.source; }
  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'cm-md-table';
    wrapper.dataset['markdownTable'] = '';
    const table = document.createElement('table');
    let offset = 0;
    const lines = this.source.split('\n').map((text) => {
      const line = { text, offset };
      offset += text.length + 1;
      return line;
    });
    const aligns = tableCells(lines[1]?.text ?? '', 0).map(({ text }) =>
      text.startsWith(':') && text.endsWith(':') ? 'center' : text.endsWith(':') ? 'right' : '');
    const head = table.createTHead();
    const body = table.createTBody();
    // GFM: the header fixes the column count; longer rows are cut and shorter
    // ones padded. The source keeps every cell.
    const columns = tableCells(lines[0]!.text, 0).length;
    lines.forEach((line, index) => {
      if (index === 1) return;
      const row = (index === 0 ? head : body).insertRow();
      const cells = tableCells(line.text, line.offset);
      for (let column = 0; column < columns; column += 1) {
        const cell = cells[column] ?? { text: '', offset: line.offset + line.text.length };
        const element = document.createElement(index === 0 ? 'th' : 'td');
        element.dataset['cellOffset'] = String(cell.offset);
        const align = aligns[column];
        if (align) element.style.textAlign = align;
        renderInline(element, cell.text);
        row.append(element);
      }
    });
    wrapper.append(table);
    wrapper.addEventListener('mousedown', (event) => {
      if (event.button !== 0 || view.state.readOnly) return;
      event.preventDefault();
      const cell = (event.target as Element).closest<HTMLElement>('[data-cell-offset]');
      const anchor = view.posAtDOM(wrapper) + Number(cell?.dataset['cellOffset'] ?? 0);
      view.focus();
      view.dispatch({ selection: { anchor: Math.min(anchor, view.state.doc.length) }, effects: setMarkdownFocus.of(true) });
    });
    return wrapper;
  }
  override ignoreEvent(): boolean { return true; }
}

// ---- decorations ----

function touches(state: EditorState, from: number, to: number): boolean {
  return state.field(focusField) && state.selection.ranges.some((range) => range.from <= to && range.to >= from);
}

function lineTouched(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  return touches(state, line.from, line.to);
}

function guarded(state: EditorState, options: ComposerMarkdownOptions, from: number, to: number): boolean {
  return options.protectedSets(state).some((set) => {
    let hit = false;
    set.between(from, to, (a, b) => {
      if (a < to && b > from) { hit = true; return false; }
      return undefined;
    });
    return hit;
  });
}

/**
 * Tables replace whole lines only; one nested in a quote or list keeps its
 * source, as does one holding a reference chip or skill token.
 */
function replaceableTable(state: EditorState, options: ComposerMarkdownOptions, from: number, to: number): boolean {
  return state.doc.lineAt(from).from === from && state.doc.lineAt(to).to === to
    && !touches(state, from, to) && !guarded(state, options, from, to);
}

function referenceDefinitions(state: EditorState, tree: Tree): Set<string> {
  const labels = new Set<string>();
  tree.iterate({
    enter: (node) => {
      if (node.name !== 'LinkReference') return true;
      const label = node.node.getChild('LinkLabel');
      if (label !== null) labels.add(state.sliceDoc(label.from, label.to).toLowerCase());
      return false;
    },
  });
  return labels;
}

function buildInline(view: EditorView, options: ComposerMarkdownOptions): DecorationSet {
  const { state } = view;
  const tree = syntaxTree(state);
  const ranges: Range<Decoration>[] = [];
  const lineClasses = new Map<number, Set<string>>();
  const quoteDepth = new Map<number, number>();
  let definitions: Set<string> | undefined;
  const hide = (from: number, to: number, widget?: WidgetType) => {
    if (to <= from || guarded(state, options, from, to) || state.doc.lineAt(from).to < to) return;
    ranges.push(Decoration.replace(widget === undefined ? {} : { widget }).range(from, to));
  };
  const mark = (from: number, to: number, className: string) => {
    if (to > from) ranges.push(Decoration.mark({ class: className }).range(from, to));
  };
  const lineClass = (from: number, to: number, ...classes: string[]) => {
    let line = state.doc.lineAt(from);
    for (;;) {
      const set = lineClasses.get(line.from) ?? new Set<string>();
      for (const name of classes) set.add(name);
      lineClasses.set(line.from, set);
      if (line.to >= to || line.number === state.doc.lines) break;
      line = state.doc.line(line.number + 1);
    }
  };
  /** Extend a mark over the spaces that only separate it from its content. */
  const withSpace = (to: number): number => (state.sliceDoc(to, to + 1) === ' ' ? to + 1 : to);

  // One pass over the drawn viewport: several visible ranges would visit a
  // node spanning a replaced table twice.
  for (const visible of [view.viewport]) {
    tree.iterate({
      from: visible.from,
      to: visible.to,
      enter: (ref) => {
        const { name, from, to } = ref;
        const node = ref.node;
        const heading = /^(ATX|Setext)Heading([1-6])$/.exec(name);
        if (heading !== null) {
          const marks = node.getChildren('HeaderMark');
          if (heading[1] === 'ATX') {
            lineClass(from, to, 'cm-md-heading', `cm-md-h${heading[2]}`);
            if (!lineTouched(state, from)) {
              for (const [index, headerMark] of marks.entries()) {
                if (index === 0 && headerMark.from === from) hide(from, withSpace(headerMark.to));
                else hide(state.sliceDoc(headerMark.from - 1, headerMark.from) === ' ' ? headerMark.from - 1 : headerMark.from, headerMark.to);
              }
            }
            return true;
          }
          const underline = marks.at(-1);
          if (underline === undefined) return true;
          // A lone `-` under a paragraph is usually a list being typed; do not
          // blow the paragraph up to a heading under the caret.
          if (underline.to - underline.from < 3 && lineTouched(state, underline.from)) return true;
          lineClass(from, state.doc.lineAt(underline.from).from - 1, 'cm-md-heading', `cm-md-h${heading[2]}`);
          if (!touches(state, from, to)) {
            lineClass(underline.from, underline.to, 'cm-md-setext-rule');
            hide(underline.from, underline.to);
          }
          return true;
        }
        const inlineClass = INLINE_CLASSES[name];
        if (name === 'Emphasis' || name === 'StrongEmphasis' || name === 'Strikethrough' || name === 'InlineCode') {
          mark(from, to, inlineClass!);
          if (!touches(state, from, to)) {
            const markName = name === 'InlineCode' ? 'CodeMark' : name === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark';
            for (const child of node.getChildren(markName)) hide(child.from, child.to);
          }
          return true;
        }
        if (name === 'Link') {
          if (guarded(state, options, from, to)) return false;
          const marks = node.getChildren('LinkMark');
          const open = marks[0];
          const close = marks[1];
          if (open === undefined || close === undefined) return true;
          if (node.getChild('URL') === null) {
            // `[TODO]` is just text unless the draft defines that reference.
            const label = node.getChild('LinkLabel');
            const key = label === null || label.to - label.from <= 2
              ? state.sliceDoc(open.from, close.to)
              : state.sliceDoc(label.from, label.to);
            definitions ??= referenceDefinitions(state, tree);
            if (!definitions.has(key.toLowerCase())) return true;
          }
          mark(open.to, close.from, 'cm-md-link');
          if (!touches(state, from, to)) {
            hide(open.from, open.to);
            hide(close.from, to);
          }
          return true;
        }
        if (name === 'Image') {
          if (guarded(state, options, from, to) || touches(state, from, to)) return false;
          const marks = node.getChildren('LinkMark');
          const alt = marks.length >= 2 ? state.sliceDoc(marks[0]!.to, marks[1]!.from).trim() : '';
          const url = node.getChild('URL');
          const file = url === null ? '' : state.sliceDoc(url.from, url.to).replace(/[?#].*$/, '').split(/[\\/]/).at(-1) ?? '';
          if (url !== null || node.getChild('LinkLabel') !== null) hide(from, to, new ImageWidget(alt || file));
          return false;
        }
        if (name === 'Autolink') {
          mark(from, to, 'cm-md-link');
          if (!touches(state, from, to)) for (const child of node.getChildren('LinkMark')) hide(child.from, child.to);
          return false;
        }
        if (name === 'URL') {
          const parent = node.parent?.name;
          if (parent !== 'Link' && parent !== 'Image' && parent !== 'Autolink' && parent !== 'LinkReference') mark(from, to, 'cm-md-link');
          return false;
        }
        if (name === 'LinkReference') {
          mark(from, to, 'cm-md-muted');
          return false;
        }
        if (name === 'Escape') {
          if (!touches(state, from, to)) hide(from, from + 1);
          return false;
        }
        if (name === 'QuoteMark') {
          if (lineTouched(state, from)) mark(from, to, 'cm-md-marker');
          else hide(from, withSpace(to));
          return false;
        }
        if (name === 'Blockquote') {
          let line = state.doc.lineAt(from);
          for (;;) {
            quoteDepth.set(line.from, (quoteDepth.get(line.from) ?? 0) + 1);
            if (line.to >= to || line.number === state.doc.lines) break;
            line = state.doc.line(line.number + 1);
          }
          return true;
        }
        if (name === 'ListMark') {
          const bullet = node.parent?.parent?.name === 'BulletList';
          if (!bullet || lineTouched(state, from)) mark(from, to, 'cm-md-marker');
          else if ((node.parent?.getChild('Task') ?? null) !== null) hide(from, withSpace(to));
          else hide(from, to, new GlyphWidget('cm-md-bullet', '•'));
          return false;
        }
        if (name === 'TaskMarker') {
          if (!lineTouched(state, from)) {
            const checked = /x/i.test(state.sliceDoc(from, to));
            const line = state.doc.lineAt(from);
            hide(from, to, new TaskWidget(checked, state.sliceDoc(to, line.to).trim()));
            if (checked) mark(to, line.to, 'cm-md-muted');
          }
          return false;
        }
        if (name === 'HorizontalRule') {
          if (!lineTouched(state, from)) hide(from, to, new GlyphWidget('cm-md-rule', ''));
          return false;
        }
        if (name === 'FencedCode' || name === 'CodeBlock') {
          lineClass(from, to, 'cm-md-codeblock');
          lineClass(from, from, 'cm-md-codeblock-first');
          lineClass(to, to, 'cm-md-codeblock-last');
          const marks = node.getChildren('CodeMark');
          // An unclosed fence keeps its source visible.
          if (name === 'FencedCode' && marks.length >= 2 && !touches(state, from, to)) {
            const info = node.getChild('CodeInfo');
            const openLine = state.doc.lineAt(from);
            hide(marks[0]!.from, openLine.to, new GlyphWidget('cm-md-fence', info === null ? '' : state.sliceDoc(info.from, info.to)));
            const closing = marks.at(-1)!;
            hide(closing.from, closing.to);
          }
          // Quote marks of a fence inside a blockquote still need hiding.
          return true;
        }
        if (name === 'HTMLBlock' || name === 'CommentBlock' || name === 'ProcessingInstructionBlock') {
          lineClass(from, to, 'cm-md-html');
          return false;
        }
        if (name === 'HTMLTag' || name === 'Comment' || name === 'ProcessingInstruction') {
          mark(from, to, 'cm-md-html');
          return false;
        }
        if (name === 'Table') {
          if (replaceableTable(state, options, from, to)) return false;
          lineClass(from, to, 'cm-md-table-source');
          return true;
        }
        return true;
      },
    });
  }

  for (const [from, depth] of quoteDepth) {
    ranges.push(Decoration.line({ class: 'cm-md-quote', attributes: { style: `--kiki-cm-md-quote-depth:${depth}` } }).range(from));
  }
  for (const [from, classes] of lineClasses) {
    ranges.push(Decoration.line({ class: [...classes].join(' ') }).range(from));
  }
  return Decoration.set(ranges, true);
}

function buildTables(state: EditorState, options: ComposerMarkdownOptions): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  syntaxTree(state).iterate({
    enter: (node) => {
      if (node.name === 'Table') {
        if (replaceableTable(state, options, node.from, node.to)) {
          ranges.push(Decoration.replace({ widget: new TableWidget(state.sliceDoc(node.from, node.to)), block: true }).range(node.from, node.to));
        }
        return false;
      }
      return node.name === 'Document';
    },
  });
  return ranges.length === 0 ? Decoration.none : Decoration.set(ranges);
}

function formatting(options: ComposerMarkdownOptions): Extension {
  const tables = StateField.define<DecorationSet>({
    create: (state) => buildTables(state, options),
    update: (value, transaction) => {
      if (options.isComposing()) return transaction.docChanged ? value.map(transaction.changes) : value;
      if (
        !transaction.docChanged && transaction.selection === undefined && transaction.effects.length === 0
        && syntaxTree(transaction.startState) === syntaxTree(transaction.state)
      ) return value;
      return buildTables(transaction.state, options);
    },
    provide: (field) => EditorView.decorations.from(field),
  });

  const inline = ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    /** While a drag selects, revealing marks would move the text under the pointer. */
    pointerDown = false;
    release: (() => void) | undefined;
    constructor(readonly view: EditorView) { this.decorations = buildInline(view, options); }
    update(update: ViewUpdate) {
      if (options.isComposing() || update.view.composing || this.pointerDown) {
        if (update.docChanged) this.decorations = this.decorations.map(update.changes);
        return;
      }
      if (
        update.docChanged || update.selectionSet || update.viewportChanged
        || update.transactions.some((transaction) => transaction.effects.length > 0)
        || syntaxTree(update.startState) !== syntaxTree(update.state)
      ) this.decorations = buildInline(update.view, options);
    }
    press() {
      // Also on the click that focuses the editor: marks reveal on release.
      this.release?.();
      this.pointerDown = true;
      const release = () => {
        this.release?.();
        this.pointerDown = false;
        this.view.dispatch({ effects: refreshMarkdown.of(null) });
      };
      this.release = () => {
        window.removeEventListener('mouseup', release, true);
        window.removeEventListener('dragend', release, true);
        this.release = undefined;
      };
      window.addEventListener('mouseup', release, true);
      window.addEventListener('dragend', release, true);
    }
    destroy() { this.release?.(); }
  }, {
    decorations: (plugin) => plugin.decorations,
    eventHandlers: {
      mousedown(event) {
        if (event.button === 0) this.press();
        return false;
      },
    },
  });

  return [tables, inline];
}

export function composerMarkdown(options: ComposerMarkdownOptions): Extension {
  return [
    composerLanguage.extension,
    focusField,
    EditorView.focusChangeEffect.of((_state, focusing) => setMarkdownFocus.of(focusing)),
    formatting(options),
    EditorView.editorAttributes.of({ 'data-composer-markdown': '' }),
  ];
}

// ---- newline ----

const continueMarkup = insertNewlineContinueMarkupCommand({ nonTightLists: false });
const EMPTY_QUOTE_LINE = /^(?:[ \t]{0,3}>[ \t]?)+[ \t]*$/;
const EMPTY_NUMBERED_TASK = /^([\s>]*\d+[.)][ \t]+)\[[ xX]\][ \t]*$/;
const NUMBERED_TASK = /^[\s>]*\d+[.)][ \t]+\[[ xX]\][ \t]/;

/** Fenced and indented code blocks. */
function insideCodeBlock(state: EditorState): boolean {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(state.selection.main.from, -1); node !== null; node = node.parent) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') return true;
  }
  return false;
}

function insideInlineCode(state: EditorState): boolean {
  const pos = state.selection.main.from;
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); node !== null; node = node.parent) {
    // Only between the backticks: right after a span the list carries on.
    if (node.name === 'InlineCode') return node.from < pos && pos < node.to;
  }
  return false;
}

/**
 * The stock continuation, computed against `state` without applying it. The
 * stock command does not carry a task box over to numbered items.
 */
function continuation(state: EditorState): Transaction | undefined {
  let next: Transaction | undefined;
  continueMarkup({ state, dispatch: (transaction) => { next = transaction; } });
  if (next === undefined) return undefined;
  const head = next.state.selection.main.head;
  const line = next.state.doc.lineAt(head);
  if (
    line.number === 1 || !/^[\s>]*\d+[.)][ \t]+$/.test(line.text)
    || !NUMBERED_TASK.test(next.state.doc.line(line.number - 1).text)
  ) return next;
  const box = next.state.changes({ from: head, insert: '[ ] ' });
  return state.update({ changes: next.changes.compose(box), selection: { anchor: head + 4 } });
}

/**
 * The newline the composer types when Enter is not a send or a menu pick: with
 * Markdown on, lists count up, quotes and indents carry over, a task starts
 * unchecked and an empty item steps out one level. Code stays literal. Each
 * newline is one change, so it is one undo step.
 */
export function composerNewline(view: EditorView): boolean {
  if (view.state.readOnly || view.state.facet(language) !== composerLanguage) return insertNewline(view);
  ensureSyntaxTree(view.state, view.state.selection.main.head, 50);
  // A break inside a code span is literal: no list marker, quote or indent.
  if (insideInlineCode(view.state)) return insertNewline(view);
  if (insideCodeBlock(view.state)) return insertNewlineKeepIndent(view);
  const selection = view.state.selection.main;
  const current = view.state.doc.lineAt(selection.head);
  let prepared: Transaction | undefined;
  if (selection.empty && selection.head === current.to) {
    // One Enter on an empty quoted line leaves the innermost quote.
    if (EMPTY_QUOTE_LINE.test(current.text)) {
      const from = current.from + current.text.lastIndexOf('>');
      view.dispatch({ changes: { from, to: current.to }, selection: { anchor: from }, userEvent: 'delete' });
      return true;
    }
    // The stock command reads `1. [ ] ` as an item with text; drop the empty
    // box first so it steps out like any other empty item.
    const emptyTask = EMPTY_NUMBERED_TASK.exec(current.text);
    if (emptyTask !== null) {
      const from = current.from + emptyTask[1]!.length;
      prepared = view.state.update({ changes: { from, to: current.to }, selection: { anchor: from } });
      ensureSyntaxTree(prepared.state, from, 50);
    }
  }
  const next = continuation(prepared?.state ?? view.state);
  if (next === undefined) {
    return /^[ \t]+\S/.test(current.text) ? insertNewlineKeepIndent(view) : insertNewline(view);
  }
  view.dispatch({
    changes: prepared === undefined ? next.changes : prepared.changes.compose(next.changes),
    selection: next.state.selection,
    scrollIntoView: true,
    userEvent: 'input',
  });
  return true;
}
