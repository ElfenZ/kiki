import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatTokens } from '@kiki/session-core/util';
import type { ProviderModelDraft } from '@kiki/session-core/settings';
import type { DiscoveredModel } from '@kiki/protocol';
import { CircleMinus } from 'lucide-react';
import { compareProviderOrder } from '../lib/providerOrder';
import type { ProviderModelMessages } from './providerModelMessages';
import { INPUT_BOX, SECONDARY_BUTTON } from './ui';
import { Icon } from './icons';
import { ProviderActionTooltip, PROVIDER_QUIET_BUTTON } from './ProviderDialog';

export type SelectedProviderModel = { key: string; model: ProviderModelDraft; index: number; enabled: boolean };
const PAGE_SIZE = 60;
const CONTROL = `${SECONDARY_BUTTON} pointer-coarse:min-h-11`;
const LIST = 'min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-md border border-hairline divide-y divide-hairline';

// A word separator can change how a name reads, but keep version dots and namespaces.
const normalizeLabel = (value: string) => value.trim().toLowerCase().replaceAll(/[\p{Pd}_\s]+/gu, '-');

function repeatedLabels(names: Iterable<string>) {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const name of names) {
    const label = normalizeLabel(name);
    if (seen.has(label)) repeated.add(label);
    seen.add(label);
  }
  return repeated;
}

export function ProviderModelPanes({ copy, available, fetched, fetching, onFetch, feedback, selected, removed, retainedDetails, blocksCreation, availableFocusRequest, active, defaultModel, onOpen, onBack, onAdd, onRemove, onRestore, renderDetail }: {
  copy: ProviderModelMessages;
  available: readonly DiscoveredModel[];
  fetched: boolean;
  fetching: boolean;
  onFetch: () => void;
  feedback: ReactNode;
  selected: readonly SelectedProviderModel[];
  removed: readonly ProviderModelDraft[];
  retainedDetails: readonly SelectedProviderModel[];
  blocksCreation: (id: string) => boolean;
  availableFocusRequest?: object;
  active: SelectedProviderModel | undefined;
  defaultModel: string;
  onOpen: (key: string) => void;
  onBack: () => void;
  onAdd: (id: string, open: boolean) => void;
  onRemove: (entry: SelectedProviderModel) => void;
  onRestore: (id: string) => void;
  renderDetail: (entry: SelectedProviderModel, close: () => void) => ReactNode;
}) {
  const [side, setSide] = useState<'available' | 'added'>('available');
  const [query, setQuery] = useState('');
  const [availableCount, setAvailableCount] = useState(PAGE_SIZE);
  const [selectedCount, setSelectedCount] = useState(PAGE_SIZE);
  const [pinnedKey, setPinnedKey] = useState<string>();
  const listHeading = useRef<HTMLHeadingElement>(null);
  const addedList = useRef<HTMLUListElement>(null);
  const focusNext = useRef<{ id?: string } | null>(null);
  const scope = useId();
  const chosen = useMemo(() => new Map(selected.map((entry) => [entry.model.remoteId, entry])), [selected]);
  const pending = useMemo(() => new Map(removed.map((model) => [model.remoteId, model])), [removed]);
  const candidates = useMemo(() => {
    const models = new Map(available.map((model) => [model.remote_id, model]));
    for (const model of [...selected.map((entry) => entry.model), ...removed]) {
      if (!models.has(model.remoteId)) models.set(model.remoteId, { remote_id: model.remoteId, display_name: model.displayName });
    }
    return [...models.values()].toSorted((a, b) => compareProviderOrder(
      { id: a.remote_id, name: a.display_name || a.remote_id, enabled: true },
      { id: b.remote_id, name: b.display_name || b.remote_id, enabled: true },
    ));
  }, [available, selected, removed]);
  const repeatedCandidates = useMemo(() => repeatedLabels(candidates.map(({ display_name, remote_id }) => display_name || remote_id)), [candidates]);
  const input = query.trim();
  const search = input.toLowerCase();
  const labelSearch = normalizeLabel(search);
  const filtered = useMemo(() => candidates.filter((model) => model.remote_id.toLowerCase().includes(search)
    || normalizeLabel(model.display_name ?? '').includes(labelSearch)), [candidates, search, labelSearch]);
  const exactId = filtered.find((model) => model.remote_id === input);
  const exactNames = exactId === undefined && input !== ''
    ? filtered.filter((model) => model.display_name && normalizeLabel(model.display_name) === labelSearch) : [];
  const match = exactId ?? (exactNames.length === 1 ? exactNames[0] : undefined);
  const manual = input !== '' && filtered.length === 0;
  const addId = match?.remote_id ?? (manual ? input : undefined);
  const duplicate = addId !== undefined && chosen.has(addId);
  const showAdd = addId !== undefined && !duplicate;
  const aliasConflict = showAdd && !pending.has(addId) && blocksCreation(addId);
  const searchHint = exactNames.length > 1 ? copy.ambiguousSearch : input !== '' && match === undefined && !manual ? copy.chooseSearchResult : undefined;
  const entries = useMemo(() => [
    ...selected.map((entry) => ({ ...entry, removed: false as const })),
    ...removed.map((model) => ({ model, key: `saved:${model.id}`, enabled: true, removed: true as const })),
  ].toSorted((a, b) => compareProviderOrder(
    { id: a.model.id || a.model.remoteId, name: a.model.displayName || a.model.remoteId, enabled: a.enabled },
    { id: b.model.id || b.model.remoteId, name: b.model.displayName || b.model.remoteId, enabled: b.enabled },
  )), [selected, removed]);
  const repeatedEntries = useMemo(() => repeatedLabels(entries.map(({ model }) => model.displayName || model.remoteId)), [entries]);
  // Show a deep-linked selection or the last interacted row without opening all earlier pages.
  const visibleEntries = entries.filter((entry, index) => index < selectedCount || entry.key === active?.key || entry.key === pinnedKey);
  useLayoutEffect(() => {
    if (active !== undefined) setSide('added');
  }, [active?.key]);
  useLayoutEffect(() => {
    if (availableFocusRequest !== undefined) setSide('available');
  }, [availableFocusRequest]);
  useLayoutEffect(() => {
    const target = focusNext.current;
    if (target !== null) {
      focusNext.current = null;
      (target.id === undefined ? listHeading.current : document.getElementById(target.id) ?? listHeading.current)?.focus();
    }
    const list = addedList.current;
    const row = list?.querySelector<HTMLElement>('[aria-current="true"]');
    if (list === null || row === null || row === undefined) return;
    const { top, bottom } = row.getBoundingClientRect();
    const viewport = list.getBoundingClientRect();
    if (top < viewport.top) list.scrollTop -= viewport.top - top;
    else if (bottom > viewport.bottom) list.scrollTop += bottom - viewport.bottom;
  }, [active?.key, entries.length, selectedCount, side, selected.length]);

  const addFromSearch = () => {
    if (addId === undefined || duplicate || aliasConflict) return;
    const previous = pending.get(addId);
    if (previous === undefined) onAdd(addId, true);
    else onRestore(previous.id);
    setQuery('');
    setAvailableCount(PAGE_SIZE);
  };
  const removeRow = (entry: SelectedProviderModel) => {
    const index = visibleEntries.findIndex(({ key }) => key === entry.key);
    const next = visibleEntries.slice(index + 1).find((row) => !row.removed);
    focusNext.current = { id: next === undefined ? undefined : `${scope}-${next.key}` };
    if (entry.model.id !== '') setPinnedKey(`saved:${entry.model.id}`);
    onRemove(entry);
  };

  return (
    <div className="@container/provider-models min-h-0 min-w-0 flex-1" data-provider-model-panes>
      <div data-provider-model-layout data-detail-open={active !== undefined || undefined}
        className="grid h-full gap-2 pointer-coarse:[--provider-model-list-min-height:17.625rem]! @min-[38rem]/provider-models:pointer-coarse:[--provider-model-list-min-height:14.125rem]!">
        <div data-provider-model-workbench data-detail-open={active !== undefined || undefined}
          className="flex min-h-0 flex-col gap-2 overflow-y-auto overscroll-contain">
          <div role="group" aria-label={copy.modelLists} className="grid shrink-0 grid-cols-2 gap-1 rounded-md bg-ink/[0.04] p-0.5 @min-[38rem]/provider-models:hidden">
            <button type="button" aria-pressed={side === 'available'} className="min-h-8 rounded px-2 text-xs aria-pressed:bg-selected pointer-coarse:min-h-11"
              onClick={() => setSide('available')}>{copy.availableShort}</button>
            <button type="button" aria-pressed={side === 'added'} className="min-h-8 rounded px-2 text-xs aria-pressed:bg-selected pointer-coarse:min-h-11"
              onClick={() => setSide('added')}>{copy.addedShort}</button>
          </div>
          <div className="grid min-h-32 flex-1 grid-rows-[minmax(0,1fr)] gap-3 @min-[38rem]/provider-models:grid-cols-2">
            <section aria-labelledby={`${scope}-available`} data-provider-model-add
              className={`${side === 'available' ? 'flex' : 'hidden'} min-h-0 min-w-0 flex-col gap-1 pointer-coarse:gap-[3px] @min-[38rem]/provider-models:flex`}>
              <div className="flex shrink-0 items-center justify-between gap-x-1.5">
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
                  <h3 id={`${scope}-available`} className="text-[13px] font-medium">{copy.available}</h3>
                  <span className="text-xs tabular-nums text-ink-soft" aria-live="polite">{copy.selectionCount(selected.length, candidates.length)}</span>
                </div>
                <button type="button" data-connection-test data-provider-focus="modelList" className={PROVIDER_QUIET_BUTTON} disabled={fetching} onClick={onFetch}>
                  <Icon name="refresh" size={14} className={fetching ? 'motion-safe:animate-spin' : undefined} />
                  {fetching ? copy.fetching : copy.fetch}
                </button>
              </div>
              <div className="relative shrink-0">
                <input data-provider-model-search className={`${INPUT_BOX} block w-full min-w-0 pointer-coarse:min-h-10 ${showAdd ? 'pr-[4.5rem]' : ''}`} type="text" aria-label={copy.search} placeholder={copy.search}
                  autoComplete="off" spellCheck={false} value={query} aria-invalid={duplicate || aliasConflict || undefined}
                  aria-describedby={aliasConflict ? `${scope}-reserved-id` : searchHint ? `${scope}-search-hint` : undefined}
                  onChange={(event) => { setQuery(event.target.value); setAvailableCount(PAGE_SIZE); }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing && input !== '') {
                      event.preventDefault();
                      addFromSearch();
                    }
                  }} />
                {showAdd ? <button type="button" className={`${SECONDARY_BUTTON} absolute inset-y-0 right-1 my-auto h-7 w-16 whitespace-nowrap py-0 pointer-coarse:h-9 pointer-coarse:after:absolute pointer-coarse:after:-inset-y-[5px] pointer-coarse:after:inset-x-0`} disabled={aliasConflict} aria-label={manual ? undefined : copy.addResult(addId)} onClick={addFromSearch}>{manual ? copy.addManual : copy.addMatched}</button> : null}
              </div>
              {searchHint ? <p id={`${scope}-search-hint`} className="text-xs text-ink-soft" role="status">{searchHint}</p> : null}
              {aliasConflict ? <p id={`${scope}-reserved-id`} className="text-xs text-ink-soft">{copy.reservedId}</p> : null}
              <div className="empty:hidden">{feedback}</div>
              <div className="flex min-h-0 flex-1 flex-col" data-provider-model-results>
                {filtered.length === 0 ? <p className="text-xs text-ink-soft">{input ? copy.emptySearch : fetched ? copy.noModels : copy.fetchOrEnter}</p> : (
                  <ul className={LIST}>
                    {filtered.slice(0, availableCount).map((model, index) => {
                      const reserved = !chosen.has(model.remote_id) && !pending.has(model.remote_id) && blocksCreation(model.remote_id);
                      const noteId = `${scope}-reserved-row-${index}`;
                      const name = model.display_name || model.remote_id;
                      const showId = normalizeLabel(name) !== normalizeLabel(model.remote_id) || repeatedCandidates.has(normalizeLabel(name))
                        || (input !== '' && name !== model.remote_id);
                      return (
                        <li key={model.remote_id}>
                          <label className="flex h-9 cursor-pointer items-center gap-2 px-2 text-xs hover:bg-ink/[0.04] pointer-coarse:h-11">
                            <input type="checkbox" checked={chosen.has(model.remote_id)} disabled={reserved}
                              aria-describedby={reserved ? noteId : undefined} onChange={(event) => {
                              const existing = chosen.get(model.remote_id);
                              const previous = pending.get(model.remote_id);
                              if (existing !== undefined) {
                                if (existing.model.id !== '') setPinnedKey(`saved:${existing.model.id}`);
                                onRemove(existing);
                              } else if (event.target.checked && previous !== undefined) onRestore(previous.id);
                              else if (event.target.checked) onAdd(model.remote_id, false);
                            }} />
                            <span className="min-w-0 truncate" title={name}>{name}
                              {showId ? <span className="block truncate text-ink-soft" title={model.remote_id}>{model.remote_id}</span> : null}
                            </span>
                          </label>
                          {reserved ? <p id={noteId} className="px-2 pb-1 text-xs text-ink-soft">{copy.reservedId}</p> : null}
                        </li>
                      );
                    })}
                    {availableCount < filtered.length ? <li className="p-1"><button type="button" className={CONTROL}
                      onClick={() => setAvailableCount((count) => count + PAGE_SIZE)}>{copy.more}</button></li> : null}
                  </ul>
                )}
              </div>
            </section>
            <section className={`${side === 'added' ? 'flex' : 'hidden'} min-h-0 min-w-0 flex-col gap-1.5 @min-[38rem]/provider-models:flex`} aria-labelledby={`${scope}-selected`}>
              <h3 ref={listHeading} tabIndex={-1} id={`${scope}-selected`} className="flex min-h-8 shrink-0 items-center gap-1.5 text-[13px] font-medium pointer-coarse:min-h-11">{copy.selected} <span className="text-xs tabular-nums text-ink-soft">{selected.length}</span></h3>
              {entries.length === 0 ? <p className="text-xs text-ink-soft">{copy.emptySelected}</p> : (
                <ul ref={addedList} className={LIST}>
                  {visibleEntries.map((entry) => {
                    const { key, model, enabled } = entry;
                    const name = model.displayName || model.remoteId || copy.manual;
                    const showId = normalizeLabel(name) !== normalizeLabel(model.remoteId) || repeatedEntries.has(normalizeLabel(name));
                    const removeName = copy.removeModel(repeatedEntries.has(normalizeLabel(name)) ? `${name} · ${model.remoteId}` : name);
                    const starred = defaultModel !== '' && defaultModel === (model.id || model.remoteId);
                    return (
                      <li key={key}>
                        {entry.removed ? (
                          <div className="min-w-0 px-2 py-1 text-xs text-ink-soft" data-provider-model-removed={model.id}>
                            <p className="truncate line-through" title={name}>{name}</p>
                            <div className="flex items-center gap-2"><span>{copy.removed}</span>
                              <button type="button" className="min-h-6 rounded px-1 text-accent-ink underline focus-visible:outline-2 focus-visible:outline-selected-ink pointer-coarse:min-h-11"
                                onClick={() => { focusNext.current = { id: `${scope}-${key}` }; onRestore(model.id); }}>{copy.undo}</button>
                            </div>
                          </div>
                        ) : (
                          <div className={`flex items-center gap-1 pr-1 ${key === active?.key ? 'bg-selected' : ''}`}>
                            <button id={`${scope}-${key}`} type="button" data-provider-model-row aria-current={key === active?.key || undefined}
                              onClick={() => { setSide('added'); onOpen(key); }} className={`flex h-9 min-w-0 flex-1 items-center gap-2 px-2 text-left text-xs hover:bg-ink/[0.04] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-selected-ink pointer-coarse:h-11 ${enabled ? 'text-ink' : 'text-ink-soft'}`}>
                              {starred ? <span title={copy.defaultModel}><Icon name="starFilled" size={12} className="text-accent-ink" /><span className="sr-only">{copy.defaultModel}</span></span> : null}
                              <span className="min-w-0 flex-1">
                                <span data-provider-model-row-name className="block truncate" title={name}>{name}</span>
                                {showId || !enabled ? <span className="block truncate text-ink-soft" title={showId ? model.remoteId : undefined}>{showId ? model.remoteId : ''}{!enabled ? `${showId ? ' · ' : ''}${copy.hidden}` : ''}</span> : null}
                              </span>
                              {model.maxContextSize > 0 ? <span className="shrink-0 tabular-nums text-ink-soft">{formatTokens(model.maxContextSize)}</span> : null}
                            </button>
                            <ProviderActionTooltip label={copy.remove}>
                              <button type="button" data-provider-model-remove aria-label={removeName} onClick={() => removeRow(entry)}
                                className={`${PROVIDER_QUIET_BUTTON} hover:text-danger pointer-coarse:min-w-11`}>
                                <CircleMinus aria-hidden size={14} />
                              </button>
                            </ProviderActionTooltip>
                          </div>
                        )}
                      </li>
                    );
                  })}
                  {selectedCount < entries.length ? <li className="p-1"><button type="button" className={CONTROL}
                    onClick={() => setSelectedCount((count) => count + PAGE_SIZE)}>{copy.more}</button></li> : null}
                </ul>
              )}
            </section>
          </div>
        </div>
        {(active === undefined ? retainedDetails : [...retainedDetails, active]).map((entry) => (
          <section key={entry.key} aria-label={copy.detail} hidden={entry.key !== active?.key}
            data-provider-model-detail-view={entry.key === active?.key ? 'active' : undefined}
            className="min-h-0 overflow-y-auto overscroll-contain border-t border-hairline pt-2 pb-6 scroll-pb-6">
            {renderDetail(entry, () => {
              setSide('added');
              setPinnedKey(entry.key);
              focusNext.current = { id: `${scope}-${entry.key}` };
              onBack();
            })}
          </section>
        ))}
      </div>
    </div>
  );
}
