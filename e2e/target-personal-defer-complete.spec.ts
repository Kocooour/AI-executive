/** #529 (V2 PR 7): quick completion and When popover through the REAL isolated personal-v1 stack
 * (browser -> Next routes -> real SQLite). No route mocking, no fabricated DOM. Run in the
 * personal acceptance workflow (LUMI_TARGET_PERSONAL_ACCEPTANCE_E2E=true) at 390 and 1280 px.
 * Click counts are counted by this test; network write counts by the page's request listener. */
import {test,expect} from "./fixtures";
import type {Locator,Page,TestInfo} from "@playwright/test";
import {DatabaseSync} from "node:sqlite";
import path from "node:path";
import {renderedContrast,persistV2Evidence} from "./v2-rendered-contrast";
import {clickWhenDay,localDay,monthGrid,openWhen,revealWhenDay} from "./target-when-helpers";
import {closeSpecArea,ensureSpecArea,openTasksIn} from "./target-spec-isolation";

test.skip(process.env.LUMI_TARGET_PERSONAL_ACCEPTANCE_E2E!=="true",
  "requires the isolated real target SQLite and authenticated owner profile");
test.use({deviceScaleFactor:3});

type Store={directory:string;ownerUserId:string;seed:{areaId:string;areaTitle:string;
  revokeProjects:Record<string,{areaId:string;adminId:string;projectId:string;projectTitle:string}>}};
const shared=JSON.parse(process.env.LUMI_E2E_TARGET_STORE||"null") as Store|null;
/** #534: this spec writes into its OWN private Area and closes what it left open at the end, so
 * target-personal-my-plan (and others) pass in the same process in either order. */
const SPEC_AREA="area:e2e:spec:defer-complete";
const store:Store|null=shared&&{...shared,seed:{...shared.seed,areaId:SPEC_AREA,areaTitle:"E2E Odložit a dokončit"}};
test.beforeAll(()=>{if(store)ensureSpecArea(store,SPEC_AREA,store.seed.areaTitle);});
test.afterAll(()=>{
  if(!store)return;
  closeSpecArea(store,SPEC_AREA);
  expect(openTasksIn(store,SPEC_AREA)).toBe(0);
});
const open=():DatabaseSync=>{
  if(!store)throw Error("real synthetic store required");
  const db=new DatabaseSync(path.join(store.directory,"lumi-target.sqlite"));
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000");return db;
};
const withDb=<T>(fn:(db:DatabaseSync)=>T):T=>{const db=open();try{return fn(db);}finally{db.close();}};
const early=(id:string)=>"0-a-"+id; // sorts before the pre-seeded paginated rows
const task=(rawId:string,title:string,due:string|null=null,plan:string|null=null)=>withDb(db=>{
  const id=early(rawId);
  db.prepare("INSERT INTO tasks(id,area_id,title,due_on) VALUES (?,?,?,?)").run(id,store!.seed.areaId,title,due);
  if(plan)db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES (?,?,?)").run(store!.ownerUserId,id,plan);
});
const one=(sql:string,...a:string[])=>withDb(db=>db.prepare(sql).get(...a) as Record<string,unknown>|undefined);
const plan=(id:string)=>one("SELECT when_on AS d FROM personal_task_plans WHERE task_id=? AND user_id='e2e-owner'",early(id))?.d??null;
const someday=(id:string)=>one("SELECT 1 AS x FROM personal_task_someday WHERE task_id=?",early(id))!==undefined;
const stamp=()=>Math.random().toString(36).slice(2,8);
const WD=["po","út","st","čt","pá","so","ne"];
const shortCs=(day:string)=>{const d=new Date(day+"T12:00:00Z");return WD[(d.getUTCDay()+6)%7]+" "+d.getUTCDate()+". "+(d.getUTCMonth()+1)+".";};

function writes(page:Page){
  const seen:string[]=[];
  page.on("request",r=>{
    const p=new URL(r.url()).pathname;
    if(r.method()==="PATCH"&&p.startsWith("/api/target-staging/"))seen.push(p);
  });
  return {all:()=>seen,count:(suffix:string)=>seen.filter(p=>p.endsWith(suffix)).length};
}
const PLAN="/?view=MyPlanPreview&scope=personal";
async function plan_(page:Page,width:number){
  await page.setViewportSize({width,height:844});
  await page.goto(PLAN);
  const root=page.getByTestId("target-my-plan");
  await expect(root).toBeVisible();
  return root;
}
const rowOf=(root:Locator,title:string)=>root.locator("li").filter({hasText:title});
const opacity=(l:Locator)=>l.evaluate(el=>getComputedStyle(el).opacity);
/** #533 P3: My Plan toasts get the project toast's width; the Undo label stays on one line and the
 * toast never covers the bottom nav or the capture button. */
async function toastLayout(page:Page,toast:Locator,button:string,width:number){
  await expect(toast).toBeVisible();
  const undo=toast.getByRole("button",{name:button});
  expect(await undo.evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);return r.getClientRects().length;}),button+" on one line").toBe(1);
  const tb=(await toast.boundingBox())!;
  expect(tb.x).toBeGreaterThanOrEqual(0);expect(tb.x+tb.width).toBeLessThanOrEqual(width);
  expect(tb.width).toBeGreaterThanOrEqual(Math.min(560,width-32)-1);
  for(const sel of [".mobileNav",".mobileCaptureButton",".desktopCaptureFab"]){
    const other=page.locator(sel).first();
    if(!await other.count()||!await other.isVisible())continue;
    const ob=(await other.boundingBox())!;
    expect(tb.x<ob.x+ob.width&&ob.x<tb.x+tb.width&&tb.y<ob.y+ob.height&&ob.y<tb.y+tb.height,"toast overlaps "+sel).toBe(false);
  }
}
/** #533 round 5: the persistent held-Undo toast keeps a readable message. The message takes most of the
 * toast's inner width (buttons wrap beneath it when short of room) and is at most 3 lines; both buttons
 * are one line and >= 44px; the toast is inside the viewport, off the nav/capture button, no sideways scroll. */
async function heldToastLayout(page:Page,toast:Locator,width:number){
  await expect(toast).toBeVisible();
  const message=toast.getByTestId("target-undo-toast-message");
  for(const id of ["target-undo-toast-undo","target-undo-toast-close"]){
    const b=toast.getByTestId(id);
    await expect(b).toBeVisible();
    expect(await b.evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);return r.getClientRects().length;}),
      id+" on one line at "+width).toBe(1);
    const bb=(await b.boundingBox())!;
    expect(bb.height).toBeGreaterThanOrEqual(44);
  }
  const inner=await toast.evaluate(el=>{const s=getComputedStyle(el);
    return el.clientWidth-parseFloat(s.paddingLeft)-parseFloat(s.paddingRight);});
  const mb=(await message.boundingBox())!;
  expect(mb.width,"toast message width at "+width).toBeGreaterThanOrEqual(inner*0.6);
  const lines=await message.evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);
    return new Set([...r.getClientRects()].filter(c=>c.width>0).map(c=>Math.round(c.top))).size;});
  expect(lines,"toast message rendered at "+width).toBeGreaterThanOrEqual(1);
  expect(lines,"toast message lines at "+width).toBeLessThanOrEqual(3);
  const tb=(await toast.boundingBox())!;
  expect(tb.x).toBeGreaterThanOrEqual(0);expect(tb.x+tb.width).toBeLessThanOrEqual(width);
  expect(tb.y).toBeGreaterThanOrEqual(0);expect(tb.y+tb.height).toBeLessThanOrEqual(844);
  for(const sel of [".mobileNav",".mobileCaptureButton",".desktopCaptureFab"]){
    const other=page.locator(sel).first();
    if(!await other.count()||!await other.isVisible())continue;
    const ob=(await other.boundingBox())!;
    expect(tb.x<ob.x+ob.width&&ob.x<tb.x+tb.width&&tb.y<ob.y+ob.height&&ob.y<tb.y+tb.height,"toast overlaps "+sel).toBe(false);
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),
    "no horizontal scroll at "+width).toBe(true);
}
/** #533 P2: a held retry never breaks the project row. The retry button is one line and >= 44px, the
 * error and retry sit below circle + title, the title keeps most of the row, and nothing scrolls sideways. */
async function projectFeedbackLayout(page:Page,row:Locator,width:number){
  const retry=row.getByTestId("target-project-retry"),error=row.getByTestId("target-project-error");
  const title=row.locator(".targetScopeRowButton"),circle=row.getByTestId("target-project-circle");
  await expect(retry).toBeVisible();await expect(error).toBeVisible();
  expect(await retry.evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);return r.getClientRects().length;}),
    "retry label on one line at "+width).toBe(1);
  const rb=(await retry.boundingBox())!,eb=(await error.boundingBox())!,tb=(await title.boundingBox())!,cb=(await circle.boundingBox())!;
  expect(rb.height).toBeGreaterThanOrEqual(44);expect(rb.width).toBeGreaterThanOrEqual(44);
  const content=await row.evaluate(el=>{const s=getComputedStyle(el);
    return el.clientWidth-parseFloat(s.paddingLeft)-parseFloat(s.paddingRight);});
  expect(tb.width,"title not squeezed at "+width).toBeGreaterThanOrEqual(content*0.5);
  // circle and title share the first line; error and retry are below both
  expect(Math.abs((tb.y+tb.height/2)-(cb.y+cb.height/2))).toBeLessThanOrEqual(12);
  expect(eb.y).toBeGreaterThanOrEqual(tb.y+tb.height-1);
  expect(rb.y).toBeGreaterThanOrEqual(tb.y+tb.height-1);
  const rowBox=(await row.boundingBox())!;
  expect(rb.x+rb.width).toBeLessThanOrEqual(rowBox.x+rowBox.width+1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),
    "no horizontal scroll at "+width).toBe(true);
}
async function touchSwipe(page:Page,from:[number,number],to:[number,number]){
  const cdp=await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:1});
  const point=(x:number,y:number)=>({x,y,id:1});
  await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[point(...from)]});
  for(let i=1;i<=6;i++)await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",
    touchPoints:[point(from[0]+(to[0]-from[0])*i/6,from[1]+(to[1]-from[1])*i/6)]});
  await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:false});
}

for(const width of [390,1280]){
  test(`D1 task: one click completes with exactly one write, Undo restores, keyboard works at ${width}px`,async({page})=>{
    test.setTimeout(120_000);
    const t=stamp(),a="D1 klik "+t+" "+width,b="D1 klávesa "+t+" "+width;
    task("d1:a:"+t+width,a);task("d1:b:"+t+width,b);
    const net=writes(page);
    const root=await plan_(page,width);
    await expect(rowOf(root,a)).toBeVisible();
    await root.getByRole("button",{name:"Dokončit úkol: "+a}).click(); // the single user action
    await expect(page.getByTestId("target-status-toast")).toContainText("Dokončení potvrzeno");
    expect(net.count("/task-temporal/status")).toBe(1);
    await expect(root.locator('li[data-lingering="true"]').filter({hasText:a})).toBeVisible();
    expect(one("SELECT status FROM tasks WHERE id=?",early("d1:a:"+t+width))?.status).toBe("completed");
    await toastLayout(page,page.getByTestId("target-status-toast"),"Vrátit dokončení (Undo)",width);
    await page.getByTestId("target-status-toast").getByRole("button",{name:"Vrátit dokončení (Undo)"}).click();
    await expect.poll(()=>one("SELECT status FROM tasks WHERE id=?",early("d1:a:"+t+width))?.status).toBe("open");
    await expect(rowOf(root,a)).toHaveCount(1);
    // keyboard: Enter on the square
    const square=root.getByRole("button",{name:"Dokončit úkol: "+b});
    await square.focus();
    const before=net.count("/task-temporal/status");
    await page.keyboard.press("Enter");
    await expect.poll(()=>one("SELECT status FROM tasks WHERE id=?",early("d1:b:"+t+width))?.status).toBe("completed");
    expect(net.count("/task-temporal/status")).toBe(before+1);
  });

  test(`D2 When popover: icon on hover and focus, calendar month, two actions, previous/next month, Esc returns focus at ${width}px`,async({page})=>{
    test.setTimeout(120_000);
    const t=stamp(),title="D2 Kdy "+t+" "+width,due=localDay(20);
    // A distinct selectable day in the open month even on its last day.
    const chosen=localDay(3).slice(0,7)===localDay(0).slice(0,7)?localDay(3):localDay(0);
    task("d2:"+t+width,title,due,chosen===localDay(0)?localDay(-1):localDay(0));
    const net=writes(page);
    const root=await plan_(page,width);
    const row=rowOf(root,title);
    const trigger=row.getByRole("button",{name:"Naplánovat: "+title,exact:true});
    await expect(trigger).toBeAttached();
    await page.mouse.move(0,0);
    expect(await opacity(trigger)).toBe("0");
    if(width===1280){await row.hover();await expect.poll(()=>opacity(trigger)).toBe("1");}
    await page.mouse.move(0,0);
    await trigger.focus();
    expect(await opacity(trigger)).toBe("1"); // keyboard focus reveals it, hover is not required
    const box=await trigger.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(44);expect(box!.height).toBeGreaterThanOrEqual(44);
    let clicks=0;
    await trigger.click();clicks++;
    const pop=page.getByTestId("target-when-popover");
    await expect(pop).toBeVisible();
    const calendar=monthGrid(localDay(0));
    await expect(pop.locator(".targetWhenDay")).toHaveCount(calendar.count);
    const first=await pop.locator(".targetWhenDay").first().getAttribute("data-day");
    // #534: today, Monday and tomorrow are the BROWSER's (Europe/Prague) calendar days.
    expect(first).toBe(calendar.monday);
    const prev=pop.getByRole("button",{name:"Předchozí měsíc",exact:true});
    const next=pop.getByRole("button",{name:"Další měsíc",exact:true});
    await expect(prev).toBeDisabled();
    for(const nav of [prev,next]){
      const box=await nav.boundingBox();expect(box!.width).toBeGreaterThanOrEqual(44);expect(box!.height).toBeGreaterThanOrEqual(44);
    }
    const adjacent=pop.locator('[data-other-month="true"]');
    for(const cell of await adjacent.all())await expect(cell).toBeDisabled();
    await expect(await revealWhenDay(pop,localDay(1))).toHaveAttribute("aria-label",/Zítra/);
    await expect(await revealWhenDay(pop,due)).toHaveAttribute("aria-label",/Termín/);
    await revealWhenDay(pop,localDay(0));
    await next.click();
    await expect(pop.locator(".targetWhenMonth")).toHaveAttribute("data-month",calendar.nextFirst.slice(0,7));
    await expect(pop.locator(".targetWhenDay")).toHaveCount(monthGrid(calendar.nextFirst).count);
    expect(await pop.locator(".targetWhenDay").first().getAttribute("data-day")).toBe(monthGrid(calendar.nextFirst).monday);
    await prev.click();
    expect(await pop.locator(".targetWhenDay").first().getAttribute("data-day")).toBe(first);
    await expect(prev).toBeDisabled();
    const day0=await revealWhenDay(pop,localDay(0));
    await expect(day0).toBeEnabled();
    await day0.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(day0).toBeFocused();
    await page.keyboard.press("PageDown");
    await expect(pop.locator(".targetWhenMonth")).toHaveAttribute("data-month",calendar.nextFirst.slice(0,7));
    await expect(pop.locator('.targetWhenDay[tabindex="0"]')).toBeFocused();
    await page.keyboard.press("PageUp");
    await expect(pop.locator(".targetWhenMonth")).toHaveAttribute("data-month",localDay(0).slice(0,7));
    await expect(pop.locator('.targetWhenDay[tabindex="0"]')).toBeFocused();
    // Arrow keys cross the calendar boundary, including December/January.
    const last=new Date(Date.parse(calendar.nextFirst+"T12:00:00Z")-86_400_000).toISOString().slice(0,10);
    await (await revealWhenDay(pop,last)).focus();
    await page.keyboard.press("ArrowRight");
    await expect(pop.locator(".targetWhenMonth")).toHaveAttribute("data-month",calendar.nextFirst.slice(0,7));
    await expect(pop.locator('[data-day="'+calendar.nextFirst+'"]')).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(pop.locator(".targetWhenMonth")).toHaveAttribute("data-month",localDay(0).slice(0,7));
    await expect(pop.locator('[data-day="'+last+'"]')).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(pop).toHaveCount(0);
    await expect(trigger).toBeFocused();
    // two actions: open + day
    const before=net.count("/personal-when/command");
    clicks=0;
    await trigger.click();clicks++;
    const open=page.getByTestId("target-when-popover");
    await expect(open.locator(".targetWhenMonth")).toHaveAttribute("data-month",chosen.slice(0,7));
    await open.locator('[data-day="'+chosen+'"]').click();clicks++;
    await expect.poll(()=>plan("d2:"+t+width)).toBe(chosen);
    expect(clicks).toBe(2);
    expect(net.count("/personal-when/command")).toBe(before+1);
    expect(one("SELECT due_on AS d FROM tasks WHERE id=?",early("d2:"+t+width))?.d).toBe(due);
  });

  test(`D2 Someday and remove When with the separate Někdy group at ${width}px`,async({page})=>{
    test.setTimeout(120_000);
    const t=stamp(),title="D2 někdy "+t+" "+width,id="d2n:"+t+width;
    task(id,title,localDay(30),localDay(0));
    const net=writes(page);
    const root=await plan_(page,width);
    const row=rowOf(root,title);
    await expect(row).toBeVisible();
    const pop=await openWhen(page,row,title);
    await expect(pop.getByTestId("target-when-remove")).toHaveCount(1); // a planned day exists
    await pop.getByTestId("target-when-someday").click();
    await expect.poll(()=>someday(id)).toBe(true);
    expect(net.count("/personal-when/command")).toBe(1);
    expect(plan(id)).toBeNull();
    expect(one("SELECT due_on AS d FROM tasks WHERE id=?",early(id))?.d).toBe(localDay(30)); // Someday is not the deadline
    // not in Dnes / Nadcházející / Bez data; own collapsed group
    await expect(root.locator("section[aria-label]").locator("li").filter({hasText:title}).filter({hasNot:page.locator("[data-testid=target-someday-group]")})).toHaveCount(0);
    const group=page.getByTestId("target-someday-group");
    await expect(group).toBeVisible();
    await expect(group.getByTestId("target-someday-toggle")).toHaveAttribute("aria-expanded","false");
    await group.getByTestId("target-someday-toggle").click();
    const sRow=group.locator("li").filter({hasText:title});
    await expect(sRow).toBeVisible();
    // remove When from the Someday row
    const pop2=await openWhen(page,sRow,title);
    await expect(pop2.getByTestId("target-when-someday")).toHaveAttribute("aria-pressed","true");
    await pop2.getByTestId("target-when-remove").click();
    await expect.poll(()=>someday(id)).toBe(false);
    expect(plan(id)).toBeNull();
    expect(one("SELECT due_on AS d FROM tasks WHERE id=?",early(id))?.d).toBe(localDay(30));
    // Undo of the removal brings Someday back (guarded Undo restores the three-valued state)
    await toastLayout(page,page.getByTestId("target-when-toast"),"Vrátit osobní plán (Undo)",width);
    await page.getByTestId("target-when-toast").getByRole("button",{name:"Vrátit osobní plán (Undo)"}).click();
    await expect.poll(()=>someday(id)).toBe(true);
  });

  test(`D2 a day after the deadline needs a confirmation step and never changes the deadline at ${width}px`,async({page})=>{
    test.setTimeout(120_000);
    const t=stamp(),title="D2 termín "+t+" "+width,id="d2d:"+t+width,due=localDay(3);
    task(id,title,due,localDay(0));
    const net=writes(page);
    const root=await plan_(page,width);
    let pop=await openWhen(page,rowOf(root,title),title);
    // Keyboard selection leaves focusDay/page unchanged on cancellation.
    // This exercises the restoration after the confirmation button unmounts.
    const beforeDay=await revealWhenDay(pop,localDay(4));
    await beforeDay.focus();
    await page.keyboard.press("ArrowRight");
    const afterDay=pop.locator('[data-day="'+localDay(5)+'"]');
    await expect(afterDay).toBeFocused();
    await page.keyboard.press("Enter");
    const cancel=page.getByTestId("target-when-overdue").getByRole("button",{name:"Zrušit"});
    await expect(cancel).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("target-when-overdue")).toHaveCount(0);
    await expect(afterDay).toBeFocused();
    expect(net.count("/personal-when/command")).toBe(0);
    expect(plan(id)).toBe(localDay(0));
    await page.keyboard.press("ArrowLeft");
    await expect(beforeDay).toBeFocused();
    // Preserve the original pointer cancellation/confirmation path as well.
    await clickWhenDay(pop,localDay(5));
    await expect(page.getByTestId("target-when-overdue")).toContainText("Po termínu");
    expect(net.count("/personal-when/command")).toBe(0);
    await page.getByTestId("target-when-overdue").getByRole("button",{name:"Zrušit"}).click();
    expect(net.count("/personal-when/command")).toBe(0);
    expect(plan(id)).toBe(localDay(0)); // the seeded day is untouched until the confirmation
    await clickWhenDay(pop,localDay(5)); // Zrušit returns to the grid, the popover stays open
    await page.getByTestId("target-when-overdue-confirm").click();
    await expect.poll(()=>plan(id)).toBe(localDay(5));
    expect(net.count("/personal-when/command")).toBe(1);
    expect(one("SELECT due_on AS d FROM tasks WHERE id=?",early(id))?.d).toBe(due);
    // The committed command starts an asynchronous real-store slice refresh.
    // Wait until a ready Today group excludes this task before the next test seeds SQLite.
    await expect(root.getByRole("region",{name:/^Dnes a dřívější/})
      .filter({hasNot:page.getByText(title,{exact:true})})).toBeVisible();
    pop=page.getByTestId("target-when-popover");void pop;
  });

  test(`D3 Lumi suggestion is deterministic, explicit, explained and private at ${width}px`,async({page})=>{
    test.setTimeout(120_000);
    const t=stamp(),title="D3 ✦ "+t+" "+width,id="d3:"+t+width;
    task(id,title);
    // tomorrow is full (4 own tasks by When), the day after tomorrow has capacity
    withDb(db=>{
      for(let i=0;i<4;i++){
        const tid="d3load:"+t+width+":"+i;
        db.prepare("INSERT INTO tasks(id,area_id,title) VALUES (?,?,?)").run(tid,store!.seed.areaId,"D3 zátěž "+i+" "+t+width);
        db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES (?,?,?)").run(store!.ownerUserId,tid,localDay(1));
      }
      // Another identity with a private plan on that very day and a hidden Area must change nothing.
      const bob="e2e-bob-"+t+width;
      db.prepare("INSERT INTO identities(id) VALUES (?)").run(bob);
      db.prepare("INSERT INTO workspaces(id,kind,owner_user_id) VALUES (?,'personal',?)").run("ws:"+bob,bob);
      db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id,system_key) VALUES (?,'Nezařazeno','private',?,?,'unassigned')").run("area:unassigned:"+bob,"ws:"+bob,bob);
      for(let i=0;i<5;i++){
        db.prepare("INSERT INTO tasks(id,area_id,title,due_on) VALUES (?,?,?,?)").run("d3bob:"+t+width+i,"area:unassigned:"+bob,"Cizí soukromé tajemství "+i,localDay(2));
        db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES (?,?,?)").run(bob,"d3bob:"+t+width+i,localDay(2));
      }
    });
    const net=writes(page);
    const bodies:string[]=[];
    page.on("response",async r=>{if(new URL(r.url()).pathname.endsWith("/task-temporal/planning")&&r.url().includes("defer-load"))bodies.push(await r.text());});
    const root=await plan_(page,width);
    const pop=await openWhen(page,rowOf(root,title),title);
    const reason=pop.getByTestId("target-when-lumi-reason");
    await expect(reason).toBeVisible();
    await expect(reason).toContainText(shortCs(localDay(2)));
    await expect(reason).toContainText("bez kalendáře");
    await expect(reason).not.toContainText("čerstvého kalendáře");
    await expect(await revealWhenDay(pop,localDay(2))).toHaveAttribute("data-lumi","true");
    expect(net.count("/personal-when/command")).toBe(0);
    expect(plan(id)).toBeNull(); // never applied on its own
    expect(bodies.join("")).not.toContain("tajemství");
    expect(bodies.join("")).not.toContain("e2e-bob");
    await pop.getByTestId("target-when-lumi-apply").click();
    await expect.poll(()=>plan(id)).toBe(localDay(2));
    await expect(page.getByTestId("target-when-toast")).toContainText("návrhu Lumi");
    expect(net.count("/personal-when/command")).toBe(1);
  });

  test(`D4 Home attention: Odložit moves When; deadline stays and Skrýt remains on the card at ${width}px`,async({page})=>{
    test.setTimeout(120_000);
    const t=stamp(),passed="D4 propadlé Kdy "+t+" "+width,overdue="D4 po termínu "+t+" "+width;
    task("d4p:"+t+width,passed,null,localDay(-4));
    task("d4d:"+t+width,overdue,localDay(-6));
    const net=writes(page);
    await page.setViewportSize({width,height:844});
    await page.goto("/?view=Home");
    const section=page.getByTestId("target-home-attention");
    await expect(section).toBeVisible();
    const pItem=section.getByTestId("target-home-attention-item").filter({hasText:passed});
    await expect(pItem).toBeVisible();
    await pItem.getByRole("button",{name:"Odložit: "+passed}).click();
    const pop=page.getByTestId("target-when-popover");
    await expect(pop).toBeVisible();
    await expect(pop.getByTestId("target-when-deadline-stays")).toHaveCount(0);
    await clickWhenDay(pop,localDay(2));
    await expect.poll(()=>plan("d4p:"+t+width)).toBe(localDay(2));
    expect(net.count("/personal-when/command")).toBe(1);
    await expect(section.getByTestId("target-home-attention-item").filter({hasText:passed})).toHaveCount(0);
    // Deadline alert: no hiding inside the popover; retain the card's explicit hide action.
    const dItem=section.getByTestId("target-home-attention-item").filter({hasText:overdue});
    await expect(dItem).toBeVisible();
    await dItem.getByRole("button",{name:"Odložit: "+overdue}).click();
    const pop2=page.getByTestId("target-when-popover");
    await expect(pop2.getByTestId("target-when-deadline-stays")).toContainText("Termín zůstává");
    await expect(pop2.getByRole("button",{name:/Skrýt/i})).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(pop2).toHaveCount(0);
    await dItem.getByRole("button",{name:"Skrýt",exact:true}).click();
    await expect(section.getByTestId("target-home-attention-item").filter({hasText:overdue})).toHaveCount(0);
    expect(one("SELECT due_on AS d FROM tasks WHERE id=?",early("d4d:"+t+width))?.d).toBe(localDay(-6));
  });

  test(`D5 project circle: no open tasks = one click; open tasks = choice, atomic write, exact Undo, no access = no control at ${width}px`,async({page})=>{
    test.setTimeout(180_000);
    const t=stamp(),empty="D5 prázdný "+t+" "+width,full="D5 úkoly "+t+" "+width;
    withDb(db=>{
      db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)").run("d5e:"+t+width,store!.seed.areaId,empty);
      db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)").run("d5f:"+t+width,store!.seed.areaId,full);
      const ins=db.prepare("INSERT INTO tasks(id,project_id,title) VALUES (?,?,?)");
      for(const n of ["1","2","3"])ins.run(early("d5f"+n+":"+t+width),"d5f:"+t+width,"Úkol "+n+" "+t+width);
      db.prepare("UPDATE tasks SET status='completed',completed_at_ms=1 WHERE id=?").run(early("d5f3:"+t+width));
    });
    const doneRevision=one("SELECT revision FROM tasks WHERE id=?",early("d5f3:"+t+width))!.revision;
    const net=writes(page);
    await page.setViewportSize({width,height:844});
    await page.goto("/?view=Projects&scope=personal");
    const list=page.getByTestId("target-scope-list");
    await expect(list).toBeVisible();
    const status=(id:string)=>one("SELECT status FROM projects WHERE id=?",id)?.status;
    // no open tasks: exactly one write, no dialog, Undo restores
    await list.getByRole("button",{name:"Dokončit projekt: "+empty}).click();
    await expect.poll(()=>status("d5e:"+t+width)).toBe("completed");
    expect(net.count("/project-status/command")).toBe(1);
    await expect(page.getByTestId("target-project-dialog")).toHaveCount(0);
    await page.getByTestId("target-undo-toast").getByRole("button",{name:"Zpět"}).click();
    await expect.poll(()=>status("d5e:"+t+width)).toBe("open");
    // open tasks: a choice; Zrušit writes nothing
    const writesBefore=net.count("/project-status/command");
    await list.getByRole("button",{name:"Dokončit projekt: "+full}).click();
    const dialog=page.getByTestId("target-project-dialog");
    await expect(dialog).toContainText("2 otevřené úkoly");
    await dialog.getByTestId("target-project-cancel").click();
    await expect(dialog).toHaveCount(0);
    expect(net.count("/project-status/command")).toBe(writesBefore);
    expect(status("d5f:"+t+width)).toBe("open");
    // Dokončit i úkoly: ONE atomic write
    await list.getByRole("button",{name:"Dokončit projekt: "+full}).click();
    await page.getByTestId("target-project-complete-with-tasks").click();
    await expect.poll(()=>status("d5f:"+t+width)).toBe("completed");
    expect(net.count("/project-status/command")).toBe(writesBefore+1);
    expect(one("SELECT status FROM tasks WHERE id=?",early("d5f1:"+t+width))?.status).toBe("completed");
    expect(one("SELECT status FROM tasks WHERE id=?",early("d5f2:"+t+width))?.status).toBe("completed");
    // Undo restores the project and exactly those two tasks, not the one that was already done
    await page.getByTestId("target-undo-toast").getByRole("button",{name:"Zpět"}).click();
    await expect.poll(()=>status("d5f:"+t+width)).toBe("open");
    expect(one("SELECT status FROM tasks WHERE id=?",early("d5f1:"+t+width))?.status).toBe("open");
    expect(one("SELECT status FROM tasks WHERE id=?",early("d5f2:"+t+width))?.status).toBe("open");
    expect(one("SELECT status FROM tasks WHERE id=?",early("d5f3:"+t+width))?.status).toBe("completed");
    expect(one("SELECT revision FROM tasks WHERE id=?",early("d5f3:"+t+width))?.revision).toBe(doneRevision);
    // a shared project where the actor is only a viewer has no circle and the server refuses a direct call
    const viewer=store!.seed.revokeProjects[String(width)];
    await page.goto("/?view=Projects&scope=shared");
    await expect(page.getByTestId("target-scope-list")).toBeVisible();
    await expect(page.getByRole("button",{name:"Dokončit projekt: "+viewer.projectTitle})).toHaveCount(0);
    const preview=await page.request.get("/api/target-staging/project-status/command?projectId="+encodeURIComponent(viewer.projectId));
    expect(preview.status()).toBe(404);
    expect(one("SELECT status FROM projects WHERE id=?",viewer.projectId)?.status).toBe("open");
  });
}


// Phase 4 review findings (Tester A, #533)
test(`P2-1 the whole When popover fits the 1280x844 viewport (middle row and Home deadline alert)`,async({page})=>{
  test.setTimeout(120_000);
  const t=stamp();
  for(let i=0;i<10;i++)task("p21:"+t+i,"P21 řádek "+t+" "+String(i).padStart(2,"0"),null,localDay(0));
  task("p21d:"+t,"P21 po termínu "+t,localDay(-6));
  await page.setViewportSize({width:1280,height:844});
  const inside=async(l:Locator,name:string)=>{
    await expect(l,name).toBeVisible();
    const b=(await l.boundingBox())!;
    const vh=page.viewportSize()!.height;
    expect(b.y,name+" top").toBeGreaterThanOrEqual(0);
    expect(b.y+b.height,name+" bottom").toBeLessThanOrEqual(vh);
  };
  await page.goto(PLAN);
  const root=page.getByTestId("target-my-plan");
  await expect(root).toBeVisible();
  const mid="P21 řádek "+t+" 05";
  await rowOf(root,mid).first().scrollIntoViewIfNeeded();
  await rowOf(root,mid).first().hover();
  await openWhen(page,root,mid);
  const pop=page.getByTestId("target-when-popover");
  await expect(pop).toBeVisible();
  await expect(pop.getByTestId("target-when-lumi-apply")).toBeVisible({timeout:20_000});
  await inside(pop.getByTestId("target-when-lumi-apply"),"✦ Použít");
  await inside(pop.getByTestId("target-when-someday"),"Někdy");
  await inside(pop.getByTestId("target-when-remove"),"Odebrat Kdy");
  await inside(pop.getByRole("button",{name:"Zavřít"}),"Zavřít");
  // no hidden scrolling: the popover's content is not taller than its box
  expect(await pop.evaluate(el=>el.scrollHeight<=el.clientHeight+1)).toBe(true);
  await page.keyboard.press("Escape");
  await page.goto("/?view=Home");
  const section=page.getByTestId("target-home-attention");
  const item=section.getByTestId("target-home-attention-item").filter({hasText:"P21 po termínu "+t});
  await expect(item).toBeVisible();
  await item.getByRole("button",{name:"Odložit: P21 po termínu "+t}).click();
  const pop2=page.getByTestId("target-when-popover");
  await inside(pop2.getByTestId("target-when-deadline-stays"),"Termín zůstává");
  await expect(pop2.getByRole("button",{name:/Skrýt/i})).toHaveCount(0);
  await inside(pop2.getByRole("button",{name:"Zavřít"}),"Zavřít (Home)");
  expect(await pop2.evaluate(el=>el.scrollHeight<=el.clientHeight+1)).toBe(true);
  await expect(pop2.getByTestId("target-when-deadline-stays")).not.toContainText("..");
});

for(const width of [390,1280]){
  test(`P2-2/3/4 project dialog and Undo survive window focus revalidation; toast layout; list status follows commits at ${width}px`,async({page})=>{
    test.setTimeout(180_000);
    const t=stamp(),title="P2 projekt "+t+" "+width,pid="p2:"+t+width;
    withDb(db=>{
      db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)").run(pid,store!.seed.areaId,title);
      const ins=db.prepare("INSERT INTO tasks(id,project_id,title) VALUES (?,?,?)");
      for(const n of ["1","2"])ins.run(early("p2"+n+":"+t+width),pid,"P2 úkol "+n+" "+t+width);
    });
    const status=()=>one("SELECT status FROM projects WHERE id=?",pid)?.status;
    await page.setViewportSize({width,height:844});
    await page.goto("/?view=Projects&scope=personal");
    const list=page.getByTestId("target-scope-list");
    await expect(list).toBeVisible();
    const blurFocus=()=>page.evaluate(()=>{
      window.dispatchEvent(new Event("blur"));
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    // dialog survives focus revalidation
    await page.locator('[data-project-circle="'+pid+'"]').click();
    const dialog=page.getByTestId("target-project-dialog");
    await expect(dialog).toBeVisible();
    await blurFocus();await page.waitForTimeout(1500);await blurFocus();
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("target-project-complete-with-tasks").click();
    await expect.poll(status).toBe("completed");
    // the circle shows the commit at once (no stale open circle beside a "done" toast)
    await expect(page.locator('[data-project-circle="'+pid+'"]')).toHaveAttribute("aria-pressed","true");
    const toast=page.getByTestId("target-undo-toast");
    await expect(toast).toContainText("Projekt dokončen: "+title+". Dokončeny i 2 úkoly.");
    // toast layout: the Undo button is one line, >= 44px, the toast stays inside the viewport and off the bottom nav
    const undoBtn=toast.getByRole("button",{name:"Zpět"});
    await expect(undoBtn).toBeVisible();
    const bb=(await undoBtn.boundingBox())!;
    expect(bb.height).toBeGreaterThanOrEqual(44);
    expect(await undoBtn.evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);return r.getClientRects().length;})).toBe(1);
    const tb=(await toast.boundingBox())!;
    expect(tb.x).toBeGreaterThanOrEqual(0);expect(tb.x+tb.width).toBeLessThanOrEqual(width);
    expect(tb.y+tb.height).toBeLessThanOrEqual(844);
    // never over the bottom nav or the capture FAB (phone and desktop)
    for(const sel of [".mobileNav",".mobileCaptureButton",".desktopCaptureFab"]){
      const other=page.locator(sel).first();
      if(!await other.count()||!await other.isVisible())continue;
      const ob=(await other.boundingBox())!;
      const overlap=tb.x<ob.x+ob.width&&ob.x<tb.x+tb.width&&tb.y<ob.y+ob.height&&ob.y<tb.y+tb.height;
      expect(overlap,"toast overlaps "+sel).toBe(false);
    }
    await persistV2Evidence(test.info(),"undo-toast-"+width,{body:await page.screenshot({animations:"disabled"}),contentType:"image/png"});
    // the guarded Undo survives focus revalidation and still works
    await blurFocus();await page.waitForTimeout(1500);await blurFocus();
    await expect(toast).toBeVisible();
    await expect(page.locator('[data-project-circle="'+pid+'"]')).toHaveAttribute("aria-pressed","true");
    await undoBtn.click();
    await expect.poll(status).toBe("open");
    await expect(page.locator('[data-project-circle="'+pid+'"]')).toHaveAttribute("aria-pressed","false");
    // complete again (no open tasks left to confirm: tasks restored, so confirm), then auto-reopen from detail
    await page.locator('[data-project-circle="'+pid+'"]').click();
    await page.getByTestId("target-project-complete-with-tasks").click();
    await expect.poll(status).toBe("completed");
    await expect(page.locator('[data-project-circle="'+pid+'"]')).toHaveAttribute("aria-pressed","true");
    await list.locator('[data-detail-row="project:'+pid+'"]').click();
    const detail=page.getByTestId("target-detail");
    await expect(detail).toContainText(title);
    // save at once: the reopen notice comes from the server's create reply (#533), not from a status pre-read
    await detail.getByTestId("target-project-task-create-open").click();
    await detail.getByTestId("target-project-task-create-form").getByRole("textbox",{name:"Název"}).fill("P2 nový "+t);
    const save=detail.getByTestId("target-project-task-create-save");
    await expect(save).toBeEnabled({timeout:20_000});
    // Record the real create reply as it passes (the server still answers; nothing is mocked).
    const replies:unknown[]=[];
    await page.route("**/api/target-staging/project-tasks",async route=>{
      if(route.request().method()!=="POST")return route.fallback();
      const response=await route.fetch();
      replies.push(await response.json().catch(()=>null));
      await route.fulfill({response});
    });
    await save.click();
    await expect.poll(()=>replies.length).toBe(1);
    expect(replies[0]).toMatchObject({ok:true,projectReopened:true});
    await page.unroute("**/api/target-staging/project-tasks");
    await expect(detail.getByTestId("target-project-reopened-notice")).toBeVisible({timeout:20_000});
    expect(status()).toBe("open");
    // #533 P3: no completion toast (or its Undo) for the reopened project stays beside the reopen notice
    await expect(toast.filter({hasText:"Projekt dokončen: "+title})).toHaveCount(0,{timeout:20_000});
    await page.keyboard.press("Escape");
    await expect(list).toBeVisible();
    await expect(page.locator('[data-project-circle="'+pid+'"]')).toHaveAttribute("aria-pressed","false",{timeout:20_000});
  });
}

// Tester B (#533) P2-7/P2-8: the REAL server commits; only the response the browser sees is
// replaced by a 503 (the "commit happened, reply lost" case) or, for the first Undo, a 503 that never
// reached the server. Command bodies are recorded to prove the retries reuse the SAME commandId.
test(`P2-7/8 project write and Undo: uncertain outcome is honest, retries reuse the same command, never the opposite`,async({page})=>{
  test.setTimeout(150_000);
  const t=stamp(),title="P7 projekt "+t,pid="p7:"+t;
  withDb(db=>{
    db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)").run(pid,store!.seed.areaId,title);
    db.prepare("INSERT INTO tasks(id,project_id,title) VALUES (?,?,?)").run(early("p7t:"+t),pid,"P7 úkol "+t);
  });
  const status=()=>one("SELECT status FROM projects WHERE id=?",pid)?.status;
  const bodies:{commandId:string;status:string;undoOf?:unknown}[]=[];
  page.on("request",r=>{
    if(r.method()==="PATCH"&&new URL(r.url()).pathname==="/api/target-staging/project-status/command")
      bodies.push(JSON.parse(r.postData()??"{}"));
  });
  const URL_="**/api/target-staging/project-status/command";
  let mode:"lost-after-commit"|"fail-before"|"pass"="lost-after-commit";
  await page.route(URL_,async route=>{
    if(route.request().method()!=="PATCH"||mode==="pass")return route.fallback();
    if(mode==="lost-after-commit"){await route.fetch();mode="pass";}
    else mode="pass";
    await route.fulfill({status:503,headers:{"content-type":"application/json","cache-control":"no-store"},body:'{"error":"unavailable"}'});
  });
  await page.setViewportSize({width:1280,height:844});
  await page.goto("/?view=Projects&scope=personal");
  const circle=page.locator('[data-project-circle="'+pid+'"]');
  await expect(circle).toHaveAttribute("aria-pressed","false");
  await circle.click();
  await page.getByTestId("target-project-complete-with-tasks").click();
  // committed on the server, but the browser only knows the outcome is uncertain
  await expect.poll(status).toBe("completed");
  const error=page.getByTestId("target-project-error");
  await expect(error).toHaveAttribute("data-uncertain","true");
  await expect(error).toContainText("Výsledek ukládání není jistý");
  await expect(error).not.toContainText("nepodařilo uložit");
  const retry=page.getByTestId("target-project-retry");
  await expect(retry).toBeVisible();
  // #533 P3: while the command is held, the circle names what its click does (retry), not the opposite
  await expect(circle).toHaveAttribute("aria-label","Zopakovat dokončení projektu: "+title);
  // the next click on the (still open-looking) circle must NOT send a reopen: it retries the same command
  await circle.click();
  await expect(circle).toHaveAttribute("aria-pressed","true");
  expect(bodies).toHaveLength(2);
  expect(bodies[1].commandId).toBe(bodies[0].commandId);
  expect(bodies.every(b=>b.status==="completed")).toBe(true);
  expect(status()).toBe("completed");
  await expect(page.getByTestId("target-project-retry")).toHaveCount(0);
  const toast=page.getByTestId("target-undo-toast");
  await expect(toast).toContainText("Projekt dokončen: "+title+". Dokončen i 1 úkol.");
  // P2-8: the first Undo PATCH fails before reaching the server; the toast stays with a retry
  mode="fail-before";
  await toast.getByRole("button",{name:"Zpět"}).click();
  await expect(toast).toContainText("Výsledek vrácení není jistý");
  const again=toast.getByRole("button",{name:"Zkusit vrátit znovu"});
  await expect(again).toBeVisible();
  expect(status()).toBe("completed");
  // the persisted toast does not time out while the Undo is unconfirmed
  await page.waitForTimeout(10_000);
  await expect(again).toBeVisible();
  await again.click();
  await expect.poll(status).toBe("open");
  await expect(toast).toHaveCount(0);
  await expect(circle).toHaveAttribute("aria-pressed","false");
  expect(bodies).toHaveLength(4);
  expect(bodies[3].commandId).toBe(bodies[2].commandId);
  expect(bodies[2].undoOf).toBeTruthy();
  expect(one("SELECT status FROM tasks WHERE id=?",early("p7t:"+t))?.status).toBe("open");
  // P2-7 stale circle: another tab completes the project through the real API (this list is not
  // told); the next click refreshes, it never sends a reopen.
  await page.unroute(URL_);
  const otherTab=await page.evaluate(async id=>{
    const url="/api/target-staging/project-status/command";
    const p=await (await fetch(url+"?projectId="+encodeURIComponent(id),{headers:{accept:"application/json"}})).json();
    const r=await fetch(url,{method:"PATCH",headers:{accept:"application/json","content-type":"application/json",
      "x-lumi-target-protocol":"1"},body:JSON.stringify({commandId:crypto.randomUUID(),projectId:id,status:"completed",
      scope:"with_open_tasks",expectedRevision:p.expectedRevision,expectedOpenTasksDigest:p.openTasksDigest,
      writeAreaId:p.writeAreaId,restoreGeneration:p.restoreGeneration})});
    return r.status;
  },pid);
  expect(otherTab).toBe(200);
  expect(status()).toBe("completed");
  await expect(circle).toHaveAttribute("aria-pressed","false");
  const before=bodies.length;
  await circle.click();
  await expect(error).toContainText("Údaje se mezitím změnily");
  await expect(circle).toHaveAttribute("aria-pressed","true",{timeout:20_000});
  expect(bodies.length).toBe(before);
  expect(status()).toBe("completed");
});

// Tester B (#533) P2: Undo state is per project. A's Undo fails (503 before the server), the user
// dismisses its toast and completes B: A's unconfirmed Undo stays reachable on A's row with the SAME
// undo command, A's late result never wipes B's toast, and B's Undo is not blocked by A's.
for(const width of [390,1280]){
  test(`P2-10 an unconfirmed Undo of project A survives completing B and dismissing its toast; row layout at ${width}px`,async({page})=>{
    test.setTimeout(150_000);
    const t=stamp()+width,ta="P10 A "+t,tb="P10 B "+t,a="p10a:"+t,b="p10b:"+t;
    withDb(db=>{
      for(const [id,title] of [[a,ta],[b,tb]]){
        db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)").run(id,store!.seed.areaId,title);
        db.prepare("INSERT INTO tasks(id,project_id,title) VALUES (?,?,?)").run(early(id+"t"),id,title+" úkol");
      }
    });
    const status=(id:string)=>one("SELECT status FROM projects WHERE id=?",id)?.status;
    const taskStatus=(id:string)=>one("SELECT status FROM tasks WHERE id=?",early(id+"t"))?.status;
    const bodies:{commandId:string;projectId:string;status:string;undoOf?:unknown}[]=[];
    page.on("request",r=>{
      if(r.method()==="PATCH"&&new URL(r.url()).pathname==="/api/target-staging/project-status/command")
        bodies.push(JSON.parse(r.postData()??"{}"));
    });
    let failNext=false;
    await page.route("**/api/target-staging/project-status/command",async route=>{
      if(route.request().method()!=="PATCH"||!failNext)return route.fallback();
      failNext=false;
      await route.fulfill({status:503,headers:{"content-type":"application/json","cache-control":"no-store"},body:'{"error":"unavailable"}'});
    });
    await page.setViewportSize({width,height:844});
    await page.goto("/?view=Projects&scope=personal");
    const circleA=page.locator('[data-project-circle="'+a+'"]'),circleB=page.locator('[data-project-circle="'+b+'"]');
    const rowA=page.locator("li.targetScopeRow").filter({has:circleA});
    await expect(circleA).toHaveAttribute("aria-pressed","false");
    await circleA.click();
    await page.getByTestId("target-project-complete-with-tasks").click();
    await expect.poll(()=>status(a)).toBe("completed");
    const toast=page.getByTestId("target-undo-toast");
    await expect(toast).toContainText("Projekt dokončen: "+ta);
    failNext=true;
    await toast.getByRole("button",{name:"Zpět"}).click();
    await expect(toast).toContainText("Výsledek vrácení není jistý");
    const undoBody=bodies.at(-1)!;
    expect(undoBody.undoOf).toBeTruthy();
    expect(undoBody.projectId).toBe(a);
    expect(status(a)).toBe("completed");
    // the retry also lives on A's row, and A's circle says that its click retries the same Undo
    await expect(rowA.getByTestId("target-project-error")).toContainText("Výsledek vrácení není jistý");
    await expect(rowA.getByTestId("target-project-retry")).toHaveText("Zkusit vrátit znovu");
    // its accessible name names the project; the visible text stays short
    await expect(rowA.getByTestId("target-project-retry")).toHaveAccessibleName("Zkusit vrátit znovu: "+ta);
    await expect(rowA.getByRole("button",{name:"Zkusit vrátit znovu: "+ta})).toBeVisible();
    await expect(circleA).toHaveAttribute("aria-label","Zopakovat vrácení dokončení projektu: "+ta);
    await heldToastLayout(page,toast,width);
    await persistV2Evidence(test.info(),"held-undo-toast-"+width,{body:await page.screenshot({animations:"disabled"}),contentType:"image/png"});
    await projectFeedbackLayout(page,rowA,width);
    await persistV2Evidence(test.info(),"project-row-retry-"+width,{body:await rowA.screenshot({animations:"disabled"}),contentType:"image/png"});
    // P3: the persistent retry toast can be dismissed; the retry path stays on the row
    await toast.getByTestId("target-undo-toast-close").click();
    await expect(toast).toHaveCount(0);
    await expect(rowA.getByTestId("target-project-retry")).toBeVisible();
    // after Zavřít nothing covers the row retry: it receives the pointer at its centre
    await rowA.getByTestId("target-project-retry").click({trial:true});
    // complete B: B's toast takes the slot, A keeps its retry
    await circleB.click();
    await page.getByTestId("target-project-complete-with-tasks").click();
    await expect.poll(()=>status(b)).toBe("completed");
    await expect(toast).toContainText("Projekt dokončen: "+tb);
    await expect(rowA.getByTestId("target-project-retry")).toBeVisible();
    // retry A from its row: the SAME undo command commits, A and its task are restored, B's toast stays
    const before=bodies.length;
    await rowA.getByTestId("target-project-retry").click();
    await expect.poll(()=>status(a)).toBe("open");
    expect(taskStatus(a)).toBe("open");
    expect(bodies.length).toBe(before+1);
    expect(bodies.at(-1)!.commandId).toBe(undoBody.commandId);
    await expect(circleA).toHaveAttribute("aria-pressed","false");
    await expect(rowA.getByTestId("target-project-retry")).toHaveCount(0);
    await expect(circleA).toHaveAttribute("aria-label","Dokončit projekt: "+ta);
    await expect(toast).toContainText("Projekt dokončen: "+tb);
    // B's Undo still works
    await toast.getByRole("button",{name:"Zpět"}).click();
    await expect.poll(()=>status(b)).toBe("open");
    expect(taskStatus(b)).toBe("open");
    await expect(toast).toHaveCount(0);
  });
}

// #533 P3: a project reopened by adding a task in its detail withdraws ITS completion toast and held
// Undo (they would contradict the reopen notice); another project's held Undo stays untouched.
test(`P3 reopening a completed project from detail withdraws its completion toast and Undo, not another project's`,async({page})=>{
  test.setTimeout(150_000);
  const t=stamp(),tx="P3 X "+t,ty="P3 Y "+t,x="p3x:"+t,y="p3y:"+t;
  withDb(db=>{
    for(const [id,title] of [[x,tx],[y,ty]]){
      db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)").run(id,store!.seed.areaId,title);
      db.prepare("INSERT INTO tasks(id,project_id,title) VALUES (?,?,?)").run(early(id+"t"),id,title+" úkol");
    }
  });
  const status=(id:string)=>one("SELECT status FROM projects WHERE id=?",id)?.status;
  let failNext=false;
  await page.route("**/api/target-staging/project-status/command",async route=>{
    if(route.request().method()!=="PATCH"||!failNext)return route.fallback();
    failNext=false;
    await route.fulfill({status:503,headers:{"content-type":"application/json","cache-control":"no-store"},body:'{"error":"unavailable"}'});
  });
  await page.setViewportSize({width:1280,height:844});
  await page.goto("/?view=Projects&scope=personal");
  const list=page.getByTestId("target-scope-list");
  const circleX=page.locator('[data-project-circle="'+x+'"]'),circleY=page.locator('[data-project-circle="'+y+'"]');
  const rowX=page.locator("li.targetScopeRow").filter({has:circleX}),rowY=page.locator("li.targetScopeRow").filter({has:circleY});
  const toast=page.getByTestId("target-undo-toast");
  // Y: completed, its Undo unconfirmed (503 before the server) -> held on Y's row
  // X: completed, its Undo unconfirmed too -> X owns the persistent toast
  for(const [circle,id,title] of [[circleY,y,ty],[circleX,x,tx]] as const){
    await expect(circle).toHaveAttribute("aria-pressed","false");
    await circle.click();
    await page.getByTestId("target-project-complete-with-tasks").click();
    await expect.poll(()=>status(id)).toBe("completed");
    await expect(toast).toContainText("Projekt dokončen: "+title);
    failNext=true;
    await toast.getByRole("button",{name:"Zpět"}).click();
    await expect(toast).toContainText("Výsledek vrácení není jistý");
    expect(status(id)).toBe("completed");
  }
  await expect(rowX.getByTestId("target-project-retry")).toBeVisible();
  await expect(rowY.getByTestId("target-project-retry")).toBeVisible();
  // open X's detail (the list and X's held toast stay) and add a task: the server reopens X
  await list.locator('[data-detail-row="project:'+x+'"]').click();
  const detail=page.getByTestId("target-detail");
  await expect(detail).toContainText(tx);
  await expect(toast).toContainText("Výsledek vrácení není jistý");
  await detail.getByTestId("target-project-task-create-open").click();
  await detail.getByTestId("target-project-task-create-form").getByRole("textbox",{name:"Název"}).fill("P3 nový "+t);
  const save=detail.getByTestId("target-project-task-create-save");
  await expect(save).toBeEnabled({timeout:20_000});
  await save.click();
  await expect(detail.getByTestId("target-project-reopened-notice")).toBeVisible({timeout:20_000});
  expect(status(x)).toBe("open");
  // X's completion toast and its Undo/retry are withdrawn; Y's held Undo is untouched
  await expect(toast).toHaveCount(0,{timeout:20_000});
  await expect(rowX.getByTestId("target-project-retry")).toHaveCount(0);
  await expect(circleX).toHaveAttribute("aria-pressed","false");
  await expect(circleX).toHaveAttribute("aria-label","Dokončit projekt: "+tx);
  await expect(rowY.getByTestId("target-project-retry")).toBeVisible();
  await expect(rowY.getByTestId("target-project-retry")).toHaveText("Zkusit vrátit znovu");
  await expect(rowY.getByTestId("target-project-retry")).toHaveAccessibleName("Zkusit vrátit znovu: "+ty);
  // Y's held Undo still restores Y
  await rowY.getByTestId("target-project-retry").click();
  await expect.poll(()=>status(y)).toBe("open");
  await expect(rowY.getByTestId("target-project-retry")).toHaveCount(0);
  expect(status(x)).toBe("open");
});

test.describe("D2 phone gesture (touch device emulation)",()=>{
  test.use({hasTouch:true});
  test("D2 phone: swipe right opens the popover, vertical scroll and edge starts do not, a button path exists at 390px",async({page})=>{
    const width=390,t=stamp(),title="D2 tah "+t;
    task("d2s:"+t,title);
    const net=writes(page);
    const root=await plan_(page,width);
    const row=rowOf(root,title);
    await expect(row).toBeVisible({timeout:30_000});
    // An edge swipe that the app (correctly) ignores would otherwise fall through to
    // Chromium's overscroll history navigation and leave the page for about:blank,
    // which made the edge assertion below vacuous or flaky. Disable only that browser
    // gesture so the test observes the app's own handling; the URL is asserted too.
    await page.addStyleTag({content:"html,body{overscroll-behavior-x:none}"});
    const planUrl=page.url();
    // The page scrolls during the vertical swipe, so the row position is re-measured for every gesture.
    const point=async():Promise<[number,number]>=>{
      await row.evaluate(el=>el.scrollIntoView({block:"center"})); // clear of the fixed bottom navigation
      const box=(await row.boundingBox())!;
      return [box.x+Math.min(120,box.width/2),box.y+box.height/2];
    };
    let [x,y]=await point();
    await touchSwipe(page,[x,y],[x+6,Math.max(5,y-140)]); // vertical intent never opens it
    await expect(page.getByTestId("target-when-popover")).toHaveCount(0);
    [x,y]=await point();
    await touchSwipe(page,[8,y],[200,y]); // started at the screen edge: ignored
    await expect(page).toHaveURL(planUrl);
    await expect(row).toBeVisible();
    await expect(page.getByTestId("target-when-popover")).toHaveCount(0);
    [x,y]=await point();
    await touchSwipe(page,[x,y],[x+130,y+4]); // deliberate rightward swipe
    await expect(page.getByTestId("target-when-popover")).toBeVisible();
    expect(net.all().filter(p=>p.includes("personal-when")||p.includes("/status"))).toHaveLength(0); // a swipe never writes or completes
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("target-when-popover")).toHaveCount(0);
    // the gesture is never the only way: the labelled button opens the same popover
    const sheet=await openWhen(page,row,title);
    const handle=sheet.getByTestId("target-when-handle");
    await expect(handle).toBeVisible();
    await expect(handle).toHaveAttribute("aria-hidden","true");
    const grip=async():Promise<[number,number]>=>{
      const b=(await handle.boundingBox())!;return [b.x+b.width/2,b.y+b.height/2];
    };
    let [gx,gy]=await grip();
    await touchSwipe(page,[gx,gy],[gx+90,gy+4]);
    await expect(sheet).toBeVisible();
    [gx,gy]=await grip();
    await touchSwipe(page,[gx,gy],[gx+3,gy+25]);
    await expect(sheet).toBeVisible();
    const grid=(await sheet.getByTestId("target-when-grid").boundingBox())!;
    await touchSwipe(page,[grid.x+grid.width/2,grid.y+40],[grid.x+grid.width/2,grid.y+145]);
    await expect(sheet).toBeVisible();
    await handle.scrollIntoViewIfNeeded();
    [gx,gy]=await grip();
    await touchSwipe(page,[gx,gy],[gx+4,gy+105]);
    await expect(sheet).toHaveCount(0);
    expect(net.all().filter(p=>p.includes("personal-when")||p.includes("/status"))).toHaveLength(0);
  });
});

for(const width of [390,1280]){
  for(const theme of ["night","light"] as const){
    test(`popover, trigger and project circle pixel contrast and screenshots at ${width}px in ${theme}`,async({page,baseURL},testInfo:TestInfo)=>{
      test.setTimeout(300_000);
      const t=stamp(),title="D6 vzhled "+theme+" "+t+" "+width,id="d6:"+t+width;
      task(id,title,localDay(10),localDay(1));
      withDb(db=>db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)").run("d6p:"+t+width,store!.seed.areaId,"D6 projekt "+theme+" "+t+" "+width));
      await page.setViewportSize({width,height:844});
      await page.addInitScript(({mode,origin})=>{if(location.origin===origin)localStorage.setItem("ai-executive-theme",mode);},
        {mode:theme,origin:new URL(baseURL!).origin});
      await page.goto(PLAN);
      const root=page.getByTestId("target-my-plan");
      await expect(root).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme",theme);
      const row=rowOf(root,title);
      const trigger=row.getByRole("button",{name:"Naplánovat: "+title,exact:true});
      await trigger.focus();
      const measure=async(subject:string,el:Locator,minimum:number,kind:Parameters<typeof renderedContrast>[3]="text")=>{
        await expect(el.first(),subject).toBeVisible();
        const witness=await renderedContrast(page,el.first(),minimum,kind,testInfo,subject);
        expect(witness.minimum,subject+" contrast").toBeGreaterThanOrEqual(minimum);
      };
      await measure("trigger focus contour",trigger,3,"focus");
      await trigger.click();
      const pop=page.getByTestId("target-when-popover");
      await expect(pop).toBeVisible();
      await expect(pop.getByTestId("target-when-lumi-reason")).toBeVisible({timeout:20_000});
          await page.mouse.move(2,2); // keep the pointer off the grid so no :hover state is painted
      // Every weight the popover paints must be loaded before the four pixel layers are captured.
      await page.evaluate(async()=>{await Promise.all(["400 16px Figtree","600 15px Figtree","700 16px Figtree"].map(f=>document.fonts.load(f,"0123456789 Někdy")));await document.fonts.ready;});
      await measure("popover month",pop.locator(".targetWhenMonth"),4.5);
      await measure("popover weekday",pop.locator(".targetWhenWeekdays span").first(),4.5);
      await measure("popover day number",await revealWhenDay(pop,localDay(4)),4.5);
      const afterDue=await revealWhenDay(pop,localDay(11));
      await expect(afterDue).toHaveAttribute("aria-label",/po termínu/i);
      await expect(afterDue).toHaveCSS("border-top-style","solid");
      await expect(afterDue.locator(".targetWhenGlyphs")).not.toContainText("!");
      await expect(pop.locator(".targetWhenLegend")).toContainText("Po termínu");
      await measure("popover day after deadline",afterDue,4.5);
      await revealWhenDay(pop,localDay(1));
      await measure("popover selected day",pop.locator('[data-selected="true"]'),4.5);
      // The exact suggestion is printed by the real provider; find its enabled marked day by month.
      let lumi=pop.locator('[data-lumi="true"]:not([data-other-month="true"])');
      if(await lumi.count()===0){
        await revealWhenDay(pop,localDay(0));
        for(let i=0;i<4&&await lumi.count()===0;i++)await pop.getByTestId("target-when-next").click();
      }
      await measure("popover Lumi day",lumi,4.5);
      await measure("popover Lumi reason",pop.getByTestId("target-when-lumi-reason"),4.5);
      await measure("popover navigation",pop.getByTestId("target-when-next"),4.5);
      await measure("popover navigation contour",pop.getByTestId("target-when-next"),3,"border");
      await measure("popover Someday",pop.getByTestId("target-when-someday"),4.5);
      const dayCell=pop.locator('[data-day="'+localDay(5)+'"]');
      // real keyboard focus (arrow keys from the grid), so :focus-visible applies
      await (await revealWhenDay(pop,localDay(4))).focus();
      await page.keyboard.press("ArrowRight");
      await expect(dayCell).toBeFocused();
      await measure("popover day focus contour",dayCell,3,"focus");
      await persistV2Evidence(testInfo,"when-popover-"+theme+"-"+width,{body:await page.screenshot({animations:"disabled"}),contentType:"image/png"});
      await page.keyboard.press("Escape");
      // project circle (project = circle) in both open and completed states
      await page.goto("/?view=Projects&scope=personal");
      const circle=page.getByRole("button",{name:"Dokončit projekt: D6 projekt "+theme+" "+t+" "+width});
      await expect(circle).toBeVisible();
      await circle.focus();
      await measure("project circle focus contour",circle,3,"focus");
      await circle.click();
      await expect(page.getByRole("button",{name:"Znovu otevřít projekt: D6 projekt "+theme+" "+t+" "+width})).toBeVisible();
      await persistV2Evidence(testInfo,"project-circle-"+theme+"-"+width,{body:await page.screenshot({animations:"disabled"}),contentType:"image/png"});
    });
  }
}

// #533 Tester A P2: the When popover opened from the task DETAIL owns the keyboard: Esc closes only
// the popover and returns focus to "Naplánovat"; Tab and Shift+Tab cycle inside the popover.
for(const width of [390,1280]){
  test(`P2-5 When popover inside task detail: Esc closes only the popover, focus returns, Tab stays inside at ${width}px`,async({page})=>{
    test.setTimeout(120_000);
    const t=stamp(),title="P25 detail "+t+" "+width,id="p25:"+t+width;
    task(id,title,null,localDay(0));
    const root=await plan_(page,width);
    const row=root.locator('[data-detail-row="task:'+early(id)+'"]');
    await expect(row).toBeVisible();
    await row.click();
    const detail=page.getByTestId("target-detail");
    await expect(detail).toContainText(title);
    const trigger=detail.getByTestId("target-detail-edit-schedule");
    await expect(trigger).toBeVisible({timeout:20_000});
    await trigger.click();
    const pop=page.getByTestId("target-when-popover");
    await expect(pop).toBeVisible();
    // focus moves into the popover and is not pulled back into the panel
    await expect.poll(()=>pop.evaluate(el=>el.contains(document.activeElement))).toBe(true);
    for(const key of ["Tab","Tab","Tab","Tab","Tab","Tab","Tab","Tab","Shift+Tab","Shift+Tab","Shift+Tab"]){
      await page.keyboard.press(key);
      await expect(pop).toBeVisible();
      expect(await pop.evaluate(el=>el.contains(document.activeElement)),"focus after "+key).toBe(true);
    }
    // Shift+Tab from the first control wraps to the last one, still inside
    await pop.locator("button:not([disabled])").first().focus();
    await page.keyboard.press("Shift+Tab");
    expect(await pop.evaluate(el=>el.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(pop).toHaveCount(0);
    await expect(detail).toBeVisible();
    await expect(trigger).toBeFocused();
    // a second Esc (popover closed) closes the detail as before
    await page.keyboard.press("Escape");
    await expect(detail).toHaveCount(0);
  });
}
