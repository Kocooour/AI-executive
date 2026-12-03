/** V2 foundation: real personal-v1 browser theme migration. Further font,
 * pixel contrast, My Plan and offline evidence must extend this same spec. */
import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

test.skip(process.env.LUMI_TARGET_PERSONAL_ACCEPTANCE_E2E !== "true",
  "requires isolated synthetic personal-v1 fixture");

const key = "ai-executive-theme";
const colors = { night: "#140A2A", light: "#FFFFFF" } as const;
const manifests = { night: "/manifest.webmanifest", light: "/manifest-light.webmanifest" } as const;
type Theme = keyof typeof colors;

async function expectTheme(page: Page, theme: Theme) {
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", colors[theme]);
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", manifests[theme]);
  expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBe(theme);
}

for (const width of [390, 1280]) {
  for (const scheme of ["light", "dark"] as const) {
    test("fresh profile defaults to Night at " + width + "px with OS " + scheme, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/?view=MyPlanPreview&scope=personal");
      await expect(page.getByTestId("target-my-plan")).toBeVisible();
      await expectTheme(page, "night");
    });
  }

  for (const saved of [null, "system", "dark", "garbage", "light"] as const) {
    test("stored preference " + JSON.stringify(saved) + " migrates at " + width + "px", async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/?view=Settings");
      await page.evaluate(({ key, saved }) => {
        if (saved === null) localStorage.removeItem(key);
        else localStorage.setItem(key, saved);
      }, { key, saved });
      const expected = saved === "light" ? "light" : "night";
      await page.reload();
      await expectTheme(page, expected);
      await page.reload();
      await expectTheme(page, expected);
    });
  }

  test("Settings selection persists in shell and a fresh context at " + width + "px", async ({ page, browser, baseURL }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/?view=Settings");
    const appearance = page.getByLabel("Vzhled", { exact: true });
    await expect(appearance).toBeVisible();
    expect(await appearance.locator("option").evaluateAll((options) =>
      options.map((option) => ({ value: (option as HTMLOptionElement).value, text: option.textContent })))).toEqual([
      { value: "night", text: "Noc" }, { value: "light", text: "Světlý" },
    ]);
    await expect(page.locator(".themeToggle")).toHaveCount(0);
    await appearance.selectOption("light");
    await expectTheme(page, "light");
    await page.goto("/?view=MyPlanPreview&scope=personal");
    await expect(page.getByTestId("target-my-plan")).toBeVisible();
    await expectTheme(page, "light");
    await page.reload();
    await expectTheme(page, "light");
    const state = await page.context().storageState();
    const restarted = await browser.newContext({ baseURL, storageState: state, locale: "cs-CZ",
      colorScheme: "dark", viewport: { width, height: 844 } });
    try {
      const reopened = await restarted.newPage();
      await reopened.goto("/?view=Settings");
      await expect(reopened.getByLabel("Vzhled", { exact: true })).toHaveValue("light");
      await expectTheme(reopened, "light");
      const nightManifest = await reopened.request.get(manifests.night);
      const lightManifest = await reopened.request.get(manifests.light);
      expect(nightManifest.ok()).toBe(true);
      expect(lightManifest.ok()).toBe(true);
      const night = await nightManifest.json();
      const light = await lightManifest.json();
      expect(night).toMatchObject({ theme_color: colors.night, background_color: colors.night });
      expect(light).toMatchObject({ theme_color: colors.light, background_color: colors.light });
      expect({ ...night, theme_color: undefined, background_color: undefined })
        .toEqual({ ...light, theme_color: undefined, background_color: undefined });
    } finally { await restarted.close(); }
  });
}

const fontAssets = ["/fonts/v2/figtree-latin-ext-wght-normal.woff2","/fonts/v2/figtree-latin-wght-normal.woff2","/fonts/v2/source-serif-4-latin-ext-400-normal.woff2","/fonts/v2/source-serif-4-latin-400-normal.woff2"];

for (const width of [390, 1280]) {
  for (const theme of ["night", "light"] as const) {
    test("local fonts and capture styling at " + width + "px in " + theme, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript((mode) => localStorage.setItem("ai-executive-theme", mode), theme);
      const externalFonts: string[] = [];
      page.on("request", (request) => {
        if (request.resourceType() === "font" && new URL(request.url()).origin !== new URL(page.url()).origin) externalFonts.push(request.url());
      });
      await page.goto("/?view=MyPlanPreview&scope=personal");
      const plan = page.getByTestId("target-my-plan");
      await expect(plan).toBeVisible();
      await expectTheme(page, theme);
      await expect(page.locator(".appShell")).toHaveCSS("font-family", /^Figtree/);
      await expect(plan).toHaveCSS("font-family", /^Figtree/);
      const loaded = await page.evaluate(async () => {
        const faces = await document.fonts.load('400 17px Figtree', 'Lumi Příliš žluťoučký kůň');
        await document.fonts.ready;
        return { count: faces.length, loaded: faces.every(face => face.status === "loaded"),
          paths: performance.getEntriesByType("resource").map(entry => new URL(entry.name).pathname) };
      });
      expect(loaded.count).toBeGreaterThanOrEqual(2);
      expect(loaded.loaded).toBe(true);
      for (const path of fontAssets.filter(path => path.includes("figtree"))) expect(loaded.paths).toContain(path);
      if (theme === "night") {
        const fab = page.locator('[data-target-private-capture-fab="' + (width === 390 ? "mobile" : "desktop") + '"]');
        await expect(fab).toBeVisible();
        await expect(fab).toHaveCSS("width", "56px");
        await expect(fab).toHaveCSS("height", "56px");
        await expect(fab).toHaveCSS("background-color", "rgb(140, 123, 255)");
        await expect(fab).toHaveCSS("color", "rgb(21, 10, 51)");
      }
      await page.goto("/?view=Settings");
      await expect(page.getByLabel("Vzhled", { exact: true })).toBeVisible();
      await expect(page.locator(".settingsPanel")).toHaveCSS("font-family", /^Figtree/);
      expect(externalFonts).toEqual([]);
    });
  }
}
