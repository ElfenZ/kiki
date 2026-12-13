import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { FIXTURE_TOKEN, startFixtureServer } from './fixture-server.mjs';
import { applyFixtureTheme } from './lib/theme-preference.mjs';
import {
  ASTRA_ID, ASTRA_LIMITS, modelSpecs, PROVIDER_ID, PROVIDER_ORDER, SAVED_MODEL,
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
    const headers = { 'access-control-allow-origin': web };
    const ok = (data) => route.fulfill({ headers, json: { code: 0, msg: 'ok', data, request_id: 'provider-management-proof' } });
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

  const dialog = page.locator('[data-edit-connection-panel]').getByRole('dialog');
  const panes = dialog.locator('[data-provider-model-panes]');
  const available = panes.getByRole('region', exact('可选模型'));
  const availableToggle = panes.getByRole('button', exact('可选模型'));
  const selectedToggle = panes.getByRole('button', { name: /^已选模型/ });
  const saved = panes.getByRole('button', { name: /gpt-6\.2-astra/ });
  const astra = panes.getByRole('button', { name: new RegExp(ASTRA_ID.replaceAll('.', '\\.')) });
  const footer = dialog.locator('footer');
  const cancel = footer.getByRole('button', exact('取消'));
  const narrow = width === 390;
  await manage.click();
  await panes.waitFor();
  await cancel.waitFor();
  await footer.getByRole('button', { name: /^保存/ }).waitFor();
  await shot('02-edit-dialog');

  if (narrow) {
    await selectedToggle.click();
    await saved.waitFor();
    await available.waitFor({ state: 'hidden' });
    await shot('03-narrow-selected');
    await availableToggle.click();
    await saved.waitFor({ state: 'hidden' });
  }
  const astraCandidate = available.getByRole('checkbox', { name: /6\.3 Astra/ });
  await astraCandidate.waitFor();
  await panes.scrollIntoViewIfNeeded();
  await noOverflow(dialog);
  if (!narrow) {
    const selected = panes.getByRole('region', { name: /^已选模型/ });
    const [left, right] = await Promise.all([available.boundingBox(), selected.boundingBox()]);
    assert.ok(left && right && left.x + left.width <= right.x + 1 && Math.abs(left.y - right.y) <= 2,
      'available and selected panels must sit side by side');
  }
  await shot(narrow ? '04-narrow-available' : '03-two-panes');

  await available.getByRole('searchbox', exact('搜索可选模型')).fill('6.3');
  await astraCandidate.check();
  await available.getByRole('checkbox', { name: /6\.3 Sol/ }).check();
  await available.getByRole('button', exact('添加所选 (2)')).click();
  await saved.click();
  const detail = panes.locator('[data-provider-model-detail]');
  const contextLimit = detail.getByRole('spinbutton', exact('上下文窗口'));
  const inputLimit = detail.getByRole('spinbutton', exact('最大输入'));
  const outputLimit = detail.getByRole('spinbutton', exact('最大输出'));
  const contextTokens = async () => {
    const unit = await detail.locator('[data-context-unit-choice][aria-pressed="true"]').getAttribute('data-context-unit-choice');
    return Number(await contextLimit.inputValue()) * { tokens: 1, K: 1000, M: 1_000_000 }[unit];
  };
  await contextLimit.waitFor();
  assert.equal(await contextTokens(), SAVED_MODEL.max_context_size);
  await shot('05-saved-model-detail');
  const back = panes.getByRole('button', exact('返回已选模型'));
  await back.click();
  await panes.getByRole('button', { name: /gpt-6\.3-sol/ }).click();
  assert.equal(await inputLimit.inputValue(), '', 'Sol must not inherit the Astra input limit');
  assert.equal(await outputLimit.inputValue(), '', 'Sol must not inherit the Astra output limit');
  await back.click();
  await astra.click();
  assert.equal(await detail.getByRole('textbox', exact('模型 ID')).inputValue(), ASTRA_ID);
  assert.deepEqual({
    context: await contextTokens(), input: Number(await inputLimit.inputValue()), output: Number(await outputLimit.inputValue()),
  }, ASTRA_LIMITS, `${ASTRA_ID}: context, input, output`);
  await contextLimit.scrollIntoViewIfNeeded();
  await noOverflow(dialog);
  await shot('06-astra-autofill');

  await cancel.click();
  const confirm = page.getByRole('alertdialog');
  await confirm.waitFor();
  await shot('07-discard-confirmation');
  await confirm.getByRole('button', exact('丢弃并离开')).click();
  await dialog.waitFor({ state: 'hidden' });
  await row.locator('[data-provider-manage]:focus').waitFor();
  await shot('08-cancelled');
  await manage.click();
  await panes.waitFor();
  if (narrow) await selectedToggle.click();
  await saved.waitFor();
  assert.equal(await astra.count(), 0, 'discarded Astra was still present on reopen');
  await cancel.click();
  await dialog.waitFor({ state: 'hidden' });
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
