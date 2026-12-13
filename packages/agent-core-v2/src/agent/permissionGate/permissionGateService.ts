import { isDeepStrictEqual } from 'node:util';
import { Service } from '#/_base/di/service';
import { LifecycleScope } from '#/app/scopes';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentPermissionPolicyService } from '#/agent/permissionPolicy/permissionPolicy';
import type { PermissionData } from '#/agent/permissionPolicy/types';
import { IAgentPermissionRulesService } from '#/agent/permissionRules/permissionRules';
import { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import type {
  BeforeExecuteDecision,
  BeforeToolExecuteEvent,
  ResolvedToolExecutionHookContext,
} from '#/agent/toolExecutor/toolHooks';
import { ITelemetryService } from '#/app/telemetry/telemetry';

import { IAgentPermissionGate } from './permissionGate';

export class AgentPermissionGate extends Service implements IAgentPermissionGate {
  declare readonly _serviceBrand: undefined;
  constructor(
    @IAgentPermissionModeService private readonly modeService: IAgentPermissionModeService,
    @IAgentPermissionRulesService private readonly rulesService: IAgentPermissionRulesService,
    @IAgentPermissionPolicyService private readonly policyService: IAgentPermissionPolicyService,
    @IAgentToolApprovalService private readonly toolApproval: IAgentToolApprovalService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IAgentToolExecutorService toolExecutor: IAgentToolExecutorService,
  ) {
    super();
    this._register(toolExecutor.onBeforeExecuteTool((event) => this.adjudicate(event)));
  }

  data(): PermissionData {
    return {
      mode: this.modeService.mode,
      rules: [...this.rulesService.rules],
    };
  }

  private async evaluate(context: ResolvedToolExecutionHookContext) {
    const evaluation = await this.policyService.evaluate(context);
    if (context.execution.requireApprovalInAuto === true && evaluation?.policyName === 'auto-mode-approve') {
      return { policyName: 'fallback-ask', result: { kind: 'ask' as const } };
    }
    return evaluation;
  }

  private async adjudicate(event: BeforeToolExecuteEvent): Promise<void> {
    const evaluation = await this.evaluate(event);
    if (event.execution.revalidatePermissionOnDeferredStart === true) {
      event.revalidatePermission?.(async (signal) => {
        signal.throwIfAborted();
        const current = await this.evaluate({ ...event, signal });
        signal.throwIfAborted();
        if (current?.result.kind === 'deny') throw new Error(current.result.message ?? 'Command denied.');
        if (current?.result.kind === 'approve') return;
        if (current === undefined && evaluation === undefined) return;
        if (current?.result.kind === 'ask' && evaluation?.result.kind === 'ask' &&
            current.policyName === evaluation.policyName && isDeepStrictEqual(current.result.reason, evaluation.result.reason)) return;
        throw new Error('Command authorization changed while queued; it was not started.');
      });
    }
    if (evaluation === undefined) return;
    const { result, policyName } = evaluation;
    this.telemetry.track2('permission_policy_decision', {
      turn_id: event.turnId,
      tool_call_id: event.toolCall.id,
      policy_name: policyName,
      tool_name: event.toolCall.name,
      permission_mode: this.modeService.mode,
      decision: result.kind,
      ...result.reason,
    });
    if (result.kind === 'ask') {
      event.waitUntil(() => this.toolApproval.requestToolApproval(event, result, policyName));
      return;
    }
    if (result.kind === 'approve') {
      event.pass(result.executionMetadata);
      return;
    }
    const resolved = await this.toolApproval.resolvePermissionResolution(result, event, policyName);
    if (resolved?.veto !== undefined) {
      event.veto(resolved.veto);
    }
  }

  async authorize(
    context: ResolvedToolExecutionHookContext,
  ): Promise<BeforeExecuteDecision | undefined> {
    const evaluation = await this.evaluate(context);
    if (evaluation === undefined) return undefined;
    this.telemetry.track2('permission_policy_decision', {
      turn_id: context.turnId,
      tool_call_id: context.toolCall.id,
      policy_name: evaluation.policyName,
      tool_name: context.toolCall.name,
      permission_mode: this.modeService.mode,
      decision: evaluation.result.kind,
      ...evaluation.result.reason,
    });
    const decision = await this.toolApproval.resolvePermissionResolution(
      evaluation.result,
      context,
      evaluation.policyName,
    );
    return context.permissionAuthority === 'external-inherit' && decision === undefined
      ? { permissionDecision: 'approved' } : decision;
  }
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentPermissionGate,
  AgentPermissionGate,
  ScopeActivation.OnScopeCreated,
  'permissionGate',
);
