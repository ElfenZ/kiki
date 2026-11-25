import assert from 'node:assert/strict';
import { join } from 'node:path';
import { en } from '../../../packages/session-core/src/i18n/en.ts';
import { zh } from '../../../packages/session-core/src/i18n/zh.ts';
import { FIXTURE_TOKEN } from './fixture-server.mjs';
import { applyFixtureTheme } from './lib/theme-preference.mjs';

const INPUT = '[data-composer-input][contenteditable="true"]';
const SEND = '[data-send-timing-root] > button[data-send-ready]';

async function exercise({ page, view, outputDir, serverUrl }) {
  const t = view.locale === 'zh' ? zh : en;
  const suffix = `${view.theme}-${view.locale}-${view.viewport}`;
  const shot = async (name) => page.screenshot({ path: join(outputDir, `${name}-${suffix}.png`), fullPage: true });
  await page.request.post(new URL('/__control', serverUrl).href, {
    headers: { authorization: `Bearer ${FIXTURE_TOKEN}` }, data: { action: 'scenario', name: 'question-card' },
  });
  await applyFixtureTheme(serverUrl, view.theme, FIXTURE_TOKEN);
  await page.reload();
  const input = page.locator(INPUT);
  await input.waitFor();
  await input.fill('Ask me the fixture questions.');
  await page.locator(SEND).click();
  const question = page.locator('[data-question-card]');
  await question.waitFor({ timeout: 20_000 });
  const back = page.locator('[data-needs-you-back]');
  const row = page.locator('[data-needs-you-back-row]');
  const label = row.getByText(t['ia.kikiAsks'], { exact: true });
  const dismiss = row.getByRole('button', { name: t['ia.dismiss'], exact: true });
  const submit = row.getByRole('button', { name: t['ia.submit'], exact: true });
  const bounds = await Promise.all([label, back, dismiss, submit].map((locator) => locator.boundingBox()));
  assert.ok(bounds.every((box) => box && box.width > 0));
  const centers = bounds.map((box) => box.y + box.height / 2);
  assert.ok(Math.max(...centers) - Math.min(...centers) <= 2, 'Question actions share one row');

  const frontend = question.getByRole('button', { name: /^Frontend only/ });
  const backend = question.getByRole('button', { name: /^Backend only/ });
  await frontend.click();
  await backend.click();
  assert.equal(await frontend.getAttribute('aria-pressed'), 'false');
  assert.equal(await backend.getAttribute('aria-pressed'), 'true');
  const other = question.locator('input').first();
  await other.fill('External folder');
  assert.equal(await backend.getAttribute('aria-pressed'), 'false');
  await shot('question-single-other');

  const typecheck = question.getByRole('button', { name: 'Typecheck', exact: true });
  const visual = question.getByRole('button', { name: 'Visual proof', exact: true });
  await typecheck.click();
  await visual.click();
  assert.equal(await typecheck.getAttribute('aria-pressed'), 'true');
  assert.equal(await visual.getAttribute('aria-pressed'), 'true');
  const singleRadius = await backend.locator('span[aria-hidden]').first().evaluate((el) => getComputedStyle(el).borderRadius);
  const multiRadius = await visual.locator('span[aria-hidden]').first().evaluate((el) => getComputedStyle(el).borderRadius);
  assert.notEqual(singleRadius, multiRadius, 'Single and multi choice markers differ');
  await shot('question-multi');
  await submit.focus();
  await page.keyboard.press('Enter');
  await page.getByText(/Locked in|已锁定/).first().waitFor();
  await question.waitFor({ state: 'detached' });

  const userRow = page.locator('[data-transcript-lane="user"]').filter({ hasText: 'Ask me the fixture questions.' }).last();
  await userRow.hover();
  const editAction = userRow.locator('[data-row-action="edit"]');
  if (await editAction.count() > 0 && await editAction.isVisible()) {
    await editAction.click();
  } else {
    await userRow.locator('[data-row-more]').click();
    await page.locator('[data-row-action-menu="edit"]').click();
  }
  const editor = page.locator('[data-edit-editor]');
  await editor.waitFor();
  await editor.screenshot({ path: join(outputDir, `message-edit-${suffix}.png`) });
  console.log(`[check] ${suffix}: question label/back/dismiss/submit aligned; single/other and multi markers verified`);
}

export default {
  name: 'composer-actions', scenario: 'question-card', vite: true,
  routes: [{ name: 'composer-actions', path: '/s/session_fixture_question', waitFor: INPUT, setup: async (context) => {
    try { await exercise(context); }
    catch (error) {
      console.error(error.stack ?? error);
      await context.page.screenshot({ path: join(context.outputDir, `FAIL-${context.view.theme}-${context.view.locale}-${context.view.viewport}.png`), fullPage: true });
      throw error;
    }
  } }],
  matrix: { themes: ['light', 'dark'], locales: ['en', 'zh'], viewports: ['wide', 'narrow'] },
};
