import { useEffect, useLayoutEffect, useMemo, useRef, useState, type UIEvent } from 'react';
// oxlint-disable-next-line import/default -- Vite generates the default constructor for ?worker&inline.
import ExcelWorker from './xlsx.worker?worker&inline';
import { MAX_XLSX_BYTES, type XlsxErrorCode } from './xlsxArchive';
import { dateCellWidth, type CellStyle } from './xlsxStyles';
import { cellKey, columnName, type SheetCell, type SheetData, type Workbook, type WorkerResponse } from './xlsxWorkbook';
import './excelPreview.css';

export type ExcelPreviewErrorCode = 'invalid' | 'encrypted' | 'limits' | 'render';

const previewErrorCodes: Record<XlsxErrorCode, ExcelPreviewErrorCode> = {
  invalid: 'invalid', encrypted: 'encrypted', limit: 'limits', unsupported: 'render', worker: 'render',
};

interface ExcelPreviewProps {
  bytes: ArrayBuffer;
  locale: 'zh' | 'en';
  zoomPercent: number;
  onReady: () => void;
  onError: (message: string, code: ExcelPreviewErrorCode) => void;
}

const labels = {
  zh: {
    loading: '正在读取工作簿…', sheets: '工作表', missing: '未计算', missingCount: (n: number) => `${n} 个公式未计算`,
    cache: '原文件缓存，可能已过期', cachedCount: (n: number) => `${n} 个公式显示原文件缓存，可能已过期`,
    conditional: '条件格式未还原', rangeCount: (n: number) => `查看全部 ${n} 个范围`,
    limited: '已达到预览上限，仅显示部分内容。', incomplete: '部分内容无法还原。', empty: '此工作表没有可显示的单元格。',
    hidden: '没有可见的行或列。', freeze: '当前预览无法保留部分冻结窗格。',
    formula: '公式', noFormulaSource: '原文件未单独保存此单元格的公式文本。', shared: '共享公式源',
    blank: '空白', emptyString: '空字符串', errorValue: '错误值', unavailable: '内容不可用', close: '关闭单元格详情',
    rawNumber: '数值格式未还原，显示原始数值', rawNumberCount: (n: number) => `${n} 个单元格显示原始数值`,
    unavailableParts: '工作簿中以下数据无法读取，已保留可读内容',
    parts: { sharedStrings: '共享文本', styles: '样式', theme: '主题' },
    errors: {
      invalid: '无法读取此 XLSX 文件，文件可能已损坏。', encrypted: '此文件已加密，或使用旧版 Excel 格式。',
      limit: '此文件超出预览上限。', unsupported: '此工作簿没有受支持的可见工作表。', worker: '无法启动 Excel 预览。',
    },
  },
  en: {
    loading: 'Reading workbook…', sheets: 'Worksheets', missing: 'Not calculated', missingCount: (n: number) => n === 1 ? '1 formula not calculated' : `${n} formulas not calculated`,
    cache: 'Saved result; may be out of date', cachedCount: (n: number) => n === 1 ? '1 formula shows a saved result, which may be out of date' : `${n} formulas show saved results, which may be out of date`,
    conditional: 'Conditional formatting not rendered', rangeCount: (n: number) => `Show all ${n} ranges`,
    limited: 'Preview limit reached. Only part of the content is shown.', incomplete: 'Some content could not be rendered.',
    empty: 'This sheet has no cells to display.', hidden: 'There are no visible rows or columns.', freeze: 'Some frozen panes could not be preserved in this view.',
    formula: 'Formula', noFormulaSource: 'This cell has no formula text of its own in the original file.', shared: 'Shared formula source',
    blank: 'Blank', emptyString: 'Empty string', errorValue: 'Error', unavailable: 'Content unavailable', close: 'Close cell details',
    rawNumber: 'Number format not rendered; showing the stored value', rawNumberCount: (n: number) => `Stored values shown in ${n} ${n === 1 ? 'cell' : 'cells'}`,
    unavailableParts: 'Some workbook data could not be loaded. Readable content is still shown',
    parts: { sharedStrings: 'shared text', styles: 'styles', theme: 'theme' },
    errors: {
      invalid: 'Could not read this XLSX file. It may be damaged.', encrypted: 'This file is encrypted or uses a legacy Excel format.',
      limit: 'This file exceeds the preview limits.', unsupported: 'This workbook has no supported visible worksheets.', worker: 'Could not start Excel preview.',
    },
  },
};

type Labels = typeof labels[ExcelPreviewProps['locale']];

export function ExcelPreview({ bytes, locale, zoomPercent, onReady, onError }: ExcelPreviewProps) {
  const text = labels[locale];
  const handlers = useRef({ onReady, onError, text });
  useLayoutEffect(() => {
    handlers.current = { onReady, onError, text };
  });
  const [result, setResult] = useState<{ source: ArrayBuffer; response: WorkerResponse }>();
  const response = result?.source === bytes ? result.response : undefined;

  useEffect(() => {
    let worker: Worker | undefined;
    let disposed = false;
    let timeout: number | undefined;
    const finish = (value: WorkerResponse) => {
      if (disposed) return;
      disposed = true;
      worker?.terminate();
      window.clearTimeout(timeout);
      setResult({ source: bytes, response: value });
    };
    if (bytes.byteLength > MAX_XLSX_BYTES) {
      finish({ error: 'limit' });
    } else {
      try {
        worker = new ExcelWorker();
        worker.onmessage = (event: MessageEvent<WorkerResponse>) => finish(event.data);
        worker.onerror = () => finish({ error: 'worker' });
        worker.onmessageerror = () => finish({ error: 'worker' });
        timeout = window.setTimeout(() => finish({ error: 'limit' }), 15_000);
        // The parent owns the original, including any download/reopen action.
        const copy = bytes.slice(0);
        worker.postMessage(copy, [copy]);
      } catch {
        finish({ error: 'worker' });
      }
    }
    return () => {
      if (!disposed) {
        disposed = true;
        worker?.terminate();
        window.clearTimeout(timeout);
      }
    };
  }, [bytes]);

  useEffect(() => {
    if (!response) return;
    const active = handlers.current;
    if ('workbook' in response) active.onReady();
    else active.onError(active.text.errors[response.error], previewErrorCodes[response.error]);
  }, [response]);

  if (!response) return <div className="xlsx-state" role="status">{text.loading}</div>;
  if ('error' in response) return <ExcelError message={text.errors[response.error]} />;
  return <WorkbookView workbook={response.workbook} labels={text} zoomPercent={zoomPercent} />;
}

function ExcelError({ message }: { message: string }) {
  return <div className="xlsx-state" role="alert">{message}</div>;
}

function WorkbookView({ workbook, labels, zoomPercent }: { workbook: Workbook; labels: Labels; zoomPercent: number }) {
  const [active, setActive] = useState(0);
  const sheet = workbook.sheets[active] ?? workbook.sheets[0]!;
  return (
    <div className="xlsx-preview">
      {workbook.limited && <div className="xlsx-note" role="status">{labels.limited}</div>}
      {workbook.unavailableParts.length > 0 && (
        <div className="xlsx-note xlsx-warning" role="status">{labels.unavailableParts}: {workbook.unavailableParts.map((part) => labels.parts[part]).join(', ')}</div>
      )}
      {'data' in sheet ? (
        <SheetView key={active} name={sheet.name} data={sheet.data} styles={workbook.styles} labels={labels} zoomPercent={zoomPercent} />
      ) : <ExcelError message={labels.errors[sheet.error]} />}
      <div className="xlsx-sheets" role="group" aria-label={labels.sheets}>
        {workbook.sheets.map((entry, i) => (
          <button key={i} type="button" aria-pressed={i === active} onClick={() => setActive(i)}>{entry.name}</button>
        ))}
      </div>
    </div>
  );
}

interface Axis {
  offsets: number[];
  visible: number[];
}

function axis(count: number, sizes: Map<number, number>, fallback: number, zoom: number, minimum: number): Axis {
  const offsets = [0];
  const visible: number[] = [];
  let total = 0;
  for (let index = 0; index < count; index++) {
    const base = sizes.get(index) ?? fallback;
    if (base > 0) {
      total += Math.max(minimum, base * zoom);
      visible.push(index);
    }
    offsets.push(total);
  }
  return { offsets, visible };
}

function visibleWindow({ visible, offsets }: Axis, start: number, end: number, frozen: number): number[] {
  // Search the compact visible-index list so thousands of hidden rows don't
  // have to be walked on every scroll event.
  let lo = 0;
  let hi = visible.length;
  while (lo < hi) {
    const middle = (lo + hi) >>> 1;
    if (offsets[visible[middle]! + 1]! <= start) lo = middle + 1;
    else hi = middle;
  }
  const indexes: number[] = [];
  for (const index of visible) {
    if (index >= frozen) break;
    indexes.push(index);
  }
  for (let i = lo; i < visible.length; i++) {
    const index = visible[i]!;
    if (offsets[index]! >= end) break;
    if (index >= frozen) indexes.push(index);
  }
  return indexes;
}

interface SheetViewProps {
  name: string;
  data: SheetData;
  styles: CellStyle[];
  labels: Labels;
  zoomPercent: number;
}

function SheetView({ name, data, styles, labels, zoomPercent }: SheetViewProps) {
  const [selected, setSelected] = useState<{ address: string; cell: SheetCell }>();
  const [viewport, setViewport] = useState({ width: 0, height: 0, x: 0, y: 0 });
  const scroll = useRef<HTMLDivElement>(null);
  const zoom = Number.isFinite(zoomPercent) ? Math.min(4, Math.max(0.25, zoomPercent / 100)) : 1;
  const rowHeader = Math.max(36, 45 * zoom);
  const colHeader = Math.max(22, 25 * zoom);
  const rows = useMemo(() => axis(data.rowCount, data.rowSizes, data.defaultRowHeight, zoom, 14), [data, zoom]);
  const cols = useMemo(() => axis(data.colCount, data.colSizes, data.defaultColWidth, zoom, 23), [data, zoom]);

  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const resize = () => setViewport({ width: el.clientWidth, height: el.clientHeight, x: el.scrollLeft, y: el.scrollTop });
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  function onScroll(event: UIEvent<HTMLDivElement>) {
    const { scrollLeft: x, scrollTop: y } = event.currentTarget;
    setViewport((old) => old.x === x && old.y === y ? old : { ...old, x, y });
  }

  const maxFrozenRows = Math.min(data.frozenRows, data.rowCount);
  const maxFrozenCols = Math.min(data.frozenCols, data.colCount);
  const frozenRows = rows.offsets[maxFrozenRows]! <= (viewport.height - colHeader) * 0.68 &&
    !data.merges.some(({ row, endRow }) => row < maxFrozenRows && endRow >= maxFrozenRows) ? maxFrozenRows : 0;
  const frozenCols = cols.offsets[maxFrozenCols]! <= (viewport.width - rowHeader) * 0.72 &&
    !data.merges.some(({ col, endCol }) => col < maxFrozenCols && endCol >= maxFrozenCols) ? maxFrozenCols : 0;
  const visibleRows = visibleWindow(rows, Math.max(0, viewport.y - 60), viewport.y + viewport.height + 60, frozenRows);
  const visibleCols = visibleWindow(cols, Math.max(0, viewport.x - 80), viewport.x + viewport.width + 80, frozenCols);
  const frozenClipped = viewport.width > 0 && (maxFrozenRows !== frozenRows || maxFrozenCols !== frozenCols);

  function paintCell(row: number, col: number, endRow = row, endCol = col) {
    const address = `${columnName(col)}${row + 1}`;
    const cell = data.cells.get(cellKey(row, col));
    const style = styles[cell?.style ?? data.rowStyles.get(row) ?? data.colStyles.get(col) ?? 0];
    const fixedX = col < frozenCols;
    const fixedY = row < frozenRows;
    const content = cell?.formula?.status === 'missing' ? labels.missing : cell?.kind === 'unavailable' ? labels.unavailable : cell?.value ||
      (cell?.formula?.status === 'cached' && cell.kind === 'text' ? labels.emptyString : '');
    const formulaHint = cell?.formula?.status === 'cached' ? labels.cache : cell?.formula ? labels.missing : '';
    const hint = [formulaHint, cell?.rawNumber && labels.rawNumber].filter(Boolean).join(' · ');
    const choose = cell && (cell.formula || cell.value) ? () => setSelected({ address, cell }) : undefined;
    const width = cols.offsets[endCol + 1]! - cols.offsets[col]!;
    const approximateTextWidth = cell?.kind === 'date' ? dateCellWidth(content, style, zoom) : Math.min(content.length, 100) * Math.max(5, 9 * zoom);
    let textWidth = width;
    // Like Excel, let left-aligned text use vacant cells within its pane.
    // Never cover another value, explicit formatting, or a merged region.
    if (row === endRow && col === endCol && cell?.kind === 'text' && !cell.formula && !style?.wrap &&
        (!style?.css.textAlign || style.css.textAlign === 'left') && !style?.css.backgroundColor && approximateTextWidth > width) {
      for (let next = col + 1; next < Math.min(data.colCount, col + 8) && (next < frozenCols) === fixedX; next++) {
        if (data.cells.has(cellKey(row, next)) || data.rowStyles.has(row) || data.colStyles.has(next) ||
            visibleMerges.some((m) => row >= m.row && row <= m.endRow && next >= m.col && next <= m.endCol)) break;
        textWidth = cols.offsets[next + 1]! - cols.offsets[col]!;
        if (textWidth >= approximateTextWidth) break;
      }
    }
    const spills = textWidth > width;
    const inspectButton = Boolean(cell?.formula || cell?.rawNumber || (choose && approximateTextWidth > textWidth));
    return (
      <div
        key={address} role="cell" aria-colindex={col + 2}
        aria-colspan={endCol > col ? endCol - col + 1 : undefined} aria-rowspan={endRow > row ? endRow - row + 1 : undefined}
        data-xlsx-cell={address} data-kind={cell?.kind} data-formula={cell?.formula?.status} data-raw-number={cell?.rawNumber}
        className="xlsx-cell" data-wrap={style?.wrap || undefined} data-selected={selected?.address === address || undefined}
        data-filled={Boolean(style?.css.backgroundColor) || undefined} data-spill={spills || undefined}
        data-inspectable={Boolean(choose) || undefined}
        data-fixed-x={fixedX && endCol === frozenCols - 1 || undefined} data-fixed-y={fixedY && endRow === frozenRows - 1 || undefined}
        style={{
          ...style?.css,
          textAlign: style?.css.textAlign ?? (cell?.kind === 'number' || cell?.kind === 'date' ? 'right' : cell?.kind === 'boolean' ? 'center' : 'left'),
          zIndex: 1 + (fixedX ? 2 : 0) + (fixedY ? 4 : 0) + (spills ? 1 : 0),
          left: rowHeader + cols.offsets[col]! + (fixedX ? viewport.x : 0),
          top: colHeader + rows.offsets[row]! + (fixedY ? viewport.y : 0),
          width, height: rows.offsets[endRow + 1]! - rows.offsets[row]!,
        }}
        onClick={inspectButton ? undefined : choose}
        title={cell?.formula ? undefined : cell?.value.slice(0, 1024)}
      >
        {inspectButton ? (
          <button type="button" className="xlsx-inspect" style={spills ? { width: textWidth } : undefined}
            title={hint ? [address, hint, cell?.formula && labels.formula].filter(Boolean).join(' · ') : undefined}
            aria-label={[`${address}: ${content.slice(0, 120)}`, hint, cell?.formula && labels.formula].filter(Boolean).join('. ')} onClick={choose}>
            <span className="xlsx-content">{content.slice(0, 1024)}</span>
          </button>
        ) : <span className="xlsx-content" style={spills ? { width: textWidth } : undefined}>{content.slice(0, 1024)}</span>}
      </div>
    );
  }

  const conditional = data.conditionalRanges;
  const visibleMerges = data.merges.filter((m) =>
    m.endRow >= (visibleRows[0] ?? 0) && m.row <= (visibleRows.at(-1) ?? 0) &&
    visibleCols.some((col) => m.col <= col && m.endCol >= col));
  return (
    <>
      <div className="xlsx-notices">
        {data.missing > 0 || data.cached > 0 ? (
          <div className="xlsx-note">
            {[data.missing > 0 ? labels.missingCount(data.missing) : '', data.cached > 0 ? labels.cachedCount(data.cached) : ''].filter(Boolean).join(' · ')}
          </div>
        ) : null}
        {conditional.length > 0 && (
          <div className="xlsx-note xlsx-warning">
            {labels.conditional}: <span className="xlsx-reference">{conditional.slice(0, 4).join(', ')}</span>
            {conditional.length > 4 && <details><summary>{labels.rangeCount(conditional.length)}</summary><span className="xlsx-reference">{conditional.join(', ')}</span></details>}
          </div>
        )}
        {data.rawNumbers.count > 0 && (
          <div className="xlsx-note xlsx-warning">
            {labels.rawNumberCount(data.rawNumbers.count)}: <span className="xlsx-reference">{data.rawNumbers.examples.join(', ')}{data.rawNumbers.count > data.rawNumbers.examples.length ? ' …' : ''}</span>
          </div>
        )}
        {data.limited && <div className="xlsx-note xlsx-warning">{labels.limited}</div>}
        {data.incomplete && <div className="xlsx-note xlsx-warning">{labels.incomplete}</div>}
        {frozenClipped && <div className="xlsx-note">{labels.freeze}</div>}
      </div>
      {selected && <CellDetails address={selected.address} cell={selected.cell} labels={labels} close={() => setSelected(undefined)} />}
      {!data.rowCount || !data.colCount ? <div className="xlsx-state">{labels.empty}</div>
        : rows.visible.length === 0 || cols.visible.length === 0 ? <div className="xlsx-state">{labels.hidden}</div> : (
          <div className="xlsx-scroll" role="region" aria-label={name} tabIndex={0} ref={scroll} onScroll={onScroll}>
            <div
              className="xlsx-table" role="table" aria-label={name} aria-rowcount={data.rowCount + 1} aria-colcount={data.colCount + 1}
              data-grid-lines={data.gridLines} style={{
                width: rowHeader + cols.offsets.at(-1)!, height: colHeader + rows.offsets.at(-1)!,
                fontSize: Math.max(8, 13 * zoom),
              }}
            >
              <div role="row" aria-rowindex={1}>
                <div className="xlsx-axis xlsx-corner" role="columnheader" aria-label={labels.sheets}
                  style={{ left: viewport.x, top: viewport.y, width: rowHeader, height: colHeader }} />
                {visibleCols.map((col) => (
                  <div key={col} className="xlsx-axis xlsx-column" role="columnheader" aria-colindex={col + 2}
                    data-frozen={col < frozenCols || undefined}
                    style={{ left: rowHeader + cols.offsets[col]! + (col < frozenCols ? viewport.x : 0), top: viewport.y,
                      width: cols.offsets[col + 1]! - cols.offsets[col]!, height: colHeader }}>
                    {columnName(col)}
                  </div>
                ))}
              </div>
              {visibleRows.map((row) => {
                const merges = visibleMerges.filter((m) => m.row <= row && m.endRow >= row);
                const anchors = merges.filter((m) => row === visibleRows.find((r) => m.row <= r && m.endRow >= r));
                return (
                  <div role="row" aria-rowindex={row + 2} key={row}>
                    <div className="xlsx-axis xlsx-row" role="rowheader" aria-colindex={1} data-frozen={row < frozenRows || undefined}
                      style={{ left: viewport.x, top: colHeader + rows.offsets[row]! + (row < frozenRows ? viewport.y : 0),
                        width: rowHeader, height: rows.offsets[row + 1]! - rows.offsets[row]! }}>
                      {row + 1}
                    </div>
                    {visibleCols.map((col) => merges.some((merge) => col >= merge.col && col <= merge.endCol) ? null : paintCell(row, col))}
                    {anchors.map((merge) => paintCell(merge.row, merge.col, merge.endRow, merge.endCol))}
                  </div>
                );
              })}
            </div>
          </div>
        )}
    </>
  );
}

function CellDetails({ address, cell, labels, close }: { address: string; cell: SheetCell; labels: Labels; close: () => void }) {
  const shown = cell.formula?.status === 'missing' ? labels.missing : cell.kind === 'unavailable' ? labels.unavailable :
    cell.kind === 'error' ? `${labels.errorValue}: ${cell.value}` : cell.value || (cell.kind === 'text' ? labels.emptyString : labels.blank);
  return (
    <div className="xlsx-detail" role="region" aria-label={address}>
      <div className="xlsx-reference xlsx-detail-address">{address}</div>
      <div className="xlsx-detail-text">
        <div>{shown}</div>
        {cell.rawNumber && <div className="xlsx-detail-hint">{labels.rawNumber}</div>}
        {cell.formula && (
          <>
            {cell.formula.status === 'cached' && <div className="xlsx-detail-hint">{labels.cache}</div>}
            <div className="xlsx-reference">
              {cell.formula.sharedFrom ? `${labels.shared} ${cell.formula.sharedFrom}` : labels.formula}: {cell.formula.source ? `=${cell.formula.source}` : labels.noFormulaSource}
            </div>
          </>
        )}
      </div>
      <button type="button" className="xlsx-close" aria-label={labels.close} onClick={close}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><path d="m4 4 8 8m0-8-8 8" fill="none" stroke="currentColor" strokeLinecap="round" /></svg>
      </button>
    </div>
  );
}
