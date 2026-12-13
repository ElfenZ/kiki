import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { compareProviderOrder } from '../lib/providerOrder';
import { formatTokens } from '@kiki/session-core/util';
import type { ProviderModelDraft } from '@kiki/session-core/settings';
import type { DiscoveredModel } from '@kiki/protocol';
import type { ProviderModelMessages } from './providerModelMessages';
import { INPUT, SECONDARY_BUTTON } from './ui';
import { Icon } from './icons';

export type SelectedProviderModel = { key: string; model: ProviderModelDraft; index: number; enabled: boolean };
const PAGE_SIZE = 60;
const CONTROL = `${SECONDARY_BUTTON} pointer-coarse:min-h-11`;

export function ProviderModelPanes({ copy, available, selected, active, onOpen, onBack, onAdd, renderDetail }: {
  copy: ProviderModelMessages;
  available: readonly DiscoveredModel[];
  selected: readonly SelectedProviderModel[];
  active: SelectedProviderModel | undefined;
  onOpen: (key: string) => void;
  onBack: () => void;
  onAdd: (ids: readonly string[]) => void;
  renderDetail: (entry: SelectedProviderModel) => ReactNode;
}) {
  const [pane, setPane] = useState<'available' | 'selected'>('available');
  const [query, setQuery] = useState('');
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set());
  const [manual, setManual] = useState('');
  const [availableCount, setAvailableCount] = useState(PAGE_SIZE);
  const [selectedCount, setSelectedCount] = useState(PAGE_SIZE);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const selectedHeading = useRef<HTMLHeadingElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const returnedFrom = useRef<string | undefined>(undefined);
  const focusNext = useRef<'selected' | 'available' | undefined>(undefined);
  const scope = useId();
  const rowId = (key: string) => `${scope}-${key}`;
  const isSelected = pane === 'selected' || active !== undefined;
  const usedIds = new Set(selected.map(({ model }) => model.remoteId));
  const candidates = [...new Map(available.map((model) => [model.remote_id, model])).values()]
    .filter((model) => !usedIds.has(model.remote_id))
    .toSorted((a, b) => compareProviderOrder(
      { id: a.remote_id, name: a.display_name || a.remote_id, enabled: true },
      { id: b.remote_id, name: b.display_name || b.remote_id, enabled: true },
    ));
  const filtered = candidates.filter((model) => `${model.remote_id} ${model.display_name ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()));
  const pendingIds = candidates.filter((model) => checked.has(model.remote_id)).map((model) => model.remote_id);
  const duplicate = usedIds.has(manual.trim());
  const entries = [...selected].toSorted((a, b) => compareProviderOrder(
    { id: a.model.id || a.model.remoteId, name: a.model.displayName || a.model.remoteId, enabled: a.enabled },
    { id: b.model.id || b.model.remoteId, name: b.model.displayName || b.model.remoteId, enabled: b.enabled },
  ));

  useLayoutEffect(() => {
    if (active !== undefined && focusNext.current === 'selected') {
      detailHeading.current?.focus();
    } else if (active === undefined && focusNext.current === 'selected') {
      const key = returnedFrom.current;
      const button = key === undefined ? null : document.getElementById(`${scope}-${key}`);
      (button ?? selectedHeading.current)?.focus();
    } else if (focusNext.current === 'available') {
      searchRef.current?.focus();
    }
    focusNext.current = undefined;
    returnedFrom.current = undefined;
  }, [active?.key, pane, scope, selected.length]);

  const switchPane = (next: 'available' | 'selected') => {
    focusNext.current = next;
    setPane(next);
    if (next === 'available') onBack();
  };
  const addManual = () => {
    if (manual.trim() === '' || duplicate) return;
    focusNext.current = 'selected';
    setPane('selected');
    onAdd([manual.trim()]);
    setManual('');
  };
  const back = () => {
    returnedFrom.current = active?.key;
    focusNext.current = 'selected';
    setPane('selected');
    onBack();
  };

  return (
    <div className="@container/provider-models min-w-0" data-provider-model-panes>
      <div className="mb-2 flex flex-wrap gap-2 @min-[38rem]/provider-models:hidden" role="group" aria-label={`${copy.available} / ${copy.selected}`}>
        <button type="button" className={CONTROL} aria-pressed={!isSelected} disabled={!isSelected} onClick={() => switchPane('available')}>{copy.available}</button>
        <button type="button" className={CONTROL} aria-pressed={isSelected} disabled={isSelected} onClick={() => switchPane('selected')}>{copy.selected} ({selected.length})</button>
      </div>
      <div className="grid min-w-0 gap-3 @min-[38rem]/provider-models:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section className={`${isSelected ? 'hidden' : ''} min-w-0 space-y-3 rounded-lg border border-hairline bg-panel p-3 @min-[38rem]/provider-models:block`} aria-labelledby={`${scope}-available`}>
          <h3 className="text-[13px] font-medium" id={`${scope}-available`}>{copy.available}</h3>
          <label className="block space-y-1 text-xs text-ink-soft">
            <span>{copy.search}</span>
            <input ref={searchRef} className={INPUT} type="search" value={query} onChange={(event) => { setQuery(event.target.value); setAvailableCount(PAGE_SIZE); }} />
          </label>
          {filtered.length === 0 ? <p className="text-xs text-ink-soft">{query ? copy.emptySearch : copy.emptyAvailable}</p> : (
            <ul className="max-h-64 overflow-y-auto divide-y divide-hairline">
              {filtered.slice(0, availableCount).map((model) => (
                <li key={model.remote_id}>
                  <label className="flex min-h-8 cursor-pointer items-center gap-2 rounded px-1 py-1 text-xs hover:bg-ink/[0.04] pointer-coarse:min-h-11">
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
          {availableCount < filtered.length ? <button type="button" className={CONTROL} onClick={() => setAvailableCount(availableCount + PAGE_SIZE)}>{copy.more}</button> : null}
          {candidates.length > 0 ? (
            <button type="button" className={CONTROL} disabled={pendingIds.length === 0} onClick={() => {
              focusNext.current = 'selected';
              setPane('selected');
              onBack();
              onAdd(pendingIds);
              setChecked(new Set());
            }}>{copy.addSelected}{pendingIds.length > 0 ? ` (${pendingIds.length})` : ''}</button>
          ) : null}
          <div className="space-y-1.5 border-t border-hairline pt-2">
            <label className="block text-xs text-ink-soft" htmlFor={`${scope}-manual`}>{copy.manual}</label>
            <div className="flex items-start gap-2">
              <input id={`${scope}-manual`} className={`${INPUT} min-w-0`} autoComplete="off" spellCheck={false} value={manual}
                aria-invalid={duplicate || undefined} aria-describedby={duplicate ? `${scope}-duplicate` : undefined}
                onChange={(event) => setManual(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); addManual(); } }} />
              <button type="button" className={`${CONTROL} shrink-0`} disabled={!manual.trim() || duplicate} onClick={addManual}>{copy.addManual}</button>
            </div>
            {duplicate ? <p id={`${scope}-duplicate`} className="text-xs text-danger">{copy.duplicate}</p> : null}
          </div>
        </section>
        <section className={`${isSelected ? '' : 'hidden'} min-w-0 space-y-2 rounded-lg border border-hairline bg-panel p-3 @min-[38rem]/provider-models:block`} aria-labelledby={`${scope}-selected`}>
          {active === undefined ? (
            <>
              <h3 ref={selectedHeading} tabIndex={-1} id={`${scope}-selected`} className="text-[13px] font-medium">{copy.selected} <span className="text-ink-soft">{selected.length}</span></h3>
              {entries.length === 0 ? <p className="text-xs text-ink-soft">{copy.emptySelected}</p> : (
                <ul className="max-h-72 overflow-y-auto divide-y divide-hairline">
                  {entries.slice(0, selectedCount).map(({ key, model, enabled }) => (
                    <li key={key}>
                      <button id={rowId(key)} type="button" onClick={() => { focusNext.current = 'selected'; setPane('selected'); onOpen(key); }}
                        className="flex min-h-9 w-full items-center gap-2 rounded px-1 py-1.5 text-left text-xs hover:bg-ink/[0.04] pointer-coarse:min-h-11">
                        <span className="min-w-0 flex-1 break-all text-ink">{model.displayName || model.remoteId || copy.manual}
                          {model.displayName && model.displayName !== model.remoteId ? <span className="block text-ink-soft">{model.remoteId}</span> : null}
                          {!enabled ? <span className="block text-ink-soft">{copy.hidden}</span> : null}
                        </span>
                        {model.maxContextSize > 0 ? <span className="shrink-0 tabular-nums text-ink-soft">{formatTokens(model.maxContextSize)}</span> : null}
                        <Icon name="chevron" size={12} className="shrink-0 text-ink-soft" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {selectedCount < entries.length ? <button type="button" className={CONTROL} onClick={() => setSelectedCount(selectedCount + PAGE_SIZE)}>{copy.more}</button> : null}
            </>
          ) : (
            <>
              <button type="button" className={CONTROL} onClick={back}>{copy.back}</button>
              <h3 ref={detailHeading} tabIndex={-1} id={`${scope}-selected`} className="break-all text-[13px] font-medium">{copy.detail} · {active.model.displayName || active.model.remoteId || copy.manual}</h3>
              {renderDetail(active)}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
