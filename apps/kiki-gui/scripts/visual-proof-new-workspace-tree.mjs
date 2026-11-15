import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURE_TOKEN } from './fixture-server.mjs';

// Supply the installed file-tree panel as a read-only input; never install or
// alter a plugin for this proof. All workspace data and bridge replies are fixtures.
const panelPath = process.env.KIKI_FILETREE_PANEL;
if (!panelPath) throw new Error('Set KIKI_FILETREE_PANEL to the file-tree plugin panel.html');
const panelHtml = readFileSync(panelPath, 'utf8');
const INPUT = '[data-composer-input][contenteditable="true"]';
const CHIP = '[data-plugin-composer-slot="kiki-filetree:open-tree"]';
const PANEL = '[data-preview-workspace]';
const FRAME = 'iframe[data-plugin-panel="kiki-filetree:tree"]';
const workspaces = [
  { id: 'wd_alpha_000000000001', name: 'Alpha project', root: 'C:/fixture/alpha', created_at: '2026-01-01T00:00:00.000Z', last_opened_at: '2026-01-01T00:00:00.000Z', pinned: false, session_count: 0, isGit: false },
  { id: 'wd_beta_000000000002', name: 'Beta project', root: 'C:/fixture/beta', created_at: '2026-01-01T00:00:00.000Z', last_opened_at: '2026-01-01T00:00:00.000Z', pinned: false, session_count: 0, isGit: false },
];
const slot = { slot: 'composer-toolbar', pluginId: 'kiki-filetree', id: 'open-tree', tone: 'neutral', order: 0, label: { default: 'Directory tree', zh: '目录树' }, action: { kind: 'open_plugin_panel', panelId: 'tree' } };

function tree(workspaceId) {
  const name = workspaceId === 'wd_alpha_000000000001' ? 'alpha' : 'beta';
  return {
    root: `C:/fixture/${name}`, count: 53, truncated: false,
    children: [
      { name: 'src', path: 'src', kind: 'dir', children: Array.from({ length: 48 }, (_, index) => ({ name: `${name}-module-${index + 1}.ts`, path: `src/${name}-module-${index + 1}.ts`, kind: 'file' })) },
      { name: 'README.md', path: 'README.md', kind: 'file' },
      { name: 'image.png', path: 'image.png', kind: 'file' },
      { name: 'large.log', path: 'large.log', kind: 'file' },
    ],
  };
}

async function exercise({ page, view, outputDir, serverUrl }) {
  const suffix = `${view.theme}-${view.viewport}`;
  const shot = async (name) => page.screenshot({ path: join(outputDir, `${name}-${suffix}.png`) });
  const fulfill = (route, data) => route.fulfill({ json: { code: 0, msg: 'success', data, request_id: 'workspace-tree-proof' } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const documents = [];
  const calls = [];
  let creations = 0;
  let refuseDocument = false;
  let visibleSlots = [slot];
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/sessions') creations += 1;
  });
  await page.route(/\/api\/workspaces(?:\?|$)/, (route) => fulfill(route, { items: workspaces }));
  await page.route('**/api/plugins/gui-slots**', (route) => fulfill(route, { slots: visibleSlots }));
  await page.route('**/api/plugins/kiki-filetree/panels/tree/document**', (route) => {
    documents.push(new URL(route.request().url()).searchParams.get('workspace_id'));
    return refuseDocument
      ? route.fulfill({ json: { code: 40409, msg: 'Workspace unavailable', data: null } })
      : fulfill(route, { html: panelHtml, sandbox: 'allow-scripts' });
  });
  await page.route('**/api/plugins/kiki-filetree/panels/tree/bridge', (route) => {
    const body = route.request().postDataJSON();
    calls.push(body);
    if (body.method !== 'plugin.call' || !['wd_alpha_000000000001', 'wd_beta_000000000002'].includes(body.args?.workspaceId)) {
      errors.push(`Unexpected bridge target: ${JSON.stringify(body)}`);
    }
    let value;
    if (body.action === 'tree') value = tree(body.args.workspaceId);
    else if (body.action === 'read') value = body.args.path === 'image.png'
      ? { kind: 'binary', size: 2048 }
      : body.args.path === 'large.log' ? { kind: 'too-large', size: 8_000_000, limit: 1_000_000 }
        : { kind: 'text', content: '# Fixture project\n\nA safe read-only preview.', size: 48 };
    else { errors.push(`Unexpected plugin action: ${body.action}`); value = null; }
    return fulfill(route, { result: { ok: true, value } });
  });
  // Re-enter /new after routes are installed; the real page, shell and composer
  // remain in charge. The fixture uses the existing hero-shell prompt stream.
  const url = new URL(page.url());
  url.searchParams.set('workspace', 'wd_alpha_000000000001');
  await page.goto(url.href);
  await page.locator(INPUT).waitFor();
  await page.locator(CHIP).waitFor();
  const toolbar = page.locator('[data-composer-toolbar]');
  assert.equal(await toolbar.locator(CHIP).count(), 1, 'Shortcut belongs to the bottom toolbar');
  const addBox = await page.locator('[data-add-menu-trigger]').boundingBox();
  const chipBox = await page.locator(CHIP).boundingBox();
  assert.ok(addBox && chipBox && chipBox.x >= addBox.x + addBox.width && Math.abs(chipBox.y - addBox.y) < 1);
  assert.equal(chipBox.height, addBox.height);
  assert.equal(chipBox.width, addBox.width);
  const input = page.locator(INPUT);
  await input.fill('Keep my workspace draft');
  await input.focus();
  await page.evaluate((selector) => { window.__workspaceInput = document.querySelector(selector); }, INPUT);
  const identity = async () => page.evaluate((selector) => ({
    same: document.querySelector(selector) === window.__workspaceInput,
    text: document.querySelector(selector)?.textContent,
  }), INPUT);
  const open = async (workspaceId) => {
    await page.locator(CHIP).click();
    await page.locator(FRAME).waitFor().catch(async (error) => {
      console.error('[tree-proof]', JSON.stringify({ documents, calls, errors, text: await page.locator('main').textContent() }));
      throw error;
    });
    await page.frameLocator(FRAME).locator(`[data-path="src/${workspaceId === 'wd_alpha_000000000001' ? 'alpha' : 'beta'}-module-1.ts"]`).waitFor();
    assert.equal(new URL(page.url()).pathname, '/new');
    assert.equal(documents.at(-1), workspaceId);
    assert.equal(calls.at(-1).args.workspaceId, workspaceId);
    assert.equal(calls.at(-1).args.sessionId, null);
    assert.equal(creations, 0);
  };
  const collapse = () => page.locator(`${PANEL} button`).filter({ hasText: /^»$/ }).first().click();
  await open('wd_alpha_000000000001');
  assert.deepEqual(await identity(), { same: true, text: 'Keep my workspace draft' });
  const bounds = await page.locator(PANEL).boundingBox();
  assert.ok(bounds && bounds.width > 300 && bounds.height > 300);
  if (view.viewport === 'wide') {
    const center = await page.locator('.conversation-center').boundingBox();
    assert.ok(center && bounds.x >= center.x + center.width - 1, 'Preview must dock to the right of the conversation');
  } else assert.ok(bounds.x >= -1 && bounds.x + bounds.width <= 391, 'Drawer stays inside narrow viewport');
  const frame = page.frameLocator(FRAME);
  assert.equal(await frame.locator('#tree').evaluate((el) => el.scrollHeight > el.clientHeight), true);
  await frame.locator('#tree').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await frame.locator('[data-path="image.png"]').click();
  await frame.locator('#preview-body').getByText('二进制文件', { exact: true }).waitFor();
  await frame.locator('[data-path="large.log"]').click();
  await frame.locator('#preview-body').getByText('文件过大，已拦截', { exact: true }).waitFor();
  await frame.locator('[data-path="README.md"]').click({ button: 'right' });
  await frame.locator('#menu').waitFor();
  await shot('tree-context-menu');
  await frame.locator('#tree').click({ position: { x: 250, y: 10 } });
  await frame.locator('#btn-close-preview').click();
  await frame.locator('#tree').evaluate((el) => { el.scrollTop = 0; });
  await shot('tree-open');
  await collapse();
  await page.locator(PANEL).waitFor({ state: 'hidden' });
  await shot('tree-collapsed');
  await open('wd_alpha_000000000001');
  if (view.viewport === 'wide') {
    await page.locator(CHIP).click();
    await page.locator(PANEL).waitFor({ state: 'hidden' });
    await open('wd_alpha_000000000001');
  }
  // Escape is handled by the host; sandboxed iframe keys cannot bubble out.
  await page.locator(`${PANEL} button`).first().focus();
  await page.keyboard.press('Escape');
  await page.locator(PANEL).waitFor({ state: 'hidden' });
  await shot('tree-escape');
  await open('wd_alpha_000000000001');
  await page.locator('[data-plugin-panel-close]').click();
  await page.locator(PANEL).waitFor({ state: 'detached' });
  await open('wd_alpha_000000000001');
  await collapse();
  // Switch through the real workspace picker, without navigation or a page key.
  await page.locator('[data-hero-workspace] > button').click();
  await page.locator('#new-workspace-select').click();
  await page.locator('#new-workspace-select-list [role="option"]').filter({ hasText: 'Beta project' }).click();
  await page.locator(PANEL).waitFor({ state: 'detached' });
  const workspaceTrigger = page.locator('[data-hero-workspace] > button');
  if (await workspaceTrigger.getAttribute('aria-expanded') === 'true') await workspaceTrigger.click();
  assert.deepEqual(await identity(), { same: true, text: 'Keep my workspace draft' });
  await input.focus();
  await open('wd_beta_000000000002');
  await shot('tree-beta');
  // Failed document load must not resurrect Alpha; the existing retry recovers.
  refuseDocument = true;
  await page.locator('[data-plugin-panel-reload]').click();
  await page.locator('[data-plugin-panel-error]').waitFor();
  assert.equal(await page.locator(FRAME).count(), 0);
  refuseDocument = false;
  await page.locator('[data-plugin-panel-error] button').click();
  await frame.locator('[data-path="src/beta-module-1.ts"]').waitFor();
  await collapse();
  await page.locator(PANEL).waitFor({ state: 'hidden' });
  await input.focus();
  assert.equal((await identity()).same, true, 'Workspace interactions must retain the composer before send');
  await page.evaluate(() => {
    window.__inputRemoval = [];
    const observer = new MutationObserver(() => {
      if (!window.__workspaceInput.isConnected) window.__inputRemoval.push({ path: location.pathname, phase: document.querySelector('[data-phase]')?.getAttribute('data-phase') });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    window.__inputObserver = observer;
  });
  await input.press('Control+Enter');
  await page.waitForURL(/\/s\//);
  await page.locator('[data-phase="active"]').waitFor();
  await page.getByText('Here is the fixture answer from the hero shell flow.', { exact: true }).waitFor();
  assert.equal((await identity()).same, true, `First send must retain the composer DOM: ${JSON.stringify(await page.evaluate(() => window.__inputRemoval))}`);
  await page.evaluate(() => window.__inputObserver.disconnect());
  await page.waitForFunction(() => document.activeElement === window.__workspaceInput);
  assert.equal(await page.locator(PANEL).count(), 0, 'The /new preview ends at first send');
  assert.equal(creations, 1);
  assert.ok(await page.locator('[data-role="user"]').count() > 0 || await page.getByText('Keep my workspace draft', { exact: true }).count() > 0);
  await shot('tree-first-send');
  // Re-query live GUI contributions through the real plugin freshness bus.
  const publish = async () => {
    const response = await page.request.post(new URL('/__control', serverUrl).href, {
      headers: { authorization: `Bearer ${FIXTURE_TOKEN}` },
      data: { action: 'plugins_changed' },
    });
    assert.equal(response.ok(), true);
  };
  visibleSlots = [];
  await publish();
  await page.locator('[data-plugin-composer-slots]').waitFor({ state: 'detached' });
  await shot('shortcuts-zero');
  visibleSlots = [slot, ...Array.from({ length: 4 }, (_, index) => ({
    ...slot, pluginId: `example-tool-${index}`, id: 'open', label: { default: `Tool ${index + 1}`, zh: `工具 ${index + 1}` },
  }))];
  await publish();
  await page.locator('[data-plugin-composer-more]').waitFor();
  const directCount = await page.locator('[data-plugin-composer-slot]').count();
  assert.ok(directCount <= (view.viewport === 'wide' ? 1 : 0));
  await page.locator('[data-plugin-composer-more]').click();
  await page.locator('[data-plugin-composer-menu]').waitFor();
  assert.equal(await page.locator('[data-plugin-composer-slot]').count(), 5);
  await shot('shortcuts-many');
  await page.keyboard.press('Escape');
  await page.locator('[data-plugin-composer-menu]').waitFor({ state: 'detached' });
  visibleSlots = [slot];
  await publish();
  await page.locator('[data-plugin-composer-more]').waitFor({ state: 'detached' });
  assert.equal(await page.locator(CHIP).count(), 1);
  await shot('shortcuts-one');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
  assert.deepEqual(errors, []);
  console.log(`[check] ${suffix}: workspace targets, no premature session/navigation, scrolling, menu, binary/large guards, close/collapse, A→B, retry and first-send identity/focus passed`);
}

export default {
  name: 'new-workspace-tree', scenario: 'hero-shell', vite: true,
  routes: [{ name: 'workspace-tree', path: '/new', waitFor: INPUT, setup: async (context) => {
    try { await exercise(context); }
    catch (error) {
      console.error(error.stack ?? error);
      await context.page.screenshot({ path: join(context.outputDir, `FAIL-${context.view.theme}-${context.view.viewport}.png`) });
      throw error;
    }
  } }],
  matrix: { themes: ['light', 'dark'], locales: ['zh'], viewports: ['wide', 'narrow'] },
};
