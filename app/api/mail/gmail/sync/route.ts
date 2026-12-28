import { NextResponse } from "next/server";
import { isAuthenticated } from "../../../../../lib/auth";
import { fenceRestoredClient } from "../../../../../lib/restore-fence";
import { HttpInputError, enforceRateLimit, readJsonBody, requireSameOrigin } from "../../../../../lib/http-security";
import { disableMailSync, enableMailSync, listConnectedMailSyncStates, listMailSyncStates, MailError, syncMailAccount } from "../../../../../lib/mail-gmail";
import { ConnectedScopeError, connectedScopeRequested } from "../../../../../lib/connected-scope";
import { releaseOwnerRead } from "../../../../../lib/owner-session-read-release";
import { recordSecurityEvent } from "../../../../../lib/security-audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (value: unknown, status = 200) => NextResponse.json(value, {
  status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
});

// No metadata or account identifiers in query strings; explicit owner session
// and same-origin request required for every operation, including status.
export async function POST(request: Request) {
  if (!isAuthenticated(request)) return json({ error: "Authentication required" }, 401);
  const fenced = fenceRestoredClient(request);
  if (fenced) return fenced;
  let action = "unknown";
  try {
    requireSameOrigin(request);
    const body = await readJsonBody<Record<string, unknown>>(request, 4096);
    // The body may have been held back past a sign-out: nothing is read or changed for a session that ended meanwhile.
    if (!isAuthenticated(request)) return json({ error: "Authentication required" }, 401);
    const fencedAgain = fenceRestoredClient(request);
    if (fencedAgain) return fencedAgain;
    // Never copy untrusted request text into security event names.
    if (typeof body.action !== "string" || !["status", "enable", "disable", "sync"].includes(body.action))
      throw new MailError("Unknown mail sync action", 400);
    action = body.action as string;
    // Owners must always be able to revoke consent and delete metadata,
    // including during a burst of other sync requests.
    // Status reads are cheap/read-only; sync still has bounded per-run work.
    const limited = action === "disable" ? null : enforceRateLimit(request, "mail-sync-" + action,
      action === "sync" ? 120 : action === "status" ? 1200 : 120, 60 * 60_000);
    if (limited) return json({ error: limited.error }, limited.status);
    // Only the status read may span every connected account; a change always names one account and its workspace.
    if (action === "status" && connectedScopeRequested(body.scope, body.workspaceId))
      return releaseOwnerRead(request, json({ accounts: listConnectedMailSyncStates() }));
    const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId : "";
    if (action === "status") return releaseOwnerRead(request, json({ accounts: listMailSyncStates(workspaceId) }));
    const accountId = typeof body.accountId === "string" ? body.accountId : "";
    if (!/^[0-9a-f-]{36}$/i.test(accountId)) throw new MailError("Mail account not found", 404);
    if (action === "enable") {
      if (typeof body.retentionDays !== "number" || !Number.isInteger(body.retentionDays))
        throw new MailError("Mail retention is invalid", 400);
      enableMailSync(workspaceId, accountId, body.retentionDays);
    } else if (action === "disable") {
      disableMailSync(workspaceId, accountId);
    } else {
      const result = await syncMailAccount(workspaceId, accountId);
      recordSecurityEvent(request, "mail.gmail.sync.run", "allowed", { provider: "gmail" });
      return releaseOwnerRead(request, json(result));
    }
    recordSecurityEvent(request, "mail.gmail.sync." + action, "allowed", { provider: "gmail" });
    return releaseOwnerRead(request, json({ accounts: listMailSyncStates(workspaceId) }));
  } catch (error) {
    recordSecurityEvent(request, "mail.gmail.sync." + action, "rejected", { provider: "gmail" });
    if (error instanceof ConnectedScopeError) return json({ error: error.message }, 400);
    return json({ error: error instanceof MailError || error instanceof HttpInputError ? error.message : "Mail sync failed" },
      error instanceof MailError || error instanceof HttpInputError ? error.status : 500);
  }
}
