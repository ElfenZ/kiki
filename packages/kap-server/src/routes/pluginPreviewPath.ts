import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import {
  agentScopeOf,
  IAgentLifecycleService,
  IAgentRuntimeBindingService,
  IFileSystemStorageService,
  ISessionContext,
  ISessionWorkspaceContext,
  sessionScopeOf,
  workspacePersistenceScope,
  type Scope,
} from '@kiki/agent-core-v2';
import { logicalByteSize } from '@kiki/agent-core-v2/persistence/coldSegmentLog';
import { readPersistedAgentRuntimeFacts } from '@kiki/agent-core-v2/session/agentRuntimeFacts';
import { AGENT_WIRE_RECORD_KEY } from '@kiki/agent-core-v2/wire/record';
import type { PluginUsageTarget } from '@kiki/protocol';

import { readSessionObserver } from '../lib/sessionObserver';
import { resolvePluginUsageWorkspace } from './pluginUsage';

export async function resolvePluginPreviewTarget(core: Scope, target: PluginUsageTarget) {
  if ('workspace_id' in target) {
    const workspace = await resolvePluginUsageWorkspace(core, target);
    return workspace === undefined ? undefined : { workspaceId: workspace.id, root: workspace.root, supportedRuntime: true };
  }
  const sessionId = target.session_id;
  const observer = await readSessionObserver(core, sessionId);
  if (observer === undefined) return undefined;
  const live = observer.live;
  const workspaceId = live?.accessor.get(ISessionContext).workspaceId ?? observer.summary!.workspaceId;
  const workspace = await resolvePluginUsageWorkspace(core, { workspace_id: workspaceId });
  if (workspace === undefined) return undefined;
  const root = live?.accessor.get(ISessionWorkspaceContext).workDir ?? observer.summary?.cwd ?? workspace.root;
  const main = live?.accessor.get(IAgentLifecycleService).get('main');
  if (main !== undefined) {
    const binding = main.accessor.get(IAgentRuntimeBindingService).get();
    return { workspaceId, root, supportedRuntime: binding.runtimeId === 'local' && binding.workspaceId === workspaceId };
  }
  const scope = agentScopeOf(sessionScopeOf(workspacePersistenceScope('sessions', workspaceId), sessionId), 'main');
  const storage = core.accessor.get(IFileSystemStorageService);
  if (await logicalByteSize(storage, scope, AGENT_WIRE_RECORD_KEY) === undefined) {
    return { workspaceId, root, supportedRuntime: true };
  }
  const facts = await readPersistedAgentRuntimeFacts(core, workspaceId, sessionId, 'main', undefined, undefined, { includeControls: true });
  const binding = facts.controls?.runtimeBinding;
  return {
    workspaceId,
    root,
    supportedRuntime: facts.controls !== undefined && (binding === undefined || (binding.runtimeId === 'local' && binding.workspaceId === workspaceId)),
  };
}

export async function pluginPreviewPath(root: string, input: string): Promise<string> {
  if (!isAbsolute(root) || input.length === 0 || input.length > 4096 || /\p{Cc}/u.test(input)
    || /^[a-z][a-z0-9+.-]*:/iu.test(input) || /^[\\/]/u.test(input)
    || input.split(/[\\/]/u).includes('..') || (sep === '\\' && input.includes(':'))) {
    throw new Error('Preview requires a workspace-relative file path');
  }
  const canonicalRoot = await realpath(root).catch(() => undefined);
  if (canonicalRoot === undefined) throw new Error('Preview workspace is unavailable');
  const file = await realpath(resolve(canonicalRoot, input)).catch(() => undefined);
  if (file === undefined) throw new Error('Preview file is unavailable');
  const inside = relative(canonicalRoot, file);
  if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new Error('Preview path is outside the workspace');
  }
  if (inside === '' || !(await stat(file).catch(() => undefined))?.isFile()) throw new Error('Preview path is not a file');
  return file;
}
