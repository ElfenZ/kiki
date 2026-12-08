import type { IFileSystemStorageService } from './interface/storage';

export const SESSION_LOCATION_LOG = 'session_index.jsonl';

type Location = { sessionId: string; sessionDir: string; workDir: string; sourceRoot?: string };
type Removal = { sessionId: string; deleted: true };

export async function appendSessionLocation(storage: IFileSystemStorageService, row: Location | Removal, deduplicate = false): Promise<void> {
  const lock = await storage.acquireLock('session-moves', 'legacy-index.lock', { waitForMs: 5000 });
  try {
    const size = await storage.size('', SESSION_LOCATION_LOG) ?? 0;
    let tail: Uint8Array | undefined;
    if (size > 0) for await (const bytes of storage.readStream('', SESSION_LOCATION_LOG, { start: size - 1, end: size - 1 })) tail = bytes;
    const prefix = size > 0 && tail?.[0] !== 10 ? '\n' : '';
    let present = false;
    if (deduplicate) {
      const bytes = await storage.read('', SESSION_LOCATION_LOG);
      for (const line of new TextDecoder().decode(bytes).split('\n')) {
        try {
          const saved = JSON.parse(line) as Record<string, unknown> | null;
          if (saved !== null && Object.entries(row).every(([key, value]) => saved[key] === value)) present = true;
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
        }
      }
    }
    const framed = prefix + (present ? '' : `${JSON.stringify(row)}\n`);
    if (framed !== '') await storage.append('', SESSION_LOCATION_LOG, new TextEncoder().encode(framed));
  } finally {
    await lock.release();
  }
}
