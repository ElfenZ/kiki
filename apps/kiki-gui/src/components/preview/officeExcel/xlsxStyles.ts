import type { CSSProperties } from 'react';
import { child, children, type XmlNode } from './xlsxXml';

export interface CellStyle {
  format: string | undefined;
  unsupportedFormat: boolean;
  css: CSSProperties;
  wrap: boolean;
}

const builtInFormats: Record<number, string> = {
  1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 5: '$#,##0;($#,##0)', 6: '$#,##0;($#,##0)',
  7: '$#,##0.00;($#,##0.00)', 8: '$#,##0.00;($#,##0.00)', 9: '0%', 10: '0.00%', 11: '0.00E+00',
  14: 'm/d/yy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM',
  20: 'h:mm', 21: 'h:mm:ss', 22: 'm/d/yy h:mm', 27: 'yyyy/m/d', 28: 'm/d', 29: 'm/d', 30: 'm/d/yy',
  31: 'yyyy/m/d', 32: 'h:mm', 33: 'h:mm:ss', 34: 'yyyy/m', 35: 'm/d', 36: 'yyyy/m/d',
  37: '#,##0;(#,##0)', 38: '#,##0;(#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;(#,##0.00)',
  45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss.0', 50: 'm/d/yy', 51: 'm/d', 52: 'yyyy/m', 53: 'm/d',
  54: 'm/d/yy', 55: 'yyyy/m', 56: 'm/d', 57: 'm/d/yy', 58: 'm/d',
};

const themeNames = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
const defaultTheme = ['FFFFFF', '000000', 'EEECE1', '1F497D', '4F81BD', 'C0504D', '9BBB59', '8064A2', '4BACC6', 'F79646', '0000FF', '800080'];
const indexedColors = ('000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF ' +
  '800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF ' +
  '000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 ' +
  '3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333').split(' ');

function colorHex(value: string | undefined): string | undefined {
  return value && /^(?:[\da-f]{2})?[\da-f]{6}$/i.test(value) ? value.slice(-6) : undefined;
}

function enabled(node: XmlNode | undefined): boolean {
  return !!node && node.attrs['val'] !== '0' && node.attrs['val'] !== 'false';
}

export function parseStyles(root: XmlNode | undefined, theme: XmlNode | undefined, themeUnavailable: boolean): CellStyle[] {
  const scheme = child(child(theme, 'themeElements'), 'clrScheme');
  const palette = themeNames.map((name, index) => {
    const attributes = child(scheme, name)?.children[0]?.attrs;
    return colorHex(attributes?.['lastClr'] ?? attributes?.['val']) ?? (themeUnavailable ? undefined : defaultTheme[index]);
  });
  const customIndexed = children(child(child(root, 'colors'), 'indexedColors'), 'rgbColor');
  function color(node: XmlNode | undefined): string | undefined {
    if (!node) return undefined;
    const index = Number(node.attrs['indexed']);
    const hex = colorHex(node.attrs['rgb']) ?? palette[Number(node.attrs['theme'])] ??
      colorHex(customIndexed[index]?.attrs['rgb']) ?? indexedColors[index];
    if (!hex) return undefined;
    const tint = Number(node.attrs['tint']);
    if (!Number.isFinite(tint) || tint === 0 || Math.abs(tint) > 1) return `#${hex}`;
    return `#${[0, 2, 4].map((i) => {
      const channel = Number.parseInt(hex.slice(i, i + 2), 16);
      return Math.round(channel + tint * (tint < 0 ? channel : 255 - channel)).toString(16).padStart(2, '0');
    }).join('')}`;
  }

  const formats = new Map(children(child(root, 'numFmts'), 'numFmt').map((node) => [Number(node.attrs['numFmtId']), node.attrs['formatCode']?.slice(0, 255)]));
  const fonts = children(child(root, 'fonts'), 'font').map((font): CSSProperties => {
    const size = Number(child(font, 'sz')?.attrs['val']);
    const rawName = child(font, 'name')?.attrs['val'];
    const name = rawName && /^[\p{L}\p{N} ._-]{1,64}$/u.test(rawName) ? `"${rawName}", sans-serif` : undefined;
    return {
      color: color(child(font, 'color')),
      fontFamily: name,
      fontSize: Number.isFinite(size) && size > 0 ? `${Math.min(size, 72) / 11}em` : undefined,
      fontWeight: enabled(child(font, 'b')) ? 700 : undefined,
      fontStyle: enabled(child(font, 'i')) ? 'italic' : undefined,
      textDecoration: [enabled(child(font, 'u')) && 'underline', enabled(child(font, 'strike')) && 'line-through'].filter(Boolean).join(' ') || undefined,
    };
  });
  const fills = children(child(root, 'fills'), 'fill').map((fill) => {
    const pattern = child(fill, 'patternFill');
    return pattern?.attrs['patternType'] === 'solid' ? color(child(pattern, 'fgColor')) : undefined;
  });
  const borders = children(child(root, 'borders'), 'border').map((border) => {
    function line(side: string): string | undefined {
      const edge = child(border, side);
      const kind = edge?.attrs['style'];
      if (!kind || kind === 'none') return undefined;
      const width = kind === 'thick' || kind === 'double' ? 3 : kind.startsWith('medium') ? 2 : 1;
      const type = kind === 'double' ? 'double' : /dash/i.test(kind) ? 'dashed' : kind === 'dotted' ? 'dotted' : 'solid';
      return `${width}px ${type} ${color(child(edge, 'color')) ?? '#000000'}`;
    }
    return { borderTop: line('top'), borderRight: line('right'), borderBottom: line('bottom'), borderLeft: line('left') };
  });
  const bases = children(child(root, 'cellStyleXfs'), 'xf');
  return children(child(root, 'cellXfs'), 'xf').map((xf) => {
    const base = bases[Number(xf.attrs['xfId'])];
    const id = (kind: string, apply: string) => Number((xf.attrs[apply] === '0' ? undefined : xf.attrs[kind]) ?? base?.attrs[kind] ?? 0);
    const alignment = (xf.attrs['applyAlignment'] === '0' ? undefined : child(xf, 'alignment')) ?? child(base, 'alignment');
    const horizontal = alignment?.attrs['horizontal'];
    const vertical = alignment?.attrs['vertical'];
    const numFmt = id('numFmtId', 'applyNumberFormat');
    const format = formats.get(numFmt) ?? builtInFormats[numFmt];
    return {
      format,
      unsupportedFormat: format === undefined && numFmt !== 0 && numFmt !== 49,
      css: {
        ...fonts[id('fontId', 'applyFont')],
        backgroundColor: fills[id('fillId', 'applyFill')],
        ...borders[id('borderId', 'applyBorder')],
        textAlign: horizontal === 'left' || horizontal === 'right' || horizontal === 'center' || horizontal === 'justify' ? horizontal : undefined,
        alignContent: vertical === 'top' ? 'start' : vertical === 'center' ? 'center' : vertical === 'bottom' ? 'end' : undefined,
      },
      wrap: alignment?.attrs['wrapText'] === '1' || alignment?.attrs['wrapText'] === 'true',
    };
  });
}

const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function dateText(value: number, pattern: string, date1904: boolean): string | undefined {
  if (value < 0 || value > 2_958_465) return undefined;
  const wholeDays = Math.floor(value);
  const isLeapBug = !date1904 && wholeDays === 60;
  const elapsed = Math.round(value * 86400);
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31);
  const time = new Date(base + (value - (!date1904 && wholeDays > 60 ? 1 : 0)) * 86400000);
  const day = isLeapBug ? 29 : time.getUTCDate();
  const month = isLeapBug ? 2 : time.getUTCMonth() + 1;
  const year = time.getUTCFullYear();
  const clock = /AM\/PM|A\/P/i.test(pattern);
  const tokens = pattern.match(/"[^"]*"|\\.|\[(?:[hms]+)\]|AM\/PM|A\/P|y+|m+|d+|h+|s+|\.0+|./gi) ?? [];
  const pad = (n: number, length: number) => String(n).padStart(length, '0');
  return tokens.map((token, i) => {
    const lower = token.toLowerCase();
    const size = token.length;
    if (token.startsWith('"')) return token.slice(1, -1);
    if (token.startsWith('\\')) return token.slice(1);
    if (lower === 'am/pm' || lower === 'a/p') return time.getUTCHours() >= 12 ? (size === 3 ? 'P' : 'PM') : (size === 3 ? 'A' : 'AM');
    if (/^\[h+\]$/.test(lower)) return pad(Math.floor(elapsed / 3600), size - 2);
    if (/^\[m+\]$/.test(lower)) return pad(Math.floor(elapsed / 60), size - 2);
    if (/^\[s+\]$/.test(lower)) return pad(elapsed, size - 2);
    if (lower.startsWith('y')) return size <= 2 ? pad(year % 100, 2) : pad(year, 4);
    if (lower.startsWith('d')) return size < 3 ? pad(day, size) : dayNames[time.getUTCDay()]!.slice(0, size === 3 ? 3 : undefined);
    if (lower.startsWith('h')) return pad(clock ? time.getUTCHours() % 12 || 12 : time.getUTCHours(), size);
    if (lower.startsWith('s')) return pad(time.getUTCSeconds(), size);
    if (lower.startsWith('m')) {
      const prev = tokens.slice(0, i).toReversed().find((part) => /[a-z]/i.test(part));
      const next = tokens.slice(i + 1).find((part) => /[a-z]/i.test(part));
      if (size <= 2 && (/^(?:h|\[h)/i.test(prev ?? '') || /^s/i.test(next ?? ''))) return pad(time.getUTCMinutes(), size);
      return size <= 2 ? pad(month, size) : monthNames[month - 1]!.slice(0, size === 3 ? 3 : size === 5 ? 1 : undefined);
    }
    if (/^\.0+$/.test(token)) return `.${pad(time.getUTCMilliseconds(), 3).padEnd(size - 1, '0').slice(0, size - 1)}`;
    return token;
  }).join('');
}

/** Estimate a date's width without measuring cells on the UI thread. */
export function dateCellWidth(value: string, style: CellStyle | undefined, zoom = 1): number {
  // The parsed font size is in em relative to the grid's own font size.
  const scale = Number.parseFloat(String(style?.css.fontSize)) || 1;
  const fontPixels = Math.max(8, 13 * zoom) * scale;
  return Math.ceil(value.length * fontPixels * 0.65) + 12;
}

const numberFormatters = new Map<string, Intl.NumberFormat>();
export function formatNumber(raw: string, format: string | undefined, date1904: boolean): string | { date: string } | { raw: string } {
  if (!format || /^(?:General|@)$/i.test(format)) return raw;
  const value = Number(raw);
  if (!Number.isFinite(value)) return { raw };
  const sections = format.match(/(?:"[^"]*"|\\.|[^;"\\])*(?:;|$)/g)?.filter((part) => part !== '').map((part) => part.replace(/;$/, '')) ?? [];
  const negative = value < 0 && sections.length > 1;
  const selected = sections[value === 0 && sections.length > 2 ? 2 : negative ? 1 : 0];
  if (selected === undefined || /\[[<>=]/.test(format)) return { raw };
  const pattern = selected.replaceAll(/"[^"]*"|\\.|\[([^\]]*)\]|_\S|\*\S/g, (part, bracket?: string) => {
    if (!bracket || /^[hms]+$/i.test(bracket)) return /^[_*]/.test(part) ? '' : part;
    if (bracket.startsWith('$')) return `"${bracket.slice(1).split('-')[0]}"`;
    return '';
  });
  const withoutLiterals = pattern.replaceAll(/"[^"]*"|\\./g, '');
  if (/[ydhms]/i.test(withoutLiterals)) {
    if (!/^(?:[ymdhs]+|AM\/PM|A\/P|\[(?:h+|m+|s+)\]|\.0+|[-/ ,:年月日时分秒])+$/i.test(withoutLiterals)) return { raw };
    const date = dateText(value, pattern, date1904);
    return date === undefined ? { raw } : { date };
  }
  const literal = (str: string) => str.replaceAll(/"([^"]*)"|\\(.)/g, (_match, quoted?: string, escaped?: string) => quoted ?? escaped ?? '');
  // Only apply a numeric mask when its affixes and grouping are understood.
  // In particular, fractions and scaling after the decimal mask cannot be
  // treated as suffix text: doing that shows a different number.
  const match = /^((?:"[^"]*"|\\.|[ $€£¥₹₩()+-])*)([#0]+(?:,[#0]+)*(?:,+)?(?:\.[#0]+)?(?:E[+-]0+)?)(%?(?:"[^"]*"|\\.|[ $€£¥₹₩()+-])*)$/i.exec(pattern);
  if (!match) {
    const text = literal(pattern);
    return withoutLiterals.trim() === '' && text !== '' ? text : { raw };
  }
  const [, prefix, digits, suffix] = match;
  const [fixed, exponent] = digits!.toUpperCase().split('E');
  const absolute = negative ? Math.abs(value) : value;
  const [integer, decimals = ''] = fixed!.split('.');
  const scales = /,+$/.exec(integer!)?.[0].length ?? 0;
  const groups = (scales ? integer!.slice(0, -scales) : integer!).split(',');
  if ((scales && decimals) || groups.slice(1).some((segment) => segment.length !== 3) ||
      (exponent && (groups.length !== 1 || scales || integer !== '0'))) return { raw };
  const adjusted = absolute * (suffix!.startsWith('%') ? 100 : 1) / 1000 ** scales;
  if (!Number.isFinite(adjusted)) return { raw };
  let text: string;
  if (exponent) {
    const [coefficient, power] = adjusted.toExponential(Math.min(decimals.length, 15)).split('e');
    const n = Number(power);
    text = `${coefficient}E${n < 0 ? '-' : exponent.startsWith('+') ? '+' : ''}${String(Math.abs(n)).padStart(exponent.length - 1, '0')}`;
  } else {
    const group = integer!.slice(0, scales ? -scales : undefined).includes(',');
    const minInteger = Math.min(21, Math.max(1, (integer!.match(/0/g) ?? []).length));
    const minFraction = Math.min(15, (decimals.match(/0/g) ?? []).length);
    const maxFraction = Math.min(15, decimals.length);
    const key = `${group}:${minInteger}:${minFraction}:${maxFraction}`;
    let formatter = numberFormatters.get(key);
    if (!formatter) {
      if (numberFormatters.size >= 64) numberFormatters.clear();
      formatter = new Intl.NumberFormat('en-US', { useGrouping: group, minimumIntegerDigits: minInteger, minimumFractionDigits: minFraction, maximumFractionDigits: maxFraction });
      numberFormatters.set(key, formatter);
    }
    text = formatter.format(adjusted);
  }
  return `${literal(prefix!)}${text}${literal(suffix!)}`;
}
