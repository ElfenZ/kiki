import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { FIXTURE_TOKEN, startFixtureServer } from './fixture-server.mjs';
import { applyFixtureTheme } from './lib/theme-preference.mjs';
import {
  ALTERNATE_MODEL, ASTRA_ID, ASTRA_LIMITS, modelSpecs, NEW_PROVIDER_URL, newProviderModels, PROVIDER_ID, PROVIDER_ORDER,
  SAVED_MODEL, SOL_ID, SOL_LIMITS,
} from '../fixtures/provider-management.scenario.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = fileURLToPath(new URL('../../../.tmp/provider-model-visual/', import.meta.url));
const locale = 'zh';
const viewportFilter = process.argv.find((arg) => arg.startsWith('--viewport='))?.slice('--viewport='.length);
const viewports = [[1440, 900], [1280, 720], [390, 844]].filter(([width, height]) =>
  viewportFilter === undefined || viewportFilter === `${width}x${height}`);
assert.ok(viewports.length > 0, `Unknown viewport: ${viewportFilter}`);
const settingsPath = '/settings/ai?tab=providers';
const listSelector = '[data-connection-list]';
const exact = (name) => ({ name, exact: true });
const modelTabContent = {
  basic: '[data-provider-focus="modelId"]',
  prompts: '[data-model-prompt-bodies]',
  recipe: '[data-model-recipe] [data-recipe-state-manual]',
  advanced: '[data-model-pricing-model] input',
};
const modelTabs = Object.keys(modelTabContent);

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
      (item.service === 'configService' && item.method !== 'inspect') ||
      (item.service === 'recipeService' && /^(?:install|update|fork|save|remove|add)/i.test(item.method))
    ));
    if (write) return `${write.service}.${write.method}`;
  }
}

async function isolate(context, web, fixture) {
  const unexpected = [];
  const origins = [web, fixture];
  const allow = { defaultModel: false };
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
    if (allow.defaultModel && origin === fixture && (
      write === 'modelResolver.setDefaultModel' || /^POST \/api\/models\/[^/]+:set_default$/.test(write ?? '') ||
      /^(?:PATCH|POST) \/api\/config$/.test(write ?? '')
    )) {
      await route.continue();
      return;
    }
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
  return { unexpected, allow };
}

async function noOverflow(dialog) {
  const overflow = await dialog.evaluate((el) => {
    const { left, right } = el.getBoundingClientRect();
    return Math.max(-left, right - innerWidth, document.documentElement.scrollWidth - innerWidth);
  });
  assert.ok(overflow <= 1, `dialog overflows viewport by ${overflow}px`);
}

const hitTest = (el) => {
  const { x, y, width, height } = el.getBoundingClientRect();
  return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
};

async function assertAboveFooter(control) {
  const evidence = await control.evaluate((el) => {
    const { left, top, right, bottom } = el.getBoundingClientRect();
    const footer = el.closest('[role="dialog"]').querySelector('[data-provider-dialog-actions]');
    const footerTop = footer.getBoundingClientRect().top;
    const x = (left + right) / 2;
    const hits = [top + 1, (top + bottom) / 2, bottom - 1]
      .map((y) => el.contains(document.elementFromPoint(x, y)));
    return { top, bottom, footerTop, hits };
  });
  assert.ok(evidence.bottom <= evidence.footerTop + 1 && evidence.hits.every(Boolean),
    `model control is clipped or covered by the save bar: ${JSON.stringify(evidence)}`);
}

async function selectedModelPanel(tab) {
  const page = tab.page();
  await tab.and(page.locator('[aria-selected="true"]')).waitFor();
  const id = await tab.getAttribute('aria-controls');
  assert.ok(id, 'model tab must be linked to a panel');
  const panel = page.locator(`[role="tabpanel"][id=${JSON.stringify(id)}]`);
  await panel.waitFor();
  assert.equal(await panel.getAttribute('aria-labelledby'), await tab.getAttribute('id'));
  return panel;
}

async function walkModelTabs(page, edit, detail, { act, touch, shot }) {
  const modelTab = (name) => detail.locator(`[role="tab"][data-provider-model-tab="${name}"]`);
  const tabList = detail.getByRole('tablist').filter({ has: page.locator('[data-provider-model-tab="basic"]') });
  assert.deepEqual(await tabList.getByRole('tab').evaluateAll((nodes) => nodes.map((el) => el.dataset.providerModelTab)), modelTabs);
  await selectedModelPanel(modelTab('basic'));

  if (touch) {
    await page.locator('html[data-input="touch"]').waitFor();
    for (const name of modelTabs) {
      const target = modelTab(name);
      assert.ok((await target.boundingBox()).height >= 44, `${name} tab must have a 44px touch target`);
      await act(target);
      await selectedModelPanel(target);
    }
    await act(modelTab('basic'));
  }
  const save = edit.locator('[data-provider-save]');
  assert.equal(await save.count(), 1, 'model editor must use the provider Save action');
  await modelTab('basic').focus();
  for (const [index, name] of modelTabs.entries()) {
    const target = modelTab(name);
    if (index > 0) {
      await page.keyboard.press('ArrowRight');
      await detail.locator(`[data-provider-model-tab="${name}"]:focus-visible`).waitFor();
    }
    const panel = await selectedModelPanel(target);
    await panel.locator(modelTabContent[name]).waitFor();
    assert.equal(await panel.locator('[data-provider-save]').count(), 0);
    await noOverflow(edit);
    await shot(`model-editor-${name}`);
  }

  const advanced = await selectedModelPanel(modelTab('advanced'));
  const last = advanced.locator('button:visible:enabled, input:visible:enabled, textarea:visible:enabled, select:visible:enabled, a[href]:visible, summary:visible').last();
  const detailView = edit.locator('[data-provider-model-detail-view="active"]');
  await detailView.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await assertAboveFooter(last);
  assert.ok(await save.evaluate(hitTest), 'the overall save bar must still be reachable at the bottom');
  await shot('model-editor-advanced-bottom');
}

async function fullRows(list) {
  return list.evaluate((el) => {
    const { top, bottom } = el.getBoundingClientRect();
    return { height: el.clientHeight, count: [...el.children].filter((row) => {
      const rect = row.getBoundingClientRect();
      return rect.top >= top - 1 && rect.bottom <= bottom + 1;
    }).length };
  });
}

async function walk(page, url, { theme, width, touch }, shot, verify, allow) {
  const act = (target) => target[touch ? 'tap' : 'click']();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.locator(`html[data-theme="${theme}"]`).waitFor({ timeout: 30_000 });
  const list = page.locator(listSelector);
  const row = list.locator(`[data-connection-row="${PROVIDER_ID}"]`);
  const manage = row.locator(`[data-provider-manage="${PROVIDER_ID}"]`);
  await row.waitFor({ timeout: 30_000 });
  await page.locator('[data-model-specs-status]').getByText(/上次更新/).waitFor();
  assert.deepEqual(await list.locator('[data-connection-row]').evaluateAll((rows) => rows.map((el) => el.getAttribute('data-connection-row'))), PROVIDER_ORDER);
  assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), touch);
  await shot('01-settings');
  await verify('default-picker', async () => {
    const picker = page.locator('[data-default-model-bar] button#st-default-model[data-model-picker]');
    await picker.filter({ hasText: SAVED_MODEL.display_name }).waitFor();
    await picker.locator('svg').waitFor();
    allow.defaultModel = true;
    try {
      for (const model of [ALTERNATE_MODEL, { id: `${PROVIDER_ID}/${SAVED_MODEL.remote_id}`, ...SAVED_MODEL }]) {
        await act(picker);
        const popup = page.locator('[data-select-panel]');
        await popup.getByRole('combobox').fill(model.remote_id);
        if (model === ALTERNATE_MODEL) await shot('01b-default-picker-search');
        await act(popup.locator(`[data-option-value="${model.id}"]`));
        await picker.filter({ hasText: model.display_name }).waitFor();
        await page.waitForFunction(() => !document.getElementById('st-default-model').disabled);
      }
    } finally {
      allow.defaultModel = false;
      if (await picker.getAttribute('aria-expanded') === 'true') await page.keyboard.press('Escape');
    }
  });

  const search = page.locator('[data-list-search]');
  await search.fill(PROVIDER_ID);
  await list.locator('[data-connection-row="edge-a"]').waitFor({ state: 'hidden' });
  await row.waitFor();
  await search.fill('');
  await list.locator('[data-connection-row="edge-a"]').waitFor();

  await walkDialogs(page, width, touch, shot, list, manage, act, verify);
}

const providerDialog = (page, mode) => page.locator(`[data-${mode}-connection-panel]`).getByRole('dialog');
const tab = (dialog, name) => dialog.locator(`[role="tab"][data-provider-tab="${name}"]`);
const panel = (dialog, name) => dialog.locator(`[role="tabpanel"][data-provider-panel="${name}"]`);
const selected = (dialog, name) => dialog.locator(`[data-provider-tab="${name}"][aria-selected="true"]`).waitFor();
const focused = (scope, selector) => scope.locator(`${selector}:focus`).waitFor();
const baseUrl = '[data-provider-focus="baseUrl"]';

async function discard(page, dialog, entry, shot, name, act) {
  await act(dialog.locator('footer').getByRole('button', exact('取消')));
  const confirm = page.getByRole('alertdialog').getByRole('button', exact('丢弃并离开'));
  await confirm.waitFor();
  await shot(name);
  await act(confirm);
  await dialog.waitFor({ state: 'hidden' });
  const handle = await entry.elementHandle();
  try {
    await page.waitForFunction((el) => document.activeElement === el, handle, { timeout: 12_000 });
  } finally {
    await handle.dispose();
  }
}

async function walkDialogs(page, width, touch, shot, list, manage, act, verify) {
  const edit = providerDialog(page, 'edit');
  const models = panel(edit, 'models');
  const detailView = models.locator('[data-provider-model-detail-view="active"]');
  const detail = detailView.locator('[data-provider-model-detail]');
  const workbench = models.locator('[data-provider-model-workbench]');
  const modelSearch = models.getByRole('textbox', exact('搜索模型或输入 ID'));
  const results = models.locator('[data-provider-model-results]');
  const catalog = results.getByRole('list');
  const candidate = (name) => results.getByRole('checkbox', { name });
  const candidates = results.getByRole('checkbox');
  const modelRow = (name) => models.locator('[data-provider-model-row]').filter({ hasText: name });
  const saved = modelRow(SAVED_MODEL.display_name);
  const addedList = models.getByRole('region', { name: /^已添加模型/ }).getByRole('list');
  const narrow = width === 390;
  const showSide = async (name) => {
    if (narrow) await act(models.getByRole('group', exact('模型列表')).getByRole('button', { name }));
  };
  const detailTab = (name) => detail.locator(`[data-provider-model-tab="${name}"]`);
  const capacity = ['上下文窗口', '最大输入', '最大输出'].map((name) => detail.getByRole('textbox', exact(name)));
  const limits = async () => Object.fromEntries(await Promise.all(['context', 'input', 'output'].map(async (key, i) =>
    [key, Number((await capacity[i].inputValue()).replaceAll(',', ''))])));
  const savedCheckbox = () => candidate(/6\.2 Astra/);
  const open = async (row) => {
    await showSide(/^已添加/);
    await act(row);
    await detail.waitFor();
  };
  const rowsAtTop = async (target) => {
    await target.evaluate((el) => { el.scrollTop = 0; });
    return fullRows(target);
  };

  await act(manage);
  await selected(edit, 'models');
  assert.deepEqual(await edit.locator('[data-provider-tab]').allTextContents(), ['模型', '接口与密钥', '高级']);
  await modelSearch.waitFor();
  await detail.waitFor({ state: 'hidden' });
  await verify('first-screen', async () => {
    assert.ok(await modelSearch.evaluate(hitTest), 'model search must be usable without scrolling');
    if (!narrow) {
      await saved.waitFor();
      assert.equal(await saved.locator(`[title="${SAVED_MODEL.remote_id}"]`).count(), 0, 'a typographic hyphen must not produce a redundant ID line');
      const [left, right] = await Promise.all([results.boundingBox(), addedList.boundingBox()]);
      assert.ok(left.x + left.width < right.x && Math.abs(left.y - right.y) < 65, 'provider and added lists must be side by side');
      const headings = models.getByRole('heading', { name: /^(供应商模型|已添加模型)/ });
      const [leftLine, rightLine] = await headings.evaluateAll((nodes) => nodes.map((heading) => {
        const text = document.createRange();
        text.selectNode(heading.firstChild);
        return text.getBoundingClientRect().top;
      }));
      assert.ok(Math.abs(leftLine - rightLine) <= 1, 'the two list headings must share a baseline');
    } else {
      assert.equal(await saved.isVisible(), false);
    }
    await noOverflow(edit);
  });
  await shot('02-manage-models-first-screen');

  await verify('provider-toolbar-layout', async () => {
    const column = models.locator('[data-provider-model-add]');
    const title = column.getByRole('heading', exact('供应商模型'));
    const count = column.getByText('已选 1 / 128', { exact: true });
    const fetch = column.getByRole('button', exact('获取模型'));
    const [pane, heading, tally, refresh, empty] = await Promise.all([column, title, count, fetch, modelSearch].map((item) => item.boundingBox()));
    assert.ok(Math.abs(heading.x + heading.width - tally.x) <= 8 && Math.abs(heading.y - tally.y) <= 3, 'selection count must follow the heading');
    assert.ok(Math.abs(refresh.x + refresh.width - pane.x - pane.width) <= 1 && (!touch || refresh.height >= 44), 'fetch is right-aligned and retains its touch target');
    assert.ok(empty.x === pane.x && empty.width === pane.width && empty.y >= refresh.y + refresh.height, 'search must fill the next row');
    await modelSearch.fill('GPT-6.3 Astra');
    assert.deepEqual(await modelSearch.boundingBox(), empty, 'search must keep its dimensions while typing');
    await results.getByText(ASTRA_ID, { exact: true }).waitFor();
    const add = await column.getByRole('button', exact(`添加 ${ASTRA_ID}`)).boundingBox();
    assert.ok(add.x > empty.x && add.x + add.width <= empty.x + empty.width && add.y >= empty.y && add.y + add.height <= empty.y + empty.height, 'add must be inside the search');
    await noOverflow(edit);
    await shot('02b-model-search-typed');
  });
  await modelSearch.fill('6.2');
  assert.ok(await savedCheckbox().isChecked(), 'saved model must be checked in the candidate list');
  await modelSearch.fill('');
  assert.equal(await candidates.count(), 60);
  const more = results.getByRole('button', exact('显示更多'));
  await act(more);
  assert.equal(await candidates.count(), 120);
  await act(more);
  assert.equal(await candidates.count(), 128);
  await more.waitFor({ state: 'hidden' });
  await candidate(/Fixture Model 125\b/).scrollIntoViewIfNeeded();
  await shot('03-catalog-page-3');

  await modelSearch.fill('6.3');
  for (const name of [/6\.3 Astra/, /6\.3 Sol/]) {
    await act(candidate(name));
    assert.ok(await candidate(name).isChecked());
  }
  await act(candidate(/6\.3 Sol/));
  assert.equal(await candidate(/6\.3 Sol/).isChecked(), false);
  await showSide(/^已添加/);
  assert.equal(await modelRow('GPT-6.3 Sol').count(), 0);
  await showSide(/^可选/);
  await act(candidate(/6\.3 Sol/));
  await showSide(/^已添加/);
  await modelRow('GPT-6.3 Sol').waitFor();
  await modelRow('GPT-6.3 Astra').waitFor();

  const removeSaved = models.getByRole('button', exact(`移除 ${SAVED_MODEL.display_name}`));
  await verify('remove-target', async () => {
    assert.ok(await removeSaved.evaluate((el) => el.offsetWidth >= 44 && el.offsetHeight >= 44) || !touch, 'touch remove target must be at least 44 × 44px');
  });
  await act(removeSaved);
  const removal = models.locator('[data-provider-model-removed]');
  await removal.getByText('已移除', { exact: true }).waitFor();
  assert.equal(await saved.count(), 0);
  await showSide(/^可选/);
  await modelSearch.fill('6.2');
  assert.equal(await savedCheckbox().isChecked(), false);
  await modelSearch.fill('');
  const candidatesBefore = await rowsAtTop(catalog);
  await showSide(/^已添加/);
  await shot('03b-removed-with-undo');
  await act(removal.getByRole('button', exact('撤销')));
  await saved.waitFor();
  await removal.waitFor({ state: 'hidden' });
  await focused(models, '[data-provider-model-row]');
  const addedBefore = await rowsAtTop(addedList);
  await showSide(/^可选/);
  await modelSearch.fill('6.2');
  assert.ok(await savedCheckbox().isChecked());
  await modelSearch.fill('');

  await open(saved);
  if (width === 1280 && page.viewportSize()?.height === 720) {
    await verify('model-id-first-screen', async () => {
      const modelId = detail.locator('[data-provider-focus="modelId"]');
      const evidence = await modelId.evaluate((el) => {
        const { left, top, right, bottom, width, height } = el.getBoundingClientRect();
        const clip = { left: 0, top: 0, right: document.documentElement.clientWidth, bottom: document.documentElement.clientHeight };
        const ancestors = [];
        for (let parent = el.parentElement; parent; parent = parent.parentElement) {
          const { overflowX, overflowY } = getComputedStyle(parent);
          if (overflowX === 'visible' && overflowY === 'visible') continue;
          const rect = parent.getBoundingClientRect();
          const x = rect.left + parent.clientLeft;
          const y = rect.top + parent.clientTop;
          if (overflowX !== 'visible') {
            clip.left = Math.max(clip.left, x);
            clip.right = Math.min(clip.right, x + parent.clientWidth);
          }
          if (overflowY !== 'visible') {
            clip.top = Math.max(clip.top, y);
            clip.bottom = Math.min(clip.bottom, y + parent.clientHeight);
          }
          ancestors.push({ tag: parent.tagName, overflowX, overflowY, clip: { ...clip } });
        }
        const hit = ([x, y]) => {
          const target = document.elementFromPoint(x, y);
          return { x, y, target: target?.tagName ?? null, input: el.contains(target) };
        };
        const midX = (left + right) / 2;
        const midY = (top + bottom) / 2;
        return {
          bounds: { left, top, right, bottom }, clip, ancestors,
          radius: getComputedStyle(el).borderRadius,
          legacyCorners: [left + 1, right - 1].flatMap((x) => [top + 1, bottom - 1].map((y) => hit([x, y]))),
          edgeAndCenterHits: [[midX, top + 1], [midX, bottom - 1], [left + 1, midY], [right - 1, midY], [midX, midY]].map(hit),
          fullyContained: width > 2 && height > 2 && left >= clip.left && top >= clip.top && right <= clip.right && bottom <= clip.bottom,
        };
      });
      console.log(`[model-id-first-screen] ${JSON.stringify(evidence)}`);
      assert.ok(evidence.fullyContained, 'first-row Model ID input must not be clipped before scrolling the detail');
      assert.ok(evidence.edgeAndCenterHits.every(({ input }) => input), 'first-row Model ID input edges and center must not be covered');
      await shot('03d-model-id-first-screen');
    });
  }
  assert.equal((await limits()).context, SAVED_MODEL.max_context_size);
  const savedSummary = detail.locator('[data-model-spec-comparison] summary');
  await savedSummary.getByText('已对照字段一致', { exact: true }).waitFor();
  await savedSummary.getByText('参考未提供：最大输入、最大输出', { exact: true }).waitFor();
  await savedSummary.getByText(/GPT.*gpt-6\.2-astra.*OpenAI.*models\.dev/).waitFor();
  await noOverflow(edit);
  await shot('03e-partial-reference-summary');
  await verify('model-editor-tabs-and-footer', () => walkModelTabs(page, edit, detail, { act, touch, shot }));
  await verify('advanced-validation-focus', async () => {
    await act(detailTab('advanced'));
    const sampling = detail.locator('[data-advanced^="model-sampling-"]');
    await act(sampling.getByRole('button', { name: '采样参数', exact: true, expanded: false }));
    const topP = sampling.locator('[data-model-detail-field="generation:top_p"]');
    const mode = topP.locator('[data-param-mode]').getByRole('button');
    const setMode = async (value) => {
      await act(mode);
      await act(page.locator(`[role="option"][data-option-value="${value}"]`));
    };
    await setMode('custom');
    await topP.getByRole('spinbutton').fill('2');
    await act(detailTab('prompts'));
    await act(edit.locator('[data-provider-save]'));
    const advanced = await selectedModelPanel(detailTab('advanced'));
    const error = '[data-model-detail-error][data-field="generation:top_p"]';
    await advanced.locator(error).waitFor();
    const focusedTarget = advanced.locator(`[data-model-detail-field="generation:top_p"] :focus, ${error}:focus`);
    await focusedTarget.waitFor();
    await assertAboveFooter(focusedTarget);
    await shot('model-editor-invalid-generation-focus');
    await setMode('inherit');
  });
  await open(modelRow('GPT-6.3 Sol'));
  assert.equal(await detail.locator('[data-provider-focus="modelId"]').inputValue(), SOL_ID);
  assert.deepEqual(await limits(), SOL_LIMITS, SOL_ID);
  await open(modelRow('GPT-6.3 Astra'));
  assert.equal(await detail.locator('[data-provider-focus="modelId"]').inputValue(), ASTRA_ID);
  assert.deepEqual(await limits(), ASTRA_LIMITS, ASTRA_ID);
  const specSummary = detail.locator('[data-model-spec-comparison] summary');
  await specSummary.getByText('已对照字段一致', { exact: true }).waitFor();
  await specSummary.getByText(`GPT-6.3 Astra (${ASTRA_ID}) · OpenAI · 官方`, { exact: true }).waitFor();
  await specSummary.getByText('更换规格', { exact: true }).waitFor();
  assert.equal(await specSummary.getByText('查看并套用', { exact: true }).count(), 0);
  for (const label of ['思考', '工具调用', '图片输入']) {
    await detail.locator('[data-draft-model-capabilities]').getByText(label, { exact: true }).waitFor();
  }
  for (const label of ['中', '高']) await detail.getByText(label, { exact: true }).waitFor();
  await act(detail.getByRole('button', exact('设为默认')));
  await detail.locator('[data-provider-default-model][aria-pressed="true"]').waitFor();
  await detail.locator('[data-provider-model-heading]').scrollIntoViewIfNeeded();
  await shot('04-astra-detail-starred');
  await verify('full-width-detail', async () => {
    const [upper, lower] = await Promise.all([workbench.boundingBox(), detailView.boundingBox()]);
    assert.ok(lower.height > 0 && lower.y >= upper.y + upper.height - 1 && Math.abs(lower.x - upper.x) <= 1
      && Math.abs(lower.width - upper.width) <= 1, `detail must span a full row below lists: ${JSON.stringify({ upper, lower })}`);
    assert.ok(await modelRow('GPT-6.3 Astra').evaluate(hitTest), 'selected row must remain visible');
  });
  await verify('three-added-rows', async () => {
    const after = await rowsAtTop(addedList);
    console.log(`[rows] added ${JSON.stringify({ before: addedBefore, after })}`);
    assert.ok(addedBefore.count >= 3 && after.count >= 3, `added list: ${after.count} full rows in ${after.height}px`);
  });
  await showSide(/^可选/);
  await verify('three-candidate-rows', async () => {
    const after = await rowsAtTop(catalog);
    console.log(`[rows] candidates ${JSON.stringify({ before: candidatesBefore, after })}`);
    assert.ok(candidatesBefore.count >= 3 && after.count >= 3, `candidate list: ${after.count} full rows in ${after.height}px`);
  });
  await verify('input-font-size', async () => {
    const font = await detail.locator('[data-provider-focus="modelId"]').evaluate((el) => {
      const sizes = [el, ...el.labels, ...el.closest('[data-provider-model-detail]').querySelectorAll('input[placeholder]')];
      return sizes.map((node) => getComputedStyle(node).fontSize);
    });
    font.push(await modelSearch.evaluate((el) => getComputedStyle(el).fontSize),
      await modelSearch.evaluate((el) => getComputedStyle(el, '::placeholder').fontSize));
    assert.deepEqual(font, font.map(() => '12px'), 'model inputs, placeholders and labels must be 12px');
  });
  await showSide(/^已添加/);
  await detail.getByRole('group', exact('容量')).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await verify('capacity-layout', async () => {
    const [context, input, output] = await Promise.all(capacity.map((box) => box.boundingBox()));
    if (narrow) assert.ok(context.y < input.y && Math.abs(input.y - output.y) <= 1
      && context.width > input.width + output.width, 'narrow context must span its own row');
    else assert.ok(Math.abs(context.y - input.y) <= 1 && Math.abs(input.y - output.y) <= 1, 'wide capacities must be in one row');
    assert.ok((await Promise.all(capacity.map((box) => box.evaluate(hitTest)))).every(Boolean), 'all capacity inputs must be visible together');
  });
  await shot('04b-astra-capacity-and-labels');
  await act(detailTab('advanced'));
  await detail.locator('[data-provider-focus="images"]').waitFor();
  await shot('04c-draft-model-advanced-bottom');
  await act(detailTab('basic'));
  await capacity[0].waitFor();

  await verify('model-validation-focus', async () => {
    // New models require a positive context size. Saving from another model
    // and tab must bring back the invalid row and focus its field.
    await capacity[0].focus();
    await capacity[0].press('Control+a');
    await capacity[0].press('Backspace');
    assert.equal(await capacity[0].inputValue(), '', 'context must be blank before saving');
    await open(modelRow('GPT-6.3 Sol'));
    await act(detailTab('recipe'));
    await selectedModelPanel(detailTab('recipe'));
    await act(edit.locator('[data-provider-save]'));
    await selectedModelPanel(detailTab('basic'));
    const input = detail.locator('[data-provider-focus="modelContext"]:focus');
    await input.waitFor();
    assert.equal(await detail.locator('[data-provider-focus="modelId"]').inputValue(), ASTRA_ID);
    await tab(edit, 'models').locator('[data-provider-tab-error]').waitFor();
    await assertAboveFooter(input);
    await shot('model-editor-validation-focus');
    await capacity[0].fill(String(ASTRA_LIMITS.context));
  });
  await act(detail.getByRole('button', exact('收起')));
  await detail.waitFor({ state: 'hidden' });
  await focused(models, '[data-provider-model-row]');

  await tab(edit, 'models').press('ArrowRight');
  await selected(edit, 'connection');
  await focused(edit, '[data-provider-tab="connection"]:focus-visible');
  const connection = panel(edit, 'connection');
  assert.equal(await connection.locator(baseUrl).inputValue(), `https://${PROVIDER_ID}.example.test/v1`);
  await connection.locator('[data-secret-field]').waitFor();
  await detail.waitFor({ state: 'hidden' });
  await shot('05-connection-keyboard-tab');

  await act(tab(edit, 'advanced'));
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
  await verify('provider-advanced-bottom', async () => {
    assert.ok(await remove.evaluate(hitTest), 'final advanced control must be visible after scrolling');
    await act(remove);
    const confirmation = page.getByRole('alertdialog');
    await confirmation.waitFor();
    await act(confirmation.getByRole('button', exact('取消')));
    await confirmation.waitFor({ state: 'hidden' });
  });

  await act(tab(edit, 'connection'));
  await connection.locator(baseUrl).fill('not-an-absolute-url');
  await act(tab(edit, 'models'));
  await act(edit.locator('[data-provider-save]'));
  await selected(edit, 'connection');
  await focused(connection, baseUrl);
  await tab(edit, 'connection').locator('[data-provider-tab-error]').waitFor();
  await shot('08-validation-focus-address');

  await discard(page, edit, manage, shot, '09-discard-edit', act);
  await shot('10-edit-focus-restored');
  await act(manage);
  await selected(edit, 'models');
  await showSide(/^已添加/);
  await saved.waitFor();
  assert.equal(await models.locator('[data-provider-model-row]').count(), 1, 'discarded models must not reappear');
  await act(edit.locator('footer').getByRole('button', exact('取消')));
  await edit.waitFor({ state: 'hidden' });
  // On touch the closed dialog's browser-history entry is consumed asynchronously.
  // Start the separate add workflow from the settled settings route.
  if (touch) await page.waitForFunction(() => history.state?.usr?.kikiLayerToken === undefined);
  await walkAdd(page, shot, list, narrow, act, verify);
}

async function walkAdd(page, shot, list, narrow, act, verify) {
  const add = providerDialog(page, 'add');
  const addEntry = page.locator('[data-add-connection]');
  await act(addEntry);
  await add.waitFor({ state: 'visible' });
  await act(add.locator('[data-first-run-lane="key"]'));
  await act(add.locator('[data-first-run-key-elsewhere]'));
  await act(add.locator('[data-connection-source-choice="manual"]'));
  await act(add.locator('[data-provider-template="openai"]'));
  await selected(add, 'connection');
  const connection = panel(add, 'connection');
  const id = '[data-provider-focus="id"]';
  const next = add.getByRole('button', exact('下一步：选择模型'));
  await connection.locator(id).fill('');
  await act(next);
  await focused(connection, id);
  await connection.getByText('请输入供应商 ID。', { exact: true }).waitFor();
  await connection.locator(baseUrl).fill(NEW_PROVIDER_URL);
  await connection.locator(id).fill('proof-new');
  await shot('11-new-connection-first');
  await act(next);
  await selected(add, 'models');
  const models = panel(add, 'models');
  await focused(models, '[data-connection-test]');
  await act(models.locator('[data-connection-test]'));
  await act(models.getByRole('checkbox', { name: /Proof New Chat/ }));
  if (narrow) {
    const side = models.getByRole('group', exact('模型列表'));
    await act(side.getByRole('button', { name: /^已添加/ }));
    await act(tab(add, 'connection'));
    await act(next);
    await selected(add, 'models');
    await verify('new-wizard-visible-focus', async () => {
      const isReady = await models.evaluate((el) => {
        const node = document.activeElement;
        if (!node?.matches('[data-connection-test], input[type="text"]') || !el.contains(node)) return false;
        const { x, y, width, height } = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      });
      assert.ok(isReady, 'next must focus a visible fetch button or search field, even after visiting Added');
    });
    await act(side.getByRole('button', { name: /^已添加/ }));
  }
  await act(models.locator('[data-provider-model-row]').filter({ hasText: 'Proof New Chat' }));
  await models.getByRole('heading', exact('Proof New Chat')).waitFor();
  await noOverflow(add);
  await shot('12-new-model-selected-offline');
  await discard(page, add, addEntry, shot, '13-discard-new', act);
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
      server: { host: '127.0.0.1', port: 0, watch: null, hmr: false, strictPort: true } });
    await vite.listen();
    const web = `http://127.0.0.1:${vite.httpServer.address().port}`;
    const url = new URL(settingsPath, web);
    url.searchParams.set('server', endpoint);
    url.searchParams.set('token', FIXTURE_TOKEN);
    browser = await chromium.launch({ headless: true, args: ['--no-proxy-server', '--disable-background-networking'] });
    for (const theme of ['light', 'dark']) {
      await applyFixtureTheme(endpoint, theme, FIXTURE_TOKEN);
      for (const [width, height] of viewports) for (const touch of [false, true]) {
        const tag = `${locale}-${theme}-${width}x${height}-${touch ? 'touch' : 'mouse'}`;
        const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme,
          reducedMotion: 'reduce', serviceWorkers: 'block', isMobile: width === 390, hasTouch: touch });
        try {
          const { unexpected, allow } = await isolate(context, web, endpoint);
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
            const failures = [];
            const verify = async (name, check) => {
              try {
                await check();
              } catch (error) {
                const message = `${name}: ${error.message}`;
                failures.push(message);
                await shot(`FAIL-${name}`);
                console.error(`[provider-management] ${tag} ${message}`);
              }
            };
            await walk(page, url.href, { theme, width, touch }, shot, verify, allow);
            assert.deepEqual(failures, []);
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
