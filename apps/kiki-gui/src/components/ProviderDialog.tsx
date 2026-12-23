import { createContext, useCallback, useContext, useId, useMemo, useRef, useState, type ReactNode, type ReactElement } from 'react';
import { Tooltip } from '@base-ui/react/tooltip';
import { floatingSurfaceZIndex } from '../lib/uiBusy';

import { useI18n } from '../i18n';
import { ConfirmDialog } from './ConfirmDialog';
import { Dialog, DIALOG_PANEL_FRAME, DIALOG_PANEL_SIZES, DIALOG_SHEET_OVERLAY_CLASS } from './Dialog';
import { DirtyGuardContext, useDirtyGuard, useGuardedNavigate } from './dirtyGuard';
import { Icon } from './icons';
import { SECONDARY_BUTTON } from './ui';

export const PROVIDER_QUIET_BUTTON = 'inline-flex min-h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-xs text-ink-soft hover:bg-ink/[0.05] hover:text-ink focus-visible:outline-2 focus-visible:outline-selected-ink disabled:opacity-50 pointer-coarse:min-h-11';

export function ProviderActionTooltip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={children} />
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6} style={{ zIndex: floatingSurfaceZIndex(null) }}>
          <Tooltip.Popup className="rounded-md bg-ink px-2 py-1 text-xs text-paper">{label}</Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

const PROVIDER_TABS = ['models', 'connection', 'advanced'] as const;
export type ProviderTab = (typeof PROVIDER_TABS)[number];

export function ProviderTabs({ active, onChange, panels, dirty, error }: {
  active: ProviderTab;
  onChange: (tab: ProviderTab) => void;
  panels: Record<ProviderTab, ReactNode>;
  dirty: Record<ProviderTab, boolean>;
  error?: ProviderTab;
}) {
  const { t } = useI18n();
  const id = useId();
  const buttons = useRef<Partial<Record<ProviderTab, HTMLButtonElement | null>>>({});
  return (
    <>
      <div role="tablist" aria-label={t('st.providers.tabs')} className="flex shrink-0 gap-1 border-b border-hairline">
        {PROVIDER_TABS.map((tab, index) => (
          <button key={tab} ref={(element) => { buttons.current[tab] = element; }} type="button" role="tab"
            id={`${id}-${tab}-tab`} aria-controls={`${id}-${tab}-panel`} data-provider-tab={tab}
            aria-selected={active === tab} tabIndex={active === tab ? 0 : -1}
            onClick={() => onChange(tab)}
            onKeyDown={(event) => {
              const next = event.key === 'Home' ? PROVIDER_TABS[0] : event.key === 'End' ? PROVIDER_TABS[2]
                : event.key === 'ArrowRight' ? PROVIDER_TABS[(index + 1) % PROVIDER_TABS.length]
                  : event.key === 'ArrowLeft' ? PROVIDER_TABS[(index + PROVIDER_TABS.length - 1) % PROVIDER_TABS.length] : undefined;
              if (next === undefined) return;
              event.preventDefault();
              onChange(next);
              buttons.current[next]?.focus();
            }}
            className={`-mb-px flex min-h-9 items-center gap-1.5 border-b-2 px-3 text-[13px] focus-visible:outline-2 focus-visible:outline-selected-ink pointer-coarse:min-h-11 ${
              active === tab ? 'border-ink font-medium text-ink' : 'border-transparent text-ink-soft hover:text-ink'
            }`}>
            {t(`st.providers.tab.${tab}`)}
            {dirty[tab] ? <><span aria-hidden data-provider-tab-dirty className="size-1.5 rounded-full bg-attention" /><span className="sr-only"> {t('st.providers.tabUnsaved')}</span></> : null}
            {error === tab ? <><span aria-hidden data-provider-tab-error className="size-1.5 rounded-full bg-danger" /><span className="sr-only"> {t('st.providers.tabError')}</span></> : null}
          </button>
        ))}
      </div>
      {PROVIDER_TABS.map((tab) => (
        <div key={tab} role="tabpanel" id={`${id}-${tab}-panel`} aria-labelledby={`${id}-${tab}-tab`}
          data-provider-panel={tab} hidden={active !== tab} className={tab === 'models' ? 'py-3' : 'space-y-4 pt-4 pb-6'}>
          {panels[tab]}
        </div>
      ))}
    </>
  );
}

function useWriteLock() {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const isBusy = useCallback(() => locked.current, []);
  const tryAcquire = useCallback(() => {
    if (locked.current) return undefined;
    locked.current = true;
    setBusy(true);
    return () => {
      locked.current = false;
      setBusy(false);
    };
  }, []);
  return useMemo(() => ({ busy, isBusy, tryAcquire }), [busy, isBusy, tryAcquire]);
}

type ProviderWriteLock = ReturnType<typeof useWriteLock>;

const ProviderDialogContext = createContext<{
  close: () => void;
  writeLock: ProviderWriteLock;
  hasOtherDrafts: (id: string) => boolean;
  dirtyIds: ReadonlySet<string>;
} | null>(null);

export function useProviderDialog() {
  return useContext(ProviderDialogContext);
}

export function useProviderWriteLock(): ProviderWriteLock {
  const dialog = useProviderDialog();
  const local = useWriteLock();
  return dialog?.writeLock ?? local;
}

export function ProviderDialogActions({ children }: { children?: ReactNode }) {
  const { t } = useI18n();
  const dialog = useProviderDialog();
  if (dialog === null) return <>{children}</>;
  return (
    <footer data-provider-dialog-actions className="shrink-0 sticky bottom-0 z-10 -mx-5 flex flex-wrap items-center justify-end gap-2 border-t border-hairline bg-panel px-5 py-3 pointer-coarse:[&_button]:min-h-11">
      <button type="button" className={SECONDARY_BUTTON} disabled={dialog.writeLock.busy} onClick={dialog.close}>{t('common.cancel')}</button>
      {children}
    </footer>
  );
}

export function ProviderDialog({ title, mode, onClose, children }: {
  title: string;
  mode: 'add' | 'edit';
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const guard = useDirtyGuard();
  const navigate = useGuardedNavigate();
  const dirtyIds = useRef(new Set<string>());
  const [draftIds, setDraftIds] = useState<ReadonlySet<string>>(() => new Set());
  const writeLock = useWriteLock();
  const { busy, isBusy } = writeLock;
  const [confirming, setConfirming] = useState(false);
  const reportDirty = useCallback((id: string, dirty: boolean) => {
    if (dirty) dirtyIds.current.add(id);
    else dirtyIds.current.delete(id);
    setDraftIds((current) => current.has(id) === dirty ? current : new Set(dirtyIds.current));
    guard?.reportDirty(id, dirty);
  }, [guard?.reportDirty]);
  const close = useCallback(() => {
    if (isBusy()) return;
    if (dirtyIds.current.size > 0) setConfirming(true);
    else onClose();
  }, [isBusy, onClose]);
  const hasOtherDrafts = useCallback((id: string) => [...dirtyIds.current].some((candidate) => candidate !== id), []);
  const context = useMemo(() => ({ close, writeLock, hasOtherDrafts, dirtyIds: draftIds }), [close, writeLock, hasOtherDrafts, draftIds]);

  return (
    <Dialog
      onClose={close}
      ariaLabel={title}
      overlayId="settings-provider-editor"
      overlayData={mode === 'add' ? { 'data-add-connection-panel': '' } : { 'data-edit-connection-panel': '' }}
      stacked
      overlayClassName={DIALOG_SHEET_OVERLAY_CLASS}
      panelClassName={`${DIALOG_PANEL_FRAME} ${DIALOG_PANEL_SIZES.xl} provider-dialog flex max-h-[calc(var(--kiki-visual-height,100dvh)-2rem-var(--kiki-safe-top-inset))] min-h-0 flex-col overflow-hidden px-6 max-md:max-w-none max-md:rounded-b-none max-md:border-x-0 max-md:border-b-0 max-md:pb-[var(--kiki-safe-bottom-inset)]`}
    >
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-hairline px-5 py-3">
        <h2 className="min-w-0 break-words font-display text-[18px] leading-7 font-bold text-ink">{title}</h2>
        <button type="button" disabled={busy} onClick={close} aria-label={t('common.close')}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-ink-faint hover:bg-ink/[0.05] hover:text-ink focus-visible:outline-2 focus-visible:outline-selected-ink pointer-coarse:size-11">
          <Icon name="close" size={16} />
        </button>
      </header>
      <DirtyGuardContext.Provider value={{ ...guard, navigate, reportDirty, dirty: guard?.dirty ?? false }}>
        <ProviderDialogContext.Provider value={context}>
          <div data-provider-dialog-body className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain scroll-pb-24 px-5 pt-4"
            onToggle={(event) => {
              if (event.target instanceof HTMLDetailsElement && event.target.open) {
                event.target.scrollIntoView?.({ block: 'nearest' });
              }
            }}>{children}</div>
        </ProviderDialogContext.Provider>
      </DirtyGuardContext.Provider>
      <ConfirmDialog
        open={confirming}
        title={t('st.dirty.leaveTitle')}
        body={t('st.dirty.leaveBody')}
        confirmLabel={t('st.dirty.leaveConfirm')}
        cancelLabel={t('st.dirty.stay')}
        busy={busy}
        onConfirm={() => { if (!isBusy()) onClose(); }}
        onCancel={() => { if (!isBusy()) setConfirming(false); }}
      />
    </Dialog>
  );
}
