import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { RecipeOption, RecipeOptionValues } from '@kiki/protocol';
import { errorText } from '@kiki/session-core/i18n';
import { useI18n } from '../../i18n';
import { recipeDiagnosticText } from '../../lib/recipes';
import { useConnection } from '../../state/connection';
import { FeedbackLine, Toggle, type Feedback } from '../controls';
import { SettingField, SettingsBox } from './fields';

export function RecipeOptionsField({ recipe, sourceFile, values, savedValues, options, effectiveValues, deferred = false, disabled = false, onChange }: {
  recipe: string | undefined;
  sourceFile?: string;
  values?: RecipeOptionValues;
  savedValues?: RecipeOptionValues;
  options?: readonly RecipeOption[];
  effectiveValues?: RecipeOptionValues;
  deferred?: boolean;
  disabled?: boolean;
  onChange: (values: RecipeOptionValues) => void | Promise<void>;
}) {
  const { client } = useConnection();
  const { t, locale } = useI18n();
  const id = useId();
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const selected = recipe !== undefined && recipe !== 'off';
  const sourcePath = sourceFile?.replaceAll('\\', '/');
  const relativeFile = recipe !== undefined && !/^(?:[a-z][a-z0-9+.-]*:|\/|~)/iu.test(recipe) && (recipe.startsWith('.') || /[\\/]|\.toml$/iu.test(recipe));
  const locator = relativeFile && sourcePath !== undefined ? `${sourcePath.slice(0, sourcePath.lastIndexOf('/') + 1)}${recipe}` : recipe;
  const previewValues = deferred ? undefined : values;
  const query = useQuery({
    queryKey: ['recipe-options', locator, previewValues],
    queryFn: async () => {
      const detail = previewValues === undefined ? await client.getRecipe(locator!) : await client.getRecipe(locator!, previewValues);
      return detail ?? null;
    },
    enabled: selected && options === undefined,
    retry: false,
  });
  if (!selected) return null;
  const recipeReference = recipe;
  const definitions = options ?? query.data?.resolved.options ?? [];
  const diagnostics = options === undefined ? query.data?.resolved.diagnostics ?? [] : [];
  const diagnosticLines = diagnostics.map((diagnostic) => (
    <FeedbackLine key={`${diagnostic.code}:${diagnostic.path}:${diagnostic.message}`} feedback={{ tone: 'error', text: `${recipeReference}: ${recipeDiagnosticText(diagnostic)}` }} />
  ));
  if (query.isError && options === undefined) {
    return <FeedbackLine feedback={{ tone: 'error', text: `${recipeReference}: ${errorText(locale, query.error)}` }} />;
  }
  if (query.data === null && options === undefined) {
    return <FeedbackLine feedback={{ tone: 'error', text: `${recipeReference}: ${t('st.recipe.dangling')}` }} />;
  }
  const unknown = deferred && (options !== undefined || query.data !== undefined)
    ? Object.keys(values ?? {}).filter((key) => values?.[key] !== savedValues?.[key] && !definitions.some((option) => option.id === key)) : [];
  const submit = async (next: RecipeOptionValues) => {
    setFeedback(null);
    if (!deferred) setSaving(true);
    try {
      await onChange(next);
    } catch (error) {
      setFeedback({ tone: 'error', text: errorText(locale, error) });
    } finally {
      if (!deferred) setSaving(false);
    }
  };
  if (definitions.length === 0 && unknown.length === 0) {
    return diagnostics.length === 0 ? null : <div data-recipe-options-diagnostics>{diagnosticLines}</div>;
  }
  return <fieldset className="min-w-0" disabled={disabled || saving} data-recipe-options>
    <legend className="text-[13px] font-normal text-ink">{t('st.recipe.options')}</legend>
    {definitions.length === 0 ? null : <SettingsBox>
      {definitions.map((option) => {
        const explicit = values?.[option.id];
        const effective = effectiveValues?.[option.id];
        const pending = deferred && explicit !== savedValues?.[option.id];
        const checked = (deferred && !pending ? effective ?? explicit : explicit) ?? option.default;
        return <div key={option.id} data-recipe-option={option.id}>
          <SettingField label={option.name} htmlFor={`${id}-${option.id}`} help={option.description}>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {effective === undefined ? null : <span className="text-xs text-ink-soft" data-recipe-option-effective={option.id}>
                {t(effective ? 'st.modelEditor.recipeEffectiveOn' : 'st.modelEditor.recipeEffectiveOff')}
              </span>}
              {deferred && explicit !== undefined ? <button type="button" className="text-xs text-accent-ink underline"
                onClick={() => { const next = { ...values }; delete next[option.id]; void submit(next); }}>
                {t('st.modelEditor.recipeUseDefault')}
              </button> : null}
              <Toggle id={`${id}-${option.id}`} layout="bare" label={option.name} checked={checked} disabled={disabled || saving}
                onChange={(checked) => { void submit({ ...values, [option.id]: checked }); }} />
            </div>
          </SettingField>
        </div>;
      })}
    </SettingsBox>}
    {unknown.length === 0 ? null : <div className="my-2 space-y-1">
      <FeedbackLine feedback={{ tone: 'error', text: t('st.modelEditor.recipeInvalidOptions', { options: unknown.join(', ') }) }} />
      <button type="button" className="text-xs text-accent-ink underline" onClick={() => {
        const next = { ...values };
        for (const key of unknown) delete next[key];
        void submit(next);
      }}>{t('st.modelEditor.recipeUseDefault')}</button>
    </div>}
    {diagnostics.length === 0 ? null : <div data-recipe-options-diagnostics>{diagnosticLines}</div>}
    <FeedbackLine feedback={feedback} />
  </fieldset>;
}
