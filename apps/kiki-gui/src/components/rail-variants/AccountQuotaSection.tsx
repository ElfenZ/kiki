/**
 * Account quota on the Run page: what each allowed account has left, read from
 * the server's quota cache. Mounting it (switching conversation, tab or agent)
 * never contacts a vendor; only the refresh controls do. Independent of the
 * agent/tree usage scope above it.
 */

import { useContext, useEffect, useState } from 'react';
import { QueryClientContext, useQuery, type QueryClient } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router-dom';

import { errorText } from '@kiki/session-core/i18n';

import { useI18n } from '../../i18n';
import { isPeerConnectionSource } from '../../lib/peerAccess';
import { parsePlaceRoute } from '../../lib/placeRoutes';
import {
  formatQuotaResetDuration,
  formatQuotaResetShort,
  harnessQuotaQueryKey,
  isUnsupportedHarnessQuotaError,
  quotaEngineScopeOf,
  quotaFuelBarClass,
  quotaSettingsHref,
  readCachedHarnessQuota,
  signedOutProviderIds,
} from '../../lib/providerQuota';
import { selectQuotaAccounts, type QuotaAccount, type QuotaAccountWindow } from '../../lib/quotaAccounts';
import {
  providerQuotaQueryKey,
  quotaReadKey,
  readPluginQuotaSource,
  refreshProviderQuotaSource,
  useQuotaReadsInFlight,
  type QuotaReadScope,
} from '../../lib/quotaReads';
import { useOptionalConnection, type ConnectionValue } from '../../state/connection';
import { INSPECTOR_HEAD } from '../agent-panel/InspectorSection';
import { Icon } from '../icons';
import { asConfigRecord } from '../settings/profileEditor/engines';
import { FOCUS_RING } from './shell';

/** Accounts shown before the rest fold behind one control. */
const SHOWN_ACCOUNTS = 3;

const ICON_BUTTON = `flex h-6 w-6 shrink-0 items-center justify-center self-center rounded-md text-ink-faint transition-colors hover:bg-ink/[0.05] hover:text-ink disabled:opacity-50 pointer-coarse:h-9 pointer-coarse:w-9 ${FOCUS_RING}`;
const TEXT_ACTION = `shrink-0 rounded text-ink underline decoration-hairline underline-offset-2 hover:decoration-ink disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:px-2 ${FOCUS_RING}`;

export function AccountQuotaSection({ enabled, className }: { readonly enabled: boolean; readonly className: string }) {
  const connection = useOptionalConnection();
  const queryClient = useContext(QueryClientContext);
  if (connection === null || connection === undefined || queryClient === undefined) return null;
  if (typeof connection.client?.getProviderQuotas !== 'function') return null;
  return (
    <SpaceAccountQuota
      key={`${connection.scopeId}:${connection.meta?.server_id ?? ''}`}
      connection={connection}
      queryClient={queryClient}
      enabled={enabled}
      className={className}
    />
  );
}

/** Cached reads stay put until something invalidates them, so remounting asks for nothing. */
const CACHED = { staleTime: Number.POSITIVE_INFINITY, gcTime: Number.POSITIVE_INFINITY, retry: false, refetchOnWindowFocus: false } as const;

function SpaceAccountQuota({
  connection,
  queryClient,
  enabled,
  className,
}: {
  readonly connection: ConnectionValue;
  readonly queryClient: QueryClient;
  readonly enabled: boolean;
  readonly className: string;
}) {
  const { client, scopeId, meta, connectionSource } = connection;
  const { t, locale } = useI18n();
  const { pathname } = useLocation();
  const serverId = meta?.server_id;
  const scope: QuotaReadScope = { queryClient, scopeId, serverId };
  const pluginApi = client.klient?.rest?.harnessQuota;
  const pluginEnabled = pluginApi !== undefined && !isPeerConnectionSource(connectionSource);

  const snapshotQuery = useQuery({
    queryKey: providerQuotaQueryKey(scopeId),
    queryFn: () => client.getProviderQuotas(),
    enabled,
    ...CACHED,
  });
  const hasSources = (snapshotQuery.data?.sources.length ?? 0) > 0;
  const hasEngines = snapshotQuery.data?.sources.some((source) => source.kind === 'executor') === true;
  const providersQuery = useQuery({ queryKey: ['providers'], queryFn: () => client.listProviders(), enabled: enabled && hasSources, ...CACHED });
  const configQuery = useQuery({ queryKey: ['config'], queryFn: () => client.getConfig(), enabled: enabled && hasEngines, ...CACHED });
  const pluginQuery = useQuery({
    queryKey: harnessQuotaQueryKey(scopeId, serverId),
    queryFn: ({ signal }) => readCachedHarnessQuota(pluginApi, signal),
    enabled: enabled && hasEngines && pluginEnabled,
    ...CACHED,
  });

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => { setNow(Date.now()); }, 60_000);
    return () => { window.clearInterval(timer); };
  }, []);

  const accounts = selectQuotaAccounts({
    sources: snapshotQuery.data?.sources ?? [],
    engineScope: configQuery.data === undefined || configQuery.isError ? undefined : quotaEngineScopeOf(configQuery.data),
    configRaw: asConfigRecord(configQuery.data?.raw),
    pluginSources: pluginQuery.data?.sources ?? [],
    signedOut: signedOutProviderIds(providersQuery.data?.items),
    locale,
    now: Math.max(now, snapshotQuery.dataUpdatedAt, pluginQuery.dataUpdatedAt),
  });

  const inFlight = useQuotaReadsInFlight(queryClient);
  const [failures, setFailures] = useState<Readonly<Record<string, string>>>({});
  const [expanded, setExpanded] = useState(false);

  const isReading = (account: QuotaAccount) =>
    account.read !== undefined && (inFlight.has(quotaReadKey(scope, account.read.kind, account.read.sourceId)) || account.source.refreshing);

  const read = async (target: NonNullable<QuotaAccount['read']>) => {
    const key = `${target.kind}:${target.sourceId}`;
    setFailures(({ [key]: _cleared, ...rest }) => rest);
    try {
      if (target.kind === 'native') await refreshProviderQuotaSource(scope, client, target.sourceId);
      else if (pluginApi !== undefined) await readPluginQuotaSource(scope, pluginApi, target.sourceId);
    } catch (error) {
      setFailures((current) => ({ ...current, [key]: errorText(locale, error) }));
    }
  };

  const refreshAll = () => {
    const targets = new Map<string, NonNullable<QuotaAccount['read']>>();
    for (const account of accounts) {
      if (account.read !== undefined && !account.read.locked) targets.set(`${account.read.kind}:${account.read.sourceId}`, account.read);
    }
    // A source already being read is joined, so this never doubles a request.
    // Everything is inside its retry window: re-read the cache instead.
    if (targets.size === 0) { void snapshotQuery.refetch(); return; }
    for (const target of targets.values()) void read(target);
  };

  const loadFailed = snapshotQuery.isError && !isUnsupportedHarnessQuotaError(snapshotQuery.error);
  if (accounts.length === 0 && !loadFailed) return null;

  const busy = snapshotQuery.isFetching || accounts.some(isReading);
  const nothingLeft = accounts.length > 0 && accounts.every((account) => account.read === undefined || isReading(account));
  const shown = expanded ? accounts : accounts.slice(0, SHOWN_ACCOUNTS);
  const place = parsePlaceRoute(pathname)?.prefix ?? '';

  return (
    <section className={className} data-rail-section="quota" data-rail-quota="" aria-labelledby="rail-quota-title">
      <header className="flex h-9 min-w-0 items-baseline gap-1.5 py-1">
        <h3 id="rail-quota-title" className={`${INSPECTOR_HEAD} min-w-0 truncate leading-7`}>{t('rail.quota.title')}</h3>
        <Link to={`${place}/usage?panel=quota`} data-rail-quota-details="" title={t('rail.quota.details')} aria-label={t('rail.quota.details')} className={ICON_BUTTON}>
          <Icon name="arrowUpRight" size={12} />
        </Link>
        <button
          type="button"
          data-rail-quota-refresh=""
          title={t('rail.quota.refresh')}
          aria-label={t('rail.quota.refresh')}
          disabled={snapshotQuery.isFetching || nothingLeft}
          onClick={refreshAll}
          className={`${ICON_BUTTON} -mr-1 ml-auto`}
        >
          <Icon name="refresh" size={14} className={busy ? 'animate-spin' : undefined} />
        </button>
      </header>
      {loadFailed ? (
        <p role="alert" data-rail-quota-error="" className="flex flex-wrap items-baseline gap-x-2 pb-1 text-[12px] leading-5 text-danger">
          <span>{t('rail.quota.loadFailed')}</span>
          <button type="button" className={TEXT_ACTION} onClick={() => { void snapshotQuery.refetch(); }}>{t('common.retry')}</button>
        </p>
      ) : null}
      {shown.length > 0 ? (
        <ul className="space-y-2.5">
          {shown.map((account) => (
            <AccountRows
              key={account.key}
              account={account}
              now={Math.max(now, snapshotQuery.dataUpdatedAt)}
              reading={isReading(account)}
              failure={account.read === undefined ? undefined : failures[`${account.read.kind}:${account.read.sourceId}`]}
              settingsHref={`${place}${quotaSettingsHref(account.source, providersQuery.data?.items.find((provider) => provider.id === account.source.provider_id))}`}
              onRead={read}
            />
          ))}
        </ul>
      ) : null}
      {accounts.length > SHOWN_ACCOUNTS ? (
        <button
          type="button"
          data-rail-quota-toggle=""
          aria-expanded={expanded}
          onClick={() => { setExpanded((open) => !open); }}
          className={`-mx-1.5 mt-1.5 inline-flex h-7 items-center rounded-md px-1.5 text-[12px] text-ink-faint transition-colors hover:bg-ink/[0.04] hover:text-ink ${FOCUS_RING}`}
        >
          {expanded ? t('rail.quota.less') : t('rail.quota.more', { n: accounts.length - SHOWN_ACCOUNTS })}
        </button>
      ) : null}
    </section>
  );
}

function AccountRows({
  account,
  now,
  reading,
  failure,
  settingsHref,
  onRead,
}: {
  readonly account: QuotaAccount;
  readonly now: number;
  readonly reading: boolean;
  readonly failure: string | undefined;
  readonly settingsHref: string;
  readonly onRead: (target: NonNullable<QuotaAccount['read']>) => Promise<void>;
}) {
  const { t, time } = useI18n();
  const target = account.read;
  const retry = target !== undefined && !target.locked ? (
    <button type="button" data-rail-quota-read={account.key} disabled={reading} className={TEXT_ACTION} onClick={() => { void onRead(target); }}>
      {t(reading ? 'usage.quota.refreshing' : account.status === 'unqueried' ? 'usage.quota.queryNow' : 'common.retry')}
    </button>
  ) : null;
  return (
    <li data-rail-quota-account={account.key} data-quota-status={account.status}>
      <div className="flex min-w-0 items-baseline justify-between gap-2 leading-5">
        <span className="min-w-0 truncate text-[12.5px] text-ink" title={[account.name, account.detail].filter(Boolean).join(' · ')}>{account.name}</span>
        {account.updatedAt !== undefined ? (
          <span data-rail-quota-updated="" className="shrink-0 text-[11px] text-ink-faint">
            {account.status === 'stale' ? <span className="mr-1 text-amber-ink">{t('rail.quota.stale')} ·</span> : null}
            {t('usage.quota.asOf', { time: time.relativeTime(account.updatedAt) })}
          </span>
        ) : null}
      </div>
      {account.windows.map((window) => <WindowRow key={window.key} window={window} now={now} />)}
      {account.status === 'unqueried' || account.status === 'empty' || account.status === 'error' ? (
        <p className="flex flex-wrap items-baseline gap-x-2 text-[12px] leading-5 text-ink-faint">
          <span className={account.status === 'error' ? 'text-danger' : undefined}>
            {t(account.status === 'unqueried' ? 'usage.quota.notQueried' : account.status === 'empty' ? 'rail.quota.empty' : 'rail.quota.failed')}
          </span>
          {account.status === 'empty' ? null : retry}
        </p>
      ) : null}
      {account.status === 'signed_out' ? (
        <p className="flex flex-wrap items-baseline gap-x-2 text-[12px] leading-5">
          <span className="text-amber-ink">{t('usage.quota.status.auth_required')}</span>
          <Link to={settingsHref} className={TEXT_ACTION}>{t('usage.quota.action.settings')}</Link>
        </p>
      ) : null}
      {failure !== undefined && account.status !== 'error' ? (
        <p role="alert" className="flex flex-wrap items-baseline gap-x-2 text-[12px] leading-5 text-danger">
          <span className="min-w-0 truncate" title={failure}>{t('rail.quota.failed')}</span>
          {retry}
        </p>
      ) : null}
    </li>
  );
}

function WindowRow({ window, now }: { readonly window: QuotaAccountWindow; readonly now: number }) {
  const { t, locale } = useI18n();
  const value = window.value === undefined
    ? t('usage.quota.status.unknown')
    : window.used === true ? t('usage.quota.value.used', { value: window.value }) : window.value;
  const reset = formatQuotaResetShort(window.resetAt, now);
  const resetFull = formatQuotaResetDuration(window.resetAt, locale, now);
  const percent = window.remainingPercent;
  const valueTone = window.value === undefined || window.stale ? 'text-ink-faint' : 'text-ink';

  if (percent === undefined) {
    return (
      <div data-rail-quota-window="" className="flex min-w-0 items-baseline justify-between gap-2 text-[12px] leading-5">
        <span className="min-w-0 truncate text-ink-soft" title={window.label}>{window.label}</span>
        <span className={`shrink-0 tabular-nums ${valueTone}`}>{value}</span>
      </div>
    );
  }
  return (
    <div data-rail-quota-window="" className="grid grid-cols-[minmax(0,5rem)_minmax(2rem,1fr)_2.5rem_3.75rem] items-center gap-x-2 text-[12px] leading-5">
      <span className="min-w-0 truncate text-ink-soft" title={window.label}>{window.label}</span>
      <span
        role="meter"
        aria-label={window.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
        aria-valuetext={value}
        className="h-1 overflow-hidden rounded-full bg-ink/[0.08]"
      >
        <span
          className={`block h-full rounded-full ${window.stale ? 'bg-ink/25' : quotaFuelBarClass(percent)}`}
          style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
        />
      </span>
      <span className={`text-right tabular-nums ${valueTone}`}>{value}</span>
      <span className="truncate text-right text-[11px] tabular-nums text-ink-faint" title={resetFull === undefined ? undefined : t('usage.quota.stripReset', { time: resetFull })}>
        {reset}
      </span>
    </div>
  );
}
