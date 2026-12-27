import { useEffect, useState, useSyncExternalStore } from 'react';

/** Only the current visit is retained. Unmounting a rail does not end a visit. */
let spaceId: string | undefined;
let currentEntry: RailQuotaEntry | undefined;
let consumedIntents = new WeakSet<object>();

export class RailQuotaEntry {
  readonly checks = new Map<string, Promise<void>>();
  readonly attempted = new Set<string>();
  private failures: ReadonlyMap<string, string> = new Map();
  private readonly listeners = new Set<() => void>();

  constructor(readonly serverId: string | undefined) {}

  readonly getFailures = () => this.failures;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  setFailure(key: string, error: string | undefined): void {
    if (this.failures.get(key) === error) return;
    const next = new Map(this.failures);
    if (error === undefined) next.delete(key);
    else next.set(key, error);
    this.failures = next;
    for (const listener of this.listeners) listener();
  }
}

/** The shell reports committed space changes even when the destination has no inspector. */
export function visitRailQuotaSpace(nextSpaceId: string): void {
  if (spaceId === nextSpaceId) return;
  spaceId = nextSpaceId;
  currentEntry = undefined;
  consumedIntents = new WeakSet();
}

function consumeIntents(...intents: readonly (object | undefined)[]): boolean {
  let changed = false;
  for (const intent of intents) {
    if (intent === undefined || consumedIntents.has(intent)) continue;
    consumedIntents.add(intent);
    changed = true;
  }
  return changed;
}

export function useRailQuotaEntry(
  scopeId: string | undefined,
  serverId: string | undefined,
  showRun: boolean,
  openIntent?: object,
  tabIntent?: object,
): RailQuotaEntry | undefined {
  const [observed, setObserved] = useState<{
    scopeId: string;
    openIntent: object | undefined;
    tabIntent: object | undefined;
    entry: RailQuotaEntry;
  }>();
  useEffect(() => {
    if (scopeId === undefined) return;
    visitRailQuotaSpace(scopeId);
    const explicitEntry = consumeIntents(openIntent, tabIntent);
    if (!showRun) {
      setObserved(undefined);
      return;
    }
    if (explicitEntry || currentEntry === undefined || currentEntry.serverId !== serverId) {
      currentEntry = new RailQuotaEntry(serverId);
    }
    setObserved({ scopeId, openIntent, tabIntent, entry: currentEntry });
  }, [scopeId, serverId, showRun, openIntent, tabIntent]);
  if (!showRun || observed === undefined || observed.scopeId !== scopeId || observed.entry.serverId !== serverId
    || observed.openIntent !== openIntent || observed.tabIntent !== tabIntent) return undefined;
  return observed.entry;
}

export function useRailQuotaFailures(entry: RailQuotaEntry | undefined): ReadonlyMap<string, string> {
  return useSyncExternalStore(entry?.subscribe ?? emptySubscribe, entry?.getFailures ?? emptyFailures, emptyFailures);
}

const EMPTY_FAILURES = new Map<string, string>();
const emptyFailures = () => EMPTY_FAILURES;
const emptySubscribe = () => () => undefined;
