import { useEffect, useId, useState } from 'react';
import type { ModelCatalogItem } from '@kiki/protocol';
import { sortThinkingEffortsForDisplay } from '@kiki/session-core/settings';
import { useI18n } from '../../i18n';
import { INPUT, PRIMARY_BUTTON } from '../ui';
import { FORM_LABEL } from './SettingsPrimitives';
import { effortLabel } from './profileEditor/profileDraft';

export interface ModelBatchChanges {
  contextWindow?: number;
  thinkingEffort?: string;
}

export interface ModelBatchResult {
  id: string;
  label: string;
  error?: string;
}

export function ModelBatchEditPanel({ models, saving, onSubmit }: {
  models: readonly ModelCatalogItem[];
  saving: boolean;
  onSubmit: (changes: ModelBatchChanges) => Promise<readonly ModelBatchResult[]>;
}) {
  const { t } = useI18n();
  const contextHint = useId();
  const effortHint = useId();
  const [context, setContext] = useState('');
  const [effort, setEffort] = useState('');
  const [results, setResults] = useState<readonly ModelBatchResult[]>([]);
  useEffect(() => {
    if (models.length === 0) {
      setContext('');
      setEffort('');
    }
  }, [models.length]);
  const commonEfforts = sortThinkingEffortsForDisplay([...new Set(models[0]?.support_efforts)]
    .filter((level) => models.every((model) => model.support_efforts?.includes(level))));
  const contextText = context.trim();
  const tokens = Number(contextText);
  const invalidContext = contextText !== '' && (!/^\d+$/.test(contextText) || !Number.isSafeInteger(tokens) || tokens < 1);
  const invalidEffort = effort !== '' && !commonEfforts.includes(effort);
  const failed = results.filter(({ error }) => error !== undefined).length;

  const submit = async () => {
    setResults([]);
    setResults(await onSubmit({
      contextWindow: contextText === '' ? undefined : tokens,
      thinkingEffort: effort === '' ? undefined : effort,
    }));
    setContext('');
    setEffort('');
  };

  return (
    <div className="space-y-3" data-model-batch-edit>
      {models.length > 0 ? (
        <fieldset disabled={saving} className="space-y-3">
          <legend className="text-[13px] font-medium text-ink">{t('st.modelBatch.selected', { count: models.length })}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={FORM_LABEL}>
                {t('st.modelBatch.context')}
                <input
                  className={`${INPUT} touch-input:min-h-11`}
                  inputMode="numeric"
                  placeholder={t('st.modelBatch.unchanged')}
                  value={context}
                  aria-invalid={invalidContext || undefined}
                  aria-describedby={invalidContext ? contextHint : undefined}
                  onChange={(event) => setContext(event.target.value)}
                />
              </label>
              {invalidContext ? <p id={contextHint} className="mt-1 text-[12px] text-danger">{t('st.modelBatch.contextInvalid')}</p> : null}
            </div>
            <div>
              <label className={FORM_LABEL}>
                {t('st.modelBatch.effort')}
                <select
                  className={`${INPUT} touch-input:min-h-11`}
                  value={effort}
                  disabled={commonEfforts.length === 0 && !invalidEffort}
                  aria-invalid={invalidEffort || undefined}
                  aria-describedby={invalidEffort || commonEfforts.length === 0 ? effortHint : undefined}
                  onChange={(event) => setEffort(event.target.value)}
                >
                  <option value="">{t('st.modelBatch.unchanged')}</option>
                  {invalidEffort ? <option value={effort} disabled>{effortLabel(effort, t)}</option> : null}
                  {commonEfforts.map((level) => <option key={level} value={level}>{effortLabel(level, t)}</option>)}
                </select>
              </label>
              {invalidEffort || commonEfforts.length === 0 ? (
                <p id={effortHint} className={`mt-1 text-[12px] ${invalidEffort ? 'text-danger' : 'text-ink-faint'}`}>
                  {t(invalidEffort ? 'st.modelBatch.effortInvalid' : 'st.modelBatch.noCommonEffort')}
                </p>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            className={`${PRIMARY_BUTTON} touch-input:min-h-11`}
            disabled={invalidContext || invalidEffort || (contextText === '' && effort === '')}
            onClick={() => void submit()}
          >
            {t(saving ? 'common.saving' : 'st.modelBatch.save')}
          </button>
        </fieldset>
      ) : null}
      <p role="status" className={results.length > 0 || saving ? 'text-[13px] text-ink' : 'sr-only'}>
        {saving ? t('common.saving') : results.length > 0 ? t('st.modelBatch.summary', { saved: results.length - failed, failed }) : null}
      </p>
      {results.length > 0 ? (
        <ul className="max-h-48 space-y-1 overflow-y-auto text-[13px]" aria-label={t('st.modelBatch.results')}>
          {results.map(({ id, label, error }) => (
            <li key={id} className="flex flex-wrap items-baseline gap-x-2 [overflow-wrap:anywhere]">
              <span className="text-ink">{label === id ? id : `${label} (${id})`}</span>
              <span className={error === undefined ? 'text-ink-soft' : 'text-danger'}>
                {error === undefined ? t('st.modelBatch.saved') : t('st.modelBatch.failed', { reason: error })}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
