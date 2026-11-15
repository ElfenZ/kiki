import assert from 'node:assert/strict';
import { join } from 'node:path';

const before = process.env.KIKI_PROOF_EXPECT_OLD_ROOM_TIMES === '1';
const items = [false, true].map((busy) => ({
  kind: 'room', id: busy ? 'facts-room' : 'quiet-room', title: busy ? '有运行状态的房间' : '没有附加状态的房间',
  workspace: 'C:/fixture/api', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  lastSeq: 0, memberCount: 2, busy, needsYou: false, pendingInteraction: 'none', failed: false, pinned: false, archived: false,
}));

async function exercise({ page: seed, view, outputDir, serverUrl }) {
  for (const touch of [false, true]) {
    const context = await seed.context().browser().newContext({
      viewport: { width: 1440, height: 900 }, hasTouch: touch, reducedMotion: 'reduce',
      storageState: await seed.context().storageState(),
    });
    try {
      const page = await context.newPage();
      await page.route('**/api/rooms/items**', route => route.fulfill({ json: { code: 0, msg: 'success', data: items, request_id: 'room-proof' } }));
      const entry = new URL(seed.url());
      entry.searchParams.set('server', serverUrl);
      entry.searchParams.set('token', 'kiki-fixture-token');
      await page.goto(entry.href);
      await page.locator('[data-room-row="quiet-room"]').waitFor();
      await page.locator('[data-view-menu-toggle]').click();
      await page.locator('[data-view-menu] [data-group-by="workspace"]').click();
      await page.keyboard.press('Escape');
      await page.mouse.move(1400, 880);
      const readings = await page.evaluate(() => ['quiet-room', 'facts-room'].map(id => {
        const row = document.querySelector(`[data-room-row="${id}"]`);
        const times = [...row.querySelectorAll('[data-room-time], [data-room-time-touch]')];
        const visible = times.filter(el => getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0);
        return { id, count: times.length, visible: visible.length, titleTime: row.querySelector('[data-room-title] [data-room-time]') !== null };
      }));
      console.log(`[room-times] ${view.theme} touch=${touch} ${JSON.stringify(readings)}`);
      if (before) {
        assert.deepEqual(readings.map(r => r.visible), touch ? [0, 1] : [1, 2]);
      } else {
        assert.deepEqual(readings.map(r => [r.count, r.visible, r.titleTime]), [[1, 1, false], [1, 1, false]]);
        for (const id of ['quiet-room', 'facts-room']) {
          await page.locator(`[data-room-row="${id}"]`).hover();
          assert.equal(await page.locator(`[data-room-row="${id}"] [data-room-time-touch]`).evaluate(el => getComputedStyle(el).visibility), 'visible');
        }
      }
      await page.mouse.move(1400, 880);
      await page.screenshot({ path: join(outputDir, `${before ? 'before' : 'after'}-rooms-${view.theme}-${touch ? 'touch' : 'desktop'}.png`) });
      if (!before && !touch) {
        const settings = new URL(entry.href); settings.pathname = '/settings/agents';
        await page.goto(settings.href);
        await page.locator('[data-settings-card] h2.font-display').first().waitFor();
        const fonts = await page.evaluate(async () => {
          const { applySkinVariables, variantToCssVariables } = await import('/src/lib/skins/apply.ts');
          const root = document.documentElement;
          const heading = document.querySelector('[data-settings-card] h2.font-display');
          applySkinVariables(root, variantToCssVariables(null, { fontSans: 'Arial, sans-serif' }));
          const defaults = { body: getComputedStyle(document.body).fontFamily, heading: getComputedStyle(heading).fontFamily };
          applySkinVariables(root, variantToCssVariables({ fonts: { display: 'Georgia, serif' } }, { fontSans: 'Arial, sans-serif' }));
          const explicit = { body: getComputedStyle(document.body).fontFamily, heading: getComputedStyle(heading).fontFamily };
          return { defaults, explicit };
        });
        assert.equal(fonts.defaults.heading, fonts.defaults.body);
        assert.equal(fonts.explicit.heading, 'Georgia, serif');
        assert.equal(fonts.explicit.body, 'Arial, sans-serif');
        await page.screenshot({ path: join(outputDir, `explicit-display-${view.theme}.png`) });
        console.log(`[fonts] ${view.theme} ${JSON.stringify(fonts)}`);
      }
    } finally { await context.close(); }
  }
}

export default {
  name: 'font-room-tradeoffs', scenario: 'room-thread-rows', vite: true,
  routes: [{ name: 'font-room', path: '/new', waitFor: '[data-session-sidebar]', setup: exercise }],
  matrix: { themes: ['light', 'dark'], locales: ['zh'], viewports: ['wide'] },
};
