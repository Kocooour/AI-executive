/** One explicit read mode for everything the owner has connected (calendars, mail accounts),
 * whatever legacy workspace each connection is stored under (#574). It is a read filter only:
 * a mailbox action still names the account's own workspace. The mode must be asked for by
 * name; a missing workspace never widens a read. */
export const CONNECTED_SCOPE = "connected";

export class ConnectedScopeError extends Error {}

/** true: every connection; false: the caller's workspaceId decides, as before. */
export function connectedScopeRequested(scope: unknown, workspaceId: unknown): boolean {
  if (scope === undefined || scope === null) return false;
  if (scope !== CONNECTED_SCOPE) throw new ConnectedScopeError("Read scope is invalid");
  if (workspaceId !== undefined && workspaceId !== null) throw new ConnectedScopeError("Choose either a scope or a workspace");
  return true;
}

/** The query of a read: CONNECTED_SCOPE or one workspace id. */
export function connectedScopeQuery(selection: string): string {
  return selection === CONNECTED_SCOPE ? "scope=" + CONNECTED_SCOPE : "workspaceId=" + encodeURIComponent(selection);
}
