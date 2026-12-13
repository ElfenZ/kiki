import { ErrorCode, OFFICE_PREVIEW_MAX_BYTES, OFFICE_PREVIEW_RUNTIME_HEADER, type DocumentPreviewSource } from '@kiki/protocol';
import type { PreviewReadFailureReason } from '../../../state/previewResource';

export class OfficeReadError extends Error {
  constructor(readonly reason: PreviewReadFailureReason) { super(reason); }
}

export function pinnedOfficeSource(source: DocumentPreviewSource, response: Response): DocumentPreviewSource {
  if (source.kind !== 'workspace') return source;
  const runtime = response.headers.get(OFFICE_PREVIEW_RUNTIME_HEADER);
  if (runtime === null || runtime === '') throw new OfficeReadError('unsupported');
  const runtimeId = decodeURIComponent(runtime);
  if (source.runtime_id !== undefined && source.runtime_id !== runtimeId) throw new OfficeReadError('remote-unreadable');
  return { ...source, runtime_id: runtimeId };
}

export async function officeReadError(response: Response): Promise<OfficeReadError> {
  const envelope: unknown = await response.json().catch(() => null);
  const code = envelope !== null && typeof envelope === 'object' && 'code' in envelope ? envelope.code : undefined;
  if (code === ErrorCode.FILE_NOT_FOUND || code === ErrorCode.FS_PATH_NOT_FOUND || code === ErrorCode.SESSION_NOT_FOUND) return new OfficeReadError('missing');
  if (code === ErrorCode.FS_PERMISSION_DENIED || code === ErrorCode.FS_PATH_ESCAPES_SESSION || response.status === 401 || response.status === 403) return new OfficeReadError('permission-denied');
  return new OfficeReadError(response.status === 404 ? 'unsupported' : 'remote-unreadable');
}

export async function copyOfficeSource(response: Response, limit: number, signal: AbortSignal, write: (chunk: Uint8Array) => void | Promise<void>): Promise<void> {
  const lengthHeader = response.headers.get('content-length');
  const size = lengthHeader === null ? undefined : Number(lengthHeader);
  if (size !== undefined && (!Number.isSafeInteger(size) || size < 0 || size > limit)) {
    await response.body?.cancel().catch(() => {});
    throw new OfficeReadError('too-large');
  }
  const reader = response.body?.getReader();
  if (reader === undefined) throw new OfficeReadError('remote-unreadable');
  let total = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > limit || (size !== undefined && total > size)) throw new OfficeReadError('too-large');
      await write(chunk.value);
    }
    signal.throwIfAborted();
    if (size !== undefined && size !== total) throw new OfficeReadError('remote-unreadable');
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readOfficeSource(response: Response, signal: AbortSignal): Promise<ArrayBuffer> {
  const length = response.headers.get('content-length');
  const size = length === null ? NaN : Number(length);
  const output = Number.isSafeInteger(size) && size >= 0 && size <= OFFICE_PREVIEW_MAX_BYTES ? new Uint8Array(size) : undefined;
  const chunks: Uint8Array[] = [];
  let offset = 0;
  await copyOfficeSource(response, OFFICE_PREVIEW_MAX_BYTES, signal, (chunk) => {
    if (output === undefined) chunks.push(chunk);
    else output.set(chunk, offset);
    offset += chunk.byteLength;
  });
  if (output !== undefined) return output.buffer;
  const joined = new Uint8Array(offset);
  offset = 0;
  for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.length; }
  return joined.buffer;
}
