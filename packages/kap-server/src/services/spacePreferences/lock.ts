import { randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, open, readFile, readdir, rename, rm, rmdir, unlink } from 'node:fs/promises';
import { uptime } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';

const LEGACY_BOOT_MARGIN_MS = 60_000;
const WRITE_LEASE_WAIT_MS = 1_000;
const WRITE_LEASE_FIRST_RETRY_MS = 25;
const WRITE_LEASE_MAX_RETRY_MS = 100;
const UUID_PATTERN = '[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const LEGACY_OWNER = new RegExp(`^([1-9]\\d*)(?: (${UUID_PATTERN}))?$`);
const CLAIM_PREFIX = 'kiki-space-preferences-v1 ';
const CLAIM = new RegExp(`^${CLAIM_PREFIX}${UUID_PATTERN}$`);
const CLAIM_BYTES = BigInt(CLAIM_PREFIX.length + 36);

function busy(cause?: unknown): Error {
  return new Error('Another space update is in progress; retry after it finishes', { cause });
}

function errno(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

async function identity(path: string): Promise<BigIntStats | undefined> {
  return lstat(path, { bigint: true }).catch((error: unknown) => {
    if (errno(error) !== 'ENOENT') throw error;
    return undefined;
  });
}

function sameEntry(left: BigIntStats, right: BigIntStats | undefined): boolean {
  return right !== undefined && left.ino !== 0n && left.dev === right.dev && left.ino === right.ino && left.birthtimeNs === right.birthtimeNs;
}

function sameRevision(left: BigIntStats, right: BigIntStats | undefined): boolean {
  return right !== undefined && sameEntry(left, right) && left.ctimeNs === right.ctimeNs && left.mtimeNs === right.mtimeNs;
}

function predatesBoot(entry: BigIntStats): boolean {
  const uptimeMs = uptime() * 1000;
  if (!Number.isFinite(uptimeMs) || uptimeMs <= 0) return false;
  const beforeBoot = BigInt(Math.trunc(Date.now() - uptimeMs - LEGACY_BOOT_MARGIN_MS)) * 1_000_000n;
  return [entry.birthtimeNs, entry.ctimeNs, entry.mtimeNs].every((time) => time > 0n && time < beforeBoot);
}

function processIsGone(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid === process.pid) return false;
  try { process.kill(pid, 0); return false; }
  catch (error) { return errno(error) === 'ESRCH'; }
}

async function reclaimLegacyLock(lock: string, entry: BigIntStats): Promise<(() => Promise<void>) | undefined> {
  if (!entry.isDirectory()) throw busy();
  const entries = await readdir(lock);
  if (entries.length === 0) {
    if (!predatesBoot(entry) || !sameRevision(entry, await identity(lock))) throw busy();
    await rmdir(lock);
    return;
  }
  if (entries.length !== 1 || entries[0] !== 'owner') throw busy();
  const owner = join(lock, 'owner');
  const ownerEntry = await identity(owner);
  if (!ownerEntry?.isFile() || ownerEntry.size > 128n) throw busy();
  const match = LEGACY_OWNER.exec((await readFile(owner, 'utf8')).trim());
  if (match === null || !processIsGone(Number(match[1])) || !sameRevision(ownerEntry, await identity(owner)) || !sameRevision(entry, await identity(lock))) throw busy();

  const stale = `${lock}.stale-${match[2] ?? match[1]}`;
  if (await identity(stale) !== undefined) throw busy();
  await rename(lock, stale);
  const staleOwner = join(stale, 'owner');
  if (!sameEntry(entry, await identity(stale)) || !sameRevision(ownerEntry, await identity(staleOwner))) throw busy();
  return async () => {
    if (!sameEntry(entry, await identity(stale)) || !sameRevision(ownerEntry, await identity(staleOwner))) return;
    await unlink(staleOwner);
    await rmdir(stale);
  };
}

async function readClaim(path: string, entry: BigIntStats | undefined): Promise<string | undefined> {
  if (!entry?.isFile() || entry.size !== CLAIM_BYTES) return undefined;
  const content = await readFile(path, 'utf8').catch((error: unknown) => {
    if (errno(error) !== 'ENOENT') throw error;
    return undefined;
  });
  return content !== undefined && CLAIM.test(content) ? content : undefined;
}

async function publishClaim(lock: string, token: string): Promise<(() => Promise<void>) | undefined> {
  const candidate = `${lock}.claim-${randomUUID()}`;
  const handle = await open(candidate, 'wx', 0o600);
  let removeQuarantine: (() => Promise<void>) | undefined;
  try {
    try { await handle.writeFile(token); await handle.sync(); }
    finally { await handle.close(); }

    const current = await identity(lock);
    if (current !== undefined) {
      const previousClaim = await readClaim(lock, current);
      if (previousClaim === undefined) removeQuarantine = await reclaimLegacyLock(lock, current);
      else if (await readClaim(lock, await identity(lock)) !== previousClaim) throw busy();
    }
    await rename(candidate, lock);
    return removeQuarantine;
  } catch (error) {
    try { await rm(candidate, { force: true }); }
    finally { await removeQuarantine?.(); }
    throw error;
  }
}

async function acquireWriterLease(lease: DatabaseSync): Promise<void> {
  const deadline = performance.now() + WRITE_LEASE_WAIT_MS;
  let retryMs = WRITE_LEASE_FIRST_RETRY_MS;
  for (;;) {
    try { lease.exec('BEGIN IMMEDIATE'); return; }
    catch (error) {
      const code = (error as { errcode?: number }).errcode;
      const primary = code === undefined ? undefined : code & 0xff;
      if (primary !== 5 && primary !== 6) throw error;
      const remainingMs = deadline - performance.now();
      if (remainingMs > 0) await delay(Math.min(retryMs, remainingMs));
      if (performance.now() >= deadline) throw busy(error);
      retryMs = Math.min(retryMs * 2, WRITE_LEASE_MAX_RETRY_MS);
    }
  }
}

/** Serializes preference transactions under one main home. SQLite releases the writer lease on exit.
 * A recovered legacy owner's quarantine stays occupied until the new claim is released. Stop older
 * servers before upgrading; their stale-lock recovery does not participate in the SQLite lease. */
export async function withSpacePreferencesLock<T>(main: string, work: () => Promise<T>): Promise<T> {
  const lock = join(main, '.space-preferences-lock');
  const lease = new DatabaseSync(`${lock}.sqlite`, { timeout: 0 });
  try {
    await acquireWriterLease(lease);
    const token = `${CLAIM_PREFIX}${randomUUID()}`;
    let removeQuarantine: (() => Promise<void>) | undefined;
    try {
      removeQuarantine = await publishClaim(lock, token);
    } catch (error) {
      if (['ENOENT', 'EEXIST', 'EISDIR', 'ENOTDIR', 'ENOTEMPTY', 'EACCES', 'EPERM', 'EBUSY'].includes(errno(error) ?? '')) throw busy(error);
      throw error;
    }
    try { return await work(); }
    finally {
      try {
        if (await readClaim(lock, await identity(lock)) === token) await rm(lock, { force: true });
      } finally {
        await removeQuarantine?.();
      }
    }
  } finally {
    lease.close();
  }
}
