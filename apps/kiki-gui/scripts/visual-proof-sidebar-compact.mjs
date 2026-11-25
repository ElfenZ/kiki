import assert from 'node:assert/strict';

export default {
  name: 'sidebar-compact',
  scenario: 'sidebar-compact',
  vite: true,
  routes: [{
    name: 'sidebar',
    path: '/s/session_compact_0',
    async setup({ page, view }) {
      await page.evaluate((narrow) => {
        localStorage.setItem('kiki.layout', JSON.stringify({ groupBy: 'workspace', sortBy: 'updated-desc', sidebarCollapsed: false, sidebarWidth: narrow ? 220 : 300 }));
      }, view.viewport === 'narrow');
      await page.reload({ waitUntil: 'domcontentloaded' });
      if (view.viewport === 'narrow') {
        await page.locator('[data-sidebar-menu]').click();
      }
      const sidebar = page.locator('[data-session-sidebar]:visible');
      await sidebar.locator('[data-session-row="session_compact_0"]').waitFor();
      const more = sidebar.locator('[data-session-group-more]');
      for (const button of await more.all()) await button.click();
      await sidebar.locator('[data-session-list]').evaluate((node) => { node.scrollTop = 0; });
      await page.mouse.move(700, 100);
      await page.evaluate(() => document.activeElement?.blur());
      const geometry = await sidebar.evaluate((node) => {
        const list = node.querySelector('[data-session-list]').getBoundingClientRect();
        const rows = [...node.querySelectorAll('[data-session-row] > button')].map((row) => row.getBoundingClientRect());
        return { heights: [...new Set(rows.map((row) => row.height))], visible: rows.filter((row) => row.top >= list.top && row.bottom <= list.bottom).length, twoLineCapacity: Math.floor(list.height / 48), overflow: [...node.querySelectorAll('[data-session-list], [data-primary-nav]')].some((entry) => entry.scrollWidth > entry.clientWidth), cold: node.querySelector('[data-session-row="session_compact_3"] [data-session-title]')?.className };
      });
      console.log(`[sidebar-geometry] ${JSON.stringify({ ...view, ...geometry })}`);
      await sidebar.screenshot({ path: `.tmp/sidebar-debug-${view.theme}-${view.locale}-${view.viewport}.png` });
      assert.ok(geometry.heights.every((height) => height >= 32));
      assert.equal(geometry.overflow, false);
      assert.ok(geometry.cold.includes('text-ink-faint'));
      assert.ok(geometry.visible >= 4);
      assert.equal(await sidebar.locator('[data-session-group-current="true"]').count(), 1);
      await sidebar.locator('[data-search-toggle]').click();
      await sidebar.locator('[data-search-box]').fill('release');
      await sidebar.locator('[data-search-box]').press('Escape');
      await sidebar.locator('[data-search-box]').press('Escape');
      if (view.viewport === 'narrow' && await page.locator('[data-sidebar-menu]').getAttribute('aria-expanded') !== 'true') await page.locator('[data-sidebar-menu]').click();
      await sidebar.locator('[data-filter-menu-toggle]').click();
      await page.locator('[data-status-filter="active"]').waitFor();
      await page.locator('[data-sort-by="updated-desc"]').click();
      await page.keyboard.press('Escape');
      if (view.viewport === 'narrow' && await page.locator('[data-sidebar-menu]').getAttribute('aria-expanded') !== 'true') await page.locator('[data-sidebar-menu]').click();
      if (await sidebar.locator('[data-search-box]').count() > 0) await sidebar.locator('[data-search-toggle]').click();
      await page.mouse.move(700, 100);
      await page.evaluate(() => document.activeElement?.blur());
      console.log(`[sidebar-compact] ${JSON.stringify({ ...view, ...geometry })}`);
    },
  }],
  matrix: { themes: ['light', 'dark'], locales: ['en', 'zh'], viewports: ['wide', 'narrow'] },
};
