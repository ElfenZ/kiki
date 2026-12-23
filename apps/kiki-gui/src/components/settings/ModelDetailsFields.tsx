import { useLayoutEffect, useState } from 'react';
import type { I18nKey } from '@kiki/session-core/i18n';
import type { ModelEntity, ModelSwitchMode } from '@kiki/protocol';
import { sortThinkingEffortsForDisplay, type ProviderModelDraft } from '@kiki/session-core/settings';
import { useI18n } from '../../i18n';
import { AdvancedDisclosure } from '../ProviderFormControls';
import { CompactPointField } from './CompactPointField';
import { CompactPointTrack, useModelCompactionTrack } from './ContextWindowSettings';
import { GenerationParameterFields } from './GenerationParameterFields';
import { MainUsagePolicyFields, type SharedUsageEdit, type UsagePolicyView } from './MainUsagePolicyFields';
import { ModelEditScopeSwitch } from './ModelEditScopeSwitch';
import { ModelEngineFields, type EngineField } from './ModelEngineFields';
import { ModelPromptBodies } from './ModelPromptBodies';
import { ModelRecipeField } from './ModelRecipeField';
import { ModelSteerSources } from './ModelSteerSources';
import { QuestionGuardFields } from './QuestionGuardFields';
import { RecipeOptionsField } from './RecipeOptionsField';
import { FORM_LABEL, SettingsSelect } from './SettingsPrimitives';
import { USAGE_POLICY_FIELDS, USAGE_POSITIONS, usageBranchDraft, usageEffectiveFor, usageSourceFor, type UsagePolicyField, type UsagePosition } from './mainUsagePolicyDraft';
import { activeModelRecipe, changeRecipeBinding, editBodySlot, modelDraftEqual, recipeBindingDraft, type ModelDetailsDraft } from './modelDetailsDraft';
import { PROMPT_POSITIONS, type EditScope } from './modelEditScope';
import { steerScopeFor } from './modelSteerSourceDraft';
import { clearGuardNumber, guardEffective, guardInherited, setGuardNumber } from './questionGuardDraft';
import type { useConnection } from '../../state/connection';

type Config = Awaited<ReturnType<ReturnType<typeof useConnection>['client']['getConfig']>>;

type DetailProps = {
  entity: ModelEntity;
  details: ModelDetailsDraft;
  onDetailsChange: (details: ModelDetailsDraft) => void;
  issue?: { field: string; text: string };
  disabled?: boolean;
};

const MODEL_ISSUE_KEYS: Readonly<Record<string, I18nKey>> = {
  'model.remote_id_missing': 'st.models.issue.remoteIdMissing',
  'model.provider_missing': 'st.models.issue.providerMissing',
  'model.endpoint_missing': 'st.models.issue.endpointMissing',
  'model.max_context_size_missing': 'st.models.issue.contextMissing',
  'model.protocol_unresolved': 'st.models.issue.protocolUnresolved',
  'model.request_identity_invalid': 'st.models.issue.requestIdentityInvalid',
  'model.override_routing_rejected': 'st.models.issue.overrideRouting',
  'recipe-selected': 'st.models.issue.recipeSelected',
  'recipe-unavailable': 'st.models.issue.recipeUnavailable',
};

export function ModelIssueNotice({ issues }: { issues: ModelEntity['issues'] }) {
  const { t } = useI18n();
  const shown = issues.filter((issue) => issue.code !== 'recipe-selected');
  return shown.length === 0 ? null : (
    <ul role="status" data-model-issues className="space-y-0.5 rounded-md bg-amber-card px-3 py-2 text-xs leading-5 text-amber-ink">
      {shown.map((issue) => {
        const key = MODEL_ISSUE_KEYS[issue.code];
        const text = key === undefined ? `${issue.path}: ${issue.message}`
          : issue.code === 'model.override_routing_rejected' ? t(key, { fields: issue.message }) : t(key);
        return <li key={`${issue.code}:${issue.path}:${issue.message}`} data-model-issue={issue.code}>{text}</li>;
      })}
    </ul>
  );
}

export function ModelDetailIssue({ issue }: { issue?: { field: string; text: string } }) {
  return issue === undefined ? null : (
    <p data-model-detail-error data-field={issue.field} tabIndex={-1} role="alert"
      className="mb-2 rounded-md border border-danger/30 px-2.5 py-2 text-xs text-danger">{issue.text}</p>
  );
}

export function ModelPromptDetail({ entity, details, onDetailsChange, issue, disabled }: DetailProps) {
  const { t } = useI18n();
  const [scope, setScope] = useState<EditScope>('shared');
  const [issueGroup, issueScope] = issue?.field.split(':') ?? [];
  useLayoutEffect(() => {
    if (issueGroup === 'steer' && issueScope !== undefined) setScope(issueScope === 'common' ? 'shared' : issueScope as EditScope);
  }, [issueGroup, issueScope]);
  const prefix = `${scope}:`;
  const bodyDraft = Object.fromEntries(Object.entries(details.bodySaves).filter(([key]) => key.startsWith(prefix))
    .map(([key, text]) => [key.slice(prefix.length), text]));
  const cognition = details.engine.cognition.value;
  const overrides = details.engine.promptOverrides.value;
  const customized = new Set<EditScope>(PROMPT_POSITIONS.filter((position) =>
    cognition[position].mode !== 'same' || overrides[position].mode !== 'same'));
  const selection = scope === 'shared' || cognition[scope].mode === 'same' ? 'common' : cognition[scope].mode;
  const engineIssue = issue?.field === 'cognition' || issue?.field === 'promptOverrides' ? { field: issue.field as EngineField, text: issue.text } : null;
  return (
    <div className="min-w-0 space-y-3">
      <ModelEditScopeSwitch scope={scope} customized={customized} onScopeChange={setScope} />
      {entity.recipe !== 'off' && entity.issues.some((item) => item.code === 'recipe-selected') ? (
        <p className="text-xs text-selected-ink" data-prompts-recipe-note>{t('st.models.issue.recipeSelected')}</p>
      ) : null}
      <ModelPromptBodies modelId={entity.id} bodies={entity.cognition_bodies} scope={scope} branchSelection={selection}
        draft={bodyDraft} onDraftChange={(slot, text) => onDetailsChange(editBodySlot(entity, details, scope, slot, text))} disabled={disabled} />
      <AdvancedDisclosure id={`model-steer-${entity.id}`} label={t('st.steerSource.disclosure')} summary={t('st.steerSource.summary')}
        forceOpen={issueGroup === 'steer'}>
        <ModelSteerSources bodies={entity.cognition_bodies} scope={scope} draft={details.steerSources} branchOff={selection === 'off'}
          identityInheritsShared={scope !== 'shared' && selection === 'common'} disabled={disabled}
          onDraftChange={(source, value) => {
            const branch = steerScopeFor(scope);
            onDetailsChange({ ...details, steerSources: { ...details.steerSources, [branch]: { ...details.steerSources[branch], [source]: value } } });
          }} />
      </AdvancedDisclosure>
      <AdvancedDisclosure id={`model-prompt-structure-${entity.id}`} label={t('st.modelEditor.group.promptStructure')}
        forceOpen={engineIssue !== null || issue?.field === 'promptStructure'}>
        <ModelEngineFields part="prompts" modelId={entity.id} value={details.engine} issue={engineIssue}
          onChange={(engine) => onDetailsChange({ ...details, engine })} disabled={disabled} />
      </AdvancedDisclosure>
    </div>
  );
}

export function ModelRecipeDetail({ entity, details, onDetailsChange, onAuthorDirtyChange, disabled, name }: DetailProps & {
  onAuthorDirtyChange: (dirty: boolean) => void;
  name: string;
}) {
  const { t } = useI18n();
  const baseline = recipeBindingDraft(entity);
  const pending = !modelDraftEqual(details.recipe, baseline);
  const applied = activeModelRecipe(entity.recipe);
  const selected = activeModelRecipe(details.recipe.reference);
  const binding = selected !== undefined && selected === applied ? entity.recipe_model_binding : undefined;
  return (
    <div className="min-w-0 space-y-3">
      {entity.recipe !== 'off' && entity.issues.some((item) => item.code === 'recipe-selected') ? (
        <p className="rounded-md bg-selected-ink/[0.07] px-3 py-2 text-xs leading-5 text-selected-ink" data-model-recipe-issue>{t('st.models.issue.recipeSelected')}</p>
      ) : null}
      <ModelRecipeField modelId={entity.id} modelName={name} appliedId={applied}
        appliedRevision={applied === undefined ? undefined : entity.recipe_model_binding?.revision} draftId={selected ?? null}
        onCommitRecipe={async (recipe) => {
          onDetailsChange({ ...details, recipe: (recipe ?? undefined) === applied ? baseline : changeRecipeBinding(details.recipe, recipe) });
        }} onDraftChange={onAuthorDirtyChange} disabled={disabled} />
      {pending ? <p data-model-recipe-pending role="status" className="text-xs text-accent-ink">{t('st.modelEditor.recipePending')}</p> : null}
      <RecipeOptionsField key={selected} recipe={selected} values={details.recipe.options} deferred
        savedValues={selected === applied ? baseline.options : undefined}
        options={binding?.options} effectiveValues={binding?.option_values} disabled={disabled}
        onChange={(options) => onDetailsChange({ ...details, recipe: { ...details.recipe, options: Object.keys(options).length === 0 ? undefined : options } })} />
    </div>
  );
}

export function ModelUsageDetail({ entity, details, onDetailsChange, issue, disabled, model, onModelChange, config }: DetailProps & {
  model: ProviderModelDraft;
  onModelChange: (patch: Partial<ProviderModelDraft>) => void;
  config: Config | undefined;
}) {
  const { t } = useI18n();
  const compaction = useModelCompactionTrack({
    windowTokens: model.maxContextSize,
    inputTokens: model.maxInputSize,
    contextBudget: /^\d+$/.test(details.engine.contextBudget.trim()) ? Number(details.engine.contextBudget) : undefined,
    overrides: details.engine.overrides,
    autoCompact: model.autoCompact,
    loopControl: config?.loop_control,
  });
  const [, position, field] = issue?.field.split(':') ?? [];
  const usageIssue = issue?.field.startsWith('usage:') ? { position: position as UsagePosition, field: field as UsagePolicyField } : null;
  const view = usagePolicyView(entity, details.usage, !modelDraftEqual(details.usage, Object.fromEntries(USAGE_POSITIONS.map((position) => [position, usageBranchDraft(entity, position)]))), usageIssue,
    model.autoCompact, details.engine.contextBudget, details.generation);
  const applyShared = (edit: SharedUsageEdit) => {
    const { auto_compact, context_budget, thinking_effort, service_tier, max_completion_tokens } = edit;
    if (auto_compact !== undefined) onModelChange({ autoCompact: auto_compact === '' ? undefined : Number(auto_compact) });
    else onDetailsChange({
      ...details,
      engine: context_budget === undefined ? details.engine : { ...details.engine, contextBudget: context_budget },
      generation: {
        ...details.generation,
        ...(thinking_effort === undefined ? {} : { thinking_effort: thinking_effort || undefined }),
        ...(service_tier === undefined ? {} : { service_tier: (service_tier || undefined) as typeof details.generation.service_tier }),
        ...(max_completion_tokens === undefined ? {} : { max_completion_tokens: max_completion_tokens === '' ? undefined : Number(max_completion_tokens) }),
      },
    });
  };
  return (
    <>
      <MainUsagePolicyFields modelId={entity.id} view={view} efforts={sortThinkingEffortsForDisplay(model.supportEfforts)}
        onSharedChange={applyShared} onChange={(usage) => onDetailsChange({ ...details, usage })} disabled={disabled}
        sharedIssue={issue?.field === 'contextBudget' ? { field: 'context_budget', text: issue.text } : null}
        compactionTrack={<CompactPointTrack label={t('st.compact.trackLabel')} dataAttribute={`model:${entity.id}`}
          usable={compaction.usable} bounds={compaction.bounds} reserved={compaction.reserved} value={compaction.trackValue}
          title={compaction.trackTitle} reason={compaction.trackReason} pinned={compaction.overridden}
          onChange={(autoCompact) => { if (!disabled) onModelChange({ autoCompact }); }} />}
        compactionControl={<CompactPointField dataAttribute={`model:${entity.id}`} labelClassName="sr-only" label={t('st.compact.pointLabel')}
          value={model.autoCompact} onChange={(autoCompact) => onModelChange({ autoCompact })} disabled={disabled}
          windowTokens={compaction.usable} placeholder={compaction.inheritedLabel} presets={compaction.presets}
          presetsLabel={compaction.presetsLabel} hint={compaction.hint === t('st.compact.pointHint') ? undefined : compaction.hint} />} />
      <div className="space-y-1.5" data-model-context-strategy={entity.id}>
        <label htmlFor={`model-context-strategy-${entity.id}`} className={FORM_LABEL}>{t('context.strategy.title')}</label>
        <SettingsSelect<'inherit' | 'auto' | 'summarize' | 'fresh'> id={`model-context-strategy-${entity.id}`} variant="form"
          ariaLabel={t('st.models.contextStrategyAria', { model: entity.id })} dataAttr="data-model-context-strategy-select"
          value={model.contextStrategy ?? 'inherit'} disabled={disabled} choices={[
            { value: 'inherit', label: t('context.strategy.reset') },
            ...(['auto', 'summarize', 'fresh'] as const).map((value) => ({ value, label: t(`context.strategy.option.${value}`), hint: t(`context.strategy.hint.${value}`) })),
          ]} onChange={(value) => onModelChange({ contextStrategy: value === 'inherit' ? undefined : value })} />
      </div>
      <div className="space-y-1.5" data-model-switch-mode={entity.id}>
        <label htmlFor={`model-switch-mode-${entity.id}`} className={FORM_LABEL}>{t('st.models.switchModeTitle')}</label>
        <SettingsSelect<'inherit' | ModelSwitchMode> id={`model-switch-mode-${entity.id}`} variant="form"
          ariaLabel={t('st.models.switchModeAria', { model: entity.id })} dataAttr="data-model-switch-mode-select"
          value={model.switchMode ?? 'inherit'} disabled={disabled} choices={[
            { value: 'inherit', label: t('st.models.switchModeInherit') },
            ...(['direct', 'compact', 'fresh'] as const).map((value) => ({ value, label: t(`st.modelSwitch.mode.${value}`) })),
          ]} onChange={(value) => onModelChange({ switchMode: value === 'inherit' ? undefined : value })} />
        <p className="text-[11.5px] leading-snug text-ink-faint">{t('st.models.switchModeHint')}</p>
      </div>
    </>
  );
}

export function ModelAdvancedDetail({ entity, details, onDetailsChange, issue, disabled, globalGuard, hideSizes }: DetailProps & {
  globalGuard: NonNullable<Config['interaction']>['askUserQuestionGuard'] | undefined;
  hideSizes?: boolean;
}) {
  const { t } = useI18n();
  const { behavior, engine, generation } = details;
  return (
    <>
      <AdvancedDisclosure id={`model-sampling-${entity.id}`} label={t('st.modelEditor.group.sampling')}
        forceOpen={issue?.field.startsWith('generation:')}>
        <div className="space-y-2" data-generation-editor={`model:${entity.id}`}>
          <GenerationParameterFields scope="model" id={entity.id} ownedKeys={['temperature', 'top_p']} draft={generation}
            effective={entity.effective_parameters} sources={entity.parameter_sources} saving={disabled ?? false}
            invalidKey={issue?.field === 'generation:top_p' ? 'top_p' : issue?.field === 'generation:temperature' ? 'temperature' : undefined}
            change={(name, value) => onDetailsChange({ ...details, generation: { ...generation, [name]: value } })} />
        </div>
      </AdvancedDisclosure>
      <AdvancedDisclosure id={`model-engine-${entity.id}`} label={t('st.modelEditor.group.engine')}
        forceOpen={issue !== undefined && issue.field in engine && issue.field !== 'contextBudget'}>
        <ModelEngineFields modelId={entity.id} value={engine} issue={issue !== undefined && issue.field in engine
          ? { field: issue.field as EngineField, text: issue.text } : null} hideSizes={hideSizes} disabled={disabled}
          onChange={(engine) => onDetailsChange({ ...details, engine })} />
      </AdvancedDisclosure>
      <AdvancedDisclosure id={`model-guard-${entity.id}`} label={t('st.modelEditor.group.questionGuard')}
        forceOpen={issue?.field.startsWith('guard:')}>
        <div data-model-behavior={entity.id}>
          <QuestionGuardFields scope="model" draft={behavior} enabled={guardEffective(globalGuard, behavior).enabled} disabled={disabled}
            inherited={(field) => guardInherited(field, globalGuard, behavior)}
            onEnabledChange={(enabled) => onDetailsChange({ ...details, behavior: { ...behavior, enabled } })}
            onNumberCommit={(field, text) => onDetailsChange({ ...details, behavior: setGuardNumber(behavior, field, text) })}
            onNumberClear={(field) => onDetailsChange({ ...details, behavior: clearGuardNumber(behavior, field) })} />
        </div>
      </AdvancedDisclosure>
    </>
  );
}

export function usagePolicyView(
  entity: ModelEntity, draft: ModelDetailsDraft['usage'], dirty: boolean, issue: UsagePolicyView['issue'],
  autoCompact: number | undefined, contextBudget: string, generation: ModelDetailsDraft['generation'],
): UsagePolicyView {
  const shared: Record<UsagePolicyField, string> = {
    thinking_effort: generation.thinking_effort ?? '',
    service_tier: generation.service_tier === undefined ? entity.service_tier ?? '' : typeof generation.service_tier === 'string' ? generation.service_tier : '',
    auto_compact: String(autoCompact ?? ''),
    context_budget: contextBudget,
    max_completion_tokens: String(generation.max_completion_tokens ?? ''),
  };
  const resolved = Object.fromEntries(USAGE_POSITIONS.map((position) => {
    const table = usageEffectiveFor(entity, position) ?? {};
    return [position, Object.fromEntries(USAGE_POLICY_FIELDS.map((field) => {
      const raw = table[field];
      return [field, { value: raw === undefined || typeof raw === 'object' ? '' : String(raw), source: usageSourceFor(entity, position, field) }];
    }))];
  })) as UsagePolicyView['resolved'];
  return { draft, shared, resolved, issue, dirty };
}
