/**
 * Resident session-SSH walker (fixture `ssh-composer-regression`):
 *
 *   /new: preselect a host in the ＋ menu, see the strip, send. The created
 *   session already has the host (real PUT before the first message), the
 *   first prompt carries no host ref, the timeline draws no per-message host
 *   row, and the strip is still there afterwards.
 *   The joined list is read back from the server on reload and on a switch to
 *   another session, and unjoining takes effect immediately.
 *   A second send in the same session repeats none of the above.
 *
 * 1440 and 390. Shots go to KIKI_PROOF_OUTPUT_DIR (default
 * .tmp/visual-proof/<run-id>), prefixed with the proof locale.
 */

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProof } from '../proof/runner.mjs';

const assert = (value, message) => { if (!value) throw new Error(message); };
const input = '[data-composer-input][contenteditable="true"]';
const result = await runProof({
  root: join(dirname(fileURLToPath(import.meta.url)), '..'),
  argv: process.argv.slice(2), label: 'ssh-composer-regression', workers: 1, jobTimeoutMs: 120_000,
  scenarios: [{ name: 'ssh-composer-regression', fixture: 'ssh-composer-regression', run: async ({ page, shot, control, link, view }) => {
    const strip = page.locator('[data-composer-ssh-strip]');
    const summary = strip.locator('[data-composer-ssh-summary]');
    const popup = page.locator('[data-composer-ssh-list]');
    const chip = popup.locator('[data-composer-ssh-chip="gpu-box"]');
    // A fresh /new has no session and no pick: no SSH line at all, and the
    // ＋ menu is already the way in.
    await page.waitForSelector('[data-add-menu-trigger]');
    assert((await page.locator('[data-composer-ssh-strip]').count()) === 0, '/new drew an SSH strip with nothing joined');
    assert((await page.locator('text=/SSH\\s*0/').count()) === 0, '/new shows a zero-count SSH line');
    await shot('new-no-ssh-line');

    await page.click('[data-add-menu-trigger]');
    await page.waitForSelector('[data-add-menu-ssh]');
    await shot('new-plus-ssh');
    await page.click('[data-add-menu-ssh]');
    await page.locator('[data-composer-ssh-host="gpu-box"] > button').click();
    await page.waitForSelector('[data-composer-ssh-switch="gpu-box"] [aria-checked="true"]');
    await page.click('[data-add-menu-trigger]');
    // The hero keeps the status line collapsed until the composer is active.
    await page.fill(input, 'Inspect the SSH host');
    await summary.filter({ hasText: 'GPU box' }).waitFor({ state: 'attached' });
    await shot('new-ssh-preselected-before-send');

    await page.click('[data-send-ready]');
    await page.waitForURL(/\/s\//);
    const sid = new URL(page.url()).pathname.split('/').at(-1);
    // The first message must not carry the host: the session already has it.
    await page.waitForSelector('[data-transcript-lane="user"] .bg-bubble-user');
    const inspected = await control({ action: 'session', session_id: sid });
    const text = (inspected.data.last_prompt_submission.content ?? [])
      .filter((part) => part.type === 'text').map((part) => part.text).join('\n');
    assert(!text.includes('ssh_host_refs'), `first prompt serialized a host ref: ${text}`);
    assert(!text.includes('gpu-box'), `first prompt named the host: ${text}`);
    assert((await page.locator('[data-user-ssh-host]').count()) === 0, 'timeline drew a per-message host row');
    assert((await page.locator('.bg-bubble-user').first().textContent()).includes('Inspect the SSH host'), 'first message missing');

    // Resident: the strip reads the joined list back after the send. The
    // handoff runs before the session view mounts its own strip, so wait on
    // the control itself; the card may be taken over by a decision, which
    // hides the strip from view without removing it. The chip carries the host
    // ID as its attribute and the host NAME as its text, so match on the id.
    await page.waitForSelector('[data-composer-ssh-strip]');
    await summary.filter({ hasText: 'GPU box' }).waitFor();
    await shot('session-ssh-resident-after-send');

    await page.fill(input, 'Now the build');
    await page.click('[data-send-ready]');
    await page.locator('[data-transcript-lane="user"]').getByText('Now the build', { exact: true }).waitFor();
    const afterSecond = await control({ action: 'session', session_id: sid });
    const secondText = (afterSecond.data.last_prompt_submission.content ?? [])
      .filter((part) => part.type === 'text').map((part) => part.text).join('\n');
    assert(secondText.includes('Now the build') && !secondText.includes('ssh_host_refs') && !secondText.includes('gpu-box'), 'Second prompt must not carry SSH context');
    assert((await page.locator('[data-user-ssh-host]').count()) === 0, 'timeline drew a host row on the second message');
    await summary.filter({ hasText: 'GPU box' }).waitFor();

    // The strip opens its own list without a second page.
    await page.click('[data-composer-ssh-toggle]');
    await page.waitForSelector('[data-composer-ssh-list] [data-composer-ssh-panel]');
    const verifyScrollablePopup = async (suffix) => {
      const scroller = popup.locator('[data-composer-ssh-host="worker-24"]').locator('..');
      const footer = popup.locator('[data-composer-ssh-manage]');
      await scroller.waitFor();
      const initial = await footer.boundingBox();
      assert(initial && initial.y >= 0 && initial.y + initial.height <= (page.viewportSize()?.height ?? 0), 'SSH footer clipped by viewport');
      const scrollable = await scroller.evaluate((node) => node.scrollHeight > node.clientHeight && ['auto', 'scroll'].includes(getComputedStyle(node).overflowY));
      assert(scrollable, 'SSH host list is not independently scrollable');
      await shot(`ssh-list-top${suffix}`);
      await scroller.hover();
      await page.mouse.wheel(0, 2000);
      await page.waitForFunction(() => document.querySelector('[data-composer-ssh-host="worker-24"]')?.parentElement.scrollTop > 0);
      const end = await footer.boundingBox();
      assert(end && Math.abs(end.y - initial.y) < 1, 'SSH footer moved with the host list');
      await shot(`ssh-list-bottom${suffix}`);
    };
    await verifyScrollablePopup('');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-composer-ssh-list]', { state: 'detached' });

    // Reopen: the joined list comes from the server, not from this window.
    await page.goto(link(`/s/${sid}`));
    await page.waitForSelector('[data-composer-ssh-strip]');
    await summary.filter({ hasText: 'GPU box' }).waitFor({ state: 'attached' });
    await shot('session-ssh-after-reload');

    // Unjoining is authoritative at once.
    await summary.click();
    await chip.locator('[data-composer-ssh-chip-remove]').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-composer-ssh-chip]').length === 0, null, { timeout: 15_000 });
    // The last host leaving takes the whole strip: a session with no SSH
    // context gets no SSH line, not an "SSH 0" the reader has to clear.
    await page.waitForSelector('[data-composer-ssh-strip]', { state: 'detached', timeout: 15_000 });
    assert((await page.locator('[data-user-ssh-host]').count()) === 0, 'timeline drew a host row');
    assert((await page.locator('text=/SSH\\s*0/').count()) === 0, 'a zero-count SSH line is still on screen');
    // The way back in survives: the ＋ menu still opens the host list.
    await page.click('[data-add-menu-trigger]');
    await page.waitForSelector('[data-add-menu-ssh]');
    await shot('session-ssh-after-unjoin');
    await page.keyboard.press('Escape');

    // Another session shows its own list: switching re-reads the server.
    await page.goto(link('/s/session_ssh_hosts'));
    await summary.filter({ hasText: '+2' }).waitFor();
    await page.fill(input, 'Check the joined hosts');
    await shot('existing-session-ssh-before-send');
    await page.click('[data-send-ready]');
    await page.waitForFunction(() => document.querySelectorAll('[data-transcript-lane="user"] .bg-bubble-user').length >= 1, null, { timeout: 15_000 });
    await summary.filter({ hasText: '+2' }).waitFor();
    assert((await page.locator('[data-user-ssh-host]').count()) === 0, 'timeline drew a host row');
    await shot('existing-session-ssh-after-send');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    await page.locator('[data-composer-ssh-toggle]').click();
    await verifyScrollablePopup('-390');

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(link('/new'));
    await page.waitForSelector('[data-add-menu-trigger]');
    await page.click('[data-add-menu-trigger]');
    await page.waitForSelector('[data-add-menu-ssh]');
    await page.click('[data-add-menu-ssh]');
    await page.locator('[data-composer-ssh-host="gpu-box"] > button').click();
    await page.click('[data-add-menu-trigger]');
    await page.fill(input, 'Inspect the SSH host');
    await summary.filter({ hasText: 'GPU box' }).waitFor({ state: 'attached' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    await shot('new-ssh-strip-mobile');
  }}],
});
if (result.failed.length > 0) process.exitCode = 1;
