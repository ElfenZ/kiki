import { useContext, useEffect } from 'react';
import { QueryClientContext, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router-dom';
import type { LocalHeavyTaskSnapshot } from '@kiki/protocol';
import { useI18n } from '../i18n';
import { useConnection, useOptionalConnection } from '../state/connection';
import { parsePlaceRoute } from '../lib/placeRoutes';
import { useElapsedSince } from './RelativeTime';
import { SECONDARY_BUTTON } from './ui';

function useLocalHeavyTasks(sessionId?: string) {
  const { client, klient, scopeId } = useConnection();
  const queryClient = useQueryClient();
  const available = typeof client.getLocalHeavyTasks === 'function';
  useEffect(() => {
    if (!available || klient?.events === undefined) return;
    const subscription = klient.events.on('config.sectionChanged', ({ domain }) => {
      if (domain !== 'localHeavyTasks') return;
      void queryClient.invalidateQueries({ queryKey: ['local-heavy-tasks', scopeId, sessionId] });
      void queryClient.invalidateQueries({ queryKey: ['config'] });
    });
    return () => subscription.dispose();
  }, [available, klient, queryClient, scopeId, sessionId]);
  return useQuery({
    queryKey: ['local-heavy-tasks', scopeId, sessionId],
    queryFn: () => client.getLocalHeavyTasks(sessionId),
    enabled: available,
    retry: false,
    refetchInterval: ({ state }) => {
      if (state.status === 'error' || state.data === undefined) return false;
      if (state.data.active > 0 || state.data.queued > 0) return 1000;
      return state.data.enabled ? 5000 : false;
    },
  });
}

type Item = LocalHeavyTaskSnapshot['items'][number];

function QueueCancel({ item }: { item: Item }) {
  const { client, scopeId } = useConnection();
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const retryCleanup = item.phase === 'cleaning';
  const cancel = useMutation({
    mutationFn: () => client.cancelTask(item.sessionId, item.taskId, {
      agent_id: item.agentId,
      cleanup_only: retryCleanup ? true : undefined,
      queued_only: retryCleanup ? undefined : true,
    }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['local-heavy-tasks', scopeId] });
      void queryClient.invalidateQueries({ queryKey: ['session-tasks', item.sessionId] });
      void queryClient.invalidateQueries({ queryKey: ['session-task', item.sessionId, item.taskId] });
    },
  });
  return <span className="inline-flex flex-wrap items-center gap-1">
    <button type="button" className={SECONDARY_BUTTON} disabled={cancel.isPending || (!retryCleanup && cancel.isSuccess)} onClick={() => cancel.mutate()}>
      {t(retryCleanup ? cancel.isPending ? 'localHeavy.retryingCleanup' : 'localHeavy.retryCleanup' : cancel.isPending ? 'tasks.stopping' : 'localHeavy.cancel')}
    </button>
    {cancel.isError ? <span role="alert" className="text-[12px] text-danger">{t(retryCleanup ? 'localHeavy.cleanupError' : 'localHeavy.cancelError')}</span> : null}
  </span>;
}

export function QueueWait({ queuedAt }: { queuedAt: number }) {
  const { t, time } = useI18n();
  const elapsed = useElapsedSince(queuedAt);
  const duration = time.formatDuration(Math.floor((elapsed ?? 0) / 1000) * 1000);
  return <span>{t('localHeavy.waiting', { duration })}</span>;
}

export function LocalHeavyTasksStatus({ sessionId, linkToRun = false }: { sessionId?: string; linkToRun?: boolean }) {
  const connection = useOptionalConnection();
  const queryClient = useContext(QueryClientContext);
  if (connection === null || queryClient === undefined) return null;
  return <ConnectedLocalHeavyTasksStatus key={`${connection.scopeId}:${sessionId ?? ''}`} sessionId={sessionId} linkToRun={linkToRun} />;
}

function ConnectedLocalHeavyTasksStatus({ sessionId, linkToRun }: { sessionId?: string; linkToRun: boolean }) {
  const { t } = useI18n();
  const { pathname } = useLocation();
  const { data, isError } = useLocalHeavyTasks(sessionId);
  const place = parsePlaceRoute(pathname)?.prefix ?? '';
  if (isError || data === undefined || (!data.enabled && data.active + data.queued === 0 && sessionId !== undefined)) return null;
  const hidden = data.active + data.queued - data.items.length;
  return <section data-local-heavy-task-status className="min-w-0 space-y-2 rounded-lg border border-hairline px-3 py-2" aria-label={t('localHeavy.title')}>
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-[13px]">
      <h3 className="font-medium text-ink">{t('localHeavy.title')}</h3>
      <span className="tabular-nums text-ink-soft">
        {data.enabled ? t('localHeavy.counts', { active: data.active, limit: data.maxConcurrent, queued: data.queued })
          : t('localHeavy.offCounts', { active: data.active, queued: data.queued })}
      </span>
    </div>
    {data.items.length > 0 ? <ul className="divide-y divide-hairline">
      {data.items.map((item) => <li key={item.taskId} data-local-heavy-task-phase={item.phase}
        className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 py-1.5 text-[12px] text-ink-soft">
        <div className="min-w-0">
          <Link className="break-words rounded text-ink hover:underline focus-visible:outline-2 focus-visible:outline-selected-ink"
            to={`${place}/s/${encodeURIComponent(item.sessionId)}`}>{item.sessionTitle || t('localHeavy.openSession')}</Link>
          <p className="break-all font-mono text-ink-soft">{item.taskId}</p>
          <p>{t(`localHeavy.phase.${item.phase}`)} · {t(`localHeavy.reason.${item.reason}`)}
            {item.phase === 'queued' ? <> · <QueueWait queuedAt={item.queuedAt} /></> : null}
          </p>
        </div>
        {item.canCancel === true || item.canRetryCleanup === true ? <QueueCancel item={item} /> : null}
      </li>)}
    </ul> : null}
    {hidden > 0 ? <p className="text-[12px] text-ink-soft">{t('localHeavy.otherSessions', { count: hidden })}</p> : null}
    {linkToRun && sessionId !== undefined && data.items.length > 0 ? (
      <Link className="inline-block rounded text-[12px] text-selected-ink hover:underline focus-visible:outline-2 focus-visible:outline-selected-ink"
        to={`${place}/usage?panel=realtime`}>{t('localHeavy.openRun')}</Link>
    ) : null}
  </section>;
}

export function LocalHeavyToolQueue({ sessionId, agentId, toolCallId }: { sessionId: string; agentId: string; toolCallId: string }) {
  const connection = useOptionalConnection();
  const queryClient = useContext(QueryClientContext);
  if (connection === null || queryClient === undefined) return null;
  return <ConnectedLocalHeavyToolQueue key={connection.scopeId} sessionId={sessionId} agentId={agentId} toolCallId={toolCallId} />;
}

function ConnectedLocalHeavyToolQueue({ sessionId, agentId, toolCallId }: { sessionId: string; agentId: string; toolCallId: string }) {
  const { t } = useI18n();
  const { data, isError } = useLocalHeavyTasks(sessionId);
  const item = isError ? undefined : data?.items.find((candidate) => candidate.agentId === agentId && candidate.toolCallId === toolCallId && candidate.phase === 'queued');
  if (item === undefined) return null;
  return <span data-local-heavy-tool-queue className="flex flex-wrap items-center gap-1.5 text-[12px] text-ink-soft">
    <span>{t('localHeavy.phase.queued')} · {t(`localHeavy.reason.${item.reason}`)} · <QueueWait queuedAt={item.queuedAt} /></span>
    {item.canCancel === true ? <QueueCancel item={item} /> : null}
  </span>;
}
