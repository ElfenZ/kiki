import { captureProfileModelMenu } from '@kiki/agent-profiles/agentProfile';
import type { AgentProfile, ResolvedAgentProfileRoute } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { aliasIdentity, applyLease, applySpawnPolicy } from '#/app/agentProfileCatalog/applySubagentLease';
import { resolveProfileThinkingDefault } from '#/app/agentProfileCatalog/modelProfileOverlay';
import { resolveSnapshotProfileDefinition } from '#/app/agentProfileCatalog/subagentDispatch';
import type { IModelService } from '#/kosong/model/model';
import type { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import { applyFileCallerCeiling, type BoundProfile } from './boundProfile';
import type { ProfileModelState } from './profileOps';

export function resolveSwitchRoleProfile(state: Partial<ProfileModelState>, catalog: ISessionAgentProfileCatalog, models: IModelService,
  options: { readonly useDefaultWhenUnbound?: boolean } = {},
): AgentProfile | BoundProfile | undefined {
  const bound = state.boundProfile;
  if (
    bound?.fileSources !== undefined ||
    state.execution?.selection.profile_file !== undefined ||
    state.dispatchDecision?.selectionKind === 'profile_file'
  ) {
    return bound;
  }
  const profileName = state.profileName ?? (options.useDefaultWhenUnbound ? DEFAULT_AGENT_PROFILE_NAME : undefined);
  if (profileName === undefined && state.routeId === undefined) {
    return bound;
  }
  let selection: { readonly profile: AgentProfile; readonly baseProfile: AgentProfile; readonly route?: ResolvedAgentProfileRoute } | undefined;
  if (state.routeId !== undefined) {
    try {
      selection = catalog.resolveSelection({ route: state.routeId });
    } catch {
      selection = undefined;
    }
  } else if (profileName !== undefined) {
    const snapshot = catalog.snapshot?.();
    const catalogProfile =
      state.profileDefinitionId !== undefined && snapshot !== undefined
        ? resolveSnapshotProfileDefinition(snapshot, state.profileDefinitionId, profileName) ?? catalog.get(profileName)
        : profileName === DEFAULT_AGENT_PROFILE_NAME
          ? catalog.getDefault()
          : catalog.get(profileName);
    if (catalogProfile !== undefined && catalog.sourceRejection?.(catalogProfile) === undefined) {
      selection = { profile: catalogProfile, baseProfile: catalogProfile };
    }
  }
  if (selection === undefined) {
    return bound;
  }
  const executorId = state.executorId ?? selection.profile.executor ?? 'native';
  const external = executorId !== 'native';
  const resolveId = external ? (id: string) => id : aliasIdentity(models);
  const baseProfile = captureProfileModelMenu(
    selection.baseProfile,
    external ? (id) => id : (id) => models.resolveId(id),
  );
  const restrictModelsToMenu = bound !== undefined ? bound.restrictModelsToMenu : baseProfile.restrictModelsToMenu;
  const modelMenuConstraint = bound !== undefined ? bound.modelMenuConstraint : baseProfile.modelMenuConstraint;
  const modelMenuDiagnostics = bound !== undefined ? bound.modelMenuDiagnostics : baseProfile.modelMenuDiagnostics;
  const routedProfile: AgentProfile = {
    ...selection.profile,
    restrictModelsToMenu,
    modelMenuConstraint,
    modelMenuDiagnostics,
    thinkingEffort: selection.route === undefined
      ? selection.profile.thinkingEffort
      : selection.route.lockedThinkingEffort ?? resolveProfileThinkingDefault(
          baseProfile,
          selection.profile.modelAlias ?? '',
          resolveId ?? ((id) => id),
        ),
  };
  const leased = applyLease(routedProfile, state.appliedLease, resolveId);
  const effective = applyFileCallerCeiling(applySpawnPolicy(leased, state.spawnPolicy, resolveId));
  return effective;
}
