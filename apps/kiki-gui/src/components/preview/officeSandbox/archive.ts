import type { OfficeFormat } from './bridge';

const MIB = 1024 * 1024;
const MAIN_PART = { docx: 'word/document.xml', pptx: 'ppt/presentation.xml', xlsx: 'xl/workbook.xml' };
const MAX_ENTRIES = 8_000;
export const MAX_OFFICE_PAGES = 400;

export class OfficeArchiveError extends Error {
  constructor(readonly code: 'invalid' | 'encrypted' | 'limits') { super(code); }
}

function requireArchive(condition: boolean): asserts condition {
  if (!condition) throw new OfficeArchiveError('invalid');
}

export async function inspectOfficeArchive(bytes: ArrayBuffer, format: OfficeFormat): Promise<{ omittedContent: boolean }> {
  const data = new Uint8Array(bytes);
  const view = new DataView(bytes);
  if (data.length >= 8 && data.subarray(0, 8).every((byte, index) => byte === [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1][index])) {
    throw new OfficeArchiveError('encrypted');
  }
  requireArchive(data.length >= 22 && view.getUint32(0, true) === 0x04034b50);
  let end = data.length - 22;
  const earliest = Math.max(0, end - 0xffff);
  while (end >= earliest && (view.getUint32(end, true) !== 0x06054b50 || end + 22 + view.getUint16(end + 20, true) !== data.length)) end--;
  requireArchive(end >= earliest && view.getUint32(end + 4, true) === 0);
  const count = view.getUint16(end + 10, true);
  const size = view.getUint32(end + 12, true);
  let cursor = view.getUint32(end + 16, true);
  requireArchive(count === view.getUint16(end + 8, true) && cursor + size === end);
  if (count > MAX_ENTRIES) throw new OfficeArchiveError('limits');
  const centralStart = cursor;
  const names = new Set<string>();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const entries: { name: string; method: number; start: number; compressed: number; size: number }[] = [];
  let total = 0;
  let omittedContent = false;
  let slideCount = 0;
  try {
    for (let i = 0; i < count; i++) {
      requireArchive(cursor + 46 <= end && view.getUint32(cursor, true) === 0x02014b50);
      const flags = view.getUint16(cursor + 8, true);
      if ((flags & 1) !== 0) throw new OfficeArchiveError('encrypted');
      const method = view.getUint16(cursor + 10, true);
      const compressed = view.getUint32(cursor + 20, true);
      const length = view.getUint32(cursor + 24, true);
      const fileNameLength = view.getUint16(cursor + 28, true);
      const offset = view.getUint32(cursor + 42, true);
      const nameStart = cursor + 46;
      const next = nameStart + fileNameLength + view.getUint16(cursor + 30, true) + view.getUint16(cursor + 32, true);
      requireArchive(next <= end && fileNameLength > 0 && offset + 30 <= centralStart && view.getUint32(offset, true) === 0x04034b50);
      const name = decoder.decode(data.subarray(nameStart, nameStart + fileNameLength));
      requireArchive(!names.has(name) && !/(?:^\/|\\|(?:^|\/)\.\.(?:\/|$)|\0)/u.test(name));
      names.add(name);
      requireArchive(view.getUint16(offset + 6, true) === flags && view.getUint16(offset + 8, true) === method && view.getUint16(offset + 26, true) === fileNameLength);
      if ((flags & 8) === 0) {
        requireArchive(view.getUint32(offset + 18, true) === compressed && view.getUint32(offset + 22, true) === length);
      }
      const start = offset + 30 + fileNameLength + view.getUint16(offset + 28, true);
      requireArchive(start + compressed <= centralStart && decoder.decode(data.subarray(offset + 30, offset + 30 + fileNameLength)) === name);
      requireArchive(method === 8 || (method === 0 && compressed === length));
      total += length;
      const xml = /\.(?:xml|rels)$/iu.test(name);
      if (length > (xml ? 24 : 64) * MIB || total > 256 * MIB) throw new OfficeArchiveError('limits');
      if (/^ppt\/slides\/slide\d+\.xml$/iu.test(name) && ++slideCount > MAX_OFFICE_PAGES) throw new OfficeArchiveError('limits');
      omittedContent ||= /(?:vbaProject|\/embeddings\/|\/activeX\/|\/externalLinks\/)/iu.test(name);
      entries.push({ name, method, start, compressed, size: length });
      cursor = next;
    }
    requireArchive(cursor === end && names.has('[Content_Types].xml') && names.has(MAIN_PART[format]));
    for (const entry of entries) {
      const payload = data.subarray(entry.start, entry.start + entry.compressed);
      const rel = entry.name.endsWith('.rels');
      const doc = format === 'docx' && entry.name === MAIN_PART.docx;
      let elements = 0;
      let textTail = '';
      const check = (chunk: Uint8Array) => {
        if (doc) {
          for (const byte of chunk) if (byte === 0x3c) elements++;
          if (elements > 450_000) throw new OfficeArchiveError('limits');
        }
        if (rel && !omittedContent) {
          const text = textTail + new TextDecoder().decode(chunk);
          omittedContent ||= /TargetMode\s*=\s*['"]External['"]/iu.test(text);
          textTail = text.slice(-64);
        }
      };
      if (entry.method === 0) {
        check(payload);
        continue;
      }
      // Check the actual output before handing the same archive to a renderer that may inflate eagerly.
      const reader = new Blob([payload]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      try {
        let actual = 0;
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          actual += next.value.byteLength;
          if (actual > entry.size) throw new OfficeArchiveError('limits');
          check(next.value);
        }
        requireArchive(actual === entry.size);
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    }
  } catch (error) {
    throw error instanceof OfficeArchiveError ? error : new OfficeArchiveError('invalid');
  }
  return { omittedContent };
}
