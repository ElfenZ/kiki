import assert from 'node:assert/strict';
import { join } from 'node:path';

const INPUT = 'input[aria-label*="Working directory"], input[aria-label*="工作目录"]';
const HERO = '[data-hero-workspace] > button';
const SELECT = '#new-workspace-select';
const workspaces = [
  { id: 'wd_alpha_000000000001', name: 'Alpha project', root: 'C:/fixture/alpha', created_at: '2026-01-01T00:00:00.000Z', last_opened_at: '2026-01-01T00:00:00.000Z', pinned: false, session_count: 0, isGit: false },
  { id: 'wd_beta_000000000002', name: 'Beta project', root: 'C:/fixture/beta', created_at: '2026-01-01T00:00:00.000Z', last_opened_at: '2026-01-01T00:00:00.000Z', pinned: false, session_count: 0, isGit: false },
];

async function exercise({ page, view, outputDir }) {
  const suffix = `${view.theme}-${view.locale}-${view.viewport}`;
  const shot = async (name) => page.screenshot({ path: join(outputDir, `${name}-${suffix}.png`), fullPage: true });
  const fulfill = (route, data) => route.fulfill({ json: { code: 0, msg: 'success', data, request_id: 'workspace-tree-proof' } });
  await page.route(/\/api\/workspaces(?:\?|$)/, (route) => fulfill(route, { items: workspaces }));
  await page.route(/\/api\/remote-connections(?:\?|$)/, (route) => fulfill(route, [{
    id: '11111111-2222-4333-8444-555555555555', label: 'Beta Kiki', endpoint: 'https://beta.example.test',
    state: 'online', enabled: true, purposes: ['gui'], backgroundSummary: true,
    target: { homeId: 'a0c3f429-9c62-4501-8265-5310af64c2d8', hostId: 'beta-host', protocol: 1 }, credentialRef: 'fixture-remote', activeLeases: 0,
  }]));
  await page.reload();
  await page.locator(HERO).waitFor();
  const input = page.locator(INPUT).first();
  await page.locator(HERO).click();
  await page.locator(SELECT).click();
  const options = page.locator(`#new-workspace-select-list [role="option"]`);
  assert.ok(await options.count() >= 2, 'workspace picker should expose multiple spaces');
  await options.filter({ hasText: 'Beta project' }).waitFor();
  await page.keyboard.press('Escape');

  await input.fill(String.raw`c:\FIXTURE/Alpha/`);
  await page.locator(SELECT).waitFor();
  assert.match(await page.locator(SELECT).textContent(), /Alpha project|Alpha/);
  await shot('windows-mixed-path-matches-registered');

  await input.fill('c:/fixture/ExternalProject/');
  await page.locator(SELECT).waitFor();
  assert.match(await page.locator(SELECT).textContent(), /Custom folder|自定义目录/);
  await shot('custom-folder');
  await page.locator(HERO).click();
  await page.locator('[data-hero-target-space]').click();
  await page.getByRole('menuitemradio', { name: 'Beta Kiki' }).waitFor();
  assert.equal(await page.locator('[data-hero-space-option^="local:"]').getAttribute('aria-checked'), 'true');
  await shot('multiple-spaces');
  console.log(`[workspace-tree] ${suffix}: registered Windows path, external custom folder, and multi-space picker captured`);
}

export default {
  name: 'new-workspace-tree',
  scenario: 'hero-shell',
  vite: true,
  routes: [{ name: 'workspace-tree', path: '/new', waitFor: HERO, setup: async (context) => {
    try { await exercise(context); }
    catch (error) {
      console.error(error.stack ?? error);
      await context.page.screenshot({ path: join(context.outputDir, `FAIL-${context.view.theme}-${context.view.locale}-${context.view.viewport}.png`), fullPage: true });
      throw error;
    }
  } }],
  matrix: { themes: ['light', 'dark'], locales: ['en', 'zh'], viewports: ['wide', 'narrow'] },
};
