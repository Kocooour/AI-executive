/** Milestone "Shoda s plátnem": the main app keeps the LAYOUT of the approved canvas, not only its
 * colours. Real isolated stack (browser -> Next routes -> real SQLite), no mocking. The named
 * screenshots are the evidence compared with the canvas before the owner approves a merge. */
import {test,expect} from "./fixtures";
import {DatabaseSync} from "node:sqlite";
import {realpathSync} from "node:fs";
import path from "node:path";
import {localDay} from "./target-when-helpers";
import {renderedContrast} from "./v2-rendered-contrast";
import {pickScope} from "./target-scope-helpers";
import {ensureSpecArea,closeSpecArea} from "./target-spec-isolation";

test.use({deviceScaleFactor:3});
test.skip(process.env.LUMI_TARGET_PERSONAL_ACCEPTANCE_E2E!=="true",
  "requires the isolated real target SQLite and authenticated owner profile");

const store=JSON.parse(process.env.LUMI_E2E_TARGET_STORE||"null") as {directory:string;ownerUserId:string}|null;
const area="area:e2e:spec:canvas-layout";
// A failed test restarts the worker and this setup, and the store never reuses a task id.
const run="0-canvas-"+Math.random().toString(36).slice(2,8)+"-";
const withDb=<T>(fn:(db:DatabaseSync)=>T):T=>{
  if(!store||!process.env.LUMI_E2E_RUN_DIR||
    realpathSync(store.directory)!==path.join(realpathSync(process.env.LUMI_E2E_RUN_DIR),"target-store"))
    throw Error("isolated synthetic store required");
  const db=new DatabaseSync(path.join(store.directory,"lumi-target.sqlite"));
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000");
  try{return fn(db);}finally{db.close();}
};
const rows=[
  {id:run+"1",title:"Zavolat do servisu",due:0,when:0,meta:"do dneška",kind:"today"},
  {id:run+"2",title:"Objednat dárky",due:null,when:0,meta:null,kind:null},
  {id:run+"3",title:"Připomínky k rozpočtu 2027",due:-2,when:0,meta:/^\d+\. \d+\.$/,kind:"overdue"},
  {id:run+"4",title:"Revize smlouvy",due:4,when:0,meta:/^do \d+\. \d+\.$/,kind:"due"},
  {id:run+"5",title:"Výběr dodavatele",due:null,when:1,meta:null,kind:null},
] as const;

test.beforeAll(()=>withDb(db=>{
  ensureSpecArea(store as never,area,"Plátno");
  for(const row of rows){
    db.prepare("INSERT INTO tasks(id,area_id,title,due_on) VALUES (?,?,?,?)")
      .run(row.id,area,row.title,row.due===null?null:localDay(row.due));
    db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES (?,?,?)")
      .run(store!.ownerUserId,row.id,localDay(row.when));
  }
}));
test.afterAll(()=>{if(store)closeSpecArea(store as never,area);});

for(const width of [390,1440])for(const theme of ["night","light"] as const){
  test(`My Plan and both bars keep the canvas layout at ${width}px in ${theme}`,async({page},testInfo)=>{
    const phone=width===390;
    await page.setViewportSize({width,height:phone?844:900});
    await page.addInitScript(mode=>localStorage.setItem("ai-executive-theme",mode),theme);
    await page.goto("/?view=MyPlanPreview&scope=personal");
    const plan=page.getByTestId("target-my-plan");
    const today=plan.getByRole("region",{name:/^Dnes a dřívější/});
    await expect(today.getByText("Revize smlouvy",{exact:true})).toBeVisible({timeout:30_000});
    await page.mouse.move(0,0);

    // One line per task: title at the start, the deciding date at the end.
    for(const row of rows){
      const item=plan.locator("li").filter({hasText:row.title});
      await expect(item).toHaveCount(1);
      const box=(await item.boundingBox())!;
      expect(box.height,row.title).toBeLessThanOrEqual(52);
      const meta=item.locator("[data-row-meta]");
      if(row.meta===null){await expect(meta).toHaveCount(0);continue;}
      await expect(meta).toHaveText(row.meta);
      await expect(meta).toHaveAttribute("data-row-meta",row.kind);
      const metaBox=(await meta.boundingBox())!,title=(await item.getByText(row.title,{exact:true}).boundingBox())!;
      expect(metaBox.x).toBeGreaterThanOrEqual(title.x+title.width-1);
      expect(Math.abs(metaBox.y+metaBox.height/2-(title.y+title.height/2))).toBeLessThanOrEqual(3);
    }
    // The full facts stay available to assistive technology.
    await expect(plan.locator("li").filter({hasText:"Revize smlouvy"})).toContainText("Termín: ");

    // The transparent When trigger lies over the date until the row is hovered; the probe needs the date itself.
    const probe=await page.addStyleTag({content:".targetRowWhen{display:none!important}"});
    for(const meta of await today.locator("[data-row-meta]:visible").all())
      expect((await renderedContrast(page,meta,4.5,"text",testInfo,"row date")).minimum).toBeGreaterThanOrEqual(4.5);
    await probe.evaluate(node=>(node as Element).remove());

    // Areas are tints without a frame or row separators.
    const tint=today.locator(".stagingMyPlanArea").first();
    await expect(tint).toHaveCSS("border-top-width","0px");
    await expect(tint.locator("li").nth(1)).toHaveCSS("border-top-width","0px");
    await expect(page.getByTestId("v2-plan-title-accent")).toHaveText(/^Dnes \d+ úkol(y|ů)?, z toho \d+ hlídan(ý|é|ých)\.$/);

    // The switcher is the first control of the top bar.
    const bar=page.locator(".topbar"),switcher=bar.getByTestId("target-scope-switcher");
    const barBox=(await bar.boundingBox())!,scopeBox=(await switcher.boundingBox())!,h1=(await page.locator(".pageTitleRow h1").boundingBox())!;
    expect(scopeBox.y+scopeBox.height).toBeLessThanOrEqual(barBox.y+barBox.height+1);
    expect(Math.abs(scopeBox.x-h1.x)).toBeLessThanOrEqual(4);
    if(phone){
      expect(barBox.height).toBeLessThan(80);
      expect(scopeBox.width).toBeLessThan(150);
      await expect(bar.locator(".searchField")).toHaveCount(0);
      // Floating, rounded navigation with room on every side.
      const nav=page.locator(".mobileNav"),box=(await nav.boundingBox())!;
      expect(box.x).toBeCloseTo(12,0);
      expect(box.x+box.width).toBeCloseTo(width-12,0);
      expect(844-(box.y+box.height)).toBeGreaterThanOrEqual(12);
      await expect(nav).toHaveCSS("border-top-left-radius","22px");
      const fab=(await page.locator(".mobileCaptureButton").boundingBox())!;
      expect(fab.y+fab.height).toBeLessThan(box.y);
      // The last content can be scrolled clear of the navigation and the capture button.
      await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
      const last=(await plan.locator("li").last().boundingBox())!;
      expect(last.y+last.height).toBeLessThanOrEqual(fab.y);
      await page.evaluate(()=>window.scrollTo(0,0));
    }
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    await page.screenshot({path:testInfo.outputPath(`canvas-my-plan-${theme}-${width}.png`),animations:"disabled",scale:"css"});
  });
}

test("the compact scope menu works by touch and keyboard and returns focus",async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto("/?view=MyPlanPreview&scope=personal");
  const switcher=page.getByTestId("target-scope-switcher"),trigger=switcher.getByTestId("target-scope-trigger");
  const group=switcher.getByRole("radiogroup");
  await expect(trigger).toHaveAccessibleName("Rozsah zobrazení: Osobní");
  await expect(group).toHaveCount(0);
  await pickScope(page,"all");
  await expect(trigger).toHaveAccessibleName("Rozsah zobrazení: Vše");
  await expect(trigger).toBeFocused();
  await expect(group).toHaveCount(0);

  await page.keyboard.press("Enter");
  await expect(group.getByRole("radio",{name:/^Vše/})).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(group.getByRole("radio",{name:/^Osobní/})).toBeFocused();
  await expect(switcher).toHaveAttribute("data-scope","personal");
  await page.keyboard.press("Escape");
  await expect(group).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await trigger.click();
  await expect(group).toBeVisible();
  await page.mouse.click(220,31); // an empty place of the top bar
  await expect(group).toHaveCount(0);
});
