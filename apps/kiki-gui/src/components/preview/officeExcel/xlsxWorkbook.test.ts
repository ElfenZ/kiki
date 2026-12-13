import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { cellKey, parseWorkbook } from './xlsxWorkbook';
import { formatNumber } from './xlsxStyles';

const sheet = (xml: string) => `<worksheet>${xml}</worksheet>`;

function fixture(first: string, second = sheet('<sheetData/>'), overrides: Record<string, string> = {}): ArrayBuffer {
  const parts = {
    '_rels/.rels': '<Relationships><Relationship Id="r1" Type="o/officeDocument" Target="custom/book.xml"/></Relationships>',
    'custom/book.xml': '<workbook xmlns:p="urn:test"><sheets><sheet name="Plan" p:id="r1"/><sheet name="Holidays" p:id="r2"/><sheet name="Hidden" state="veryHidden" p:id="r3"/></sheets></workbook>',
    'custom/_rels/book.xml.rels': `<Relationships>
      <Relationship Id="r1" Type="o/worksheet" Target="../xl/s.xml"/>
      <Relationship Id="r2" Type="o/worksheet" Target="/xl/s2.xml"/>
      <Relationship Id="r3" Type="o/worksheet" Target="https://example.test/sheet.xml" TargetMode="External"/>
      <Relationship Id="shared" Type="o/sharedStrings" Target="/xl/shared.xml"/>
      <Relationship Id="style" Type="o/styles" Target="/xl/styles.xml"/>
      ${overrides['xl/theme.xml'] ? '<Relationship Id="theme" Type="o/theme" Target="/xl/theme.xml"/>' : ''}
    </Relationships>`,
    'xl/s.xml': first,
    'xl/s2.xml': second,
    'xl/shared.xml': '<sst><si><r><t>&lt;script&gt;</t></r><r><t>safe &amp; plain</t></r></si></sst>',
    'xl/styles.xml': '<styleSheet><cellXfs><xf/><xf numFmtId="14"/><xf numFmtId="10"/></cellXfs></styleSheet>',
  };
  return zipSync(Object.fromEntries(Object.entries({ ...parts, ...overrides }).map(([path, xml]) => [path, strToU8(xml)]))).buffer as ArrayBuffer;
}

describe('read-only XLSX preview', () => {
  it('distinguishes saved and missing formula results, zero, blank and error; treats cell text as data', () => {
    const workbook = parseWorkbook(fixture(sheet(`
      <sheetViews><sheetView><pane xSplit="1" ySplit="1" state="frozen"/></sheetView></sheetViews>
      <sheetData><row r="1">
        <c r="A1" t="s"><v>0</v></c><c r="B1"><v>0</v></c><c r="C1" s="0"/>
        <c r="D1" t="e"><f>1/0</f><v>#DIV/0!</v></c><c r="E1" s="1"><v>46023</v></c>
        <c r="F1" s="2"><v>0.0725</v></c>
      </row><row r="2">
        <c r="A2"><f t="shared" si="0" ref="A2:A3">A1+1</f><v>7</v></c>
        <c r="B2"><f>WEBSERVICE("https://example.test/")</f><v/></c>
        <c r="C2" t="str"><f>IF(1,"",0)</f><v/></c><c r="D2"><f>0</f><v>0</v></c>
      </row><row r="3"><c r="A3"><f t="shared" si="0"/></c></row></sheetData>
      <mergeCells><mergeCell ref="B4:D5"/></mergeCells>
      <conditionalFormatting sqref="F1:F3 G1"/>
      <extLst xmlns:x="urn:test"><ext><x:conditionalFormattings><x:conditionalFormatting><x:sqref>H2:H5</x:sqref></x:conditionalFormatting></x:conditionalFormattings></ext></extLst>
    `)));
    expect(workbook.sheets.map(({ name }) => name)).toEqual(['Plan', 'Holidays']);
    const first = workbook.sheets[0]!;
    if ('error' in first) throw new Error(first.error);
    const get = (row: number, col: number) => first.data.cells.get(cellKey(row, col));
    expect(get(0, 0)).toMatchObject({ value: '<script>safe & plain', kind: 'text' });
    expect(get(0, 1)).toMatchObject({ value: '0', kind: 'number' });
    expect(get(0, 2)).toMatchObject({ value: '', kind: 'blank' });
    expect(get(0, 3)).toMatchObject({ value: '#DIV/0!', kind: 'error', formula: { status: 'cached' } });
    expect(get(0, 4)?.value).toBe('1/1/26');
    expect(get(0, 5)?.value).toBe('7.25%');
    expect(get(1, 0)).toMatchObject({ value: '7', formula: { source: 'A1+1', status: 'cached' } });
    expect(get(1, 1)).toMatchObject({ value: '', formula: { status: 'missing' } });
    expect(get(1, 2)).toMatchObject({ value: '', kind: 'text', formula: { status: 'cached' } });
    expect(get(1, 3)).toMatchObject({ value: '0', kind: 'number', formula: { status: 'cached' } });
    expect(get(2, 0)?.formula).toEqual({ source: 'A1+1', sharedFrom: 'A2', status: 'missing' });
    expect(first.data).toMatchObject({
      cached: 4, missing: 2, frozenRows: 1, frozenCols: 1,
      merges: [{ row: 3, col: 1, endRow: 4, endCol: 3 }],
    });
    expect(first.data.conditionalRanges.toSorted()).toEqual(['F1:F3', 'G1', 'H2:H5']);
  });

  it('ignores inflated dimension hints, bounds sparse coordinates and preserves good sheets when one part is unusable', () => {
    const workbook = parseWorkbook(fixture(sheet(`
      <dimension ref="A1:XFD1048576"/>
      <sheetData><row r="1"><c r="A1"><v>5</v></c></row><row r="1048576"><c r="XFD1048576"><v>8</v></c></row></sheetData>
    `), '<!DOCTYPE worksheet [<!ENTITY replaced SYSTEM "https://example.test/">]><worksheet>&replaced;</worksheet>'));
    expect(workbook.sheets[0]).toMatchObject({ data: { rowCount: 1, colCount: 1, limited: true } });
    expect(workbook.sheets[1]).toEqual({ name: 'Holidays', error: 'invalid' });
  });

  it('caps declared expansion and rejects a deflate stream whose observed expansion exceeds the declared size', () => {
    const bytes = fixture(sheet(`<sheetData>${' '.repeat(9 * 1024 * 1024)}</sheetData>`));
    expect(parseWorkbook(bytes).sheets[0]).toMatchObject({ error: 'limit' });
    const zip = new DataView(bytes);
    const directory = zip.getUint32(bytes.byteLength - 6, true);
    const decoder = new TextDecoder();
    for (let i = directory; zip.getUint32(i, true) === 0x02014b50;) {
      const nameSize = zip.getUint16(i + 28, true);
      if (decoder.decode(new Uint8Array(bytes, i + 46, nameSize)) === 'xl/s.xml') {
        zip.setUint32(i + 24, 1000, true);
        break;
      }
      i += 46 + nameSize + zip.getUint16(i + 30, true) + zip.getUint16(i + 32, true);
    }
    expect(parseWorkbook(bytes).sheets[0]).toMatchObject({ error: 'invalid' });
  });

  it('formats date epochs and common numeric formats without evaluating formulas', () => {
    expect(formatNumber('60', 'yyyy-mm-dd', false)).toEqual({ date: '1900-02-29' });
    expect(formatNumber('0', 'yyyy-mm-dd', true)).toEqual({ date: '1904-01-01' });
    expect(formatNumber('0.53125', 'h:mm AM/PM', false)).toEqual({ date: '12:45 PM' });
    expect(formatNumber('45799', 'mm/dd', false)).toEqual({ date: '05/22' });
    expect(formatNumber('-1234.5', '#,##0.00;(#,##0.00)', false)).toBe('(1,234.50)');
    expect(formatNumber('0', '#,##0.00;(#,##0.00);"–"', false)).toBe('–');
  });

  it('fits only visible date columns that do not participate in merges or frozen panes', () => {
    const workbook = parseWorkbook(fixture(sheet(`
      <sheetViews><sheetView><pane xSplit="1" state="frozen"/></sheetView></sheetViews>
      <cols><col min="1" max="6" width="4"/><col min="3" max="3" hidden="1"/></cols>
      <sheetData><row r="1">
        <c r="A1" s="1"><v>46023</v></c><c r="B1" s="1"><v>46023</v></c>
        <c r="C1" s="1"><v>46023</v></c><c r="D1" s="1"><v>46023</v></c>
        <c r="F1" s="1"/><c r="G1" t="inlineStr"><is><t>1/1/26</t></is></c>
      </row><row r="2" hidden="1"><c r="F2" s="1"><v>46023</v></c></row></sheetData>
      <mergeCells><mergeCell ref="D1:E1"/></mergeCells>
    `)));
    const first = workbook.sheets[0]!;
    if ('error' in first) throw new Error(first.error);
    expect(first.data.colSizes).toEqual(new Map([[0, 33], [1, 63], [2, 0], [3, 33], [4, 33], [5, 33]]));
    expect(first.data.cells.get(cellKey(0, 1))).toMatchObject({ kind: 'date', value: '1/1/26' });
    expect(first.data.cells.get(cellKey(0, 6))).toMatchObject({ kind: 'text', value: '1/1/26' });
  });

  it('shows stored values at the original addresses for unsupported number masks, including formula caches', () => {
    const workbook = parseWorkbook(fixture(sheet(`<sheetData><row r="1">
      <c r="A1" s="1"><v>0.5</v></c><c r="B1" s="2"><f>1200000+34567</f><v>1234567</v></c>
    </row></sheetData>`), undefined, {
      'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="0/0"/><numFmt numFmtId="165" formatCode="0.0,,&quot;M&quot;"/></numFmts><cellXfs><xf/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>',
    }));
    const first = workbook.sheets[0]!;
    if ('error' in first) throw new Error(first.error);
    expect(first.data.cells.get(cellKey(0, 0))).toMatchObject({ value: '0.5', rawNumber: true });
    expect(first.data.cells.get(cellKey(0, 1))).toMatchObject({ value: '1234567', rawNumber: true, formula: { status: 'cached' } });
    expect(first.data.rawNumbers).toEqual({ count: 2, examples: ['A1', 'B1'] });
  });

  it('retains readable sheets when shared text, styles and theme parts cannot be read', () => {
    const workbook = parseWorkbook(fixture(sheet(`<sheetData><row r="1">
      <c r="A1" t="s"><v>0</v></c><c r="B1" s="1"><v>46023</v></c>
    </row></sheetData>`), sheet('<sheetData><row><c t="inlineStr"><is><t>Still readable</t></is></c></row></sheetData>'), {
      'xl/shared.xml': '<sst><si><t>Broken</sst>',
      'xl/styles.xml': `<styleSheet>${' '.repeat(8 * 1024 * 1024)}</styleSheet>`,
      'xl/theme.xml': '<not-theme/>',
    }));
    expect(workbook.unavailableParts).toEqual(['sharedStrings', 'styles', 'theme']);
    const [first, second] = workbook.sheets;
    expect(first).toMatchObject({ data: { incomplete: true, rawNumbers: { count: 1, examples: ['B1'] } } });
    if (!first || !second || 'error' in first || 'error' in second) throw new Error('Expected both sheets to remain readable');
    expect(first.data.cells.get(cellKey(0, 0))).toMatchObject({ kind: 'unavailable', value: '' });
    expect(first.data.cells.get(cellKey(0, 1))).toMatchObject({ value: '46023', rawNumber: true });
    expect(second.data.cells.get(cellKey(0, 0))?.value).toBe('Still readable');
  });
});
