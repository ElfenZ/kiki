import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';

import { useI18n } from '../i18n';
import { ConfirmDialog } from './ConfirmDialog';
import { Dialog, DIALOG_PANEL_BASE, DIALOG_PANEL_SIZES, DIALOG_SHEET_OVERLAY_CLASS } from './Dialog';
import { DirtyGuardContext, useDirtyGuard, useGuardedNavigate } from './dirtyGuard';
import { Icon } from './icons';
import { SECONDARY_BUTTON } from './ui';

const ProviderDialogContext = createContext<{
  close: () => void;
  setBusy: (busy: boolean) => void;
  hasOtherDrafts: (id: string) => boolean;
  busy: boolean;
} | null>(null);

export function useProviderDialog() {
  return useContext(ProviderDialogContext);
}

export function ProviderDialogActions({ children }: { children?: ReactNode }) {
  const { t } = useI18n();
  const dialog = useProviderDialog();
  if (dialog === null) return <>{children}</>;
  return (
    <footer className="sticky bottom-0 z-10 -mx-5 flex flex-wrap items-center justify-end gap-2 border-t border-hairline bg-panel px-5 py-3">
      <button type="button" className={SECONDARY_BUTTON} disabled={dialog.busy} onClick={dialog.close}>{t('common.cancel')}</button>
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
  const busyRef = useRef(false);
  const [busy, setBusyState] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const reportDirty = useCallback((id: string, dirty: boolean) => {
    if (dirty) dirtyIds.current.add(id);
    else dirtyIds.current.delete(id);
    guard?.reportDirty(id, dirty);
  }, [guard?.reportDirty]);
  const close = useCallback(() => {
    if (busyRef.current) return;
    if (dirtyIds.current.size > 0) setConfirming(true);
    else onClose();
  }, [onClose]);
  const setBusy = useCallback((value: boolean) => { busyRef.current = value; setBusyState(value); }, []);
  const hasOtherDrafts = useCallback((id: string) => [...dirtyIds.current].some((candidate) => candidate !== id), []);
  const context = useMemo(() => ({ close, setBusy, busy, hasOtherDrafts }), [close, setBusy, busy, hasOtherDrafts]);

  return (
    <Dialog
      onClose={close}
      ariaLabel={title}
      overlayId="settings-provider-editor"
      overlayData={mode === 'add' ? { 'data-add-connection-panel': '' } : { 'data-edit-connection-panel': '' }}
      stacked
      overlayClassName={DIALOG_SHEET_OVERLAY_CLASS}
      panelClassName={`${DIALOG_PANEL_BASE} ${DIALOG_PANEL_SIZES.lg} flex max-h-[calc(var(--kiki-visual-height,100dvh)-2rem-var(--kiki-safe-top-inset))] min-h-0 flex-col overflow-hidden p-0 max-md:max-w-none max-md:rounded-b-none max-md:border-x-0 max-md:border-b-0 max-md:pb-[var(--kiki-safe-bottom-inset)]`}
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
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain scroll-pb-24 px-5 pt-4">{children}</div>
        </ProviderDialogContext.Provider>
      </DirtyGuardContext.Provider>
      <ConfirmDialog
        open={confirming}
        title={t('st.dirty.leaveTitle')}
        body={t('st.dirty.leaveBody')}
        confirmLabel={t('st.dirty.leaveConfirm')}
        cancelLabel={t('st.dirty.stay')}
        onConfirm={onClose}
        onCancel={() => setConfirming(false)}
      />
    </Dialog>
  );
}
