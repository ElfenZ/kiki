import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatTokens } from '@kiki/session-core/util';
import type { ProviderModelDraft } from '@kiki/session-core/settings';
import type { DiscoveredModel } from '@kiki/protocol';
import { useI18n } from '../i18n';
import { compareProviderOrder } from '../lib/providerOrder';
import type { ProviderModelMessages } from './providerModelMessages';
import { INPUT, SECONDARY_BUTTON } from './ui';
import { Icon } from './icons';

export type SelectedProviderModel = { key: string; model: ProviderModelDraft; index: number; enabled: boolean };
const PAGE_SIZE = 60;
const CONTROL = `${SECONDARY_BUTTON} pointer-coarse:min-h-11`;

export function ProviderModelPanes({ copy, available, fetched, fetching, onFetch, feedback, selected, active, defaultModel, removalPending, onOpen, onBack, onAdd, onRemove, renderDetail }: {
  copy: ProviderModelMessages;
  available: readonly DiscoveredModel[];
  fetched: boolean;
  fetching: boolean;
  onFetch: () => void;
  feedback: ReactNode;
  selected: readonly SelectedProviderModel[];
  active: SelectedProviderModel | undefined;
  defaultModel: string;
  removalPending: boolean;
  onOpen: (key: string) => void;
  onBack: () => void;
  onAdd: (ids: readonly string[]) => void;
  onRemove: (entry: SelectedProviderModel) => void;
  renderDetail: (entry: SelectedProviderModel, remove: () => void) => ReactNode;
}) {
  const { t } = useI18n();
  const [resultsExpanded, setResultsExpanded] = useState(true);
  const [query, setQuery] = useState('');
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set());
  const [availableCount, setAvailableCount] = useState(PAGE_SIZE);
  const [selectedCount, setSelectedCount] = useState(PAGE_SIZE);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const focusNext = useRef<{ row?: string } | null>(null);
  const scope = useId();
  const rowId = (key: string) => `${scope}-${key}`;
  const usedIds = useMemo(() => new Set(selected.map(({ model }) => model.remoteId)), [selected]);
  const candidates = useMemo(() => [...new Map(available.map((model) => [model.remote_id, model])).values()]
    .filter((model) => !usedIds.has(model.remote_id))
    .toSorted((a, b) => compareProviderOrder(
      { id: a.remote_id, name: a.display_name || a.remote_id, enabled: true },
      { id: b.remote_id, name: b.display_name || b.remote_id, enabled: true },
    )), [available, usedIds]);
  const input = query.trim();
  const search = input.toLowerCase();
  const filtered = candidates.filter((model) => `${model.remote_id} ${model.display_name ?? ''}`.toLowerCase().includes(search));
  const pendingIds = candidates.filter((model) => checked.has(model.remote_id)).map((model) => model.remote_id);
  const duplicate = usedIds.has(input);
  const entries = useMemo(() => [...selected].toSorted((a, b) => compareProviderOrder(
    { id: a.model.id || a.model.remoteId, name: a.model.displayName || a.model.remoteId, enabled: a.enabled },
    { id: b.model.id || b.model.remoteId, name: b.model.displayName || b.model.remoteId, enabled: b.enabled },
  )), [selected]);

  // Wide screens always have a detail pane. Narrow screens show the list until
  // the user selects a row (or a deep link selects one).
  const detail = active ?? entries[0];

  useLayoutEffect(() => {
    const target = focusNext.current;
    if (target === null || active !== undefined) return;
    focusNext.current = null;
    (target.row === undefined ? listHeading.current : document.getElementById(`${scope}-${target.row}`) ?? listHeading.current)?.focus();
  }, [active?.key, scope, selected.length]);

  const add = (ids: readonly string[]) => {
    if (ids.length > 1) {
      focusNext.current = {};
      if (active !== undefined) onBack();
    }
    onAdd(ids);
    setQuery('');
    setResultsExpanded(false);
    setChecked(new Set());
    setAvailableCount(PAGE_SIZE);
  };

  return (
    <div className="@container/provider-models min-w-0 space-y-4" data-provider-model-panes>
      <section aria-label={copy.addModels} data-provider-model-add
        className={`${active === undefined ? '' : 'hidden @min-[38rem]/provider-models:block'} space-y-2 border-b border-hairline pb-3`}>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" data-connection-test data-provider-focus="modelList" className={CONTROL} disabled={fetching}
            onClick={() => { setResultsExpanded(true); onFetch(); }}>
            {fetching ? t('st.fetchModels.working') : t('st.fetchModels.button')}
          </button>
          <input className={`${INPUT} min-w-36 flex-1`} type="text" aria-label={copy.search} placeholder={copy.search}
            autoComplete="off" spellCheck={false} value={query} aria-describedby={`${scope}-add-hint`} aria-invalid={duplicate || undefined}
            onChange={(event) => { setQuery(event.target.value); setAvailableCount(PAGE_SIZE); setResultsExpanded(true); }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && input !== '' && !duplicate) {
                event.preventDefault();
                add([input]);
              }
            }} />
          {input !== '' && !duplicate ? <button type="button" className={`${CONTROL} shrink-0`} onClick={() => add([input])}>{copy.addManual}</button> : null}
        </div>
        {feedback}
        <p id={`${scope}-add-hint`} className={`text-xs ${duplicate ? 'text-danger' : 'text-ink-soft'}`}>{duplicate ? copy.duplicate : copy.emptyAvailable}</p>
        {fetched ? (
          <div className="space-y-2" data-provider-model-results>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="inline-flex min-h-8 items-center gap-1.5 px-1 text-xs font-medium text-ink-soft hover:text-ink pointer-coarse:min-h-11"
                aria-expanded={resultsExpanded} aria-controls={`${scope}-results`}
                onClick={() => setResultsExpanded((expanded) => !expanded)}>
                <Icon name="chevron" size={12} className={resultsExpanded ? 'rotate-90' : undefined} />
                {copy.results} ({candidates.length})
              </button>
              {resultsExpanded && candidates.length > 0 ? <button type="button" className={CONTROL} disabled={pendingIds.length === 0}
                onClick={() => add(pendingIds)}>{copy.addSelected} ({pendingIds.length})</button> : null}
              {resultsExpanded && availableCount < filtered.length ? <button type="button" className={CONTROL}
                onClick={() => setAvailableCount(availableCount + PAGE_SIZE)}>{copy.more}</button> : null}
            </div>
            <div id={`${scope}-results`} hidden={!resultsExpanded}>
              {filtered.length === 0 ? <p className="text-xs text-ink-soft">{input ? copy.emptySearch : copy.noMoreModels}</p> : (
                <ul className="max-h-[7.75rem] overflow-y-auto rounded-md border border-hairline divide-y divide-hairline">
                  {filtered.slice(0, availableCount).map((model) => (
                    <li key={model.remote_id}>
                      <label className="flex min-h-8 cursor-pointer items-center gap-2 px-2 py-1 text-xs hover:bg-ink/[0.04] pointer-coarse:min-h-11">
                        <input type="checkbox" checked={checked.has(model.remote_id)} onChange={(event) => {
                          const next = new Set(checked);
                          if (event.target.checked) next.add(model.remote_id); else next.delete(model.remote_id);
                          setChecked(next);
                        }} />
                        <span className="min-w-0 break-all">{model.display_name || model.remote_id}
                          {model.display_name && model.display_name !== model.remote_id ? <span className="block text-ink-soft">{model.remote_id}</span> : null}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : null}
      </section>
      <div data-provider-model-workbench className="grid min-w-0 items-start gap-4 @min-[38rem]/provider-models:min-h-[22rem] @min-[38rem]/provider-models:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <section className={`${active === undefined ? '' : 'hidden'} min-w-0 space-y-2 @min-[38rem]/provider-models:block`} aria-labelledby={`${scope}-selected`}>
          <h3 ref={listHeading} tabIndex={-1} id={`${scope}-selected`} className="text-[13px] font-medium">{copy.selected} <span className="text-ink-soft">{selected.length}</span></h3>
          {entries.length === 0 ? <p className="text-xs text-ink-soft">{copy.emptySelected}</p> : (
            <ul className="max-h-96 overflow-y-auto rounded-md border border-hairline divide-y divide-hairline">
              {entries.slice(0, selectedCount).map(({ key, model, enabled }) => {
                const starred = defaultModel !== '' && defaultModel === (model.id || model.remoteId);
                return (
                  <li key={key}>
                    <button id={rowId(key)} type="button" data-provider-model-row aria-current={key === detail?.key || undefined}
                      onClick={() => onOpen(key)}
                      className={`flex min-h-9 w-full items-center gap-2 px-2 py-1.5 text-left text-xs hover:bg-ink/[0.04] ${key === active?.key ? 'bg-selected' : key === detail?.key ? '@min-[38rem]/provider-models:bg-selected' : ''} pointer-coarse:min-h-11 ${enabled ? 'text-ink' : 'text-ink-soft'}`}>
                      {starred ? <span title={copy.defaultModel}><Icon name="starFilled" size={12} className="text-accent-ink" /><span className="sr-only">{copy.defaultModel}</span></span> : null}
                      <span data-provider-model-row-name className="min-w-0 flex-1 break-all">{model.displayName || model.remoteId || copy.manual}
                        {!enabled ? <span className="block text-ink-soft">{copy.hidden}</span> : null}
                      </span>
                      {model.maxContextSize > 0 ? <span className="shrink-0 tabular-nums text-ink-soft">{formatTokens(model.maxContextSize)}</span> : null}
                      <Icon name="chevron" size={12} className="shrink-0 text-ink-soft" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {selectedCount < entries.length ? <button type="button" className={CONTROL} onClick={() => setSelectedCount(selectedCount + PAGE_SIZE)}>{copy.more}</button> : null}
        </section>
        {detail === undefined ? null : (
          <section aria-label={copy.detail} data-provider-model-detail-view={active === undefined ? 'preview' : 'active'}
            className={`${active === undefined ? 'hidden @min-[38rem]/provider-models:block' : ''} min-w-0 space-y-3 @min-[38rem]/provider-models:border-l @min-[38rem]/provider-models:border-hairline @min-[38rem]/provider-models:pl-4`}>
            {active === undefined ? null : (
              <button type="button" className={`${CONTROL} @min-[38rem]/provider-models:hidden`} onClick={() => {
                focusNext.current = { row: active.key };
                onBack();
              }}>{copy.back}</button>
            )}
            {renderDetail(detail, () => {
              const next = entries[entries.findIndex((entry) => entry.key === detail.key) + 1];
              focusNext.current = { row: next?.key };
              onRemove(detail);
            })}
          </section>
        )}
      </div>
      {removalPending ? <p className="text-xs text-danger" role="status">{copy.removalNote}</p> : null}
    </div>
  );
}
