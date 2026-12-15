import { useId, useState } from 'react';
import type { ProviderModelDraft } from '@kiki/session-core/settings';
import type { ModelSpec } from '../lib/useModelSpecs';
import type { ProviderModelMessages } from './providerModelMessages';
import { emptyModelSpecField, matchModelSpec, modelSpecValues, sameModelSpecValue, searchModelSpecs, SPEC_FIELDS, type FieldOrigins, type SpecField, type SpecValues } from './providerModelSpecs';
import { INPUT, SECONDARY_BUTTON } from './ui';

const sourceLabel = (copy: ProviderModelMessages, source: FieldOrigins[SpecField]) => {
  switch (source) {
    case 'official': return copy.official;
    case 'models.dev': return copy.community;
    case 'service': return copy.service;
    case 'manual': return copy.manualSource;
    case 'default': return copy.defaultSource;
    default: return copy.saved;
  }
};

export function ModelSpecComparison({ copy, locale, model, origins, specs, onApply }: {
  copy: ProviderModelMessages;
  locale: string;
  model: ProviderModelDraft;
  origins: FieldOrigins;
  specs: readonly ModelSpec[];
  onApply: (spec: ModelSpec, fields?: ReadonlySet<SpecField>) => void;
}) {
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<ModelSpec>();
  const matches = searchModelSpecs(specs, query || model.remoteId);
  const spec = (chosen && specs.includes(chosen) ? chosen : undefined) ?? matchModelSpec(specs, model.remoteId);

  const suggested = spec === undefined ? {} : modelSpecValues(spec);
  const changed = SPEC_FIELDS.filter((field) => suggested[field] !== undefined && !sameModelSpecValue(model[field], suggested[field]));
  const fillable = changed.filter((field) => emptyModelSpecField(model, field, origins)).length;
  const differences = changed.length - fillable;
  const provider = spec?.provider.toLowerCase() === 'openai' ? 'OpenAI' : spec?.provider;
  const statuses = [fillable > 0 ? copy.fillCount(fillable) : '', differences > 0 ? copy.differenceCount(differences) : ''].filter(Boolean);
  const missingCapacity = [
    suggested.maxContextSize === undefined ? copy.context : '',
    suggested.maxInputSize === undefined ? copy.input : '',
    suggested.maxOutputSize === undefined ? copy.output : '',
  ].filter(Boolean);
  const reference = spec === undefined ? '' : [spec.name && spec.name !== spec.id ? `${spec.name} (${spec.id})` : spec.id,
    provider, sourceLabel(copy, spec.source)].filter(Boolean).join(' · ');
  const status = spec === undefined ? copy.noSpec : statuses.length > 0 ? statuses.join(' · ')
    : SPEC_FIELDS.some((field) => suggested[field] !== undefined) ? copy.noChanges : copy.noComparableFields;
  const action = spec === undefined ? copy.searchSpec
    : fillable > 0 ? copy.inspectSpec : changed.length > 0 ? copy.viewDifferences : copy.searchOtherSpecs;

  return (
    <details data-model-spec-comparison>
      <summary className="flex min-h-8 cursor-pointer flex-wrap items-center gap-x-3 rounded-md text-xs focus-visible:outline-2 focus-visible:outline-selected-ink pointer-coarse:min-h-11">
        <span className="min-w-0 text-ink-soft [overflow-wrap:anywhere]">
          <span>{status}</span>
          {spec !== undefined && missingCapacity.length > 0 ? <> · <span>{copy.missingCapacity(missingCapacity.join(copy.capacitySeparator))}</span></> : null}
          {reference ? <> · <span>{reference}</span></> : null}
        </span>
        <span className="shrink-0 font-medium text-accent-ink">{action}</span>
      </summary>
      <div className="space-y-2 px-1 pt-2 pb-1">
        <label className="block space-y-1 text-xs text-ink-soft">
          <span>{copy.specSearch}</span>
          <input type="search" className={INPUT} value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        {query && matches.length === 0 ? <p className="text-xs text-ink-soft">{copy.noSpecResults}</p> : null}
        {(query || spec === undefined) && matches.length > 0 ? (
          <div role="group" aria-label={copy.chooseSpec} className="max-h-36 space-y-0.5 overflow-y-auto">
            {matches.map((match, index) => (
              <button type="button" key={`${match.provider}/${match.id}/${match.source}/${index}`} aria-pressed={match === spec}
                className="block min-h-8 w-full break-all rounded px-1 text-left text-xs hover:bg-ink/[0.04] aria-pressed:bg-ink/[0.06] pointer-coarse:min-h-11"
                onClick={() => { setChosen(match); setQuery(''); }}>
                {match.name} · {match.id} · {match.provider} · {sourceLabel(copy, match.source)}
              </button>
            ))}
          </div>
        ) : null}
        {spec === undefined ? null : <SpecDiff key={JSON.stringify(spec)} copy={copy} locale={locale} model={model} origins={origins} spec={spec} suggestions={suggested} changed={changed} fillable={fillable > 0} onApply={onApply} />}
      </div>
    </details>
  );
}

function SpecDiff({ copy, locale, model, origins, spec, suggestions, changed, fillable, onApply }: {
  copy: ProviderModelMessages;
  locale: string;
  model: ProviderModelDraft;
  origins: FieldOrigins;
  spec: ModelSpec;
  suggestions: SpecValues;
  changed: readonly SpecField[];
  fillable: boolean;
  onApply: (spec: ModelSpec, fields?: ReadonlySet<SpecField>) => void;
}) {
  const [checked, setChecked] = useState<ReadonlySet<SpecField>>(() => new Set());
  const scope = useId();
  const labels: Record<SpecField, string> = {
    displayName: copy.displayName,
    maxContextSize: copy.context,
    maxInputSize: copy.input,
    maxOutputSize: copy.output,
    capabilities: copy.capabilities,
    supportEfforts: copy.efforts,
  };
  const overwrites = changed.filter((field) => checked.has(field) && origins[field] !== 'service');
  const show = (value: SpecValues[SpecField], explicit: boolean) => {
    if (typeof value === 'number') return value === 0 ? copy.missing : value.toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US');
    if (Array.isArray(value)) return value.join(', ') || (explicit ? '[]' : copy.missing);
    return value || copy.missing;
  };
  if (changed.length === 0) return null;

  return (
    <div className="space-y-2">
      <ul className="divide-y divide-hairline">
        {changed.map((field) => (
          <li key={field} className="grid gap-1 py-1.5 text-xs">
            <span id={`${scope}-${field}`} className="font-medium">{labels[field]}</span>
            <span className="break-all text-ink-soft">{copy.current}: {show(model[field], origins[field] !== undefined)} · {sourceLabel(copy, origins[field])}</span>
            <span className="break-all">{copy.suggested}: {show(suggestions[field], true)}</span>
            {origins[field] === 'service' ? <span className="text-ink-soft">{copy.serviceKept}</span> : (
              <label className="inline-flex min-h-7 w-fit items-center gap-2 pointer-coarse:min-h-11">
                <input type="checkbox" aria-label={`${copy.chooseField}: ${labels[field]}`} checked={checked.has(field)}
                  onChange={(event) => {
                    const next = new Set(checked);
                    if (event.target.checked) next.add(field); else next.delete(field);
                    setChecked(next);
                  }} />
                {copy.chooseField}
              </label>
            )}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        {fillable ? <button type="button" className={SECONDARY_BUTTON} onClick={() => { onApply(spec); setChecked(new Set()); }}>{copy.fill}</button> : null}
        <button type="button" className={SECONDARY_BUTTON} disabled={overwrites.length === 0} onClick={() => { onApply(spec, new Set(overwrites)); setChecked(new Set()); }}>{copy.apply}</button>
      </div>
    </div>
  );
}
