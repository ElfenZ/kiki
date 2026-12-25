import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir, uptime } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { withSpacePreferencesLock } from '../../src/services/spacePreferences/lock';

it('waits for a short write and executes both callbacks once in sequence', async () => {
  const home = await mkdtemp(join(tmpdir(), 'kiki-space-lock-'));
  const order: string[] = [];
  let next: Promise<PromiseSettledResult<void>[]> | undefined;
  try {
    await withSpacePreferencesLock(home, async () => {
      order.push('first started');
      next = Promise.allSettled([withSpacePreferencesLock(home, async () => {
        order.push('second wrote');
      })]);
      await delay(75);
      order.push('first finished');
    });
    expect(await next).toEqual([{ status: 'fulfilled', value: undefined }]);
    expect(order).toEqual(['first started', 'first finished', 'second wrote']);
  } finally {
    await next;
    await rm(home, { recursive: true, force: true });
  }
});

it('bounds a competing process’s wait without blocking timers and lets a pending writer recover on exit', async () => {
  const home = await mkdtemp(join(tmpdir(), 'kiki-space-lock-'));
  const lock = join(home, '.space-preferences-lock');
  const state = join(home, 'test-state');
  await mkdir(lock);
  const processes = ['first', 'second'].map((value) => spawn(process.execPath, ['--input-type=module', '-e', `
    import { once } from 'node:events';
    import { promises as fs } from 'node:fs';
    import { writeFile } from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    import { join } from 'node:path';
    const [moduleUrl, home, value, time] = process.argv.slice(1);
    fs.link = async () => { throw Object.assign(new Error('Hard links are unsupported'), { code: 'ENOTSUP' }); };
    syncBuiltinESMExports();
    const { withSpacePreferencesLock } = await import(moduleUrl);
    const start = once(process, 'message');
    process.send('ready');
    await start;
    Date.now = () => Number(time);
    const started = performance.now();
    let timerAdvanced = false;
    const timer = setTimeout(() => { timerAdvanced = true; }, 20);
    try {
      await withSpacePreferencesLock(home, async () => {
        await writeFile(join(home, 'test-state'), value, { flag: 'wx' });
        process.send({ status: 'entered' });
        await once(process, 'message');
        process.exit(0);
      });
    } catch (error) {
      process.send({ status: 'failed', message: error.message, elapsedMs: performance.now() - started, timerAdvanced });
    } finally {
      clearTimeout(timer);
    }
    process.disconnect();
  `, new URL('../../src/services/spacePreferences/lock.ts', import.meta.url).href, home, value,
  String(Date.now() + uptime() * 1_000 + 39 * 86_400_000)], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }));
  const exits = processes.map((child) => once(child, 'exit'));
  const nextMessages = () => processes.map((child, index) => Promise.race([
    once(child, 'message').then(([message]) => message),
    exits[index]!.then(([code]) => { throw new Error(`Lock fixture exited without a result (${code})`); }),
  ]));
  try {
    expect(await Promise.all(nextMessages())).toEqual(['ready', 'ready']);
    const messages = nextMessages();
    for (const child of processes) child.send('start');
    const results = await Promise.all(messages);
    expect(results.map((result) => result.status).toSorted()).toEqual(['entered', 'failed']);
    const winner = results.findIndex((result) => result.status === 'entered');
    const blocked = results[1 - winner];
    expect(blocked).toMatchObject({ message: 'Another space update is in progress; retry after it finishes', timerAdvanced: true });
    expect(blocked.elapsedMs).toBeGreaterThanOrEqual(950);
    expect(blocked.elapsedMs).toBeLessThan(3_000);
    expect(await readFile(state, 'utf8')).toBe(['first', 'second'][winner]);
    expect((await stat(lock)).isFile()).toBe(true);
    await expect(mkdir(lock)).rejects.toMatchObject({ code: 'EEXIST' });
    const recovery = withSpacePreferencesLock(home, () => writeFile(state, 'retry'));
    processes[winner]!.send('exit');
    await Promise.all([...exits, recovery]);
    expect(await readFile(state, 'utf8')).toBe('retry');
    await expect(stat(lock)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await readdir(home)).filter((name) => name.startsWith('.space-preferences-lock'))).toEqual(['.space-preferences-lock.sqlite']);
  } finally {
    for (const child of processes) if (child.exitCode === null && child.signalCode === null) child.kill();
    await Promise.allSettled(exits);
    await rm(home, { recursive: true, force: true });
  }
});

it('blocks the recovered owner’s delayed rename and keeps other writers out if a legacy reaper moves the claim', async () => {
  const home = await mkdtemp(join(tmpdir(), 'kiki-space-lock-'));
  const lock = join(home, '.space-preferences-lock');
  const owner = randomUUID();
  const quarantine = `${lock}.stale-${owner}`;
  const replacement = `kiki-space-preferences-v1 ${randomUUID()}`;
  try {
    const dead = spawnSync(process.execPath, ['-e', '']);
    expect(dead.status).toBe(0);
    await mkdir(lock);
    await writeFile(join(lock, 'owner'), `${dead.pid} ${owner}`);
    await withSpacePreferencesLock(home, async () => {
      expect(await readFile(join(quarantine, 'owner'), 'utf8')).toBe(`${dead.pid} ${owner}`);
      await expect(rename(lock, quarantine)).rejects.toHaveProperty('code');
      expect((await stat(lock)).isFile()).toBe(true);
      await rename(lock, `${lock}.stale-delayed`);
      await expect(withSpacePreferencesLock(home, async () => {
        throw new Error('Second writer entered the critical section');
      })).rejects.toThrow('Another space update is in progress');
      await writeFile(lock, replacement);
    });
    expect(await readFile(lock, 'utf8')).toBe(replacement);
    await expect(stat(quarantine)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
