import { createServer } from 'node:http';
import {
  ConfigTarget, IAgentLifecycleService, IAgentLoopService, IAgentPermissionModeService, IAgentProfileService, IAgentPromptService,
  IConfigService, IModelCatalogMutationService, ISessionMetadata, getLiveSessionById,
} from '@kiki/agent-core-v2';
import { IAgentStateService } from '@kiki/agent-core-v2/agent/state/agentState';
import { turnKey } from '@kiki/agent-core-v2/agent/loop/turnOps';
import { createKlient } from '@kiki/klient/http';
import { describe, expect, it, vi } from 'vitest';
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
