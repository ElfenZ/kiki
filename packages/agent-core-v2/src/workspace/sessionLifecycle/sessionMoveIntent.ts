export const SESSION_MOVE_SCOPE = 'session-moves';
export const sessionMoveIntentKey = (id: string): string => `${encodeURIComponent(id)}.json`;

export interface SessionMoveMetadata {
  readonly workspaceMove?: { readonly token: string; readonly origins: readonly string[] };
}
