import { join } from 'node:path';
import assert from 'node:assert/strict';
import { PUBLIC_ID, SID } from '../fixtures/local-heavy-tasks.scenario.mjs';

const configWrite = (page) => page.waitForResponse((response) =>
  response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/config');

async function assertStaleQueueAction(page, button) {
  const path = '**/tasks/*:cancel?*';
  await page.route(path, (route) => route.fulfill({ json: { code: 40904, msg: 'Task is no longer waiting', data: { cancelled: false } } }), { times: 1 });
  const pending = page.waitForRequest((entry) => entry.method() === 'POST' && new URL(entry.url()).pathname.endsWith(':cancel'));
  await button.click();
  assert.equal(new URL((await pending).url()).searchParams.get('queued_only'), 'true');
}

export default {
  name: 'local-heavy-tasks',
  scenario: 'local-heavy-tasks',
  vite: true,
  matrix: { themes: ['light'], locales: ['zh'], viewports: ['wide'] },
  routes: [
    {
      name: 'run', path: `/s/${SID}`, waitFor: '[data-local-heavy-tool-queue]',
      async setup({ page, outputDir }) {
        const rail = page.locator('[data-session-rail]');
        if (!await rail.isVisible()) await page.locator('[data-rail-toggle]').click();
        const openRun = rail.getByRole('link', { name: '在运行页查看', exact: true });
        await openRun.waitFor();
        assert.doesNotMatch(await rail.locator('[data-local-heavy-task-status]').innerText(), /public cleanup|private build|bash-hidden/);
        await openRun.click();
        await page.waitForURL((url) => url.pathname === '/usage' && url.searchParams.get('panel') === 'realtime' && !url.searchParams.has('session_id'));
        const status = page.locator('[data-local-heavy-task-status]');
        await status.getByRole('link', { name: 'Fixture: public cleanup', exact: true }).waitFor();
        const text = await status.innerText();
        assert.match(text, /占用 2\/1 · 排队 1/);
        assert.doesNotMatch(text, /Fixture: private build|bash-hidden|session_other|python run.py/);
        const session = status.getByRole('link', { name: 'Fixture: public cleanup', exact: true });
        assert.equal(await session.getAttribute('href'), `/s/${PUBLIC_ID}`);
        await page.screenshot({ path: join(outputDir, 'run-before-retry-zh-light-wide.png') });
        const response = page.waitForResponse((entry) => entry.request().method() === 'POST' && entry.url().includes('cleanup_only=true'));
        await status.getByRole('button', { name: '重试清理', exact: true }).click();
        assert.equal((await (await response).json()).data.cancelled, true);
        await session.waitFor({ state: 'hidden' });
      },
    },
    {
      name: 'run-session', path: `/usage?panel=realtime&session_id=${SID}`, waitFor: '[data-local-heavy-task-phase="queued"]',
      async setup({ page }) {
        const status = page.locator('[data-local-heavy-task-status]');
        await status.getByText('Fixture: settings demo', { exact: true }).waitFor();
        await status.getByRole('button', { name: '取消排队', exact: true }).waitFor();
        assert.doesNotMatch(await status.innerText(), /bash-hidden|session_other|python run.py/);
        await assertStaleQueueAction(page, status.getByRole('button', { name: '取消排队', exact: true }));
      },
    },
    {
      name: 'tool', path: `/s/${SID}`, waitFor: '[data-local-heavy-tool-queue]',
      async setup({ page, outputDir }) {
        const queue = page.locator('[data-shell-call-id="call-fixture-heavy"] [data-local-heavy-tool-queue]');
        await queue.getByRole('button', { name: '取消排队', exact: true }).waitFor();
        assert.match(await queue.innerText(), /等待运行名额.*项目规则.*已等/s);
        await page.locator('[data-shell-call-id="call-fixture-heavy"]').screenshot({ path: join(outputDir, 'tool-queued-zh-light-wide.png') });
        await assertStaleQueueAction(page, queue.getByRole('button', { name: '取消排队', exact: true }));
      },
    },
    {
      name: 'tasks', path: `/s/${SID}/tasks`, waitFor: '[data-task-status="queued"]',
      async setup({ page, outputDir }) {
        const row = page.locator('[data-task-row]').filter({ has: page.locator('[data-task-status="queued"]') });
        await row.waitFor();
        await page.screenshot({ path: join(outputDir, 'tasks-queued-zh-light-wide.png') });
        const response = page.waitForResponse((entry) => entry.request().method() === 'POST' && entry.url().includes(':cancel'));
        await row.getByRole('button', { name: '取消排队', exact: true }).click();
        const result = await response;
        assert.equal(new URL(result.url()).searchParams.get('queued_only'), 'true');
        assert.equal((await result.json()).data.cancelled, true);
        await page.locator('[data-task-status="cancelled"]').waitFor();
      },
    },
    {
      name: 'settings', path: '/settings/ai?tab=defaults#st-card-concurrency', waitFor: '[data-local-heavy-task-settings]',
      async setup({ page, outputDir }) {
        const section = page.locator('[data-local-heavy-task-settings]');
        const limit = section.getByRole('textbox', { name: '本地重任务并发上限' });
        const save = section.locator('[data-settings-draft] button').first();
        await limit.fill('0');
        await section.getByText('请输入正整数。').waitFor();
        assert.equal(await save.isDisabled(), true);
        await limit.fill('2');
        await section.getByText('项目匹配规则', { exact: true }).click();
        await section.getByRole('button', { name: '添加规则', exact: true }).click();
        const project = section.getByRole('combobox', { name: '项目', exact: true });
        const workspace = await project.locator('option:not([disabled])').first().getAttribute('value');
        assert.ok(workspace);
        await project.selectOption(workspace);
        await section.getByRole('textbox', { name: '程序与参数（JSON 数组）' }).fill('["python", "run.py"]');
        const saved = configWrite(page);
        await save.click();
        assert.deepEqual((await (await saved).json()).data.local_heavy_tasks, {
          enabled: true, max_concurrent: 2, rules: [{ workspace_id: workspace, argv: ['python', 'run.py'] }],
        });
        await section.locator('[data-settings-draft-saved]').waitFor();
        await section.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(outputDir, 'settings-rules-zh-light-wide.png') });
        await section.getByRole('switch', { name: '本地重任务' }).click();
        await save.click();
        const dialog = page.getByRole('alertdialog');
        await dialog.getByText('排队任务通过原有执行检查后即可启动，正在运行的任务会继续。').waitFor();
        const disabled = configWrite(page);
        await dialog.getByRole('button', { name: '关闭限制', exact: true }).click();
        assert.equal((await (await disabled).json()).data.local_heavy_tasks.enabled, false);
      },
    },
  ],
};
