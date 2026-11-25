import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { activeSpace, spaceStorage } from './spaceStorage';

const KEY = 'kiki.modelPicker';
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => { listeners.delete(listener); window.removeEventListener('storage', listener); };
};
interface Memory { limit: number; recent: string[] }

export function parseModelPickerMemory(raw: string | null): Memory {
  try {
    const value = JSON.parse(raw ?? '{}') as Partial<Memory>;
    return {
      limit: typeof value.limit === 'number' && Number.isFinite(value.limit) ? Math.max(1, Math.min(30, Math.round(value.limit))) : 10,
      recent: Array.isArray(value.recent) ? [...new Set(value.recent.filter((id): id is string => typeof id === 'string' && id !== ''))].slice(0, 30) : [],
    };
  } catch { return { limit: 10, recent: [] }; }
}

export function useModelPickerMemory(connection?: { connectionId?: string | null; scopeId?: string | null; config?: { url: string } | null } | null) {
  const scopeId = connection?.scopeId?.startsWith('direct:') && connection.config !== undefined && connection.config !== null
    ? `direct:${connection.config.url.trim().replace(/\/+$/, '')}` : connection?.scopeId ?? '';
  const scope = JSON.stringify([connection?.connectionId ?? 'local', scopeId]);
  const homeId = activeSpace()?.homeId;
  const storage = useMemo(() => spaceStorage.capture(), [homeId]);
  const read = useCallback(() => {
    try { return (JSON.parse(storage.getItem(KEY) ?? '{}') as Record<string, string>)[scope] ?? null; }
    catch { return null; }
  }, [scope, storage]);
  const raw = useSyncExternalStore(subscribe, read, () => null);
  const memory = parseModelPickerMemory(raw);
  const write = useCallback((change: (value: Memory) => Memory) => {
    try {
      const entries = JSON.parse(storage.getItem(KEY) ?? '{}') as Record<string, string>;
      entries[scope] = JSON.stringify(change(parseModelPickerMemory(entries[scope] ?? null)));
      storage.setItem(KEY, JSON.stringify(entries));
      notify();
    } catch { /* A blocked device store must not reject a model switch. */ }
  }, [scope, storage]);
  return {
    ...memory,
    record: useCallback((id: string) => { if (id !== '') write((value) => ({ ...value, recent: [id, ...value.recent.filter((item) => item !== id)].slice(0, 30) })); }, [write]),
    setLimit: (limit: number) => { write((value) => ({ ...value, limit: Number.isFinite(limit) ? Math.max(1, Math.min(30, Math.round(limit))) : 10 })); },
  };
}
