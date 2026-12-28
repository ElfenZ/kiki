import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ConfigTarget, IAgentLifecycleService, IAgentLoopService, IAgentPermissionModeService, IAgentProfileService, IAgentPromptService,
  IConfigService, IFileSystemStorageService, IModelCatalogMutationService, ISessionManager, ISessionMetadata, getLiveSessionById,
} from '@kiki/agent-core-v2';
import { IAgentStateService } from '@kiki/agent-core-v2/agent/state/agentState';
import { turnKey } from '@kiki/agent-core-v2/agent/loop/turnOps';
import { createKlient } from '@kiki/klient/http';
import { SessionController } from '../../session-core/src/session/sessionController';
import { KikiClient } from '../../../apps/kiki-gui/src/lib/client';
import { recoverFailedTurn, switchAndRecoverFailedRun } from '../../../apps/kiki-gui/src/lib/failedRunRecovery';
import { describe, expect, it, vi } from 'vitest';
import { nonPreemptiveBusyReason } from '../src/services/messages/stoppedPrompt';
import { PromptIngress } from '../src/services/promptIngress';
import { bearerToken } from './helpers/auth';
import { promiseGate, usePromptFixture } from './helpers/promptFixture';

const original = 'Original request for isolated model recovery.';

describe('switch model for a specific failed user turn', () => {
  const fixture = usePromptFixture();

  it('edits the first stopped prompt under default auto permissions without replaying its setup reminders as user input', async () => {
    const received = promiseGate<void>();
    const requestBodies: string[] = [];
    const provider = createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', chunk => { raw += chunk; });
      request.on('end', () => {
        requestBodies.push(raw);
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        if (requestBodies.length === 1) {
          response.flushHeaders();
          received.resolve();
          return;
        }
        response.end(`data: ${JSON.stringify({ id: 'edited-response', choices: [{ index: 0, delta: { content: 'Done.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\ndata: [DONE]\n\n`);
      });
    });
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
    const address = provider.address();
    if (address === null || typeof address === 'string') throw new Error('Provider did not bind');
    const server = fixture.server!;
    const client = createKlient({ endpoint: fixture.base, token: bearerToken(server) });
    try {
      const models = server.core.accessor.get(IModelCatalogMutationService);
      await models.updateProvider('stub', { base_url: `http://127.0.0.1:${address.port}/v1` });
      await models.updateModel('stub', { max_context_size: 100000 });
      const id = await fixture.createSession(fixture.home!, false);
      await fixture.createMainAgent(id);
      const main = getLiveSessionById(server.core.accessor, id)!.accessor.get(IAgentLifecycleService).get('main')!;
      expect(main.accessor.get(IAgentPermissionModeService).mode).toBe('auto');
      const prompt = main.accessor.get(IAgentPromptService);
      const view = client.session(id);
      const original = 'Stop this opening request.';
      const revised = 'Run this edited opening request.';
      const submitted = await view.commands.submit({ content: [{ type: 'text', text: original }] });
      await received.promise;
      expect(await view.commands.abort(submitted.prompt_id)).toEqual({ aborted: true });
      await vi.waitFor(() => expect(prompt.lookup(submitted.prompt_id)?.terminal?.state).toBe('cancelled'), { timeout: 10_000 });
      await main.accessor.get(IAgentLoopService).settled();
      const page = await view.view.transcript.page({ agentId: 'main' });
      const turn = page.items.find(item => item.kind === 'turn');
      expect(turn).toMatchObject({ state: 'cancelled', cancellation: 'user' });
      expect(turn?.steps.flatMap(step => step.frames.filter(frame => frame.kind === 'text').map(frame => frame.origin)))
        .toContainEqual(expect.objectContaining({ kind: 'injection', variant: 'permission_mode' }));
      const stopped = await view.commands.readStoppedPrompt(submitted.prompt_id);
      expect(stopped).toMatchObject({ kind: 'edit', user_message_id: submitted.user_message_id,
        content: [{ type: 'text', text: original }] });
      if (stopped.kind !== 'edit') throw new Error('The no-output stopped prompt is not editable');
      const edited = await view.commands.edit(stopped.user_message_id, {
        operation_id: 'edit-first-auto', expected_cursor: stopped.expected_cursor,
        stopped_prompt: { prompt_id: submitted.prompt_id, turn_id: stopped.turn_id }, content: [{ type: 'text', text: revised }],
      });
      expect(edited.user_message_id).toBe(submitted.user_message_id);
      await vi.waitFor(() => expect(prompt.lookup('edit-first-auto')?.terminal?.state).toBe('completed'), { timeout: 10_000 });
      expect(requestBodies).toHaveLength(2);
      expect(requestBodies[1]).toContain(revised);
      expect(requestBodies[1]).not.toContain(original);
    } finally {
      await client.close();
      provider.closeAllConnections();
      await new Promise<void>(resolve => provider.close(() => resolve()));
    }
  }, 90_000);

  it.each(['same model', 'switch model'] as const)('continues a failed turn after a cron run with %s and does not repeat the tool', async (mode) => {
    const paths = { input: join(fixture.home!, 'recovery-input.txt') };
    await writeFile(paths.input, 'isolated recovery tool result');
    const requests: { model: string; messages: { role: string; content: unknown }[] }[] = [];
    let toolCalls = 0;
    const provider = createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', chunk => { raw += chunk; });
      request.on('end', () => {
        requests.push(JSON.parse(raw));
        const n = requests.length;
        if (n === 4) {
          request.socket.destroy();
          return;
        }
        const delta = n === 3 ? {
          content: 'I finished the first part.', tool_calls: [{ index: 0, id: 'recovery-read', type: 'function',
            function: { name: 'Read', arguments: JSON.stringify({ path: paths.input }) } }],
        } : { content: n === 2 ? 'cron history\n'.repeat(100_000) : 'Completed in the isolated provider.' };
        if (n === 3) toolCalls++;
        const event = { id: `recovery-${n}`, choices: [{ index: 0, delta, finish_reason: n === 3 ? 'tool_calls' : 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`);
      });
    });
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
    const address = provider.address();
    if (address === null || typeof address === 'string') throw new Error('Provider did not bind');
    const server = fixture.server!;
    const client = new KikiClient({ baseUrl: fixture.base, token: bearerToken(server) });
    let controller: SessionController | undefined;
    try {
      const core = server.core.accessor;
      await core.get(IConfigService).set('retry', { maxAttempts: 1 }, ConfigTarget.Memory);
      const models = core.get(IModelCatalogMutationService);
      await models.updateProvider('stub', { base_url: `http://127.0.0.1:${address.port}/v1` });
      await models.updateModel('stub', { max_context_size: 4000000 });
      await models.updateModel('stub-alt', { max_context_size: 4000000 });
      const id = await fixture.createSession(fixture.home!, false);
      await fixture.createMainAgent(id);
      const manager = core.get(ISessionManager);
      const main = () => manager.get(id)!.accessor.get(IAgentLifecycleService).get('main')!;
      await main().accessor.get(IAgentProfileService).bind({ profile: 'agent', model: 'stub' });
      const prompt = main().accessor.get(IAgentPromptService);
      const loop = main().accessor.get(IAgentLoopService);
      const waitForPrompt = async (promptId: string, outcome: string) => {
        await vi.waitFor(() => expect(main().accessor.get(IAgentPromptService).lookup(promptId)?.terminal?.state).toBe(outcome), { timeout: 15_000 });
        await main().accessor.get(IAgentLoopService).settled();
      };
      await client.submitPrompt(id, { admission: 'durable', prompt_id: 'earlier-durable', content: [{ type: 'text', text: 'Earlier request.' }] });
      await waitForPrompt('earlier-durable', 'completed');
      const cron = await prompt.enqueueCron({ prompt: 'Previously scheduled work.', origin: { kind: 'cron_job',
        jobId: 'fixture-cron', cron: '0 12 * * *', recurring: false, coalescedCount: 0, stale: false } });
      await waitForPrompt(cron.id, 'completed');
      await client.submitPrompt(id, { prompt_id: 'interrupted', content: [{ type: 'text', text: original }] });
      await waitForPrompt('interrupted', 'failed');
      const turnId = main().accessor.get(IAgentStateService).get(turnKey).lastEnded!.turnId;
      const page = await client.sessionView(id).transcript.page({ agentId: 'main' });
      const turn = page.items.find(item => item.kind === 'turn' && item.ordinal === turnId);
      if (turn?.kind !== 'turn' || turn.endedAt === undefined) throw new Error('Missing terminal transcript turn');
      expect(turn).toMatchObject({ state: 'failed', errorDetails: expect.stringContaining('provider.connection_error') });
      expect(page.items.some(item => item.kind === 'turn' && item.origin.kind === 'cron' && item.state === 'completed')).toBe(true);
      expect(page.coverage.kind).toBe('unknown');
      expect(page.read).toMatchObject({ readiness: 'partial', reason: 'source_unverified' });
      expect(JSON.stringify(requests[3]?.messages)).toContain('isolated recovery tool result');
      expect(loop.status().state).toBe('idle');
      const query = { agent_id: 'main', turn_id: turnId, ended_at: turn.endedAt };
      const eligible = { kind: 'eligible', turn_id: turnId, ended_at: query.ended_at, state: 'failed' };
      expect(await client.readFailedRunRecovery(id, query)).toMatchObject(eligible);
      if (mode === 'same model') {
        await manager.close(id);
        expect(manager.get(id)).toBeUndefined();
        expect(await client.readFailedRunRecovery(id, query)).toMatchObject(eligible);
        expect(await client.readFailedRunRecovery(id, query)).toMatchObject(eligible);
        expect(manager.get(id)).toBeUndefined();
      } else {
        const commands = client.klient.session(id).commands;
        const storage = core.get(IFileSystemStorageService);
        const acquire = storage.acquireLock.bind(storage);
        const releaseWorker = promiseGate<void>();
        const lockSpy = vi.spyOn(storage, 'acquireLock').mockImplementation(async (scope, key, options) => {
          if (scope.endsWith('/prompt-ingress') && key.endsWith('.worker.lock')) await releaseWorker.promise;
          return acquire(scope, key, options);
        });
        const commit = PromptIngress.prototype.commitRecovery;
        const commitSpy = vi.spyOn(PromptIngress.prototype, 'commitRecovery').mockImplementationOnce(async function (this: PromptIngress, proof, agentId, submit, signal) {
          const queued = await client.submitPrompt(id, { admission: 'durable', prompt_id: 'racing-durable',
            content: [{ type: 'text', text: 'Saved before recovery admission.' }] });
          expect(queued.admission).toBe('restoring');
          expect(prompt.list().pending).toHaveLength(0);
          return commit.call(this, proof, agentId, submit, signal);
        });
        try {
          await expect(client.submitPrompt(id, { prompt_id: 'racing-recovery',
            failed_turn_recovery: { turn_id: turnId, ended_at: query.ended_at },
            content: [{ type: 'text', text: 'Must not overtake the durable prompt.' }] }))
            .rejects.toMatchObject({ code: 40901 });
          expect(prompt.lookup('racing-recovery')).toBeUndefined();
          expect(await commands.abort('racing-durable', 'main', true)).toEqual({ aborted: true });
        } finally {
          releaseWorker.resolve();
          lockSpy.mockRestore();
          commitSpy.mockRestore();
        }
        const branch = await commands.branch({ seed: 'verbatim' });
        const child = manager.get(id)!.accessor.get(IAgentLifecycleService).get(branch.agent_id)!;
        expect(await client.readFailedRunRecovery(id, query)).toMatchObject(eligible);
        for (const agent of [main(), child]) {
          const queue = agent.accessor.get(IAgentPromptService);
          const hold = queue.beginHistoryRewrite!();
          const promptId = `queued-${agent.id}`;
          try {
            await client.submitPrompt(id, { agent_id: agent.id, admission: 'durable', prompt_id: promptId,
              content: [{ type: 'text', text: 'Keep this test request in its own queue.' }] });
            await vi.waitFor(() => expect(queue.list().pending.some(item => item.id === promptId)).toBe(true), { timeout: 10_000 });
            if (agent.id === 'main') {
              expect(await client.readFailedRunRecovery(id, query)).toEqual({ kind: 'busy' });
              await expect(client.submitPrompt(id, { prompt_id: 'declined-recovery',
                content: [{ type: 'text', text: 'Do not enqueue this recovery.' }],
                failed_turn_recovery: { turn_id: turnId, ended_at: query.ended_at } })).rejects.toMatchObject({ code: 40901 });
            } else {
              expect(await client.readFailedRunRecovery(id, query)).toMatchObject(eligible);
            }
          } finally {
            await commands.abort(promptId, agent.id, true);
            await vi.waitFor(() => expect(queue.lookup(promptId)?.terminal?.state).toBe('cancelled'), { timeout: 10_000 });
            await hold.dispose();
            expect(main().accessor.get(IAgentStateService).get(turnKey).lastEnded).toMatchObject({ turnId, reason: 'failed' });
            await vi.waitFor(async () => expect(await client.readFailedRunRecovery(id, query)).toMatchObject(eligible), { timeout: 10_000 });
          }
        }
      }
      controller = new SessionController(client.sessions, client.klient.session(id).view, id);
      controller.setEphemeralHint(false);
      await controller.open();
      await controller.refreshDurableIngress(true);
      expect(controller.getAgentState('main').durableIngress).toContainEqual(expect.objectContaining({
        prompt_id: 'earlier-durable', admission: 'admitted', status: 'queued',
      }));
      const tail = await vi.waitFor(() => {
        const latest = controller!.getAgentState('main').turnTail;
        expect(latest).toMatchObject({ turnId: `t${turnId}`, state: 'failed', endedAt: query.ended_at });
        return latest!;
      }, { timeout: 15_000 });
      const target = { controller, sessionId: id, agentId: 'main', tail };
      const result = mode === 'same model' ? await recoverFailedTurn(client, target)
        : await switchAndRecoverFailedRun(client, { ...target, kind: 'turn' }, { fromModel: 'stub', toModel: 'stub-alt', mode: 'direct' }, new AbortController().signal);
      if (result !== 'submitted' && manager.get(id) !== undefined) {
        throw new Error(`Recovery returned ${result}: ${nonPreemptiveBusyReason(manager.get(id)!, main()) ?? 'target already idle'}`);
      }
      expect(result).toBe('submitted');
      await waitForPrompt(`recover-turn:${turnId}:${encodeURIComponent(query.ended_at)}`, 'completed');
      expect(await recoverFailedTurn(client, target)).toBe('stale');
      expect(await client.readFailedRunRecovery(id, query)).toEqual({ kind: 'stale' });
      expect(requests).toHaveLength(5);
      expect(requests[4]?.model).toBe(mode === 'same model' ? 'stub' : 'stub-alt');
      expect(JSON.stringify(requests[4]?.messages)).toContain('isolated recovery tool result');
      expect(JSON.stringify(requests[4]?.messages.at(-1))).toContain('report it without repeating it');
      expect(toolCalls).toBe(1);
    } finally {
      controller?.close();
      await client.klient.close();
      provider.closeAllConnections();
      await new Promise<void>(resolve => provider.close(() => resolve()));
    }
  }, 90_000);

  it.each(['main', 'branch'] as const)('replays %s on the committed model and keeps that binding on later sends', async (target) => {
    const requests: { model: string; messages: unknown[] }[] = [];
    const provider = createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', chunk => { raw += chunk; });
      request.on('end', () => {
        const body = JSON.parse(raw) as typeof requests[number];
        requests.push(body);
        if (body.model === 'stub') {
          response.writeHead(503, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ error: { message: 'Upstream service temporarily unavailable' } }));
          return;
        }
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(`data: ${JSON.stringify({ id: 'recovery-response', choices: [{ index: 0, delta: { content: 'Done.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\ndata: [DONE]\n\n`);
      });
    });
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
    const address = provider.address();
    if (address === null || typeof address === 'string') throw new Error('Provider did not bind');
    const server = fixture.server!;
    const client = createKlient({ endpoint: fixture.base, token: bearerToken(server) });
    try {
      const config = server.core.accessor.get(IConfigService);
      await config.set('retry', { maxAttempts: 1 }, ConfigTarget.Memory);
      const models = server.core.accessor.get(IModelCatalogMutationService);
      await models.updateProvider('stub', { base_url: `http://127.0.0.1:${address.port}/v1` });
      await models.updateModel('stub', { max_context_size: 100000 });
      const id = await fixture.createSession(fixture.home!);
      await fixture.createMainAgent(id);
      const root = `/api/sessions/${id}`;
      const session = getLiveSessionById(server.core.accessor, id)!;
      const agentLifecycle = session.accessor.get(IAgentLifecycleService);
      const main = agentLifecycle.get('main')!;
      await main.accessor.get(IAgentProfileService).bind({ profile: 'agent', model: 'stub' });
      const branch = target === 'branch' ? await fixture.call<{ agent_id: string }>('POST', `${root}:branch`, { seed: 'verbatim' }) : undefined;
      if (branch !== undefined) expect(branch.body.code, branch.body.msg).toBe(0);
      const agent = branch === undefined ? main : agentLifecycle.get(branch.body.data.agent_id)!;
      const stem = branch === undefined ? root : `${root}/agents/${agent.id}`;
      const profile = agent.accessor.get(IAgentProfileService);
      const prompt = agent.accessor.get(IAgentPromptService);
      const submit = async (promptId: string, text: string) => {
        const result = await fixture.call<{ user_message_id: string }>('POST', `${root}/prompts`, {
          agent_id: agent.id, prompt_id: promptId, content: [{ type: 'text', text }],
        });
        expect(result.body.code, result.body.msg).toBe(0);
        await vi.waitFor(() => expect(prompt.lookup(promptId)?.phase).toBe('terminal'), { timeout: 10_000 });
        await agent.accessor.get(IAgentLoopService).settled();
        return result.body.data.user_message_id;
      };
      const messageId = await submit('original-recovery-request', original);
      const failed = agent.accessor.get(IAgentStateService).get(turnKey).lastEnded!;
      expect(failed.reason).toBe('failed');
      const view = client.session(id).agent(agent.id);
      const switchInput = { model: 'stub-alt', mode: 'direct', selectedFromModel: 'stub', failedRun: { turnId: failed.turnId } } as const;
      const firstPreview = await view.preflightModelSwitch({ model: switchInput.model, failedRunRecovery: true });
      expect(firstPreview.failedRunRecovery).toBe(true);
      expect(firstPreview.failedRunDefaultMode).toBeUndefined();
      const tiny = await view.switchModel({ ...switchInput, operationId: 'too-small', expectedThinking: firstPreview });
      expect(tiny).toMatchObject({ state: 'failed', mode: 'direct', error: { code: 'context.overflow' } });
      expect(profile.getModel()).toBe('stub');
      expect(requests.map(request => request.model)).toEqual(['stub']);

      await models.updateModel('stub-alt', { max_context_size: 100000 });
      await config.set('modelSwitch', { defaultMode: 'fresh', overflowMode: 'fresh' }, ConfigTarget.Memory);
      const preview = await view.preflightModelSwitch({ model: switchInput.model, failedRunRecovery: true });
      expect(preview.failedRunDefaultMode).toBe('fresh');
      const fresh = await view.switchModel({ ...switchInput, mode: 'fresh', operationId: 'cannot-preserve-original', expectedThinking: preview });
      expect(fresh).toMatchObject({ state: 'failed', mode: 'fresh' });
      const stale = await view.switchModel({ ...switchInput, failedRun: { turnId: failed.turnId + 1 }, operationId: 'wrong-turn' });
      expect(stale.state).toBe('failed');
      expect(profile.getModel()).toBe('stub');
      const completed = await view.switchModel({ ...switchInput, operationId: 'recover-selected', expectedThinking: preview });
      expect(completed).toMatchObject({ state: 'completed', agentId: agent.id, mode: 'direct', binding: { model: 'stub-alt' } });
      expect((await session.accessor.get(ISessionMetadata).read()).agents?.[agent.id]?.model).toBe('stub-alt');
      expect(requests.map(request => request.model)).toEqual(['stub']);

      const snapshot = await fixture.call<{ as_of_seq: number; epoch: string }>('GET', `${root}/snapshot`);
      const { as_of_seq, epoch } = snapshot.body.data;
      const regenerate = await fixture.call('POST', `${stem}/messages/${messageId}:regenerate`, {
        operation_id: 'original-retry-with-new-model', expected_failed_turn_id: failed.turnId,
        expected_cursor: { seq: as_of_seq, epoch }, model: completed.binding!.model, thinking: completed.binding!.thinking,
      });
      expect(regenerate.body.code, JSON.stringify(regenerate.body)).toBe(0);
      await vi.waitFor(() => expect(prompt.lookup('original-retry-with-new-model')?.phase).toBe('terminal'), { timeout: 10_000 });
      expect(JSON.stringify(requests[1]?.messages)).toContain(original);
      await submit('later-without-an-override', 'Later follow-up.');
      expect(requests.map(request => request.model)).toEqual(['stub', 'stub-alt', 'stub-alt']);
      if (target === 'branch') expect(main.accessor.get(IAgentProfileService).getModel()).toBe('stub');
    } finally {
      await client.close();
      await new Promise<void>(resolve => provider.close(() => resolve()));
    }
  }, 90_000);
});
