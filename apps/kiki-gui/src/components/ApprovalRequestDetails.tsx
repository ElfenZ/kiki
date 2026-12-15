import { useId, useState } from 'react';
import type { ApprovalRequest } from '@kiki/protocol';

import { useI18n } from '../i18n';
import { approvalCommand, isNativeBash } from '../lib/approvalSubmission';
import { copyTextToClipboard } from '../lib/clipboard';
import { pushToast } from '../lib/toasts';
import { APPROVAL_DETAIL_WELL } from './approvalDisplay';

const ACTION = 'inline-flex min-h-8 pointer-coarse:min-h-11 items-center rounded-md px-2 text-[12px] text-ink-soft hover:bg-ink/[0.05] focus-visible:outline-2 focus-visible:outline-selected-ink disabled:opacity-60';

export function ApprovalRequestDetails({ request, originName, ready, loading, retry, open }: {
  request: ApprovalRequest;
  originName?: string;
  ready: boolean;
  loading?: boolean;
  retry?: () => void;
  open?: () => void;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const commandId = useId();
  const bash = isNativeBash(request);
  const command = ready ? approvalCommand(request) : undefined;
  const risk = request.risk;
  if (!bash && risk === undefined && command === undefined) return null;
  const cwd = request.command_context?.cwd ?? command?.cwd;
  const agent = originName ?? request.agent_id;
  const long = command !== undefined && (command.command.length > 280 || command.command.split('\n', 5).length > 4);
  return (
    <div data-approval-request-details className="my-2 min-w-0 space-y-1.5 text-[12px] leading-relaxed text-ink-soft" aria-busy={loading || undefined}>
      <p data-approval-risk={risk?.kind ?? 'confirmation'} className={risk === undefined ? undefined : 'font-medium text-danger'}>
        {risk === undefined ? t('ia.risk.confirmation') : t(`ia.risk.${risk.kind}`)}
        {risk?.category ? <span className="ml-1 break-all font-mono">{risk.category}</span> : null}
      </p>
      {risk?.fragment && ready ? <p className="break-all">{t('ia.risk.trigger')} <code>{risk.fragment}</code></p> : null}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
        <dt>{t('ia.detail.executor')}</dt><dd className="break-all">{agent ?? t('ia.detail.unknown')}</dd>
        {bash || cwd !== undefined ? <><dt>{t('ia.detail.cwd')}</dt><dd className="break-all font-mono">{cwd ?? t('ia.detail.unknown')}</dd></> : null}
        {bash ? <><dt>{t('ia.detail.runtime')}</dt><dd className="break-all font-mono">{request.command_context?.runtime ?? t('ia.detail.unknown')}</dd></> : null}
        {risk?.targets?.length || risk?.kind === 'dangerous_bash' ? <>
          <dt>{t('ia.detail.target')}</dt>
          <dd className="break-all">{ready && risk.targets?.length ? <ul className="font-mono">{risk.targets.map((target, i) => <li key={i}>{target}</li>)}</ul> : t('ia.detail.targetUnknown')}</dd>
        </> : null}
      </dl>
      {command !== undefined ? <>
        {bash ? <p>{t('ia.command.wholeOperation')}</p> : null}
        <div className="flex flex-wrap items-center gap-1">
          {long ? <button type="button" className={ACTION} aria-controls={commandId} aria-expanded={expanded} onClick={() => { setExpanded(!expanded); }}>
            {t(expanded ? 'ia.command.collapse' : 'ia.command.expand')}
          </button> : null}
          <button type="button" className={ACTION} onClick={() => {
            void copyTextToClipboard(command.command).then(
              () => pushToast({ tone: 'success', text: t('ia.command.copied') }),
              () => pushToast({ tone: 'error', text: t('ia.command.copyFailed') }),
            );
          }}>{t('ia.command.copy')}</button>
        </div>
        <pre id={commandId} data-approval-command aria-label={t('ia.detail.command')} tabIndex={0}
          className={`${APPROVAL_DETAIL_WELL.replace('max-h-64', '')} ${!expanded && long ? 'max-h-28' : 'max-h-[min(60vh,32rem)]'} [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-selected-ink`}>
          {command.command}
        </pre>
      </> : bash ? <>
        <p role="status" className="text-danger">{t('ia.command.incomplete')}{loading ? ` ${t('ia.command.loading')}` : ''}</p>
        <div className="flex flex-wrap gap-1">
          {retry === undefined ? null : <button type="button" disabled={loading} className={ACTION} onClick={retry}>{t('ia.command.retry')}</button>}
          {open === undefined ? null : <button type="button" className={ACTION} onClick={open}>{t('activity.reviewInThread')}</button>}
        </div>
      </> : null}
    </div>
  );
}
