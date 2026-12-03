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
