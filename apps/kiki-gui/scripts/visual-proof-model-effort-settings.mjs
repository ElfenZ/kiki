import assert from 'node:assert/strict';

const supportedGlobal = /Stored effort: High|已存档位：高/;
const unspecified = /Unspecified|未指定/;

async function waitForText(locator, text) {
  await locator.filter({ hasText: text }).waitFor();
}

async function insideViewport(locator, width) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  assert.ok(box && box.width > 0 && box.x >= -1 && box.x + box.width <= width + 1, JSON.stringify(box));
}

async function provider({ page }) {
  const edit = page.locator('[data-provider-manage="fixture"]');
  await edit.click();
  const dialog = page.locator('[data-edit-connection-panel] [role="dialog"]');
  const added = dialog.getByRole('button', { name: /^(Added|已添加)$/ });
  if (await added.isVisible()) await added.click();
  await dialog.locator('[data-provider-model-row]').filter({ hasText: 'Kiki Lite' }).click();
  const model = dialog.locator('[data-provider-model-detail-view="active"] [data-model-default-effort]');
  await waitForText(model, /does not support the global effort|不支持全局的高档/);
  await waitForText(model, /Per-agent overrides: Main agent: Low|按身份覆盖：主智能体：低/);
  const trigger = model.getByRole('button');
  assert.match(await trigger.innerText(), unspecified);
  assert.equal(await trigger.getAttribute('aria-invalid'), null);
  await trigger.click();
  const options = page.getByRole('option');
  await options.first().waitFor();
  assert.deepEqual(await options.evaluateAll((nodes) => nodes.map((node) => node.dataset.optionValue)), ['', 'low', 'medium']);
  await page.locator('[data-option-value="low"]').click();
  assert.match(await trigger.innerText(), /Low|低/);
  await dialog.getByRole('button', { name: /^(Cancel|取消)$/ }).click();
  await page.getByRole('button', { name: /Discard and leave|丢弃并离开/ }).click();
  await edit.click();
  if (await added.isVisible()) await added.click();
  await dialog.locator('[data-provider-model-row]').filter({ hasText: 'Kiki Lite' }).click();
  assert.match(await trigger.innerText(), unspecified);
  await insideViewport(model, page.viewportSize().width);
}

async function defaults({ page }) {
  const model = page.locator('#st-default-model');
  await model.waitFor();
  const pick = async (name) => {
    await model.click();
    await page.getByRole('option').filter({ hasText: name }).click();
    await waitForText(model, name);
  };
  if ((await model.innerText()).includes('Kiki Lite')) await pick('Kiki Pro');
  const writeBodies = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/config') writeBodies.push(request.postDataJSON());
  });
  await pick('Kiki Lite');
  const card = page.locator('#st-card-thinking');
  const group = card.getByRole('group').filter({ has: page.getByRole('button', { name: /^(Low|低)$/ }) });
  await waitForText(card.getByRole('alert'), supportedGlobal);
  assert.equal(await group.getAttribute('aria-invalid'), 'true');
  assert.ok(!writeBodies.some((body) => 'thinking' in body), JSON.stringify(writeBodies));
  await insideViewport(card, page.viewportSize().width);
}

export default {
  name: 'model-effort-settings', scenario: 'model-effort-settings', vite: true,
  routes: [
    { name: 'provider-model', path: '/settings/ai?tab=providers', setup: provider },
    { name: 'global-default', path: '/settings/ai?tab=defaults', setup: defaults },
  ],
  matrix: { themes: ['light', 'dark'], locales: ['zh'], viewports: ['wide', 'narrow'] },
};
