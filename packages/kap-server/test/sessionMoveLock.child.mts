import { FileStorageService } from '@kiki/agent-core-v2/persistence/backends/node-fs/fileStorageService';
import { SESSION_LOCK_SCOPE, sessionLockKey } from '@kiki/agent-core-v2/persistence/backends/node-fs/fileLock';

const [, , home, scope] = process.argv;
if (home === undefined || scope === undefined) throw new Error('Missing lock fixture arguments');
const storage = new FileStorageService(home);
const lock = await storage.acquireLock(SESSION_LOCK_SCOPE, sessionLockKey(scope), { waitForMs: 0 });
process.stdout.write('ready\n');
process.stdin.resume();
try {
  await new Promise<void>((resolve) => { process.stdin.once('end', resolve); });
} finally {
  await lock.release();
}
