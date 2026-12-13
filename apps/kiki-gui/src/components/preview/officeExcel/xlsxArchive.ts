import { Inflate } from 'fflate';

const MiB = 1024 * 1024;
export const MAX_XLSX_BYTES = 32 * MiB;
const MAX_PART_BYTES = 8 * MiB;
const MAX_XML_BYTES = 24 * MiB;
const MAX_ZIP_ENTRIES = 8192;

export type XlsxErrorCode = 'invalid' | 'encrypted' | 'limit' | 'unsupported' | 'worker';

export class XlsxError extends Error {
  constructor(readonly code: XlsxErrorCode) {
    super(code);
  }
}

interface Entry {
  offset: number;
  size: number;
  compressed: number;
  method: number;
  flags: number;
}

/** Index the ZIP without inflating attachments or trusting local size headers. */
export function xlsxArchive(bytes: ArrayBuffer): (name: string) => string | undefined {
  if (bytes.byteLength > MAX_XLSX_BYTES) throw new XlsxError('limit');
  const data = new Uint8Array(bytes);
  if (data[0] === 0xd0 && data[1] === 0xcf && data[2] === 0x11 && data[3] === 0xe0) {
    throw new XlsxError('encrypted');
  }
  const view = new DataView(bytes);
  const u16 = (pos: number) => view.getUint16(pos, true);
  const u32 = (pos: number) => view.getUint32(pos, true);
  let end = bytes.byteLength - 22;
  const earliestEnd = Math.max(0, end - 65535);
  while (end >= earliestEnd && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.byteLength)) end--;
  if (end < earliestEnd) throw new XlsxError('invalid');
  const count = u16(end + 10);
  const start = u32(end + 16);
  if (count > MAX_ZIP_ENTRIES) throw new XlsxError('limit');
  if (u16(end + 4) !== 0 || u16(end + 6) !== 0 || u16(end + 8) !== count) throw new XlsxError('unsupported');
  if (start + u32(end + 12) !== end) throw new XlsxError('invalid');

  const entries = new Map<string, Entry>();
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  let pos = start;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || u32(pos) !== 0x02014b50) throw new XlsxError('invalid');
    const nameLength = u16(pos + 28);
    const next = pos + 46 + nameLength + u16(pos + 30) + u16(pos + 32);
    if (nameLength > 1024 || next > end) throw new XlsxError('invalid');
    const name = utf8.decode(data.subarray(pos + 46, pos + 46 + nameLength));
    if (entries.has(name)) throw new XlsxError('invalid');
    entries.set(name, {
      offset: u32(pos + 42), size: u32(pos + 24), compressed: u32(pos + 20),
      method: u16(pos + 10), flags: u16(pos + 8),
    });
    pos = next;
  }
  if (pos !== end) throw new XlsxError('invalid');

  let expandedBytes = 0;
  return (name) => {
    const entry = entries.get(name);
    if (!entry) return undefined;
    const { offset, size, compressed, method, flags } = entry;
    if ((flags & 0x41) !== 0) throw new XlsxError('encrypted');
    if (size > MAX_PART_BYTES || expandedBytes + size > MAX_XML_BYTES) throw new XlsxError('limit');
    if (offset + 30 > start || u32(offset) !== 0x04034b50 || u16(offset + 8) !== method || u16(offset + 6) !== flags) {
      throw new XlsxError('invalid');
    }
    const nameEnd = offset + 30 + u16(offset + 26);
    const body = nameEnd + u16(offset + 28);
    if (body + compressed > start || utf8.decode(data.subarray(offset + 30, nameEnd)) !== name) throw new XlsxError('invalid');
    expandedBytes += size;
    let xml: Uint8Array;
    if (method === 0) {
      if (compressed !== size) throw new XlsxError('invalid');
      xml = data.subarray(body, body + size);
    } else if (method === 8) {
      xml = new Uint8Array(size);
      let used = 0;
      const inflater = new Inflate((chunk) => {
        if (used + chunk.length > size) throw new XlsxError('invalid');
        xml.set(chunk, used);
        used += chunk.length;
      });
      // fflate emits after each push. Small compressed chunks bound temporary
      // expansion even if the archive lies about a part's uncompressed size.
      const finish = body + compressed;
      if (compressed === 0) throw new XlsxError('invalid');
      for (let at = body; at < finish; at += 2048) {
        const next = Math.min(finish, at + 2048);
        inflater.push(data.subarray(at, next), next === finish);
      }
      if (used !== size) throw new XlsxError('invalid');
    } else {
      throw new XlsxError('unsupported');
    }
    if (xml[0] === 0xff && xml[1] === 0xfe) return new TextDecoder('utf-16le', { fatal: true }).decode(xml);
    if (xml[0] === 0xfe && xml[1] === 0xff) return new TextDecoder('utf-16be', { fatal: true }).decode(xml);
    return utf8.decode(xml);
  };
}
