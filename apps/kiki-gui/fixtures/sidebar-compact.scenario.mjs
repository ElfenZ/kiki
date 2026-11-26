import { sessionRecord } from './helpers.mjs';

const now = Date.now();
const sessions = Array.from({ length: 24 }, (_, index) => sessionRecord(`session_compact_${index}`, {
  title: ['Review release notes', '等待确认发布范围', 'Check sidebar spacing', '已卸载的历史会话', 'A long session title that must leave room for its timestamp'][index % 5],
  workspace_id: index < 12 ? 'wd_current_000000000001' : 'wd_other_000000000002',
  updated_at: new Date(now - (index + 1) * 60_000).toISOString(),
  busy: index === 0,
  executing: index === 0,
  pending_interaction: index === 1 ? 'question' : 'none',
  last_seq: index === 2 ? 6 : 0,
  last_turn_reason: index === 2 ? 'completed' : undefined,
  residency: index % 5 === 3 ? 'cold' : 'resident',
}));

export default {
  experimentalFlags: { session_idle_eviction: true },
  workspaces: ['current', 'other'].map((key, index) => ({ id: `wd_${key}_${index === 0 ? '000000000001' : '000000000002'}`, root: `C:/fixture/${key}`, name: key === 'current' ? 'Product workspace' : 'Archive workspace', created_at: new Date(now).toISOString(), last_opened_at: new Date(now - index * 60_000).toISOString(), session_count: 12, pinned: false })),
  sessions,
  snapshots: Object.fromEntries(sessions.map((record) => [record.id, { messages: [], has_more: false }])),
};
