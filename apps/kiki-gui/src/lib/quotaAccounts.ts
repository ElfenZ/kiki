/**
 * What the inspector rail lists under Account quota: only sources this space is
 * allowed to query, read from the cache. Accounts are identified by the source
 * that serves them (plus the plugin's account id), never by display name.
 */

import type { Locale } from '@kiki/session-core/i18n';

import {
  compactQuotaMeterLabel,
  effectiveEngineQuotaSourceOf,
  formatHarnessQuotaReading,
  formatWindowPeriod,
  groupHarnessQuotaReadings,
  isEngineInQuotaScope,
  isSourceRefreshable,
  meterRemainingPercent,
  pluginQuotaSnapshotStatus,
  type PluginHarnessQuotaSnapshot,
  type ProviderQuotaMeter,
  type ProviderQuotaSource,
  type QuotaEngineScope,
} from './providerQuota';
import { meterPrimaryReading, normalizeMeterLabel } from '../components/usage/quota/quotaModel';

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
  readonly read?: { readonly kind: 'native' | 'plugin'; readonly sourceId: string; readonly locked: boolean };
  readonly source: ProviderQuotaSource;
}

export interface SelectQuotaAccountsInput {
  readonly sources: readonly ProviderQuotaSource[];
  /** Undefined while settings are unknown (loading or unreadable): no engine is listed then. */
  readonly engineScope: QuotaEngineScope | undefined;
  readonly configRaw: Readonly<Record<string, unknown>> | undefined;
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

function nativeAccount(source: ProviderQuotaSource, input: SelectQuotaAccountsInput): QuotaAccount {
  const signedOut = source.status === 'auth_required' || (source.kind === 'provider' && input.signedOut.has(source.provider_id));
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
    read: signedOut ? undefined : { kind: 'native', sourceId: source.id, locked: !isSourceRefreshable(source, input.now) },
    source,
  };
}

function pluginAccounts(
  snapshot: PluginHarnessQuotaSnapshot,
  engine: ProviderQuotaSource,
  input: SelectQuotaAccountsInput,
): readonly QuotaAccount[] {
  const state = pluginQuotaSnapshotStatus(snapshot, engine.provider_id, undefined, input.now);
  const read = { kind: 'plugin' as const, sourceId: snapshot.id, locked: false };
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
    if (input.engineScope === undefined || !isEngineInQuotaScope(source.provider_id, input.engineScope)) continue;
    const matching = input.pluginSources.filter((entry) => entry.engineIds.includes(source.provider_id));
    const selected = effectiveEngineQuotaSourceOf(input.configRaw, source, matching);
    if (selected === '') {
      if (source.supported) engines.push(nativeAccount(source, input));
      continue;
    }
    const snapshot = matching.find((entry) => entry.id === selected);
    if (snapshot === undefined || seenPluginSources.has(snapshot.id)) continue;
    seenPluginSources.add(snapshot.id);
    engines.push(...pluginAccounts(snapshot, source, input));
  }
  const all = [...providers, ...engines, ...services];
  // Accounts with something to read come first, so the folded list shows numbers.
  const informative = (account: QuotaAccount) => account.windows.length > 0 || account.status === 'error' || account.status === 'signed_out';
  return [...all.filter(informative), ...all.filter((account) => !informative(account))];
}
