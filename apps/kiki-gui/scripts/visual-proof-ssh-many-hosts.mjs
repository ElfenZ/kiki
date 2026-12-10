import assert from 'node:assert/strict';
import { join } from 'node:path';
import { hosts, SID } from '../fixtures/ssh-composer-many-hosts.scenario.mjs';

const panel = '[data-composer-ssh-panel]';
const addTrigger = '[data-add-menu-trigger]';
const residentTrigger = '[data-composer-ssh-toggle]';

export default {
  name: 'ssh-many-hosts',
  scenario: 'ssh-composer-many-hosts',
  vite: true,
  matrix: { locales: ['zh-CN'], themes: ['light'], viewports: ['wide', 'narrow'] },
  routes: [{
    name: 'ssh-hosts-resident-bottom',
    path: `/s/${SID}`,
    waitFor: residentTrigger,
    async setup({ page, view, outputDir }) {
      if (view.viewport === 'narrow') await page.setViewportSize({ width: 320, height: 660 });
      const problems = [];
      for (const [name, trigger, popup] of [
        ['add', addTrigger, '[data-add-panel="ssh"]'],
        ['resident', residentTrigger, '[data-composer-ssh-list]'],
      ]) {
        await page.locator(trigger).click();
        if (name === 'add') await page.locator('[data-add-menu-ssh]').click();
        const surface = page.locator(popup);
        const sshPanel = surface.locator(panel);
        const lastRow = sshPanel.locator(`[data-composer-ssh-host="${hosts.at(-1).id}"]`);
        await lastRow.waitFor({ state: 'attached' });
        const measure = () => sshPanel.evaluate((node) => {
          const list = node.querySelector('[data-composer-ssh-host]').parentElement;
          const bounds = node.closest('[data-composer-ssh-list], [data-add-panel]').getBoundingClientRect();
          const controls = [...node.querySelectorAll('[data-composer-ssh-new], [data-composer-ssh-manage], :scope > p:last-child')];
          const rects = controls.map((control) => control.getBoundingClientRect());
          const shown = rects.every((rect, index) => rect.bottom <= Math.min(bounds.bottom + 1, innerHeight)
            && rect.top >= Math.max(bounds.top - 1, 0)
            && rect.height > 0
            && controls[index].contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)));
          return {
            fitsViewport: bounds.left >= 7 && bounds.right <= innerWidth - 7,
            popup: [bounds.left, bounds.right],
            shown: controls.length === 3 && shown,
            tops: rects.map((rect) => Math.round(rect.top)),
            scrollable: list.clientHeight > 0 && list.scrollHeight > list.clientHeight && getComputedStyle(list).overflowY === 'auto',
            scrollTop: list.scrollTop,
          };
        });
        const before = await measure();
        await page.screenshot({ path: join(outputDir, `ssh-hosts-${name}-top--${view.viewport}.png`), animations: 'disabled' });
        if (before.scrollable) {
          const rows = lastRow.locator('..');
          await rows.hover();
          await page.mouse.wheel(0, 2500);
          await page.waitForFunction((selector) => {
            const list = document.querySelector(selector)?.parentElement;
            return list !== undefined && list.scrollHeight - list.clientHeight - list.scrollTop <= 1;
          }, `${popup} [data-composer-ssh-host]`);
        }
        const after = await measure();
        console.log(`[ssh-hosts] ${view.viewport}/${name}: ${JSON.stringify({ before, after })}`);
        if (!before.fitsViewport) problems.push(`${name}: popup exceeds the viewport margins`);
        if (!before.shown || !before.scrollable || !after.shown || after.scrollTop <= 0
          || before.tops.some((top, index) => Math.abs(top - after.tops[index]) > 1)) {
          problems.push(`${name}: actions and hint must stay visible while the host list scrolls`);
        }
        if (name === 'add') {
          await page.screenshot({ path: join(outputDir, `ssh-hosts-add-bottom--${view.viewport}.png`), animations: 'disabled' });
          await page.keyboard.press('Escape');
          if (await page.locator('[data-add-panel="root"]').count() > 0) await page.keyboard.press('Escape');
          await page.locator('[data-add-panel]').waitFor({ state: 'hidden' });
        }
      }
      assert.deepEqual(problems, []);
    },
  }],
};
