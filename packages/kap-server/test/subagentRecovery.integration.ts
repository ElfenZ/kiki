import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import {
  ConfigTarget,
  getLiveSessionById,
  IAgentContextMemoryService,
  IAgentExecutionService,
  IAgentLifecycleService,
  IAgentPermissionModeService,
  IAgentProfileService,
  IAgentTaskService,
  IConfigService,
  IFileService,
  IModelCatalogMutationService,
  ISessionDispatchService,
  ISessionMetadata,
  ISessionSubagentService,
} from '@kiki/agent-core-v2';
import { IAgentStateService } from '@kiki/agent-core-v2/agent/state/agentState';
import { turnKey } from '@kiki/agent-core-v2/agent/loop/turnOps';
import { COLLABORATION_LATEST_TASK_LABEL } from '@kiki/agent-core-v2/session/agentCollaboration/registry';
import { createKlient } from '@kiki/klient/http';
import { ErrorCode } from '@kiki/protocol';
import { describe, expect, it, vi } from 'vitest';
import { bearerToken } from './helpers/auth';
import { promiseGate, usePromptFixture } from './helpers/promptFixture';

function sse(delta: Record<string, unknown>, finish: string): string {
  return `data: ${JSON.stringify({ id: 'response', choices: [{ index: 0, delta, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\ndata: [DONE]\n\n`;
}

const originalPrompt = 'CHILD_RECOVERY_PROBE';
const laterPrompt = 'LATER_AUTH_FAILURE';
const laterTransientPrompt = 'LATER_TRANSIENT_FAILURE';

describe('server-v2 subagent recovery', () => {
  const fixture = usePromptFixture();
  const { call, createSession, createMainAgent } = fixture;

  it.each(['recover', 'later auth failure', 'upstream retry denied', 'switch model', 'switch during recovery'] as const)(
    'binds an actual AgentRun failure to its child turn and safely handles %s', async (scenario) => {
      const release = promiseGate<void>();
      let sentDispatch = false;
      let originalRequests = 0;
      let recoveryRequests = 0;
      const usesRecoverySwitch = scenario === 'switch model' || scenario === 'switch during recovery';
      const childModels: string[] = [];
      const provider = createServer((request, response) => {
        let raw = '';
        request.setEncoding('utf8');
        request.on('data', chunk => { raw += chunk; });
        request.on('end', () => {
          const parsed = JSON.parse(raw) as { model: string; messages?: { role?: string; content?: unknown }[] };
          const users = parsed.messages?.filter((message) => message.role === 'user') ?? [];
          const first = JSON.stringify(users[0] ?? {});
          if (first.includes(originalPrompt)) {
            childModels.push(parsed.model);
            if (usesRecoverySwitch && parsed.model === 'stub-alt') {
              response.writeHead(200, { 'content-type': 'text/event-stream' });
              response.end(sse({ content: 'Recovered on the selected model.' }, 'stop'));
              return;
            }
            if (raw.includes(laterPrompt)) {
              response.writeHead(401, { 'content-type': 'application/json' });
              response.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
              return;
            }
            if (raw.includes(laterTransientPrompt)) {
              response.writeHead(503, { 'content-type': 'application/json' });
              response.end(JSON.stringify({ error: { message: 'Upstream service temporarily unavailable' } }));
              return;
            }
            const recovering = raw.includes('结果未知的工具操作');
            if (recovering) recoveryRequests++;
            else originalRequests++;
            if (!recovering || recoveryRequests === 1) {
              response.writeHead(503, { 'content-type': 'application/json', ...(scenario === 'upstream retry denied' ? { 'x-should-retry': 'false' } : {}) });
              response.end(JSON.stringify({ error: { message: 'Upstream service temporarily unavailable' } }));
              return;
            }
            void release.promise.then(() => {
              response.writeHead(200, { 'content-type': 'text/event-stream' });
              response.end(sse({ content: 'Child recovered once.' }, 'stop'));
            });
            return;
          }
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          if (!sentDispatch) {
            sentDispatch = true;
            response.end(sse({ tool_calls: [{ index: 0, id: 'call-recovery', type: 'function', function: { name: 'AgentRun', arguments: JSON.stringify({
              profile: 'agent', model_alias: 'stub', effort: 'high', background: true,
              name: 'recovery_probe', description: 'Example interrupted run', prompt: originalPrompt,
            }) } }] }, 'tool_calls'));
          } else {
            response.end(sse({ content: 'Parent received receipt.' }, 'stop'));
          }
        });
      });
      await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
      const address = provider.address();
      if (address === null || typeof address === 'string') throw new Error('provider did not bind');
      const server = fixture.server!;
      const client = createKlient({ endpoint: fixture.base, token: bearerToken(server) });
      try {
        const core = server.core;
        const config = core.accessor.get(IConfigService);
        await config.set('retry', { maxAttempts: 1 }, ConfigTarget.Memory);
        await core.accessor.get(IModelCatalogMutationService).updateProvider('stub', { base_url: `http://127.0.0.1:${address.port}/v1` });
        await core.accessor.get(IModelCatalogMutationService).updateModel('stub', { max_context_size: 100000 });
        if (usesRecoverySwitch) await core.accessor.get(IModelCatalogMutationService).updateModel('stub-alt', { max_context_size: 100000 });
        const id = await createSession(fixture.home!);
        await createMainAgent(id);
        const session = getLiveSessionById(core.accessor, id)!;
        const lifecycle = session.accessor.get(IAgentLifecycleService);
        const main = lifecycle.get('main')!;
        await main.accessor.get(IAgentProfileService).bind({ profile: 'agent', model: 'stub' });
        main.accessor.get(IAgentPermissionModeService).setMode('yolo');
        const tasks = main.accessor.get(IAgentTaskService);
        const metadata = session.accessor.get(ISessionMetadata);
        const launch = await call('POST', `/api/sessions/${id}/prompts`, { content: [{ type: 'text', text: 'Dispatch the isolated recovery probe.' }] });
        expect(launch.body.code, launch.body.msg).toBe(0);
        const originalTask = await vi.waitFor(() => {
          const task = tasks.list(false).find((entry) => entry.kind === 'agent' && entry.status === 'failed');
          if (task?.kind !== 'agent' || task.agentId === undefined) throw new Error('Original failed task has not settled');
          return { id: task.taskId, agentId: task.agentId };
        }, { timeout: 10_000 });
        const child = lifecycle.get(originalTask.agentId)!;
        const childTurns = child.accessor.get(IAgentStateService);
        const initialTurn = childTurns.get(turnKey).lastEnded!;
        expect(initialTurn.reason).toBe('failed');
        const originalPair = { taskId: originalTask.id, turnId: initialTurn.turnId };
        expect((await metadata.read()).agents?.[child.id]?.taskOutcomeTurn).toEqual(originalPair);
        expect(originalRequests).toBe(1);

        const recover = (taskId = originalTask.id) => client.rest!.sessions.recoverSubagentTask(id, taskId, { agent_id: child.id, locale: 'zh' });
        const path = `/api/sessions/${id}/tasks:recover/${originalTask.id}`;
        if (usesRecoverySwitch) {
          const worker = client.session(id).agent(child.id);
          const expectedThinking = await worker.preflightModelSwitch({ model: 'stub-alt', failedRunRecovery: true });
          expect(expectedThinking.failedRunRecovery).toBe(true);
          const switched = await worker.switchModel({ operationId: 'child-recovery-model', model: 'stub-alt', mode: 'direct',
            selectedFromModel: 'stub', expectedThinking, failedRun: { turnId: initialTurn.turnId, taskId: originalTask.id } });
          expect(switched).toMatchObject({ state: 'completed', agentId: child.id, binding: { model: 'stub-alt' } });
          expect(childModels).toEqual(['stub']);
          expect((await metadata.read()).agents?.[child.id]?.model).toBe('stub-alt');
          const resume = (modelSwitchId: string) => client.rest!.sessions.recoverSubagentTask(id, originalTask.id, {
            agent_id: child.id, model_switch_id: modelSwitchId,
          });
          expect(await resume('unknown-switch')).toEqual({ status: 'stale' });
          if (scenario === 'switch during recovery') {
            const concurrent = createKlient({ endpoint: fixture.base, token: bearerToken(server) });
            const entered = promiseGate<void>();
            const releaseLaunch = promiseGate<void>();
            const hook = session.accessor.get(ISessionSubagentService).hooks.onWillStartAgentTask.register('switch-concurrently', async () => {
              entered.resolve();
              await releaseLaunch.promise;
            });
            try {
              const attempt = resume(switched.operationId);
              const arrived = await Promise.race([entered.promise.then(() => 'entered' as const), attempt.then(() => 'not-entered' as const)]);
              expect(arrived).toBe('entered');
              try {
                const alternate = await concurrent.session(id).agent(child.id)
                  .switchModel({ operationId: 'second-client-child-model', model: 'stub', mode: 'direct' });
                expect(alternate).toMatchObject({ state: 'completed', binding: { model: 'stub' } });
              } finally { releaseLaunch.resolve(); }
              expect(await attempt).toEqual({ status: 'stale' });
              expect(childModels).toEqual(['stub']);
              expect(tasks.list(false).filter(task => task.kind === 'agent' && task.agentId === child.id)).toHaveLength(1);
            } finally {
              releaseLaunch.resolve();
              await hook.dispose();
              await concurrent.close();
            }
            expect(await recover()).toEqual({ status: 'submitted' });
            return;
          }
          const duplicateReceipts = await Promise.all([resume(switched.operationId), resume(switched.operationId)]);
          expect(duplicateReceipts.map(receipt => receipt.status)).toContain('submitted');
          await vi.waitFor(() => {
            expect(tasks.list(false).filter(task => task.kind === 'agent' && task.agentId === child.id && task.status === 'completed')).toHaveLength(1);
          }, { timeout: 10_000 });
          expect(childModels).toEqual(['stub', 'stub-alt']);
          const execution = child.accessor.get(IAgentExecutionService);
          await execution.settled();
          const followUp = await execution.run({ kind: 'prompt', prompt: 'Later unnamed model follow-up.' }, {
            signal: new AbortController().signal, parentReceiptManaged: true,
          });
          await followUp.completion;
          expect(childModels).toEqual(['stub', 'stub-alt', 'stub-alt']);
          expect(main.accessor.get(IAgentProfileService).getModel()).toBe('stub');
          return;
        }
        if (scenario === 'upstream retry denied') {
          expect(initialTurn.error?.details).toMatchObject({ upstream_retryable: false });
          expect(await recover()).toEqual({ status: 'stale' });
          expect(recoveryRequests).toBe(0);
          return;
        }
        if (scenario === 'later auth failure') {
          const execution = child.accessor.get(IAgentExecutionService);
          for (const [prompt, statusCode] of [[laterTransientPrompt, 503], [laterPrompt, 401]] as const) {
            const later = await execution.run({
              kind: 'prompt', prompt,
              origin: { kind: 'task', taskId: prompt, notificationId: `${prompt}-notification`, status: 'completed' },
            }, { signal: new AbortController().signal, parentReceiptManaged: true });
            await expect(later.completion).rejects.toThrow();
            await execution.settled();
            const last = childTurns.get(turnKey).lastEnded!;
            expect(last.turnId).toBeGreaterThan(initialTurn.turnId);
            expect(last.error?.details).toMatchObject({ statusCode });
            expect((await metadata.read()).agents?.[child.id]?.labels?.[COLLABORATION_LATEST_TASK_LABEL]).toBe(originalTask.id);
            expect(await recover()).toEqual({ status: 'stale' });
          }
          expect(recoveryRequests).toBe(0);
          return;
        }

        const originalLabels = (await metadata.read()).agents?.[child.id]?.labels;
        await metadata.updateAgent(child.id, (meta) => ({
          ...meta, taskOutcomeTurn: undefined,
          labels: Object.fromEntries(Object.entries(meta.labels ?? {}).filter(([key]) => !key.startsWith('dispatchResume:'))),
        }));
        expect((await metadata.read()).agents?.[child.id]?.taskOutcomeTurn).toBeUndefined();
        expect(await recover()).toEqual({ status: 'stale' });
        await metadata.updateAgent(child.id, (meta) => ({ ...meta, taskOutcomeTurn: originalPair, labels: originalLabels }));
        expect((await metadata.read()).agents?.[child.id]?.taskOutcomeTurn).toEqual(originalPair);
        await config.set('subagent', { maxDirectChildren: 1 }, ConfigTarget.Memory);
        const releaseCapacity = session.accessor.get(ISessionDispatchService).reserveExecution('capacity-occupier', 'main');
        try {
          await expect(recover()).rejects.toMatchObject({ code: ErrorCode.SESSION_BUSY });
          expect(recoveryRequests).toBe(0);
        } finally { releaseCapacity(); }
        await config.set('subagent', { maxDirectChildren: 4 }, ConfigTarget.Memory);

        const files = core.accessor.get(IFileService);
        const draft = await files.save(Readable.from('Unsent attachment'), 'draft.txt', { mimeType: 'text/plain' });
        expect((await call('POST', path, { agent_id: child.id, content: [{ type: 'file', file_id: draft.id }] })).body.code).not.toBe(0);
        expect((await call('POST', path, { agent_id: 'wrong-agent' })).body.data).toEqual({ status: 'stale' });
        const peer = (label: string, scopes: ('read' | 'execute')[]) => server.admission.approvePeer(
          { homeId: randomUUID(), hostId: randomUUID(), protocol: 1 }, label, false, undefined, 'restricted_peer', scopes,
        );
        const reader = await peer('Read-only recovery peer', ['read']);
        const readOnly = await fetch(`${fixture.base}${path}`, {
          method: 'POST', body: JSON.stringify({ agent_id: child.id }),
          headers: { authorization: `Bearer ${reader.peerToken}`, 'content-type': 'application/json' },
        });
        expect(readOnly.status).toBe(403);
        expect(await readOnly.json()).toMatchObject({ msg: 'mesh_capability_denied' });
        const executor = await peer('Execute recovery peer', ['read', 'execute']);
        const peerClient = createKlient({ endpoint: fixture.base, token: executor.peerToken });
        try {
          const receipts = await Promise.all([recover(), peerClient.rest!.sessions.recoverSubagentTask(id, originalTask.id, { agent_id: child.id, locale: 'zh' })]);
          expect(receipts.map((receipt) => receipt.status)).toContain('submitted');
        } finally { await peerClient.close(); }
        const failedRetry = await vi.waitFor(() => {
          const task = tasks.list(false).find((entry) => entry.kind === 'agent' && entry.taskId !== originalTask.id && entry.status === 'failed');
          if (task === undefined) throw new Error('Recovered task has not failed yet');
          return task;
        }, { timeout: 10_000 });
        const updatedPair = (await metadata.read()).agents?.[child.id]?.taskOutcomeTurn;
        expect(updatedPair?.taskId).toBe(failedRetry.taskId);
        expect(updatedPair?.turnId).toBeGreaterThan(initialTurn.turnId);
        expect(await recover()).toEqual({ status: 'stale' });
        expect(await recover(failedRetry.taskId)).toEqual({ status: 'submitted' });
        await vi.waitFor(() => expect(recoveryRequests).toBe(2));
        release.resolve();
        await vi.waitFor(() => {
          const newTasks = tasks.list(false).filter((task) => task.kind === 'agent' && task.agentId === child.id && task.status === 'completed');
          expect(newTasks).toHaveLength(1);
          expect(newTasks[0]?.terminalNotificationSuppressed).not.toBe(true);
          const messages = main.accessor.get(IAgentContextMemoryService).get();
          expect(messages.filter((message) => JSON.stringify(message.content).includes('Child recovered once.'))).toHaveLength(1);
        }, { timeout: 10_000 });
        expect((await files.get(draft.id)).meta).toEqual(draft);
        expect(recoveryRequests).toBe(2);
      } finally {
        release.resolve();
        await client.close();
        await new Promise<void>(resolve => provider.close(() => resolve()));
      }
    },
    90_000,
  );
});
