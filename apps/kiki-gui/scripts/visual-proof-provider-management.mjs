import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { FIXTURE_TOKEN, startFixtureServer } from './fixture-server.mjs';
import { applyFixtureTheme } from './lib/theme-preference.mjs';
import {
  ASTRA_ID, ASTRA_LIMITS, modelSpecs, NEW_PROVIDER_URL, newProviderModels, PROVIDER_ID, PROVIDER_ORDER,
  SAVED_MODEL, SOL_ID, SOL_LIMITS,
} from '../fixtures/provider-management.scenario.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, '.tmp', 'visual-proof', 'provider-management');
const locale = 'zh';
const viewports = [[1440, 900], [390, 844]];
const settingsPath = '/settings/ai?tab=providers';
const listSelector = '[data-connection-list]';
const exact = (name) => ({ name, exact: true });

function mutation(request, path) {
  if (['GET', 'OPTIONS', 'HEAD'].includes(request.method())) return undefined;
  if (/^\/api\/(?:config|connection-operations|providers|models)(?:[/:]|$)/.test(path)) {
    if (!/:(?:probe|refresh)$/.test(path)) return `${request.method()} ${path}`;
  }
  if (path === '/api/klient/call' || path === '/api/klient/batch') {
    const body = request.postDataJSON();
    const procedures = Array.isArray(body?.calls) ? body.calls.map((call) => call.procedure) : [body?.procedure];
    const write = procedures.find((item) => item && (
      (item.service === 'modelCatalogMutation' && !['readProvider', 'readModel'].includes(item.method)) ||
      (item.service === 'modelResolver' && item.method === 'setDefaultModel') ||
      (item.service === 'config' && /^(?:set|apply|patch|update)/i.test(item.method))
    ));
    if (write) return `${write.service}.${write.method}`;
  }
}

async function isolate(context, web, fixture) {
  const unexpected = [];
  const origins = [web, fixture];
  await context.route('**/*', async (route) => {
    const request = route.request();
    const { origin, pathname } = new URL(request.url());
    if (!origins.includes(origin)) {
      unexpected.push(`blocked network: ${origin}`);
      await route.abort();
      return;
    }
    if (pathname === '/__kiki/local-server') {
      await route.fulfill({ json: {} });
      return;
    }
    const ok = (data) => route.fulfill({ headers: { 'access-control-allow-origin': web },
      json: { code: 0, msg: 'ok', data, request_id: 'provider-management-proof' } });
    if (pathname === '/api/providers:probe' && request.method() === 'POST') {
      if (request.postDataJSON().base_url !== NEW_PROVIDER_URL) {
        unexpected.push('model probe used an unexpected endpoint');
        await route.abort();
        return;
      }
      await ok({ ok: true, models: newProviderModels.map((model) => model.remote_id), details: newProviderModels });
      return;
    }
    if (pathname === '/api/catalog/model-specs' && ['GET', 'POST'].includes(request.method())) {
      await ok(modelSpecs);
      return;
    }
    const write = mutation(request, pathname);
    if (write) {
      unexpected.push(`blocked configuration write: ${write}`);
      await route.abort();
      return;
    }
    await route.continue();
  });
  await context.routeWebSocket('**/*', (socket) => {
    const origin = new URL(socket.url()).origin.replace(/^ws:/, 'http:');
    if (origins.includes(origin)) socket.connectToServer();
    else {
      unexpected.push(`blocked WebSocket: ${origin}`);
      socket.close();
    }
  });
  return unexpected;
}

async function noOverflow(dialog) {
  const overflow = await dialog.evaluate((el) => {
    const { left, right } = el.getBoundingClientRect();
    return Math.max(-left, right - innerWidth, document.documentElement.scrollWidth - innerWidth);
  });
  assert.ok(overflow <= 1, `dialog overflows viewport by ${overflow}px`);
}

async function walk(page, url, { theme, width }, shot) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.locator(`html[data-theme="${theme}"]`).waitFor({ timeout: 30_000 });
  const list = page.locator(listSelector);
  const row = list.locator(`[data-connection-row="${PROVIDER_ID}"]`);
  const manage = row.locator(`[data-provider-manage="${PROVIDER_ID}"]`);
  await row.waitFor({ timeout: 30_000 });
  await page.locator('[data-model-specs-status]').getByText(/上次更新/).waitFor();
  assert.deepEqual(await list.locator('[data-connection-row]').evaluateAll((rows) => rows.map((el) => el.getAttribute('data-connection-row'))), PROVIDER_ORDER);
  await shot('01-settings');

  const search = page.locator('[data-list-search]');
  await search.fill('Atlas 2');
  await list.locator('[data-connection-row="edge-a"]').waitFor({ state: 'hidden' });
  await row.waitFor();
  await search.fill('');
  await list.locator('[data-connection-row="edge-a"]').waitFor();

  await walkDialogs(page, width, shot, list, manage);
}

const providerDialog = (page, mode) => page.locator(`[data-${mode}-connection-panel]`).getByRole('dialog');
const tab = (dialog, name) => dialog.locator(`[role="tab"][data-provider-tab="${name}"]`);
const panel = (dialog, name) => dialog.locator(`[role="tabpanel"][data-provider-panel="${name}"]`);
const selected = (dialog, name) => dialog.locator(`[data-provider-tab="${name}"][aria-selected="true"]`).waitFor();
const focused = (scope, selector) => scope.locator(`${selector}:focus`).waitFor();
const baseUrl = '[data-provider-focus="baseUrl"]';

async function discard(page, dialog, entry, shot, name) {
  await dialog.locator('footer').getByRole('button', exact('取消')).click();
  const confirm = page.getByRole('alertdialog').getByRole('button', exact('丢弃并离开'));
  await confirm.waitFor();
  await shot(name);
  await confirm.click();
  await dialog.waitFor({ state: 'hidden' });
  const handle = await entry.elementHandle();
  try {
    await page.waitForFunction((el) => document.activeElement === el, handle, { timeout: 12_000 });
  } finally {
    await handle.dispose();
  }
}

async function walkDialogs(page, width, shot, list, manage) {
  const edit = providerDialog(page, 'edit');
  const models = panel(edit, 'models');
  const detail = models.locator('[data-provider-model-detail]');
  const modelSearch = models.getByRole('textbox', exact('搜索或输入模型 ID'));
  const results = models.locator('[data-provider-model-results]');
  const candidates = results.getByRole('checkbox');
  const modelRow = (name) => models.locator('[data-provider-model-row]').filter({ hasText: name });
  const saved = modelRow(SAVED_MODEL.display_name);
  const limits = async () => Object.fromEntries(await Promise.all([
    ['context', '上下文窗口'], ['input', '最大输入'], ['output', '最大输出'],
  ].map(async ([key, label]) => [key, Number((await detail.getByRole('textbox', exact(label)).inputValue()).replaceAll(',', ''))])));
  const back = models.getByRole('button', exact('返回已添加模型'));
  const narrow = width === 390;

  await manage.click();
  await selected(edit, 'models');
  assert.deepEqual(await edit.getByRole('tab').allTextContents(), ['模型', '接口与密钥', '高级']);
  await modelSearch.waitFor();
  await saved.waitFor();
  assert.equal(await modelSearch.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }), true, 'model search must be usable on the first screen without scrolling');
  if (!narrow) {
    const preview = models.locator('[data-provider-model-detail-view="preview"]');
    const heading = preview.getByRole('heading', exact(SAVED_MODEL.display_name));
    await heading.waitFor();
    const [left, right, listing] = await Promise.all([saved.boundingBox(), heading.boundingBox(), results.getByRole('list').boundingBox()]);
    assert.ok(left && right && left.x + left.width <= right.x, 'first saved model and its preview must be side by side before clicking a row');
    assert.ok(listing && listing.height <= 125, 'desktop candidate results must stay within the compact first-screen area');
    assert.ok(await heading.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    }), 'saved model detail heading must be visible on the first screen');
  } else {
    await detail.waitFor({ state: 'hidden' });
  }
  await noOverflow(edit);
  await shot('02-manage-models-first-screen');

  await candidates.first().waitFor();
  assert.equal(await candidates.count(), 60);
  const more = results.getByRole('button', exact('显示更多'));
  await more.click();
  assert.equal(await candidates.count(), 120);
  await more.click();
  assert.equal(await candidates.count(), 127);
  await more.waitFor({ state: 'hidden' });
  await results.getByRole('checkbox', { name: /Fixture Model 125\b/ }).scrollIntoViewIfNeeded();
  await shot('03-catalog-page-3');

  await modelSearch.fill('6.3');
  await results.getByRole('checkbox', { name: /6\.3 Astra/ }).check();
  await results.getByRole('checkbox', { name: /6\.3 Sol/ }).check();
  await results.getByRole('button', exact('添加所选 (2)')).click();
  await results.getByRole('button', { name: /^获取结果/, expanded: false }).waitFor();
  await candidates.first().waitFor({ state: 'hidden' });
  await saved.click();
  assert.equal((await limits()).context, SAVED_MODEL.max_context_size);
  if (narrow) {
    await saved.waitFor({ state: 'hidden' });
    await models.locator('[data-provider-model-add]').waitFor({ state: 'hidden' });
    await back.click();
    await modelSearch.waitFor();
    await focused(models, '[data-provider-model-row]');
  }
  await modelRow('GPT-6.3 Sol').click();
  assert.equal(await detail.locator('[data-provider-focus="modelId"]').inputValue(), SOL_ID);
  assert.deepEqual(await limits(), SOL_LIMITS, SOL_ID);
  if (narrow) await back.click();
  await modelRow('6.3 Astra').click();
  assert.equal(await detail.locator('[data-provider-focus="modelId"]').inputValue(), ASTRA_ID);
  assert.deepEqual(await limits(), ASTRA_LIMITS, ASTRA_ID);
  const specSummary = detail.locator('[data-model-spec-comparison] summary');
  await specSummary.getByText(/已匹配.*GPT-6\.3 Astra.*官方.*参数已与参考规格一致/).waitFor();
  await specSummary.getByText('搜索其他规格', { exact: true }).waitFor();
  assert.equal(await specSummary.getByText('查看并套用', { exact: true }).count(), 0);
  for (const label of ['思考', '工具调用', '图片输入']) {
    await detail.locator('[data-draft-model-capabilities]').getByText(label, { exact: true }).waitFor();
  }
  for (const label of ['中', '高']) await detail.getByText(label, { exact: true }).waitFor();
  await detail.getByRole('button', exact('设为默认')).click();
  await detail.locator('[data-provider-default-model][aria-pressed="true"]').waitFor();
  if (!narrow) {
    const [left, right] = await Promise.all([saved.boundingBox(), detail.boundingBox()]);
    assert.ok(left && right && left.x + left.width <= right.x + 1, 'desktop list and detail must be side by side');
  } else {
    await models.locator('[data-provider-model-add]').waitFor({ state: 'hidden' });
    await saved.waitFor({ state: 'hidden' });
    const [context, input, output] = await Promise.all(['上下文窗口', '最大输入', '最大输出'].map((name) =>
      detail.getByRole('textbox', exact(name)).boundingBox()));
    assert.ok(context && input && output && context.y < input.y && Math.abs(input.y - output.y) <= 1
      && context.width > input.width + output.width, 'narrow context must span its own row, above input and output');
  }
  await detail.locator('[data-provider-model-heading]').scrollIntoViewIfNeeded();
  await noOverflow(edit);
  await shot('04-astra-detail-starred');
  const capacity = detail.getByRole('group', exact('容量'));
  await capacity.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await shot('04b-astra-capacity-and-labels');

  await tab(edit, 'models').press('ArrowRight');
  await selected(edit, 'connection');
  await focused(edit, '[data-provider-tab="connection"]:focus-visible');
  const connection = panel(edit, 'connection');
  assert.equal(await connection.locator(baseUrl).inputValue(), `https://${PROVIDER_ID}.example.test/v1`);
  await connection.locator('[data-secret-field]').waitFor();
  await detail.waitFor({ state: 'hidden' });
  await shot('05-connection-keyboard-tab');

  await tab(edit, 'advanced').click();
  await selected(edit, 'advanced');
  const advanced = panel(edit, 'advanced');
  const remove = advanced.locator(`[data-provider-remove="${PROVIDER_ID}"]`);
  const sections = ['[data-provider-focus="identity"]', '[data-provider-focus="images"]', '[data-generation-editor]', '[data-provider-extras]'];
  for (const section of sections) await advanced.locator(section).waitFor();
  await advanced.getByRole('heading', exact('决策用途')).waitFor();
  assert.equal(await remove.evaluate((el) => el.closest('section') === el.closest('[role="tabpanel"]').lastElementChild), true);
  await noOverflow(edit);
  await shot('06-advanced-sections');
  await remove.scrollIntoViewIfNeeded();
  await shot('07-advanced-remove-at-bottom');

  await tab(edit, 'connection').click();
  await connection.locator(baseUrl).fill('not-an-absolute-url');
  await tab(edit, 'models').click();
  await edit.locator('[data-provider-save]').click();
  await selected(edit, 'connection');
  await focused(connection, baseUrl);
  await tab(edit, 'connection').locator('[data-provider-tab-error]').waitFor();
  await shot('08-validation-focus-address');

  await discard(page, edit, manage, shot, '09-discard-edit');
  await shot('10-edit-focus-restored');
  await manage.click();
  await selected(edit, 'models');
  await saved.waitFor();
  assert.equal(await models.locator('[data-provider-model-row]').count(), 1, 'discarded models must not reappear');
  await edit.locator('footer').getByRole('button', exact('取消')).click();
  await edit.waitFor({ state: 'hidden' });

  await walkAdd(page, shot, list);
}

async function walkAdd(page, shot, list) {
  const add = providerDialog(page, 'add');
  const addEntry = page.locator('[data-add-connection]');
  await addEntry.click();
  await add.locator('[data-first-run-lane="key"]').click();
  await add.locator('[data-first-run-key-elsewhere]').click();
  await add.locator('[data-connection-source-choice="manual"]').click();
  await add.locator('[data-provider-template="openai"]').click();
  await selected(add, 'connection');
  const connection = panel(add, 'connection');
  const id = '[data-provider-focus="id"]';
  const next = add.getByRole('button', exact('下一步：选择模型'));
  await connection.locator(id).fill('');
  await next.click();
  await focused(connection, id);
  await connection.getByText('请输入供应商 ID。', { exact: true }).waitFor();
  await connection.locator(baseUrl).fill(NEW_PROVIDER_URL);
  await connection.locator(id).fill('proof-new');
  await shot('11-new-connection-first');
  await next.click();
  await selected(add, 'models');
  const models = panel(add, 'models');
  await focused(models, '[data-connection-test]');
  await models.locator('[data-connection-test]').click();
  await models.getByRole('checkbox', { name: /Proof New Chat/ }).check();
  await models.getByRole('button', exact('添加所选 (1)')).click();
  await models.getByRole('heading', exact('Proof New Chat')).waitFor();
  await noOverflow(add);
  await shot('12-new-model-selected-offline');
  await discard(page, add, addEntry, shot, '13-discard-new');
  assert.equal(await list.locator('[data-connection-row="proof-new"]').count(), 0);
}

async function main() {
  await mkdir(output, { recursive: true });
  const sandbox = await mkdtemp(join(output, 'run-'));
  process.env.KIKI_HOME = join(sandbox, 'home');
  const fixture = await startFixtureServer({ port: 0, scenario: 'provider-management' });
  const endpoint = fixture.origin;
  process.env.KIKI_SERVER_URL = endpoint;
  let vite;
  let browser;
  try {
    vite = await createServer({ root, cacheDir: join(output, 'vite-cache'), envFile: false,
      server: { host: '127.0.0.1', port: 0, watch: null, hmr: false } });
    await vite.listen();
    const web = `http://127.0.0.1:${vite.httpServer.address().port}`;
    const url = new URL(settingsPath, web);
    url.searchParams.set('server', endpoint);
    url.searchParams.set('token', FIXTURE_TOKEN);
    browser = await chromium.launch({ headless: true, args: ['--no-proxy-server', '--disable-background-networking'] });
    for (const theme of ['light', 'dark']) {
      await applyFixtureTheme(endpoint, theme, FIXTURE_TOKEN);
      for (const [width, height] of viewports) {
        const tag = `${locale}-${theme}-${width}`;
        const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme,
          reducedMotion: 'reduce', serviceWorkers: 'block', ...(width <= 639 && { isMobile: true, hasTouch: true }) });
        try {
          const unexpected = await isolate(context, web, endpoint);
          await context.addInitScript(({ locale, theme }) => {
            localStorage.setItem('kiki.locale', locale);
            localStorage.setItem('kiki.settings', JSON.stringify({ theme }));
            localStorage.setItem('kiki.onboarding', JSON.stringify({ completedAt: '2026-01-01T00:00:00.000Z' }));
          }, { locale, theme });
          const page = await context.newPage();
          const errors = [];
          page.on('pageerror', (error) => errors.push(error.message));
          page.setDefaultTimeout(12_000);
          const shot = (name) => page.screenshot({ path: join(sandbox, `${name}-${tag}.png`), animations: 'disabled' });
          try {
            await walk(page, url.href, { theme, width }, shot);
            assert.deepEqual(errors, []);
            assert.deepEqual(unexpected, []);
            console.log(`[provider-management] OK ${tag}`);
          } catch (error) {
            await shot('FAIL').catch(() => undefined);
            console.error(`[provider-management] FAIL ${tag}: ${error.message}`, ...unexpected, ...errors);
            process.exitCode = 1;
          }
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await browser?.close();
    await vite?.close();
    await fixture.stop();
    console.log(`[provider-management] output: ${sandbox}`);
  }
}

await main();
