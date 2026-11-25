import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const baseUrl = process.argv[2] ?? 'http://127.0.0.1:5177';
const output = resolve(process.argv[3] ?? '.tmp/model-management-proof');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
const results = [];
try {
  for (const width of [1440, 390]) for (const theme of ['light', 'dark']) for (const locale of ['en', 'zh']) {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript((locale) => { localStorage.setItem('kiki.locale', locale); }, locale);
    await page.goto(`${baseUrl}/proof/model-management-mount.html`);
    await page.locator('[data-execution-trigger]').waitFor();
    await page.evaluate((theme) => { document.documentElement.dataset.theme = theme; }, theme);
    await page.locator('[data-execution-trigger]').click();
    await page.keyboard.type('Model 2.');
    if (await page.locator('[data-select-panel] input').inputValue() !== 'Model 2.') throw new Error('Search did not receive typing after open');
    if (width > 639) {
      const sidebarSource = (name) => page.locator(`[data-select-panel] button[aria-label="${name}"]`);
      await sidebarSource('XTD').locator('[data-source-count]').filter({ hasText: /^0$/ }).waitFor();
      if (await sidebarSource('UM-CC').locator('[data-source-count]').innerText() !== '12') throw new Error('Source hit count missing');
      if (await sidebarSource('XTD').locator('[data-source-count]').innerText() !== '0') throw new Error('Zero-hit source missing');
      if (!(await sidebarSource('CheapRouter-enterprise-region-East').innerText()).includes('…East')) throw new Error('Subset prefix not shortened');
    }
    const searchHits = '[data-execution-model]:not([data-execution-model=""])';
    await page.waitForFunction((selector) => document.querySelectorAll(selector).length === 12, searchHits);
    if (await page.locator(searchHits).count() !== 12) throw new Error('Search did not cross providers');
    await page.keyboard.press('Escape');
    if (await page.locator('[data-select-panel] input').inputValue() !== '') throw new Error('Escape did not clear the query');
    await page.setViewportSize({ width, height: 999 });
    await page.setViewportSize({ width, height: 1000 });
    await page.waitForTimeout(250);
    const box = await page.locator('[data-select-panel]').boundingBox();
    if (box === null || box.x < 0 || box.x + box.width > width + 1 || box.y < 0 || box.y + box.height > 1000) throw new Error(`Menu exceeds viewport: ${JSON.stringify(box)}`);
    await page.screenshot({ path: `${output}/${width}-${theme}-${locale}.png`, fullPage: false, animations: 'disabled' });
    await page.keyboard.press('Escape');
    const manager = page.locator('[data-provider-model-manager]').first();
    const candidateSearch = manager.locator('input[type=search]');
    await candidateSearch.fill('model-1');
    if (await manager.locator('[data-provider-model-candidates] input[type=checkbox]').count() !== 3) throw new Error('Candidate search did not scope the visible result');
    await manager.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${output}/search-${width}-${theme}-${locale}.png`, fullPage: true, animations: 'disabled' });
    await candidateSearch.fill('');
    await manager.locator('section').first().locator('input[type=checkbox]').nth(1).check();
    const oneHeight = await manager.evaluate((node) => node.getBoundingClientRect().height);
    const all = manager.locator('section').first().locator('input[type=checkbox]').first();
    if (!await all.evaluate((node) => node.indeterminate)) throw new Error('Visible select-all is not mixed');
    await all.check();
    if (await manager.locator('section').nth(1).locator('input[type=checkbox]').count() !== 12) throw new Error('Visible selection missing models');
    const twelveHeight = await manager.evaluate((node) => node.getBoundingClientRect().height);
    if (twelveHeight - oneHeight > 260) throw new Error(`Selected list grows without a cap: ${oneHeight} → ${twelveHeight}`);
    if (await page.locator('[data-selected-model-detail]').count() !== 0) throw new Error('Bulk add opened detail editors');
    await page.screenshot({ path: `${output}/selected-${width}-${theme}-${locale}.png`, fullPage: true, animations: 'disabled' });
    if (width === 1440 && theme === 'light' && locale === 'zh') {
      const row = manager.locator('[data-selected-draft-row="4"]');
      await row.locator('button[aria-expanded]').click();
      if (await page.locator('[data-selected-model-detail]').count() !== 1) throw new Error('Expected one current draft editor');
      await page.locator('[data-selected-model-detail] input[aria-label]').first().fill('Edited model');
      await page.screenshot({ path: `${output}/selected-detail-${width}-${theme}-${locale}.png`, fullPage: true, animations: 'disabled' });
      for (const index of [0, 1]) await manager.locator(`[data-selected-draft-row="${index}"] input[type=checkbox]`).check();
      await manager.getByRole('button', { name: '移除选中', exact: true }).click();
      if (await manager.locator('[data-selected-draft-row]').count() !== 10) throw new Error('Bulk removal failed');
      if (await page.locator('[data-selected-model-detail]').count() !== 0) throw new Error('Removed rows left a stale current editor');
      await candidateSearch.fill('model-0');
      await all.check();
      if (await manager.locator('[data-selected-draft-row]').count() !== 11) throw new Error('Restoring a filtered row did not restore exactly one row');
      await page.screenshot({ path: `${output}/restored-${width}-${theme}-${locale}.png`, fullPage: true, animations: 'disabled' });
    }
    const persisted = page.locator('[data-proof-partial]');
    const marked = persisted.locator('[data-selected-stored-row] input[type=checkbox]');
    await marked.nth(0).check();
    await marked.nth(1).check();
    const batch = persisted.locator('[data-model-batch-edit]');
    await batch.locator('summary').click();
    const effortValues = await batch.locator('select').first().locator('option').evaluateAll((options) => options.map((option) => option.value));
    if (effortValues.join(',') !== ',high') throw new Error(`Wrong common thinking levels: ${effortValues.join(',')}`);
    await batch.locator('input[type=number]').fill('256000');
    await persisted.screenshot({ path: `${output}/batch-${width}-${theme}-${locale}.png`, animations: 'disabled' });
    await batch.locator('[data-model-batch-apply]').press('Space');
    const save = persisted.locator('[data-provider-save]');
    if (!(await save.isEnabled())) throw new Error(`Provider save unavailable after Apply (${width}, ${theme}, ${locale}): ${await persisted.innerText()}\n${errors.join('\n')}`);
    await save.press('Space');
    const partial = locale === 'zh' ? '已保存 1 / 2 项模型变更' : 'Saved 1 of 2 model changes';
    await persisted.getByText(partial, { exact: false }).waitFor();
    await persisted.screenshot({ path: `${output}/partial-${width}-${theme}-${locale}.png`, animations: 'disabled' });
    if (errors.length) throw new Error(errors.join('\n'));
    results.push({ width, theme, locale, search: true, bounds: box, candidates: 12, oneHeight, twelveHeight });
    await page.close();
  }
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 1000 }, hasTouch: true });
    await page.goto(`${baseUrl}/proof/model-management-mount.html`);
    await page.locator('[data-execution-trigger]').click();
    if (width === 1440) {
      await page.keyboard.type('Model');
      if (await page.locator('[data-select-panel] input').inputValue() !== 'Model') throw new Error('Touch desktop focus failed');
    } else if (await page.locator('[data-select-sheet]').count() !== 1) throw new Error('Phone sheet missing');
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${output}/touch-${width}.png`, fullPage: false, animations: 'disabled' });
    await page.close();
  }
  await writeFile(`${output}/results.json`, `${JSON.stringify(results, null, 2)}\n`);
  console.log(`Model management proof passed: ${output}`);
} finally { await browser.close(); }
