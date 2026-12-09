import type { NamedAgentProfile } from '@kiki/protocol';
import { profileExecutor, type ExecutionChoice } from '@kiki/session-core/composer';
import { spaceStorage } from './spaceStorage';

export interface NewSessionDefault {
  readonly profile: string;
  readonly executor: string;
  readonly source: NamedAgentProfile['source'];
  readonly sourceFile?: string;
}

export interface NewSessionDefaultControl {
  readonly value?: NewSessionDefault;
  readonly onSet: (profile: NamedAgentProfile) => void;
  readonly onReset: () => void;
}

export function defaultReference(profile: NamedAgentProfile): NewSessionDefault {
  return { profile: profile.name, executor: profileExecutor(profile), source: profile.source, sourceFile: profile.source_file };
}

export function matchesDefault(reference: NewSessionDefault, profile: NamedAgentProfile): boolean {
  return reference.profile === profile.name && reference.executor === profileExecutor(profile)
    && reference.source === profile.source && reference.sourceFile === profile.source_file;
}

export function defaultStorageKey(scopeId: string, spaceKey: string): string {
  return `kiki.newSessionDefault:${JSON.stringify([scopeId, spaceKey])}`;
}

export function readNewSessionDefault(key: string): NewSessionDefault | undefined {
  try {
    const value: unknown = JSON.parse(spaceStorage.getItem(key) ?? 'null');
    if (value === null || typeof value !== 'object') return undefined;
    const item = value as Record<string, unknown>;
    if (typeof item['profile'] !== 'string' || !item['profile'] || typeof item['executor'] !== 'string' || !item['executor']) return undefined;
    if (typeof item['source'] !== 'string' || !item['source']) return undefined;
    if (item['sourceFile'] !== undefined && typeof item['sourceFile'] !== 'string') return undefined;
    return { profile: item['profile'], executor: item['executor'], source: item['source'] as NewSessionDefault['source'], sourceFile: item['sourceFile'] as string | undefined };
  } catch { return undefined; }
}

export function writeNewSessionDefault(key: string, value?: NewSessionDefault): void {
  if (value === undefined) spaceStorage.removeItem(key);
  else spaceStorage.setItem(key, JSON.stringify(value));
}

export function initialDefaultExecution(prefill: string | undefined, restored: { execution?: ExecutionChoice; profile?: string }, preference?: NewSessionDefault): ExecutionChoice {
  if (prefill !== undefined) return { executor: 'native', profile: prefill, overrides: undefined };
  if (restored.execution !== undefined) return restored.execution;
  if (restored.profile !== undefined) return { executor: 'native', profile: restored.profile, overrides: undefined };
  return { executor: preference?.executor ?? 'native', profile: preference?.profile ?? 'agent', overrides: undefined };
}
