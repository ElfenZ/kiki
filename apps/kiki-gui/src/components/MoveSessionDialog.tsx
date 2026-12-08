import { useEffect, useState } from 'react';
import type { HttpRestFacade } from '@kiki/klient';
import type { MoveSessionResponse, Session, Workspace } from '@kiki/protocol';
import { errorText } from '@kiki/session-core/i18n';
import { useHost } from '../host';
import { useI18n } from '../i18n';
import { pushToast } from '../lib/toasts';
import { Dialog } from './Dialog';
import { SearchableSelect } from './SearchableSelect';
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from './ui';

export function MoveSessionDialog({ session, rest, onClose, onMoved }: {
  session: Session;
  rest: HttpRestFacade;
  onClose: () => void;
  onMoved: () => void;
}) {
  const { t, locale } = useI18n();
  const { pickDirectory } = useHost();
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [target, setTarget] = useState('');
  const [confirmedCwd, setConfirmedCwd] = useState('');
  const [result, setResult] = useState<MoveSessionResponse>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    void rest.workspaces.list().then(({ items }) => { if (current) setWorkspaces(items); }, (cause: unknown) => {
      if (current) setError(errorText(locale, cause));
    });
    return () => { current = false; };
  }, [rest, locale]);

  const changeTarget = (id: string) => {
    setTarget(id);
    setResult(undefined);
    setConfirmedCwd('');
    setError(undefined);
  };
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try { await action(); }
    catch (cause) { setError(errorText(locale, cause)); }
    finally { setBusy(false); }
  }
  const submit = async (dryRun: boolean) => {
    const outcome = await rest.sessions.moveSession(session.id, { target_workspace_id: target, dry_run: dryRun, confirm_cwd: (!dryRun ? result?.cwd : undefined) ?? (confirmedCwd || undefined) });
    setResult(outcome);
    if (outcome.status === 'moved') {
      onMoved();
      onClose();
      pushToast({ tone: 'success', text: t('moveWorkspace.done') });
    }
  };
  return (
    <Dialog onClose={onClose} dismissible={!busy} ariaLabel={t('menu.moveWorkspace')} overlayId="move-session-workspace">
      <h2 className="mb-4 text-lg font-semibold">{t('menu.moveWorkspace')}</h2>
      <div className="flex flex-col gap-3">
        <SearchableSelect id="move-session-workspace-select" value={target} onChange={changeTarget} disabled={busy}
          ariaLabel={t('new.workspace')} emptyText={t('hero.chooseWorkspace')}
          options={workspaces.filter((workspace) => workspace.id !== session.workspace_id).map((workspace) => ({ value: workspace.id, label: workspace.name, hint: workspace.root }))} />
        {pickDirectory !== undefined ? <button type="button" disabled={busy} className={SECONDARY_BUTTON} onClick={() => { void run(async () => {
          const root = await pickDirectory();
          if (root === null) return;
          const workspace = await rest.workspaces.create({ root });
          setWorkspaces((previous) => [...previous.filter((item) => item.id !== workspace.id), workspace]);
          changeTarget(workspace.id);
        }); }}>{t('moveWorkspace.register')}</button> : null}
        {result?.cwd !== undefined ? <p className="break-all text-sm">{t('moveWorkspace.cwd', { cwd: result.cwd })}</p> : null}
        {result?.blockers.length ? <ul role="alert" className="text-sm text-danger">
          {result.blockers.map(({ code, members }) => <li key={code}>{t(`moveWorkspace.blocker.${code}`)}{members?.length ? ` (${members.join(', ')})` : ''}</li>)}
        </ul> : null}
        {result?.blockers.some(({ code }) => code === 'confirm_cwd_required') || confirmedCwd !== '' ? (
          <input aria-label={t('moveWorkspace.confirmCwd')} placeholder={t('moveWorkspace.confirmCwd')} value={confirmedCwd} disabled={busy}
            className="rounded-md border border-hairline bg-paper p-2" onChange={(event) => { setConfirmedCwd(event.target.value); setResult(undefined); }} />
        ) : null}
        {error !== undefined ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
          <button type="button" className={PRIMARY_BUTTON} disabled={busy || target === ''}
            onClick={() => { void run(() => submit(result?.status !== 'ready' && result?.status !== 'publication_pending')); }}>{t(result?.status === 'ready' ? 'moveWorkspace.confirm' : result?.status === 'publication_pending' ? 'common.retry' : 'moveWorkspace.preview')}</button>
        </div>
      </div>
    </Dialog>
  );
}
