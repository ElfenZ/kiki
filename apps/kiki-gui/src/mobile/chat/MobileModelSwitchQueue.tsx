/**
 * Mobile model-switch queue: the transcript notice actions plus the one panel
 * behind them.
 *
 * A pending switch row offers change/cancel in the transcript. Editing has to
 * re-submit the operation that row belongs to — same operation id, carrying the
 * revision the panel opened on — so the engine refuses a stale edit instead of
 * quietly replacing the queued target. The panel also lets the user land that
 * queued switch on a different model: the picked target drives the title, the
 * mode hints and the effort levels, and travels as `toModel`. Picking a model in
 * the composer stays an unsent per-message override: nothing here opens an
 * operation or sends a prompt.
 *
 * The flow, queue reconciliation, effort resolution and panel are the desktop
 * ones (`useModelSwitchFlow` + `ModelSwitchDialog`) reached through the shared
 * `ModelPicker`, so a target the catalog no longer lists stays visible and
 * effort validation follows the same catalog rules as a first-time switch.
 *
 * Rendered inside the lazily loaded chat workspace, which already publishes this
 * chat's `ConnectionScope`: the queue is read through that scope.
 */

import { useMemo, useState, type ReactNode } from 'react';

import type { ModelCatalogItem, ModelSwitchConfig } from '@kiki/protocol';
import { MAIN_AGENT_ID } from '@kiki/session-core/session';

import {
  useModelSwitchFlow,
  type ModelSwitchCatalogItem,
} from '../../components/agent-workspace/useModelSwitchFlow';
import {
  ModelSwitchDialog,
  type ModelSwitchChoice,
} from '../../components/model-switch/ModelSwitchDialog';
import { useModelSwitches } from '../../components/model-switch/useModelSwitches';
import { ModelPicker } from '../../components/ModelPicker';
import { FORM_SELECT_TRIGGER } from '../../components/settings/SettingsPrimitives';
import {
  ModelSwitchActionsContext,
  type ModelSwitchNoticeActions,
} from '../../components/timeline/transcriptDeliveryContext';
import { useI18n } from '../../i18n';
import type { KikiClient } from '../../lib/client';

export interface MobileModelSwitchQueueProps {
  readonly sessionId: string;
  readonly client: KikiClient;
  /** False until the session read completes: no queue read and no notice actions. */
  readonly active: boolean;
  readonly catalogItems?: readonly ModelSwitchCatalogItem[];
  /**
   * The full `/models` rows for the target picker. Separate from
   * `catalogItems`, which the flow only needs for effort resolution: the shared
   * picker renders provider groups and fact badges from the complete row.
   */
  readonly pickerModels?: readonly ModelCatalogItem[];
  /** The model the agent is bound to; an unsent composer pick never counts. */
  readonly currentModel?: string;
  readonly carriedThinking?: string;
  /**
   * This screen's own settings read, so opening the panel costs no second
   * `/config` call. Undefined lets the flow read it itself — resolving
   * "remember" against schema defaults would rewrite a stored rule table the
   * user never touched.
   */
  readonly configModelSwitch?: ModelSwitchConfig;
  readonly busy?: boolean;
  readonly children: ReactNode;
}

const REQUIRED_CLIENT_METHODS = [
  'listAgentModelSwitches',
  'subscribeAgentModelSwitches',
  'updateAgentModelSwitch',
  'cancelAgentModelSwitch',
  'recoverAgentModelSwitch',
  // The panel falls back to this read when the screen has no settings yet;
  // `patchConfig` stays optional because only the remember checkbox writes.
  'getConfig',
] as const;

/** Clients that cannot answer the switch queue keep the notices copy-only. */
export function supportsMobileModelSwitchQueue(client: KikiClient): boolean {
  const surface = client as unknown as Record<string, unknown>;
  return REQUIRED_CLIENT_METHODS.every((method) => typeof surface[method] === 'function');
}

const EMPTY_ACTIONS: ModelSwitchNoticeActions = {};

export function MobileModelSwitchQueue(props: MobileModelSwitchQueueProps) {
  if (!supportsMobileModelSwitchQueue(props.client)) {
    return (
      <ModelSwitchActionsContext.Provider value={EMPTY_ACTIONS}>
        {props.children}
      </ModelSwitchActionsContext.Provider>
    );
  }
  return <MobileModelSwitchQueueBody {...props} />;
}

function MobileModelSwitchQueueBody({
  sessionId,
  client,
  active,
  catalogItems,
  pickerModels,
  currentModel,
  carriedThinking,
  configModelSwitch,
  busy = false,
  children,
}: MobileModelSwitchQueueProps) {
  const { t } = useI18n();
  const switches = useModelSwitches(sessionId, active ? MAIN_AGENT_ID : undefined);
  const {
    noticeActions,
    dialog,
    dialogEffort,
    checkThinking,
    preflightRevision,
    resolveTargetSwitchEffort,
    submitting,
    submit,
    setDialog,
  } = useModelSwitchFlow({
    client,
    sessionId,
    agentId: MAIN_AGENT_ID,
    catalogItems,
    currentModel,
    carriedThinking,
    switches,
    rawConfigModelSwitch: configModelSwitch,
  });

  const editingOperationId = dialog?.editingOperationId;
  const editingRevision = dialog?.editingRevision;
  const entries = switches.switches;
  // `switches` is a fresh object every render; its refresh callback is stable.
  const refreshSwitches = switches.refresh;
  // The target the panel saves. Seeded from the queued operation and dropped
  // with the panel, so one edit never leaks a target into the next.
  const [picked, setPicked] = useState<{ readonly operationId: string; readonly model: string } | undefined>(undefined);
  const targetModel = picked !== undefined && picked.operationId === editingOperationId
    ? picked.model
    : dialog?.toModel;

  const editingEntry = editingOperationId === undefined
    ? undefined
    : entries.find((candidate) => candidate.input.operationId === editingOperationId);
  // Another surface either settled the operation (nothing left to edit) or
  // re-targeted it (this panel's revision is now stale). Saving could only fail,
  // so the panel closes and the notice speaks for the operation; pressing change
  // again reads the current target.
  const closedElsewhere =
    editingOperationId !== undefined
    && (editingEntry === undefined || editingEntry.receipt.state !== 'pending' || editingEntry.revision !== editingRevision);
  const open = dialog !== undefined && !closedElsewhere;
  // A refresh after a failed save still exposes the old revision until it settles.
  const saving = submitting || switches.loading;

  // Retarget from the queued operation's effort only. Automatic must stay
  // automatic even when the currently bound model uses a fixed effort.
  const editedThinking = editingEntry?.input.thinking;
  const targetEffort = useMemo(() => {
    if (dialog === undefined || targetModel === undefined || targetModel === dialog.toModel) return dialogEffort;
    return resolveTargetSwitchEffort(targetModel, editedThinking || undefined);
  }, [dialog, dialogEffort, editedThinking, resolveTargetSwitchEffort, targetModel]);

  const actions = useMemo<ModelSwitchNoticeActions>(
    () => ({
      pendingOperationId: noticeActions.pendingOperationId,
      edit: (operationId) => {
        const entry = entries.find((candidate) => candidate.input.operationId === operationId);
        if (entry === undefined || entry.receipt.state !== 'pending') {
          // The notice outlived its operation: re-read the queue so the row
          // leaves it, rather than opening a panel whose only save would fail.
          refreshSwitches();
          return;
        }
        setPicked(undefined);
        noticeActions.edit?.(operationId);
      },
      cancel: noticeActions.cancel,
      retry: noticeActions.retry,
      retryAsFresh: noticeActions.retryAsFresh,
      keepOriginal: noticeActions.keepOriginal,
    }),
    [entries, noticeActions, refreshSwitches],
  );

  const closeDialog = () => {
    setPicked(undefined);
    setDialog(undefined);
  };



  const onConfirm = (choice: ModelSwitchChoice) => {
    if (dialog === undefined || dialog.editingOperationId === undefined) {
      // This panel only edits a queued operation; anything else would submit a
      // second, unrequested switch.
      closeDialog();
      return;
    }
    void submit({
      fromModel: dialog.fromModel,
      toModel: targetModel ?? dialog.toModel,
      mode: choice.mode,
      remember: choice.remember,
      effort: choice.effort,
      expectedThinking: choice.expectedThinking,
      editingOperationId: dialog.editingOperationId,
      editingRevision: dialog.editingRevision,
    }).then((accepted) => {
      // Refresh after a failure to reconcile a possibly stale revision before retrying.
      if (!accepted) refreshSwitches();
    });
  };

  return (
    <ModelSwitchActionsContext.Provider value={actions}>
      {children}
      {open ? (
        <ModelSwitchDialog
          open
          fromModel={dialog.fromModel}
          toModel={targetModel ?? dialog.toModel}
          initialMode={dialog.initialMode}
          editing
          busy={busy}
          submitting={saving}
          matchedRuleId={dialog.matchedRuleId}
          efforts={targetEffort?.efforts}
          initialEffort={targetEffort?.effort}
          defaultEffort={targetEffort?.defaultEffort}
          effortAdjustedFrom={targetEffort?.adjustedFrom}
          preflight={checkThinking}
          preflightRevision={preflightRevision}
          modelPicker={
            editingOperationId === undefined ? undefined : (
              <TargetModelPicker
                models={pickerModels ?? []}
                value={targetModel ?? dialog.toModel}
                label={t('modelSwitch.dialog.targetModel')}
                disabled={saving}
                onChange={(next) => {
                  setPicked(next === (dialog.toModel ?? '') ? undefined : { operationId: editingOperationId, model: next });
                }}
              />
            )
          }
          onConfirm={onConfirm}
          onCancel={closeDialog}
        />
      ) : null}
    </ModelSwitchActionsContext.Provider>
  );
}

/**
 * The queued operation's target model. The shared picker keeps a target the
 * catalog no longer lists visible instead of dropping it on open.
 */
function TargetModelPicker({
  models,
  value,
  label,
  disabled,
  onChange,
}: {
  readonly models: readonly ModelCatalogItem[];
  readonly value: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly onChange: (model: string) => void;
}) {
  return (
    <div data-model-switch-target className="flex flex-col gap-1.5 px-1.5">
      <span id="mobile-model-switch-target-label" className="text-[12px] text-ink-soft">
        {label}
      </span>
      <ModelPicker
        id="mobile-model-switch-target"
        models={models}
        value={value}
        onChange={onChange}
        disabled={disabled}
        allowCustomValue={false}
        ariaLabelledBy="mobile-model-switch-target-label"
        buttonClassName={`${FORM_SELECT_TRIGGER} w-full`}
        density="compact"
        placement="above"
      />
    </div>
  );
}
