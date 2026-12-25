/**
 * View choices this window remembers outside any route: the inspector rail tab
 * a conversation was left on, and the folders, selection and scroll position a
 * plugin panel reported for one root directory. Routes remount when the reader
 * switches conversations, so component state cannot hold them.
 *
 * Both stores are bounded and hold view state only, never file content.
 */

const TAB_STORAGE_KEY = 'kiki.rail.tabs.v1';
const MAX_TAB_ENTRIES = 200;
const MAX_PANEL_ENTRIES = 80;
export const MAX_PANEL_EXPANDED = 100;
const MAX_PANEL_PATH_LENGTH = 1024;
const MAX_PANEL_SCROLL = 10_000_000;

export interface RailTabMemory {
  readonly tab: string;
  readonly serverId?: string;
  readonly workspaceId?: string;
}

export interface PanelViewState {
  readonly expanded: readonly string[];
  readonly selected: string | null;
  readonly scrollTop: number;
}

let tabs: Map<string, RailTabMemory> | undefined;
const panels = new Map<string, PanelViewState>();

function tabMap(): Map<string, RailTabMemory> {
  if (tabs !== undefined) return tabs;
  tabs = new Map();
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(TAB_STORAGE_KEY) ?? '[]');
    if (Array.isArray(saved)) {
      for (const item of saved) {
        if (!Array.isArray(item) || typeof item[0] !== 'string') continue;
        const entry = item[1] as Partial<RailTabMemory> | null;
        if (entry === null || typeof entry !== 'object' || typeof entry.tab !== 'string') continue;
        tabs.set(item[0], { tab: entry.tab, serverId: entry.serverId, workspaceId: entry.workspaceId });
      }
    }
  } catch {
    // Unreadable or unavailable storage: the choice lives for this page only.
  }
  return tabs;
}

/** Re-inserting keeps the most recently used entry at the end of the map. */
function put<T>(map: Map<string, T>, key: string, value: T, limit: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function differs(saved: string | undefined, current: string | undefined): boolean {
  return saved !== undefined && current !== undefined && saved !== current;
}

/**
 * The tab chosen for this conversation. Server and workspace are compared only
 * once both sides know them, so a conversation that is still loading keeps its
 * choice instead of falling back and losing it.
 */
export function readRailTab(key: string, identity: { readonly serverId?: string; readonly workspaceId?: string }): string | undefined {
  const entry = tabMap().get(key);
  if (entry === undefined) return undefined;
  if (differs(entry.serverId, identity.serverId) || differs(entry.workspaceId, identity.workspaceId)) return undefined;
  return entry.tab;
}

export function writeRailTab(key: string, entry: RailTabMemory): void {
  const map = tabMap();
  put(map, key, entry, MAX_TAB_ENTRIES);
  try {
    sessionStorage.setItem(TAB_STORAGE_KEY, JSON.stringify([...map]));
  } catch {
    // Quota or privacy mode: keep the in-memory copy.
  }
}

/** A panel path is relative to its root; anything that could leave it is dropped. */
function relativePath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_PANEL_PATH_LENGTH
    && !/^(?:[\\/]|[a-z]:)/iu.test(value) && !/[\u0000-\u001F]/u.test(value)
    && !value.split(/[\\/]/u).includes('..');
}

export function parsePanelViewState(value: unknown): PanelViewState | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const expanded = record['expanded'];
  const scrollTop = record['scrollTop'];
  if (!Array.isArray(expanded) || typeof scrollTop !== 'number' || !Number.isFinite(scrollTop)) return undefined;
  return {
    expanded: expanded.filter(relativePath).slice(0, MAX_PANEL_EXPANDED),
    selected: relativePath(record['selected']) ? record['selected'] : null,
    scrollTop: Math.min(MAX_PANEL_SCROLL, Math.max(0, scrollTop)),
  };
}

export function readPanelViewState(key: string): PanelViewState | undefined {
  return panels.get(key);
}

export function writePanelViewState(key: string, state: PanelViewState): void {
  put(panels, key, state, MAX_PANEL_ENTRIES);
}

export function resetWindowViewMemory(): void {
  tabs = undefined;
  panels.clear();
  try {
    sessionStorage.removeItem(TAB_STORAGE_KEY);
  } catch {
    // Nothing to clear.
  }
}
