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

  return (
    <details className="rounded-md border border-hairline px-2 py-1.5" data-model-spec-comparison>
      <summary className="min-h-7 cursor-pointer text-xs font-medium pointer-coarse:min-h-11">
        {copy.specs}{spec !== undefined ? ` · ${sourceLabel(copy, spec.source)}` : ''}
      </summary>
      <div className="space-y-2 pb-1">
        {spec === undefined ? <p className="text-xs text-ink-soft">{copy.noSpec}</p> : (
          <p className="break-all text-xs text-ink-soft">{spec.name} · {spec.id} · {spec.provider}</p>
        )}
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
        {spec === undefined ? null : <SpecDiff key={JSON.stringify(spec)} copy={copy} locale={locale} model={model} origins={origins} spec={spec} onApply={onApply} />}
      </div>
    </details>
  );
}

function SpecDiff({ copy, locale, model, origins, spec, onApply }: {
  copy: ProviderModelMessages;
  locale: string;
  model: ProviderModelDraft;
  origins: FieldOrigins;
  spec: ModelSpec;
  onApply: (spec: ModelSpec, fields?: ReadonlySet<SpecField>) => void;
}) {
  const [checked, setChecked] = useState<ReadonlySet<SpecField>>(() => new Set());
  const scope = useId();
  const suggestions = modelSpecValues(spec);
  const labels: Record<SpecField, string> = {
    displayName: copy.displayName,
    maxContextSize: copy.context,
    maxInputSize: copy.input,
    maxOutputSize: copy.output,
    capabilities: copy.capabilities,
    supportEfforts: copy.efforts,
  };
  const changed = SPEC_FIELDS.filter((field) => suggestions[field] !== undefined && !sameModelSpecValue(model[field], suggestions[field]));
  const overwrites = changed.filter((field) => checked.has(field) && origins[field] !== 'service');
  const fillable = changed.some((field) => emptyModelSpecField(model, field, origins));
  const show = (value: SpecValues[SpecField], explicit: boolean) => {
    if (typeof value === 'number') return value === 0 ? copy.missing : value.toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US');
    if (Array.isArray(value)) return value.join(', ') || (explicit ? '[]' : copy.missing);
    return value || copy.missing;
  };
  if (changed.length === 0) return <p className="text-xs text-ink-soft">{copy.noChanges}</p>;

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
        <button type="button" className={SECONDARY_BUTTON} disabled={!fillable} onClick={() => { onApply(spec); setChecked(new Set()); }}>{copy.fill}</button>
        <button type="button" className={SECONDARY_BUTTON} disabled={overwrites.length === 0} onClick={() => { onApply(spec, new Set(overwrites)); setChecked(new Set()); }}>{copy.apply}</button>
      </div>
    </div>
  );
}
