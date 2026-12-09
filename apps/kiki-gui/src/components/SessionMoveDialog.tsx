import { useId, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { MoveSessionRequest, MoveSessionResponse, Session, WorkspaceCatalogEntry } from '@kiki/protocol';
import { errorText } from '@kiki/session-core/i18n';
import { sortWorkspacesByPinnedThenRecency } from '@kiki/session-core/sessions';
import { useI18n } from '../i18n';
import { pushToast } from '../lib/toasts';
import { Dialog, DialogTitle, DIALOG_DEFAULT_PANEL_CLASS } from './Dialog';
import { INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from './ui';

interface SessionMoveDialogProps {
  readonly session: Session;
  readonly scopeId: string;
  readonly listTargets: () => Promise<{ items: WorkspaceCatalogEntry[] }>;
  readonly request: (body: MoveSessionRequest) => Promise<MoveSessionResponse>;
  readonly onClose: () => void;
  readonly onMoved: () => void;
}

export function SessionMoveDialog({ session, scopeId, listTargets, request, onClose, onMoved }: SessionMoveDialogProps) {
  const { t, locale } = useI18n();
  const selectId = useId();
  const [targetId, setTargetId] = useState('');
  const catalog = useQuery({ queryKey: ['workspaces', 'move-targets', scopeId], queryFn: listTargets });
  const targets = sortWorkspacesByPinnedThenRecency(catalog.data?.items ?? []).filter(target => target.id !== session.workspace_id);
  const target = targets.find(item => item.id === targetId);
  const move = useMutation({
    mutationFn: async (workspaceId: string) => {
      const checked = await request({ target_workspace_id: workspaceId, dry_run: true });
      if (checked.blockers.length !== 0) return checked;
      return request({ target_workspace_id: workspaceId });
    },
    onSuccess: (result) => {
      if (!result.moved) return;
      pushToast({ tone: 'success', text: t('menu.moveWorkspaceDone', { workspace: target?.name ?? result.cwd ?? result.target_workspace_id }) });
      onMoved();
    },
  });

  return (
    <Dialog ariaLabel={t('menu.moveWorkspace')} overlayId="session-move" onClose={onClose}
      panelClassName={DIALOG_DEFAULT_PANEL_CLASS} dismissible={!move.isPending}>
      <DialogTitle className="text-[16px] font-medium text-ink">{t('menu.moveWorkspace')}</DialogTitle>
      <form className="mt-4" onSubmit={event => {
        event.preventDefault();
        if (target !== undefined && !move.isPending) move.mutate(target.id);
      }}>
        <label htmlFor={selectId} className="block text-[13px] text-ink-soft">{t('menu.moveWorkspaceTarget')}</label>
        <select id={selectId} value={targetId} disabled={catalog.isPending || targets.length === 0 || move.isPending}
          className={`${INPUT} mt-1 w-full`} onChange={event => { setTargetId(event.target.value); move.reset(); }}>
          <option value="">{t('menu.moveWorkspaceChoose')}</option>
          {targets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        {target !== undefined ? <p className="mt-1 break-all text-[12px] text-ink-soft">{target.root}</p> : null}
        {catalog.isPending ? <p role="status" className="mt-2 text-[13px] text-ink-soft">{t('menu.moveWorkspaceLoading')}</p> : null}
        {catalog.isError || move.isError ? <p role="alert" className="mt-2 text-[13px] text-danger">
          {t('menu.moveWorkspaceFailed', { detail: errorText(locale, catalog.error ?? move.error) })}
        </p> : null}
        {catalog.isSuccess && targets.length === 0 ? <p className="mt-2 text-[13px] text-ink-soft">{t('menu.moveWorkspaceEmpty')}</p> : null}
        {move.data !== undefined && move.data.blockers.length > 0 ? (
          <ul role="alert" className="mt-2 list-disc space-y-1 pl-4 text-[13px] text-danger">
            {move.data.blockers.map(blocker => <li key={blocker}>{t(`menu.moveWorkspaceBlocker.${blocker}`)}</li>)}
          </ul>
        ) : null}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className={SECONDARY_BUTTON} disabled={move.isPending} onClick={onClose}>{t('common.cancel')}</button>
          <button type="submit" className={PRIMARY_BUTTON} disabled={target === undefined || catalog.isError || move.isPending}>
            {t(move.isPending ? 'menu.moveWorkspaceWorking' : 'menu.moveWorkspaceConfirm')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
