import assert from 'node:assert/strict';

const route = '/s/session_inbox_recent_read';

function checkActions(node) {
  const actions = node.querySelector('[data-sidebar-row-actions]');
  const title = node.querySelector('.sidebar-row-title');
  const mask = getComputedStyle(title).maskImage;
  const cover = Number(mask.match(/([\d.]+)px/)?.[1]);
  return {
    start: actions.getBoundingClientRect().left,
    coverEnd: title.getBoundingClientRect().right - cover,
    width: actions.getBoundingClientRect().width,
    pointerEvents: getComputedStyle(actions).pointerEvents,
    input: document.documentElement.dataset.input,
  };
}

async function openSessions(page) {
  await page.evaluate(() => {
    const layout = JSON.parse(localStorage.getItem('kiki.layout') ?? '{}');
    localStorage.setItem('kiki.layout', JSON.stringify({ ...layout, sidebarMode: 'sessions', groupBy: 'workspace', sidebarCollapsed: false, sidebarWidth: 300 }));
  });
  await page.reload();
  const row = page.locator('[data-session-row="session_inbox_recent_read"]');
  await row.waitFor();
  return row;
}

export default {
  name: 'sidebar-compact',
  matrix: { themes: ['light'], locales: ['zh'], viewports: ['wide'] },
  routes: ['mouse', 'touch'].flatMap((input) => [
    {
      name: `sessions-${input}`,
      path: route,
      async setup({ page }) {
        const row = await openSessions(page);
        const actions = row.locator('[data-sidebar-row-actions]');
        if (input === 'mouse') {
          assert.equal(await actions.evaluate((node) => getComputedStyle(node).pointerEvents), 'none');
          await row.hover();
          const info = await row.evaluate(checkActions);
          assert.equal(info.input, input);
          assert.equal(info.width, 56);
          assert.ok(Math.abs(info.coverEnd - info.start) < 1, JSON.stringify(info));
        } else {
          await page.evaluate(() => document.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' })));
          assert.equal(await actions.evaluate((node) => node.getBoundingClientRect().width), 44);
          assert.equal(await row.locator('[data-session-time]').isVisible(), true);
        }
        const geometry = await row.evaluate((node) => ({
          height: node.getBoundingClientRect().height,
          keyline: node.querySelector(':scope > button').getBoundingClientRect().left + 8 - node.closest('[data-session-sidebar]').getBoundingClientRect().left,
        }));
        assert.deepEqual(geometry, { height: input === 'mouse' ? 32 : 44, keyline: 18 });
      },
    },
    {
      name: `inbox-${input}`,
      path: route,
      async setup({ page }) {
        await page.locator('[data-rail-agg-inbox]').click();
        const row = page.locator('[data-inbox-row="session_inbox_done"]');
        await row.waitFor();
        if (input === 'mouse') await row.hover();
        else await page.evaluate(() => document.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' })));
        const info = await row.evaluate(checkActions);
        assert.equal(info.input, input);
        assert.equal(info.width, 3 * (input === 'mouse' ? 28 : 40));
        assert.equal(info.pointerEvents, 'auto');
        assert.ok(Math.abs(info.coverEnd - info.start) < 1, JSON.stringify(info));
      },
    },
  ]),
};
