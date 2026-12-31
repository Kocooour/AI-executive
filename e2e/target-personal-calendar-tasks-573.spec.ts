/** #573 through the REAL isolated personal-v1 stack: a calendar event becomes a private task only after the
 * owner confirms it. Synthetic calendar rows in the throwaway legacy store, removed again afterwards; the
 * only interception drops one response after the real server has committed. */
import {pickScope} from "./target-scope-helpers";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { localDay } from "./target-when-helpers";
import { renderedContrast } from "./v2-rendered-contrast";

test.skip(process.env.LUMI_TARGET_PERSONAL_ACCEPTANCE_E2E !== "true",
  "needs the real isolated target store; it is opt-in");

test.use({ deviceScaleFactor: 3 }); // opaque glyph cores for the contrast witness

const SOURCE = "e2e-573", API = "**/api/target-staging/calendar-tasks";
function open<T>(file: string, run: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(file);
  try { db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000"); return run(db); } finally { db.close(); }
}
const legacy = <T,>(run: (db: DatabaseSync) => T) => open(path.join(process.env.LUMI_E2E_RUN_DIR!, "data", "store.sqlite"), run);
const target = <T,>(run: (db: DatabaseSync) => T) =>
  open(path.join((JSON.parse(process.env.LUMI_E2E_TARGET_STORE!) as { directory: string }).directory, "lumi-target.sqlite"), run);
const tasks = (title: string) => target((db) => db.prepare(`SELECT t.id,t.due_on AS due,t.status,a.kind,
  (SELECT when_on FROM personal_task_plans p WHERE p.task_id=t.id) AS whenOn
  FROM tasks t JOIN areas a ON a.id=t.area_id WHERE t.title=?`).all(title) as Record<string, unknown>[]);

function clear() {
  legacy((db) => {
    db.prepare("DELETE FROM calendar_events WHERE source_id=?").run(SOURCE);
    db.prepare("DELETE FROM calendar_sources WHERE id=?").run(SOURCE);
  });
}
function event(uid: string, title: string, day: string, hour: number, recurring = false) {
  const start = new Date(`${day}T${String(hour).padStart(2, "0")}:00:00Z`).toISOString();
  const end = new Date(Date.parse(start) + 45 * 60_000).toISOString();
  const row = { id: `${SOURCE}:${uid}:${start}`, sourceId: SOURCE, workspaceId: "personal", uid, occurrenceKey: `${uid}:${start}`,
    slotKey: `${uid}:${start}`, title, start, end, allDay: false, timezone: "UTC", status: "confirmed", transparency: "OPAQUE",
    busy: true, private: false, recurring };
  legacy((db) => db.prepare(`INSERT INTO calendar_events(id,source_id,workspace_id,occurrence_key,payload,start_at,end_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`).run(row.id, SOURCE, "personal", row.occurrenceKey, JSON.stringify(row), Date.parse(start), Date.parse(end), Date.now()));
  return row;
}
function connect() {
  clear();
  const now = Date.now();
  legacy((db) => db.prepare(`INSERT INTO calendar_sources(id,workspace_id,provider,label,encrypted_url,status,last_sync_at,last_success_at,event_count,revision,created_at,updated_at)
    VALUES(?,'personal','ics','Osobní','synthetic','ready',?,?,2,1,?,?)`).run(SOURCE, now, now, now, now));
}
const block = (page: Page) => page.getByTestId("calendar-suggestions");
// After a write the plan is read again through the one-at-a-time read queue; the message returns with it.
const SETTLED = { timeout: 15_000 };
const outcome = (page: Page) => page.getByTestId("calendar-task-outcome");
const card = (page: Page, title: string) => block(page).getByRole("article").filter({ hasText: title });
async function plan(page: Page) {
  await page.goto("/?view=MyPlanPreview&scope=personal");
  await expect(page.getByTestId("target-my-plan").getByRole("region", { name: /^Dnes a dřívější/ })).toBeVisible({ timeout: 30_000 });
}

test.afterEach(clear);

for (const width of [390, 1280]) {
  test(`#573 suggestions in My Plan at ${width}px`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const t = Math.random().toString(36).slice(2, 8), pay = "Zaplatit pojištění " + t, meeting = "Porada týmu " + t, rent = "Uhradit nájem " + t;
    await page.setViewportSize({ width, height: 844 });
    connect();
    event("pay-" + t, pay, localDay(1), 9);
    event("team-" + t, meeting, localDay(1), 11);

    await plan(page);
    await expect(block(page).getByRole("article")).toHaveCount(1);
    await expect(card(page, pay)).toContainText("Návrh Lumi");
    await expect(card(page, pay)).toContainText("zítra · Nezařazeno · soukromé");
    await card(page, pay).getByText("Proč?").click();
    await expect(card(page, pay)).toContainText("Název začíná slovem „Zaplatit“. Z kalendáře Osobní, zítra, ");
    await expect(card(page, pay)).toHaveCSS("border-top-style", "dashed");
    for (const button of await card(page, pay).getByRole("button").all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (const theme of ["light", "night"]) {
      await page.evaluate((mode) => localStorage.setItem("ai-executive-theme", mode), theme);
      await plan(page);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      for (const part of [card(page, pay).getByRole("heading"), card(page, pay).locator(".lumiSuggestionBadge"),
        card(page, pay).locator(".lumiSuggestionFacts"), card(page, pay).getByRole("button", { name: "Není úkol: " + pay })])
        expect((await renderedContrast(page, part, 4.5, "text")).minimum).toBeGreaterThanOrEqual(4.5);
      await page.screenshot({ path: info.outputPath(`suggestion-${theme}.png`) });
    }

    // Accept: exactly one private task, planned for the event's day and without a deadline.
    await card(page, pay).getByRole("button", { name: "Přidat úkol: " + pay }).click();
    await expect(outcome(page)).toContainText("je naplánovaný na zítra", SETTLED);
    expect(tasks(pay)).toEqual([{ id: expect.any(String), due: null, status: "open", kind: "private", whenOn: localDay(1) }]);
    await expect(page.getByTestId("target-my-plan").locator("li").filter({ hasText: pay })).toHaveCount(1);
    await expect(card(page, pay)).toHaveCount(0);

    // Undo removes the task and the suggestion is back; "Not a task" survives a reload.
    await outcome(page).getByRole("button", { name: "Zpět" }).click();
    await expect(outcome(page)).toContainText("Vráceno", SETTLED);
    expect(tasks(pay)).toEqual([]);
    await expect(card(page, pay)).toBeVisible();
    await card(page, pay).getByRole("button", { name: "Není úkol: " + pay }).click();
    await expect(outcome(page)).toContainText("už nebudu navrhovat", SETTLED);
    await plan(page);
    await expect(block(page)).toHaveCount(0);

    // A repeating event asks what the answer is about. Esc goes back to the button.
    for (const n of [1, 2]) event("rent-" + t, rent, localDay(n), 7, true);
    await plan(page);
    await expect(card(page, rent)).toHaveCount(1);
    const notTask = card(page, rent).getByRole("button", { name: "Není úkol: " + rent });
    await notTask.click();
    await expect(card(page, rent).getByRole("button", { name: "Jen tuto" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(notTask).toBeFocused();
    await notTask.click();
    await card(page, rent).getByRole("button", { name: "Všechna opakování" }).click();
    await expect(outcome(page)).toContainText("ani další opakování", SETTLED);
    await expect(card(page, rent)).toHaveCount(0);
    await outcome(page).getByRole("button", { name: "Zpět" }).click();
    await expect(card(page, rent)).toHaveCount(1);
    await expect(outcome(page)).toContainText("Vráceno", SETTLED);
    await outcome(page).getByRole("button", { name: "Zavřít" }).click();
    await expect(card(page, rent).getByRole("button", { name: /^Přidat úkol/ })).toBeFocused();

    // Three at a time; the rest on request, with the focus on the first new one.
    for (const n of [2, 3, 4]) event(`more-${n}-${t}`, `Koupit ${n} ${t}`, localDay(n), 9);
    await plan(page);
    await expect(block(page).getByRole("article")).toHaveCount(3);
    await block(page).getByRole("button", { name: "Zobrazit další (1)" }).click();
    await expect(block(page).getByRole("article")).toHaveCount(4);
    await expect(card(page, `Koupit 4 ${t}`).getByRole("button", { name: /^Přidat úkol/ })).toBeFocused();
    // Suggestions make private tasks, so they are not part of the Shared view.
    await pickScope(page,"shared");
    await expect(block(page)).toHaveCount(0);
  });

  test(`#573 a changed event and a lost answer at ${width}px`, async ({ page }) => {
    test.setTimeout(120_000);
    const t = Math.random().toString(36).slice(2, 8), before = "Objednat revizi " + t, after = "Objednat kominíka " + t;
    await page.setViewportSize({ width, height: 844 });
    connect();
    const row = event("order-" + t, before, localDay(1), 9);
    await plan(page);
    await expect(card(page, before)).toBeVisible();

    legacy((db) => db.prepare("UPDATE calendar_events SET payload=? WHERE id=?").run(JSON.stringify({ ...row, title: after }), row.id));
    await card(page, before).getByRole("button", { name: "Přidat úkol: " + before }).click();
    await expect(outcome(page)).toContainText("Událost se mezitím změnila", SETTLED);
    await expect(card(page, after)).toBeVisible();
    expect([...tasks(before), ...tasks(after)]).toEqual([]);

    // The server commits, the answer is lost: the same command is sent again and there is still one task.
    const commands: string[] = [];
    let drop = true, limited = true;
    await page.route(API, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      commands.push((route.request().postDataJSON() as { commandId: string }).commandId);
      if (!drop) {
        if (!limited) return route.fallback();
        limited = false; // the first repeat is refused before the server looks at the command
        return route.fulfill({ status: 429, json: { error: "Too many requests" } });
      }
      drop = false;
      await route.fetch();
      await route.abort("connectionreset");
    });
    await card(page, after).getByRole("button", { name: "Přidat úkol: " + after }).click();
    await expect(outcome(page)).toContainText("Nevím jistě", SETTLED);
    await outcome(page).getByRole("button", { name: "Ověřit znovu" }).click();
    await expect.poll(() => commands.length).toBe(2);
    await expect(outcome(page)).toContainText("Nevím jistě", SETTLED);
    await outcome(page).getByRole("button", { name: "Ověřit znovu" }).click();
    await expect(outcome(page)).toContainText("je naplánovaný na zítra", SETTLED);
    expect(commands).toHaveLength(3);
    expect(new Set(commands).size).toBe(1);
    expect(tasks(after)).toHaveLength(1);
    await expect(card(page, after)).toHaveCount(0);
  });

  test(`#573 "Create task" in the Calendar at ${width}px`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const t = Math.random().toString(36).slice(2, 8), meeting = "Porada týmu " + t;
    await page.setViewportSize({ width, height: 844 });
    connect();
    event("team-" + t, meeting, localDay(1), 9);
    await page.goto("/?view=Calendar");
    const calendar = page.locator(".calendarView");
    if (width === 390) await calendar.locator(`[data-date="${localDay(1)}"]`).click();
    const row = calendar.getByRole("button", { name: new RegExp(meeting) }).first();
    await row.click();
    await expect(page.getByText(`Vznikne soukromý úkol „${meeting}“ v Nezařazeno na zítra.`)).toBeVisible();
    await page.screenshot({ path: info.outputPath("calendar.png") });
    await page.getByRole("button", { name: "Vytvořit úkol: " + meeting }).click();
    await expect(outcome(page)).toContainText("je naplánovaný na zítra", SETTLED);
    expect(tasks(meeting)).toEqual([{ id: expect.any(String), due: null, status: "open", kind: "private", whenOn: localDay(1) }]);

    // The event now leads to its task, and stays in the calendar.
    const openTask = page.getByRole("button", { name: "Otevřít úkol: " + meeting });
    if (width === 390) await row.click(); // the panel closed itself, the desktop row stays open
    await openTask.click();
    await expect(page.getByTestId("target-detail")).toContainText(meeting);
    await page.goBack();
    await expect(calendar).toBeVisible();
    await expect(calendar.getByText(meeting).first()).toBeVisible();
  });
}
