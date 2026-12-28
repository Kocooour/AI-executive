import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

const dataDir = mkdtempSync(path.join(os.tmpdir(), "lumi-fence-"));
process.env.AI_EXECUTIVE_DATA_DIR = dataDir;
process.env.AI_EXECUTIVE_AUTH_ENABLED = "false";
after(() => rmSync(dataDir, { recursive: true, force: true }));

const store = await import("../lib/server-store.ts");
const fence = await import("../lib/restore-fence.ts");
const claimsRoute = await import("../app/api/context/claims/route.ts");
const workRoute = await import("../app/api/work-sessions/route.ts");

test("the fence lets everything through until the first restore, then only the current generation", () => {
  for (const header of [null, "", "0", "7", "abc"]) assert.equal(fence.restoreGenerationMismatch(header, 0), false, String(header));
  assert.equal(fence.restoreGenerationMismatch(null, 1), true, "missing");
  assert.equal(fence.restoreGenerationMismatch("0", 1), true, "old");
  assert.equal(fence.restoreGenerationMismatch("2", 1), true, "newer than the server");
  assert.equal(fence.restoreGenerationMismatch("abc", 1), true, "not a number");
  assert.equal(fence.restoreGenerationMismatch("1", 1), false, "current");
  assert.equal(fence.restoreGenerationMismatch(" 3 ", 3), false, "current, padded");
});

const request = (url, body, headers = {}) => new Request(`http://localhost:3000${url}`, {
  method: "POST", headers: { origin: "http://localhost:3000", "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const claimBody = () => ({ action: "create", idempotencyKey: crypto.randomUUID(), workspaceId: "personal", id: crypto.randomUUID(), expectedRevision: 0,
  subject: { entityId: "workspace:personal" }, predicate: "preference", literal: { type: "string", value: "Fenced" }, freshness: "current", sensitivity: "normal" });
const count = (table) => Number(store.getDatabase().prepare(`SELECT COUNT(*) AS value FROM ${table}`).get().value);

test("after a restore a Context command and a work-session transition from a client that has not learned of it write nothing", async () => {
  // Before any restore: no header needed.
  const before = await claimsRoute.POST(request("/api/context/claims", claimBody()));
  assert.ok([200, 201].includes(before.status), `status ${before.status}`);
  const backup = store.createBackup("manual");
  store.restoreBackup(backup.name);
  const generation = store.readSnapshot().restoreGeneration;
  assert.equal(generation, 1);

  const claims = count("context_claims"), events = count("context_change_events"), sessions = count("work_sessions");
  for (const headers of [{}, { "x-lumi-restore-generation": "0" }, { "x-lumi-restore-generation": "5" }]) {
    const refused = await claimsRoute.POST(request("/api/context/claims", claimBody(), headers));
    assert.equal(refused.status, 409);
    const body = await refused.json();
    assert.equal(body.code, "restored");
    assert.equal(body.restoreGeneration, generation);
    const work = await workRoute.POST(request("/api/work-sessions", { action: "start", workspaceId: "personal", idempotencyKey: crypto.randomUUID(), taskId: "x", expectedTaskUpdatedAt: 1, expectedRevision: 0, expectedState: "idle" }, headers));
    assert.equal(work.status, 409);
    assert.equal((await work.json()).code, "restored");
  }
  assert.equal(count("context_claims"), claims);
  assert.equal(count("context_change_events"), events);
  assert.equal(count("work_sessions"), sessions);

  // A client that holds the current generation is let through (and judged by the route as before).
  const current = { "x-lumi-restore-generation": String(generation) };
  const accepted = await claimsRoute.POST(request("/api/context/claims", claimBody(), current));
  assert.ok([200, 201].includes(accepted.status), `status ${accepted.status}`);
  assert.equal(count("context_claims"), claims + 1);
  const invalid = await workRoute.POST(request("/api/work-sessions", { action: "nonsense" }, current));
  assert.notEqual(invalid.status, 409);
  // A request from another origin is refused by the route's own check, not by the fence.
  const foreign = await claimsRoute.POST(request("/api/context/claims", claimBody(), { origin: "https://evil.example" }));
  assert.equal(foreign.status, 403);
});

// Every mutating owner route that writes a table of the backup scope calls the fence; the rest are listed with the reason.
const exempt = {
  "POST /api/ai": "creates proposals only (ai_proposals, emptied on restore); nothing of an included table is written",
  "POST /api/day-plan": "proposes blocks (ai_proposals); the accepted action goes through POST /api/ai/actions",
  "POST /api/task-suggestions": "reads and suggests; writes nothing",
  "POST /api/notifications": "push subscriptions and preferences (excluded tables)",
  "PUT /api/store": "carries the generation in its body and is checked in replaceSnapshot",
  "POST /api/backups": "creates, restores and lists backups itself",
  "POST /api/backups/import": "is the import itself",
  "POST /api/client-errors": "a browser's error report; no owner data",
  "POST /api/auth/login": "authentication", "POST /api/auth/logout": "authentication",
  "POST /api/auth/passkeys/login/options": "authentication", "POST /api/auth/passkeys/login/verify": "authentication",
  "POST /api/auth/passkeys/register/options": "authentication (passkeys are excluded from backups)",
  "POST /api/auth/passkeys/register/verify": "authentication (passkeys are excluded from backups)",
  "DELETE /api/auth/passkeys": "authentication (passkeys are excluded from backups)",
  "POST /api/integrations/aifred": "integration API token, no client copy",
  "POST /api/integrations/aifred/tools": "integration API token, no client copy",
  "POST /api/mail/gmail/callback": "OAuth completion page has no client generation; one-use state is tied to restore generation and checked before and after Google exchange",
  "POST /api/mail/gmail/messages": "read-only same-origin search with no persisted mutation; POST avoids search strings in URL logs",
  // Baseline inventory correction (these handlers already exist in main).
  // They never write the legacy backup scope; do not inject the wrong
  // generation fence into staging-only and unconditional deny-only routes.
  "POST /api/humanwiki/import": "unconditional deny-only 404 before inspecting request body; neither writes data nor admits any import",
  "POST /api/humanwiki/withdrawal-intent": "writes only bounded metadata-only non-authorizing withdrawal requests to a dedicated SQLite registry outside the legacy backup scope; default-OFF, real signed owner cookie, live pinned owner-private staging Area ACL and restore generation verified before and after, HMAC-linked per-source CAS and read-only import fence; no legacy snapshot data mutated",
  "POST /api/target-staging/inbox/c3b/cancel": "writes an irreversible actor-bound UUID marker only in the pinned isolated v27 store after current session/ACL/generation checks; cannot mutate legacy backup scope or permit late Accept",
  "POST /api/target-staging/inbox/c3b/accept": "writes only isolated actor-private v27 target SQLite through pinned ACL/session/generation/immutable token/revoke-fence writer; never touches legacy backup scope",
  "POST /api/target-staging/inbox/c3b/undo": "reverts an isolated v27 compound Accept via pinned actor session/Area ACL/generation/CAS/receipt; never writes legacy backup data",
  "POST /api/target-staging/inbox/c3b/receipt": "read-only private receipt reconciliation in isolated v27 target with live session/Area/generation guard; no legacy backup mutation",
  "POST /api/target-staging/inbox/c3b/consent": "updates only isolated owner C-3b target metadata and independent external non-restore revoke fence after a same-origin authenticated action; no legacy backup mutation",
  "POST /api/target-staging/inbox/cancel": "writes only isolated target staging SQLite outside legacy backup scope; actor-scoped irreversible cancellation fence uses a pinned atomic writer with current Area/task write ACL, live durable session, restore-generation checks and command UUID/digest, and prevents late Process/Undo commits",
  "POST /api/target-staging/inbox/triage": "writes only isolated target staging SQLite outside legacy backup scope; pinned Process/Undo verifies actor, Area ACL, durable session, staging restore generation, CAS, immutable audit and receipt",
  "POST /api/target-staging/inbox/receipt": "read-only exact actor-bound command receipt reconciliation from isolated target SQLite; verifies live session, Area ACL and staging restore generation; does not mutate legacy owner backup",
  "POST /api/target-staging/notes/edit-recovery": "content-free, read-only receipt lookup against isolated staging SQLite; verifies signed actor, live note/Area ACL and staging generation; writes no legacy backup data",
  "POST /api/target-staging/notes/create-preview": "read-only validation of explicitly selected private Area against isolated staging SQLite with live signed identity and restore-generation checks; no note or legacy backup write",
  "POST /api/target-staging/notes/create-recovery": "read-only command receipt reconciliation in isolated staging SQLite; exact actor, private note/Area ACL, session and restore generation checked before content-free release; no legacy backup write",
  "POST /api/target-staging/tasks/create-recovery": "read-only opaque command receipt reconciliation in isolated staging SQLite; current actor, signed session, private task/Area ACL and restore generation verified before releasing status; no legacy backup write",
  "POST /api/target-staging/tasks/create-cancel": "actor-scoped durable no-commit fence in isolated staging SQLite; live durable session, generation, signed actor, pinned atomic commit and a late-CREATE fence under the same lock; no legacy backup scope write",
  "POST /api/target-staging/tasks/create-status": "read-only exact-command status lookup in isolated staging SQLite; live signed actor, private task/Area ACL, session and restore generation verified before releasing status; no legacy backup write",
  "POST /api/target-staging/tasks": "creates standalone owner-private tasks only in isolated staging SQLite outside the legacy backup scope; authenticated session, private Area ACL, restore generation, idempotency and atomic writer guard the mutation",
  // Milestone A/2: these six owner-private structure endpoints delegate to
  // target-private-structure-create-http.ts, not to the legacy owner store.
  // The shared handler validates the pinned staging anchor, signed identity
  // and client protocol before reading the body. The pinned staging writer
  // verifies the live session, restore generation and private Area ACL.
  "POST /api/target-staging/projects": "creates only an owner-private project in isolated staging SQLite outside legacy backup scope; signed identity, live staging anchor, restore-generation CAS, current Area owner ACL and atomic pinned writer are enforced",
  "POST /api/target-staging/projects/create-cancel": "actor+command cancellation fence writes only isolated staging SQLite, never the legacy backup; authenticated live session, staging anchor, restore generation and pinned SQLite lock serialize with CREATE; an existing receipt settles without inserting a fence",
  "POST /api/target-staging/projects/create-status": "read-only project command receipt status lookup against isolated staging SQLite; validates the signed session, staging restore generation and private project visibility before releasing any receipt; writes no legacy backup data",
  "POST /api/target-staging/projects/create-recovery": "read-only opaque project receipt recovery against isolated staging SQLite; verifies current actor, durable session, restore generation and live private project visibility before releasing status; no legacy backup write",
  "POST /api/target-staging/project-tasks": "creates a task under a live owner-private project in isolated staging SQLite only; pinned writer checks current signed actor, session, restore generation and inherited private parent Area write ACL atomically; no legacy backup write",
  "POST /api/target-staging/project-tasks/create-cancel": "actor+command cancellation fence for owner-private child tasks writes only isolated staging SQLite, never legacy backup; actor scope, live session, staging anchor and pinned restore generation forbid late CREATE after cancellation",
  "POST /api/target-staging/project-tasks/create-status": "read-only project-child task receipt lookup in isolated staging SQLite; verifies signed actor, staging generation, live task and inherited parent private Area access before status release; no legacy backup write",
  "POST /api/target-staging/project-tasks/create-recovery": "read-only opaque project-child task receipt recovery in isolated staging SQLite; verifies live session, restore generation, private parent Area and task ACL before releasing a committed receipt; writes no legacy backup data",
  "POST /api/target-staging/notes": "creates only owner-private notes in separate isolated staging SQLite outside legacy backup scope; staging anchor, client restore generation, live signed session, Area write ACL and atomic note writer guard the commit",
  "PATCH /api/target-staging/tasks/[taskId]/title": "writes only the separate isolated staging SQLite outside the legacy backup scope; the worker checks the staging restore generation and live ACL/revision atomically",
  "PATCH /api/target-staging/task-temporal/status": "writes only to separately isolated staging SQLite outside the legacy backup scope; the pinned writer validates the isolated restore generation, current Area write ACL, durable session, task CAS and journal atomically",
  "POST /api/target-staging/task-temporal/status/receipt": "read-only receipt reconciliation against isolated staging SQLite, with exact command and actor, current write ACL, staging generation and live task/Area/session guard; no legacy backup data is written",
  "PATCH /api/target-staging/task-temporal/due-on": "writes only isolated staging SQLite, outside legacy backup scope; pinned writer verifies current task and Area write ACL, restore generation, durable session, task CAS and anonymous antirollback journal atomically",
  "PATCH /api/target-staging/project-status/command": "writes only isolated staging SQLite outside the legacy backup scope; the pinned writer verifies the isolated restore generation, current project and Area write ACL, durable session, project CAS, idempotent receipt and journal atomically",
  "POST /api/target-staging/task-temporal/due-on/receipt": "read-only isolated staging receipt reconciliation, exact current actor and task+Area writer ACL, generation and live task/parent/Area/session guard; no legacy backup data touched",
  "PATCH /api/target-staging/task-temporal/personal-when/command": "writes only isolated staging SQLite outside the legacy backup scope; the pinned BEGIN IMMEDIATE writer checks staging restore generation, current actor/Area/assignee write ACL, task and personal-plan CAS, live durable session and journal before commit",
  "POST /api/target-staging/task-temporal/personal-when/command/receipt": "read-only confirmation of an isolated staging receipt; verifies exact command, current actor/Area/assignee write ACL, staging generation and live task/parent/Area/private-epoch/session guard; touches no legacy backup data",
  "PATCH /api/target-staging/attention/command": "writes only isolated staging SQLite outside the legacy backup scope; the pinned BEGIN IMMEDIATE writer checks staging restore generation, current actor/Area/assignee write ACL, task, attention epoch and state-row CAS, live durable session and journal before commit",
  "POST /api/target-staging/attention/command/receipt": "read-only confirmation of an isolated staging receipt; verifies exact command, current actor/Area/assignee write ACL, staging generation and live task/Area/attention-epoch/session guard; touches no legacy backup data",
  "PATCH /api/target-staging/notifications/settings": "writes only isolated staging SQLite outside the legacy backup scope; the pinned BEGIN IMMEDIATE writer checks staging restore generation, the actor's own settings and notification-epoch CAS, live durable session and content-free journal before commit",
  "POST /api/target-staging/notifications/targets": "writes isolated staging SQLite outside the legacy backup scope; the route hashes the browser endpoint for the store and the pinned writer checks staging restore generation, own-device ownership, notification-epoch CAS, live durable session and content-free journal before commit; only after that confirmation is the device secret upserted into target_push_subscriptions, an app-database table excluded from every backup and kept unchanged on restore (device credentials, never owner data a stale client could overwrite)",
  "POST /api/target-staging/memory": "#582 owner memory in the legacy store: every command on a row names its number and the recordedAt the owner saw, compared synchronously with the write after the body is read, so a page from before a restore cannot touch another restored statement; forgetting everything and the proposal switch do not depend on what was shown",
  "POST /api/service/assistant": "read-only service chat: token-bound owner context from authorized isolated staging reads with live witness, epoch and restore-generation checks, calls only the local model and writes no target or legacy backup data",
  "POST /api/target-staging/assistant": "#549 read-only target chat: builds a context from authorized isolated staging reads after live signed identity, Area ACL, epoch and restore-generation checks, calls only the local model and writes no target or legacy backup data",
  "POST /api/target-staging/notifications/device-status": "read-only check whether the browser's subscription is the actor's own live device in isolated staging SQLite (signed identity, live session, staging generation); writes nothing",
  "POST /api/target-staging/notifications/test": "sends one content-free test push to the actor's own live device confirmed in isolated staging SQLite (signed identity, live session, staging generation); a push-service 'gone' revokes that device through the same pinned staging writer as the scheduled pass; writes no owner data and nothing in the legacy backup scope",
  "POST /api/target-staging/areas/[areaId]/members": "writes only the separate isolated staging SQLite outside the legacy backup scope; the worker checks the staging restore generation, live session, admin ACL and policy revision atomically",
  "POST /api/target-staging/tasks/[taskId]/delete": "writes only the separate isolated staging SQLite outside the legacy backup scope; the worker checks the staging restore generation, live session, ACL and revision atomically",
  "POST /api/target-staging/tasks/[taskId]/delete/status": "read-only receipt reconciliation in separate isolated staging SQLite; no persisted mutation",
  "POST /api/target-staging/tasks/[taskId]/title/status": "read-only receipt reconciliation in separate isolated staging SQLite; no persisted mutation",
  "POST /api/target-staging/notes/[noteId]/edit/status": "read-only receipt reconciliation over the isolated staging notes store; no persisted mutation, gated by live staging restore generation and note ACL",
  "POST /api/target-staging/notes/[noteId]/delete/status": "read-only exact note-delete receipt reconciliation on isolated staging SQLite; current actor, Area ACL, generation and session checks, no persisted mutation",
  "PATCH /api/target-staging/notes/[noteId]/edit": "writes only isolated staging SQLite outside the legacy backup scope; staging anchor validates the server restore generation and the transactional note writer rechecks client generation, durable session, ACL, parent and note revisions before atomic commit",
  "DELETE /api/target-staging/notes/[noteId]": "writes only isolated staging SQLite outside legacy backup scope; staging anchor verifies live restore state and the pinned delete writer checks client restore generation, durable session, Area ACL, note and parent CAS before atomic tombstone, audit and receipt commit",

  "POST /api/target-staging/project-title/recovery": "read-only actor-scoped receipt recovery from isolated staging SQLite with current session, generation and project write ACL; no legacy backup data is modified or returned",
  "POST /api/target-staging/projects/[projectId]/title/cancel": "cancellation fence writes only the isolated staging SQLite, not the legacy backup scope; exact project/actor/restore generation and current Area ACL are checked in the same pinned BEGIN IMMEDIATE write transaction as PATCH, with durable session and anti-rollback witness journal; a late PATCH checks this tombstone before mutation",
  "POST /api/target-staging/calendar-tasks": "writes only the isolated target store, outside the legacy backup scope; the calendar cache is only read, and a pinned BEGIN IMMEDIATE transaction checks the target restore generation, live session, owner, decision revision CAS and command UUID before the task and the decision commit together",
  "PATCH /api/target-staging/projects/[projectId]/title": "renames projects only in separate isolated staging SQLite, outside the legacy backup scope; the staging anchor and pinned writer verify restore generation, live session, current Area editor/admin or private-owner ACL, project revision CAS, idempotent audit and journal before atomic commit",
};

function routeFiles(directory) {
  return readdirSync(directory).flatMap((name) => {
    const file = path.join(directory, name);
    return statSync(file).isDirectory() ? routeFiles(file) : name === "route.ts" ? [file] : [];
  });
}

test("restore-fence exception inventory never declares a route twice", () => {
  // Object literals silently overwrite duplicate keys. Check the source
  // declarations, not only Object.keys(exempt), to preserve the reviewable
  // security-exemption inventory.
  const source = readFileSync(new URL(import.meta.url), "utf8");
  const inventory = source.split("const exempt = {")[1]?.split("\n};")[0];
  assert.ok(inventory, "missing restore-fence exemption inventory");
  const declarations = [...inventory.matchAll(/"((?:POST|PUT|PATCH|DELETE) \/api\/[^"]+)"\s*:/g)]
    .map((match) => match[1]);
  assert.ok(declarations.length > 0, "no route exemptions found");
  assert.equal(new Set(declarations).size, declarations.length,
    "duplicate restore-fence route exemption");
});

test("every mutating owner route that writes covered data calls the restore fence, and every exemption is listed with its reason", () => {
  const root = path.resolve("app/api");
  const seen = new Set();
  const missing = [];
  for (const file of routeFiles(root)) {
    const url = "/api/" + path.relative(root, path.dirname(file)).split(path.sep).join("/");
    // Comments are removed so that a call mentioned in a comment does not count.
    const source = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    // A handler written in a form this scan does not split on would escape it entirely.
    assert.doesNotMatch(source, /export\s+(?:const|let|var|function)\s+(?:POST|PUT|PATCH|DELETE)\b/, `${url}: export mutating handlers as \`export async function\``);
    const parts = source.split(/(?=export\s+async\s+function\s+(?:GET|POST|PUT|PATCH|DELETE)\b)/);
    for (const part of parts) {
      const method = /^export\s+async\s+function\s+(GET|POST|PUT|PATCH|DELETE)\b/.exec(part)?.[1];
      if (!method || method === "GET") continue;
      const key = `${method} ${url}`;
      seen.add(key);
      const calls = part.split("fenceRestoredClient(").length - 1;
      if (key in exempt) {
        if (calls > 0) missing.push(`${key} is exempt but calls the fence`);
        continue;
      }
      // Fenced routes check twice and return the refusal each time: early (fast refusal, before the body is read) and again
      // after the last body read with no await in between, so nothing can resume after a restore and write stale intent.
      const early = /const fenced = fenceRestoredClient\(request\);\s*if \(fenced\) return fenced;/.exec(part);
      const reads = [...part.matchAll(/await readJsonBody\b/g)];
      const lastRead = reads.length ? reads[reads.length - 1].index : -1;
      const late = /const fencedAgain = fenceRestoredClient\(request\);\s*if \(fencedAgain\) return fencedAgain;/.exec(part);
      if (!early || lastRead < 0 || early.index > lastRead) missing.push(`${key} (no returned fence check before the body is read)`);
      else if (!late || late.index < lastRead) missing.push(`${key} (no returned fence check after the body is read)`);
      else if (/\bawait\b/.test(part.slice(part.indexOf(";", lastRead) + 1, late.index))) missing.push(`${key} (an await between the body read and the second fence check)`);
    }
  }
  assert.deepEqual(missing, [], "a mutating route neither calls fenceRestoredClient nor is exempt with a reason");
  assert.deepEqual(Object.keys(exempt).filter((key) => !seen.has(key)), [], "an exemption names a route that does not exist");
  for (const [key, reason] of Object.entries(exempt)) assert.ok(reason.length > 10, key);
});

test("a restore that completes while the request body is being read is caught by the second check: nothing is written", async () => {
  const backup = store.createBackup("manual");
  const generation = store.readSnapshot().restoreGeneration;
  const claims = count("context_claims"), events = count("context_change_events");
  let restoreRan = false;
  // The request passes the early check with the current generation; its body then takes long enough for a restore to land.
  const lateBody = JSON.stringify(claimBody());
  const stream = new ReadableStream({
    pull(controller) {
      if (!restoreRan) { restoreRan = true; store.restoreBackup(backup.name); }
      controller.enqueue(new TextEncoder().encode(lateBody));
      controller.close();
    },
  });
  const late = new Request("http://localhost:3000/api/context/claims", { method: "POST", duplex: "half", body: stream,
    headers: { origin: "http://localhost:3000", "content-type": "application/json", "x-lumi-restore-generation": String(generation) } });
  const refused = await claimsRoute.POST(late);
  assert.equal(restoreRan, true, "the restore ran between the two checks");
  assert.equal(store.readSnapshot().restoreGeneration, generation + 1);
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).code, "restored");
  assert.equal(count("context_claims"), claims, "the restored data is untouched by the late request");
  assert.equal(count("context_change_events"), events);
});
