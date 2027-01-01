/** #601 through the REAL isolated personal-v1 stack: open tasks are in the Calendar on their day, once, and only to
 * read. Synthetic tasks in this spec's own private Area and synthetic calendar rows, both removed again. */
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { test, expect } from "./fixtures";
import { localDay } from "./target-when-helpers";
import { closeSpecArea, ensureSpecArea } from "./target-spec-isolation";

test.skip(process.env.LUMI_TARGET_PERSONAL_ACCEPTANCE_E2E !== "true",
  "needs the real isolated target store; it is opt-in");

const store = JSON.parse(process.env.LUMI_E2E_TARGET_STORE || "null") as { directory: string; ownerUserId: string } | null;
const AREA = "area:e2e:spec:calendar-601", SOURCE = "e2e-601";
function open<T>(file: string, run: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(file);
  try { db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000"); return run(db); } finally { db.close(); }
}
const legacy = <T,>(run: (db: DatabaseSync) => T) => open(path.join(process.env.LUMI_E2E_RUN_DIR!, "data", "store.sqlite"), run);
const target = <T,>(run: (db: DatabaseSync) => T) => open(path.join(store!.directory, "lumi-target.sqlite"), run);
function task(title: string, when: string | null, due: string | null = null) {
  const id = crypto.randomUUID();
  target((db) => {
    db.prepare("INSERT INTO tasks(id,area_id,title,due_on) VALUES(?,?,?,?)").run(id, AREA, title, due);
    if (when) db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES(?,?,?)").run(store!.ownerUserId, id, when);
  });
}
function disconnect() {
  legacy((db) => {
    db.prepare("DELETE FROM calendar_events WHERE source_id=?").run(SOURCE);
    db.prepare("DELETE FROM calendar_sources WHERE id=?").run(SOURCE);
  });
}
function connect(title: string, day: string) {
  disconnect();
  const now = Date.now(), start = `${day}T09:00:00.000Z`, end = `${day}T09:45:00.000Z`, id = `${SOURCE}:${title}`;
  const row = { id, sourceId: SOURCE, workspaceId: "personal", uid: title, occurrenceKey: id, slotKey: id, title, start, end, allDay: false,
    timezone: "UTC", status: "confirmed", transparency: "OPAQUE", busy: true, private: false, recurring: false };
  legacy((db) => {
    db.prepare(`INSERT INTO calendar_sources(id,workspace_id,provider,label,encrypted_url,status,last_sync_at,last_success_at,event_count,revision,created_at,updated_at)
      VALUES(?,'personal','ics','Osobní','synthetic','ready',?,?,1,1,?,?)`).run(SOURCE, now, now, now, now);
    db.prepare(`INSERT INTO calendar_events(id,source_id,workspace_id,occurrence_key,payload,start_at,end_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?)`).run(id, SOURCE, "personal", id, JSON.stringify(row), Date.parse(start), Date.parse(end), now);
  });
}
test.beforeAll(() => { if (store) ensureSpecArea(store, AREA, "E2E Kalendář 601"); });
test.afterAll(() => { if (store) { closeSpecArea(store, AREA); disconnect(); } });

for (const width of [390, 1280]) {
  test(`#601 tasks in the Calendar at ${width}px`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const t = Math.random().toString(36).slice(2, 8), phone = width === 390;
    const now = "Dnešní úkol " + t, planned = "Koupit filtr " + t, due = "Odevzdat hlášení " + t, far = "Vzdálený úkol " + t, late = "Po termínu " + t, meeting = "Porada týmu " + t;
    await page.setViewportSize({ width, height: 844 });
    task(now, localDay(0)); task(planned, localDay(3), localDay(6)); task(due, null, localDay(3)); task(far, localDay(20)); task(late, localDay(0), localDay(-1));
    connect(meeting, localDay(3));
    await page.goto("/?view=Calendar");
    const calendar = page.locator(".calendarView"), today = calendar.getByTestId("calendar-day-tasks");
    const row = (title: string) => calendar.getByRole("button", { name: "Otevřít úkol: " + title });
    await expect(today).toContainText(now, { timeout: 30_000 });
    await expect(today).toContainText("Bez času");
    await expect(today).toContainText(late);
    await expect(calendar.getByText(far)).toHaveCount(0);
    if (phone) {
      await expect(row(planned)).toHaveCount(0);
      await calendar.locator(`[data-date="${localDay(3)}"]`).click();
    }
    await expect(row(planned)).toHaveCount(1, { timeout: 15_000 });
    await expect(row(due)).toHaveCount(1);
    await expect(row(due)).toContainText("Úkol · termín");
    if (phone) await expect(row(now)).toHaveCount(0);
    expect((await row(planned).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (const theme of ["light", "night"]) {
      await page.evaluate((mode) => document.documentElement.setAttribute("data-theme", mode), theme);
      await page.screenshot({ path: info.outputPath(`calendar-${theme}.png`), fullPage: true });
    }

    // A row leads to the task and back to the Calendar.
    await row(planned).click();
    await expect(page.getByTestId("target-detail")).toContainText(planned);
    await page.goBack();
    await expect(calendar).toBeVisible();

    // An event turned into a task is there once: as the event, which leads to its task.
    if (phone) await calendar.locator(`[data-date="${localDay(3)}"]`).click();
    await calendar.getByRole("button", { name: new RegExp(meeting) }).first().click();
    await page.getByRole("button", { name: "Vytvořit úkol: " + meeting }).click();
    await expect(page.getByTestId("calendar-task-outcome")).toContainText("je naplánovaný na", { timeout: 15_000 });
    await expect(row(planned)).toHaveCount(1, { timeout: 15_000 });
    await expect(calendar.locator(".calendarDayTask, [data-calendar-task]").filter({ hasText: meeting })).toHaveCount(0);

    // A session check that fails takes the titles away until one succeeds.
    await page.goto("/?view=Calendar");
    await expect(today).toContainText(now, { timeout: 30_000 });
    await page.route("**/api/target-staging/session", (route) => route.fulfill({ status: 503, json: {} }));
    await page.context().setOffline(true);
    await expect(calendar.getByText(now)).toHaveCount(0);
    const check = page.waitForResponse("**/api/target-staging/session");
    await page.context().setOffline(false);
    await check;
    await expect(calendar.getByTestId("calendar-tasks-failed")).toBeVisible({ timeout: 15_000 });
    await expect(calendar.getByText(now)).toHaveCount(0);
    await page.unrouteAll();
    await calendar.getByTestId("calendar-tasks-failed").getByRole("button").click();
    await expect(today).toContainText(now, { timeout: 15_000 });

    // A failed read is said and can be repeated; the events stay.
    await page.route("**/api/target-staging/task-temporal/my-plan-day?*", (route) => route.fulfill({ status: 500, json: {} }));
    await page.goto("/?view=Calendar");
    await expect(calendar.getByTestId("calendar-tasks-failed")).toBeVisible({ timeout: 30_000 });
    await page.unrouteAll();
    await calendar.getByTestId("calendar-tasks-failed").getByRole("button").click();
    await expect(today).toContainText(now, { timeout: 15_000 });
  });
}
