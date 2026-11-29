import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProof } from '../proof/runner.mjs';

const result = await runProof({
  root: resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  argv: process.argv.slice(2),
  label: 'sidebar-compact',
  scenarios: [{
    name: 'sidebar-behaviors',
    fixture: 'sidebar-compact',
    async run({ page, link, shot }) {
      await page.evaluate(() => {
        localStorage.setItem('kiki.layout', JSON.stringify({ groupBy: 'workspace', sortBy: 'updated-desc', sidebarMode: 'sessions', sidebarCollapsed: false, sidebarWidth: 300 }));
      });
      await page.goto(link('/s/session_compact_0'));
      const sidebar = page.locator('[data-session-sidebar]:visible');
      const row = (index) => sidebar.locator(`[data-session-row="session_compact_${index}"]`);
      const button = (index) => row(index).locator(':scope > button');
      await button(0).click();
      assert.equal(await row(10).count(), 0, 'The first workspace starts paged');
      await sidebar.locator('[data-session-group-more="wd_current_000000000001"]').click();
      await button(12).click({ modifiers: ['Shift'] });
      await row(10).locator(':scope > button[aria-pressed="true"]').waitFor();
      assert.equal(await row(0).getAttribute('data-session-selected'), 'true');
      assert.equal(await row(12).getAttribute('data-session-selected'), 'true');
      await row(10).scrollIntoViewIfNeeded();
      await shot('g01-shift-across-workspaces-and-page');
      await button(12).click();
      await button(0).click({ modifiers: ['Shift'] });
      assert.equal(await row(0).getAttribute('data-session-selected'), 'true');
      assert.equal(await row(12).getAttribute('data-session-selected'), 'true');
      await sidebar.locator('[data-session-selection-clear]').click();
      await sidebar.locator('[data-search-toggle]').click();
      await sidebar.locator('[data-search-archived="include"]').click();
      assert.equal(await sidebar.locator('[data-search-archived="include"]').getAttribute('aria-pressed'), 'true');
      await shot('g01-search-includes-archive');
      await sidebar.locator('[data-search-archived="hide"]').click();
      await sidebar.locator('[data-search-toggle]').click();
      await sidebar.locator('[data-filter-menu-toggle]').click();
      await page.locator('[data-status-filter="unread"]').click();
      await page.keyboard.press('Escape');
      await row(2).waitFor();
      assert.equal(await sidebar.locator('[data-session-row]').count(), 1);
      await shot('g06-finished-unread-only');
      await button(2).click();
      await row(2).waitFor({ state: 'detached' });
      await shot('g06-opened-session-leaves-filter');
    },
  }, {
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
        // A workspace header keeps the same contract: the count ends the line
        // at rest, and the plus / pin cover it on hover without moving it.
        const header = list.locator('[data-session-group-header="wd_current_000000000001"]');
        const count = header.locator('[data-session-group-count]');
        const countAtRest = await count.boundingBox();
        const headerAtRest = await header.boundingBox();
        assert.ok(countAtRest !== null && headerAtRest !== null);
        assert.ok(
          headerAtRest.x + headerAtRest.width - (countAtRest.x + countAtRest.width) <= 12,
          `the count does not end the header line: ${JSON.stringify({ count: countAtRest, header: headerAtRest })}`,
        );
        const headerActions = header.locator('[data-sidebar-row-actions]');
        assert.equal(await headerActions.evaluate((node) => getComputedStyle(node).opacity), '0');
        await header.hover();
        assert.equal(await headerActions.evaluate((node) => getComputedStyle(node).opacity), '1');
        assert.equal(await headerActions.evaluate((node) => getComputedStyle(node).pointerEvents), 'auto');
        assert.deepEqual(await count.boundingBox(), countAtRest, 'Hover must not move the count');
        await shot('g03-sidebar-group-hover');
        const plus = header.locator('[data-session-group-new]');
        const pin = header.locator('[data-session-group-pin]');
        const plusBox = await plus.boundingBox();
        const pinBox = await pin.boundingBox();
        assert.ok(plusBox !== null && pinBox !== null);
        // The actions end on the count's right edge: one trailing slot, shared.
        assert.ok(
          Math.abs((pinBox.x + pinBox.width) - (countAtRest.x + countAtRest.width)) <= 12,
          `the actions do not end on the count slot: ${JSON.stringify({ pin: pinBox, count: countAtRest })}`,
        );
        await page.mouse.move(view.width - 1, 100);
        await shot('g03-sidebar-group-rest');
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
