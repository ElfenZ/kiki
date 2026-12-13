import settings from './settings.scenario.mjs';
import { sessionRecord } from './helpers.mjs';

export const SID = settings.sessions[0].id;
const queuedAt = Date.now() - 48_000;
export const QUEUED = 'bash-fixture000';
const TOOL = 'call-fixture-heavy';
export const PUBLIC_ID = 'session_local_heavy_cleanup';
const PRIVATE_ID = 'session_other_fixture';
const CLEANUP = 'bash-cleanup000';
const at = new Date(queuedAt).toISOString();

export default {
  ...settings,
  sessions: [
    ...settings.sessions.map((session) => ({ ...session, busy: true, main_turn_active: true })),
    sessionRecord(PUBLIC_ID, { title: 'Fixture: public cleanup' }),
    sessionRecord(PRIVATE_ID, { title: 'Fixture: private build', private: true }),
  ],
  config: { ...settings.config, local_heavy_tasks: { enabled: true, max_concurrent: 1, rules: [] } },
  localHeavyTasks: [
    { sessionId: PRIVATE_ID, agentId: 'main', taskId: 'bash-hidden0000', queuedAt, startedAt: queuedAt, phase: 'running', reason: 'builtin' },
    { sessionId: SID, agentId: 'main', taskId: QUEUED, toolCallId: TOOL, queuedAt, phase: 'queued', reason: 'rule', canCancel: true },
    { sessionId: PUBLIC_ID, agentId: 'main', taskId: CLEANUP, queuedAt, startedAt: queuedAt, phase: 'cleaning', reason: 'builtin', canRetryCleanup: true },
  ],
  snapshots: {
    ...settings.snapshots,
    [PUBLIC_ID]: { messages: [], tasks: [{ id: CLEANUP, session_id: PUBLIC_ID, kind: 'bash', status: 'failed', description: 'Fixture cleanup', created_at: at, started_at: at, cleanup_pending: true }] },
    [SID]: {
      ...settings.snapshots[SID],
      agent_transcripts: {
        main: { agent_id: 'main', has_more: false, seq: 1, items: [{
          kind: 'turn', turnId: 't1', ordinal: 1, state: 'running', origin: { kind: 'user' },
          userMessageId: 'um-fixture-heavy', prompt: 'Run the project test.', startedAt: at,
          steps: [{ kind: 'step', stepId: 't1.1', turnId: 't1', ordinal: 1, state: 'running', frames: [{
            kind: 'tool', frameId: 'frame-fixture-heavy', toolCallId: TOOL, name: 'Bash', state: 'running',
            input: { command: 'python run.py' }, display: { kind: 'command', command: 'python run.py' },
          }] }],
        }] },
      },
      tasks: [{ id: QUEUED, session_id: SID, kind: 'bash', status: 'queued', description: 'Fixture project test', heavy_reason: 'rule',
        created_at: new Date(queuedAt).toISOString(), queued_at: new Date(queuedAt).toISOString() }],
    },
  },
};
