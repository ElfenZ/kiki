import contextRing from './context-ring.scenario.mjs';
import { turnStart, turnEnd, workChanged } from './helpers.mjs';

const fixture = structuredClone(contextRing);
fixture.agentPanel.metrics.main.contextTokens = 19_000;
fixture.agentPanel.metrics.main.contextLimit = 100_000;
fixture.models[0].max_context_size = 100_000;
fixture.sessions[0].title = 'Fixture: composer actions';
fixture.sessions[0].usage.context_tokens = 19_000;
fixture.sessions[0].usage.context_limit = 100_000;
const agent = fixture.snapshots.session_fixture_context_ring.agent_transcripts.main.meta.agent;
agent.contextTokens = 19_000;
agent.maxContextTokens = 100_000;
fixture.onPrompt = [
  turnStart(1),
  workChanged(true),
  { frame: { type: 'assistant.delta', offset: 0, payload: { turnId: 1, delta: 'The fixture turn waits for the stop action.' } } },
  { waitFor: 'release' },
  turnEnd(1),
  workChanged(false),
];

export default fixture;
