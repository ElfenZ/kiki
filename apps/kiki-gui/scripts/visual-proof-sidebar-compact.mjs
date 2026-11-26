import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProof } from '../proof/runner.mjs';

const result = await runProof({
  root: resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  argv: process.argv.slice(2),
  label: 'sidebar-compact',
  scenarios: [{
    name: 'sidebar-compact',
    fixture: 'sidebar-compact',
    matrix: ['theme', 'width'],
    async run({ page, view, link, shot }) {
      const narrow = view.width < 640;
      await page.evaluate((phone) => {
        localStorage.setItem('kiki.layout', JSON.stringify({ groupBy: 'workspace', sortBy: 'updated-desc', sidebarMode: 'sessions', sidebarCollapsed: false, sidebarWidth: phone ? 220 : 300 }));
      }, narrow);
      await page.goto(link('/s/session_compact_0'));
      if (narrow) await page.locator('button[aria-controls="app-sidebar"]').tap();
      const sidebar = page.locator('[data-session-sidebar]:visible');
      const current = sidebar.locator('[data-session-row="session_compact_0"] button[aria-current="page"]');
      await current.waitFor();
      if (!narrow) await page.mouse.move(view.width - 1, 100);
      const list = sidebar.locator('[data-session-list]');
      const geometry = await list.evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        const rows = [...node.querySelectorAll('[data-session-row]')].map((row) => row.getBoundingClientRect());
        return {
          heights: [...new Set(rows.map((row) => row.height))],
          visible: rows.filter((row) => row.top >= bounds.top && row.bottom <= bounds.bottom).length,
          overflow: node.scrollWidth > node.clientWidth,
        };
      });
      console.log(`[sidebar-geometry] ${JSON.stringify({ ...view, ...geometry })}`);
      assert.equal(geometry.overflow, false);
      assert.ok(geometry.visible >= 4);
      assert.equal(await list.locator('[data-session-group-current]').count(), 1);
      const dimensions = () => list.evaluate((node) => ({
        width: node.clientWidth,
        scrollable: node.scrollHeight > node.clientHeight + 1,
        gutter: getComputedStyle(node).scrollbarGutter,
      }));
      const wideList = await dimensions();
      assert.equal(wideList.gutter, 'stable');
      assert.equal(wideList.scrollable, true);
      if (narrow) {
        assert.equal(await current.locator('[data-session-time]').isVisible(), false);
        assert.equal(await current.locator('[data-session-time-touch]').isVisible(), true);
        await shot('g03-sidebar-phone');
      } else {
        await shot('g03-sidebar-with-scrollbar');
        const row = list.locator('[data-session-row="session_compact_1"]');
        const title = row.locator('[data-session-title]');
        const before = await title.boundingBox();
        await row.hover();
        assert.deepEqual(await title.boundingBox(), before, 'Hover must not shift or shrink the title');
        assert.match(await title.evaluate((node) => getComputedStyle(node).maskImage), /linear-gradient/);
        assert.equal(await row.locator('[data-sidebar-row-actions]').evaluate((node) => getComputedStyle(node).pointerEvents), 'auto');
        await shot('g03-sidebar-hover');
        await row.locator(':scope > button').click({ modifiers: ['Control'] });
        assert.equal(await row.getAttribute('data-session-selected'), 'true');
        await page.mouse.move(view.width - 1, 100);
        await shot('g03-sidebar-selected');
        await list.locator('[data-session-group="wd_other_000000000002"]').click();
        const shortList = await dimensions();
        assert.equal(shortList.scrollable, false);
        assert.equal(shortList.width, wideList.width, 'List width must not change as a scrollbar becomes unnecessary');
        await shot('g03-sidebar-without-scrollbar');
      }
    },
  }],
});
if (result.failed.length > 0) process.exitCode = 1;
