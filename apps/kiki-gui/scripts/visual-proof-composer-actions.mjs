import assert from 'node:assert/strict';
import { join } from 'node:path';
import { zh } from '../../../packages/session-core/src/i18n/zh.ts';
import { FIXTURE_TOKEN } from './fixture-server.mjs';
import { applyFixtureTheme } from './lib/theme-preference.mjs';

const INPUT = '[data-composer-input][contenteditable="true"]';
const SEND = '[data-send-timing-root] > button:first-child';
const STOP = '[data-composer-action-buttons] > button:has([data-icon="stop"])';

async function exercise({ page, view, outputDir, serverUrl }) {
  await page.request.post(new URL('/__control', serverUrl).href, {
    headers: { authorization: `Bearer ${FIXTURE_TOKEN}` }, data: { action: 'scenario', name: 'composer-actions' },
  });
  await applyFixtureTheme(serverUrl, view.theme, FIXTURE_TOKEN);
  await page.reload();
  await page.locator(INPUT).waitFor();
  const suffix = `${view.theme}-${view.viewport}`;
  const shot = async (name) => {
    await page.screenshot({ path: join(outputDir, `${name}-${suffix}.png`) });
    await page.locator('[data-composer-toolbar]').screenshot({ path: join(outputDir, `${name}-toolbar-${suffix}.png`) });
  };
  const input = page.locator(INPUT);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await input.fill('A: Hold the turn for action geometry.');
  const measure = async (icon, paired = false) => {
    const geometry = await page.evaluate(({ icon, paired, sendSelector }) => {
      const toolbar = document.querySelector('[data-composer-toolbar]');
      const actions = document.querySelector('[data-composer-actions]');
      const pair = document.querySelector('[data-composer-action-buttons]');
      const send = document.querySelector(sendSelector);
      const glyph = send.querySelector(`[data-icon="${icon}"]`);
      const box = (el) => { const rect = el.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right }; };
      const buttons = [...pair.querySelectorAll(':scope > button, [data-send-timing-root] > button:first-child')].map(box);
      const meter = document.querySelector('[data-context-meter]');
      const permission = document.querySelector('[data-status-segment="permission"]');
      return {
        send: box(send), glyph: box(glyph), buttons,
        pairGap: getComputedStyle(pair).gap,
        meterGap: getComputedStyle(actions).gap,
        permissionGap: getComputedStyle(toolbar).gap,
        rightPadding: getComputedStyle(toolbar).paddingRight,
        innerRightGap: toolbar.getBoundingClientRect().right - send.getBoundingClientRect().right,
        meter: meter ? box(meter) : null,
        permission: permission ? box(permission) : null,
        actualPairGap: paired ? buttons.at(-1).x - buttons.at(-2).right : null,
      };
    }, { icon, paired, sendSelector: SEND });
    assert.equal(geometry.send.width, 28);
    assert.equal(geometry.send.height, 28);
    const plus = await page.locator('[data-add-menu-trigger]').boundingBox();
    assert.equal(plus.width, geometry.send.width);
    assert.equal(plus.height, geometry.send.height);
    assert.equal(plus.y, geometry.send.y);
    assert.equal(geometry.glyph.width, 14);
    assert.equal(geometry.glyph.height, 14);
    assert.equal(geometry.pairGap, '6px');
    assert.equal(geometry.meterGap, '12px');
    assert.equal(geometry.permissionGap, '8px');
    assert.equal(geometry.rightPadding, '10px');
    assert.equal(geometry.innerRightGap, 10);
    assert.ok(geometry.meter && geometry.permission);
    assert.equal(geometry.buttons[0].x - geometry.meter.right, 12);
    assert.equal(geometry.meter.x - geometry.permission.right, 8);
    if (paired) {
      assert.equal(geometry.actualPairGap, 6);
      for (const button of geometry.buttons) {
        assert.equal(button.width, 28);
        assert.equal(button.height, 28);
      }
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    return geometry;
  };
  await measure('arrowRight');
  await shot('actions-idle');
  await page.locator(SEND).click();
  await page.locator(STOP).waitFor();
  await input.fill('B: Queue this message.');
  const busy = await measure('arrowRight', true);
  const stopGlyph = await page.locator(`${STOP} svg`).boundingBox();
  assert.equal(stopGlyph.width, 14);
  assert.equal(stopGlyph.height, 14);
  await shot('actions-busy');
  // Choose the explicit queue timing, independent of the user's default.
  await page.locator(SEND).focus();
  await page.keyboard.press('ArrowDown');
  await page.locator('[data-send-timing="agent_idle"], [data-send-timing="default"]').first().click();
  const queueToggle = page.locator('[data-header-toggle="queue"]');
  await queueToggle.waitFor();
  if (!(await page.locator('[data-queue-strip]').isVisible())) await queueToggle.click();
  const row = page.locator('[data-queue-item]').filter({ hasText: 'B: Queue this message.' });
  await row.waitFor();
  await row.hover();
  await row.getByRole('button', { name: zh['sv.queueEditAria'], exact: true }).click();
  await page.locator('[data-composer-action-buttons] [data-icon="trash"]').waitFor();
  assert.equal(await page.locator('[data-header-backdrop]').count(), 0, 'Pinned queue editing must not cover its composer');
  await input.fill('B: Revised queued message.');
  await measure('check', true);
  const trash = await page.locator('[data-composer-action-buttons] [data-icon="trash"]').boundingBox();
  assert.equal(trash.width, 14);
  assert.equal(trash.height, 14);
  await shot('actions-queue-edit');
  await page.locator(SEND).click();
  await page.locator(STOP).waitFor();
  const backdrop = page.locator('[data-header-backdrop]');
  if (await backdrop.isVisible()) {
    await backdrop.click({ position: { x: 20, y: 20 } });
    await page.locator('[data-composer-header][data-header-open]').waitFor({ state: 'detached' });
  }
  await input.fill('Another queued draft.');
  const restored = await measure('arrowRight', true);
  assert.equal(restored.send.x, busy.send.x);
  await page.locator(STOP).click();
  await page.locator(STOP).waitFor({ state: 'detached' });
  await shot('actions-stopped');
  assert.deepEqual(errors, []);
  console.log(`[check] ${suffix}: 28px action boxes, 14px glyphs, 6px pair / 12px context / 8px permission gaps, 10px right inset; send, queue edit and stop passed`);
}

export default {
  name: 'composer-actions', scenario: 'composer-actions', vite: true,
  routes: [{ name: 'composer-actions', path: '/s/session_fixture_context_ring', waitFor: INPUT, setup: async (context) => {
    try { await exercise(context); }
    catch (error) {
      console.error(error.stack ?? error);
      await context.page.screenshot({ path: join(context.outputDir, `FAIL-${context.view.theme}-${context.view.viewport}.png`) });
      throw error;
    }
  } }],
  matrix: { themes: ['light', 'dark'], locales: ['zh'], viewports: ['wide', 'narrow'] },
};
