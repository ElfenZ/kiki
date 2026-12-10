import { sessionRecord } from './helpers.mjs';

export const SID = 'session_ssh_many_hosts';
export const hosts = Array.from({ length: 32 }, (_, index) => ({
  id: `worker-${index + 1}`,
  name: `Worker ${index + 1}`,
  hostname: `worker-${index + 1}.example.com`,
  user: 'deploy',
  agentAccess: 'offered',
}));

export default {
  experimentalFlags: { native_ssh: true },
  ssh: { hosts, session: { [SID]: [hosts[0].id] } },
  sessions: [sessionRecord(SID, { title: 'Fixture: SSH host list' })],
  snapshots: { [SID]: { messages: [] } },
};
