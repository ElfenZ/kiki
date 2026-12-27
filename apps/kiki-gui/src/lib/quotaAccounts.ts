/**
 * What the inspector rail lists under Account quota: only sources this space is
 * allowed to query, read from the cache. Accounts are identified by the source
 * that serves them (plus the plugin's account id), never by display name.
 */

import type { Locale } from '@kiki/session-core/i18n';
import type { ExecutorCatalogItem, ExecutorDiscoveryResponse } from '@kiki/protocol';

import { ANTIGRAVITY_ID, discoveryOf } from './engineDiscovery';

import {
  compactQuotaMeterLabel,
  effectiveEngineQuotaSourceOf,
  formatHarnessQuotaReading,
  formatWindowPeriod,
  groupHarnessQuotaReadings,
  isEngineInQuotaScope,
  pluginQuotaRefreshAfter,
  meterRemainingPercent,
  pluginQuotaSnapshotStatus,
  type PluginHarnessQuotaSnapshot,
  type ProviderQuotaMeter,
  type ProviderQuotaSource,
  type QuotaEngineScope,
} from './providerQuota';
import { meterPrimaryReading, normalizeMeterLabel } from '../components/usage/quota/quotaModel';
import { asConfigRecord, configuredEngineDescriptors } from '../components/settings/profileEditor/engines';

export const OFFICIAL_ANTIGRAVITY_QUOTA = `official:${ANTIGRAVITY_ID}`;

export type QuotaAccountStatus = 'ready' | 'stale' | 'unqueried' | 'empty' | 'error' | 'signed_out';

export interface QuotaAccountWindow {
  readonly key: string;
  readonly label: string;
  /** Absent for balances and unbounded counts: they get no bar. */
  readonly remainingPercent?: number;
  /** Undefined when the source did not report a number; never read as zero. */
  readonly value?: string;
  readonly used?: boolean;
  readonly resetAt?: string;
  readonly stale: boolean;
}

export interface QuotaAccount {
  readonly key: string;
  readonly name: string;
  /** The account identifier or source behind the name. */
  readonly detail: string;
  readonly status: QuotaAccountStatus;
  readonly windows: readonly QuotaAccountWindow[];
  readonly updatedAt?: string;
  /** Set when a manual read is allowed for this account right now or later. */
  readonly read?: {
    readonly kind: 'native' | 'plugin';
    readonly sourceId: string;
    readonly refreshAfter?: number;
    readonly automaticRefreshAfter?: number;
  };
  readonly source: ProviderQuotaSource;
}

export function isQuotaAccountReadLocked(target: NonNullable<QuotaAccount['read']>, now: number): boolean {
  return target.refreshAfter !== undefined && target.refreshAfter > now;
}

export interface SelectQuotaAccountsInput {
  readonly sources: readonly ProviderQuotaSource[];
  /** Undefined while settings are unknown (loading or unreadable): no engine is listed then. */
  readonly engineScope: QuotaEngineScope | undefined;
  readonly configRaw: Readonly<Record<string, unknown>> | undefined;
  readonly discovery: ExecutorDiscoveryResponse | undefined;
  readonly executors: readonly ExecutorCatalogItem[];
  readonly antigravityLogin: Readonly<Record<string, { readonly signedIn: boolean; readonly expired: boolean }>>;
  readonly pluginSources: readonly PluginHarnessQuotaSnapshot[];
  readonly signedOut: ReadonlySet<string>;
  readonly locale: Locale;
  readonly now: number;
}

function passed(iso: string | undefined, now: number): boolean {
  if (iso === undefined) return false;
  const at = Date.parse(iso);
  return Number.isFinite(at) && at <= now;
}

function nativeWindow(meter: ProviderQuotaMeter, sourceStale: boolean, locale: Locale, now: number): QuotaAccountWindow {
  const period = meter.window?.label ?? formatWindowPeriod(meter.window?.duration_seconds);
  const { title, periodSuffix } = compactQuotaMeterLabel(meter.label, period);
  const label = [normalizeMeterLabel(title, locale).display, periodSuffix].filter(Boolean).join(' · ');
  const failed = meter.status === 'error' || meter.status === 'auth_required';
  const reading = meterPrimaryReading(meter, '');
  const percent = failed || reading.unknown ? undefined : meterRemainingPercent(meter);
  return {
    key: meter.id,
    label,
    remainingPercent: percent,
    // Credit pools print "left / total" first and the share second; a bar row wants the share.
    value: failed || reading.unknown ? undefined : meter.unit === 'money' || percent === undefined ? reading.primaryText : reading.secondaryText ?? reading.primaryText,
    used: reading.isUsedAmount === true,
    resetAt: meter.window?.reset_at,
    stale: sourceStale || failed || meter.status === 'stale' || passed(meter.window?.reset_at, now),
  };
}

export function isAntigravityQuotaExecutor(raw: SelectQuotaAccountsInput['configRaw'], id: string): boolean {
  return id === ANTIGRAVITY_ID || executorInstance(raw, id)?.['source_executor'] === ANTIGRAVITY_ID;
}

function executorInstance(raw: SelectQuotaAccountsInput['configRaw'], id: string) {
  return asConfigRecord(asConfigRecord(raw?.['agent_executor_instances'])?.[id]);
}

export function isPluginQuotaTarget(source: ProviderQuotaSource): boolean {
  return source.kind === 'provider' && source.id.startsWith('plugin-quota:');
}

/** The server emits this row when a provider plugin lists no usable account. */
export function isPluginQuotaPlaceholder(source: ProviderQuotaSource): boolean {
  return isPluginQuotaTarget(source) && /^plugin-quota:[^/]+\/[^/]+:signin$/.test(source.id);
}

function nativeAccount(source: ProviderQuotaSource, input: SelectQuotaAccountsInput): QuotaAccount {
  const signedOut = source.status === 'auth_required'
    || (source.kind === 'provider' && input.signedOut.has(source.provider_id))
    || (source.kind === 'executor' && input.antigravityLogin[source.provider_id]?.signedIn === false);
  const stale = source.status === 'stale' || source.status === 'error' || passed(source.stale_at, input.now);
  const windows = signedOut ? [] : source.meters.map((meter) => nativeWindow(meter, stale, input.locale, input.now));
  const status: QuotaAccountStatus = signedOut
    ? 'signed_out'
    : source.status === 'error'
      ? 'error'
      : windows.length > 0
        ? (windows.some((window) => window.stale) ? 'stale' : 'ready')
        : source.checked_at === undefined && source.data_as_of === undefined ? 'unqueried' : 'empty';
  return {
    key: source.id,
    name: source.label,
    detail: source.account_label,
    status,
    windows,
    updatedAt: signedOut ? undefined : source.data_as_of ?? source.checked_at,
    read: signedOut ? undefined : {
      kind: 'native', sourceId: source.id,
      refreshAfter: source.refresh_after === undefined ? undefined : Date.parse(source.refresh_after),
    },
    source,
  };
}

function pluginAccounts(
  snapshot: PluginHarnessQuotaSnapshot,
  engine: ProviderQuotaSource,
  input: SelectQuotaAccountsInput,
  readAllowed = true,
): readonly QuotaAccount[] {
  const state = pluginQuotaSnapshotStatus(snapshot, engine.provider_id, undefined, input.now);
  const read = readAllowed ? {
    kind: 'plugin' as const, sourceId: snapshot.id, automaticRefreshAfter: pluginQuotaRefreshAfter(snapshot),
  } : undefined;
  const groups = state === 'error' ? [] : groupHarnessQuotaReadings(snapshot.readings ?? []);
  if (groups.length === 0) {
    return [{
      key: snapshot.id,
      name: snapshot.label,
      detail: engine.label,
      status: state === 'error' ? 'error' : snapshot.readAt === undefined && snapshot.readings === undefined ? 'unqueried' : 'empty',
      windows: [],
      updatedAt: snapshot.readAt,
      read,
      source: engine,
    }];
  }
  return groups.map((group) => {
    const windows = group.readings.map((reading, index): QuotaAccountWindow => {
      const value = formatHarnessQuotaReading(reading);
      const pool = reading.pool ?? (reading.modelIds?.length === 1 ? reading.modelIds[0] : undefined);
      return {
        key: `${pool ?? ''}\0${reading.window ?? ''}\0${index}`,
        label: [pool, reading.window].filter(Boolean).join(' · ') || snapshot.label,
        remainingPercent: value.kind === 'known' ? value.remainingPercent : undefined,
        value: value.kind === 'known' ? value.value : undefined,
        resetAt: reading.resetAt,
        stale: state === 'expired' || passed(reading.resetAt, input.now),
      };
    });
    return {
      key: `${snapshot.id}#${group.accountId}`,
      name: group.accountLabel,
      detail: `${snapshot.label} · ${group.accountId}`,
      status: windows.some((window) => window.stale) ? 'stale' : 'ready',
      windows,
      updatedAt: group.readings.find((reading) => reading.readAt !== undefined)?.readAt ?? snapshot.readAt,
      read,
      source: engine,
    };
  });
}

export function selectQuotaAccounts(input: SelectQuotaAccountsInput): readonly QuotaAccount[] {
  const providers: QuotaAccount[] = [];
  const engines: QuotaAccount[] = [];
  const services: QuotaAccount[] = [];
  const seenPluginSources = new Set<string>();
  for (const source of input.sources) {
    if (!source.enabled) continue;
    if (source.kind !== 'executor') {
      if (!source.supported) continue;
      (source.kind === 'external_service' ? services : providers).push(nativeAccount(source, input));
      continue;
    }
    const id = source.provider_id;
    const { engineScope } = input;
    if (engineScope === undefined || !isEngineInQuotaScope(id, engineScope)) continue;
    const discovery = discoveryOf(input.discovery, id);
    const catalog = input.executors.find((entry) => entry.id === id);
    if (discovery?.status === 'missing' || catalog?.configuration_issue !== undefined) continue;
    const matching = input.pluginSources.filter((entry) => entry.engineIds.includes(id));
    const selected = effectiveEngineQuotaSourceOf(input.configRaw, source, matching);
    if (selected === '') {
      const configured = asConfigRecord(configuredEngineDescriptors({ raw: input.configRaw })?.[id]);
      const customCatalogReady = discovery === undefined && catalog?.status === 'ready'
        && (configured !== undefined || executorInstance(input.configRaw, id) !== undefined);
      if (source.supported && (discovery?.status === 'installed' || customCatalogReady)) engines.push(nativeAccount(source, input));
      continue;
    }
    const snapshot = matching.find((entry) => entry.id === selected);
    if (snapshot === undefined || seenPluginSources.has(snapshot.id)) continue;
    seenPluginSources.add(snapshot.id);
    if (snapshot.id !== OFFICIAL_ANTIGRAVITY_QUOTA) {
      engines.push(...pluginAccounts(snapshot, source, input));
      continue;
    }
    // The official aggregate visits every profile, but its collector returns
    // before any vendor request for non-OAuth profiles.
    const candidates = input.sources.filter((entry) => entry.kind === 'executor' && entry.supported
      && isAntigravityQuotaExecutor(input.configRaw, entry.provider_id));
    const eligible = candidates.filter((entry) => entry.enabled
      && isEngineInQuotaScope(entry.provider_id, engineScope)
      && discoveryOf(input.discovery, entry.provider_id)?.status === 'installed');
    if (eligible.length === 0) continue;
    const accountIds = new Set(eligible.map((entry) => executorInstance(input.configRaw, entry.provider_id)?.['quota_account_id'] ?? entry.provider_id));
    const allowed = eligible.length === candidates.length && eligible.every((entry) => {
      const login = input.antigravityLogin[entry.provider_id];
      return login?.signedIn === true && !login.expired && entry.status !== 'auth_required';
    });
    const readings = snapshot.readings?.filter((reading) => accountIds.has(reading.accountId));
    engines.push(...pluginAccounts({ ...snapshot, readings }, source, input, allowed));
  }
  const all = [...providers, ...engines, ...services];
  // Accounts with something to read come first, so the folded list shows numbers.
  const informative = (account: QuotaAccount) => account.windows.length > 0 || account.status === 'error' || account.status === 'signed_out';
  return [...all.filter(informative), ...all.filter((account) => !informative(account))];
}
