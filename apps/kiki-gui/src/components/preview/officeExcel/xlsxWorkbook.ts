import { XlsxError, xlsxArchive, type XlsxErrorCode } from './xlsxArchive';
import { child, children, officeText, parseXml, richText, type XmlNode } from './xlsxXml';
import { dateCellWidth, formatNumber, parseStyles, type CellStyle } from './xlsxStyles';

export const MAX_ROWS = 20_000;
export const MAX_COLS = 512;
const MAX_SHEETS = 64;
const MAX_CELLS = 75_000;
const MAX_DISPLAY_TEXT = 10 * 1024 * 1024;
const MAX_MERGES = 1024;
const ROW_DEFAULT = 20;
const COL_DEFAULT = 69;

export interface SheetCell {
  value: string;
  kind: 'blank' | 'text' | 'number' | 'date' | 'boolean' | 'error' | 'unavailable';
  style: number | undefined;
  rawNumber?: true;
  formula?: { source: string; status: 'missing' | 'cached'; sharedFrom?: string };
}

export interface Merge {
  row: number;
  col: number;
  endRow: number;
  endCol: number;
}

export interface SheetData {
  rowCount: number;
  colCount: number;
  rowSizes: Map<number, number>;
  colSizes: Map<number, number>;
  rowStyles: Map<number, number>;
  colStyles: Map<number, number>;
  defaultRowHeight: number;
  defaultColWidth: number;
  cells: Map<number, SheetCell>;
  merges: Merge[];
  frozenRows: number;
  frozenCols: number;
  conditionalRanges: string[];
  rawNumbers: { count: number; examples: string[] };
  missing: number;
  cached: number;
  limited: boolean;
  incomplete: boolean;
  gridLines: boolean;
}

export type Sheet = { name: string; data: SheetData } | { name: string; error: XlsxErrorCode };
export type WorkbookPart = 'sharedStrings' | 'styles' | 'theme';
export interface Workbook {
  sheets: Sheet[];
  styles: CellStyle[];
  unavailableParts: WorkbookPart[];
  limited: boolean;
}

export type WorkerResponse = { workbook: Workbook } | { error: XlsxErrorCode };

export function cellKey(row: number, col: number): number {
  return row * MAX_COLS + col;
}

export function columnName(col: number): string {
  let text = '';
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26)) text = String.fromCodePoint(65 + (n - 1) % 26) + text;
  return text;
}

function cellAddress(reference: string): [number, number] | undefined {
  const match = /^\$?([A-Z]{1,3})\$?([1-9][0-9]{0,6})$/i.exec(reference);
  if (!match) return undefined;
  let col = 0;
  for (const letter of match[1]!.toUpperCase()) col = col * 26 + letter.codePointAt(0)! - 64;
  const row = Number(match[2]);
  return row <= 1_048_576 && col <= 16_384 ? [row - 1, col - 1] : undefined;
}

function coordinateRange(reference: string): Merge | undefined {
  const refs = reference.split(':');
  if (refs.length > 2) return undefined;
  const first = cellAddress(refs[0]!);
  const last = cellAddress(refs[1] ?? refs[0]!);
  if (!first || !last || first[0] > last[0] || first[1] > last[1]) return undefined;
  return { row: first[0], col: first[1], endRow: last[0], endCol: last[1] };
}

function int(value: string | undefined): number | undefined {
  if (!value || !/^\d{1,8}$/.test(value)) return undefined;
  return Number(value);
}

function yes(value: string | undefined): boolean {
  return value === '1' || value === 'true';
}

function rowHeight(value: string | undefined, fallback: number): number {
  const points = Number(value);
  return Number.isFinite(points) && points > 0 ? Math.min(550, Math.max(12, points * 4 / 3)) : fallback;
}

function colWidth(value: string | undefined, fallback: number): number {
  const chars = Number(value);
  return chars === 0 ? 0 : Number.isFinite(chars) && chars > 0 ? Math.min(1800, Math.max(12, Math.floor(chars * 7 + 5))) : fallback;
}

function partPath(source: string, target: string): string | undefined {
  if (!target || /[\\?#:\s]/.test(target)) return undefined;
  const parts = target.startsWith('/') ? [] : source.split('/').slice(0, -1);
  for (const segment of target.replace(/^\//, '').split('/')) {
    let part: string;
    try { part = decodeURIComponent(segment); } catch { return undefined; }
    if (part === '..') {
      if (parts.length === 0) return undefined;
      parts.pop();
    } else if (part !== '.') {
      if (!part || /[/\\\u0000-\u001F]/.test(part)) return undefined;
      parts.push(part);
    }
  }
  return parts.join('/');
}

function relationshipPath(source: string): string {
  const slash = source.lastIndexOf('/') + 1;
  return `${source.slice(0, slash)}_rels/${source.slice(slash)}.rels`;
}

interface Relationship { type: string; path: string }
function relationships(root: XmlNode, source: string): Map<string, Relationship> {
  const result = new Map<string, Relationship>();
  for (const rel of children(root, 'Relationship')) {
    if (rel.attrs['TargetMode'] === 'External') continue;
    const id = rel.attrs['Id'];
    const type = rel.attrs['Type']?.split('/').at(-1);
    const target = rel.attrs['Target'];
    if (!id || !type || !target) continue;
    const path = partPath(source, target);
    if (path) result.set(id, { path, type });
  }
  return result;
}

function worksheet(root: XmlNode, styles: CellStyle[], stylesUnavailable: boolean, strings: string[], date1904: boolean, budget: { cells: number; text: number }): SheetData {
  const format = child(root, 'sheetFormatPr');
  const view = child(child(root, 'sheetViews'), 'sheetView');
  const pane = child(view, 'pane');
  const freeze = pane?.attrs['state'] === 'frozen' || pane?.attrs['state'] === 'frozenSplit';
  const frozenRows = freeze ? int(pane?.attrs['ySplit']) ?? 0 : 0;
  const frozenCols = freeze ? int(pane?.attrs['xSplit']) ?? 0 : 0;
  const sheet: SheetData = {
    rowCount: 0, colCount: 0, rowSizes: new Map(), colSizes: new Map(), rowStyles: new Map(), colStyles: new Map(),
    defaultRowHeight: rowHeight(format?.attrs['defaultRowHeight'], ROW_DEFAULT),
    defaultColWidth: colWidth(format?.attrs['defaultColWidth'], COL_DEFAULT),
    cells: new Map(), merges: [], frozenRows, frozenCols,
    conditionalRanges: [], rawNumbers: { count: 0, examples: [] }, missing: 0, cached: 0, limited: false,
    incomplete: root.children.some(({ name }) => ['drawing', 'legacyDrawing', 'legacyDrawingHF', 'pivotTableParts', 'tableParts', 'oleObjects', 'controls'].includes(name)),
    gridLines: view?.attrs['showGridLines'] !== '0' && view?.attrs['showGridLines'] !== 'false',
  };

  const columnRecords = children(child(root, 'cols'), 'col');
  if (columnRecords.length > 1024) sheet.limited = true;
  for (const col of columnRecords.slice(0, 1024)) {
    const min = (int(col.attrs['min']) ?? 0) - 1;
    const max = (int(col.attrs['max']) ?? 0) - 1;
    if (min < 0 || max < min) continue;
    const width = yes(col.attrs['hidden']) ? 0 : colWidth(col.attrs['width'], sheet.defaultColWidth);
    const style = int(col.attrs['style']);
    for (let n = min; n <= Math.min(max, MAX_COLS - 1); n++) {
      sheet.colSizes.set(n, width);
      if (style !== undefined) sheet.colStyles.set(n, style);
    }
  }

  const dateWidths = new Map<number, number>();
  const shared = new Map<string, { source: string; address: string }>();
  const followers: { formula: NonNullable<SheetCell['formula']>; index: string }[] = [];
  let rowIndex = -1;
  let remaining = Math.min(budget.cells, 30_000);
  rows: for (const rowNode of children(child(root, 'sheetData'), 'row')) {
    rowIndex = (int(rowNode.attrs['r']) ?? rowIndex + 2) - 1;
    if (rowIndex < 0) continue;
    if (rowIndex < MAX_ROWS) {
      const size = yes(rowNode.attrs['hidden']) ? 0 : rowHeight(rowNode.attrs['ht'], sheet.defaultRowHeight);
      if (size !== sheet.defaultRowHeight) sheet.rowSizes.set(rowIndex, size);
      const style = int(rowNode.attrs['s']);
      if (style !== undefined) sheet.rowStyles.set(rowIndex, style);
    }
    let nextCol = 0;
    for (const cell of children(rowNode, 'c')) {
      const ref = cell.attrs['r'];
      const coords = ref ? cellAddress(ref) : [rowIndex, nextCol] as const;
      if (!coords) { sheet.incomplete = true; continue; }
      const [row, col] = coords;
      nextCol = col + 1;
      if (row >= MAX_ROWS || col >= MAX_COLS) { sheet.limited = true; continue; }
      if (--remaining < 0) { sheet.limited = true; break rows; }
      const style = int(cell.attrs['s']);
      const styleId = style ?? sheet.rowStyles.get(row) ?? sheet.colStyles.get(col) ?? 0;
      const effectiveStyle = styles[styleId];
      const type = cell.attrs['t'];
      const f = child(cell, 'f');
      const v = child(cell, 'v');
      const raw = v?.text ?? '';
      const inline = type === 'inlineStr' ? child(cell, 'is') : undefined;
      const hasValue = !!inline || !!v && (type === 'str' || raw.trim() !== '');
      let value = '';
      let kind: SheetCell['kind'] = 'blank';
      let rawNumber = false;
      if (hasValue) {
        if (type === 'inlineStr') { value = richText(inline); kind = 'text'; }
        else if (type === 's') {
          const entry = strings[int(raw.trim()) ?? -1];
          if (entry === undefined) {
            sheet.incomplete = true;
            kind = 'unavailable';
          } else { value = entry; kind = 'text'; }
        } else if (type === 'b') { value = raw.trim() === '1' ? 'TRUE' : raw.trim() === '0' ? 'FALSE' : raw; kind = 'boolean'; }
        else if (type === 'e') { value = raw; kind = 'error'; }
        else if (type === 'd') { value = raw.trim(); kind = 'date'; }
        else if (type === 'n' || type === undefined) {
          const stored = raw.trim();
          const formatted = stylesUnavailable || effectiveStyle?.unsupportedFormat || (styleId !== 0 && !effectiveStyle)
            ? { raw: stored } : formatNumber(stored, effectiveStyle?.format, date1904);
          if (typeof formatted === 'string') { value = formatted; kind = 'number'; }
          else if ('date' in formatted) { value = formatted.date; kind = 'date'; }
          else { value = formatted.raw; kind = 'number'; rawNumber = true; }
        } else { value = type === 'str' ? officeText(raw) : raw; kind = 'text'; }
      }
      if (!hasValue && !f && style === undefined) continue;
      const result: SheetCell = { value: value.slice(0, 32767), kind, style };
      const source = f?.text.slice(0, 32767);
      budget.text -= result.value.length + (source?.length ?? 0);
      if (budget.text < 0) { sheet.limited = true; break rows; }
      budget.cells--;
      if (rawNumber) {
        result.rawNumber = true;
        sheet.rawNumbers.count++;
        if (sheet.rawNumbers.examples.length < 8) sheet.rawNumbers.examples.push(`${columnName(col)}${row + 1}`);
      }
      if (kind === 'date' && col >= frozenCols && sheet.colSizes.get(col) !== 0 && sheet.rowSizes.get(row) !== 0) {
        const minimum = Math.min(160, dateCellWidth(value, effectiveStyle));
        if (minimum > (dateWidths.get(col) ?? sheet.colSizes.get(col) ?? sheet.defaultColWidth)) dateWidths.set(col, minimum);
      }
      if (f) {
        const status = hasValue ? 'cached' : 'missing';
        if (status === 'cached') sheet.cached++;
        else sheet.missing++;
        const formula = result.formula = { source: source!, status };
        const si = f.attrs['t'] === 'shared' ? f.attrs['si'] : undefined;
        if (si !== undefined) {
          if (source) shared.set(si, { source, address: `${columnName(col)}${row + 1}` });
          else followers.push({ formula, index: si });
        }
      }
      sheet.cells.set(cellKey(row, col), result);
      sheet.rowCount = Math.max(sheet.rowCount, row + 1);
      sheet.colCount = Math.max(sheet.colCount, col + 1);
    }
  }
  for (const { formula, index } of followers) {
    const master = shared.get(index);
    if (!master) continue;
    // Borrowing the source is informational only; don't derive a formula or a result.
    budget.text -= master.source.length;
    if (budget.text < 0) { sheet.limited = true; break; }
    formula.source = master.source;
    formula.sharedFrom = master.address;
  }

  for (const item of children(child(root, 'mergeCells'), 'mergeCell')) {
    const range = coordinateRange(item.attrs['ref'] ?? '');
    if (!range) continue;
    if (range.endRow >= MAX_ROWS || range.endCol >= MAX_COLS || sheet.merges.length >= MAX_MERGES) {
      sheet.limited = true;
      continue;
    }
    if (sheet.merges.some((other) => range.row <= other.endRow && range.endRow >= other.row && range.col <= other.endCol && range.endCol >= other.col)) {
      sheet.incomplete = true;
      continue;
    }
    sheet.merges.push(range);
    sheet.rowCount = Math.max(sheet.rowCount, range.endRow + 1);
    sheet.colCount = Math.max(sheet.colCount, range.endCol + 1);
  }

  // Keep the source sizing for columns participating in any merge. Frozen
  // and hidden columns never enter dateWidths, so pane geometry is unchanged.
  for (const [col, width] of dateWidths) {
    if (!sheet.merges.some((merge) => merge.col <= col && merge.endCol >= col)) sheet.colSizes.set(col, width);
  }

  const conditional = new Set<string>();
  const todo = [root];
  while (todo.length > 0) {
    const node = todo.pop()!;
    if (node.name === 'conditionalFormatting') {
      const refs = (node.attrs['sqref'] ?? child(node, 'sqref')?.text ?? '').trim().split(/\s+/);
      for (const ref of refs) {
        if (!coordinateRange(ref)) continue;
        if (conditional.size >= 4096) { sheet.limited = true; break; }
        conditional.add(ref);
      }
    }
    // Standard rules are direct worksheet children; x14 rules are in extLst.
    if (node === root || node.name === 'extLst' || node.name === 'ext' || node.name === 'conditionalFormattings') {
      for (const item of node.children) if (item.name !== 'sheetData') todo.push(item);
    }
  }
  sheet.conditionalRanges = [...conditional];
  return sheet;
}

export function parseWorkbook(bytes: ArrayBuffer): Workbook {
  const archive = xlsxArchive(bytes);
  function read(path: string, name: string): XmlNode {
    const document = archive(path);
    if (document === undefined) throw new XlsxError('invalid');
    const node = parseXml(document);
    if (node.name !== name) throw new XlsxError('invalid');
    return node;
  }
  const rootRels = relationships(read('_rels/.rels', 'Relationships'), '');
  const path = [...rootRels.values()].find((rel) => rel.type === 'officeDocument')?.path;
  if (!path) throw new XlsxError('invalid');
  const root = read(path, 'workbook');
  const rels = relationships(read(relationshipPath(path), 'Relationships'), path);
  const getPart = (type: string) => [...rels.values()].find((rel) => rel.type === type)?.path;
  const unavailableParts: WorkbookPart[] = [];
  function optionalPart(type: WorkbookPart, name: string): XmlNode | undefined {
    const path = getPart(type);
    if (!path) return undefined;
    try { return read(path, name); }
    catch { unavailableParts.push(type); return undefined; }
  }
  const strings = children(optionalPart('sharedStrings', 'sst'), 'si').map(richText);
  const stylePart = optionalPart('styles', 'styleSheet');
  const themePart = optionalPart('theme', 'theme');
  const styles = parseStyles(stylePart, themePart, unavailableParts.includes('theme'));
  const stylesUnavailable = unavailableParts.includes('styles');
  const date1904 = yes(child(root, 'workbookPr')?.attrs['date1904']);
  const sheetNodes = children(child(root, 'sheets'), 'sheet').filter((node) => node.attrs['state'] !== 'hidden' && node.attrs['state'] !== 'veryHidden');
  if (sheetNodes.length === 0) throw new XlsxError('unsupported');
  const budget = { cells: MAX_CELLS, text: MAX_DISPLAY_TEXT };
  const sheets = sheetNodes.slice(0, MAX_SHEETS).map((node, i): Sheet => {
    const name = (node.attrs['name'] ?? `Sheet ${i + 1}`).slice(0, 128);
    const id = Object.entries(node.attrs).find(([key]) => key.endsWith(':id'))?.[1];
    const rel = id ? rels.get(id) : undefined;
    if (!rel || rel.type !== 'worksheet') return { name, error: 'unsupported' };
    try {
      return { name, data: worksheet(read(rel.path, 'worksheet'), styles, stylesUnavailable, strings, date1904, budget) };
    } catch (error) {
      return { name, error: error instanceof XlsxError ? error.code : 'invalid' };
    }
  });
  if (sheets.every((sheet) => 'error' in sheet)) throw new XlsxError((sheets[0] as { error: XlsxErrorCode }).error);
  return { sheets, styles, unavailableParts, limited: sheetNodes.length > MAX_SHEETS };
}
