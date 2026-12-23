/**
 * Provider editing surface — the template wizard for new providers, the
 * collapsible editor for configured ones, and their shared field set:
 * protocol/baseUrl/key, a read-only remote model probe, model selection and
 * detail panes (token limits, capabilities, and specification comparison), and
 * the millisecond unit input reused by the sidecar card.
 *
 * Every save goes through the shared klient client as a sparse entity write:
 * `updateProvider` touches only the connection fields the user changed (never
 * a model list), and each model row is its own entity — created, patched or
 * deleted on its own. The draft→wire mapping itself lives in session-core
 * (`providerCreateBody` / `providerPatchBody` / `modelCreateBody` /
 * `modelPatchBody`), so the GUI owns no second copy of the wire contract.
 */

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Tabs } from '@base-ui/react/tabs';
import { formatTokens } from '@kiki/session-core/util';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { generationParametersPatchSchema } from '@kiki/protocol';
import type {
  CatalogModelItem,
  CatalogProviderItem,
  DiscoveredModel,
  GenerationParametersWire,
  GetModelResponse,
  GetProviderResponse,
  ListProviderHealthResponse,
  ModelCatalogItem,
  ModelProtocol,
  PatchModelRequest,
  ProviderCatalogItem,
  ProviderConnectionTestResult,
} from '@kiki/protocol';
import type { OAuthMethodStatus } from '@kiki/klient';

import { errorText, issueText, LocalizedError, type ValidationIssue } from '@kiki/session-core/i18n';
import { AccountConnectionPanel } from './AccountConnectionPanel';
import { accountState } from './accountSignInState';
import {
  humanizeMs,
  isProviderDraftDirty,
  KNOWN_CAPABILITIES,
  KNOWN_EFFORTS,
  KNOWN_IMAGE_MIME_TYPES,
  MS_UNIT_FACTORS,
  msUnitFor,
  modelCreateBody,
  modelPatchBody,
  sortThinkingEffortsForDisplay,
  PROVIDER_WIRE_TYPES,
  providerCreateBody,
  providerDraftFromCatalog,
  providerModelDraftFromCatalog,
  providerPatchBody,
  validateNewProviderDraft,
  validateProviderDraft,
  validateImagePolicyDraft,
  validateModelDefaultEffort,
  type DecisionConnectionPreset,
  type ImagePolicyDraft,
  type MsUnit,
  type ProviderDraft,
  type ProviderModelDraft,
} from '@kiki/session-core/settings';
import { useI18n } from '../i18n';
import { asRecord } from '../lib/record';
import { useModelSpecs, type ModelSpec } from '../lib/useModelSpecs';
import { Icon } from './icons';
import { AdvancedDisclosure, StepButton } from './ProviderFormControls';
import { useConnection } from '../state/connection';
import { ChipSelect } from './ChipSelect';
import { ConfirmDialog } from './ConfirmDialog';
import { ProviderActionTooltip, ProviderDialogActions, PROVIDER_QUIET_BUTTON, ProviderTabs, useProviderDialog, useProviderWriteLock, type ProviderTab } from './ProviderDialog';
import { FeedbackLine, Hint, Toggle, type Feedback } from './controls';
import { useDirtyReporter } from './dirtyGuard';
import { RequestIdentityLayerEditor } from './RequestIdentityLayerEditor';
import { useCustomIdentityChoices } from './settings/identityCatalog';
import { ConnectionMethodPicker } from './ConnectionMethodPicker';
import {
  API_PROTOCOLS,
  baseUrlRequired,
  connectionFieldIssue,
  draftForPreset,
  isLocalBaseUrl,
  PROTOCOL_ORDER,
  protocolLabel,
  withBaseUrl,
  type ConnectionFieldIssue,
  type ProviderPreset,
} from './providerPresets';
import { SearchableSelect } from './SearchableSelect';
import { ProviderModelPanes, type SelectedProviderModel } from './ProviderModelPanes';
import { formatThinkingEffortWord } from '../lib/thinkingEffort';
import { GenerationParameterFields, PARAMETER_KEYS, type ParameterKey } from './settings/GenerationParameterFields';
import { ModelAdvancedDetail, ModelDetailIssue, ModelIssueNotice, ModelPromptDetail, ModelRecipeDetail, ModelUsageDetail } from './settings/ModelDetailsFields';
import { ModelBillingField } from './settings/ModelBillingField';
import { ModelDetailsError, modelDetailsDraft, modelDetailsPatch, modelDraftEqual, type ModelDetailsDraft, type ModelDetailTab } from './settings/modelDetailsDraft';
import { chooseServerModelField, conflictTab, rebaseModelForm, type ModelDraftConflict, type ModelForm } from './settings/modelDraftConflict';
import { recipeWritesFor } from './settings/modelRecipeSave';
import { ModelSpecComparison } from './ModelSpecComparison';
import { providerCapabilityLabel, providerModelMessages } from './providerModelMessages';
import { applyModelSpec, discoveredDefaultEffort, emptyModelSpecField, matchModelSpec, resetAutomaticModelSpec, SPEC_FIELDS, type FieldOrigins, type SpecField } from './providerModelSpecs';
import { FieldIssue, FORM_LABEL, FORM_SELECT_TRIGGER, SettingsSelect } from './settings/SettingsPrimitives';
import { SecretField, type SecretDraft } from './settings/SecretField';
import { ProviderConnectionExtras } from './settings/ProviderConnectionExtras';
import { NewDecisionConnection, ProviderDecisionCapabilitiesEditor } from './settings/DecisionConnections';
import { ModelProtocolField } from './settings/ModelProtocolField';
import {
  alignProtocolChoices,
  protocolChoiceFrom,
  protocolCreateField,
  protocolPatchField,
  withModelProtocols,
  type ModelProtocolChoice,
} from './settings/modelProtocolDraft';
import { DANGER_GHOST_BUTTON, INPUT, INPUT_BOX, PRIMARY_BUTTON, SECONDARY_BUTTON } from './ui';

export { AdvancedDisclosure, ContextStepper } from './ProviderFormControls';

/**
 * Where a model-picker option came from. `configured` is a stored model entity
 * the server can already use; `discovered` is a provider list an explicit fetch
 * brought back; `directory` is the local models.dev directory; `draft` is a row
 * this form already holds. Only `configured` options are configured models —
 * every other source is a suggestion that becomes a model on the next save.
 */
type ProviderModelChoiceSource = 'configured' | 'discovered' | 'directory' | 'draft';

interface ProviderModelCatalogChoice {
  /**
   * The exact model name sent upstream. A local alias (`ProviderModelDraft.id`)
   * is never derived from it, and picking an option never clears the alias of
   * an existing row.
   */
  readonly remoteId: string;
  readonly name?: string;
  /** `0` means the source reports no context size for this model. */
  readonly maxContextSize: number;
  readonly maxOutputSize?: number;
  readonly capabilities: readonly string[];
  readonly supportEfforts: readonly string[];
  /**
   * The stored request format and what the server resolved inheritance to.
   * Only a configured model carries them; a suggestion has no stored format,
   * and a merge never relabels one source's format as another's.
   */
  readonly protocol?: ModelProtocol;
  readonly effectiveProtocol?: ModelProtocol;
  readonly protocolSource?: 'model' | 'provider' | 'vendor';
  readonly endpointSource?: 'model' | 'provider' | 'env' | 'vendor' | 'none';
  readonly authSource?: 'model' | 'provider' | 'env' | 'vendor' | 'none';
  readonly endpointEnv?: string;
  readonly authEnv?: string;
  readonly modelId?: string;
  readonly enabled?: boolean;
  /** Raw discovery fields, before display choices are enriched with directory data. */
  readonly discovery?: DiscoveredModel;
  readonly source: ProviderModelChoiceSource;
}

function configuredCatalogChoice(model: ModelCatalogItem): ProviderModelCatalogChoice {
  return {
    remoteId: model.remote_id,
    name: model.display_name,
    maxContextSize: model.max_context_size,
    capabilities: model.capabilities ?? [],
    supportEfforts: model.support_efforts ?? [],
    protocol: model.protocol,
    effectiveProtocol: model.effective_protocol === 'plugin' ? undefined : model.effective_protocol,
    protocolSource: model.protocol_source === 'plugin' ? undefined : model.protocol_source,
    endpointSource: model.endpoint_source,
    authSource: model.auth_source,
    endpointEnv: model.endpoint_env,
    authEnv: model.auth_env,
    modelId: model.id,
    enabled: model.enabled,
    source: 'configured',
  };
}

function directoryCatalogChoice(model: CatalogModelItem): ProviderModelCatalogChoice {
  return {
    remoteId: model.id,
    name: model.name,
    maxContextSize: model.max_context_size,
    capabilities: model.capabilities ?? [],
    supportEfforts: model.support_efforts ?? [],
    source: 'directory',
  };
}

function discoveredCatalogChoice(model: DiscoveredModel): ProviderModelCatalogChoice {
  return {
    remoteId: model.remote_id,
    name: model.display_name,
    maxContextSize: model.max_context_size ?? 0,
    maxOutputSize: model.max_output_size,
    capabilities: model.capabilities ?? [],
    supportEfforts: model.support_efforts ?? [],
    discovery: model,
    source: 'discovered',
  };
}

/**
 * Merge option sources by remote id. The first source owns the entry (its
 * provenance and its metadata); later sources only fill fields the winner left
 * empty, so a configured model is never relabelled as a suggestion and a
 * provider's bare model list still benefits from directory metadata.
 */
export function mergeModelCatalogChoices(
  ...sources: readonly (readonly ProviderModelCatalogChoice[])[]
): ProviderModelCatalogChoice[] {
  const merged = new Map<string, ProviderModelCatalogChoice>();
  for (const source of sources) {
    for (const choice of source) {
      const existing = merged.get(choice.remoteId);
      merged.set(
        choice.remoteId,
        existing === undefined
          ? choice
          : {
              ...existing,
              name: existing.name ?? choice.name,
              maxContextSize:
                existing.maxContextSize > 0 ? existing.maxContextSize : choice.maxContextSize,
              maxOutputSize: existing.maxOutputSize ?? choice.maxOutputSize,
              capabilities:
                existing.capabilities.length > 0 ? existing.capabilities : choice.capabilities,
              supportEfforts:
                existing.supportEfforts.length > 0 ? existing.supportEfforts : choice.supportEfforts,
            },
      );
    }
  }
  return [...merged.values()];
}

export function blankProviderDraft(): ProviderDraft {
  return {
    id: '',
    type: 'openai',
    baseUrl: '',
    defaultModel: '',
    apiKey: '',
    clearApiKey: false,
    requestIdentityChoice: 'inherit',
    requestIdentityOverridesJson: '',
    imageAcceptedTypes: null,
    imageConvertUnsupported: null,
    models: [],
  };
}

function blankModel(remoteId: string): ProviderModelDraft {
  return {
    id: '',
    remoteId,
    maxContextSize: 250000,
    displayName: '',
    capabilities: [],
    supportEfforts: [],
    requestIdentityChoice: 'inherit',
    requestIdentityOverridesJson: '',
    imageAcceptedTypes: null,
    imageConvertUnsupported: null,
  };
}

// ---- unit-ed numeric inputs ----

const MS_UNITS: readonly { id: MsUnit; label: string }[] = [
  { id: 'ms', label: 'ms' },
  { id: 'seconds', label: 's' },
  { id: 'minutes', label: 'min' },
  { id: 'hours', label: 'h' },
];

/**
 * Millisecond field with a unit select and a live humanized preview
 * ("= 2 h"); the wire value stays integer ms.
 */
export function MsUnitInput({
  value,
  onChange,
  ariaLabel,
  disabled = false,
}: {
  value: number;
  onChange: (ms: number) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const [unit, setUnit] = useState<MsUnit>(() => msUnitFor(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    // External loads re-pick the unit; while typing, the user's unit stands.
    if (!focused) setUnit(msUnitFor(value));
  }, [focused, value]);
  const factor = MS_UNIT_FACTORS[unit];
  const shown = Math.round((value / factor) * 100) / 100;
  const commit = (display: number) => {
    if (!Number.isFinite(display)) return;
    onChange(Math.max(0, Math.round(display * factor)));
  };
  const humanized = humanizeMs(value);
  return (
    <div>
      <div className="mt-1 flex items-center gap-1">
        <StepButton direction={-1} label={t('st.stepper.decrease')} disabled={disabled} onStep={() => { commit(shown - 1); }} />
        <input
          type="number"
          min={0}
          step="any"
          aria-label={ariaLabel}
          disabled={disabled}
          className={`${INPUT_BOX} w-24 text-right`}
          value={shown}
          onFocus={() => { setFocused(true); }}
          onBlur={() => { setFocused(false); }}
          onChange={(event) => { commit(Number(event.target.value)); }}
        />
        <StepButton direction={1} label={t('st.stepper.increase')} disabled={disabled} onStep={() => { commit(shown + 1); }} />
        <SettingsSelect<MsUnit>
          variant="form"
          className="w-auto"
          dataAttr="data-ms-unit"
          ariaLabel={ariaLabel}
          disabled={disabled}
          value={unit}
          onChange={setUnit}
          choices={MS_UNITS.map((candidate) => ({ value: candidate.id, label: candidate.label }))}
        />
      </div>
      <p className="mt-1 text-[11px] text-ink-faint">= {t(`st.unit.${humanized.unit}`, { n: humanized.value })}</p>
    </div>
  );
}

export function ImagePolicyEditor({
  value,
  onChange,
  inheritLabel,
}: {
  value: ImagePolicyDraft;
  onChange: (value: ImagePolicyDraft) => void;
  inheritLabel: string;
}) {
  const { t } = useI18n();
  const acceptedMode = value.imageAcceptedTypes === null ? 'inherit' : 'custom';
  return (
    <div className="space-y-2 rounded-lg border border-hairline bg-panel/50 p-3">
      <p className="text-[12px] font-normal text-ink-soft">
        {t('st.images.title')}
      </p>
      <div className="grid gap-2 sm:grid-cols-[9rem_minmax(0,1fr)] sm:items-center">
        <span className="text-[11px] font-normal text-ink-soft">
          {t('st.images.acceptedTypes')}
        </span>
        <SettingsSelect<'inherit' | 'custom'>
          variant="form"
          dataAttr="data-image-accepted-mode"
          ariaLabel={t('st.images.acceptedTypesModeAria')}
          value={acceptedMode}
          onChange={(next) => {
            onChange({
              ...value,
              imageAcceptedTypes: next === 'inherit' ? null : [...KNOWN_IMAGE_MIME_TYPES],
            });
          }}
          choices={[
            { value: 'inherit', label: inheritLabel },
            { value: 'custom', label: t('st.images.custom') },
          ]}
        />
      </div>
      {value.imageAcceptedTypes === null ? null : (
        <ChipSelect
          values={value.imageAcceptedTypes}
          knownOptions={KNOWN_IMAGE_MIME_TYPES}
          onChange={(imageAcceptedTypes) => { onChange({ ...value, imageAcceptedTypes }); }}
          ariaLabel={t('st.images.acceptedTypesAria')}
          addPlaceholder={t('st.images.addMime')}
          removeLabel={(mime) => t('st.images.removeMimeAria', { mime })}
        />
      )}
      <div className="grid gap-2 sm:grid-cols-[9rem_minmax(0,1fr)] sm:items-center">
        <span className="text-[11px] font-normal text-ink-soft">
          {t('st.images.convertUnsupported')}
        </span>
        <SettingsSelect
          variant="form"
          dataAttr="data-image-conversion"
          ariaLabel={t('st.images.convertUnsupportedAria')}
          value={value.imageConvertUnsupported ?? ''}
          onChange={(next) => {
            onChange({
              ...value,
              imageConvertUnsupported: next === ''
                ? null
                : next as NonNullable<ImagePolicyDraft['imageConvertUnsupported']>,
            });
          }}
          choices={[
            { value: '', label: inheritLabel },
            ...(['off', 'auto', 'png', 'jpeg'] as const).map((mode) => ({ value: mode, label: t(`st.images.convert.${mode}`) })),
          ]}
        />
      </div>
    </div>
  );
}

/** Capabilities that change what the user can do with a model, in reading order. */
const CAPABILITY_MARKS = [
  { capability: 'thinking', key: 'st.models.capReasoning' },
  { capability: 'image_in', key: 'st.models.capVision' },
  { capability: 'tool_use', key: 'st.models.capTools' },
] as const;

/**
 * At most three quiet words for what a model can do — reasoning, vision,
 * tools — instead of a tag per capability. Everything else stays in the
 * model's advanced overrides.
 */
export function CapabilityMarks({ capabilities }: { capabilities: readonly string[] | undefined }) {
  const { t } = useI18n();
  const present = CAPABILITY_MARKS.filter((mark) =>
    capabilities?.includes(mark.capability) === true
    || (mark.capability === 'thinking' && capabilities?.includes('always_thinking') === true));
  if (present.length === 0) return null;
  return (
    <span data-capability-marks className="inline-flex shrink-0 items-center gap-1.5 text-[11px] font-normal text-ink-faint">
      {present.map((mark, index) => (
        <span key={mark.capability} data-capability={mark.capability}>
          {index > 0 ? <span aria-hidden className="mr-1.5">·</span> : null}
          {t(mark.key)}
        </span>
      ))}
    </span>
  );
}

// ---- model detail ----

function CapacityInput({ label, value, onChange, focusTarget, className }: {
  label: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  focusTarget?: string;
  className?: string;
}) {
  const { locale } = useI18n();
  const [editing, setEditing] = useState(false);
  const count = value === 0 ? undefined : value;
  return (
    <label className={`min-w-0 space-y-1 ${className ?? ''}`}>
      <span className="flex flex-wrap items-baseline justify-between gap-x-1.5">
        <span className={FORM_LABEL}>{label}</span>
        {count !== undefined && count >= 1_000 ? <span aria-hidden className="ml-auto whitespace-nowrap text-xs tabular-nums text-ink-soft">≈ {formatTokens(count).toUpperCase()}</span> : null}
      </span>
      <input aria-label={label} className={`${INPUT} h-9 min-w-0 tabular-nums`} inputMode="numeric" value={count === undefined ? ''
        : editing ? String(count) : count.toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US')}
        data-provider-focus={focusTarget} onFocus={() => setEditing(true)} onBlur={() => setEditing(false)}
        onChange={(event) => {
          const text = event.target.value.replaceAll(/[\s,]/g, '');
          if (text === '') onChange(undefined);
          else if (/^\d+$/.test(text) && Number.isSafeInteger(Number(text))) onChange(Number(text) || undefined);
        }} />
    </label>
  );
}

type ModelIdIssue = 'duplicate' | 'reservedId';

const MODEL_DETAIL_TAB = 'min-h-8 rounded border-b-2 border-transparent aria-selected:border-selected-ink px-3 text-xs text-ink-soft hover:text-ink aria-selected:bg-selected aria-selected:text-selected-ink aria-selected:font-medium focus-visible:outline-2 focus-visible:outline-selected-ink pointer-coarse:min-h-11';

export function readGlobalThinking(value: unknown) {
  const thinking = asRecord(value);
  const effort = typeof thinking?.['effort'] === 'string' ? thinking['effort'].trim() || undefined : undefined;
  const enabled = typeof thinking?.['enabled'] === 'boolean' ? thinking['enabled'] : undefined;
  return { enabled, effort };
}

export function ModelDefaultEffortField({ model, baseline, saved, thinking, onChange, disabled }: {
  model: Pick<ProviderModelDraft, 'id' | 'remoteId' | 'defaultEffort' | 'supportEfforts' | 'capabilities'>;
  baseline?: Pick<ProviderModelDraft, 'defaultEffort' | 'supportEfforts'>;
  saved?: GetModelResponse;
  /** Absent until the global settings have been read. */
  thinking?: ReturnType<typeof readGlobalThinking>;
  onChange: (value: string | undefined) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  const levels = sortThinkingEffortsForDisplay(model.supportEfforts);
  const levelLabel = (value: string) => formatThinkingEffortWord(value, t);
  const unspecified = t('st.thinking.unspecified');
  const value = model.defaultEffort ?? '';
  const label = t('st.providers.modelDefaultEffort');
  const issue = validateModelDefaultEffort(model, baseline);
  const stale = issue === null && value !== '' && levels.length > 0 && !levels.includes(value);
  const noThinking = levels.length === 0 && saved?.capabilities !== undefined && saved.adaptive_thinking !== true
    && !model.capabilities.some((capability) => capability === 'thinking' || capability === 'always_thinking');
  const fallback = value !== '' ? undefined
    : noThinking ? t('st.providers.modelGlobalNoThinking')
    : thinking === undefined ? t('st.providers.modelGlobalUnavailable')
    : thinking.enabled === false ? t('st.providers.modelGlobalOff')
    : thinking.enabled !== true || thinking.effort === undefined ? t('st.providers.modelGlobalUnset')
    : levels.length === 0 ? t('st.providers.modelGlobalUnknown')
    : levels.includes(thinking.effort) && (thinking.effort !== 'off' || !model.capabilities.includes('always_thinking'))
      ? t('st.providers.modelGlobalAvailable', { effort: levelLabel(thinking.effort) })
      : t('st.providers.modelGlobalUnsupported', { effort: levelLabel(thinking.effort) });
  const identities = (['main', 'independent'] as const).flatMap((position) => {
    const effort = saved?.usage?.[position]?.thinking_effort;
    return effort === undefined ? [] : [t('st.providers.modelEffortIdentityEntry', { identity: t(`st.providers.modelEffortIdentity.${position}`), effort: levelLabel(effort) })];
  });
  const parameterSource = saved?.parameter_sources?.['thinking_effort'];
  const parameterValue = saved?.effective_parameters?.thinking_effort;
  const generationSource = parameterSource === '[models.*.parameters]' ? t('st.providers.modelGenerationParameters')
    : parameterSource === '[models.*.overrides] legacy generation fields' ? t('st.providers.modelGenerationLegacy')
    : parameterSource === '[providers.*.defaults]' ? t('st.providers.modelGenerationProvider') : parameterSource;
  const generationOverride = generationSource !== undefined && parameterValue !== undefined && parameterSource !== '[models.*] legacy generation fields'
    ? t('st.providers.modelGenerationSource', { effort: levelLabel(parameterValue), source: generationSource }) : undefined;
  const hint = issue !== null ? t('st.providers.modelDefaultEffortConflict')
    : stale ? t('st.providers.modelDefaultEffortStale') : generationOverride ?? fallback;
  const describedBy = [hint === undefined ? undefined : `${id}-hint`, identities.length === 0 ? undefined : `${id}-identities`].filter(Boolean).join(' ') || undefined;
  return (
    <div className="min-w-0 space-y-1" data-model-default-effort>
      <label htmlFor={id} className={FORM_LABEL}>{label}</label>
      <SettingsSelect id={id} value={value} ariaLabel={label} variant="form" onChange={(next) => onChange(next || undefined)}
        ariaInvalid={issue !== null || undefined} ariaDescribedBy={describedBy} disabled={disabled}
        emptyText={value === '' ? unspecified : levelLabel(value)} triggerData={{ 'data-provider-focus': 'modelEffort' }}
        choices={[{ value: '', label: unspecified }, ...levels.map((level) => ({ value: level, label: levelLabel(level) })),
          ...(value !== '' && !levels.includes(value) ? [{ value, label: levelLabel(value), disabled: true }] : [])]} />
      {hint === undefined ? null : issue !== null ? <FieldIssue id={`${id}-hint`} text={hint} />
        : <p id={`${id}-hint`} className="text-xs text-ink-soft" data-model-effort-hint>{hint}</p>}
      {identities.length === 0 ? null : <p id={`${id}-identities`} className="text-xs text-ink-soft">{t('st.providers.modelIdentityEffortSource', { efforts: identities.join(' · ') })}</p>}
    </div>
  );
}

function ModelDraftDetail({
  model, index, isDefault, selectedChoice, protocol, specs, origins, modelIdIssue,
  onProtocolChange, onChange, onChangeId, onApply, onClose, onSetDefault, modelToggle, focusDetails,
  editedId, onEditId, details, onDetailsChange, onAuthorDirtyChange, config, conflicts, onResolveConflict,
  effortBaseline,
  savedModel,
  thinking,
}: {
  model: ProviderModelDraft;
  index: number;
  isDefault: boolean;
  selectedChoice: ProviderModelCatalogChoice | undefined;
  protocol: ModelProtocolChoice;
  specs: readonly ModelSpec[];
  origins: FieldOrigins;
  modelIdIssue: (id: string) => ModelIdIssue | undefined;
  onProtocolChange: (next: ModelProtocolChoice) => void;
  onChange: (patch: Partial<ProviderModelDraft>) => void;
  onChangeId: (id: string, saved?: 'keep' | 'replace') => void;
  onApply: (spec: ModelSpec, fields?: ReadonlySet<SpecField>) => void;
  onClose: () => void;
  onSetDefault: () => void;
  modelToggle?: React.ReactNode;
  editedId: string;
  onEditId: (value: string) => void;
  details?: ModelDetailsDraft;
  onDetailsChange: (details: ModelDetailsDraft) => void;
  onAuthorDirtyChange: (dirty: boolean) => void;
  config?: Awaited<ReturnType<ReturnType<typeof useConnection>['client']['getConfig']>>;
  conflicts?: readonly ModelDraftConflict[];
  onResolveConflict: (conflict: ModelDraftConflict, choice: 'local' | 'server') => void;
  focusDetails?: ProviderFocus;
  effortBaseline?: ProviderModelDraft;
  savedModel?: GetModelResponse;
  thinking?: ReturnType<typeof readGlobalThinking>;
}) {
  const { t, locale } = useI18n();
  const copy = providerModelMessages(locale);
  const customProfiles = useCustomIdentityChoices();
  const fieldId = useId();
  const [tab, setTab] = useState<ModelDetailTab>('basic');
  const [recipeVisited, setRecipeVisited] = useState(false);
  const [promptsVisited, setPromptsVisited] = useState(false);
  const [advancedVisited, setAdvancedVisited] = useState(false);
  const showTab = (next: ModelDetailTab) => {
    setTab(next);
    if (next === 'recipe') setRecipeVisited(true);
    if (next === 'prompts') setPromptsVisited(true);
    if (next === 'advanced') setAdvancedVisited(true);
  };
  useLayoutEffect(() => {
    if (focusDetails === undefined || focusDetails.field === 'modelHeading') return;
    showTab(focusDetails.detailTab ?? (['images', 'conversion', 'identity'].includes(focusDetails.field) ? 'advanced' : 'basic'));
  }, [focusDetails]);
  const detailIssue = focusDetails?.detailIssue;
  const detailProps = savedModel !== undefined && details !== undefined
    ? { entity: savedModel, details, onDetailsChange, issue: detailIssue } : undefined;
  const conflictPanel = (panel: ModelDetailTab) => {
    const matching = conflicts?.filter((conflict) => conflictTab(conflict.path) === panel) ?? [];
    return matching.length === 0 ? null : (
      <div className="space-y-2 rounded-md border border-amber-ink/30 p-2.5" tabIndex={-1} data-model-conflicts>
        <p role="alert" className="text-xs text-amber-ink">{t('st.modelEditor.conflict')}</p>
        {matching.map((conflict) => (
          <section key={conflict.path.join('.')} data-model-conflict={conflict.path.join('.')} className="space-y-1 rounded bg-ink/[0.04] p-2">
            <h4 className="break-all font-mono text-xs">{conflict.path.slice(conflict.path.length > 1 ? 1 : 0).join(' · ')}</h4>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs">
              {([
                ['st.modelEditor.conflictBefore', conflict.before],
                ['st.modelEditor.conflictMine', conflict.local],
                ['st.modelEditor.conflictServer', conflict.server],
              ] as const).map(([key, value]) => <div key={key} className="contents"><dt className="text-ink-soft">{t(key)}</dt>
                <dd className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words">{value === undefined ? '—' : typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</dd></div>)}
            </dl>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={SECONDARY_BUTTON} onClick={() => onResolveConflict(conflict, 'local')}>{t('st.modelEditor.keepMine')}</button>
              <button type="button" className={SECONDARY_BUTTON} onClick={() => onResolveConflict(conflict, 'server')}>{t('st.modelEditor.keepServer')}</button>
            </div>
          </section>
        ))}
      </div>
    );
  };
  const issuePanel = (panel: ModelDetailTab) => focusDetails?.detailTab === panel ? <ModelDetailIssue issue={detailIssue} /> : null;
  const n = index + 1;
  const rowLabel = model.id || model.remoteId;
  const nextId = editedId.trim();
  const changedId = nextId !== '' && nextId !== model.remoteId;
  const idIssue = changedId ? modelIdIssue(nextId) : undefined;
  const canChangeId = changedId && idIssue === undefined;
  // A stored override must not be presented as the provider's default format.
  const resolved = selectedChoice?.protocol === undefined ? selectedChoice?.effectiveProtocol : undefined;
  const needsSavedChoice = model.id !== '' && SPEC_FIELDS.some((field) =>
    origins[field] === undefined && !emptyModelSpecField(model, field, origins));
  const showSavedChoice = canChangeId && needsSavedChoice;
  const commitId = () => { if (canChangeId && !needsSavedChoice) onChangeId(nextId); };

  return (
    <div className="@container/model-detail space-y-1.5 text-xs" data-provider-model-detail>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-40">
          <h3 tabIndex={-1} data-provider-model-heading data-provider-focus="modelHeading" className="break-words text-[13px] font-semibold">{model.displayName || model.remoteId}</h3>
          <p className="break-all font-mono text-xs text-ink-soft">{model.id || model.remoteId}</p>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <button type="button" data-provider-default-model aria-pressed={isDefault} aria-label={copy.setDefault}
            className={PROVIDER_QUIET_BUTTON} disabled={!model.remoteId} onClick={onSetDefault}>
            <Icon name={isDefault ? 'starFilled' : 'star'} size={14} className={isDefault ? 'text-accent-ink' : undefined} />
            {isDefault ? copy.defaultModel : copy.setDefault}
          </button>
          {modelToggle}
          <ProviderActionTooltip label={copy.closeDetail}>
            <button type="button" data-provider-model-collapse aria-label={copy.closeDetail} className={`${PROVIDER_QUIET_BUTTON} min-w-8 pointer-coarse:min-w-11`} onClick={onClose}>
              <Icon name="chevronDown" size={14} className="rotate-180" />
            </button>
          </ProviderActionTooltip>
        </div>
      </header>
      <ModelSpecComparison key={model.remoteId} copy={copy} locale={locale} model={model} origins={origins} specs={specs} onApply={onApply} />
      {savedModel === undefined ? null : <ModelIssueNotice issues={savedModel.issues} />}
      <Tabs.Root value={tab} onValueChange={(value) => showTab(value as ModelDetailTab)}>
        <Tabs.List aria-label={copy.detail} activateOnFocus className="grid w-full grid-cols-4 gap-0.5 rounded-md bg-ink/[0.04] p-0.5">
          {([
            ['basic', copy.basic], ['prompts', t('st.modelEditor.tab.prompts')],
            ['recipe', t('st.modelEditor.tab.recipe')], ['advanced', copy.advanced],
          ] as const).map(([value, label]) => <Tabs.Tab key={value} value={value} data-provider-model-tab={value}
            className={`${MODEL_DETAIL_TAB} min-w-0 px-1`}>
            {label}
            {(conflicts?.some((conflict) => conflictTab(conflict.path) === value) || focusDetails?.detailTab === value && detailIssue !== undefined)
              ? <span aria-hidden className="ml-1 inline-block size-1.5 align-middle rounded-full bg-danger" /> : null}
          </Tabs.Tab>)}
        </Tabs.List>
        <Tabs.Panel value="basic" keepMounted className="space-y-3 pt-2">
          {conflictPanel('basic')}
          {issuePanel('basic')}
          <fieldset className="grid min-w-0 items-start gap-2 @min-[38rem]/model-detail:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor={`${fieldId}-remote`} className={FORM_LABEL}>{copy.manual}</label>
              <div className="flex items-start gap-2">
                <input id={`${fieldId}-remote`} data-provider-focus="modelId" className={`${INPUT} h-9 min-w-0`} value={editedId} spellCheck={false} autoComplete="off"
                  aria-invalid={idIssue !== undefined || undefined} aria-describedby={idIssue !== undefined ? `${fieldId}-id-issue` : showSavedChoice ? `${fieldId}-retarget` : undefined}
                  onChange={(event) => onEditId(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); commitId(); } }} />
                {editedId !== model.remoteId && !showSavedChoice ? <button type="button" className={`${SECONDARY_BUTTON} shrink-0`} disabled={!canChangeId} onClick={commitId}>{copy.saveId}</button> : null}
              </div>
              {idIssue !== undefined ? <p className="text-xs text-danger" id={`${fieldId}-id-issue`}>{copy[idIssue]}</p> : null}
              {showSavedChoice ? (
                <div className="space-y-1.5 rounded-md border border-hairline p-2">
                  <p className="text-xs text-ink-soft" id={`${fieldId}-retarget`}>{copy.changeIdWarning}</p>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={SECONDARY_BUTTON} onClick={() => onChangeId(nextId, 'keep')}>{copy.keepSaved}</button>
                    <button type="button" className={SECONDARY_BUTTON} onClick={() => onChangeId(nextId, 'replace')}>{copy.replaceSaved}</button>
                  </div>
                </div>
              ) : null}
            </div>
            <label className="block space-y-1">
              <span className={FORM_LABEL}>{copy.displayName}</span>
              <input className={`${INPUT} h-9`} value={model.displayName} onChange={(event) => onChange({ displayName: event.target.value })} />
            </label>
          </fieldset>
          <fieldset className="min-w-0 space-y-2">
            <legend className="text-[13px] font-medium">{copy.limits}</legend>
            <div className="grid grid-cols-2 gap-2 @min-[30rem]/model-detail:grid-cols-3">
              <CapacityInput className="col-span-2 @min-[30rem]/model-detail:col-span-1" label={copy.context} value={model.maxContextSize} focusTarget="modelContext"
                onChange={(maxContextSize) => onChange({ maxContextSize: maxContextSize ?? 0 })} />
              <CapacityInput label={copy.input} value={model.maxInputSize} focusTarget="modelInput" onChange={(maxInputSize) => onChange({ maxInputSize })} />
              <CapacityInput label={copy.output} value={model.maxOutputSize} onChange={(maxOutputSize) => onChange({ maxOutputSize })} />
            </div>
          </fieldset>
          <div className="grid gap-3 @min-[38rem]/model-detail:grid-cols-2">
          <div className="space-y-1" data-draft-model-capabilities={model.id}>
            <p className={FORM_LABEL}>{t('st.chips.capabilities')}</p>
            <ChipSelect values={model.capabilities} knownOptions={KNOWN_CAPABILITIES} labelOf={(value) => providerCapabilityLabel(value, locale)} onChange={(capabilities) => onChange({ capabilities })}
              ariaLabel={t('st.providers.modelCapsAria', { n })} addPlaceholder={copy.customItem}
              removeLabel={(value) => t('st.chips.removeAria', { value })} />
          </div>
          <div className="space-y-1">
            <p className={FORM_LABEL}>{t('st.providers.modelSupportedEfforts')}</p>
            <ChipSelect values={model.supportEfforts} knownOptions={KNOWN_EFFORTS} labelOf={(value) => formatThinkingEffortWord(value, t)} onChange={(supportEfforts) => onChange({ supportEfforts })}
              ariaLabel={t('st.providers.modelEffortsAria', { n })} addPlaceholder={copy.customItem}
              removeLabel={(value) => t('st.chips.removeAria', { value })} />
            <ModelDefaultEffortField model={model} baseline={effortBaseline} saved={savedModel} thinking={thinking}
              onChange={(defaultEffort) => onChange({ defaultEffort })} />
          </div>
          </div>
        </Tabs.Panel>
        <Tabs.Panel value="prompts" keepMounted={promptsVisited} className="space-y-3 pt-3">
          {conflictPanel('prompts')}
          {issuePanel('prompts')}
          {detailProps === undefined ? <Hint>{t('st.modelEditor.saveBeforePrompts')}</Hint> : <ModelPromptDetail {...detailProps} />}
        </Tabs.Panel>
        <Tabs.Panel value="recipe" keepMounted={recipeVisited} className="space-y-3 pt-3">
          {conflictPanel('recipe')}
          {issuePanel('recipe')}
          {detailProps === undefined ? <Hint>{t('st.modelEditor.saveBeforeRecipe')}</Hint> : recipeVisited ? (
            <ModelRecipeDetail {...detailProps} name={model.displayName || rowLabel} onAuthorDirtyChange={onAuthorDirtyChange} />
          ) : null}
        </Tabs.Panel>
        <Tabs.Panel value="advanced" keepMounted={advancedVisited} className="space-y-3 pt-3">
          {conflictPanel('advanced')}
          {issuePanel('advanced')}
          <ModelProtocolField inProviderDialog model={rowLabel || String(n)} value={protocol} resolved={resolved}
            source={resolved === undefined ? undefined : selectedChoice?.protocolSource}
            endpointSource={selectedChoice?.endpointSource} authSource={selectedChoice?.authSource}
            endpointEnv={selectedChoice?.endpointEnv} authEnv={selectedChoice?.authEnv} onChange={onProtocolChange} />
          <div data-provider-focus="images">
            <ImagePolicyEditor value={model} inheritLabel={t('st.providers.inheritSettings')}
              onChange={({ imageAcceptedTypes, imageConvertUnsupported }) => onChange({ imageAcceptedTypes, imageConvertUnsupported })} />
          </div>
          <div data-provider-focus="identity">
            <RequestIdentityLayerEditor value={model} label={t('st.models.requestIdentity')}
              onChange={({ requestIdentityChoice, requestIdentityOverridesJson }) => onChange({ requestIdentityChoice, requestIdentityOverridesJson })}
              inheritLabel={t('st.providers.inheritSettings')} customProfiles={customProfiles} />
          </div>
          <ModelBillingField id={rowLabel} disabled={false} value={model.pricingModel ?? ''} onChange={(pricingModel) => onChange({ pricingModel })} />
          {detailProps === undefined ? <Hint>{t('st.providers.saveBeforeModelSettings')}</Hint> : (
            <>
              <AdvancedDisclosure id={`model-usage-${rowLabel}`} label={t('st.modelEditor.section.usage')}
                defaultOpen forceOpen={detailIssue?.field.startsWith('usage:') || detailIssue?.field === 'contextBudget'}>
                <ModelUsageDetail {...detailProps} config={config} model={model} onModelChange={onChange} />
              </AdvancedDisclosure>
              <ModelAdvancedDetail {...detailProps} hideSizes globalGuard={config?.interaction?.askUserQuestionGuard} />
            </>
          )}
        </Tabs.Panel>
      </Tabs.Root>
    </div>
  );
}

/**
 * The provider draft keeps its wire shape (`apiKey` + `clearApiKey`, with the
 * stored key never in the baseline); these two map it onto the shared secret
 * field's keep / set / clear draft.
 */
function providerSecretDraft(draft: ProviderDraft, baselineApiKey: string, editing: boolean): SecretDraft {
  if (draft.clearApiKey) return { mode: 'clear' };
  return draft.apiKey === baselineApiKey && !editing ? { mode: 'keep' } : { mode: 'set', value: draft.apiKey };
}

function withProviderSecret(draft: ProviderDraft, next: SecretDraft, baselineApiKey: string): ProviderDraft {
  if (next.mode === 'clear') return { ...draft, apiKey: baselineApiKey, clearApiKey: true };
  return { ...draft, apiKey: next.mode === 'set' ? next.value : baselineApiKey, clearApiKey: false };
}

type ProviderFocus = {
  tab: ProviderTab;
  field: 'modelList' | 'modelHeading' | 'id' | 'baseUrl' | 'protocol' | 'key' | 'identity' | 'images' | 'conversion' | 'modelId' | 'modelContext' | 'modelInput' | 'modelDefault' | 'modelEffort' | 'modelDetail' | 'modelConflict';
  modelIndex?: number;
  modelKey?: string;
  detailTab?: ModelDetailTab;
  detailIssue?: { field: string; text: string };
};

type RemovedModelDraft = {
  model: ProviderModelDraft;
  index: number;
  protocol: ModelProtocolChoice;
  wasDefault: boolean;
};

export function useProviderFieldNavigation(initial: ProviderTab) {
  const [tab, setTab] = useState<ProviderTab>(initial);
  const [focus, setFocus] = useState<ProviderFocus>();
  const [errorTab, setErrorTab] = useState<ProviderTab>();
  const [remoteEdits, setRemoteEdits] = useState<ReadonlyMap<string, string>>(new Map());
  const [removedDrafts, setRemovedDrafts] = useState<ReadonlyMap<string, RemovedModelDraft>>(new Map());
  const focusField = useCallback((target: ProviderFocus) => {
    setTab(target.tab);
    setFocus(target);
  }, []);
  const openField = useCallback((target: ProviderFocus) => {
    setErrorTab(target.tab);
    focusField(target);
  }, [focusField]);
  return { tab, setTab, focus, setFocus, errorTab, setErrorTab, focusField, openField, remoteEdits, setRemoteEdits, removedDrafts, setRemovedDrafts };
}

function focusPendingRemoteEdit(navigation: ReturnType<typeof useProviderFieldNavigation>, draft: ProviderDraft): boolean {
  const unfinished = [...navigation.remoteEdits.keys()].find((key) => !key.startsWith('saved:')
    || draft.models.some((row) => `saved:${row.id}` === key));
  if (unfinished === undefined) return false;
  navigation.openField({ tab: 'models', field: 'modelId', modelKey: unfinished });
  return true;
}

function providerIssueText({ t, locale }: Pick<ReturnType<typeof useI18n>, 't' | 'locale'>, issue: ValidationIssue): string {
  if (issue.key === 'val.defaultModelInModels') return t('st.providers.defaultMustBeAdded');
  if (issue.key === 'val.providerProtocol') return t('st.providers.unsupportedProtocol');
  return issueText(locale, issue);
}

function validationFocus(issue: ValidationIssue, draft: ProviderDraft, baseline?: ProviderDraft): ProviderFocus {
  switch (issue.key) {
    case 'val.providerId': case 'val.providerIdEmpty': return { tab: 'connection', field: 'id' };
    case 'val.providerProtocol': return { tab: 'connection', field: 'protocol' };
    case 'val.baseUrlAbsolute': case 'val.baseUrlHttp': case 'val.baseUrlEnv': case 'val.baseUrlRequired':
      return { tab: 'connection', field: 'baseUrl' };
    case 'val.apiKeyLineBreaks': return { tab: 'connection', field: 'key' };
    case 'val.imageMime': case 'val.imageAcceptedTypesEmpty': case 'val.imageConversionTarget': case 'val.imageAutoTarget': {
      const field = issue.key === 'val.imageConversionTarget' || issue.key === 'val.imageAutoTarget' ? 'conversion' : 'images';
      const base = baseline === undefined ? undefined : { ...baseline, models: [] };
      const providerIssue = validateProviderDraft({ ...draft, models: [], defaultModel: '' }, base);
      const modelIndex = draft.models.findIndex((row) => validateImagePolicyDraft(row, draft.imageAcceptedTypes)?.key === issue.key);
      return providerIssue?.key === issue.key || modelIndex < 0 ? { tab: 'advanced', field } : { tab: 'models', field, modelIndex };
    }
    case 'val.modelIdEmpty': return { tab: 'models', field: 'modelId', modelIndex: draft.models.findIndex((row) => !row.remoteId.trim()) };
    case 'val.defaultModelInModels': return { tab: 'models', field: 'modelDefault', modelIndex: 0 };
    case 'val.modelDefaultEffort': return { tab: 'models', field: 'modelEffort', modelIndex: draft.models.findIndex((row) => (row.id || row.remoteId) === issue.params?.['model']) };
    case 'val.modelContextSize': case 'val.modelInputSize': case 'val.modelDuplicate': case 'val.modelRequestIdentity': {
      const field = issue.key === 'val.modelContextSize' ? 'modelContext' : issue.key === 'val.modelInputSize' ? 'modelInput'
        : issue.key === 'val.modelRequestIdentity' ? 'identity' : 'modelId';
      return { tab: 'models', field, modelIndex: draft.models.findIndex((row) => (row.id || row.remoteId) === issue.params?.['model']) };
    }
    default: return { tab: 'advanced', field: 'identity' };
  }
}

function tabDirtiness(draft: ProviderDraft, baseline: ProviderDraft, modelsDirty = false) {
  const { id, type, baseUrl, apiKey, clearApiKey, models, defaultModel } = draft;
  return {
    connection: isProviderDraftDirty({ ...baseline, id, type, baseUrl, apiKey, clearApiKey }, baseline),
    models: modelsDirty || isProviderDraftDirty({ ...baseline, models, defaultModel }, baseline),
    advanced: isProviderDraftDirty({ ...draft, id: baseline.id, type: baseline.type, baseUrl: baseline.baseUrl,
      apiKey: baseline.apiKey, clearApiKey: baseline.clearApiKey, models: baseline.models, defaultModel: baseline.defaultModel }, baseline),
  };
}

// ---- shared field set (wizard + editor) ----

export function ProviderFields({
  draft,
  onChange,
  hasStoredKey,
  baselineApiKey = '',
  apiKeyEnv,
  managed = false,
  idLocked = false,
  refreshProviderId,
  oauthRefresh = false,
  onRefreshed,
  catalogModels = [],
  modelProtocols,
  onModelProtocolsChange,
  fieldIssue = null,
  baseline = draft,
  navigation,
  modelsDirty = false,
  connectionExtra,
  advancedExtra,
  revealKey,
  initialModelId,
  renderModelToggle,
  disabled = false,
  detailsById,
  onDetailsChange,
  modelConflicts,
  onResolveModelConflict,
  savedModelsById,
  onDefaultTouched,
}: {
  draft: ProviderDraft;
  onChange: (draft: ProviderDraft) => void;
  hasStoredKey: boolean;
  baselineApiKey?: string;
  apiKeyEnv?: string;
  /** OAuth-managed providers have no usable API-key save/clear/delete surface. */
  managed?: boolean;
  /**
   * A stored connection keeps its technical id: profile pins, sessions and the
   * model aliases reference it, so this form edits the display-name-level
   * fields only (in-place renaming is not part of this slice).
   */
  idLocked?: boolean;
  /** Lets discovery use the configured connection on the server. */
  refreshProviderId?: string;
  /** Saved OAuth connections use the account-aware refresh even outside the managed UI. */
  oauthRefresh?: boolean;
  onRefreshed?: () => Promise<void>;
  catalogModels?: readonly ProviderModelCatalogChoice[];
  /**
   * Per-row request format choices, index-aligned with `draft.models`. The
   * parent owns them — the save path writes them next to the row entities —
   * and this field set only keeps the alignment on add/remove.
   */
  modelProtocols: readonly ModelProtocolChoice[];
  onModelProtocolsChange: (next: readonly ModelProtocolChoice[]) => void;
  /** New connections only: the field-level problem the last create attempt found. */
  fieldIssue?: ConnectionFieldIssue | null;
  baseline?: ProviderDraft;
  navigation: ReturnType<typeof useProviderFieldNavigation>;
  modelsDirty?: boolean;
  connectionExtra?: React.ReactNode;
  advancedExtra?: React.ReactNode;
  /** Fetches the effective key (saved or environment) on explicit request. */
  revealKey?: () => Promise<string | undefined>;
  initialModelId?: string;
  renderModelToggle?: (id: string) => React.ReactNode;
  disabled?: boolean;
  detailsById?: ReadonlyMap<string, ModelDetailsDraft>;
  onDetailsChange?: (id: string, details: ModelDetailsDraft) => void;
  modelConflicts?: ReadonlyMap<string, readonly ModelDraftConflict[]>;
  onResolveModelConflict?: (id: string, conflict: ModelDraftConflict, choice: 'local' | 'server') => void;
  savedModelsById?: ReadonlyMap<string, GetModelResponse>;
  onDefaultTouched?: () => void;
}) {
  const { t, locale } = useI18n();
  const copy = providerModelMessages(locale);
  const { client } = useConnection();
  const queryClient = useQueryClient();
  const configQuery = useQuery({ queryKey: ['config'], queryFn: () => client.getConfig(), enabled: typeof client.getConfig === 'function', staleTime: 60_000 });
  const thinking = configQuery.data === undefined ? undefined : readGlobalThinking(configQuery.data.thinking);
  const accountRefresh = managed || oauthRefresh;
  const { specs } = useModelSpecs(false);
  const customProfiles = useCustomIdentityChoices();
  const idIssue = fieldIssue?.field === 'id'
    ? t(fieldIssue.issue.key === 'val.providerIdEmpty' ? 'st.providers.idRequired' : 'st.providers.idFormat') : null;
  const baseUrlIssue = fieldIssue?.field === 'baseUrl' ? issueText(locale, fieldIssue.issue) : null;
  const dialog = useProviderDialog();
  const fields = useRef<HTMLDivElement>(null);
  const [probeAuthError, setProbeAuthError] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeFeedback, setProbeFeedback] = useState<Feedback>(null);
  const [localSuggestions, setLocalSuggestions] = useState<readonly DiscoveredModel[]>();
  const probeGeneration = useRef(0);
  const [catalogTarget] = useState(() => ({ type: draft.type, baseUrl: draft.baseUrl, apiKey: draft.apiKey }));
  // Ignore responses for a connection target that was changed or closed in the meantime.
  useEffect(() => {
    setLocalSuggestions(undefined);
    setProbeFeedback(null);
    setProbeAuthError(false);
    setProbing(false);
    return () => { probeGeneration.current += 1; };
  }, [client, refreshProviderId, accountRefresh, draft.baseUrl, draft.apiKey, draft.clearApiKey, draft.type]);

  const [keyEditing, setKeyEditing] = useState(false);
  useEffect(() => { setKeyEditing(false); }, [baselineApiKey, hasStoredKey, apiKeyEnv, revealKey]);
  const [activeKey, setActiveKey] = useState<string>();
  const [openedKeys, setOpenedKeys] = useState<ReadonlySet<string>>(new Set());
  const { remoteEdits, setRemoteEdits, removedDrafts, setRemovedDrafts } = navigation;
  const [packageDrafts, setPackageDrafts] = useState<ReadonlySet<string>>(new Set());
  const openedInitial = useRef<string | undefined>(undefined);
  // The parent owns draft objects. Metadata follows those objects without
  // adding presentation-only fields to the draft or the save payload.
  const rowMetadata = useRef(new WeakMap<ProviderModelDraft, string>());
  const originsByKey = useRef(new Map<string, FieldOrigins>());
  const nextLocalKey = useRef(0);
  const configuredById = useMemo(() => new Map(catalogModels.filter((model) => model.modelId !== undefined)
    .map((model) => [model.modelId, model])), [catalogModels]);
  const entries = useMemo<SelectedProviderModel[]>(() => draft.models.map((model, index) => ({
    key: model.id ? `saved:${model.id}` : rowMetadata.current.get(model) ?? `draft:${model.remoteId}:${index}`,
    model,
    index,
    enabled: configuredById.get(model.id)?.enabled !== false,
  })), [configuredById, draft.models]);
  const { focusField } = navigation;
  const openModel = useCallback((key: string) => {
    setActiveKey(key);
    setOpenedKeys((current) => current.has(key) ? current : new Set(current).add(key));
    focusField({ tab: 'models', field: 'modelHeading' });
  }, [focusField]);
  const initialKey = entries.find(({ model }) => model.id === initialModelId)?.key;
  useEffect(() => {
    if (initialModelId === undefined) openedInitial.current = undefined;
    else if (initialKey !== undefined && openedInitial.current !== initialModelId) {
      openedInitial.current = initialModelId;
      openModel(initialKey);
    }
  }, [initialKey, initialModelId, openModel]);
  const scope = useId();
  const baseUrlId = idLocked || managed ? `${scope}-base-url` : 'provider-field-base-url';
  const protocolId = idLocked ? `${scope}-protocol` : 'provider-field-protocol';
  const { focus, setFocus } = navigation;
  const handledFocus = useRef<ProviderFocus | undefined>(undefined);
  const targetModel = focus?.modelKey ?? (focus?.modelIndex === undefined ? undefined : entries[focus.modelIndex]?.key);
  useLayoutEffect(() => {
    if (disabled || focus === undefined || focus === handledFocus.current || navigation.tab !== focus.tab) return;
    if (targetModel !== undefined && targetModel !== activeKey) {
      setActiveKey(targetModel);
      setOpenedKeys((current) => current.has(targetModel) ? current : new Set(current).add(targetModel));
      return;
    }
    const frame = requestAnimationFrame(() => {
      const panel = fields.current?.querySelector(`[data-provider-panel="${focus.tab}"]:not([hidden])`);
      if (panel === undefined || panel === null) return;
      handledFocus.current = focus;
      if (focus.field === 'key') {
        const edit = panel.querySelector<HTMLButtonElement>('[data-secret-field] [data-secret-edit]:not(:disabled)');
        if (edit !== null) edit.click();
        else panel.querySelector<HTMLInputElement>('[data-secret-field] input')?.focus();
        return;
      }
      let selector = `[data-provider-focus="${focus.field}"]`;
      switch (focus.field) {
        case 'identity': selector += ' [data-request-identity-overrides]'; break;
        case 'images': selector += ' [data-image-accepted-mode]'; break;
        case 'conversion': selector = '[data-provider-focus="images"] [data-image-conversion]'; break;
        case 'protocol': selector = `[id="${protocolId}"]`; break;
        case 'modelConflict': selector = '[data-model-conflicts]'; break;
        case 'modelDetail': {
          const [field, scope, leaf] = focus.detailIssue?.field.split(':') ?? [];
          if (field === 'guard' && scope !== undefined) selector = `[data-question-guard-${scope.replaceAll('_', '-')}]`;
          else if (field === 'steer' && leaf !== undefined) selector = `[data-steer-cadence-interval="${leaf}"]`;
          else if (field === 'usage' && leaf !== undefined) selector = `[data-usage-identity-toggle="${leaf}"]`;
          else if (field === 'generation' && (scope === 'temperature' || scope === 'top_p')) selector = `[data-model-detail-field="generation:${scope}"] input`;
          else if (field === 'generation' && scope !== undefined) selector = `[data-usage-shared="${scope}"] :is(input, button)`;
          else if (field === 'contextBudget') selector = '[data-usage-shared="context_budget"] :is(input, button)';
          else if (field === 'recipe_options') selector = '[data-recipe-options] :is(input, button)';
          else if (field !== undefined) selector = `[data-model-engine="${field}"]`;
          else selector = '[data-model-detail-error]';
          break;
        }
        case 'modelDefault': selector = '[data-provider-default-model]'; break;
        case 'modelList': selector += ':not(:disabled)'; break;
      }
      const scope = focus.tab === 'models' && focus.field !== 'modelList'
        ? panel.querySelector('[data-provider-model-detail-view="active"]') ?? panel : panel;
      const target = [...scope.querySelectorAll<HTMLElement>(selector)].find((node) => node.closest('[hidden]') === null)
        ?? (focus.field === 'modelDetail' ? [...scope.querySelectorAll<HTMLElement>('[data-model-detail-error]')].find((node) => node.closest('[hidden]') === null) : null)
        ?? (focus.field === 'identity'
        ? scope.querySelector<HTMLElement>('[data-provider-focus="identity"] [data-request-identity-choice]') : null)
        ?? (focus.field === 'modelList' ? scope.querySelector<HTMLElement>('[data-provider-model-search]') : null);
      if (target !== undefined && target !== null) {
        for (let ancestor = target.closest('details'); ancestor !== null; ancestor = ancestor.parentElement?.closest('details') ?? null) {
          ancestor.open = true;
        }
        target.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [activeKey, disabled, focus, navigation.tab, protocolId, targetModel]);
  const active = entries.find((entry) => entry.key === activeKey);
  const usedIds = useMemo(() => new Set(draft.models.map((model) => model.remoteId)), [draft.models]);
  const savedIds = useMemo(() => new Set(draft.models.map((model) => model.id)), [draft.models]);
  const canUseCachedSuggestions = draft.type === catalogTarget.type && draft.baseUrl === catalogTarget.baseUrl
    && draft.apiKey === catalogTarget.apiKey && !draft.clearApiKey;
  const serviceModels = useMemo(() => {
    const suggestions = localSuggestions ?? (canUseCachedSuggestions
      ? catalogModels.flatMap((model) => model.discovery === undefined ? [] : [model.discovery]) : []);
    return new Map(suggestions.map((model) => [model.remote_id, model]));
  }, [canUseCachedSuggestions, catalogModels, localSuggestions]);
  const available = useMemo(() => [...serviceModels.values()], [serviceModels]);

  const suggest = (model: ProviderModelDraft, origins: FieldOrigins): [ProviderModelDraft, FieldOrigins] => {
    const next = { ...model };
    const sources = { ...origins };
    const discovered = serviceModels.get(model.remoteId);
    const setService = <K extends SpecField>(field: K, value: ProviderModelDraft[K] | undefined) => {
      if (value === undefined || !emptyModelSpecField(next, field, sources)) return;
      next[field] = value;
      sources[field] = 'service';
    };
    setService('displayName', discovered?.display_name);
    setService('maxContextSize', discovered?.max_context_size);
    setService('maxInputSize', discovered?.max_input_size);
    setService('maxOutputSize', discovered?.max_output_size);
    setService('capabilities', discovered?.capabilities?.slice());
    setService('supportEfforts', discovered?.support_efforts?.slice());
    const defaultEffort = discoveredDefaultEffort(discovered);
    if (model.id === '' && sources.defaultEffort !== 'manual' && next.defaultEffort === undefined
      && defaultEffort !== undefined && next.supportEfforts.includes(defaultEffort)) {
      next.defaultEffort = defaultEffort;
      sources.defaultEffort = 'service';
    }
    const match = matchModelSpec(specs, model.remoteId);
    return match === undefined ? [next, sources] : applyModelSpec(next, sources, match);
  };

  const replaceModel = ({ key, index, model }: SelectedProviderModel, next: ProviderModelDraft, origins: FieldOrigins) => {
    rowMetadata.current.set(next, key);
    originsByKey.current.set(key, origins);
    onChange({
      ...draft,
      models: draft.models.map((row, i) => i === index ? next : row),
      defaultModel: model.id === '' && draft.defaultModel === model.remoteId ? next.remoteId : draft.defaultModel,
    });
  };
  const updateModel = (entry: SelectedProviderModel, patch: Partial<ProviderModelDraft>) => {
    const origins = { ...originsByKey.current.get(entry.key) };
    for (const field of SPEC_FIELDS) if (field in patch) origins[field] = 'manual';
    if ('defaultEffort' in patch) origins.defaultEffort = 'manual';
    replaceModel(entry, { ...entry.model, ...patch }, origins);
  };
  // The create route derives the local ID from this provider and the remote ID.
  // Retargeting a saved model keeps its local ID, including while removal is pending.
  const storedLocalIds = useMemo(() => new Set(baseline.models.map((row) => row.id)), [baseline.models]);
  const blocksModelCreation = (remoteId: string) => storedLocalIds.has(`${draft.id}/${remoteId}`);
  const modelIdIssue = (model: ProviderModelDraft, remoteId: string): ModelIdIssue | undefined => {
    if (model.id === '' && usedIds.has(remoteId)) return 'duplicate';
    return model.id === '' && blocksModelCreation(remoteId) ? 'reservedId' : undefined;
  };
  const changeModelId = (entry: SelectedProviderModel, remoteId: string, saved?: 'keep' | 'replace') => {
    const { model } = entry;
    if (modelIdIssue(model, remoteId) !== undefined) return;
    const [next, origins] = resetAutomaticModelSpec(
      { ...model, remoteId }, originsByKey.current.get(entry.key) ?? {},
      model.id ? 0 : blankModel(remoteId).maxContextSize, saved === 'replace',
    );
    const [suggested, sources] = saved === 'keep' ? [next, origins] : suggest(next, origins);
    replaceModel(entry, suggested, sources);
    setRemoteEdits((current) => {
      const next = new Map(current);
      next.delete(entry.key);
      return next;
    });
  };
  const removed = useMemo(() => baseline.models.filter((model) => model.id !== '' && !savedIds.has(model.id))
    .map((model) => removedDrafts.get(model.id)?.model ?? model), [baseline.models, savedIds, removedDrafts]);
  const addModel = (remoteId: string, open: boolean) => {
    if (usedIds.has(remoteId) || blocksModelCreation(remoteId)) return;
    const [model, origins] = suggest(blankModel(remoteId), { maxContextSize: 'default' });
    const key = `new:${nextLocalKey.current++}`;
    rowMetadata.current.set(model, key);
    originsByKey.current.set(key, origins);
    const models = [...draft.models, model];
    onChange({ ...draft, models });
    onModelProtocolsChange(alignProtocolChoices(modelProtocols, models.length));
    if (open) openModel(key);
  };
  const removeModel = ({ key, index, model }: SelectedProviderModel) => {
    if (packageDrafts.has(key)) {
      navigation.openField({ tab: 'models', modelKey: key, field: 'modelDetail', detailTab: 'recipe',
        detailIssue: { field: 'package', text: t('st.modelEditor.recipeFinishAuthoring') } });
      return;
    }
    const wasDefault = (model.id || model.remoteId) === draft.defaultModel;
    if (model.id !== '') {
      const protocol = modelProtocols[index] ?? 'inherit';
      setRemovedDrafts((current) => new Map(current).set(model.id, { model, index, protocol, wasDefault }));
    }
    const models = draft.models.filter((_, i) => i !== index);
    onChange({ ...draft, models, defaultModel: wasDefault ? '' : draft.defaultModel });
    onModelProtocolsChange(alignProtocolChoices(modelProtocols.filter((_, i) => i !== index), models.length));
    if (model.id === '') setRemoteEdits((current) => {
      const next = new Map(current);
      next.delete(key);
      return next;
    });
    if (key === activeKey) setActiveKey(undefined);
  };
  const restoreModel = (id: string) => {
    const model = removed.find((row) => row.id === id);
    if (model === undefined || savedIds.has(id)) return;
    const previous = removedDrafts.get(id);
    const index = previous?.index ?? draft.models.length;
    const models = draft.models.toSpliced(index, 0, model);
    const protocols = alignProtocolChoices(modelProtocols, draft.models.length).toSpliced(index, 0, previous?.protocol ?? protocolChoiceFrom(savedModelsById?.get(id)?.protocol));
    onChange({ ...draft, models, defaultModel: draft.defaultModel === '' && previous?.wasDefault ? id : draft.defaultModel });
    onModelProtocolsChange(protocols);
    setRemovedDrafts((current) => {
      const next = new Map(current);
      next.delete(id);
      return next;
    });
    const conflict = modelConflicts?.get(id)?.[0];
    if (conflict !== undefined) navigation.openField({ tab: 'models', modelKey: `saved:${id}`, field: 'modelConflict', detailTab: conflictTab(conflict.path) });
  };

  const probe = async () => {
    const generation = ++probeGeneration.current;
    setProbing(true);
    setProbeFeedback(null);
    setProbeAuthError(false);
    try {
      if (accountRefresh) {
        if (refreshProviderId === undefined) {
          setProbeFeedback({ tone: 'info', text: t('st.fetchModels.serverUnsupported') });
          return;
        }
        if (draft.baseUrl !== catalogTarget.baseUrl || draft.type !== catalogTarget.type) {
          setProbeFeedback({ tone: 'info', text: t('st.fetchModels.unsavedTarget') });
          return;
        }
        // Account credentials and local Codex cache are resolved by the server.
        const result = await client.refreshProvider(refreshProviderId, undefined);
        await queryClient.invalidateQueries({ queryKey: ['discovered-models'] });
        const change = result.changed.find((entry) => entry.provider_id === refreshProviderId);
        const failure = result.failed.find((entry) => entry.provider === refreshProviderId);
        if (failure !== undefined) throw new Error(failure.reason);
        if (change !== undefined) await onRefreshed?.();
        if (probeGeneration.current !== generation) return;

        const suggestions = result.discovered?.find((group) => group.provider_id === refreshProviderId);
        if (suggestions !== undefined) setLocalSuggestions(suggestions.models);
        if (change !== undefined) {
          setProbeFeedback({ tone: 'success', text: t('st.fetchModels.serverChanged', { added: change.added, removed: change.removed }) });
        } else if (suggestions !== undefined) {
          const count = suggestions.models.length;
          const text = suggestions.source === 'local_codex_cache'
            ? count === 0
              ? t('st.fetchModels.localCodexCacheEmpty')
              : suggestions.fetched_at === null
                ? t('st.fetchModels.localCodexCacheUndated', { count })
                : t('st.fetchModels.localCodexCache', { count, date: new Date(suggestions.fetched_at).toLocaleDateString(locale) })
            : count === 0
              ? t('st.fetchModels.noNewSuggestions')
              : t('st.fetchModels.suggestions', { count });
          setProbeFeedback({ tone: 'success', text });
        } else {
          setProbeFeedback(result.unchanged.includes(refreshProviderId)
            ? { tone: 'success', text: t('st.fetchModels.serverUnchanged') }
            : { tone: 'info', text: t('st.fetchModels.serverUnsupported') });
        }
        return;
      }
      const models = await client.discoverProviderDraft({
        type: draft.type,
        baseUrl: draft.baseUrl,
        apiKey: draft.clearApiKey ? '' : draft.apiKey,
        providerId: refreshProviderId,
        clearApiKey: draft.clearApiKey,
      });
      if (probeGeneration.current !== generation) return;
      setLocalSuggestions(models);
      setProbeFeedback({ tone: 'success', text: t('st.fetchModels.suggestions', { count: models.length }) });
    } catch (error) {
      if (probeGeneration.current !== generation) return;
      const detail = error instanceof TypeError ? t('st.fetchModels.networkError') : errorText(locale, error);
      setProbeAuthError(!managed && error instanceof Error && 'status' in error && (error.status === 401 || error.status === 403));
      setProbeFeedback({ tone: 'error', text: `${detail} ${copy.probeFailed}` });
    } finally {
      if (probeGeneration.current === generation) setProbing(false);
    }
  };

  // A new connection chooses among the public protocols; a stored or preset
  // connection on another adapter keeps its own protocol in the list.
  const protocolChoices = (idLocked || managed ? PROTOCOL_ORDER : API_PROTOCOLS)
    .filter((type) => PROVIDER_WIRE_TYPES.includes(type));
  const protocols = protocolChoices.includes(draft.type) ? protocolChoices : [draft.type, ...protocolChoices];
  // The new-connection form keeps stable ids (focus-on-error targets them);
  // every stored editor on the page gets its own, so labels stay unique.

  const dirty = tabDirtiness(draft, baseline, modelsDirty);
  const retainedDetails = [...entries, ...removed.map((model) => ({
    model, key: `saved:${model.id}`, index: removedDrafts.get(model.id)?.index ?? 0, enabled: false,
  }))].filter(({ key }) => key !== activeKey && (openedKeys.has(key) || packageDrafts.has(key)));
  dirty.models ||= packageDrafts.size > 0 || remoteEdits.size > 0 || (modelConflicts?.size ?? 0) > 0;
  dirty.advanced ||= ['generation:provider', 'provider-decision-capabilities', 'provider-extras']
    .some((section) => dialog?.dirtyIds.has(`${section}:${draft.id}`));

  const connectionFields = (
    <>
      {managed ? null : (
        <>
          {idLocked ? null : (
            <div className="min-w-0">
              <label htmlFor="provider-field-id" className={FORM_LABEL}>{t('st.providers.idLabel')}</label>
              <input
                id="provider-field-id" data-provider-focus="id"
                className={`${INPUT} mt-1 ${idIssue !== null ? 'border-danger/60' : ''}`}
                value={draft.id}
                aria-invalid={idIssue !== null || undefined}
                aria-describedby={idIssue !== null ? 'provider-field-id-issue' : undefined}
                placeholder="my-provider"
                onChange={(event) => { onChange({ ...draft, id: event.target.value }); }}
              />
              <FieldIssue id="provider-field-id-issue" text={idIssue} />
            </div>
          )}
          <div className="space-y-1">
            <span className={FORM_LABEL}>{t('st.providers.protocol')}</span>
            <div className="mt-1">
              <SearchableSelect
                id={protocolId}
                ariaLabel={t('st.providers.protocol')}
                value={draft.type}
                hideFilter
                options={protocols.map((type) => ({ value: type, label: protocolLabel(type), hint: type }))}
                onChange={(next) => { onChange({ ...draft, type: next as ProviderDraft['type'] }); }}
                buttonClassName={FORM_SELECT_TRIGGER}
              />
            </div>
          </div>
          <div>
            <label htmlFor={baseUrlId} className={FORM_LABEL}>{t('st.providers.baseUrl')}</label>
            <input
              id={baseUrlId} data-provider-focus="baseUrl"
              className={`${INPUT} mt-1 ${baseUrlIssue !== null ? 'border-danger/60' : ''}`}
              value={draft.baseUrl}
              aria-invalid={baseUrlIssue !== null || undefined}
              aria-describedby={baseUrlIssue !== null ? 'provider-field-base-url-issue' : undefined}
              onChange={(event) => {
                // A new connection's id follows the address until the user names it.
                onChange(idLocked ? { ...draft, baseUrl: event.target.value } : withBaseUrl(draft, event.target.value));
              }}
              placeholder="https://api.example.com/v1"
            />
            <FieldIssue id="provider-field-base-url-issue" text={baseUrlIssue} />
          </div>
          <div>
            <SecretField
              id={idLocked ? `${scope}-api-key` : 'provider-field-api-key'}
              label={t('st.providers.apiKey')}
              source={apiKeyEnv !== undefined ? 'environment' : hasStoredKey ? 'kiki' : 'none'}
              envName={apiKeyEnv}
              draft={providerSecretDraft(draft, baselineApiKey, keyEditing)}
              onChange={(next) => {
                setKeyEditing(next.mode === 'set');
                onChange(withProviderSecret(draft, next, baselineApiKey));
              }}
              reveal={revealKey}
              placeholder={hasStoredKey || apiKeyEnv !== undefined ? undefined : t('st.providers.keyNew')}
            />
          </div>
        </>
      )}
      {connectionExtra}
    </>
  );
  const advancedFields = (
    <>
      <section data-provider-focus="identity">
        <RequestIdentityLayerEditor value={draft} onChange={(identity) => onChange({ ...draft, ...identity })}
          label={t('st.providers.requestIdentity')} inheritLabel={t('st.requestIdentity.inheritGlobal')} customProfiles={customProfiles} />
      </section>
      <section data-provider-focus="images">
        <ImagePolicyEditor value={draft} onChange={(images) => onChange({ ...draft, ...images })} inheritLabel={t('st.images.inheritBuiltin')} />
      </section>
      {advancedExtra}
    </>
  );
  const modelPane = (
    <ProviderModelPanes copy={copy} available={available} selected={entries} active={active} defaultModel={draft.defaultModel}
      removed={removed} retainedDetails={retainedDetails} blocksCreation={blocksModelCreation}
      availableFocusRequest={focus?.tab === 'models' && focus.field === 'modelList' ? focus : undefined} fetched={localSuggestions !== undefined || serviceModels.size > 0}
      fetching={probing} onFetch={() => void probe()}
      feedback={<>
        <FeedbackLine feedback={probeFeedback} />
        {probeAuthError ? <button type="button" className="text-xs text-accent-ink underline" onClick={() => navigation.openField({ tab: 'connection', field: 'key' })}>
          {t('st.fetchModels.checkKey')}
        </button> : null}
      </>}
      onOpen={openModel} onBack={() => setActiveKey(undefined)} onAdd={addModel} onRemove={removeModel} onRestore={restoreModel}
      renderDetail={(entry, close) => {
        const { model, index, key } = entry;
        const origins = originsByKey.current.get(key) ?? {};
        return (
          <div key={key} className="space-y-3">
            <ModelDraftDetail modelToggle={model.id ? renderModelToggle?.(model.id) : undefined}
              editedId={remoteEdits.get(key) ?? model.remoteId}
              onEditId={(value) => setRemoteEdits((current) => {
                const next = new Map(current);
                if (value === model.remoteId) next.delete(key); else next.set(key, value);
                return next;
              })}
              details={model.id ? detailsById?.get(model.id) ?? (savedModelsById?.has(model.id) ? modelDetailsDraft(savedModelsById.get(model.id)!) : undefined) : undefined}
              onDetailsChange={(details) => onDetailsChange?.(model.id, details)}
              onAuthorDirtyChange={(dirty) => setPackageDrafts((current) => {
                if (current.has(key) === dirty) return current;
                const next = new Set(current);
                if (dirty) next.add(key); else next.delete(key);
                return next;
              })}
              config={configQuery.data} conflicts={modelConflicts?.get(model.id)}
              onResolveConflict={(conflict, choice) => onResolveModelConflict?.(model.id, conflict, choice)}
              effortBaseline={model.id ? baseline.models.find((row) => row.id === model.id) : undefined}
              savedModel={savedModelsById?.get(model.id)} thinking={thinking}
              focusDetails={key === activeKey && focus?.tab === 'models' ? focus : undefined}
              model={model} index={index} modelIdIssue={(id) => modelIdIssue(model, id)} specs={specs} origins={origins}
              isDefault={(model.id || model.remoteId) === draft.defaultModel}
              selectedChoice={configuredById.get(model.id)} protocol={modelProtocols[index] ?? 'inherit'}
              onProtocolChange={(next) => onModelProtocolsChange(alignProtocolChoices(modelProtocols, draft.models.length)
                .map((choice, i) => i === index ? next : choice))}
              onChange={(patch) => updateModel(entry, patch)} onChangeId={(id, saved) => changeModelId(entry, id, saved)}
              onApply={(spec, fields) => {
                const [next, sources] = applyModelSpec(model, origins, spec, fields);
                replaceModel(entry, next, sources);
              }}
              onClose={close} onSetDefault={() => {
                const value = model.id || model.remoteId;
                onDefaultTouched?.();
                if (removedDrafts.size > 0) setRemovedDrafts((current) => new Map([...current].map(([id, row]) => [id, { ...row, wasDefault: false }])));
                onChange({ ...draft, defaultModel: draft.defaultModel === value ? '' : value });
              }} />
          </div>
        );
      }} />
  );
  return (
    <div ref={fields} data-provider-fields>
      <ProviderTabs active={navigation.tab} onChange={(tab) => { setFocus(undefined); navigation.setTab(tab); }}
        dirty={dirty} error={navigation.errorTab} panels={{ models: modelPane, connection: connectionFields, advanced: advancedFields }} />
    </div>
  );
}

// ---- editor for a configured provider ----

/** Shared cache key for `GET /providers:health`; a test result is written back into it. */
export const PROVIDER_HEALTH_QUERY_KEY = ['provider-health'] as const;

type KnownQuota = Extract<OAuthMethodStatus['quota'], { state: 'known' }>;

/** "Premium interactions: 72% left" / "Chat: 1,240 left". Never called for an unknown quota. */
export function formatQuota(quota: KnownQuota, locale: string, t: ReturnType<typeof useI18n>['t']): string {
  const amount = quota.unit === 'percent'
    ? t('st.connections.quotaPercent', { n: Math.round(quota.remaining) })
    : t('st.connections.quotaCount', { n: quota.remaining.toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US') });
  return t('st.connections.quotaLine', { label: quota.label, amount });
}

/** A fix the person can act on, keyed by what the server reported (never its raw text). */
function connectionFixKey(result: ProviderConnectionTestResult | undefined) {
  if (result?.error_code === 'model_not_configured') return 'st.connections.fixNoModel' as const;
  const status = result?.http_status;
  if (status === 401 || status === 403) return 'st.connections.fixAuth' as const;
  if (status === 404) return 'st.connections.fixNotFound' as const;
  if (status === 429) return 'st.connections.fixRateLimit' as const;
  if (status !== undefined && status >= 500) return 'st.connections.fixServer' as const;
  if (result?.error_code === 'model_unavailable') return 'st.connections.fixModel' as const;
  return 'st.connections.errorFix' as const;
}

function applyProviderDraftChanges<T extends object>(fresh: T, previous: T, pending: T): T {
  const result = { ...fresh };
  const keys = new Set([...Object.keys(previous), ...Object.keys(pending)] as (keyof T)[]);
  for (const key of keys) {
    if (JSON.stringify(previous[key]) !== JSON.stringify(pending[key])) result[key] = pending[key];
  }
  return result;
}

export type ProviderWrites = {
  busy: boolean;
  tryAcquire: () => (() => void) | undefined;
  revisionFrom: (baseRevision: string) => string;
  acknowledge: (baseRevision: string, updated: GetProviderResponse) => void;
};

export function ProviderEditor({
  provider,
  models,
  managed = false,
  onSaved,
  onCommitted,
  accountMethod,
  initialModelId,
  focusKey = false,
}: {
  provider: ProviderCatalogItem;
  models: readonly ModelCatalogItem[];
  managed?: boolean;
  onSaved: () => Promise<void>;
  onCommitted?: () => void;
  accountMethod?: OAuthMethodStatus;
  initialModelId?: string;
  focusKey?: boolean;
}) {
  const { t, locale, time } = useI18n();
  const navigation = useProviderFieldNavigation(focusKey ? 'connection' : 'models');
  const { client, meta } = useConnection();
  const queryClient = useQueryClient();
  const dialog = useProviderDialog();
  const writeLock = useProviderWriteLock();
  const [snapshot, setSnapshot] = useState<{ provider: GetProviderResponse; models: GetModelResponse[] }>();
  const [draft, setDraft] = useState<ProviderDraft | null>(null);
  const [baseline, setBaseline] = useState<ProviderDraft | null>(null);
  const [modelProtocols, setModelProtocols] = useState<readonly ModelProtocolChoice[]>([]);
  const [availability, setAvailability] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [detailsById, setDetailsById] = useState<ReadonlyMap<string, ModelDetailsDraft>>(new Map());
  const [conflictsById, setConflictsById] = useState<ReadonlyMap<string, readonly ModelDraftConflict[]>>(new Map());
  const [modelProtocolsBaseline, setModelProtocolsBaseline] = useState<ReadonlyMap<string, ModelProtocolChoice>>(new Map());
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [readAttempt, setReadAttempt] = useState(0);
  const [readFailed, setReadFailed] = useState(false);
  const [confirming, setConfirming] = useState<'remove' | 'models' | null>(null);
  const acknowledgedWrites = useRef<{ baseRevision: string; revision: string }[]>([]);
  const [revisions, setRevisions] = useState<{
    provider: string;
    models: ReadonlyMap<string, string>;
  } | null>(null);
  const recovery = useRef<{
    pending: ProviderDraft;
    committed: ProviderDraft;
    choices: readonly ModelProtocolChoice[];
    committedProtocols: ReadonlyMap<string, ModelProtocolChoice>;
    committedEntities: ReadonlyMap<string, GetModelResponse>;
    details: ReadonlyMap<string, ModelDetailsDraft>;
    availability: ReadonlyMap<string, boolean>;
    removals: ReadonlyMap<string, RemovedModelDraft>;
    parkedConflicts: ReadonlyMap<string, readonly ModelDraftConflict[]>;
  } | null>(null);
  const modelIds = useRef(models.filter((model) => model.provider_id === provider.id).map((model) => model.id));
  const savedProvider = snapshot?.provider ?? provider;
  const accountBacked = managed || accountMethod !== undefined || savedProvider.oauth !== undefined;
  const [keySaves, setKeySaves] = useState(0);
  const revealKey = useCallback(
    async () => (await client.revealSecret({ kind: 'provider_api_key', provider_id: provider.id })).value,
    [client, provider.id, provider.has_api_key, provider.api_key_env, revisions?.provider, keySaves],
  );
  const discovered = useQuery({ queryKey: ['discovered-models'], queryFn: () => client.listDiscoveredModels() });
  const healthQuery = useQuery({
    queryKey: PROVIDER_HEALTH_QUERY_KEY,
    queryFn: () => client.listProviderHealth(),
    enabled: typeof client.listProviderHealth === 'function',
    staleTime: 30_000,
    retry: false,
  });
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ProviderConnectionTestResult>();
  const catalogModels = useMemo(() => mergeModelCatalogChoices(
    models.filter((model) => model.provider_id === provider.id)
      .map((model) => configuredCatalogChoice({ ...model, enabled: availability.get(model.id) ?? model.enabled })),
    (discovered.data?.items.find((group) => group.provider_id === provider.id)?.models ?? []).map(discoveredCatalogChoice),
    [],
  ), [availability, discovered.data, models, provider.id]);
  // Only a stored row can hold a protocol override; a new row's choice rides
  // along with its create and is covered by the draft diff until then.
  const protocolDirty = draft !== null && draft.models.some((row, index) =>
    row.id !== '' && (modelProtocols[index] ?? 'inherit') !== (modelProtocolsBaseline.get(row.id) ?? 'inherit'));
  const dirty = (draft !== null && baseline !== null && isProviderDraftDirty(draft, baseline)) || protocolDirty
    || availability.size > 0 || detailsById.size > 0 || navigation.remoteEdits.size > 0 || conflictsById.size > 0;

  const read = useCallback(async (ids: readonly string[]) => {
    const [currentProvider, currentModels] = await Promise.all([
      client.getProviderEntity(provider.id),
      Promise.all(ids.map((id) => client.getModel(id))),
    ]);
    return { provider: { ...currentProvider, api_key: undefined }, models: currentModels };
  }, [client, provider.id]);

  const readLocale = useRef(locale);
  readLocale.current = locale;
  useEffect(() => {
    let current = true;
    void read(modelIds.current).then((data) => {
      if (!current) return;
      const connection = providerDraftFromCatalog(data.provider, []);
      const next = connection === null ? null : { ...connection, models: data.models.map(providerModelDraftFromCatalog) };
      const choices = data.models.map((model) => protocolChoiceFrom(model.protocol));
      setSnapshot(data);
      setDraft(next);
      setBaseline(next);
      setModelProtocols(choices);
      setModelProtocolsBaseline(new Map(data.models.map((model, index) => [model.id, choices[index]!] as const)));
      setRevisions({ provider: data.provider.revision, models: new Map(data.models.map((model) => [model.id, model.revision])) });
      setReadFailed(false);
    }).catch((error: unknown) => {
      if (!current) return;
      setReadFailed(true);
      setFeedback({ tone: 'error', text: errorText(readLocale.current, error) });
    });
    return () => { current = false; };
  }, [read, readAttempt]);

  useDirtyReporter(`provider:${provider.id}`, dirty);

  const { openField } = navigation;
  const loaded = snapshot !== undefined;
  useEffect(() => {
    if (focusKey && loaded && !accountBacked) openField({ tab: 'connection', field: 'key' });
  }, [focusKey, loaded, accountBacked, openField]);

  // Follow only successful writes from this editor. A query refresh must not
  // let an unrelated write silently replace the revision that owns a draft.
  const revisionFrom = (baseRevision: string) => acknowledgedWrites.current.reduce(
    (revision, receipt) => receipt.baseRevision === revision ? receipt.revision : revision, baseRevision,
  );
  const acknowledgeProviderWrite = (baseRevision: string, updated: GetProviderResponse) => {
    acknowledgedWrites.current.push({ baseRevision, revision: updated.revision });
    queryClient.setQueryData(['provider-entity', provider.id], updated);
    setSnapshot((current) => current === undefined ? current : { ...current, provider: updated });
    setRevisions((current) => current?.provider !== baseRevision ? current : { ...current, provider: updated.revision });
  };
  const providerWrites: ProviderWrites = {
    busy: writeLock.busy,
    tryAcquire: writeLock.tryAcquire,
    revisionFrom,
    acknowledge: acknowledgeProviderWrite,
  };

  const lock = () => {
    const release = writeLock.tryAcquire();
    if (release === undefined) return undefined;
    setSaving(true);
    return () => { setSaving(false); release(); };
  };
  const remove = async () => {
    const unlock = lock();
    if (unlock === undefined) return;
    setFeedback(null);
    try {
      await client.deleteProviderEntity(provider.id);
      await onSaved();
      onCommitted?.();
    } catch (error) {
      setFeedback({ tone: 'error', text: errorText(locale, error) });
    } finally {
      unlock();
    }
  };

  const reconcile = async (work: NonNullable<typeof recovery.current>) => {
    const listed = await client.listModels();
    const data = await read(listed.items.filter((model) => model.provider_id === provider.id).map((model) => model.id));
    const connection = providerDraftFromCatalog(data.provider, []);
    if (connection === null) throw new Error(t('st.providers.cannotRewrite'));
    const fresh = { ...connection, models: data.models.map(providerModelDraftFromCatalog) };
    const freshProtocols = new Map(data.models.map((model) => [model.id, protocolChoiceFrom(model.protocol)]));
    const committedRows = new Map(work.committed.models.map((row) => [row.id, row]));
    const pendingRows = new Map(work.pending.models.filter((row) => row.id !== '').map((row) => [row.id, row]));
    const freshRows = new Map(fresh.models.map((row) => [row.id, row]));
    const rebased: ProviderModelDraft[] = [];
    const choices: ModelProtocolChoice[] = [];
    const nextDetails = new Map<string, ModelDetailsDraft>();
    const nextAvailability = new Map<string, boolean>();
    const removals = new Map<string, RemovedModelDraft>();
    const conflicts = new Map<string, readonly ModelDraftConflict[]>();
    for (const entity of data.models) {
      const row = freshRows.get(entity.id)!;
      const previous = committedRows.get(row.id);
      const pendingRow = pendingRows.get(row.id);
      const oldEntity = work.committedEntities.get(row.id);
      const protocol = freshProtocols.get(row.id) ?? 'inherit';
      if (previous === undefined || oldEntity === undefined) {
        rebased.push(row);
        choices.push(protocol);
        continue;
      }
      const removal = pendingRow === undefined ? work.removals.get(row.id) : undefined;
      const parked = work.parkedConflicts.get(row.id) ?? [];
      if (pendingRow === undefined && oldEntity.revision === entity.revision) {
        // An interrupted save has not deleted this row. Undo can still recover
        // its fields, details and any previous unresolved field choices.
        const details = work.details.get(row.id);
        const enabled = work.availability.get(row.id);
        if (removal !== undefined) removals.set(row.id, removal);
        if (details !== undefined) nextDetails.set(row.id, details);
        if (enabled !== undefined) nextAvailability.set(row.id, enabled);
        if (parked.length > 0) conflicts.set(row.id, parked);
        continue;
      }
      const oldDetails = modelDetailsDraft(oldEntity);
      const freshDetails = modelDetailsDraft(entity);
      const before: ModelForm = { fields: previous, protocol: work.committedProtocols.get(row.id) ?? 'inherit',
        enabled: oldEntity.enabled !== false, details: oldDetails };
      const pending: ModelForm = { fields: pendingRow ?? removal?.model ?? previous,
        protocol: pendingRow === undefined ? removal?.protocol ?? before.protocol : (work.choices[work.pending.models.indexOf(pendingRow)] ?? 'inherit'),
        enabled: work.availability.get(row.id) ?? before.enabled, details: work.details.get(row.id) ?? oldDetails };
      const server: ModelForm = { fields: row, protocol, enabled: entity.enabled !== false, details: freshDetails };
      const result = rebaseModelForm(before, pending, server, oldEntity, entity);
      rebased.push(result.form.fields);
      choices.push(result.form.protocol);
      if (!modelDraftEqual(result.form.details, freshDetails)) nextDetails.set(row.id, result.form.details);
      if (result.form.enabled !== server.enabled) nextAvailability.set(row.id, result.form.enabled);
      const rowConflicts = [...result.conflicts];
      for (const conflict of parked) {
        // If the server has moved to the pending value, an old choice must
        // not be offered as though it still described the server's version.
        if (!rowConflicts.some(({ path }) => modelDraftEqual(path, conflict.path))
          && modelDraftEqual(server, chooseServerModelField(server, conflict))) rowConflicts.push(conflict);
      }
      if (pendingRow === undefined) {
        // Show the merged form while the user reconsiders removing this row.
        if (removal !== undefined) removals.set(row.id, removal);
        rowConflicts.unshift({ path: ['remove'], before: previous.displayName || row.id,
          local: t('st.providerModels.remove'), server: t('st.modelEditor.conflictKeepModel') });
      }
      if (rowConflicts.length > 0) conflicts.set(row.id, rowConflicts);
    }
    let defaultModel = work.pending.defaultModel;
    work.pending.models.forEach((row, index) => {
      if (row.id === '') {
        const stored = freshRows.get(`${provider.id}/${row.remoteId.trim()}`);
        if (stored === undefined) {
          rebased.push(row);
          choices.push(work.choices[index] ?? 'inherit');
        } else {
          const submitted = modelCreateBody(provider.id, row);
          const difference = modelPatchBody({ ...row, id: stored.id }, stored);
          const differs = difference !== null && Object.keys(difference).some((field) =>
            submitted[field as keyof typeof submitted] !== undefined);
          if (differs || (work.choices[index] ?? 'inherit') !== freshProtocols.get(stored.id)) {
            throw new Error(t('st.connections.recoveryModelChanged', { id: stored.id }));
          }
          if (defaultModel === row.remoteId) defaultModel = stored.id;
        }
      } else if (!freshRows.has(row.id)) {
        const previous = committedRows.get(row.id);
        if (previous !== undefined && (modelPatchBody(row, previous) !== null || work.details.has(row.id) || work.availability.has(row.id)
          || work.choices[index] !== work.committedProtocols.get(row.id))) {
          throw new Error(t('st.connections.recoveryModelChanged', { id: row.id }));
        }
      }
    });
    const next = applyProviderDraftChanges(fresh, work.committed, { ...work.pending, defaultModel });
    setSnapshot(data);
    setAvailability(nextAvailability);
    setDetailsById(nextDetails);
    setConflictsById(conflicts);
    navigation.setRemovedDrafts(removals);
    setBaseline(fresh);
    setDraft({ ...next, models: rebased });
    setModelProtocols(choices);
    setModelProtocolsBaseline(freshProtocols);
    setRevisions({ provider: data.provider.revision, models: new Map(data.models.map((model) => [model.id, model.revision])) });
    recovery.current = null;
    const activeConflicts = [...conflicts].filter(([id]) => rebased.some((row) => row.id === id));
    const first = activeConflicts[0];
    if (first !== undefined) navigation.openField({ tab: 'models', modelKey: `saved:${first[0]}`, field: 'modelConflict', detailTab: conflictTab(first[1][0]!.path) });
    return activeConflicts.length;
  };

  if (baseline === null || draft === null) {
    const supported = providerDraftFromCatalog(provider, []) !== null;
    return (
      <>
        {supported ? <Hint>{readFailed ? t('st.connections.editorReadFailed') : t('st.ai.status.loading')}</Hint>
          : <Hint>{t('st.providers.cannotRewrite')}</Hint>}
        <FeedbackLine feedback={feedback} />
        <ProviderDialogActions>
          {readFailed ? <button className={SECONDARY_BUTTON} type="button" onClick={() => {
            setReadFailed(false); setFeedback(null); setReadAttempt((attempt) => attempt + 1);
          }}>{t('common.retry')}</button> : null}
          {!supported ? <button type="button" className={DANGER_GHOST_BUTTON} disabled={writeLock.busy}
            data-provider-remove={provider.id} onClick={() => setConfirming('remove')}>{t('st.danger.removeProvider')}</button> : null}
        </ProviderDialogActions>
        <ConfirmDialog open={confirming === 'remove'} title={t('st.confirm.removeTitle', { id: provider.id })}
          body={t('st.confirm.removeBody')} confirmLabel={t('st.confirm.removeAction')} busy={writeLock.busy}
          onConfirm={() => { setConfirming(null); void remove(); }} onCancel={() => setConfirming(null)} />
      </>
    );
  }

  const savedModelsById = new Map(snapshot?.models.map((model) => [model.id, model]));
  const hasActiveConflicts = draft.models.some((row) => conflictsById.has(row.id));
  const changeDetails = (id: string, value: ModelDetailsDraft) => {
    const stored = savedModelsById.get(id);
    if (stored === undefined) return;
    setDetailsById((current) => {
      const next = new Map(current);
      if (modelDraftEqual(value, modelDetailsDraft(stored))) next.delete(id);
      else next.set(id, value);
      return next;
    });
  };
  const resolveConflict = (id: string, conflict: ModelDraftConflict, choice: 'local' | 'server') => {
    const index = draft.models.findIndex((row) => row.id === id);
    const stored = savedModelsById.get(id);
    if (index < 0 || stored === undefined) return;
    const retained = conflictsById.get(id)?.filter((candidate) => candidate !== conflict) ?? [];
    const nextConflicts = new Map(conflictsById);
    if (retained.length === 0) nextConflicts.delete(id); else nextConflicts.set(id, retained);
    setConflictsById(nextConflicts);
    const reaffirmRemoval = conflict.path[0] === 'remove' && choice === 'local';
    if (conflict.path[0] === 'remove') {
      const removal = navigation.removedDrafts.get(id);
      const removals = new Map(navigation.removedDrafts);
      if (reaffirmRemoval) {
        removals.set(id, { model: draft.models[index]!, index: removal?.index ?? index,
          protocol: modelProtocols[index] ?? 'inherit', wasDefault: draft.defaultModel === id || removal?.wasDefault === true });
        setDraft({ ...draft, models: draft.models.filter((row) => row.id !== id), defaultModel: draft.defaultModel === id ? '' : draft.defaultModel });
        setModelProtocols(modelProtocols.filter((_, rowIndex) => rowIndex !== index));
      } else {
        removals.delete(id);
        if (removal?.wasDefault && draft.defaultModel === '') setDraft({ ...draft, defaultModel: id });
      }
      navigation.setRemovedDrafts(removals);
    } else if (choice === 'server') {
      const form = chooseServerModelField({ fields: draft.models[index]!, protocol: modelProtocols[index] ?? 'inherit',
        enabled: availability.get(id) ?? stored.enabled !== false, details: detailsById.get(id) ?? modelDetailsDraft(stored) }, conflict);
      setDraft({ ...draft, models: draft.models.map((row) => row.id === id ? form.fields : row) });
      setModelProtocols(modelProtocols.map((protocol, rowIndex) => rowIndex === index ? form.protocol : protocol));
      const pending = new Map(availability);
      if (form.enabled === (stored.enabled !== false)) pending.delete(id); else pending.set(id, form.enabled);
      setAvailability(pending);
      changeDetails(id, form.details);
    }
    const next = [...nextConflicts].find(([modelId]) => !(modelId === id && reaffirmRemoval) && draft.models.some((row) => row.id === modelId));
    if (next !== undefined) navigation.openField({ tab: 'models', modelKey: `saved:${next[0]}`, field: 'modelConflict', detailTab: conflictTab(next[1][0]!.path) });
    else {
      navigation.focusField(reaffirmRemoval ? { tab: 'models', field: 'modelList' } : { tab: 'models', field: 'modelHeading', modelKey: `saved:${id}` });
      navigation.setErrorTab(undefined);
      setFeedback(null);
    }
  };
  const focusModelIssue = (id: string, tab: ModelDetailTab, field: string, text: string) => {
    navigation.openField({ tab: 'models', modelKey: `saved:${id}`, detailTab: tab, field: 'modelDetail', detailIssue: { field, text } });
    setFeedback({ tone: 'error', text });
  };
  const save = async () => {
    const next = draft;
    if (focusPendingRemoteEdit(navigation, next)) {
      setFeedback({ tone: 'error', text: t('st.modelEditor.finishRemoteId') });
      return;
    }
    const validation = validateProviderDraft(next, baseline);
    if (validation !== null) {
      navigation.openField(validationFocus(validation, next, baseline));
      setFeedback({ tone: 'error', text: providerIssueText({ t, locale }, validation) });
      return;
    }
    const patches = new Map<string, PatchModelRequest>();
    for (const [index, row] of next.models.entries()) {
      const previous = baseline.models.find((model) => model.id === row.id);
      const entity = savedModelsById.get(row.id);
      if (previous === undefined || entity === undefined) continue;
      const pending = detailsById.get(row.id);
      try {
        const patch = {
          ...modelPatchBody(row, previous),
          ...protocolPatchField(modelProtocols[index] ?? 'inherit', modelProtocolsBaseline.get(row.id) ?? 'inherit'),
          ...(pending === undefined ? {} : modelDetailsPatch(entity, pending, modelDetailsDraft(entity))),
        };
        const enabled = availability.get(row.id);
        if (enabled !== undefined) patch.enabled = enabled;
        if (Object.keys(patch).length > 0) patches.set(row.id, patch);
      } catch (error) {
        if (error instanceof ModelDetailsError) focusModelIssue(row.id, error.tab, error.field,
          error.field === 'promptStructure' && error.cause !== undefined ? errorText(locale, error.cause) : t(error.key));
        else focusModelIssue(row.id, 'advanced', 'settings', errorText(locale, error));
        return;
      }
    }
    if (revisions === null || hasActiveConflicts) return;
    const unlock = lock();
    if (unlock === undefined) return;
    const providerRevision = revisionFrom(revisions.provider);
    navigation.setErrorTab(undefined);
    navigation.setFocus(undefined);
    setFeedback(null);
    let normalized = next;
    let savedBaseline = baseline;
    const revisionMap = new Map(revisions.models);
    const savedProtocols = new Map(modelProtocolsBaseline);
    const committedEntities = new Map(savedModelsById);
    const pendingDetails = new Map(detailsById);
    const pendingAvailability = new Map(availability);
    const pendingRemovals = new Map(navigation.removedDrafts);
    const parkedConflicts = new Map([...conflictsById].flatMap(([id, conflicts]) => {
      const fieldConflicts = conflicts.filter(({ path }) => path[0] !== 'remove');
      return fieldConflicts.length === 0 ? [] : [[id, fieldConflicts] as const];
    }));
    let lastCreated: GetModelResponse | undefined;
    let targetModel: string | undefined;
    try {
      try {
        const prepareRecipe = recipeWritesFor({ client, meta });
        for (const [id, patch] of patches) {
          if (patch.recipe === undefined && patch.recipe_options === undefined) continue;
          try {
            patches.set(id, await prepareRecipe(committedEntities.get(id)!, patch));
          } catch (error) {
            const field = error instanceof LocalizedError && error.issue.key === 'st.modelEditor.recipeInvalidOptions' ? 'recipe_options' : 'recipe';
            focusModelIssue(id, 'recipe', field, errorText(locale, error));
            return;
          }
        }
        for (const [index, row] of next.models.entries()) {
          if (row.id !== '') continue;
          const created = await client.createModel({
            ...modelCreateBody(provider.id, row),
            ...protocolCreateField(modelProtocols[index] ?? 'inherit'),
          });
          revisionMap.set(created.id, created.revision);
          committedEntities.set(created.id, created);
          lastCreated = created;
          setSnapshot((current) => current === undefined ? current : { ...current, models: [...current.models, created] });
          savedProtocols.set(created.id, modelProtocols[index] ?? 'inherit');
          const savedRow = providerModelDraftFromCatalog(created);
          normalized = {
            ...normalized,
            defaultModel: normalized.defaultModel === row.remoteId ? created.id : normalized.defaultModel,
            models: normalized.models.map((candidate, candidateIndex) =>
              candidateIndex === index ? savedRow : candidate),
          };
          savedBaseline = { ...savedBaseline, models: [...savedBaseline.models, savedRow] };
          setDraft(normalized);
          setBaseline(savedBaseline);
          setModelProtocolsBaseline(new Map(savedProtocols));
          setRevisions({ provider: providerRevision, models: revisionMap });
        }
        for (const [id, patch] of patches) {
          targetModel = id;
          const baseRevision = revisionMap.get(id);
          if (baseRevision === undefined) throw new Error(`Missing revision for model ${id}`);
          const updated = await client.updateModel(id, { ...patch, base_revision: baseRevision });
          committedEntities.set(id, updated);
          revisionMap.set(id, updated.revision);
          pendingAvailability.delete(id);
          pendingDetails.delete(id);
          const savedRow = providerModelDraftFromCatalog(updated);
          savedProtocols.set(id, protocolChoiceFrom(updated.protocol));
          savedBaseline = { ...savedBaseline, models: savedBaseline.models.map((row) => row.id === id ? savedRow : row) };
          normalized = { ...normalized, models: normalized.models.map((row) => row.id === id ? savedRow : row) };
          setSnapshot((current) => current === undefined ? current : { ...current,
            models: current.models.map((model) => model.id === id ? updated : model) });
          queryClient.setQueryData(['model-entity', id], updated);
          setDraft(normalized);
          setBaseline(savedBaseline);
          setDetailsById(new Map(pendingDetails));
          setAvailability(new Map(pendingAvailability));
          setModelProtocolsBaseline(new Map(savedProtocols));
          setRevisions({ provider: providerRevision, models: revisionMap });
          targetModel = undefined;
        }
        for (const row of savedBaseline.models) {
          const kept = normalized.models.some((model) => model.id === row.id);
          if (kept || row.id === '') continue;
          const baseRevision = revisionMap.get(row.id);
          if (baseRevision === undefined) throw new Error(`Missing revision for model ${row.id}`);
          targetModel = row.id;
          await client.deleteModel(row.id, { baseRevision });
          revisionMap.delete(row.id);
          committedEntities.delete(row.id);
          pendingDetails.delete(row.id);
          pendingAvailability.delete(row.id);
          pendingRemovals.delete(row.id);
          parkedConflicts.delete(row.id);
          targetModel = undefined;
          setSnapshot((current) => current === undefined ? current : {
            ...current, models: current.models.filter((model) => model.id !== row.id),
          });
          savedProtocols.delete(row.id);
          savedBaseline = { ...savedBaseline, models: savedBaseline.models.filter((model) => model.id !== row.id) };
          setBaseline(savedBaseline);
          setModelProtocolsBaseline(new Map(savedProtocols));
          setRevisions({ provider: providerRevision, models: revisionMap });
        }
        const connectionPatch = providerPatchBody(normalized, savedBaseline);
        if (connectionPatch !== null) {
          const updatedProvider = await client.updateProvider(provider.id, {
            ...connectionPatch,
            base_revision: providerRevision,
          });
          acknowledgeProviderWrite(providerRevision, updatedProvider);
        }
        // The saved key is not kept in the draft: the listing never carries it,
        // and the field fetches it again through the reveal route on request.
        const saved = { ...normalized, apiKey: '', clearApiKey: false };
        setDraft(saved);
        setBaseline(saved);
        setAvailability(new Map());
        setDetailsById(new Map());
        setConflictsById(new Map());
        navigation.setRemovedDrafts(new Map());
        navigation.setRemoteEdits(new Map());
        setKeySaves((count) => count + 1);
      } catch (error) {
        const work = { pending: normalized, committed: savedBaseline, choices: modelProtocols, committedProtocols: savedProtocols,
          committedEntities, details: pendingDetails, availability: pendingAvailability, removals: pendingRemovals, parkedConflicts };
        recovery.current = work;
        setRevisions(null);
        try {
          const conflictCount = await reconcile(work);
          const text = t('st.connections.recoveryReady', { detail: errorText(locale, error) });
          setFeedback({ tone: 'error', text });
          if (conflictCount === 0 && targetModel !== undefined && normalized.models.some((row) => row.id === targetModel)) {
            const failed = patches.get(targetModel);
            const tab: ModelDetailTab = failed?.recipe !== undefined || failed?.recipe_options !== undefined ? 'recipe'
              : failed?.cognition !== undefined || failed?.steering_sources_patch !== undefined || failed?.prompt_overrides !== undefined ? 'prompts'
                : failed?.parameters !== undefined || failed?.protocol !== undefined || failed?.usage !== undefined ? 'advanced' : 'basic';
            focusModelIssue(targetModel, tab, 'settings', text);
          }
        } catch (readError) {
          setFeedback({ tone: 'error', text: t('st.connections.recoveryBlocked', { detail: errorText(locale, readError) }) });
        }
        await onSaved().catch(() => {});
        return;
      }
      try {
        await onSaved();
        if (lastCreated !== undefined) {
          navigation.focusField({ tab: 'models', field: 'modelHeading', modelKey: `saved:${lastCreated.id}` });
          setFeedback({ tone: 'success', text: t('st.modelEditor.createdContinue') });
        } else if (dialog?.hasOtherDrafts(`provider:${provider.id}`)) {
          setFeedback({ tone: 'success', text: t('st.connections.savedAdvancedDraft') });
        } else {
          setFeedback({ tone: 'success', text: t('st.providers.savedEcho', { id: provider.id }) });
          onCommitted?.();
        }
      } catch (error) {
        setFeedback({ tone: 'error', text: t('st.connections.savedRefreshFailed', { detail: errorText(locale, error) }) });
      }
    } finally {
      unlock();
    }
  };

  const retryRead = async () => {
    const work = recovery.current;
    if (work === null) return;
    const unlock = lock();
    if (unlock === undefined) return;
    try {
      await reconcile(work);
      setFeedback({ tone: 'error', text: t('st.connections.recoveryReview') });
    } catch (error) {
      setFeedback({ tone: 'error', text: t('st.connections.recoveryBlocked', { detail: errorText(locale, error) }) });
    } finally {
      unlock();
    }
  };
  const savedIds = new Set(draft.models.map((model) => model.id));
  const removedModels = baseline.models.filter((row) => !savedIds.has(row.id));

  const lastFailure = discovered.data?.items.find((group) => group.provider_id === provider.id)?.failure_reason;
  const lastTest = testResult ?? healthQuery.data?.items.find((item) => item.provider_id === provider.id);
  const needsKey = !accountBacked && !isLocalBaseUrl(savedProvider.base_url) && !savedProvider.has_api_key && savedProvider.api_key_env === undefined;
  const health = savedProvider.status === 'unconfigured' || needsKey ? 'setup'
    : (lastTest !== undefined ? !lastTest.ok : savedProvider.status === 'error' || lastFailure !== undefined) ? 'error' : 'ok';
  const accountFacts = accountMethod === undefined ? null : accountState(accountMethod, undefined);
  const checkedAgo = lastTest === undefined ? undefined : time.relativeTime(new Date(lastTest.checked_at).toISOString());
  const accountLabel = accountMethod?.label ?? provider.label ?? provider.id;
  const accountId = accountMethod?.account.state === 'known' ? accountMethod.account.id : undefined;
  const quota = accountMethod?.signed_in && accountMethod.quota.state === 'known' ? accountMethod.quota : undefined;

  const runTest = async () => {
    if (testing) return;
    setTesting(true);
    try {
      const result = await client.testProviderConnection(provider.id);
      setTestResult(result);
      queryClient.setQueryData(PROVIDER_HEALTH_QUERY_KEY, (current: ListProviderHealthResponse | undefined) => ({
        items: [...(current?.items ?? []).filter((item) => item.provider_id !== provider.id), result],
      }));
    } catch (error) {
      setTestResult(undefined);
      setFeedback({ tone: 'error', text: errorText(locale, error) });
    } finally {
      setTesting(false);
    }
  };

  const connectionStatus = (
    <>
      {health === 'error' ? (
        <div role="alert" data-connection-error className="rounded-md border border-danger/30 bg-danger/5 px-3 py-2">
          <p className="text-[12px] font-normal text-danger">
            {lastTest !== undefined ? t('st.connections.testFailedTitle') : t('st.connections.errorTitle')}
          </p>
          <p className="mt-0.5 break-words text-[12px] leading-4 text-ink-soft">
            {lastTest !== undefined
              ? (lastTest.error ?? t('st.connections.errorGeneric'))
              : (lastFailure ?? t('st.connections.errorGeneric'))}
          </p>
          <p className="mt-1 text-[12px] leading-4 text-ink-faint">{t(connectionFixKey(lastTest))}</p>
        </div>
      ) : null}
      {health !== 'setup' ? (
        <div data-connection-health-test className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <button type="button" data-connection-test-button className={`${SECONDARY_BUTTON} inline-flex items-center gap-1.5`}
            disabled={testing || saving} aria-busy={testing} onClick={() => void runTest()}>
            {testing ? <span aria-hidden className="h-3 w-3 animate-spin rounded-full border-[1.5px] border-current border-t-transparent motion-reduce:animate-none" /> : null}
            {testing ? t('st.connections.testing') : t('st.connections.test')}
          </button>
          <p data-connection-last-test={lastTest === undefined ? 'none' : lastTest.ok ? 'ok' : 'error'} aria-live="polite"
            className="min-w-0 text-[12px] leading-4 text-ink-faint">
            {testing ? t('st.connections.testingHint')
              : lastTest === undefined ? t('st.connections.neverTested')
                : <>
                  <span className={lastTest.ok ? 'text-success' : 'text-danger'}>
                    {lastTest.ok ? t('st.connections.testOk') : t('st.connections.testFailed')}
                  </span>
                  {' · '}{checkedAgo}
                  {' · '}<span className="tabular-nums">{time.formatDuration(lastTest.duration_ms)}</span>
                  {lastTest.model_id !== undefined ? <> · <span className="font-mono text-[11.5px]">{lastTest.model_id}</span></> : null}
                </>}
          </p>
        </div>
      ) : null}
      {/* How this connection authenticates. For an account that is the
          sign-in itself, so it replaces the key fields rather than sitting
          beside a form that cannot apply to it. */}
      {accountMethod !== undefined ? (
        <div className="space-y-2">
          <Hint>{t('st.connections.authImmediate')}</Hint>
          {accountId !== undefined ? <p className="text-[12px] text-ink-soft" data-connection-account>{accountId}</p> : null}
          {quota !== undefined ? <p className="text-[12px] text-ink-soft" data-connection-quota={quota.unit}>{formatQuota(quota, locale, t)}</p> : null}
          <AccountConnectionPanel method={accountMethod} onChanged={onSaved} />
        </div>
      ) : null}
    </>
  );

  return (
    <>
      <div data-provider-editor={provider.id} className="space-y-4">
        <fieldset disabled={saving || revisions === null} className="min-w-0 disabled:opacity-60">
          <ProviderFields
            draft={draft}
            disabled={saving || revisions === null}
            onChange={setDraft}
            hasStoredKey={savedProvider.has_api_key}
            baselineApiKey={baseline.apiKey}
            apiKeyEnv={savedProvider.api_key_env}
            revealKey={savedProvider.has_api_key || savedProvider.api_key_env !== undefined ? revealKey : undefined}
            initialModelId={initialModelId}
            baseline={baseline} navigation={navigation} modelsDirty={protocolDirty || availability.size > 0}
            connectionExtra={connectionStatus} savedModelsById={savedModelsById}
            detailsById={detailsById} onDetailsChange={changeDetails} modelConflicts={conflictsById} onResolveModelConflict={resolveConflict}
            renderModelToggle={(id) => {
              const model = savedModelsById.get(id);
              if (model === undefined) return null;
              const enabled = model.enabled !== false;
              return (
                <Toggle label={t('st.providers.inChat')}
                  checked={availability.get(id) ?? enabled} dataAttr="data-model-picker-toggle" dataAttrValue={id}
                  onChange={(next) => setAvailability((current) => {
                    const pending = new Map(current);
                    if (next === enabled) pending.delete(id);
                    else pending.set(id, next);
                    return pending;
                  })} />
              );
            }}
            managed={accountBacked}
            idLocked
            refreshProviderId={provider.id}
            oauthRefresh={accountMethod !== undefined || savedProvider.oauth !== undefined || savedProvider.model_source === 'oauth-catalog'}
            onRefreshed={onSaved}
            catalogModels={catalogModels}
            modelProtocols={modelProtocols}
            onModelProtocolsChange={setModelProtocols}
            advancedExtra={<>
              <SavedGenerationParametersEditor scope="provider" id={provider.id} onSaved={onSaved}
                providerWrites={providerWrites} />
              <section className="space-y-2">
                <h3 className="text-[13px] font-medium">{t('st.decision.capabilities.title')}</h3>
                <Hint>{t('st.decision.capabilities.summary')}</Hint>
                <ProviderDecisionCapabilitiesEditor provider={provider} onSaved={onSaved}
                  providerWrites={providerWrites} />
              </section>
              <ProviderConnectionExtras providerId={provider.id} onSaved={onSaved}
                providerWrites={providerWrites} />
              <section className="space-y-2 border-t border-danger/30 pt-3">
                <h3 className="text-[13px] font-medium text-danger">{t('st.providers.dangerZone')}</h3>
                <Hint>{t(accountBacked ? 'st.providers.dangerAccountDescription' : 'st.providers.dangerDescription', { count: baseline.models.length })}</Hint>
                <button type="button" data-provider-remove={provider.id} className={DANGER_GHOST_BUTTON} disabled={writeLock.busy}
                  onClick={() => setConfirming('remove')}>{t('st.danger.removeProvider')}</button>
              </section>
            </>}
          />
        </fieldset>
      </div>
      <ProviderDialogActions>
        <div className="mr-auto min-w-0 break-words"><FeedbackLine feedback={feedback} /></div>
        {revisions === null && recovery.current !== null ? (
          <button type="button" className={SECONDARY_BUTTON} disabled={writeLock.busy} onClick={() => void retryRead()}>{t('common.retry')}</button>
        ) : null}
        <button type="button" className={PRIMARY_BUTTON} data-provider-save disabled={writeLock.busy || revisions === null || !dirty || hasActiveConflicts}
          onClick={() => {
            if (writeLock.isBusy()) return;
            if (removedModels.length > 0) setConfirming('models');
            else void save();
          }}>
          {saving ? t('common.saving') : t('st.providers.save')}
        </button>
      </ProviderDialogActions>
      <ConfirmDialog open={confirming === 'models'} title={t('st.connections.removeModelsTitle', { count: removedModels.length })}
        body={t('st.connections.removeModelsBody')} consequences={removedModels.map((row) => row.displayName || row.id)}
        confirmLabel={t('st.providers.save')} busy={writeLock.busy} onCancel={() => setConfirming(null)}
        onConfirm={() => { setConfirming(null); void save(); }} />
      <ConfirmDialog
        open={confirming === 'remove'}
        title={t('st.confirm.removeTitle', { id: accountLabel ?? provider.id })}
        body={accountBacked ? t('st.providers.removeOAuthBody') : t('st.confirm.removeBody')}
        consequences={accountBacked
          ? [
              accountMethod?.auth_source?.kind === 'local_original'
                ? t('st.providers.removeOAuthOriginalC1', { id: accountLabel ?? provider.id })
                : accountFacts?.connected
                  ? t('st.providers.removeOAuthSignedInC1', { id: accountLabel ?? provider.id })
                  : t('st.confirm.removeC1', { id: provider.id }),
              t('st.providers.removeOAuthReaddC2'),
            ]
          : [t('st.confirm.removeC1', { id: provider.id }), t('st.confirm.removeC2')]}
        confirmLabel={t('st.confirm.removeAction')}
        busy={writeLock.busy}
        onConfirm={() => { setConfirming(null); void remove(); }}
        onCancel={() => { setConfirming(null); }}
      />
    </>
  );
}

export function SavedGenerationParametersEditor({
  scope, id, onSaved, keys, providerWrites,
}: {
  scope: 'model' | 'provider';
  id: string;
  onSaved?: () => Promise<void>;
  // The keys this instance owns. A parameter another section owns must not get
  // a second editor — and a second save entrance — from this one.
  keys?: readonly ParameterKey[];
  providerWrites?: ProviderWrites;
}) {
  const ownedKeys = keys ?? PARAMETER_KEYS;
  const { client } = useConnection();
  const { t, locale } = useI18n();
  const zh = locale.startsWith('zh');
  const queryClient = useQueryClient();
  const query = useQuery<GetModelResponse | GetProviderResponse>({
    queryKey: scope === 'provider' ? ['provider-entity', id] : ['generation-entity', scope, id],
    queryFn: () => scope === 'model' ? client.getModel(id) : client.getProviderEntity(id),
  });
  const entity = query.data;
  const configured = entity === undefined ? undefined : scope === 'model'
    ? (entity as { parameters?: GenerationParametersWire }).parameters
    : (entity as { defaults?: GenerationParametersWire }).defaults;
  const effective = entity !== undefined && 'effective_parameters' in entity
    ? entity.effective_parameters : undefined;
  const sources = entity !== undefined && 'parameter_sources' in entity
    ? entity.parameter_sources : undefined;
  const supportEfforts = entity !== undefined && 'support_efforts' in entity
    ? entity.support_efforts : undefined;
  const alwaysThinking = entity !== undefined && 'capabilities' in entity
    ? entity.capabilities?.includes('always_thinking') === true : false;
  const [draft, setDraft] = useState<GenerationParametersWire>({});
  const [baseline, setBaseline] = useState<GenerationParametersWire>({});
  const [revision, setRevision] = useState('');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const dirty = ownedKeys.some((key) => JSON.stringify(draft[key]) !== JSON.stringify(baseline[key]));
  useDirtyReporter(`generation:${scope}:${id}`, dirty);

  useEffect(() => {
    if (saving) return;
    if (entity === undefined || dirty || entity.revision === revision) return;
    const next = configured ?? {};
    setDraft(next);
    setBaseline(next);
    setRevision(entity.revision);
  }, [entity, configured, dirty, saving, revision]);

  const change = (key: ParameterKey, value: GenerationParametersWire[ParameterKey]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setFeedback(null);
  };
  const save = async () => {
    const patch: Record<string, unknown> = {};
    for (const key of ownedKeys) {
      if (JSON.stringify(draft[key]) !== JSON.stringify(baseline[key])) patch[key] = draft[key] ?? null;
    }
    if (Object.keys(patch).length === 0 || saving) return;
    const checked = generationParametersPatchSchema.safeParse(patch);
    if (!checked.success) {
      setFeedback({ tone: 'error', text: t('st.modelEditor.invalidField') });
      return;
    }
    const writes = providerWrites;
    const release = writes?.tryAcquire();
    if (writes !== undefined && release === undefined) return;
    setSaving(true);
    setFeedback(null);
    try {
      if (scope === 'model') {
        if (ownedKeys.includes('thinking_effort') && draft.thinking_effort === 'off' && alwaysThinking) {
          throw new Error(zh ? '该模型声明强制思考，不能选择关闭。' : 'This model requires thinking; Off is unavailable.');
        }
        await client.updateModel(id, { base_revision: revision, parameters: checked.data });
      } else {
        const baseRevision = providerWrites?.revisionFrom(revision) ?? revision;
        const updatedProvider = await client.updateProvider(id, { base_revision: baseRevision, defaults: checked.data });
        if (providerWrites === undefined) queryClient.setQueryData(['provider-entity', id], updatedProvider);
        else providerWrites.acknowledge(baseRevision, updatedProvider);
        setRevision(updatedProvider.revision);
      }
      setBaseline(draft);
      await Promise.all([
        query.refetch(),
        queryClient.invalidateQueries({ queryKey: ['models'] }),
        queryClient.invalidateQueries({ queryKey: ['providers'] }),
        queryClient.invalidateQueries({ queryKey: ['model-entity'] }),
      ]);
      await onSaved?.();
      setFeedback({ tone: 'success', text: zh ? '已保存。下一次请求生效；角色上限仍可收紧。' : 'Saved for future requests; profile limits may still reduce the budget.' });
    } catch (error) {
      setFeedback({ tone: 'error', text: errorText(locale, error) });
    } finally {
      setSaving(false);
      release?.();
    }
  };

  if (query.isError) return <FeedbackLine feedback={{ tone: 'error', text: errorText(locale, query.error) }} />;
  if (entity === undefined || revision === '') return <Hint>{zh ? '正在读取参数…' : 'Loading parameters…'}</Hint>;
  return (
    <div className="space-y-3 rounded-lg border border-hairline bg-panel/50 p-3" data-generation-editor={`${scope}:${id}`}>
      <p className="text-[11px] font-normal text-ink-soft">
        {scope === 'provider' ? t('st.providers.generationDefaults') : (zh ? '此模型的请求参数' : 'Model request parameters')}
      </p>
      {scope === 'provider' ? <Hint>{t('st.providers.sectionSaveHint')}</Hint> : null}
      <GenerationParameterFields scope={scope} id={id} ownedKeys={ownedKeys} draft={draft} effective={effective}
        sources={sources} supportEfforts={supportEfforts} alwaysThinking={alwaysThinking} saving={saving} change={change} />
      <div className="flex items-center gap-2">
        <button type="button" className={PRIMARY_BUTTON} disabled={!dirty || saving || providerWrites?.busy === true} onClick={() => void save()}>{saving ? (zh ? '保存中…' : 'Saving…') : (zh ? '保存参数' : 'Save parameters')}</button>
        {dirty ? <button type="button" className={SECONDARY_BUTTON} disabled={saving} onClick={() => { setDraft(baseline); setFeedback(null); }}>{zh ? '放弃修改' : 'Discard changes'}</button> : null}
      </div>
      <FeedbackLine feedback={feedback} />
    </div>
  );
}

// ---- new-provider template wizard ----

export function NewProviderWizard({
  onSaved,
  onAccountChanged,
  onImported,
  initialMethod = 'api',
  initialCatalog,
  initialDecisionPreset,
  configuredIds,
}: {
  onSaved: () => Promise<void>;
  /** An account sign-in completed inside the picker. */
  onAccountChanged?: () => Promise<void> | void;
  /** A directory import wrote a connection. Refresh the list; leave this form open. */
  onImported?: () => Promise<void> | void;
  initialMethod?: 'api' | 'account';
  initialCatalog?: { item: CatalogProviderItem; apiKey: string };
  /** When set, open directly on the standalone decision service form. */
  initialDecisionPreset?: DecisionConnectionPreset['id'];
  /** Ids already on the list, so a directory pick can say it updates one. */
  configuredIds?: ReadonlySet<string>;
}) {
  const { t, locale } = useI18n();
  const { client } = useConnection();
  const blank = useMemo(blankProviderDraft, []);
  const writeLock = useProviderWriteLock();
  const navigation = useProviderFieldNavigation('connection');
  const [selectingModels, setSelectingModels] = useState(false);
  const startForm = () => {
    navigation.setTab('connection');
    navigation.setErrorTab(undefined);
    setSelectingModels(false);
    setDefaultTouched(false);
    setStep('form');
  };
  const [defaultTouched, setDefaultTouched] = useState(false);
  const [discardTemplate, setDiscardTemplate] = useState(false);
  const [catalog, setCatalog] = useState(initialCatalog?.item);
  const initialDraft = initialCatalog === undefined ? blank : catalogDraft(initialCatalog.item, initialCatalog.apiKey);
  const [step, setStep] = useState<'template' | 'form' | 'decision'>(initialDecisionPreset !== undefined ? 'decision' : initialCatalog === undefined ? 'template' : 'form');
  const [decisionPreset, setDecisionPreset] = useState<DecisionConnectionPreset['id']>(initialDecisionPreset ?? 'openai_decisions');
  const [draft, setDraft] = useState(initialDraft);
  const [modelProtocols, setModelProtocols] = useState<readonly ModelProtocolChoice[]>(() =>
    alignProtocolChoices(undefined, blank.models.length));
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [fieldIssue, setFieldIssue] = useState<ConnectionFieldIssue | null>(null);

  const [templateBaseline, setTemplateBaseline] = useState({ ...initialDraft, apiKey: '' });
  const dirty = step === 'form' && (isProviderDraftDirty(draft, templateBaseline) || navigation.remoteEdits.size > 0
    || modelProtocols.some((choice) => choice !== 'inherit'));
  useDirtyReporter('new-provider', dirty);

  // An edit to the flagged field clears its error; the next create re-checks.
  const editDraft = (next: ProviderDraft) => {
    if ((fieldIssue?.field === 'id' && next.id !== draft.id)
      || (fieldIssue?.field === 'baseUrl' && next.baseUrl !== draft.baseUrl)) setFieldIssue(null);
    navigation.setErrorTab(undefined);
    setDraft(next);
  };

  function catalogDraft(item: CatalogProviderItem, apiKey: string): ProviderDraft {
    return { ...blank, type: item.wire_type ?? blank.type, id: configuredIds?.has(item.id) ? '' : item.id,
      baseUrl: item.base_url ?? '', apiKey, models: [] };
  }

  const [preset, setPreset] = useState<ProviderPreset | null>(null);
  const prepareCatalog = (item: CatalogProviderItem) => {
    const next = catalogDraft(item, '');
    setCatalog(item);
    setPreset(null);
    setDraft(next);
    setTemplateBaseline(next);
    setModelProtocols([]);
    setFeedback(null);
    setFieldIssue(null);
    startForm();
  };
  const chooseTemplate = (picked: ProviderPreset | null, protocol?: ProviderDraft['type']) => {
    const nextDraft = { ...draftForPreset(picked, protocol), models: [] };
    setCatalog(undefined);
    setPreset(picked);
    setDraft(nextDraft);
    setTemplateBaseline(nextDraft);
    setModelProtocols(alignProtocolChoices(undefined, nextDraft.models.length));
    setFeedback(null);
    setFieldIssue(null);
    startForm();
  };

  const chooseDecision = (presetId: DecisionConnectionPreset['id']) => {
    setDecisionPreset(presetId);
    setFeedback(null);
    setFieldIssue(null);
    setStep('decision');
  };

  const checkConnection = () => {
    const { id, baseUrl, type, apiKey, clearApiKey } = draft;
    const connection = { ...blank, id, baseUrl, type, apiKey, clearApiKey };
    const issue = connectionFieldIssue(connection, { requireBaseUrl: baseUrlRequired(type) });
    setFieldIssue(issue);
    const validation = issue?.issue ?? validateNewProviderDraft(connection);
    if (validation === null) return true;
    navigation.openField(validationFocus(validation, draft));
    setFeedback(issue === null ? { tone: 'error', text: providerIssueText({ t, locale }, validation) } : null);
    return false;
  };

  const next = () => {
    if (!checkConnection()) return;
    setFeedback(null);
    navigation.setErrorTab(undefined);
    navigation.focusField({ tab: 'models', field: 'modelList' });
    setSelectingModels(true);
  };

  const save = async () => {
    if (writeLock.isBusy() || !checkConnection()) return;
    if (focusPendingRemoteEdit(navigation, draft)) {
      setFeedback({ tone: 'error', text: t('st.modelEditor.finishRemoteId') });
      return;
    }
    const normalized = defaultTouched ? draft : { ...draft, defaultModel: draft.models[0]?.remoteId ?? '' };
    const validation = validateNewProviderDraft(normalized);
    if (validation !== null) {
      navigation.openField(validationFocus(validation, draft));
      setFeedback({ tone: 'error', text: providerIssueText({ t, locale }, validation) });
      return;
    }
    const unlock = writeLock.tryAcquire();
    if (unlock === undefined) return;
    navigation.setErrorTab(undefined);
    setSaving(true);
    setFeedback(null);
    try {
      const created = await client.createProvider(withModelProtocols(providerCreateBody(normalized), modelProtocols));
      setDraft(blank);
      setTemplateBaseline(blank);
      setModelProtocols(alignProtocolChoices(undefined, blank.models.length));
      setStep('template');
      try {
        await onSaved();
        setFeedback({ tone: 'success', text: t('st.providers.createdEcho', { id: created.id }) });
      } catch (error) {
        setFeedback({ tone: 'error', text: t('st.connections.savedRefreshFailed', { detail: errorText(locale, error) }) });
      }
    } catch (error) {
      setFeedback({ tone: 'error', text: errorText(locale, error) });
    } finally {
      setSaving(false);
      unlock();
    }
  };

  const backToTemplates = () => {
    setCatalog(undefined);
    setDraft(blank);
    setTemplateBaseline(blank);
    setModelProtocols(alignProtocolChoices(undefined, blank.models.length));
    setFeedback(null);
    setFieldIssue(null);
    setDiscardTemplate(false);
    navigation.setRemoteEdits(new Map());
    setStep('template');
  };

  if (step === 'template') {
    return (
      <div className="space-y-3">
        <ConnectionMethodPicker initialMethod={initialMethod}
          onPickApi={chooseTemplate}
          onPickDecision={chooseDecision}
          onAccountChanged={onAccountChanged ?? onSaved}
          onImported={onImported}
          onPrepareCatalog={prepareCatalog}
          configuredIds={configuredIds ?? new Set<string>()} />
        <FeedbackLine feedback={feedback} />
        <ProviderDialogActions />
      </div>
    );
  }

  if (step === 'decision') {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <button
            type="button"
            onClick={() => {
              setFeedback(null);
              setStep('template');
            }}
            className="-ml-1 inline-flex h-7 items-center gap-1 rounded-md px-1 text-[12px] font-normal text-ink-soft transition-colors hover:text-ink"
          >
            <Icon name="arrowLeft" size={12} />
            {t('st.wizard.back')}
          </button>
        </div>
        <NewDecisionConnection
          key={decisionPreset}
          initialPreset={decisionPreset}
          configuredIds={configuredIds ?? new Set<string>()}
          onCancel={() => { setStep('template'); }}
          onCreated={onSaved}
        />
        <ProviderDialogActions />
      </div>
    );
  }

  const presetHelp = (
    <>
      {preset?.keyOptional === true ? <Hint>{t('st.presets.localHint')}</Hint> : null}
      {/* Rule 16: where a key comes from, said next to the fields that hold it.
          Only presets with a console Kiki is sure of name it. */}
      {preset?.consoleUrl !== undefined ? (
        <p data-preset-key-console className="max-w-[62ch] text-[12px] leading-snug text-ink-faint">
          {t('st.presets.keyConsole', { url: preset.consoleUrl.replace(/^https?:\/\//, '') })}{' '}
          <a href={preset.consoleUrl} target="_blank" rel="noreferrer"
            className="inline-flex items-center gap-0.5 text-accent-ink hover:underline focus-visible:outline-2 focus-visible:outline-selected-ink">
            <Icon name="external" size={12} />{preset.label}
          </a>
        </p>
      ) : null}
    </>
  );

  const readyToCreate = selectingModels && navigation.tab !== 'connection';
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <button
          type="button"
          disabled={saving}
          onClick={() => { if (dirty) setDiscardTemplate(true); else backToTemplates(); }}
          className="-ml-1 inline-flex h-7 items-center gap-1 rounded-md px-1 text-[12px] font-normal text-ink-soft transition-colors hover:text-ink"
        >
          <Icon name="arrowLeft" size={12} />
          {t('st.wizard.back')}
        </button>
        <span className="text-[12px] text-ink-faint">
          {preset === null ? protocolLabel(draft.type) : `${preset.label} · ${protocolLabel(preset.type)}`}
        </span>
      </div>
      <fieldset disabled={saving} className="min-w-0 disabled:opacity-60">
        <ProviderFields draft={draft} onChange={editDraft} hasStoredKey={false} fieldIssue={fieldIssue}
          baseline={templateBaseline} navigation={navigation} modelsDirty={modelProtocols.some((choice) => choice !== 'inherit')}
          connectionExtra={presetHelp} onDefaultTouched={() => setDefaultTouched(true)}
          catalogModels={catalog?.models.map((model) => ({ ...directoryCatalogChoice(model), discovery: { remote_id: model.id } }))}
          modelProtocols={modelProtocols} onModelProtocolsChange={setModelProtocols} />
      </fieldset>
      <ProviderDialogActions>
        <div className="mr-auto min-w-0 break-words"><FeedbackLine feedback={feedback} /></div>
        <button type="button" className={PRIMARY_BUTTON} disabled={saving} onClick={() => { if (readyToCreate) void save(); else next(); }}>
          {saving ? t('st.providers.creating') : readyToCreate ? t('st.providers.create') : t('st.providers.nextModels')}
        </button>
      </ProviderDialogActions>
      <ConfirmDialog open={discardTemplate} title={t('st.dirty.leaveTitle')} body={t('st.dirty.leaveBody')}
        cancelLabel={t('st.dirty.stay')} confirmLabel={t('st.dirty.leaveConfirm')}
        onConfirm={backToTemplates} onCancel={() => setDiscardTemplate(false)} />
    </div>
  );
}
