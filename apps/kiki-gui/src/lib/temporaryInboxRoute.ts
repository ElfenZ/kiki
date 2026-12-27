import { encodeConversationRef, type ConversationRef } from '@kiki/session-core/settings/sessionReadState';
import { hasTemporaryInboxEntry } from '@kiki/session-core/settings/temporaryInboxState';

const temporaryOpens = new Map<string, { expiresAt: number }>();

export function noteTemporaryInboxOpen(ref: ConversationRef, expiresAt: number): () => void {
  const key = encodeConversationRef(ref);
  const open = { expiresAt };
  temporaryOpens.set(key, open);
  return () => {
    if (temporaryOpens.get(key) === open) temporaryOpens.delete(key);
  };
}

export function inboxRouteSession(pathname: string, fallbackSpaceKey: string): ConversationRef | undefined {
  const desktop = /^\/(?:(h|p)\/([^/]+)\/)?s\/([^/]+)/.exec(pathname);
  const mobile = /^\/m\/c\/([^/]+)\/([^/]+)$/.exec(pathname);
  const sessionId = desktop?.[3] ?? mobile?.[2];
  if (sessionId === undefined) return undefined;
  const decode = (value: string) => {
    try { return decodeURIComponent(value); } catch { return value; }
  };
  const encodedSpace = desktop?.[2] ?? mobile?.[1];
  const routedSpace = encodedSpace === undefined ? undefined : decode(encodedSpace);
  const spaceKey = desktop?.[1] === 'p' ? `remote:${routedSpace}`
    : routedSpace === undefined || routedSpace === 'local' ? fallbackSpaceKey : routedSpace;
  return { spaceKey, kind: 'session', id: decode(sessionId) };
}

export function isTemporaryInboxRoute(pathname: string, fallbackSpaceKey: string): boolean {
  const ref = inboxRouteSession(pathname, fallbackSpaceKey);
  if (ref === undefined) return false;
  const key = encodeConversationRef(ref);
  if (hasTemporaryInboxEntry(key)) return true;
  const open = temporaryOpens.get(key);
  if (open === undefined) return false;
  if (Date.now() < open.expiresAt) return true;
  temporaryOpens.delete(key);
  return false;
}
