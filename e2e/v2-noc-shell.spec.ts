import {pickScope,revealScope} from "./target-scope-helpers";
import {touchSwipe} from "./target-when-helpers";
/** V2: real personal-v1 browser theme migration and first visual witness.
 * This does not certify every route or authorize offline private-data reads. */
import { test, expect } from "./fixtures";
import type { Page, BrowserContext, TestInfo, Locator } from "@playwright/test";
import { renderedContrast, renderedAreaTint, renderedCapturePlus, persistV2Evidence } from "./v2-rendered-contrast";
import {pickWhenDay,localDay} from "./target-when-helpers";

test.skip(process.env.LUMI_TARGET_PERSONAL_ACCEPTANCE_E2E !== "true",
  "requires isolated synthetic personal-v1 fixture");

// Same 390/1280 CSS layout at a native high-DPI raster. No CSS zoom or
// modified foreground/font weight, and no lowered opaque-mask/contrast gate.
test.use({deviceScaleFactor:3});

const key = "ai-executive-theme";
const colors = { night: "#140A2A", light: "#FFFFFF" } as const;
const manifests = { night: "/manifest.webmanifest", light: "/manifest-light.webmanifest" } as const;
type Theme = keyof typeof colors;

async function expectTheme(page: Page, theme: Theme, preference: Theme | "auto" = theme) {
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expect(page.locator('meta[name="theme-color"]')).toHaveCount(1);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", colors[theme]);
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", manifests[theme]);
  expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBe(preference);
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
      { value: "auto", text: "Podle systému" },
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

for (const width of [390, 1280]) {
  for (const scheme of ["light", "dark"] as const) {
    test("explicit Match system follows live OS changes at " + width + "px from " + scheme, async ({page}) => {
      await page.setViewportSize({width, height:844});
      await page.emulateMedia({colorScheme:scheme});
      await openSettings(page,width);
      const appearance = page.getByLabel("Vzhled",{exact:true});
      await appearance.selectOption("auto");
      await expectTheme(page,scheme === "dark" ? "night" : "light","auto");
      const next = scheme === "dark" ? "light" : "dark";
      await page.emulateMedia({colorScheme:next});
      await expectTheme(page,next === "dark" ? "night" : "light","auto");
      await page.reload();
      await expect(appearance).toHaveValue("auto");
      await expectTheme(page,next === "dark" ? "night" : "light","auto");
      await appearance.selectOption("light");
      await page.emulateMedia({colorScheme:"dark"});
      await expectTheme(page,"light");
    });
  }
}

for (const width of [390,1280]) {
  test("forced colors preserve the selected scope shape at " + width + "px",async({page})=>{
    await page.setViewportSize({width,height:844});
    await page.emulateMedia({forcedColors:"active"});
    await page.goto("/?view=MyPlanPreview&scope=personal");
    const scope=page.getByTestId("target-scope-switcher");
    await expect(scope).toBeVisible();
    for(const value of ["all","shared","personal"] as const){
      const option=await pickScope(page,value);
      await expect(option).toHaveAttribute("aria-checked","true");
      await revealScope(page,value);
      await expect(option).toHaveAttribute("aria-checked","true");
      const dots=await scope.locator(".targetScopeOption").evaluateAll(options=>options.map(option=>{
        const dot=getComputedStyle(option.querySelector(".targetScopeDot")!);
        return {checked:option.getAttribute("aria-checked")==="true", fill:dot.backgroundColor, stroke:dot.borderTopColor, adjust:dot.forcedColorAdjust};
      }));
      expect(dots.filter(dot=>dot.checked)).toHaveLength(1);
      for(const dot of dots){
        expect(dot.adjust).toBe("none");
        if(dot.checked){
          expect(dot.fill).toBe(dot.stroke);
          expect(dot.fill).not.toBe("rgba(0, 0, 0, 0)");
        }else expect(dot.fill).toBe("rgba(0, 0, 0, 0)");
      }
    }
  });
}

const fontAssets = ["/fonts/v2/figtree-latin-ext-wght-normal.woff2","/fonts/v2/figtree-latin-wght-normal.woff2","/fonts/v2/source-serif-4-latin-ext-400-normal.woff2","/fonts/v2/source-serif-4-latin-400-normal.woff2"];

for (const width of [390, 1280]) {
  for (const theme of ["night", "light"] as const) {
    test("local fonts and capture styling at " + width + "px in " + theme, async ({ page, context, baseURL }, testInfo) => {
      // Four screenshot layers per control; keep a bounded budget for the expanded real-store case.
      test.setTimeout(300_000);
      if (!baseURL) throw Error("isolated base URL required");
      const store = JSON.parse(process.env.LUMI_E2E_TARGET_STORE || "null") as {
        seed: {areaTitle:string}
      } | null;
      if (!store) throw Error("real synthetic store required");
      await page.setViewportSize({ width, height: 844 });
      expect(await page.evaluate(()=>window.devicePixelRatio)).toBe(3);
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
      const plus=fab.locator("svg[data-capture-plus]");
      await expect(plus).toBeVisible();
      await expect(plus).toHaveAttribute("aria-hidden","true");
      await expect(fab).toHaveAccessibleName("Rychlé přidání");
      const fabWitness=await renderedCapturePlus(page,plus,testInfo,"capture-plus");
      expect(fabWitness.minimum).toBeGreaterThanOrEqual(fabWitness.required);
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
      await pickWhenDay(page, plan, title, localDay(0));
      const today = plan.getByRole("region", {name: /^Dnes a dřívější/});
      const task = today.getByText(title, {exact: true});
      await expect(task).toBeVisible();
      const firstTask = plan.locator(".stagingMyPlanArea li").first();
      await expect(firstTask).toBeVisible();
      if (width === 390) {
        await page.evaluate(() => window.scrollTo(0, 0));
        const firstTaskBox = await firstTask.boundingBox();
        expect(firstTaskBox).not.toBeNull();
        expect(firstTaskBox!.y).toBeGreaterThanOrEqual(0);
        expect(firstTaskBox!.y + firstTaskBox!.height).toBeLessThanOrEqual(844);
      }
      await expect(page.locator('[data-plan-source="target-staging"]')).toHaveCount(0);
      const accent = page.getByTestId("v2-plan-title-accent");
      await expect(accent).toBeVisible();
      const todayCount = Number(await today.locator(".stagingMyPlanCount").textContent());
      expect(todayCount).toBeGreaterThan(0);
      await expect(accent).toHaveText(new RegExp("^Dnes " + new Intl.NumberFormat("cs-CZ").format(todayCount) + " úkol(y|ů)?(, z toho \\d+ hlídan(ý|é|ých))?\\.$"));
      await expect(accent).toHaveCSS("font-family", /^["']?Source Serif 4/);
      await expect(accent).toHaveCSS("font-size", width === 390 ? "26px" : "42px");
      await expect(accent).toHaveCSS("font-weight", "400");
      await expect(page.locator(".pageTitleRow h1")).toHaveCSS("font-size", width === 390 ? "32px" : "48px");
      await expect(page.locator(".pageTitleRow h1")).toHaveCSS("font-weight", "600");
      expect(parseFloat(await accent.evaluate(el => getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(24);
      const serif = await page.evaluate(async () => {
        await document.fonts.ready;
        // "Dnes 1 úkol." needs only the basic face; "úkolů" needs the extended one too.
        await document.fonts.load('400 26px "Source Serif 4"', "ů");
        return { faces: [...document.fonts].filter(face => face.family.replace(/["']/g, "") === "Source Serif 4")
            .map(face => face.status),
          paths: performance.getEntriesByType("resource").map(entry => new URL(entry.name).pathname) };
      });
      // Rendering loads the basic face; the extended face of longer counts must be available as well.
      expect(serif.faces).toEqual(["loaded", "loaded"]);
      for (const path of fontAssets.filter(path => path.includes("source-serif-4"))) expect(serif.paths).toContain(path);

      // Persist each result immediately. Failures retain the subject, partial
      // measurements and error without ever changing the required threshold.
      const coverage: Array<{subject:string; witness:Awaited<ReturnType<typeof renderedContrast>>}>=[];
      const unavailable: string[]=[];
      const failures: Array<{subject:string;error:string}>=[];
      const scopeNotes=["Area groups have no visible heading in the embedded target plan.",
        "Navigation controls without borders are identified by their visible labels; navigation icons have separate 3:1 pixel witnesses, dividers are not functional outlines.",
        "Unavailable role/flag-specific controls and disabled controls are not simulated.",
        "Only the general Settings panel is part of this vertical slice; other route/state coverage remains governed by #527.",
        "Authorized offline data, unavailable completion states and actual Lumi suggestions remain #526–#528."];
      const persistCoverage=async(complete=false)=>{
        await persistV2Evidence(testInfo,complete?"scoped-control-contrast":"scoped-control-contrast-partial",
          {body:JSON.stringify({width,theme,complete,coverage,unavailable,failures,scopeNotes},null,2),contentType:"application/json"},complete||failures.length>0);
      };
      const measure=async(subject:string, elements:Locator, minimum:number,
        kind:Parameters<typeof renderedContrast>[3]="text", required=true)=>{
        await test.step(subject+" ("+kind+")",async()=>{
          let name=subject;
          try {
            const count=await elements.count();
            if(required) expect(count,subject+" must have a rendered subject").toBeGreaterThan(0);
            if(!count){unavailable.push(subject);return;}
            for(let i=0;i<count;i++){
              name=subject+" #"+(i+1);
              await test.step(name,async()=>{
                const el=elements.nth(i);
                await expect(el,name).toBeVisible();
                const witness=await renderedContrast(page,el,minimum,kind,testInfo,name);
                coverage.push({subject:name,witness});
                expect.soft(witness.minimum,name+" contrast").toBeGreaterThanOrEqual(minimum);
                await persistCoverage();
              });
            }
          } catch(error) {
            failures.push({subject:name,error:error instanceof Error?error.message:String(error)});
            throw error;
          } finally {
            await persistCoverage();
          }
        });
      };
      const switcher = page.getByTestId("target-scope-switcher");
      // The day count above the switcher comes with the next authorized read, and an empty scope drops that
      // line, which moves the switcher. The pixel layers of one contour must all be taken after that.
      const afterPlanRead = async (change: () => Promise<void>) => {
        const read = page.waitForResponse((response) =>
          new URL(response.url()).pathname === "/api/target-staging/my-plan/slice" && response.ok(), {timeout: 30_000});
        await change();
        // The plan is hidden from the start of a read until its rows are rendered.
        await read;
        await expect(today).toBeVisible();
        await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      };
      for (const scope of ["all", "shared", "personal"] as const) {
        const radio = switcher.locator('[data-scope-option="' + scope + '"]');
        await afterPlanRead(async () => { await pickScope(page, scope); });
        await expect(radio).toHaveAttribute("aria-checked", "true");
        await revealScope(page, scope);
        await measure("selected scope "+scope,radio,3,"border");
        await expect(page.locator('.v2ReadScope[data-read-scope="' + scope + '"]')).toHaveCount(1);
        if (theme === "night") {
          const expected = {all: "167, 139, 250", personal: "74, 222, 128", shared: "96, 165, 250"}[scope];
          await expect(page.locator(".topbar")).toHaveCSS("background-image", new RegExp("rgb\\(" + expected + "\\)"));
          await expect(page.locator(".topbar")).toHaveCSS("background-size", "100% 3px");
        }
      }
      // On a phone the options were left open for measuring; choosing the same scope closes them.
      await pickScope(page, "personal");
      await expect(task).toBeVisible();
      await page.mouse.move(0, 0);
      await page.screenshot({ path: testInfo.outputPath("my-plan-" + theme + "-" + width + ".png"), animations: "disabled", scale:"css" });

      const h1 = page.locator(".pageTitleRow h1");
      // The approved canvas has no star beside the title. The former star must not
      // use the lower-contrast yellow day indicator in either theme.
      expect(await h1.evaluate(el=>getComputedStyle(el,"::before").content)).toBe("none");
      const group = today.locator('.stagingMyPlanArea[data-area-kind="private"]').filter({hasText:title});
      await expect(group).toHaveCount(1);
      await expect(plan).toHaveCSS("background-color","rgba(0, 0, 0, 0)");
      await expect(group).toHaveCSS("background-color",theme==="night"?"rgba(74, 222, 128, 0.09)":"rgb(220, 252, 231)");
      const tint = await renderedAreaTint(page, group, theme==="night"?[74,222,128,0.09]:[220,252,231,1],testInfo);
      expect(tint.maxError).toBeLessThanOrEqual(2);
      expect(tint.changedPixels).toBe(tint.sampleCount);
      const witnesses = [
        fabWitness,
        await renderedContrast(page, h1, 3, "text"),
        await renderedContrast(page, accent, 3, "gradient", testInfo),
        await renderedContrast(page, task, 4.5, "text"),
        await renderedContrast(page, today.getByRole("button", {name: "Dokončit úkol: " + title}), 3, "outline"),
      ];
      // The authorized plan has Area groups with no painted Area heading;
      // measure the actual day headings/counts, scheduling controls and metadata.
      const dateControl=page.locator(".pageTitleRow .targetPlanDateEditor");
      const dateInput=dateControl.locator('input[type="date"]');
      await expect(dateInput).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
      const dateButton=dateControl.getByRole("button",{name:/^Den:/});
      await measure("plan title date value",dateButton,4.5);
      await page.keyboard.press("Shift");
      await dateButton.focus();
      await measure("plan title date focus contour",dateButton,3,"focus");
      await expect(plan.locator(".stagingMyPlanToolbar")).toHaveCount(0);
      await measure("plan visible mutation feedback",plan.locator(".stagingMyPlanMutation:visible"),4.5,"text",false);
      await measure("plan day headings",plan.locator(".stagingMyPlanDay h2:visible"),4.5);
      await measure("plan day dates",plan.locator(".stagingMyPlanDayDate:visible"),4.5);
      await measure("plan empty states",plan.locator(".stagingMyPlanEmpty:visible"),4.5,"text",false);
      const taskRow=group.locator("li").filter({hasText:title});
      await expect(taskRow).toHaveCount(1);
      await measure("authorized task metadata",taskRow.locator("[data-row-meta]:visible"),4.5,"text",false);
      // #529: the inline Dnes/Zítra buttons and the raw date input were replaced by the row's When
      // trigger; its focus contour is measured here, the popover itself in target-personal-defer-complete.spec.ts.
      const whenTrigger=taskRow.locator(".targetWhenTrigger");
      await taskRow.hover();
      await page.keyboard.press("Shift"); // last input modality = keyboard, so the programmatic focus is :focus-visible
      await whenTrigger.focus();
      await measure("plan scheduling trigger focus contour",whenTrigger,3,"focus");
      await revealScope(page,"personal");
      await measure("scope labels",switcher.locator('[role="radio"] > span:nth-child(2)'),4.5);
      await expect(page.locator(".topbar")).toBeVisible();
      await measure("topbar search placeholder",page.locator(".topbar .searchField input:visible"),4.5,"placeholder",width===1280);
      await measure("topbar search contour",page.locator(".topbar .searchField:visible"),3,"border",width===1280);
      await measure("topbar search shortcut",page.locator(".topbar .searchField kbd:visible"),4.5,"text",false);
      await measure("topbar assistant label",page.locator(".topbar .aiButtonLabel:visible"),4.5,"text",false);
      const selectedScope = switcher.locator('[aria-checked="true"]');
      await selectedScope.focus();
      // Keyboard navigation exercises the actual focus-visible style.
      await afterPlanRead(() => selectedScope.press("ArrowRight"));
      await expect(switcher.locator('[aria-checked="true"]')).toBeFocused();
      if (theme === "night") await expect(switcher.locator('[aria-checked="true"]')).toHaveCSS("outline-color", "rgb(155, 231, 255)");
      await measure("keyboard scope focus outline",switcher.locator('[aria-checked="true"]'),3,"focus");
      await pickScope(page,"personal");
      await expect(task).toBeVisible();
      // Measure actual SVG strokes (or the glyph span for text icons). The SVG
      // itself must be the locator, otherwise the text witness hides aria-hidden descendants.
      const navIcons=async(subject:string,icons:Locator,active:boolean)=>{
        const count=await icons.count();
        expect(count,subject+" has visible icons").toBeGreaterThan(0);
        // Acceptance runs in Lumi v1: runtime tokens override the legacy light palette.
        const expected=theme==="night"?(active?"rgb(140, 123, 255)":"rgb(201, 191, 230)"):
          (active?"rgb(109, 40, 217)":"rgb(71, 85, 105)");
        for(let i=0;i<count;i++){
          const span=icons.nth(i),svg=span.locator("svg");
          await expect(span).toHaveCSS("color",expected);
          await measure(subject+" icon "+(i+1),await svg.count()?svg:span,3);
        }
      };
      if (width === 390) {
        const nav=page.locator(".mobileNav");
        await expect(nav).toBeVisible();
        await measure("mobile current navigation label",nav.locator('button[aria-current="page"] > span:last-child'),4.5);
        await measure("mobile other navigation labels",nav.locator('button:not([aria-current="page"]) > span:last-child'),4.5);
        await navIcons("mobile active navigation icon",nav.locator("button.active .mobileNavIcon"),true);
        await navIcons("mobile inactive navigation icon",nav.locator("button:not(.active) .mobileNavIcon"),false);
        await page.locator('[aria-controls="mobile-more-dialog"]').click();
        await expect(page.locator(".mobileMore")).toBeVisible();
        if (theme === "night") await expect(page.locator(".mobileMore")).toHaveCSS("background-color", "rgb(36, 18, 74)");
        const more=page.locator(".mobileMore");
        await measure("More title",more.locator("h2"),4.5);
        await measure("More section labels",more.locator("h3:visible"),4.5);
        await measure("More navigation labels",more.locator(".mobileMoreItem > span:nth-child(2):visible"),4.5);
        await navIcons("More inactive navigation icon",more.locator('.mobileMoreItem:not([aria-current="page"]) .mobileMoreItemIcon'),false);
        await measure("More close glyph",more.locator(".mobileMoreClose > span"),3);
        await page.locator(".mobileMoreClose").click();
      } else {
        const sidebar=page.locator(".appShell > aside");
        await expect(sidebar).toBeVisible();
        await measure("sidebar brand text",sidebar.locator(".appIdentity strong:visible"),4.5);
        await measure("sidebar tagline",sidebar.locator(".appIdentity small:visible"),4.5);
        await measure("sidebar current navigation label",sidebar.locator('nav button[aria-current="page"] .navLabel'),4.5);
        await measure("sidebar other navigation labels",sidebar.locator('nav button:not([aria-current="page"]) .navLabel'),4.5);
        await navIcons("sidebar active navigation icon",sidebar.locator("nav button.active .navLabel > span"),true);
        await navIcons("sidebar inactive navigation icon",sidebar.locator("nav button:not(.active) .navLabel > span"),false);
        await navIcons("sidebar system navigation icon",sidebar.locator(".sidebarActions button[data-nav-system]:not(.active) .sidebarSystemIcon"),false);
        await measure("sidebar system navigation",sidebar.locator(".sidebarActions button[data-nav-system]:visible"),4.5);
        // Use the real target index, not the legacy sidebar title class.
        // Search-open fixtures survive preceding acceptance scenarios; a
        // seeded paging list may fill the first page, so assert the actual
        // visible authorized index, not a particular title's sort position.
        const targetProjects=sidebar.getByTestId("target-sidebar-projects");
        await expect(targetProjects).toHaveAttribute("data-scope","personal");
        const projectTitles=targetProjects.locator(".targetSidebarProjectTitle, .targetSidebarProjectRow");
        await expect(projectTitles.first()).toBeVisible({timeout:25_000});
        await measure("authorized target sidebar project titles",projectTitles,4.5);
        await measure("target sidebar status",targetProjects.locator("small:visible"),4.5,"text",false);
        await measure("target sidebar show all",targetProjects.locator("button:not([data-sidebar-target-project]):visible"),4.5,"text",false);
      }
      await pickScope(page,"personal");
      await expect(task).toBeVisible();
      await task.click();
      const inspector=page.getByTestId("target-detail");
      await expect(inspector).toBeVisible();
      await expect(inspector).toHaveAttribute("data-detail-kind","task");
      const content=inspector.locator("article.targetDetailContent");
      const detailTitle=content.getByRole("heading",{name:title,exact:true});
      await expect(detailTitle).toBeVisible();
      await expect(inspector.locator(".targetDetailStatus")).toHaveText("Autorizovaný obsah je zobrazen.");
      await expect(content.getByText("Otevřeno",{exact:true})).toBeVisible();
      await expect(inspector.getByTestId("target-detail-checking")).toHaveCount(0);
      await expect(inspector.getByTestId("target-detail-error")).toHaveCount(0);
      await page.evaluate(()=>window.scrollTo(0,0));
      await inspector.evaluate(el=>el.scrollTop=0);
      await detailTitle.scrollIntoViewIfNeeded();
      await expect(detailTitle).toBeInViewport();
      await page.evaluate(async()=>{await document.fonts.ready;});
      if (width === 1280) {
        await page.screenshot({path: testInfo.outputPath("my-plan-inspector-" + theme + ".png"), animations: "disabled", scale:"css"});
      }
      // The authorized detail, not the loading shell, is the contrast subject.
      witnesses.push(await renderedContrast(page,detailTitle,4.5,"text"));
      const details=content.locator(":scope > p");
      const detailCount=await details.count();
      expect(detailCount).toBeGreaterThanOrEqual(2);
      for(let i=0;i<detailCount;i++){
        witnesses.push(await renderedContrast(page,details.nth(i),4.5,"text"));
      }
      const capture=inspector.getByTestId("target-detail-capture");
      await expect(capture).toBeVisible();
      const capturePlus=capture.locator("svg[data-capture-plus]");
      await expect(capturePlus).toHaveAttribute("aria-hidden","true");
      witnesses.push(await renderedCapturePlus(page,capturePlus,testInfo,"inspector-capture-plus"));
      witnesses.push(await renderedContrast(page,capture,4.5,"text"));
      witnesses.push(await renderedContrast(page,capture,3,"border"));
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("target-detail")).toHaveCount(0);

      await openSettings(page, width);
      const appearance = page.getByLabel("Vzhled", { exact: true });
      await expect(appearance).toBeVisible();
      await expect(page.locator(".settingsPanel")).toHaveCSS("font-family", /^Figtree/);
      await page.mouse.move(0, 0);
      await page.screenshot({path: testInfo.outputPath("settings-" + theme + "-" + width + ".png"), animations: "disabled", scale:"css"});
      const headings = page.locator(".settingsPanel section:not([hidden]) h2:visible");
      const headingCount = await headings.count();
      expect(headingCount).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < headingCount; i++) {
        witnesses.push(await renderedContrast(page, headings.nth(i), 4.5, "text"));
      }
      witnesses.push(await renderedContrast(page, appearance, 3, "border"));
      const settings=page.locator(".settingsPanel");
      await measure("settings current tab",settings.locator('.settingsTabs button[aria-current="page"]'),4.5);
      await measure("settings other tabs",settings.locator('.settingsTabs button:not([aria-current="page"])'),4.5);
      await measure("settings other tab contours",settings.locator('.settingsTabs button:not([aria-current="page"])'),3,"border");
      const general=settings.locator("section:not([hidden])");
      await measure("settings general labels",general.locator("label:visible"),4.5);
      await measure("settings selected values",general.locator("select:visible"),4.5);
      await measure("settings select contours",general.locator("select:visible"),3,"border");
      await measure("settings explanatory text",general.locator("p:visible"),4.5);
      await measure("settings install status",general.locator(".installStatus:visible"),4.5);
      await measure("settings enabled button labels",general.locator("button:enabled:visible"),4.5,"text",false);
      await measure("settings consent action contour",general.locator(".targetInboxAIConsent > button:enabled:visible"),3,"border",false);
      // Re-open More on the settings route to cover its actual selected state.
      if(width===390){
        await page.locator('.mobileNav [data-nav-tab="More"]').click();
        const current=page.locator('.mobileMore [data-nav-view="Settings"][aria-current="page"] > span:nth-child(2)');
        await measure("More selected Settings label",current,4.5);
        await navIcons("More selected Settings icon",page.locator('.mobileMore [data-nav-view="Settings"][aria-current="page"] .mobileMoreItemIcon'),true);
        await page.locator(".mobileMoreClose").click();
      } else {
        await measure("sidebar selected Settings label",page.locator('.sidebarActions [data-nav-system="Settings"].active'),4.5);
        await navIcons("sidebar selected Settings icon",page.locator('.sidebarActions [data-nav-system="Settings"].active .sidebarSystemIcon'),true);
      }
      await persistV2Evidence(testInfo,"rendered-contrast", {body: JSON.stringify(witnesses, null, 2), contentType: "application/json"});
      await persistCoverage(true);
      expect(witnesses.filter(w => w.minimum < w.required)).toEqual([]);
      expect(coverage.filter(({witness})=>witness.minimum<witness.required)).toEqual([]);
      expect(externalFonts).toEqual([]);

      // Prove only the static assets can be fetched offline via the installed
      // service worker. Authorized offline data is separately tracked in #526;
      // this PR retains the existing private-data fail-closed behavior.
      await page.evaluate(async () => { await navigator.serviceWorker.ready; });
      await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
      await expect.poll(() => page.evaluate(async paths => {
        if (!await caches.has("ai-executive-shell-v13")) return false;
        const cache = await caches.open("ai-executive-shell-v13");
        return (await Promise.all([...paths, "/offline"].map(path => cache.match(path)))).every(Boolean);
      }, fontAssets)).toBe(true);
      await verifyOfflineFallback(page, context, baseURL, title, testInfo);
    });
  }
}


// Exercise every active icon on the real destination, rather than copying an
// active CSS class onto a representative icon. Inactive peers are individually
// measured in the full-shell test above. The same 3:1 pixel gate applies here.
for (const width of [390,1280]) {
  for (const theme of ["night","light"] as const) {
    test("each active navigation destination has pixel contrast at "+width+"px in "+theme,async({page,baseURL},testInfo)=>{
      test.setTimeout(300_000);
      if(!baseURL)throw Error("isolated base URL required");
      await page.setViewportSize({width,height:844});
      await page.addInitScript(({mode,origin})=>{
        if(location.origin===origin)localStorage.setItem("ai-executive-theme",mode);
      },{mode:theme,origin:new URL(baseURL).origin});
      await page.goto("/?view=MyPlanPreview&scope=personal");
      await expect(page.getByTestId("target-my-plan")).toBeVisible();
      await expectTheme(page,theme);
      const witnesses:Array<{subject:string;witness:Awaited<ReturnType<typeof renderedContrast>>}>=[];
      const activeColor=theme==="night"?"rgb(140, 123, 255)":"rgb(109, 40, 217)";
      const check=async(subject:string,span:Locator)=>{
        await test.step(subject,async()=>{
          await expect(span).toBeVisible();
          await expect(span).toHaveCSS("color",activeColor);
          const svg=span.locator("svg");
          const witness=await renderedContrast(page,await svg.count()?svg:span,3,"text",testInfo,subject);
          witnesses.push({subject,witness});
          expect.soft(witness.minimum,subject+" contrast").toBeGreaterThanOrEqual(3);
        });
      };
      const keys=async(items:Locator,attribute:string)=>{
        const ids=await items.evaluateAll((elements,attr)=>elements.map(el=>el.getAttribute(attr)),attribute);
        expect(ids.length).toBeGreaterThan(0);
        expect(ids.every(id=>id!==null&&id.length>0)).toBe(true);
        expect(new Set(ids).size).toBe(ids.length);
        return ids as string[];
      };
      try {
        if(width===390){
          const nav=page.locator(".mobileNav");
          const tabs=await keys(nav.locator('button[data-nav-tab]:not([data-nav-tab="More"])'),"data-nav-tab");
          for(const tab of tabs){
            const item=nav.locator('button[data-nav-tab='+JSON.stringify(tab)+']');
            await item.click();
            await expect(item).toHaveAttribute("aria-current","page");
            await check("mobile active "+tab,item.locator(".mobileNavIcon"));
          }
          const more=nav.locator('button[data-nav-tab="More"]');
          await more.click();
          const dialog=page.locator(".mobileMore");
          await expect(dialog).toBeVisible();
          const destinations=await keys(dialog.locator("button.mobileMoreItem[data-nav-view]"),"data-nav-view");
          for(const destination of destinations){
            const item=dialog.locator('button.mobileMoreItem[data-nav-view='+JSON.stringify(destination)+']');
            await item.click();
            await expect(dialog).toHaveCount(0);
            await expect(more).toHaveAttribute("aria-current","page");
            await check("mobile active More on "+destination,more.locator(".mobileNavIcon"));
            await more.click();
            await expect(item).toHaveAttribute("aria-current","page");
            await check("More active "+destination,item.locator(".mobileMoreItemIcon"));
          }
          await dialog.locator(".mobileMoreClose").click();
        }else{
          const sidebar=page.locator(".appShell > aside");
          const destinations=await keys(sidebar.locator("nav button[data-nav-view]"),"data-nav-view");
          for(const destination of destinations){
            const item=sidebar.locator('nav button[data-nav-view='+JSON.stringify(destination)+']');
            await item.click();
            await expect(item).toHaveAttribute("aria-current","page");
            await check("sidebar active "+destination,item.locator(".navLabel > span"));
          }
          const system=await keys(sidebar.locator(".sidebarActions button[data-nav-system]"),"data-nav-system");
          for(const destination of system){
            const item=sidebar.locator('.sidebarActions button[data-nav-system='+JSON.stringify(destination)+']');
            await item.click();
            await expect(item).toHaveClass(/\bactive\b/);
            await check("sidebar system active "+destination,item.locator(".sidebarSystemIcon"));
          }
        }
      }finally{
        await persistV2Evidence(testInfo,"active-navigation-contrast",{body:JSON.stringify(witnesses,null,2),contentType:"application/json"});
      }
      expect(witnesses.filter(({witness})=>witness.minimum<witness.required)).toEqual([]);
    });
  }
}

// The Chromium 1.56 offline setting can disable the page's authorization
// request while the active service worker's own navigation fetch still
// resolves (observed by the coordinator in review 6185318912). Do not confuse
// an application-level refusal with the cached /offline document. Observe the
// native fetch, then force exactly one network rejection at the worker's fetch
// boundary to exercise its real navigation catch path. Never mock the app,
// return fake HTML, or alter the installed worker source/cache policy.
type OfflineNavigationRecord = {
  branch: "natural" | "forced";
  cache: RequestCache;
  result: "resolved" | "rejected" | "injected-rejection";
  status?: number;
};
type OfflineWorkerProbe = {
  original: typeof fetch;
  records: OfflineNavigationRecord[];
};
type ProbedWorkerGlobal = typeof globalThis & {__v2OfflineProbe?: OfflineWorkerProbe};

async function verifyOfflineFallback(page: Page, context: BrowserContext, baseURL: string, title: string, evidence: TestInfo) {
  const planURL = new URL("/?view=MyPlanPreview&scope=personal",baseURL).href;
  const forcedURL = new URL(planURL);
  forcedURL.searchParams.set("v2OfflineWitness","network-rejection");
  const cachedDocument = await page.evaluate(async () => {
    const cache=await caches.open("ai-executive-shell-v13");
    const fallback=await cache.match("/offline");
    if (!fallback || !fallback.ok) throw Error("Missing static offline document");
    return fallback.text();
  });
  expect(cachedDocument.includes(title)).toBe(false);
  const controller=await page.evaluate(()=>navigator.serviceWorker.controller?.scriptURL);
  expect(controller).toBeTruthy();
  await expect.poll(()=>context.serviceWorkers().some(w=>w.url()===controller)).toBe(true);
  const worker=context.serviceWorkers().find(w=>w.url()===controller);
  if(!worker)throw Error("Missing active service worker");
  await worker.evaluate(({planURL,forcedURL})=>{
    const g=globalThis as ProbedWorkerGlobal;
    if(g.__v2OfflineProbe)throw Error("Offline probe already installed");
    const original=g.fetch;
    const records:OfflineNavigationRecord[]=[];
    g.__v2OfflineProbe={original,records};
    g.fetch=async (input,init)=>{
      // Only the two exact test navigations, never API or static requests.
      if(!(input instanceof Request)||input.mode!=="navigate"||
        (input.url!==planURL&&input.url!==forcedURL))return original.call(g,input,init);
      const cache=init?.cache??input.cache;
      if(input.url===forcedURL){
        records.push({branch:"forced",cache,result:"injected-rejection"});
        throw new TypeError("Synthetic navigation network rejection");
      }
      try {
        const response=await original.call(g,input,init);
        records.push({branch:"natural",cache,result:"resolved",status:response.status});
        return response;
      } catch(error) {
        records.push({branch:"natural",cache,result:"rejected"});
        throw error;
      }
    };
  },{planURL,forcedURL:forcedURL.href});
  const readRecords=()=>worker.evaluate(()=>{
    const probe=(globalThis as ProbedWorkerGlobal).__v2OfflineProbe;
    if(!probe)throw Error("Offline probe lost");
    return probe.records;
  });
  const assertNoPrivateData=async()=>{
    await expect(page.getByTestId("target-my-plan")).toHaveCount(0);
    await expect(page.getByTestId("v2-plan-title-accent")).toHaveCount(0);
    await expect(page.getByText(title,{exact:true})).toHaveCount(0);
  };
  try {
    await context.setOffline(true);
    const cached = await page.evaluate(async paths => Promise.all(paths.map(async path => {
      const response=await fetch(path,{cache:"no-store"});
      const bytes=new Uint8Array(await response.arrayBuffer());
      return response.ok&&String.fromCharCode(...bytes.slice(0,4))==="wOF2";
    })),fontAssets);
    expect(cached).toEqual([true,true,true,true]);

    const natural=await page.goto(planURL);
    if(!natural)throw Error("Missing offline navigation response");
    expect(natural.fromServiceWorker()).toBe(true);
    const observations=await readRecords();
    expect(observations).toHaveLength(1);
    const observed=observations[0];
    expect(observed.branch).toBe("natural");
    expect(observed.cache).toBe("no-store");
    const usedFallback=(await natural.text())===cachedDocument;
    await persistV2Evidence(evidence,"offline-native-navigation",{
      body:JSON.stringify({observed,fromServiceWorker:natural.fromServiceWorker(),
        status:natural.status(),cacheControl:natural.headers()["cache-control"],usedFallback},null,2),
      contentType:"application/json"
    });
    if(observed.result==="rejected"){
      expect(usedFallback).toBe(true);
      await expect(page.getByRole("heading",{name:"Jste offline",exact:true})).toBeVisible();
    }else{
      // The worker obtained an HTTP document, but the page is offline.
      // Require the precise existing auth failure, not any empty screen.
      expect(observed.result).toBe("resolved");
      expect(observed.status).toBe(200);
      expect(usedFallback).toBe(false);
      await expect(page.locator(".authCard").getByRole("heading",{name:"Nelze ověřit přístup",exact:true})).toBeVisible();
      await expect(page.locator(".authCard").getByRole("alert")).toContainText("Server nemohl ověřit přístup");
      await expect(page.locator(".authCard").getByRole("button",{name:"Zkusit znovu",exact:true})).toBeVisible();
    }
    await assertNoPrivateData();

    // Independent deterministic witness of the real installed worker's catch
    // path even if the native worker fetch above could still reach the server.
    const rejected=await page.goto(forcedURL.href);
    if(!rejected)throw Error("Missing forced-failure navigation response");
    const final=await readRecords();
    expect(final).toHaveLength(2);
    expect(final[1]).toEqual({branch:"forced",cache:"no-store",result:"injected-rejection"});
    expect(rejected.fromServiceWorker()).toBe(true);
    expect(rejected.status()).toBe(200);
    expect((await rejected.text())===cachedDocument).toBe(true);
    await expect(page.getByRole("heading",{name:"Jste offline",exact:true})).toBeVisible();
    await assertNoPrivateData();
    await persistV2Evidence(evidence,"offline-forced-network-rejection",{
      body:JSON.stringify({observed:final[1],fromServiceWorker:true,exactCachedDocument:true},null,2),
      contentType:"application/json"
    });
  } finally {
    try {
      await worker.evaluate(()=>{
        const g=globalThis as ProbedWorkerGlobal;
        if(!g.__v2OfflineProbe)throw Error("Offline probe lost during cleanup");
        g.fetch=g.__v2OfflineProbe.original;
        delete g.__v2OfflineProbe;
      });
    } finally { await context.setOffline(false); }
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
    #focus-good:focus-visible {outline:3px solid #000;outline-offset:2px}
    #focus-bad:focus-visible {outline:3px solid #ddd;outline-offset:2px}
    #fill-good,#fill-bad {width:23px;height:23px;box-sizing:border-box;border:2px solid currentColor;border-radius:5px;display:inline-grid;place-items:center;margin:12px;background:currentColor;}
    #fill-good {color:#000}
    #fill-bad {color:#eee}
    #fill-good::after,#fill-bad::after {content:"";width:6px;height:11px;border:solid #fff;border-width:0 2px 2px 0;transform:rotate(45deg)}
    #placeholder-good::placeholder {color:#000}
    #placeholder-bad::placeholder {color:#aaa}
    input,button {margin:20px;background:#fff;color:#000;font:700 24px sans-serif;}
  </style>
  <p id="good">Readable</p><p id="bad">Unreadable</p>
  <p id="gradient">Text   gradient</p><p id="good-gradient">Text gradient</p><div id="edge"></div><div id="missing"></div>
  <div id="outside-bad"></div><div id="inside-bad"></div><div id="both-good"></div><button id="focus-good">Focus good</button><button id="focus-bad">Focus bad</button><input id="placeholder-good" placeholder="Readable"><input id="placeholder-bad" placeholder="Unreadable"><span id="fill-good"></span><span id="fill-bad"></span>`);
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
  await page.locator("#focus-good").focus();
  await expect(page.locator("#focus-good")).toBeFocused();
  expect((await renderedContrast(page,page.locator("#focus-good"),3,"focus")).minimum).toBeGreaterThan(3);
  await page.keyboard.press("Tab");
  await expect(page.locator("#focus-bad")).toBeFocused();
  expect((await renderedContrast(page,page.locator("#focus-bad"),3,"focus")).minimum).toBeLessThan(3);
  expect((await renderedContrast(page,page.locator("#placeholder-good"),4.5,"placeholder")).minimum).toBeGreaterThan(4.5);
  expect((await renderedContrast(page,page.locator("#placeholder-bad"),4.5,"placeholder")).minimum).toBeLessThan(4.5);
  expect((await renderedContrast(page,page.locator("#fill-good"),3,"fill")).minimum).toBeGreaterThan(20);
  expect((await renderedContrast(page,page.locator("#fill-bad"),3,"fill")).minimum).toBeLessThan(3);
  await expect(page.locator("[data-v2-rendered-contrast]")).toHaveCount(0);
});

test("V2 high-DPI witness distinguishes thin text and fractional one-pixel contours",async({page})=>{
  expect(await page.evaluate(()=>window.devicePixelRatio)).toBe(3);
  await page.setViewportSize({width:390,height:844});
  await page.setContent(`<style>
    body{margin:16px;background:#fff;color:#111;font:400 14px Arial,sans-serif}
    small{display:block;font:400 14px Arial,sans-serif;margin:12px 0}
    #small-good{color:#222} #small-bad{color:#aaa}
    .scroll{display:flex;width:335px;overflow-x:auto;padding:2px;gap:6px;margin:12px 0}
    button{flex:none;padding:0 14px;height:44px;border:1px solid #222;border-radius:999px;
      background:transparent;transform:translate(.25px,.25px);font:inherit}
    #thin-bad{border-color:#ddd}
    .glass{background:rgba(255,255,255,.8);backdrop-filter:blur(4px);padding:12px}
    .search{display:flex;border:1px solid #222;border-radius:7px;transform:translate(.25px,.25px);padding:8px}
    input{border:0;background:transparent;min-width:0}
  </style><small id="small-good">Naplánováno na dnešek</small><small id="small-bad">Naplánováno na dnešek</small>
  <div class="scroll"><button>Obecné</button><button id="thin-good">Prostor</button><button>Notifikace</button>
    <button>Kalendář</button><button id="thin-bad">Data</button></div>
  <div class="glass"><label class="search"><input placeholder="Hledat"></label></div>`);
  const smallGood=await renderedContrast(page,page.locator("#small-good"),4.5,"text");
  const smallBad=await renderedContrast(page,page.locator("#small-bad"),4.5,"text");
  expect(smallGood.count).toBeGreaterThan(0);
  expect(smallGood.minimum).toBeGreaterThanOrEqual(4.5);
  expect(smallBad.minimum).toBeLessThan(4.5);
  const good=await renderedContrast(page,page.locator("#thin-good"),3,"border");
  const bad=await renderedContrast(page,page.locator("#thin-bad"),3,"border");
  const glass=await renderedContrast(page,page.locator(".search"),3,"border");
  for(const witness of [good,bad,glass]){
    expect(witness.devicePixelRatio).toBe(3);
    expect(witness.sideCounts.every(n=>n>0)).toBe(true);
  }
  expect(good.minimum).toBeGreaterThanOrEqual(3);
  expect(glass.minimum).toBeGreaterThanOrEqual(3);
  expect(bad.minimum).toBeLessThan(3);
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

// #527: same isolated real-store profile and pixel witness, not a legacy
// fallback or fabricated completion DTO. Unavailable states remain open.
for (const width of [390, 1280]) {
  for (const theme of ["night", "light"] as const) {
    test("V2 authorized screens and completed task detail " + width + " " + theme, async ({page, browser, baseURL}, testInfo) => {
      test.setTimeout(480_000);
      if (!baseURL) throw Error("isolated base URL required");
      const store = JSON.parse(process.env.LUMI_E2E_TARGET_STORE || "null") as {
        seed: { areaTitle: string }
      } | null;
      if (!store) throw Error("real synthetic store required");
      await page.setViewportSize({width, height: 844});
      await page.addInitScript(({theme, origin}) => {
        if (location.origin === origin) localStorage.setItem("ai-executive-theme", theme);
      }, {theme, origin: new URL(baseURL).origin});
      const externalFonts: string[] = [];
      page.on("request", request => {
        if (request.resourceType() === "font" && new URL(request.url()).origin !== new URL(baseURL).origin)
          externalFonts.push(request.url());
      });
      const evidence: {subject:string; witness:Awaited<ReturnType<typeof renderedContrast>>}[] = [];
      const shot = async (name: string) => {
        await expectTheme(page, theme);
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await page.screenshot({path:testInfo.outputPath("pr3-" + name + "-" + theme + "-" + width + ".png"), animations:"disabled", scale:"css"});
      };
      const measure = async (subject: string, el: Locator, minimum = 4.5,
        kind: Parameters<typeof renderedContrast>[3] = "text", witnessPage: Page = page) => {
        await expect(el).toBeVisible();
        const witness = await renderedContrast(witnessPage, el, minimum, kind, testInfo, "pr3-" + subject);
        evidence.push({subject,witness});
        await persistV2Evidence(testInfo,"pr3-contrast",{body:JSON.stringify({width,theme,evidence},null,2),contentType:"application/json"});
        expect(witness.minimum, subject).toBeGreaterThanOrEqual(minimum);
      };
      const focus = async (subject: string, el: Locator, witnessPage: Page = page) => {
        await witnessPage.keyboard.press("Tab");
        await el.focus();
        await expect(el).toBeFocused();
        await measure(subject, el, 3, "focus", witnessPage);
      };
      const route = async (view: string, surface: Locator, ready?: Locator) => {
        await page.goto("/?view=" + view + "&scope=personal");
        await expect(surface).toBeVisible();
        if (ready) await expect(ready).toBeVisible();
        if (view === "Projects" || view === "Notes") await expect(surface).toHaveAttribute("data-state", "ready");
        await expect(surface).toHaveCSS("font-family", /^Figtree/);
        await shot(view);
        const h1 = page.locator(".pageTitleRow h1");
        expect(parseFloat(await h1.evaluate(el => getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(24);
        await measure(view + "-heading", h1, 3);
      };
      await route("Home", page.getByTestId("target-home"));
      await measure("home-summary", page.getByTestId("target-home").locator(".targetOverviewSubtle").first());
      await route("Inbox", page.getByTestId("target-inbox"), page.getByTestId("target-inbox-count"));
      await measure("inbox-count", page.getByTestId("target-inbox-count"));
      await route("Upcoming", page.getByTestId("target-upcoming"));
      await route("Calendar", page.locator(".calendarView"));
      await route("Projects", page.getByTestId("target-scope-list"));
      const projectList = page.getByTestId("target-scope-list");
      await expect(projectList).toHaveAttribute("data-state", "ready");
      const project = projectList.locator("[data-detail-row^='project:']").first();
      await expect(project).toBeVisible();
      await measure("project-row", project);
      await project.click();
      const detail = page.getByTestId("target-detail");
      const article = detail.locator(".targetDetailContent");
      await expect(article).toBeVisible();
      await measure("project-detail-title", article.locator("h2"));
      await shot("project-detail");
      await route("Notes", page.getByTestId("target-scope-list"));
      const fab = page.locator('[data-target-private-capture-fab="' + (width === 390 ? "mobile" : "desktop") + '"]');
      const token = "V2 PR3 " + width + " " + theme;
      const noteTitle = token + " poznámka";
      const noteBody = "Text poznámky " + token;
      await fab.click();
      await page.getByTestId("target-capture-note-kind").click();
      await page.getByTestId("target-private-area-select").selectOption({label:store.seed.areaTitle});
      const noteForm = page.getByTestId("target-private-create-form");
      await noteForm.getByRole("textbox",{name:"Název"}).fill(noteTitle);
      await noteForm.getByRole("textbox",{name:"Text poznámky"}).fill(noteBody);
      const noteTitleInput = noteForm.getByRole("textbox",{name:"Název",exact:true});
      await measure("note-form-title-contour",noteTitleInput,3,"border");
      await focus("note-form-title-focus",noteTitleInput);
      await focus("note-form-body-focus",noteForm.getByRole("textbox",{name:"Text poznámky"}));
      await shot("note-form");
      const noteSave = page.waitForResponse(r => r.request().method()==="POST" && new URL(r.url()).pathname==="/api/target-staging/notes");
      await noteForm.getByTestId("target-private-create-save").click();
      expect((await noteSave).status()).toBe(201);
      await expect(page.getByTestId("target-private-note-areas")).toHaveCount(0);
      const noteRow = page.getByTestId("target-scope-list").getByRole("button",{name:new RegExp(noteTitle)});
      await expect(noteRow).toBeVisible();
      await measure("note-list-title",noteRow);
      await shot("Notes-ready");
      await noteRow.click();
      await expect(article.locator("h2")).toHaveText(noteTitle);
      await measure("note-detail-title",article.locator("h2"));
      await measure("note-detail-body",detail.getByTestId("target-detail-note-body"));
      await shot("note-detail");
      await detail.locator(".inspectorClose").click();
      await expect(detail).toHaveCount(0);
      if(width===390) {
        const searchIcon=page.getByRole("button",{name:"Hledání",exact:true});
        await expect(page.locator(".topbar .searchField")).toHaveCount(0);
        await expect(searchIcon).toHaveCSS("width","44px");
        await expect(searchIcon).toHaveCSS("height","44px");
        // One compact header row: the icon sits beside "Zeptat se AI", styled like it, not below it.
        const header=(await page.locator(".topbar").boundingBox())!;
        const iconBox=(await searchIcon.boundingBox())!;
        const chatBox=(await page.locator(".topbar .aiButton").boundingBox())!;
        expect(Math.abs(iconBox.y-chatBox.y)).toBeLessThanOrEqual(1);
        expect(header.height).toBeLessThanOrEqual(80);
        const chatLook=await page.locator(".topbar .aiButton").evaluate(el=>getComputedStyle(el).backgroundColor);
        await expect(searchIcon).toHaveCSS("background-color",chatLook);
        await searchIcon.click();
        await expect(page.locator(".topbar .searchField input")).toBeFocused();
      }
      const input = page.locator(".searchField input");
      await input.fill(noteTitle);
      const search = page.getByTestId("target-main-title-search");
      await expect(search).toBeVisible();
      await input.press("Enter");
      const result = search.locator(".targetMainSearchItem").filter({hasText:noteTitle});
      await expect(result).toBeVisible();
      await measure("search-result-title",result.locator("strong"));
      await measure("search-result-kind",result.locator("small"));
      await measure("search-result-symbol",result.locator(".targetMainSearchGlyph"),3,"border");
      await shot("Search");

      const chat = page.locator(".topbar .aiButton");
      await expect(chat.locator(".v2LumiSpark")).toHaveAttribute("aria-hidden", "true");
      await expect(chat).toHaveAccessibleName(/Lumi|AI/i);
      await chat.click();
      const assistant = page.locator(".assistantPanel");
      await expect(assistant).toBeVisible();
      await expect(assistant).toHaveCSS("font-family", /^Figtree/);
      await measure("chat-heading", assistant.locator(".assistantHead b"));
      const close = assistant.getByRole("button",{name:"Zavřít",exact:true});
      const closeBox = await close.boundingBox();
      expect(closeBox?.width).toBeGreaterThanOrEqual(44);
      expect(closeBox?.height).toBeGreaterThanOrEqual(44);
      if (width === 390) {
        await expect(assistant.getByTestId("assistant-sheet-handle")).toBeVisible();
        const sheetBox = await assistant.boundingBox();
        expect(sheetBox!.y + sheetBox!.height).toBeCloseTo(844, 0);
      } else {
        await expect(assistant.getByTestId("assistant-sheet-handle")).toBeHidden();
      }
      await page.keyboard.press("Shift");
      await close.focus();
      await measure("chat close focus",close,3,"focus");
      await shot("chat");
      await page.keyboard.press("Escape");
      await expect(assistant).toHaveCount(0);
      await expect(chat).toBeFocused();
      await chat.click();
      await close.click();
      await expect(chat).toBeFocused();
      if(width===390){
        await chat.click();
        const handle=assistant.getByTestId("assistant-sheet-handle");
        const bar=(await handle.boundingBox())!;
        const x=bar.x+bar.width/2,y=bar.y+bar.height/2;
        await touchSwipe(page,[x,y],[x,y+60]);
        await expect(assistant).toBeVisible();
        await touchSwipe(page,[x,y],[x+80,y+90]);
        await expect(assistant).toBeVisible();
        await touchSwipe(page,[x,y+65],[x,y+170]);
        await expect(assistant).toBeVisible();
        await touchSwipe(page,[x,y],[x+4,y+100]);
        await expect(assistant).toHaveCount(0);
        await expect(chat).toBeFocused();
      }
      await page.goto("/?view=MyPlanPreview&scope=personal");
      await expect(page.getByTestId("target-my-plan")).toBeVisible();
      await expect(fab).toHaveCSS("width", "56px");
      await expect(fab).toHaveCSS("height", "56px");
      await fab.click();
      const capture = page.getByTestId("target-private-quick-capture");
      await expect(capture).toBeVisible();
      await measure("capture-title",capture.locator("h2"));
      await focus("capture-keyboard-focus",page.getByTestId("target-capture-task-kind"));
      await shot("capture");
      await page.getByTestId("target-capture-task-kind").click();
      await page.getByTestId("target-private-task-area").selectOption({label:store.seed.areaTitle});
      const title = token + " dlouhý název dokončeného úkolu pro kontrolu zalomení";
      const taskInput = page.getByTestId("target-private-task-form").getByRole("textbox", {name:"Název úkolu"});
      await taskInput.fill(title);
      // Regression: the failed screenshot showed the focus band touching the
      // preceding label glyphs; assert the actual layout as well as pixels.
      expect(await taskInput.evaluate(el => parseFloat(getComputedStyle(el.parentElement!).rowGap))).toBeGreaterThanOrEqual(10);
      await measure("task-form-contour",taskInput,3,"border");
      await focus("task-form-focus",taskInput);
      await measure("task-form-save",page.getByTestId("target-private-task-save"));
      await shot("task-form");
      const created = page.waitForResponse(r => r.request().method()==="POST" && new URL(r.url()).pathname==="/api/target-staging/tasks");
      await page.getByTestId("target-private-task-save").click();
      expect((await created).status()).toBe(201);
      const toast = page.getByTestId("target-private-task-created");
      await expect(toast).toBeVisible();
      await measure("created-toast",toast.locator("p"));
      await shot("created-toast");
      await page.getByTestId("target-private-task-open").click();
      await expect(article.locator("h2")).toHaveText(title);
      const toggle = detail.getByTestId("target-detail-edit-status-toggle");
      await expect(toggle).toBeEnabled();
      await measure("open-square", article.locator(".v2TaskStatusSquare"), 3, "border");
      await shot("task-detail-open");
      await toggle.click();
      const completed = article.locator('.v2TaskStatus[data-task-status="completed"]');
      await expect(completed).toHaveText("Dokončeno");
      if (theme === "night") await expect(article.locator("h2")).toHaveCSS("color", "rgb(179, 170, 210)");
      await measure("completed-title", article.locator("h2"));
      await measure("completed-status", completed);
      // The filled square has no separate border against its identical fill;
      // its functional check is painted by currentColor on the pseudo element.
      await measure("completed-check", completed.locator(".v2TaskStatusSquare"), 3, "text");
      await measure("completed-fill", completed.locator(".v2TaskStatusSquare"), 3, "fill");
      await shot("task-detail-completed");
      await expect(detail.getByTestId("target-detail-edit-undo")).toBeEnabled();
      await detail.getByTestId("target-detail-edit-undo").click();
      await expect(article.locator('.v2TaskStatus[data-task-status="open"]')).toHaveText("Otevřeno");
      // Set an overdue deadline via the real authorized editor. No simulated row
      // or changed server clock; today is always after this fixed date.
      const due = detail.getByTestId("target-detail-edit-due-date");
      // Every task write hides the edit controls until the detail re-read and
      // the serialized writer probes finish (behind the list refreshes, ~5 s).
      await expect(due).toBeEnabled({timeout:30_000});
      await due.fill("2020-01-02");
      await detail.getByRole("button",{name:"Uložit: Termín",exact:true}).click();
      await expect(due).toHaveAttribute("data-confirmed-date","2020-01-02",{timeout:30_000});
      await detail.getByTestId("target-detail-edit-delete").click();
      const confirmation = detail.getByTestId("target-detail-edit-confirm");
      await expect(confirmation).toBeVisible();
      await measure("confirm-delete-copy",confirmation.locator("p"));
      await measure("confirm-delete-action",confirmation.getByTestId("target-detail-edit-confirm-yes"));
      await focus("confirm-cancel-focus",confirmation.getByTestId("target-detail-edit-confirm-cancel"));
      await shot("confirm");
      await confirmation.getByTestId("target-detail-edit-confirm-cancel").click();
      await page.goto("/?view=Home&scope=personal");
      const attention = page.getByTestId("target-home-attention-item").filter({hasText:title});
      await expect(attention).toBeVisible({timeout:25_000});
      await expect(attention).toHaveAttribute("data-rule","deadline_overdue");
      await measure("attention-reason",attention.locator(".targetHomeAttentionReason"));
      // #532: the attention marker is now the one-tap completion square; its red contour keeps the meaning.
      await expect(attention.getByRole("button",{name:"Dokončit úkol: "+title})).toHaveAttribute("data-tone","danger");
      await measure("attention-contour",attention.locator(".targetQuickSquare .targetQuickSquareShape"),3,"border");
      const why = attention.locator("summary");
      await why.click();
      await measure("attention-why",attention.locator("details p"));
      await focus("attention-why-focus",why);
      await shot("attention-why");
      // Complete through the actual detail again, then inspect the authorized
      // unprocessed Inbox (completion is independent of triage membership).
      await attention.locator("[data-detail-row]").click();
      await expect(article.locator("h2")).toHaveText(title);
      await detail.getByTestId("target-detail-edit-status-toggle").click();
      await expect(article.locator('.v2TaskStatus[data-task-status="completed"]')).toHaveText("Dokončeno");
      await page.goto("/?view=Inbox&scope=personal");
      await expect(page.getByTestId("target-inbox-count")).toBeVisible({timeout:25_000});
      const inboxRow=page.locator(".targetInboxRow").filter({hasText:title});
      for(let step=0;step<25 && !(await inboxRow.count());step++){
        const more=page.getByTestId("target-inbox").getByRole("button",{name:"Načíst další"});
        if(!(await more.count()))break;
        const before=await page.locator(".targetInboxRow").count();
        await more.click();
        await expect.poll(()=>page.locator(".targetInboxRow").count()).toBeGreaterThan(before);
      }
      await expect(inboxRow).toHaveAttribute("data-task-status","completed");
      const inboxTitle=inboxRow.locator(".targetInboxDetailLink");
      const inboxSquare=inboxRow.locator(".v2TaskStatusSquare");
      const [titleBox,squareBox]=await Promise.all([inboxTitle.boundingBox(),inboxSquare.boundingBox()]);
      expect(titleBox && squareBox && squareBox.y < titleBox.y + titleBox.height && titleBox.y < squareBox.y + squareBox.height).toBeTruthy();
      await measure("inbox-completed-title",inboxTitle);
      await measure("inbox-completed-status",inboxRow.locator(".targetInboxCompleted"));
      await measure("inbox-completed-check",inboxSquare,3,"text");
      await measure("inbox-completed-fill",inboxSquare,3,"fill");
      await shot("inbox-completed");
      await inboxTitle.click();
      await expect(article.locator("h2")).toHaveText(title);
      await detail.getByTestId("target-detail-edit-status-toggle").click();
      await expect(article.locator('.v2TaskStatus[data-task-status="open"]')).toHaveText("Otevřeno");
      await detail.locator(".inspectorClose").click();
      if(width===390){
        await page.locator('.mobileNav [data-nav-tab="More"]').click();
        const more=page.locator(".mobileMore");
        await expect(more).toBeVisible();
        await measure("more-heading",more.locator("h2"));
        await shot("more");
        await more.locator(".mobileMoreClose").click();
      }
      // browser.newContext inherits the Playwright project's sessionFile unless
      // storageState is explicitly overridden. Never invalidate the shared
      // fixture's authenticated session just to exercise the real login UI.
      const authContext=await browser.newContext({
        baseURL,locale:"cs-CZ",viewport:{width,height:844},deviceScaleFactor:3,
        serviceWorkers:"block",storageState:{cookies:[],origins:[]},
      });
      try {
        await authContext.addInitScript(({theme,origin})=>{
          if(location.origin===origin)localStorage.setItem("ai-executive-theme",theme);
        },{theme,origin:new URL(baseURL).origin});
        expect(await authContext.cookies(),"Login witness must start without inherited cookies").toEqual([]);
        const login=await authContext.newPage();
        // Witness the application's own real auth-status read, not a mock or
        // a separate API context. Subscribe before navigation.
        const authStatus=login.waitForResponse(response=>
          response.url()===new URL("/api/auth/status",baseURL).href &&
          response.request().method()==="GET");
        await login.goto("/");
        const statusResponse=await authStatus;
        expect(statusResponse.status()).toBe(200);
        const status=await statusResponse.json();
        expect(status,"Real login context must be unauthenticated").toMatchObject({
          enabled:true,configured:true,authenticated:false,
        });
        await persistV2Evidence(testInfo,"pr3-login-auth-status",{
          body:JSON.stringify({width,theme,httpStatus:statusResponse.status(),
            enabled:status.enabled,configured:status.configured,authenticated:status.authenticated},null,2),
          contentType:"application/json",
        });
        const auth=login.locator(".authCard");
        const password=auth.locator('input[type="password"]');
        await expect(password).toBeVisible();
        await expectTheme(login,theme);
        await expect(auth).toHaveCSS("font-family",/^Figtree/);
        const box=await auth.boundingBox();
        expect(box && Math.abs(box.x+box.width/2-width/2)<2).toBeTruthy();
        await password.fill("synthetic-not-submitted");
        await measure("login-heading",auth.locator("h1"),4.5,"text",login);
        await measure("login-input",password,3,"border",login);
        await focus("login-focus",password,login);
        await measure("login-action",auth.locator('button[type="submit"]'),4.5,"text",login);
        await password.clear();
        await login.screenshot({path:testInfo.outputPath("pr3-login-"+theme+"-"+width+".png"),animations:"disabled",scale:"css"});
        // The installed-worker auth fallback is exercised by verifyOfflineFallback above;
        // a root React crash is not manufactured with a test-only production switch.
      } finally {await authContext.close();}
      await page.goto("/offline");
      await expect(page.locator(".offlinePage h1")).toHaveText("Jste offline");
      await expect(page.locator(".offlinePage")).toHaveCSS("font-family", /^Figtree/);
      await measure("offline-copy", page.locator(".offlinePage p"));
      await measure("offline-action", page.locator(".offlinePage a"));
      await focus("offline-action-focus",page.locator(".offlinePage a"));
      await shot("offline");
      expect(externalFonts).toEqual([]);
    });
  }
}
