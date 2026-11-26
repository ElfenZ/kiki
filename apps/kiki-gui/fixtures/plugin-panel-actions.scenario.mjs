import pipeline from './tool-pipeline.scenario.mjs';
import { ts } from './helpers.mjs';

export const WORKSPACE_A = 'wd_fixture_000000000000';
export const WORKSPACE_B = 'wd_fixture_000000000001';

export default {
  ...pipeline,
  workspaces: [
    { id: WORKSPACE_A, root: 'C:/fixture/workshop', name: 'Workshop A', pinned: false, created_at: ts(), last_opened_at: ts(), session_count: 1 },
    { id: WORKSPACE_B, root: 'C:/fixture/second', name: 'Workshop B', pinned: false, created_at: ts(), last_opened_at: ts(), session_count: 0 },
  ],
};
