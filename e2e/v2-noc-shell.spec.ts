/** V2: real personal-v1 browser theme migration and first visual witness.
 * This does not certify every route or authorize offline private-data reads. */
import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";
import { renderedContrast, renderedAreaTint } from "./v2-rendered-contrast";

test.skip(process.env.LUMI_TARGET_PERSONAL_ACCEPTANCE_E2E !== "true",
  "requires isolated synthetic personal-v1 fixture");

const key = "ai-executive-theme";
const colors = { night: "#140A2A", light: "#FFFFFF" } as const;
const manifests = { night: "/manifest.webmanifest", light: "/manifest-light.webmanifest" } as const;
type Theme = keyof typeof colors;

async function expectTheme(page: Page, theme: Theme) {
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expect(page.locator('meta[name="theme-color"]')).toHaveCount(1);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", colors[theme]);
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", manifests[theme]);
  expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBe(theme);
}

async function openSettings(page: Page, width: number) {
  await page.goto("/?view=MyPlanPreview&scope=personal");
  await expect(page.getByTestId("target-my-plan")).toBeVisible();
  if (width === 390) {
    await page.locator('.mobileNav [data-nav-tab="More"]').click();
    await page.locator('.mobileMore [data-nav-view="Settings"]').click();
  } else {
    await page.locator('.sidebarActions [data-nav-system="Settings"]').click();
  }
  await expect(page.locator(".settingsPanel")).toBeVisible();
  await expect(page.getByLabel("Vzhled", { exact: true })).toBeVisible();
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
    await openSettings(page, width);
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
      await openSettings(reopened, width);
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
    test("local fonts and capture styling at " + width + "px in " + theme, async ({ page, context, baseURL }, testInfo) => {
      test.setTimeout(180_000);
      if (!baseURL) throw Error("isolated base URL required");
      const store = JSON.parse(process.env.LUMI_E2E_TARGET_STORE || "null") as { seed: { areaTitle: string } } | null;
      if (!store) throw Error("real synthetic store required");
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript(({mode,origin}) => {
        if (location.origin === origin) localStorage.setItem("ai-executive-theme", mode);
      }, {mode:theme,origin:new URL(baseURL).origin});
      const externalFonts: string[] = [];
      page.on("request", (request) => {
        if (request.resourceType() === "font" && new URL(request.url()).origin !== new URL(baseURL).origin) externalFonts.push(request.url());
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
      const fab = page.locator('[data-target-private-capture-fab="' + (width === 390 ? "mobile" : "desktop") + '"]');
      if (theme === "night") {
        await expect(fab).toBeVisible();
        await expect(fab).toHaveCSS("width", "56px");
        await expect(fab).toHaveCSS("height", "56px");
        await expect(fab).toHaveCSS("background-color", "rgb(140, 123, 255)");
        await expect(fab).toHaveCSS("color", "rgb(21, 10, 51)");
      }
      // Create and plan an actual authorized synthetic task through the same
      // UI as the real-store acceptance suite. No fabricated response or DOM.
      const title = "V2 vzhled " + width + " " + theme;
      await fab.click();
      await page.getByTestId("target-capture-task-kind").click();
      await page.getByTestId("target-private-task-area").selectOption({label: store.seed.areaTitle});
      await page.getByTestId("target-private-task-form").getByRole("textbox", {name: "Název úkolu"}).fill(title);
      const created = page.waitForResponse(response => response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/target-staging/tasks");
      await page.getByTestId("target-private-task-save").click();
      expect((await created).status()).toBe(201);
      await expect(page.getByTestId("target-private-task-created")).toBeVisible();
      await page.getByRole("button", {name: "Skrýt"}).click();
      await page.getByRole("button", {name: "Naplánovat osobně na dnešek: " + title}).click();
      const today = plan.getByRole("region", {name: /^Dnes a dřívější/});
      const task = today.getByText(title, {exact: true});
      await expect(task).toBeVisible();
      const accent = page.getByTestId("v2-plan-title-accent");
      await expect(accent).toBeVisible();
      const todayCount = Number(await today.locator(".stagingMyPlanCount").textContent());
      expect(todayCount).toBeGreaterThan(0);
      await expect(accent).toHaveText("Dnes a dřívější: " + new Intl.NumberFormat("cs-CZ").format(todayCount));
      await expect(accent).toHaveCSS("font-family", /^["']?Source Serif 4/);
      await expect(accent).toHaveCSS("font-size", width === 390 ? "26px" : "42px");
      await expect(accent).toHaveCSS("font-weight", "400");
      await expect(page.locator(".pageTitleRow h1")).toHaveCSS("font-size", width === 390 ? "32px" : "48px");
      await expect(page.locator(".pageTitleRow h1")).toHaveCSS("font-weight", "600");
      expect(parseFloat(await accent.evaluate(el => getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(24);
      const serif = await page.evaluate(async () => {
        await document.fonts.ready;
        return { faces: [...document.fonts].filter(face => face.family.replace(/["']/g, "") === "Source Serif 4")
            .map(face => face.status),
          paths: performance.getEntriesByType("resource").map(entry => new URL(entry.name).pathname) };
      });
      // The title contains both ASCII and Czech extended glyphs, so both faces
      // must already have been loaded by actual rendering (not fonts.load()).
      expect(serif.faces).toEqual(["loaded", "loaded"]);
      for (const path of fontAssets.filter(path => path.includes("source-serif-4"))) expect(serif.paths).toContain(path);

      const switcher = page.getByTestId("target-scope-switcher");
      for (const scope of ["all", "shared", "personal"] as const) {
        const radio = switcher.locator('[data-scope-option="' + scope + '"]');
        await radio.click();
        await expect(radio).toHaveAttribute("aria-checked", "true");
        await expect(page.locator('.v2ReadScope[data-read-scope="' + scope + '"]')).toHaveCount(1);
        if (theme === "night") {
          const expected = {all: "167, 139, 250", personal: "74, 222, 128", shared: "96, 165, 250"}[scope];
          await expect(page.locator(".topbar")).toHaveCSS("background-image", new RegExp("rgb\\(" + expected + "\\)"));
          await expect(page.locator(".topbar")).toHaveCSS("background-size", "100% 3px");
        }
      }
      await expect(task).toBeVisible();
      await page.mouse.move(0, 0);
      await page.screenshot({ path: testInfo.outputPath("my-plan-" + theme + "-" + width + ".png"), animations: "disabled" });

      const h1 = page.locator(".pageTitleRow h1");
      // The title witness includes the decorative legacy star. It must not
      // use the lower-contrast yellow day indicator in either theme.
      const titleInk = await h1.evaluate(el=>({title:getComputedStyle(el).color,
        decoration:getComputedStyle(el,"::before").color}));
      expect(titleInk.decoration).toBe(titleInk.title);
      const group = today.locator('.stagingMyPlanArea[data-area-kind="private"]').filter({hasText:title});
      await expect(group).toHaveCount(1);
      await expect(plan).toHaveCSS("background-color","rgba(0, 0, 0, 0)");
      await expect(group).toHaveCSS("background-color",theme==="night"?"rgba(74, 222, 128, 0.09)":"rgb(220, 252, 231)");
      const tint = await renderedAreaTint(page, group, theme==="night"?[74,222,128,0.09]:[220,252,231,1],testInfo);
      expect(tint.maxError).toBeLessThanOrEqual(2);
      expect(tint.changedPixels).toBe(tint.sampleCount);
      const witnesses = [
        await renderedContrast(page, h1, 3, "text"),
        await renderedContrast(page, accent, 3, "gradient", testInfo),
        await renderedContrast(page, task, 4.5, "text"),
        await renderedContrast(page, today.getByRole("button", {name: "Dokončit úkol: " + title}), 3, "outline"),
        await renderedContrast(page, switcher.locator('[aria-checked="true"]'), 3, "border"),
      ];
      const selectedScope = switcher.locator('[aria-checked="true"]');
      await selectedScope.focus();
      // Keyboard navigation exercises the actual focus-visible style.
      await selectedScope.press("ArrowRight");
      await expect(switcher.locator('[aria-checked="true"]')).toBeFocused();
      if (theme === "night") await expect(switcher.locator('[aria-checked="true"]')).toHaveCSS("outline-color", "rgb(155, 231, 255)");
      if (width === 390) {
        await page.locator('[aria-controls="mobile-more-dialog"]').click();
        await expect(page.locator(".mobileMore")).toBeVisible();
        if (theme === "night") await expect(page.locator(".mobileMore")).toHaveCSS("background-color", "rgb(36, 18, 74)");
        await page.locator(".mobileMoreClose").click();
      } else {
        await expect(page.locator(".appShell > aside")).toBeVisible();
      }
      await switcher.locator('[data-scope-option="personal"]').click();
      await expect(task).toBeVisible();
      await task.click();
      await expect(page.getByTestId("target-detail")).toBeVisible();
      if (width === 1280) {
        await page.screenshot({path: testInfo.outputPath("my-plan-inspector-" + theme + ".png"), animations: "disabled"});
      }
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("target-detail")).toHaveCount(0);

      await openSettings(page, width);
      const appearance = page.getByLabel("Vzhled", { exact: true });
      await expect(appearance).toBeVisible();
      await expect(page.locator(".settingsPanel")).toHaveCSS("font-family", /^Figtree/);
      await page.mouse.move(0, 0);
      await page.screenshot({path: testInfo.outputPath("settings-" + theme + "-" + width + ".png"), animations: "disabled"});
      const headings = page.locator(".settingsPanel section:not([hidden]) h2:visible");
      const headingCount = await headings.count();
      expect(headingCount).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < headingCount; i++) {
        witnesses.push(await renderedContrast(page, headings.nth(i), 4.5, "text"));
      }
      witnesses.push(await renderedContrast(page, appearance, 3, "border"));
      await testInfo.attach("rendered-contrast", {body: JSON.stringify(witnesses, null, 2), contentType: "application/json"});
      expect(witnesses.filter(w => w.minimum < w.required)).toEqual([]);
      expect(externalFonts).toEqual([]);

      // Prove only the static assets can be fetched offline via the installed
      // service worker. Authorized offline data is separately tracked in #526;
      // this PR retains the existing private-data fail-closed behavior.
      await page.evaluate(async () => { await navigator.serviceWorker.ready; });
      await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
      await expect.poll(() => page.evaluate(async paths => {
        const cache = await caches.open("ai-executive-shell-v13");
        return (await Promise.all(paths.map(path => cache.match(path)))).every(Boolean);
      }, fontAssets)).toBe(true);
      await context.setOffline(true);
      try {
        const cached = await page.evaluate(async paths => Promise.all(paths.map(async path => {
          const response = await fetch(path, {cache: "no-store"});
          const bytes = new Uint8Array(await response.arrayBuffer());
          return response.ok && String.fromCharCode(...bytes.slice(0, 4)) === "wOF2";
        })), fontAssets);
        expect(cached).toEqual([true, true, true, true]);
        await page.goto("/?view=MyPlanPreview&scope=personal");
        await expect(page.getByRole("heading", {name: "You're offline"})).toBeVisible();
        await expect(page.getByTestId("target-my-plan")).toHaveCount(0);
        await expect(page.getByTestId("v2-plan-title-accent")).toHaveCount(0);
        await expect(page.getByText(title, {exact:true})).toHaveCount(0);
      } finally { await context.setOffline(false); }
    });
  }
}

// Calibration of the measurement tool itself, not acceptance evidence for the
// application. Known good and known bad rendered colors must be distinguished.
test("V2 pixel witness detects weak text, borders, and intermediate gradient stops", async ({page}) => {
  await page.setContent(`<style>
    body { background:#fff; color:#000; }
    p { margin:12px; font-size:32px; font-weight:700; line-height:1.5; width:300px; }
    #good {color:#000}
    #bad {color:#aaa}
    #gradient {background-image:linear-gradient(90deg in srgb,#000 0%,#000 38%,#eee 50%,#000 62%,#000 100%);
      background-clip:text;-webkit-background-clip:text;color:transparent}
    /* Darker positive control leaves headroom for rasterization on fractional coordinates. */
    #good-gradient {width:299.5px;transform:translate(0.25px,0.25px);
      background-image:linear-gradient(90deg in srgb,#000,#222);
      background-clip:text;-webkit-background-clip:text;color:transparent}
    #edge {width:100px;height:60px;border:4px solid #aaa;background:#fff;margin:12px}
    #missing {width:100px;height:60px;border:0;margin:12px}
    #outside-bad {width:100px;height:60px;border:4px solid #fff;background:#000;margin:12px}
    #inside-bad {width:100px;height:60px;border:4px solid #000;background:#000;margin:12px}
    #both-good {width:100px;height:60px;border:4px solid #000;background:#fff;margin:12px}
  </style>
  <p id="good">Readable</p><p id="bad">Unreadable</p>
  <p id="gradient">Text   gradient</p><p id="good-gradient">Text gradient</p><div id="edge"></div><div id="missing"></div>
  <div id="outside-bad"></div><div id="inside-bad"></div><div id="both-good"></div>`);
  const good=await renderedContrast(page,page.locator("#good"),4.5,"text");
  const bad=await renderedContrast(page,page.locator("#bad"),4.5,"text");
  const edge=await renderedContrast(page,page.locator("#edge"),3,"border");
  const gradient=await renderedContrast(page,page.locator("#gradient"),3,"gradient");
  expect(good.minimum).toBeGreaterThan(20);
  expect(bad.minimum).toBeLessThan(4.5);
  expect(edge.minimum).toBeLessThan(3);
  const outsideBad=await renderedContrast(page,page.locator("#outside-bad"),3,"border");
  const insideBad=await renderedContrast(page,page.locator("#inside-bad"),3,"border");
  const bothGood=await renderedContrast(page,page.locator("#both-good"),3,"border");
  expect(outsideBad.insideMinimum).toBeGreaterThan(20);
  expect(outsideBad.outsideMinimum).toBe(1);
  expect(outsideBad.minimum).toBe(1);
  expect(insideBad.insideMinimum).toBe(1);
  expect(insideBad.outsideMinimum).toBeGreaterThan(20);
  expect(insideBad.minimum).toBe(1);
  expect(bothGood.minimum).toBeGreaterThan(20);
  for(const witness of [outsideBad,insideBad,bothGood]) expect(witness.sideCounts.every(n=>n>0)).toBe(true);
  const goodGradient=await renderedContrast(page,page.locator("#good-gradient"),3,"gradient");
  expect(goodGradient.glyphMinimum).toBeGreaterThan(10);
  expect(goodGradient.gradientMinimum).toBeGreaterThan(10);
  expect(goodGradient.gradientPixels).toBe(goodGradient.width*goodGradient.height);
  expect(goodGradient.gradientWorst).not.toBeNull();
  expect(gradient.gradientPixels).toBe(gradient.width*gradient.height);
  expect(gradient.gradientMinimum).not.toBeNull();
  expect(gradient.minimum).toBeLessThan(3);
  await expect(renderedContrast(page,page.locator("#missing"),3,"border")).rejects.toThrow("No opaque rendered border pixels");
  await expect(page.locator("[data-v2-rendered-contrast]")).toHaveCount(0);
});

for (const theme of ["night", "light"] as const) {
  test("theme head is correct before framework hydration: " + theme, async ({browser,baseURL}) => {
    if (!baseURL) throw Error("isolated base URL required");
    const ctx=await browser.newContext({baseURL,serviceWorkers:"block"});
    try {
      // Init scripts also execute on the opaque about:blank document. Keep
      // the real storage exception check intact; seed only our app origin.
      await ctx.addInitScript(({key,theme,origin})=>{
        if (location.origin === origin) localStorage.setItem(key,theme);
      },{key,theme,origin:new URL(baseURL).origin});
      await ctx.route("**/_next/static/**",route=>route.request().resourceType()==="script"?route.abort():route.continue());
      const page=await ctx.newPage();
      await page.goto("/offline");
      await expectTheme(page,theme);
    } finally {await ctx.close();}
  });
}
