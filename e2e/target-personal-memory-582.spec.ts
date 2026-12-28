/** #582 through the REAL isolated personal-v1 stack: the owner's sentence in the chat → Settings → Memory →
 * correction → forgotten in the database and in the viewer folder. No route mocks and no model. */
import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { openSettings, settingsSections } from "./helpers";
import { renderedContrast } from "./v2-rendered-contrast";

test.skip(process.env.LUMI_TARGET_PERSONAL_ACCEPTANCE_E2E !== "true" || process.env.LUMI_TARGET_MEMORY_E2E !== "true",
  "isolated opt-in #582 browser scenario only");
test.use({ deviceScaleFactor: 3 }); // opaque glyph cores for the contrast witness

const API = "/api/target-staging/memory";
const legacy = <T,>(run: (db: DatabaseSync) => T): T => {
  const db = new DatabaseSync(path.join(process.env.LUMI_E2E_RUN_DIR!, "data", "store.sqlite"));
  try { db.exec("PRAGMA busy_timeout=3000"); return run(db); } finally { db.close(); }
};
const stored = () => legacy((db) => db.prepare("SELECT id,literal_value AS text,review_status AS status FROM context_claims WHERE predicate='memory.statement' ORDER BY recorded_at")
  .all() as { id: string; text: string; status: string }[]);
const viewer = () => {
  const folder = path.join(process.env.LUMI_E2E_RUN_DIR!, "memory-export", "pamet");
  return existsSync(folder) ? readdirSync(folder, { recursive: true }).map(String).filter((name) => /\.(md|json)$/.test(name))
    .map((name) => readFileSync(path.join(folder, name), "utf8")).join("\n") : "";
};
/** A waiting proposal, as the local model would have left it; the model itself is not part of this scenario. */
const propose = (number: number, text: string) => legacy((db) => {
  const now = Date.now();
  db.prepare(`INSERT INTO context_claims SELECT ?,workspace_id,subject_id,predicate,literal_type,?,target_subject_id,'proposed',freshness,sensitivity,
    provenance,valid_from,valid_to,source_metadata,evidence_metadata,revision,archived_at,?,?,legacy_synced_revision
    FROM context_claims WHERE predicate='memory.statement' LIMIT 1`).run("memory:" + number, JSON.stringify(text), now, now);
});
const box = (page: Page) => page.getByTestId("target-memory");
async function openMemory(page: Page) {
  await openSettings(page);
  const tab = settingsSections(page).filter({ hasText: /^Paměť$/ });
  await expect(tab).toBeVisible({ timeout: 20_000 });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-current", "page");
  await expect(box(page).getByRole("heading", { name: "Co si Lumi pamatuje" })).toBeVisible();
}
const confirmDialog = (page: Page, name: string) => page.locator("dialog.confirmDialog").getByRole("button", { name, exact: true });

for (const width of [390, 1280]) for (const theme of ["night", "light"] as const) {
  test(`#582 remember, correct and forget ${width} ${theme}`, async ({ page, baseURL }, info) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript(({ theme, origin }) => { if (location.origin === origin) localStorage.setItem("ai-executive-theme", theme); },
      { theme, origin: new URL(baseURL!).origin });
    await page.goto("/?view=MyPlanPreview&scope=personal");
    await expect(page.getByTestId("target-my-plan")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

    // The chat writes, without any model.
    await page.locator(".topbar .aiButton").click();
    const chat = page.getByTestId("target-assistant"), input = chat.locator("input");
    await expect(input).toBeEnabled({ timeout: 30_000 });
    for (const text of ["ráno piju čaj", "kotel je v komoře"]) {
      await input.fill(`Zapamatuj si, že ${text}`);
      await input.press("Enter");
      await expect(chat.locator(".msg.assistant").last()).toContainText(`„${text}“`, { timeout: 20_000 });
      await expect(input).toBeEnabled();
    }
    await chat.getByRole("button", { name: "Zavřít" }).click();
    const [tea] = stored(), number = Number(tea.id.split(":")[1]);
    // A long list, so that a message at one end would be out of sight at the other.
    for (let i = 0; i < 12; i++) legacy((db) => db.prepare(`INSERT INTO context_claims SELECT ?,workspace_id,subject_id,predicate,literal_type,?,
      target_subject_id,review_status,freshness,sensitivity,provenance,valid_from,valid_to,source_metadata,evidence_metadata,revision,archived_at,
      recorded_at,updated_at,legacy_synced_revision FROM context_claims WHERE id=?`).run("memory:" + (800_000 + i), JSON.stringify("položka " + i), tea.id));
    propose(900_000, "chodím v úterý plavat");

    await openMemory(page);
    const items = box(page).getByRole("list", { name: "Záznamy" }).getByRole("listitem");
    await expect(items).toHaveCount(14);
    await expect(items.last()).toContainText(`Číslo ${number}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scrolling").toBe(true);
    for (const part of [items.first().locator("p"), items.first().locator("small"), box(page).getByRole("button", { name: "Zapomenout všechno" })])
      expect((await renderedContrast(page, part, 4.5, "text")).minimum).toBeGreaterThanOrEqual(4.5);
    for (const button of await box(page).getByRole("button").all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: info.outputPath(`memory-${theme}-${width}.png`), fullPage: true, scale: "css" });

    await box(page).getByRole("button", { name: "Zapamatovat 900000" }).click();
    await expect(items).toHaveCount(15);
    await expect(box(page).getByRole("status")).toHaveText("Zapamatováno.");
    await expect(box(page).getByRole("group", { name: "Návrhy k potvrzení" })).toHaveCount(0);
    if (theme === "night") await page.screenshot({ path: info.outputPath(`notice-${width}.png`), animations: "disabled", scale: "css" });

    // Correct: a refused wording keeps what was typed.
    await box(page).getByRole("button", { name: `Opravit ${number}`, exact: true }).click();
    const field = box(page).getByRole("textbox", { name: `Znění záznamu ${number}` });
    await expect(field).toBeFocused();
    await field.fill("heslo k wi-fi je čaj");
    await box(page).getByRole("button", { name: "Uložit" }).click();
    await expect(box(page).getByRole("alert")).toContainText("správce hesel");
    await expect(box(page).getByRole("alert")).toBeInViewport({ ratio: 1 });
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("heslo k wi-fi je čaj");
    await field.fill("ráno piju kávu");
    await box(page).getByRole("button", { name: "Uložit" }).click();
    await expect(box(page).getByRole("status")).toHaveText("Opraveno.");
    await expect(box(page).getByRole("status")).toBeFocused();
    await expect(box(page).getByRole("status")).toBeInViewport({ ratio: 1 });
    // Cancel returns to the button; an unsaved draft is not dropped without asking.
    const correct = box(page).getByRole("button", { name: `Opravit ${number}`, exact: true });
    await correct.click();
    await field.fill("rozepsaný text");
    await box(page).getByRole("button", { name: `Opravit ${number + 1}`, exact: true }).click();
    await expect(page.locator("dialog.confirmDialog")).toContainText("rozepsaný text");
    await confirmDialog(page, "Zrušit").click();
    await expect(field).toHaveValue("rozepsaný text");
    await box(page).getByRole("button", { name: "Zrušit", exact: true }).click();
    await expect(correct).toBeFocused();
    await expect(items.filter({ hasText: "ráno piju čaj" })).toHaveCount(0);
    expect(stored().map((row) => JSON.parse(row.text))).not.toContain("ráno piju čaj");
    expect(viewer()).toContain("ráno piju kávu");
    expect(viewer()).not.toContain("ráno piju čaj");

    // Forget: nothing happens without the confirmation.
    const forget = box(page).getByRole("button", { name: `Zapomenout ${number}`, exact: true });
    await forget.click();
    await confirmDialog(page, "Zrušit").click();
    expect(stored()).toHaveLength(15);
    await forget.click();
    await expect(page.locator("dialog.confirmDialog")).toContainText("ráno piju kávu");
    await confirmDialog(page, "Zapomenout").click();
    await expect(items).toHaveCount(14);
    expect(viewer()).not.toContain("ráno piju kávu");

    const toggle = box(page).getByRole("checkbox", { name: "Lumi mi smí navrhnout, co si zapamatovat" });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(box(page).getByRole("status")).toHaveText("Uloženo.");
    await page.reload();
    await openMemory(page);
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(toggle).toBeChecked();

    // The answer of a committed change is lost: the page reads the real state instead of guessing.
    await page.route("**" + API, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await route.fetch();
      await route.abort();
    });
    await box(page).getByRole("button", { name: "Zapomenout všechno" }).click();
    await confirmDialog(page, "Zapomenout všechno").click();
    await expect(box(page)).toContainText("Lumi si zatím nic nepamatuje.");
    await expect(box(page).getByRole("status")).toContainText("skutečný aktuální stav");
    await page.unroute("**" + API);
    expect(stored()).toHaveLength(0);
    expect(viewer()).toContain("Paměť je prázdná.");
  });
}
