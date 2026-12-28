/**
 * 【切换模型重试】: the searchable model list, then the shared switch flow and
 * its panel, bound to the one agent whose run failed. It owns its own flow so a
 * parent page retrying a subagent never touches the parent's model, and it
 * leaves the page as soon as the pick is cancelled or the retry is settled.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import type { ModelBinding } from '@kiki/protocol';
import type { AgentForest, SessionViewState } from '@kiki/session-core/session';
import { MAIN_AGENT_ID } from '@kiki/session-core/session';
import { normalizeSelectableModelAlias, resolveCatalogModel } from '@kiki/session-core/settings';

import { useI18n } from '../../i18n';
import type { KikiClient } from '../../lib/client';
import type { FailedRunTarget } from '../../lib/failedRunRecovery';
import { useModelPickerMemory } from '../../lib/modelPickerMemory';
import { pushToast } from '../../lib/toasts';
import { useOptionalConnection } from '../../state/connection';
import { useModelSwitchFlow } from '../agent-workspace/useModelSwitchFlow';
import { ModelSwitchDialog } from '../model-switch/ModelSwitchDialog';
import { useModelSwitches } from '../model-switch/useModelSwitches';
import { ModelPicker } from '../ModelPicker';
import { useRecoveryAttempt } from './recoveryAttempts';

export interface SwitchModelRetryRequest {
  /** The failed run's lock, shared with its plain retry. */
  readonly key: string;
  readonly sessionId: string;
  /** The agent whose model changes: always the one that failed. */
  readonly agentId: string;
  readonly target: FailedRunTarget;
  /** The button that asked; the desktop list hangs from it. */
  readonly anchor: HTMLElement;
}

export interface SwitchModelRetryProps {
  readonly request: SwitchModelRetryRequest;
  readonly client: KikiClient;
  /** The timeline's own state: authoritative only for the agent it shows. */
  readonly state: SessionViewState;
  readonly shownAgentId: string;
  /** The failed agent's transcript state, when this window holds one. */
  readonly agentState?: SessionViewState;
  readonly forest?: AgentForest;
  readonly onDone: () => void;
}

export function SwitchModelRetry({
  request, client, state, shownAgentId, agentState, forest, onDone,
}: SwitchModelRetryProps) {
  const { t } = useI18n();
  const { sessionId, agentId, target, anchor } = request;
  const connection = useOptionalConnection();
  const memory = useModelPickerMemory(connection);
  const switches = useModelSwitches(sessionId, agentId);
  const modelsQuery = useQuery({ queryKey: ['models'], queryFn: () => client.listModels() });
  const models = modelsQuery.data?.items;
  const aliases = modelsQuery.data?.aliases;

  const recorded = (agentId === shownAgentId ? state.model : agentState?.model)
    ?? forest?.byId[agentId]?.model
    ?? state.snapshotSubagents.find((row) => row.agent_id === agentId)?.model
    ?? (agentId === MAIN_AGENT_ID ? state.session?.agent_config?.model : undefined);
  const capabilitiesQuery = useQuery({
    queryKey: ['agentCapabilities', { session_id: sessionId, agent_id: agentId }],
    queryFn: () => client.getAgentCapabilities({ session_id: sessionId, agent_id: agentId }),
    enabled: normalizeSelectableModelAlias(recorded) === undefined,
    staleTime: 30_000,
    retry: false,
  });
  const bound = normalizeSelectableModelAlias(recorded)
    ?? normalizeSelectableModelAlias(capabilitiesQuery.data?.profile?.model);
  const canonical = useCallback(
    (value: string) => resolveCatalogModel(models ?? [], value)?.id ?? value,
    [models],
  );
  const currentModel = bound === undefined ? undefined : canonical(bound);
  const currentModelBinding: ModelBinding | undefined = agentId === MAIN_AGENT_ID
    ? state.session?.agent_config?.model_binding
    : undefined;
  const effortSource = switches.dependency ?? switches.switches.findLast((entry) =>
    entry.receipt.state === 'completed' && canonical(entry.receipt.toModel) === currentModel);
  const sessionEffort = agentId === MAIN_AGENT_ID &&
    state.session?.agent_config?.execution?.sources['thinking'] === 'session'
    ? state.session.agent_config.execution.selection.overrides?.thinking
    : undefined;
  const carried = effortSource === undefined ? sessionEffort : effortSource.input.thinking;
  const carriedThinking = typeof carried === 'string' && carried !== '' ? carried : undefined;

  const { attempt, run } = useRecoveryAttempt(request.key);
  const runSwitch = useCallback((submit: () => unknown) => { run(submit, { switching: true }); }, [run]);
  const flow = useModelSwitchFlow({
    client,
    sessionId,
    agentId,
    catalogItems: models,
    catalogAliases: aliases,
    currentModel,
    currentModelBinding,
    carriedThinking,
    switches,
    failedRunRecovery: { client, target, run: runSwitch },
  });

  const [picking, setPicking] = useState(true);
  const [opening, setOpening] = useState(false);
  const confirming = useRef(false);
  const sending = attempt === 'submitting';
  const dialog = flow.dialog;

  // A list that cannot be offered says why instead of leaving a dead button.
  const unavailable = modelsQuery.isError
    ? 'transcript.retry.modelsUnavailable' as const
    : models !== undefined && bound === undefined && !capabilitiesQuery.isLoading
      ? 'transcript.retry.modelUnknown' as const
      : undefined;
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (unavailable === undefined) return;
    pushToast({ tone: 'error', text: t(unavailable) });
    done.current();
  }, [unavailable, t]);
  useEffect(() => {
    if (!picking && !opening && !sending && !flow.submitting && dialog === undefined) done.current();
  }, [picking, opening, sending, flow.submitting, dialog]);
  // A panel left over once the run was already retried (or may have been), or
  // one still naming a model the agent no longer runs on, cannot be confirmed.
  // Never while this flow is sending: closing would abort its own switch.
  useEffect(() => {
    if (dialog === undefined || flow.submitting) return;
    if (attempt === 'submitted' || attempt === 'unconfirmed' ||
        (currentModel !== undefined && dialog.fromModel !== currentModel)) {
      flow.setDialog(undefined);
    }
  }, [dialog, flow.submitting, flow.setDialog, attempt, currentModel]);

  const pick = (model: string) => {
    const sameBinding = currentModelBinding?.kind === 'alias'
      ? model === currentModelBinding.ref
      : currentModel !== undefined && canonical(model) === currentModel;
    if (sameBinding) return;
    setOpening(true);
    void flow.open(model).finally(() => { setOpening(false); });
  };

  const effort = flow.dialogEffort;
  return (
    <>
      {picking && models !== undefined && currentModel !== undefined ? (
        <div data-switch-retry-picker={agentId}>
          <ModelPicker
            models={models}
            aliases={aliases}
            value={currentModel}
            currentId={currentModel}
            onChange={pick}
            allowCustomValue={false}
            recentValues={memory.recent.slice(0, memory.limit)}
            recentLabel={t('modelPicker.recent')}
            ariaLabel={t('transcript.retry.pickModel')}
            searchPlaceholder={t('transcript.retry.pickModel')}
            buttonClassName="sr-only"
            hideChevron
            defaultOpen
            anchor={anchor}
            onOpenChange={(open) => {
              if (open) return;
              setPicking(false);
              // The button keeps the keyboard's place, and is where the panel returns focus.
              if (anchor.isConnected) anchor.focus({ preventScroll: true });
            }}
          />
        </div>
      ) : null}
      {dialog === undefined ? null : (
        <ModelSwitchDialog
          open
          stacked
          retrying
          fromModel={dialog.fromModel}
          fromModelLabel={dialog.fromModelLabel}
          toModel={dialog.toModel}
          toModelLabel={dialog.toModelLabel}
          initialMode={dialog.initialMode}
          submitting={flow.submitting || sending}
          matchedRuleId={dialog.matchedRuleId}
          efforts={effort?.efforts}
          initialEffort={effort?.effort}
          defaultEffort={effort?.defaultEffort}
          effortAdjustedFrom={effort?.adjustedFrom}
          preflight={flow.checkThinking}
          preflightRevision={flow.preflightRevision}
          modeDisabledReason={flow.dialogModeDisabledReason}
          onConfirm={(choice) => {
            if (confirming.current) return;
            confirming.current = true;
            void flow.submit({
              fromModel: dialog.fromModel,
              toModel: dialog.toModel,
              mode: choice.mode,
              remember: choice.remember,
              effort: choice.effort,
              expectedThinking: choice.expectedThinking,
              matchedRuleId: dialog.matchedRuleId,
            }).then((accepted) => {
              confirming.current = false;
              // A refused send leaves the panel: its reason and both retries are on the page behind it.
              if (!accepted) flow.setDialog(undefined);
            });
          }}
          onCancel={() => { flow.setDialog(undefined); }}
        />
      )}
    </>
  );
}
