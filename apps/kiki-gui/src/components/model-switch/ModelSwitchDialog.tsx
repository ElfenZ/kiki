/**
 * ModelSwitchDialog — the second confirmation after a model pick: how the
 * conversation should continue on the new model (direct / compact / fresh)
 * and which thinking effort the target runs with. Three plain radio rows in
 * the existing type scale, one segmented effort row offering only the levels
 * the target supports, a "don't ask again" checkbox that writes the switch
 * preferences, and a shortcut into the settings card. Reuses ConfirmDialog,
 * so Esc / backdrop / Cancel all keep the current model, draft and
 * attachments untouched.
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

import type { ModelSwitchThinkingPreview } from '@kiki/protocol';
import { formatThinkingEffortWord } from '../../lib/thinkingEffort';
import { formatSwitchThinking, formatSwitchThinkingError } from './modelSwitchPreflight';
import { useI18n } from '../../i18n';
import type { ModelSwitchMode } from '../../lib/client';
import { ConfirmDialog } from '../ConfirmDialog';

const MODE_ORDER = ['fresh', 'direct', 'compact'] as const satisfies readonly ModelSwitchMode[];
const EFFORT_SELECTED_CLASS = 'bg-panel font-normal text-ink shadow-[var(--kiki-sheet-shadow)]';
const EFFORT_IDLE_CLASS = 'text-ink-soft hover:text-ink';

export interface ModelSwitchChoice {
  readonly mode: ModelSwitchMode;
  readonly remember: boolean;
  /** Concrete target effort; undefined keeps the target's own default. */
  readonly effort?: string;
  readonly expectedThinking?: ModelSwitchThinkingPreview;
}

export interface ModelSwitchDialogProps {
  readonly open: boolean;
  /** Canonical id of the model in use right now. */
  readonly fromModel: string;
  /** Optional display label for the current model (defaults to `fromModel`). */
  readonly fromModelLabel?: string;
  /** Canonical id of the picked target model. */
  readonly toModel: string;
  /** Optional display label for the target model (e.g. `ds → DS Beta`; defaults to `toModel`). */
  readonly toModelLabel?: string;
  /** Preselected mode: the preference resolution, or the edited operation's. */
  readonly initialMode: ModelSwitchMode;
  /**
   * Set when the panel edits a pending queue control item instead of
   * accepting a new one; confirm then reads as saving the change.
   */
  readonly editing?: boolean;
  /** Portal to `<body>`, for a host that would clip an inline panel. */
  readonly stacked?: boolean;
  /** Confirming also redoes the failed run that opened this panel. */
  readonly retrying?: boolean;
  /** Why a mode cannot be used here; its row is shown disabled with the reason. */
  readonly modeDisabledReason?: (mode: ModelSwitchMode) => string | undefined;
  /** A running turn: native switches apply before the next model request. */
  readonly busy?: boolean;
  /** Disable every control while the accept/update request is in flight. */
  readonly submitting?: boolean;
  /** Rule id the remember checkbox would update; undefined writes the default. */
  readonly matchedRuleId?: string;
  /**
   * Levels the target model offers, in display order. Undefined while the
   * catalog is unknown (no effort row); empty when the target has no effort.
   */
  readonly efforts?: readonly string[];
  /** Preselected level; undefined preselects the target's default. */
  readonly initialEffort?: string;
  /** The target's default level, named on the default option. */
  readonly defaultEffort?: string;
  /** The carried effort the target lacks, when the preselection stands in for it. */
  readonly effortAdjustedFrom?: string;
  readonly preflight?: (model: string, effort: string | undefined, signal: AbortSignal) => Promise<ModelSwitchThinkingPreview>;
  readonly preflightRevision?: number;
  readonly onConfirm: (choice: ModelSwitchChoice) => void;
  readonly onCancel: () => void;
  readonly onOpenSettings?: () => void;
  /**
   * A target-model row rendered above the mode radios. Surfaces that edit an
   * already-queued operation let the user change which model it lands on; the
   * caller owns that choice and re-renders with the new `toModel`, so the
   * title, hints and effort levels all follow it.
   */
  readonly modelPicker?: ReactNode;
}

export function ModelSwitchDialog({
  open,
  fromModel,
  fromModelLabel,
  toModel,
  toModelLabel,
  initialMode,
  editing = false,
  retrying = false,
  stacked,
  modeDisabledReason,
  busy = false,
  submitting = false,
  matchedRuleId,
  efforts,
  initialEffort,
  defaultEffort,
  effortAdjustedFrom,
  preflight,
  preflightRevision,
  onConfirm,
  onCancel,
  onOpenSettings,
  modelPicker,
}: ModelSwitchDialogProps) {
  const { t } = useI18n();
  const effortLabel = (level: string) => formatThinkingEffortWord(level, t);

  const sameModel = fromModel === toModel;
  const displayFromModel = fromModelLabel ?? fromModel;
  const displayToModel = toModelLabel ?? toModel;
  // A direct "switch" onto the bound model changes nothing; only the two
  // context-renewing modes mean something for the same-model entry.
  const modes: readonly ModelSwitchMode[] = sameModel ? MODE_ORDER.filter((entry) => entry !== 'direct') : MODE_ORDER;
  // The preselection must be a mode this panel actually shows: a same-model
  // entry never preselects the hidden direct row.
  const enabledModes = modes.filter((entry) => modeDisabledReason?.(entry) === undefined);
  const initialSelection = enabledModes.includes(initialMode)
    ? initialMode
    : enabledModes[0] ?? (modes.includes(initialMode) ? initialMode : modes[0]!);
  const levels = efforts ?? [];
  const initialLevel = initialEffort !== undefined && levels.includes(initialEffort) ? initialEffort : undefined;
  const [pickedMode, setPickedMode] = useState<ModelSwitchMode>(initialSelection);
  const [remember, setRemember] = useState(false);
  // `undefined`: untouched, follow the resolution; `null`: the user chose the
  // automatic row; a string: the user chose that level.
  const [pickedEffort, setPickedEffort] = useState<string | null | undefined>(undefined);
  const groupRef = useRef<HTMLDivElement>(null);
  const effortRef = useRef<HTMLDivElement>(null);
  // Re-arm the panel once per opening, not on every prop change: a target pick
  // re-renders with another model and other levels, and resetting there would
  // silently discard the mode and effort the user just chose.
  const armedRef = useRef(false);
  useEffect(() => {
    if (!open) {
      armedRef.current = false;
      return;
    }
    if (armedRef.current) return;
    armedRef.current = true;
    setPickedMode(initialSelection);
    setRemember(false);
    setPickedEffort(undefined);
  }, [open, initialSelection]);

  // The target can change under a standing pick (a retarget of a queued switch,
  // or a same-model entry hiding `direct`). A pick the new target cannot honour
  // falls back to that target's own resolution — which substitutes an illegal
  // level for a legal one — while an untouched or explicitly automatic effort
  // keeps following that resolution instead of freezing on a carried level.
  const mode = enabledModes.includes(pickedMode) ? pickedMode : initialSelection;
  const effort = pickedEffort === null
    ? undefined
    : pickedEffort !== undefined && levels.includes(pickedEffort)
      ? pickedEffort
      : initialLevel;

  const request = useMemo(() => open && preflight !== undefined
    ? { preflight, toModel, effort, revision: preflightRevision } : undefined, [open, preflight, toModel, effort, preflightRevision]);
  const [checked, setChecked] = useState<{
    request: NonNullable<typeof request>;
    result?: ModelSwitchThinkingPreview;
    error?: unknown;
  }>();
  useEffect(() => {
    if (request === undefined) return;
    const controller = new AbortController();
    void request.preflight(request.toModel, request.effort, controller.signal).then(
      (result) => { if (!controller.signal.aborted) setChecked({ request, result }); },
      (error: unknown) => { if (!controller.signal.aborted) setChecked({ request, error }); },
    );
    return () => controller.abort();
  }, [request]);
  const currentCheck = checked?.request === request ? checked : undefined;
  const currentPreview = currentCheck?.result;
  const shownDefault = preflight === undefined ? defaultEffort : effort === undefined ? currentPreview?.thinking : undefined;

  const onGroupKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (delta === 0 || enabledModes.length === 0) return;
    event.preventDefault();
    const index = enabledModes.indexOf(mode);
    const next = enabledModes[(index + delta + enabledModes.length) % enabledModes.length]!;
    setPickedMode(next);
    groupRef.current?.querySelector<HTMLButtonElement>(`[data-model-switch-mode="${next}"]`)?.focus();
  };
  // The default option leads the row, exactly as in the composer's effort menu.
  const effortOptions: readonly (string | undefined)[] = [undefined, ...levels];
  const onEffortKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (delta === 0) return;
    event.preventDefault();
    const index = effortOptions.indexOf(effort);
    const next = effortOptions[(index + delta + effortOptions.length) % effortOptions.length];
    setPickedEffort(next ?? null);
    effortRef.current?.querySelector<HTMLButtonElement>(`[data-model-switch-effort="${next ?? ''}"]`)?.focus();
  };

  return (
    <ConfirmDialog
      open={open}
      stacked={stacked}
      overlayId="model-switch-dialog"
      title={sameModel ? t('modelSwitch.dialog.titleSameModel') : t('modelSwitch.dialog.title', { model: displayToModel })}
      body={t('modelSwitch.dialog.current', { model: displayFromModel })}
      confirmLabel={
        retrying
          ? t('transcript.retry.confirmSwitch')
          : editing
          ? t('modelSwitch.dialog.saveEdit')
          : busy
            ? t('modelSwitch.dialog.confirmWhenIdle')
            : t('modelSwitch.dialog.confirm')
      }
      tone="default"
      busy={submitting}
      confirmDisabled={enabledModes.length === 0 || (request !== undefined && currentPreview === undefined)}
      onConfirm={() => { onConfirm({ mode, remember, effort, ...(currentPreview === undefined ? {} : { expectedThinking: currentPreview }) }); }}
      // While the save is out neither Esc, the backdrop nor Cancel may close the
      // panel: the request is already gone and dismissing it would hide both the
      // failure and the operation it was writing.
      onCancel={() => { if (!submitting) onCancel(); }}
    >
      {modelPicker !== undefined ? <div data-model-switch-target className="mt-4">{modelPicker}</div> : null}
      <div
        ref={groupRef}
        role="radiogroup"
        aria-label={t('modelSwitch.dialog.modesAria')}
        onKeyDown={onGroupKey}
        className={modelPicker !== undefined ? 'mt-3 flex flex-col' : 'mt-4 flex flex-col'}
      >
        {modes.map((entry) => {
          const reason = modeDisabledReason?.(entry);
          const checked = reason === undefined && entry === mode;
          return (
            <button
              key={entry}
              type="button"
              role="radio"
              aria-checked={checked}
              data-model-switch-mode={entry}
              tabIndex={checked ? 0 : -1}
              disabled={submitting || reason !== undefined}
              onClick={() => { setPickedMode(entry); }}
              className="group flex items-start gap-2.5 rounded-md px-1.5 py-2 text-left transition-colors duration-[var(--kiki-motion-quick)] hover:bg-ink/[0.04] focus-visible:outline-2 focus-visible:outline-selected-ink disabled:opacity-60 pointer-coarse:py-3"
            >
              <span
                aria-hidden
                className={`mt-[3px] flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border transition-colors ${
                  checked ? 'border-selected-ink' : 'border-hairline-strong group-hover:border-ink-faint'
                }`}
              >
                {checked ? <span className="h-1.5 w-1.5 rounded-full bg-selected-ink" /> : null}
              </span>
              <span className="min-w-0">
                <span className={`block text-[13px] leading-snug ${checked ? 'text-ink' : 'text-ink'}`}>
                  {t(`modelSwitch.dialog.mode.${entry}`)}
                </span>
                <span className="mt-0.5 block text-[12px] leading-snug text-ink-soft">
                  {t(`modelSwitch.dialog.mode.${entry}.hint`, { from: displayFromModel, to: displayToModel })}
                </span>
                {reason !== undefined ? (
                  <span data-model-switch-mode-reason className="mt-0.5 block text-[12px] leading-snug text-amber-ink">
                    {reason}
                  </span>
                ) : null}
                {entry === 'fresh' && checked ? (
                  <span data-model-switch-fresh-extra className="mt-0.5 block text-[12px] leading-snug text-ink-faint">
                    {t('modelSwitch.dialog.mode.fresh.hintExtra', { from: displayFromModel })}
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
      {levels.length > 0 ? (
        <div data-model-switch-effort-row className="mt-2 px-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span id="model-switch-effort-label" className="text-[12px] text-ink-soft">
              {t('composer.execution.effortHeading')}
            </span>
            <div
              ref={effortRef}
              role="radiogroup"
              aria-labelledby="model-switch-effort-label"
              aria-describedby={request !== undefined ? 'model-switch-preflight' : undefined}
              onKeyDown={onEffortKey}
              className="flex flex-wrap gap-0.5 rounded-md bg-paper p-0.5"
            >
              {effortOptions.map((level) => {
                const checked = level === effort;
                return (
                  <button
                    key={level ?? ''}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    data-model-switch-effort={level ?? ''}
                    tabIndex={checked ? 0 : -1}
                    disabled={submitting}
                    onClick={() => { setPickedEffort(level ?? null); }}
                    className={`rounded px-2 py-0.5 text-[11.5px] max-sm:px-1.5 max-sm:text-[11px] transition-colors focus-visible:ring-2 focus-visible:ring-selected-ink/40 focus-visible:outline-none disabled:opacity-60 pointer-coarse:py-1.5 ${
                      checked ? EFFORT_SELECTED_CLASS : EFFORT_IDLE_CLASS
                    }`}
                  >
                    {level === undefined
                      ? shownDefault !== undefined
                        ? t('modelSwitch.dialog.effortDefault', { effort: effortLabel(shownDefault) })
                        : t('composer.execution.defaultEffort')
                      : effortLabel(level)}
                  </button>
                );
              })}
            </div>
          </div>
          {effortAdjustedFrom !== undefined && pickedEffort === undefined ? (
            <p data-model-switch-effort-adjusted className="mt-1 text-[11.5px] leading-snug text-ink-faint">
              {t('modelSwitch.dialog.effortUnsupported', {
                effort: effortLabel(effortAdjustedFrom),
                selected: initialLevel !== undefined
                  ? effortLabel(initialLevel)
                  : defaultEffort !== undefined
                    ? t('modelSwitch.dialog.effortDefault', { effort: effortLabel(defaultEffort) })
                    : t('composer.execution.defaultEffort'),
              })}
            </p>
          ) : null}
        </div>
      ) : efforts !== undefined && effortAdjustedFrom !== undefined ? (
        <p data-model-switch-effort-none className="mt-2 px-1.5 text-[11.5px] leading-snug text-ink-faint">
          {t('modelSwitch.dialog.effortNone', { effort: effortLabel(effortAdjustedFrom) })}
        </p>
      ) : null}
      {request !== undefined ? (
        <p id="model-switch-preflight" role="status" data-model-switch-preflight
          className={`mt-2 min-h-4 px-1.5 text-xs leading-snug ${currentCheck?.error === undefined ? 'text-ink-soft' : 'text-danger'}`}>
          {currentPreview !== undefined ? formatSwitchThinking(currentPreview, t)
            : currentCheck?.error !== undefined ? formatSwitchThinkingError(currentCheck.error, t)
              : t('modelSwitch.preflight.checking')}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-hairline pt-3">
        <label className="flex min-h-8 cursor-pointer items-center gap-1.5 text-[12px] text-ink-soft">
          <input
            type="checkbox"
            data-model-switch-remember
            checked={remember}
            disabled={submitting}
            onChange={(event) => { setRemember(event.target.checked); }}
            className="h-3.5 w-3.5 accent-[var(--color-selected-ink)]"
          />
          {t('modelSwitch.dialog.remember')}
        </label>
        {remember ? (
          <span data-model-switch-remember-scope className="text-[11px] text-ink-faint">
            {matchedRuleId !== undefined
              ? t('modelSwitch.dialog.rememberRule', { rule: matchedRuleId })
              : t('modelSwitch.dialog.rememberDefault')}
          </span>
        ) : null}
        {onOpenSettings !== undefined ? (
          <button
            type="button"
            data-model-switch-open-settings
            disabled={submitting}
            onClick={onOpenSettings}
            className="ml-auto shrink-0 rounded-md px-1.5 py-0.5 text-[12px] font-normal text-ink-soft underline decoration-hairline-strong underline-offset-2 transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-selected-ink/40 focus-visible:outline-none"
          >
            {t('modelSwitch.dialog.settings')}
          </button>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}
