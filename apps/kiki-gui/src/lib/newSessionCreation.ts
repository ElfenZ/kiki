import { draftPersistenceForKey, onDraftPersistencePromoted, qualifyPlaceDraftKey, resolveDraftStorage, type ComposerAttachment, type ExecutionChoice } from '@kiki/session-core/composer';
import type { PermissionMode, PromptSkillActivation } from '@kiki/protocol';
import { readSettings } from '@kiki/session-core/settings';
import { spaceStorage, type SpaceStorage } from './spaceStorage';

export interface FirstSessionMessage {
  readonly initialPromptId: string;
  readonly initialPrompt?: string;
  readonly initialPresentation?: import('@kiki/transcript').TextPresentation;
  readonly initialAttachments?: readonly ComposerAttachment[];
  readonly initialSkill?: { readonly name: string; readonly args: string; readonly attachments: readonly ComposerAttachment[]; readonly userInput?: string };
  readonly initialSkills?: readonly PromptSkillActivation[];
  readonly model?: string;
  readonly thinking?: string;
  readonly permissionMode?: PermissionMode;
  readonly planMode?: boolean;
  readonly goalObjective?: string;
  readonly appendTiming?: import('@kiki/protocol').DeferredAppendTiming;
  readonly ephemeral?: boolean;
  readonly personaGreetingReply?: boolean;
  readonly execution?: ExecutionChoice;
}

export type FirstSessionSubmission = Omit<Parameters<import('@kiki/session-core/session').SessionController['sendPrompt']>[0], 'onPreservation' | 'onAcknowledged'>;

export interface FirstSessionMessageRecord {
  readonly message: FirstSessionMessage;
  readonly submission?: FirstSessionSubmission;
  readonly status: 'ready' | 'submitted';
}

export async function submitFirstSessionMessage<T>(input: {
  readonly record: FirstSessionMessageRecord;
  readonly save: (record: FirstSessionMessageRecord) => void;
  readonly read: (promptId: string) => Promise<T | undefined>;
  readonly submit: (submission: FirstSessionSubmission) => Promise<T>;
  readonly retryMissing?: boolean;
}): Promise<T> {
  const { record } = input;
  if (record.status === 'submitted') {
    const receipt = await input.read(record.message.initialPromptId);
    if (receipt !== undefined) return receipt;
    if (!input.retryMissing) throw new Error('The first message has no confirmed receipt yet. Check again before sending it again.');
  }
  if (record.submission === undefined) throw new Error('The first message payload is not prepared.');
  input.save({ ...record, status: 'submitted' });
  return input.submit(record.submission);
}

const key = (scopeId: string, sessionId: string) => `kiki.draft.new.message.${JSON.stringify([scopeId, sessionId])}`;
interface VolatileFirstMessage {
  record: FirstSessionMessageRecord;
  readonly draftScope: string;
  readonly sessionKey: string;
  readonly storageKey: string;
  readonly storage: SpaceStorage;
}
const memory = new Map<string, VolatileFirstMessage>();

function memoryKey(draftScope: string, storageKey: string): string {
  return JSON.stringify([draftScope, storageKey]);
}

function savedRecord(record: FirstSessionMessageRecord): FirstSessionMessageRecord {
  return record.message.ephemeral === true ? { ...record, message: { ...record.message, ephemeral: false } } : record;
}

function persistFirstMessage(record: FirstSessionMessageRecord, storage: SpaceStorage, storageKey: string): boolean {
  if (!readSettings().draftPersistence) return false;
  try {
    storage.setItem(storageKey, JSON.stringify(record));
    return true;
  } catch { return false; }
}

onDraftPersistencePromoted((scope, _storage, matches) => {
  for (const [key, entry] of memory) {
    if (entry.draftScope !== scope || !matches(entry.sessionKey)) continue;
    entry.record = savedRecord(entry.record);
    if (persistFirstMessage(entry.record, entry.storage, entry.storageKey)) memory.delete(key);
  }
});

export function readFirstSessionMessage(scopeId: string, sessionId: string): FirstSessionMessageRecord | undefined {
  const draftKey = qualifyPlaceDraftKey(scopeId, sessionId);
  const storageKey = key(scopeId, sessionId);
  const inMemory = memory.get(memoryKey(resolveDraftStorage(draftKey).scope, storageKey));
  if (inMemory !== undefined) return inMemory.record;
  if (draftPersistenceForKey(draftKey) !== 'saved' || !readSettings().draftPersistence) return undefined;
  try {
    const value = JSON.parse(spaceStorage.getItem(storageKey) ?? 'null') as FirstSessionMessageRecord | null;
    if (value === null || typeof value !== 'object' || !value.message || typeof value.message.initialPromptId !== 'string'
      || value.message.ephemeral === true || (value.status !== 'ready' && value.status !== 'submitted')) return undefined;
    return value;
  } catch { return undefined; }
}

export function writeFirstSessionMessage(
  scopeId: string, sessionId: string, record: FirstSessionMessageRecord,
  storage: SpaceStorage = spaceStorage, draftKey = qualifyPlaceDraftKey(scopeId, sessionId),
): void {
  const storageKey = key(scopeId, sessionId);
  const { scope: draftScope, sessionKey } = resolveDraftStorage(draftKey);
  const keyInMemory = memoryKey(draftScope, storageKey);
  const capturedStorage = storage === spaceStorage ? spaceStorage.capture() : storage;
  if (draftPersistenceForKey(draftKey, record.message.ephemeral === true ? 'unknown' : 'saved') !== 'saved') {
    memory.set(keyInMemory, { record, draftScope, sessionKey, storageKey, storage: capturedStorage });
    return;
  }
  const saved = savedRecord(record);
  if (persistFirstMessage(saved, capturedStorage, storageKey)) memory.delete(keyInMemory);
  else if (memory.has(keyInMemory)) memory.set(keyInMemory, { record: saved, draftScope, sessionKey, storageKey, storage: capturedStorage });
}

export function clearFirstSessionMessage(
  scopeId: string, sessionId: string, storage: SpaceStorage = spaceStorage, draftKey = qualifyPlaceDraftKey(scopeId, sessionId),
): void {
  memory.delete(memoryKey(resolveDraftStorage(draftKey).scope, key(scopeId, sessionId)));
  try { storage.removeItem(key(scopeId, sessionId)); } catch { return; }
}

/** Test-only: a reload has no first-message memory. */
export function resetFirstSessionMessagesForTests(): void {
  memory.clear();
}
