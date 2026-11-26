import nativeSsh from './native-ssh.scenario.mjs';
import { commitAssistant, promptDone, streamSteps, turnEnd, turnStart, workChanged } from './helpers.mjs';

export default {
  ...nativeSsh,
  onPrompt: (_text, _sid, session) => {
    const turn = session.messages.filter((message) => message.role === 'user').length;
    const reply = 'Checked the active SSH context.';
    return [
      turnStart(turn), workChanged(true),
      ...streamSteps('assistant.delta', turn, reply),
      turnEnd(turn), commitAssistant('$SID', reply), promptDone(), workChanged(false),
    ];
  },
  agentPanel: {
    context: 'live', owner: { profile: 'agent', agent_id: 'main' }, available: true,
    profile: { name: 'agent', restrict_models_to_menu: false }, targets: [],
  },
  ssh: {
    ...nativeSsh.ssh,
    hosts: [
      ...nativeSsh.ssh.hosts,
      ...Array.from({ length: 24 }, (_, index) => {
        const number = String(index + 1).padStart(2, '0');
        return { id: `worker-${number}`, name: `Worker ${number}`, hostname: `worker-${number}.example.test`, agentAccess: 'offered' };
      }),
    ],
  },
};
