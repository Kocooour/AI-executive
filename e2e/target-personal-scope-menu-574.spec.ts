/** #574 through the REAL isolated personal-v1 stack: one scope switcher, no workspace menu, and calendars and
 * mail that show everything connected whatever older workspace is remembered in the browser or chosen in
 * Settings. Synthetic rows in the throwaway legacy store; Gmail is the local mock. Every row is removed
 * again, because the #501 scenario of the same run compares the protected tables. */
import {pickScope} from "./target-scope-helpers";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { confirmDialog, openSettings, settingsSections } from "./helpers";
import { startGmailMock, mockGmailRefresh } from "./gmail-mock";
import { gmailMockPort } from "../playwright.config";
import { sealMail } from "../lib/mail-gmail";

test.skip(process.env.LUMI_TARGET_PERSONAL_ACCEPTANCE_E2E !== "true",
  "needs the real isolated target store; it is opt-in");

const team = "e2e-574-team";
const calendars = [["e2e-574-a", "personal"], ["e2e-574-b", team]] as const;
const mails = [
  ["57400000-0000-4000-8000-000000000001", "personal", "first-574@example.invalid", 1],
  ["57400000-0000-4000-8000-000000000002", team, "second-574@example.invalid", 2],
  ["57400000-0000-4000-8000-000000000003", team, "first-574@example.invalid", 3],
  ["57400000-0000-4000-8000-000000000004", "personal", "own-574@example.invalid", 4],
] as const;

function legacyStore<T>(run: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path.join(process.env.LUMI_E2E_RUN_DIR!, "data", "store.sqlite"));
  try { db.exec("PRAGMA busy_timeout=3000"); return run(db); } finally { db.close(); }
}
function clear(db: DatabaseSync) {
  db.prepare("DELETE FROM calendar_events WHERE source_id LIKE 'e2e-574-%'").run();
  db.prepare("DELETE FROM calendar_sources WHERE id LIKE 'e2e-574-%'").run();
  db.prepare("DELETE FROM mail_accounts WHERE id LIKE '57400000-%'").run();
  db.prepare("DELETE FROM entities WHERE id=?").run("workspace:" + team);
}
function seed(db: DatabaseSync, day: string) {
  clear(db);
  const now = Date.now();
  db.prepare("INSERT INTO entities(id,payload,updated_at) VALUES(?,?,?)").run("workspace:" + team, JSON.stringify({
    id: "workspace:" + team, type: "workspace", workspaceId: team, title: "Tým 574", status: "active",
    properties: { kind: "shared", role: "owner" }, createdAt: now, updatedAt: now }), now);
  for (const [id, workspace] of calendars) {
    db.prepare(`INSERT INTO calendar_sources(id,workspace_id,provider,label,encrypted_url,status,last_sync_at,last_success_at,event_count,revision,created_at,updated_at)
      VALUES(?,?,'ics',?,'synthetic','ready',?,?,2,1,?,?)`).run(id, workspace, id, now, now, now, now);
    for (const [uid, title, hour] of [[id, "Událost " + id, id.endsWith("a") ? "09" : "11"], ["shared-574", "Společná 574", "13"]]) {
      const start = `${day}T${hour}:00:00.000Z`, end = `${day}T${hour}:45:00.000Z`;
      const event = { id: id + ":" + uid, sourceId: id, workspaceId: workspace, uid, occurrenceKey: uid + ":" + start, slotKey: uid + ":" + start,
        title, start, end, allDay: false, timezone: "UTC", status: "confirmed", transparency: "OPAQUE", busy: true, private: false };
      db.prepare("INSERT INTO calendar_events(id,source_id,workspace_id,occurrence_key,payload,start_at,end_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
        .run(event.id, id, workspace, event.occurrenceKey, JSON.stringify(event), Date.parse(start), Date.parse(end), now);
    }
  }
  process.env.AI_EXECUTIVE_MAIL_SECRET ||= "e2e-only-mail-encryption-key-0123456789"; // the test server's key (playwright.config.ts)
  for (const [id, workspace, email, updated] of mails)
    db.prepare("INSERT INTO mail_accounts(id,provider,workspace_id,email,encrypted_refresh_token,created_at,updated_at) VALUES(?,'gmail',?,?,?,1,?)")
      .run(id, workspace, email, sealMail(mockGmailRefresh), updated);
}

async function noWorkspaceMenu(page: Page) {
  await expect(page.locator(".topbar")).toBeVisible();
  await expect(page.locator(".workspaceSwitcher, .mobileWorkspaceButton, .workspaceMenu, .pageIntro .eyebrow")).toHaveCount(0);
}
async function calendarShowsEverything(page: Page) {
  const view = page.locator(".calendarView");
  await expect(view.getByText("Událost e2e-574-a").first()).toBeVisible();
  await expect(view.getByText("Událost e2e-574-b").first()).toBeVisible();
  // One event in two calendars is one row.
  await expect(view.getByText("Společná 574")).toHaveCount(1);
}

for (const width of [390, 1280]) {
  test(`#574: one scope switcher, every calendar and mailbox at ${width}px`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/?view=MyPlanPreview");
    const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    const day = new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(new Date());
    const gmail = await startGmailMock(gmailMockPort);
    try {
      legacyStore((db) => seed(db, day));

      for (const remembered of ["personal", team, "all"]) {
        await page.evaluate((id) => localStorage.setItem("ai-executive-active-workspace", id), remembered);
        await page.goto("/?view=Calendar");
        await noWorkspaceMenu(page);
        await calendarShowsEverything(page);
      }

      for (const view of ["MyPlanPreview", "Projects"]) {
        await page.goto("/?view=" + view);
        await noWorkspaceMenu(page);
        await expect(page.getByTestId("target-scope-switcher")).toHaveCount(1);
      }
      // The active navigation follows the reading scope, not the remembered workspace ("all" above).
      const tint = () => page.locator(".appShell").evaluate((shell) => getComputedStyle(shell).getPropertyValue("--workspace-color").trim());
      await expect(page.locator(".appShell")).not.toHaveAttribute("data-workspace-tone", /.*/);
      const tints: string[] = [];
      for (const scope of ["all", "personal", "shared"] as const) {
        await pickScope(page, scope);
        await expect(page.locator(".v2ReadScope")).toHaveAttribute("data-read-scope", scope);
        tints.push(await tint());
      }
      expect(new Set(tints).size).toBe(3);

      // The header has no hole where the button was: the scope switcher starts at the left edge of the bar on a phone.
      if (width === 390) {
        const field = (await page.locator(".topbar .mobileSearchButton").boundingBox())!;
        const chat = (await page.locator(".topbar .aiButton").boundingBox())!;
        expect(Math.min(field.width, field.height, chat.width, chat.height)).toBeGreaterThanOrEqual(44);
        expect(Math.abs(field.y - chat.y)).toBeLessThan(3);
        await page.goto("/?view=MyPlanPreview");
        const scope = (await page.locator(".topbar").getByTestId("target-scope-switcher").boundingBox())!;
        const bar = (await page.locator(".topbar").boundingBox())!;
        expect(scope.x).toBeLessThan(24);
        expect(bar.height).toBeLessThan(80);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      }

      await page.goto("/?view=Inbox");
      await noWorkspaceMenu(page);
      await page.locator('[data-inbox-tab="mail"]').click();
      const reader = page.locator(".mailReader");
      // One address under two workspaces is one mailbox in the reader.
      await expect(reader.getByText("first-574@example.invalid")).toHaveCount(1);
      // Mailboxes of two different older spaces open side by side, each under its own account and space.
      const openMailboxes = async () => {
        for (const [id, workspace, email] of [mails[2], mails[3], mails[1]]) {
          const row = reader.locator(".calendarSources > div").filter({ hasText: email });
          const request = page.waitForRequest("**/api/mail/gmail/messages");
          await row.getByRole("button", { name: "Doručené" }).click();
          expect((await request).postDataJSON()).toMatchObject({ accountId: id, workspaceId: workspace });
          await reader.getByRole("button", { name: "Přečíst zprávu" }).click();
          await expect(reader.getByRole("region", { name: "Detail e-mailu" })).toContainText("E2E zpráva");
        }
      };
      await openMailboxes();

      // With nothing connected the reader does not send the owner to another space.
      await page.route("**/api/mail/gmail?*", (route) => route.fulfill({ contentType: "application/json", body: '{"accounts":[]}' }));
      await page.reload();
      await page.locator('[data-inbox-tab="mail"]').click();
      await expect(reader.getByText("Žádný Gmail není připojený.")).toBeVisible();
      await expect(reader).not.toContainText("prostoru");
      await page.unroute("**/api/mail/gmail?*");

      await openSettings(page);
      await settingsSections(page).filter({ hasText: "Pošta" }).click();
      const settings = page.locator(".settingsPanel");
      // Both connections of the same address stay manageable, told apart by the older space.
      await expect(settings.getByText("first-574@example.invalid")).toHaveCount(2);
      await expect(settings.getByText("Gmail · Pouze ke čtení · Tým 574").or(settings.locator("small", { hasText: "Tým 574" })).first()).toBeVisible();
      // Turning one account off while the status is unavailable leaves the other accounts unknown, not "off".
      await page.route("**/api/mail/gmail/sync", (route) => route.request().postDataJSON().action === "status"
        ? route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"temporary"}' })
        : route.fulfill({ contentType: "application/json", body: '{"accounts":[]}' }));
      await settingsSections(page).filter({ hasText: "Kalendář" }).click();
      await settingsSections(page).filter({ hasText: "Pošta" }).click();
      const accounts = settings.getByRole("heading", { name: "Synchronizace metadat" });
      const unknown = settings.getByText("Stav neznámý", { exact: true });
      await expect(settings.getByText("second-574@example.invalid")).toBeVisible();
      const connected = await accounts.count();
      expect(connected).toBeGreaterThanOrEqual(mails.length);
      await expect(unknown).toHaveCount(connected);
      const disabled = page.waitForResponse((response) => response.url().endsWith("/api/mail/gmail/sync")
        && response.request().postDataJSON().action === "disable");
      await settings.getByRole("button", { name: "Vypnout a smazat metadata" }).first().click();
      await confirmDialog(page).getByRole("button", { name: "Vypnout a smazat" }).click();
      await disabled;
      await expect(settings.getByRole("button", { name: "Vypnout a smazat metadata" }).first()).toBeEnabled();
      await expect(unknown).toHaveCount(connected);
      await page.unroute("**/api/mail/gmail/sync");

      // A status answer from before the change arrives after it: the account must not look turned on again.
      const target = settings.locator(".calendarSources > div").filter({ hasText: "own-574@example.invalid" });
      const state = (index: number, retentionDays: number) => ({ accountId: mails[index][0], workspaceId: mails[index][1], enabled: true,
        retentionDays, lastSyncedAt: null, indexedCount: 1, reconciliationPending: 0, historyPending: false, discoveryPending: false });
      let turnedOff = false, reads = 0;
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      await page.route("**/api/mail/gmail/sync", async (route) => {
        const answer = (accounts: unknown[]) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ accounts }) });
        if (route.request().postDataJSON().action === "disable") { turnedOff = true; await answer([]); return; }
        reads++;
        const accountsNow = turnedOff ? [state(1, 7)] : [state(1, 7), state(3, 7)];
        if (!turnedOff) await held;
        await answer(accountsNow);
      });
      await settingsSections(page).filter({ hasText: "Kalendář" }).click();
      await settingsSections(page).filter({ hasText: "Pošta" }).click();
      await target.getByRole("button", { name: "Vypnout a smazat metadata" }).click();
      const readsBefore = reads;
      expect(readsBefore).toBeGreaterThan(0);
      await confirmDialog(page).getByRole("button", { name: "Vypnout a smazat" }).click();
      await expect(target.getByText("Synchronizace vypnutá")).toBeVisible();
      const late = page.waitForResponse("**/api/mail/gmail/sync");
      release();
      await late;
      await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      await expect(target.getByText("Synchronizace vypnutá")).toBeVisible();
      const other = settings.locator(".calendarSources > div").filter({ hasText: "second-574@example.invalid" });
      await expect(other.getByText("Synchronizace zapnutá")).toBeVisible();
      await expect(other.getByLabel("Uchovávání")).toHaveValue("7");
      expect(reads).toBeGreaterThan(readsBefore);
      await page.unroute("**/api/mail/gmail/sync");
      await settingsSections(page).filter({ hasText: "Starší prostory" }).click();
      await expect(settings.getByText("Tato volba platí jen pro Agenty a Kontext.")).toBeVisible();
      await page.getByLabel("Aktuální pohled").selectOption("personal");
      const before = await tint();
      await page.getByLabel("Aktuální pohled").selectOption(team);
      expect(await tint()).toBe(before);
      await settingsSections(page).filter({ hasText: "Kalendář" }).click();
      for (const [id] of calendars) await expect(settings.getByText(id, { exact: true })).toBeVisible();
      await page.locator('[data-nav-view="Calendar"]:visible').first().click();
      await calendarShowsEverything(page);
      // The older space chosen above changes nothing about mail either.
      await page.goto("/?view=Inbox");
      await page.locator('[data-inbox-tab="mail"]').click();
      await openMailboxes();
    } finally {
      legacyStore(clear);
      await gmail.close();
    }
  });
}
