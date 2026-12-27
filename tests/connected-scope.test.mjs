import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

// #574: the explicit "connected" read of calendars and mail accounts, across legacy workspaces.
const dataDir = mkdtempSync(path.join(os.tmpdir(), "lumi-connected-scope-"));
process.env.AI_EXECUTIVE_DATA_DIR = dataDir;
process.env.AI_EXECUTIVE_AUTH_ENABLED = "false";
process.env.AI_EXECUTIVE_SESSION_SECRET = "synthetic-connected-scope-secret-0123456789";
process.env.AI_EXECUTIVE_MAIL_SECRET = "synthetic-connected-mail-key-0123456789abc";
after(() => rmSync(dataDir, { recursive: true, force: true }));

const store = await import("../lib/server-store.ts");
const calendar = await import("../lib/calendar.ts");
const mail = await import("../lib/mail-gmail.ts");
const { connectedScopeRequested, connectedScopeQuery } = await import("../lib/connected-scope.ts");
const calendarRoute = await import("../app/api/calendar/route.ts");
const mailRoute = await import("../app/api/mail/gmail/route.ts");
const syncRoute = await import("../app/api/mail/gmail/sync/route.ts");

const db = store.getDatabase();
const now = Date.now();
const team = "synthetic-team";
db.prepare("INSERT INTO entities(id, payload, updated_at) VALUES(?, ?, ?)").run("workspace:" + team, JSON.stringify({
  id: "workspace:" + team, type: "workspace", workspaceId: team, title: "Synthetic team", status: "active",
  properties: { kind: "shared", role: "owner" }, createdAt: 1, updatedAt: 1 }), 1);
const SECRET_URL = "never-returned-encrypted-url";
for (const [id, workspace, status] of [["cal-a", "personal", "ready"], ["cal-b", team, "error"]])
  db.prepare(`INSERT INTO calendar_sources (id, workspace_id, provider, label, encrypted_url, status, last_sync_at, last_success_at, event_count, revision, created_at, updated_at)
    VALUES (?,?,'ics',?,?,?,?,?,1,1,?,?)`).run(id, workspace, id, SECRET_URL, status, now, now, now, now);
const start = new Date(now + 3_600_000).toISOString(), end = new Date(now + 7_200_000).toISOString();
const addEvent = (id, sourceId, workspaceId, uid, title, extra = {}) => {
  const event = { id, sourceId, workspaceId, uid, occurrenceKey: `${uid}:${start}`, slotKey: `${uid}:${start}`, title, start, end, allDay: false,
    timezone: "UTC", status: "confirmed", transparency: "OPAQUE", busy: true, private: false, ...extra };
  db.prepare("INSERT INTO calendar_events (id, source_id, workspace_id, occurrence_key, payload, start_at, end_at, updated_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(id, sourceId, workspaceId, event.occurrenceKey, JSON.stringify(event), Date.parse(event.start), Date.parse(event.end), now);
};
addEvent("e-a", "cal-a", "personal", "only-a", "Only A");
addEvent("e-b", "cal-b", team, "only-b", "Only B");
addEvent("e-both-a", "cal-a", "personal", "both", "In both", { busy: false });
addEvent("e-both-b", "cal-b", team, "both", "In both");
addEvent("e-renamed-a", "cal-a", "personal", "renamed", "Old name");
addEvent("e-renamed-b", "cal-b", team, "renamed", "New name");
const SEALED = mail.sealMail("synthetic-refresh");
const accounts = [
  ["11111111-1111-4111-8111-111111111111", "personal", "a@example.invalid", 1],
  ["22222222-2222-4222-8222-222222222222", team, "a@example.invalid", 5],
  ["33333333-3333-4333-8333-333333333333", team, "b@example.invalid", 2],
  ["44444444-4444-4444-8444-444444444444", "gone-workspace", "c@example.invalid", 3],
];
for (const [id, workspace, email, updated] of accounts) {
  db.prepare("INSERT INTO mail_accounts(id,provider,workspace_id,email,encrypted_refresh_token,created_at,updated_at) VALUES(?,'gmail',?,?,?,1,?)").run(id, workspace, email, SEALED, updated);
  if (workspace !== "gone-workspace") mail.enableMailSync(workspace, id, 7);
}

const origin = "http://localhost:3000";
const get = (route, url) => route.GET(new Request(origin + url));
const post = (route, url, body) => route.POST(new Request(origin + url, { method: "POST",
  headers: { "content-type": "application/json", origin, host: "localhost:3000" }, body: JSON.stringify(body) }));
const ids = (rows) => rows.map((row) => row.id).sort();

test("the scope is only ever explicit and never combined with a workspace", () => {
  assert.equal(connectedScopeRequested(null, null), false);
  assert.equal(connectedScopeRequested(undefined, "personal"), false);
  assert.equal(connectedScopeRequested("connected", null), true);
  for (const value of ["all", "", "Connected", 1, true]) assert.throws(() => connectedScopeRequested(value, null));
  assert.throws(() => connectedScopeRequested("connected", "personal"));
  assert.throws(() => connectedScopeRequested("connected", ""));
  assert.equal(connectedScopeQuery("connected"), "scope=connected");
  assert.equal(connectedScopeQuery("a&b"), "workspaceId=a%26b");
});

test("all calendars are read together, duplicates only merged for display", async () => {
  const from = now, to = now + 86_400_000;
  assert.equal(calendar.listAllCalendarEvents(from, to).length, 6);
  assert.throws(() => calendar.listAllCalendarEvents(to, from));
  assert.throws(() => calendar.listAllCalendarEvents(from, from + 121 * 86_400_000));
  const response = await get(calendarRoute, `/api/calendar?scope=connected&from=${from}&to=${to}`);
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.equal(text.includes(SECRET_URL), false);
  const body = JSON.parse(text);
  assert.deepEqual(ids(body.sources), ["cal-a", "cal-b"]);
  assert.equal(body.sources.find((source) => source.id === "cal-b").status, "error", "a failing calendar stays visible as failing");
  // The busy copy wins; a renamed copy is not the same event.
  assert.deepEqual(ids(body.events), ["e-a", "e-b", "e-both-b", "e-renamed-a", "e-renamed-b"]);
});

test("a moved occurrence merges with a calendar that holds only that occurrence", () => {
  const day = 40 * 86_400_000, at = (hours) => new Date(now + day + hours * 3_600_000).toISOString();
  const moved = { start: at(4), end: at(5) };
  addEvent("m-a", "cal-a", "personal", "series", "Moved", { ...moved, slotKey: "series:" + at(2) });
  addEvent("m-b", "cal-b", team, "series", "Moved", { ...moved, slotKey: "series:" + at(4) });
  addEvent("m-next", "cal-a", "personal", "series", "Moved", { start: at(26), end: at(27), slotKey: "series:" + at(26), occurrenceKey: "series:" + at(26) });
  assert.deepEqual(calendar.listConnectedCalendarEvents(now + day, now + day + 2 * 86_400_000).events.map((event) => event.start), [moved.start, at(26)]);
});

test("the limit counts distinct events after the busy copy is chosen, and says when it left some out", async () => {
  const from = now + 60 * 86_400_000, to = from + 86_400_000;
  const slot = (minute) => ({ start: new Date(from + minute * 1000).toISOString(), end: new Date(from + minute * 1000 + 60_000).toISOString() });
  db.exec("BEGIN");
  for (let index = 0; index < 4999; index++) addEvent(`l-${index}`, "cal-a", "personal", `l-${index}`, "Filler", slot(index));
  // The free copy sorts first, so a limit before the merging would keep it and lose the busy one.
  addEvent("z-free", "cal-a", "personal", "edge", "Edge", { ...slot(6000), busy: false });
  addEvent("z-zbusy", "cal-b", team, "edge", "Edge", slot(6000));
  db.exec("COMMIT");
  const read = async () => (await get(calendarRoute, `/api/calendar?scope=connected&from=${from}&to=${to}`)).json();
  const full = await read();
  assert.equal(full.events.length, 5000);
  assert.equal(full.truncated, false);
  assert.equal(full.events.at(-1).id, "z-zbusy");
  assert.equal(full.events.at(-1).busy, true);
  addEvent("z-over", "cal-b", team, "over", "One too many", slot(7000));
  const over = await read();
  assert.equal(over.events.length, 5000);
  assert.equal(over.truncated, true);
});

test("a missing workspace still means personal and an invalid scope is refused", async () => {
  const range = `from=${now}&to=${now + 86_400_000}`;
  const personal = await (await get(calendarRoute, `/api/calendar?${range}`)).json();
  assert.deepEqual(ids(personal.sources), ["cal-a"]);
  assert.deepEqual(ids(personal.events), ["e-a", "e-both-a", "e-renamed-a"]);
  for (const query of ["scope=all", "scope=", "scope=connected&workspaceId=personal"]) {
    const refused = await get(calendarRoute, `/api/calendar?${query}&${range}`);
    assert.equal(refused.status, 400, query);
    assert.equal("events" in await refused.json(), false);
    assert.equal((await get(mailRoute, `/api/mail/gmail?${query}`)).status, 400, query);
  }
  assert.equal((await get(calendarRoute, `/api/calendar?workspaceId=all&${range}`)).status, 404);
  assert.equal((await get(mailRoute, "/api/mail/gmail")).status, 404);
});

test("all usable mail accounts are listed without tokens, newest connection of an address first", async () => {
  const response = await get(mailRoute, "/api/mail/gmail?scope=connected");
  const text = await response.text();
  assert.equal(text.includes(SEALED), false);
  assert.deepEqual(JSON.parse(text).accounts.map((account) => [account.email, account.workspaceId]),
    [["a@example.invalid", team], ["a@example.invalid", "personal"], ["b@example.invalid", team]]);
  const status = await post(syncRoute, "/api/mail/gmail/sync", { action: "status", scope: "connected" });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).accounts.length, 3);
  assert.equal((await post(syncRoute, "/api/mail/gmail/sync", { action: "status", scope: "all" })).status, 400);
});

test("a change never accepts the scope or another workspace's account", async () => {
  const [accountId] = accounts[2];
  for (const body of [{ scope: "connected" }, { workspaceId: "personal" }]) {
    assert.equal((await post(syncRoute, "/api/mail/gmail/sync", { action: "disable", accountId, ...body })).status, 404);
    assert.equal((await post(syncRoute, "/api/mail/gmail/sync", { action: "sync", accountId, ...body })).status, 404);
    assert.equal((await post(mailRoute, "/api/mail/gmail", { action: "disconnect", accountId, ...body })).status, 404);
  }
  await assert.rejects(mail.readGmailMessages({ workspaceId: "personal", accountId, folder: "inbox" }), { status: 404 });
  assert.equal(mail.listMailSyncStates(team).length, 2);
});

test("the connected reads require a signed-in owner", async () => {
  process.env.AI_EXECUTIVE_AUTH_ENABLED = "true";
  process.env.AI_EXECUTIVE_PASSWORD_HASH = "scrypt:00:00";
  try {
    assert.equal((await get(calendarRoute, "/api/calendar?scope=connected")).status, 401);
    assert.equal((await get(mailRoute, "/api/mail/gmail?scope=connected")).status, 401);
    assert.equal((await post(syncRoute, "/api/mail/gmail/sync", { action: "status", scope: "connected" })).status, 401);
  } finally { process.env.AI_EXECUTIVE_AUTH_ENABLED = "false"; delete process.env.AI_EXECUTIVE_PASSWORD_HASH; }
});
