/** #532: the #529 quick actions on the remaining personal-v1 screens (Home lists and attention cards,
 * Upcoming, tasks of a project detail) through the REAL isolated stack (browser -> Next routes -> real
 * SQLite), at 390 and 1280 px, Night and Light. No mocking except the explicit uncertain-outcome test,
 * which only drops responses (the real server still commits). Writes are counted by a request listener. */
import {test,expect} from "./fixtures";
import type {Locator,Page,TestInfo} from "@playwright/test";
import {DatabaseSync} from "node:sqlite";
import {realpathSync} from "node:fs";
import path from "node:path";
import {renderedContrast,persistV2Evidence} from "./v2-rendered-contrast";
import {clickWhenDay,localDay,monthGrid,openWhen,revealWhenDay,removeWhen as removeWhenOf} from "./target-when-helpers";
import {ensureSpecArea,closeSpecArea} from "./target-spec-isolation";

test.skip(process.env.LUMI_TARGET_PERSONAL_ACCEPTANCE_E2E!=="true",
  "requires the isolated real target SQLite and authenticated owner profile");
test.use({deviceScaleFactor:3});

type Store={directory:string;ownerUserId:string;restoreGeneration:string;seed:{areaId:string;
  revokeProjects:Record<string,{areaId:string;adminId:string;projectId:string;projectTitle:string}>}};
const store=JSON.parse(process.env.LUMI_E2E_TARGET_STORE||"null") as Store|null;
const specArea="area:e2e:spec:quick-actions-532";
const withDb=<T>(fn:(db:DatabaseSync)=>T):T=>{
  if(!store||!process.env.LUMI_E2E_RUN_DIR||store.ownerUserId!=="e2e-owner"||
    realpathSync(store.directory)!==path.join(realpathSync(process.env.LUMI_E2E_RUN_DIR),"target-store"))
    throw Error("isolated synthetic store required");
  const db=new DatabaseSync(path.join(store.directory,"lumi-target.sqlite"));
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000");
  try{return fn(db);}finally{db.close();}
};
let testPrefix="";
const id=(raw:string)=>testPrefix+raw;
const task=(raw:string,title:string,due:string|null=null,plan:string|null=null,projectId:string|null=null)=>withDb(db=>{
  if(projectId)db.prepare("INSERT INTO tasks(id,project_id,title,due_on) VALUES (?,?,?,?)").run(id(raw),projectId,title,due);
  else db.prepare("INSERT INTO tasks(id,area_id,title,due_on) VALUES (?,?,?,?)").run(id(raw),specArea,title,due);
  if(plan)db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES (?,?,?)").run(store!.ownerUserId,id(raw),plan);
});
const one=(sql:string,...a:string[])=>withDb(db=>db.prepare(sql).get(...a) as Record<string,unknown>|undefined);
const status=(raw:string)=>one("SELECT status FROM tasks WHERE id=?",id(raw))?.status;
const plan=(raw:string)=>one("SELECT when_on AS d FROM personal_task_plans WHERE task_id=? AND user_id=?",id(raw),store!.ownerUserId)?.d??null;
const someday=(raw:string)=>one("SELECT 1 AS x FROM personal_task_someday WHERE task_id=?",id(raw))!==undefined;
const due=(raw:string)=>one("SELECT due_on AS d FROM tasks WHERE id=?",id(raw))?.d??null;
const stamp=()=>Math.random().toString(36).slice(2,8);

test.beforeAll(()=>{
  withDb(()=>ensureSpecArea(store!,specArea,"Spec #532"));
});
test.afterAll(()=>{if(store)withDb(()=>closeSpecArea(store,specArea));});

// Every test owns only its own rows.
test.beforeEach(({},info)=>{
  const name=info.title.match(/^Q\d+[a-z]?/i)?.[0].toLowerCase()??"case";
  testPrefix=`0-q-${name}-${stamp()}-`;
});
test.afterEach(()=>{
  if(!store||!testPrefix)return;
  withDb(db=>db.prepare("UPDATE tasks SET status='completed',completed_at_ms=COALESCE(completed_at_ms,1),assignee_user_id=NULL WHERE substr(id,1,?)=?")
    .run(testPrefix.length,testPrefix));
});

function writes(page:Page){
  const seen:{path:string;body:Record<string,unknown>}[]=[];
  page.on("request",r=>{
    const p=new URL(r.url()).pathname;
    if(r.method()==="PATCH"&&p.startsWith("/api/target-staging/"))
      seen.push({path:p,body:JSON.parse(r.postData()??"{}") as Record<string,unknown>});
  });
  return {all:()=>seen,count:(suffix:string)=>seen.filter(s=>s.path.endsWith(suffix)).length,
    bodies:(suffix:string)=>seen.filter(s=>s.path.endsWith(suffix)).map(s=>s.body)};
}
const STATUS="/task-temporal/status",WHEN="/personal-when/command";
const rowOf=(scope:Locator,title:string)=>scope.locator("li").filter({hasText:title});
const square=(scope:Locator,title:string)=>scope.getByRole("button",{name:"Dokončit úkol: "+title,exact:true});
async function home(page:Page,width:number){
  await page.setViewportSize({width,height:844});
  await page.goto("/?view=Home&scope=personal");
  const lists=page.getByTestId("target-home");
  await expect(lists).toBeVisible({timeout:30_000});
  return lists;
}
async function upcoming(page:Page,width:number){
  await page.setViewportSize({width,height:844});
  await page.goto("/?view=Upcoming&scope=personal");
  const list=page.getByTestId("target-upcoming");
  await expect(list).toBeVisible({timeout:30_000});
  return list;
}
async function projectDetail(page:Page,width:number,projectId:string,scope="personal"){
  await page.setViewportSize({width,height:844});
  await page.goto("/?view=Projects&scope="+scope);
  const list=page.getByTestId("target-scope-list");
  await expect(list).toBeVisible({timeout:30_000});
  await list.locator('[data-detail-row="project:'+projectId+'"]').click();
  const detail=page.getByTestId("target-detail");
  await expect(detail).toBeVisible();
  await expect(detail.locator(".targetDetailTasks")).toBeVisible({timeout:20_000});
  return detail;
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
const blurFocus=(page:Page)=>page.evaluate(()=>{
  window.dispatchEvent(new Event("blur"));
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
});
/** Real keyboard modality, so :focus-visible paints the contour. */
async function keyboardFocus(page:Page,el:Locator){
  await el.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(el).toBeFocused();
}
async function minTarget(el:Locator){
  const box=(await el.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44);expect(box.height).toBeGreaterThanOrEqual(44);
}

for(const width of [390,1280]){
  test(`Q1 Home lists: one tap = one status PATCH, the row lingers, Undo restores; Enter and Space at ${width}px`,async({page})=>{
    test.setTimeout(150_000);
    const t=stamp()+width,a="Q1 klik "+t,b="Q1 Enter "+t,c="Q1 mezerník "+t;
    task("q1a:"+t,a,null,localDay(0));task("q1b:"+t,b,null,localDay(0));task("q1c:"+t,c,null,localDay(-1));
    const net=writes(page);
    const lists=await home(page,width);
    const sq=square(lists,a);
    await expect(sq).toBeVisible();
    await minTarget(sq);
    await sq.click(); // the single user action
    const toast=page.getByTestId("target-undo-toast");
    await expect(toast).toContainText("Úkol dokončen: "+a+".");
    expect(net.count(STATUS)).toBe(1);
    await expect.poll(()=>status("q1a:"+t),{timeout:30_000}).toBe("completed");
    // D1: the row stays briefly as a non-actionable check, then leaves
    const lingering=lists.locator('li[data-lingering="true"]').filter({hasText:a});
    await expect(lingering).toBeVisible();
    await expect(lingering.getByRole("img",{name:"Dokončeno: "+a})).toBeVisible();
    await expect(square(lists,a)).toHaveCount(0);
    // the re-read after the write keeps the list (and the lingering row) on screen, never a blank loading
    for(let i=0;i<16;i++){
      await expect(page.getByTestId("target-overview-loading")).toHaveCount(0,{timeout:250});
      await expect(lingering).toBeVisible({timeout:250});
      await page.waitForTimeout(250);
    }
    expect(net.count(STATUS)).toBe(1);
    await toast.getByRole("button",{name:"Zpět"}).click();
    await expect.poll(()=>status("q1a:"+t),{timeout:30_000}).toBe("open");
    expect(net.count(STATUS)).toBe(2);
    await expect(toast).toContainText("Úkol znovu otevřen: "+a+".");
    await expect(square(lists,a)).toBeVisible();
    // keyboard: Enter and Space on the square, exactly one write each
    await square(lists,b).focus();
    await page.keyboard.press("Enter");
    await expect.poll(()=>status("q1b:"+t),{timeout:30_000}).toBe("completed");
    expect(net.count(STATUS)).toBe(3);
    // focus stays on the completed row (its check), it is not dropped to the page
    await expect(lists.getByRole("img",{name:"Dokončeno: "+b})).toBeFocused({timeout:20_000});
    await expect(square(lists,c)).toBeVisible();
    await square(lists,c).focus();
    await page.keyboard.press("Space");
    await expect.poll(()=>status("q1c:"+t),{timeout:30_000}).toBe("completed");
    await expect(lists.getByRole("img",{name:"Dokončeno: "+c})).toBeFocused({timeout:20_000});
    expect(net.count(STATUS)).toBe(4);
    // the deadline is never touched by completion
    expect(due("q1a:"+t)).toBeNull();
    // after the linger the completed rows leave the list
    await expect(rowOf(lists,b)).toHaveCount(0,{timeout:20_000});
    expect(await lists.evaluate(el=>el.contains(document.activeElement))).toBe(true);
    expect(await page.evaluate(()=>document.activeElement===document.body)).toBe(false);
  });

  test(`Q2 Home attention card: one-tap square with Undo; Odložit stays at ${width}px`,async({page})=>{
    test.setTimeout(150_000);
    const t=stamp()+width,title="Q2 pozornost "+t,other="Q2 odložit "+t;
    task("q2:"+t,title,null,localDay(-3));task("q2o:"+t,other,null,localDay(-3));
    const net=writes(page);
    await home(page,width);
    const section=page.getByTestId("target-home-attention");
    await expect(section).toBeVisible();
    const card=section.getByTestId("target-home-attention-item").filter({hasText:title});
    await expect(card).toBeVisible();
    // D4 is unchanged: the card still offers Odložit and Skrýt
    await expect(card.getByRole("button",{name:"Odložit: "+title})).toBeVisible();
    const homeList=page.getByTestId("target-home");
    await expect(square(homeList,title)).toBeVisible(); // the same task is also a row of the list below
    const sq=square(card,title);
    await minTarget(sq);
    await sq.click();
    await expect.poll(()=>status("q2:"+t),{timeout:30_000}).toBe("completed");
    expect(net.count(STATUS)).toBe(1);
    // the card lingers as a check (no actions), the same task in the list below too (one controller)
    await expect(card).toHaveAttribute("data-lingering","true");
    await expect(card.getByRole("button",{name:"Odložit: "+title})).toHaveCount(0);
    // one controller: the same task in the Home list below is not completable twice
    await expect(homeList.getByRole("img",{name:"Dokončeno: "+title})).toBeVisible();
    await expect(square(homeList,title)).toHaveCount(0);
    await page.getByTestId("target-undo-toast").getByRole("button",{name:"Zpět"}).click();
    await expect.poll(()=>status("q2:"+t),{timeout:30_000}).toBe("open");
    expect(net.count(STATUS)).toBe(2);
    await expect(section.getByTestId("target-home-attention-item").filter({hasText:title})).toBeVisible({timeout:20_000});
    // Odložit on another card still moves only When (D4)
    const otherCard=section.getByTestId("target-home-attention-item").filter({hasText:other});
    await otherCard.getByRole("button",{name:"Odložit: "+other}).click();
    await clickWhenDay(page.getByTestId("target-when-popover"),localDay(2));
    await expect.poll(()=>plan("q2o:"+t),{timeout:30_000}).toBe(localDay(2));
    expect(net.count(STATUS)).toBe(2);
    expect(status("q2o:"+t)).toBe("open");
  });

  test(`#534B deadline attention dialog screenshot at ${width}px`,async({page},testInfo)=>{
    test.setTimeout(120_000);
    const t=stamp(),title="Termín pozornost "+t;
    const raw="deadline:"+t;
    task(raw,title,localDay(-1));
    await home(page,width);
    const card=page.getByTestId("target-home-attention-item").filter({hasText:title});
    await expect(card).toBeVisible();
    await card.getByRole("button",{name:"Odložit: "+title}).click();
    const pop=page.getByTestId("target-when-popover");
    await expect(pop).toBeVisible();
    await expect(pop.getByRole("button",{name:/Skrýt/i})).toHaveCount(0);
    await testInfo.attach(`deadline-dialog-${width}.png`,{body:await page.screenshot({animations:"disabled"}),contentType:"image/png"});
    await clickWhenDay(pop,localDay(1));
    await page.getByTestId("target-when-overdue-confirm").click();
    await expect.poll(()=>plan(raw),{timeout:30_000}).toBe(localDay(1));
    await expect(pop).toHaveCount(0);
    await expect(card.getByRole("button",{name:"Skrýt",exact:true})).toBeVisible();
  });

  test(`Q3 Upcoming: square + Undo, When popover with two actions, Esc, deadline step, Someday and Remove When at ${width}px`,async({page})=>{
    test.setTimeout(180_000);
    const t=stamp()+width,a="Q3 hotovo "+t,b="Q3 kdy "+t,deadline=localDay(5);
    task("q3a:"+t,a,null,localDay(2));task("q3b:"+t,b,deadline,localDay(2));
    const net=writes(page);
    const list=await upcoming(page,width);
    await square(list,a).click();
    await expect.poll(()=>status("q3a:"+t),{timeout:30_000}).toBe("completed");
    expect(net.count(STATUS)).toBe(1);
    await page.getByTestId("target-undo-toast").getByRole("button",{name:"Zpět"}).click();
    await expect.poll(()=>status("q3a:"+t),{timeout:30_000}).toBe("open");
    expect(net.count(STATUS)).toBe(2);
    // When trigger: hidden until hover or keyboard focus, 44px, two actions
    const row=rowOf(list,b);
    const trigger=row.getByRole("button",{name:"Naplánovat: "+b,exact:true});
    await expect(trigger).toBeAttached();
    await page.mouse.move(0,0);
    if(width===1280){
      expect(await trigger.evaluate(el=>getComputedStyle(el).opacity)).toBe("0");
      await row.hover();await expect.poll(()=>trigger.evaluate(el=>getComputedStyle(el).opacity)).toBe("1");
      await page.mouse.move(0,0);
    }
    await trigger.focus();
    expect(await trigger.evaluate(el=>getComputedStyle(el).opacity)).toBe("1");
    await minTarget(trigger);
    await trigger.click();
    const pop=page.getByTestId("target-when-popover");
    await expect(pop).toBeVisible();
    await expect(pop.locator(".targetWhenDay")).toHaveCount(monthGrid(localDay(2)).count);
    await expect(await revealWhenDay(pop,deadline)).toHaveAttribute("aria-label",/Termín/);
    // revalidation (window focus) keeps the open popover (state lives in the list container)
    await blurFocus(page);await page.waitForTimeout(1500);await blurFocus(page);
    await expect(pop).toBeVisible();
    // Tab stays inside, Esc closes and returns focus to the trigger
    for(let i=0;i<6;i++){await page.keyboard.press("Tab");expect(await pop.evaluate(el=>el.contains(document.activeElement))).toBe(true);}
    await page.keyboard.press("Escape");
    await expect(pop).toHaveCount(0);
    await expect(trigger).toBeFocused();
    // two actions: open + day
    await trigger.click();
    await clickWhenDay(page.getByTestId("target-when-popover"),localDay(3));
    await expect.poll(()=>plan("q3b:"+t),{timeout:30_000}).toBe(localDay(3));
    expect(net.count(WHEN)).toBe(1);
    await expect(page.getByTestId("target-undo-toast")).toContainText("Naplánováno na");
    // Undo of the When change restores the previous day
    await page.getByTestId("target-undo-toast").getByRole("button",{name:"Zpět"}).click();
    await expect.poll(()=>plan("q3b:"+t),{timeout:30_000}).toBe(localDay(2));
    expect(net.count(WHEN)).toBe(2);
    // a day after the deadline needs the confirmation step; Zrušit writes nothing
    let p=await openWhen(page,rowOf(list,b),b);
    await clickWhenDay(p,localDay(7));
    await expect(page.getByTestId("target-when-overdue")).toContainText("Po termínu");
    await page.getByTestId("target-when-overdue").getByRole("button",{name:"Zrušit"}).click();
    await expect(page.getByTestId("target-when-overdue")).toHaveCount(0);
    await expect(p).toBeVisible(); // cancel closes only the confirmation, not the When dialog
    expect(net.count(WHEN)).toBe(2);
    await clickWhenDay(p,localDay(7));
    await page.getByTestId("target-when-overdue-confirm").click();
    await expect.poll(()=>plan("q3b:"+t),{timeout:30_000}).toBe(localDay(7));
    expect(net.count(WHEN)).toBe(3);
    expect(due("q3b:"+t)).toBe(deadline); // the deadline never changes
    // Remove When (offered because a day exists); the row stays by its deadline
    p=await openWhen(page,rowOf(list,b),b);
    await p.getByTestId("target-when-remove").click();
    await expect(p).toHaveCount(0); // selecting Remove closes the old dialog
    await expect.poll(()=>plan("q3b:"+t)).toBeNull();
    expect(net.count(WHEN)).toBe(4);
    // The row is listed under the earlier of its two dates, so it stands at its deadline before and after. Only
    // its When window tells that the re-read has come (one opened on the old row keeps the old day, see #534B below).
    // Someday is independent of the deadline and leaves Upcoming; Undo brings the task back
    await expect(async()=>{
      p=await openWhen(page,rowOf(list,b),b);
      try{await expect(p.getByTestId("target-when-remove")).toHaveCount(0,{timeout:500});} // neither When nor Someday now
      catch(error){await page.keyboard.press("Escape");await expect(p).toHaveCount(0);throw error;}
    }).toPass({timeout:20_000});
    await expect(list.locator('[data-target-day="'+deadline+'"]').locator("li").filter({hasText:b})).toBeVisible();
    await p.getByTestId("target-when-someday").click();
    await expect.poll(()=>someday("q3b:"+t)).toBe(true);
    expect(due("q3b:"+t)).toBe(deadline);
    await expect(page.getByTestId("target-undo-toast")).toContainText("Přesunuto do Někdy.");
    await expect(rowOf(list,b)).toHaveCount(0,{timeout:20_000});
    await page.getByTestId("target-undo-toast").getByRole("button",{name:"Zpět"}).click();
    await expect.poll(()=>someday("q3b:"+t)).toBe(false);
    await expect(rowOf(list,b)).toBeVisible({timeout:20_000});
    expect(net.count(WHEN)).toBe(6);
    expect(net.count(STATUS)).toBe(2);
  });

  test(`Q4 project detail tasks: square + Undo, completed shows a check, When from the resolved state, viewer has no controls and the server refuses at ${width}px`,async({page})=>{
    test.setTimeout(180_000);
    const t=stamp()+width,pid="q4p:"+t,a="Q4 úkol A "+t,b="Q4 úkol B "+t,done="Q4 hotový "+t,deadline=localDay(2);
    withDb(db=>db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)").run(pid,specArea,"Q4 projekt "+t));
    task("q4a:"+t,a,null,null,pid);task("q4b:"+t,b,deadline,localDay(1),pid);task("q4d:"+t,done,null,null,pid);
    withDb(db=>db.prepare("UPDATE tasks SET status='completed',completed_at_ms=1 WHERE id=?").run(id("q4d:"+t)));
    const net=writes(page);
    const detail=await projectDetail(page,width,pid);
    // a completed child shows the muted check, never an open square
    await expect(detail.getByRole("img",{name:"Dokončeno: "+done})).toBeVisible();
    await expect(square(detail,done)).toHaveCount(0);
    const sq=square(detail,a);
    await minTarget(sq);
    await sq.click();
    await expect.poll(()=>status("q4a:"+t),{timeout:30_000}).toBe("completed");
    expect(net.count(STATUS)).toBe(1);
    const toast=page.getByTestId("target-undo-toast");
    await expect(toast).toContainText("Úkol dokončen: "+a+".");
    // the toast is inside the panel: keyboard Tab reaches its Undo
    await expect(detail.getByTestId("target-undo-toast")).toBeVisible();
    await expect(detail.getByRole("img",{name:"Dokončeno: "+a})).toBeVisible();
    await toast.getByRole("button",{name:"Zpět"}).click();
    // The detail serializes its writer probes behind the re-reads (~5 s under load), as in #533.
    await expect.poll(()=>status("q4a:"+t),{timeout:30_000}).toBe("open");
    expect(net.count(STATUS)).toBe(2);
    await expect(square(detail,a)).toBeVisible({timeout:20_000});
    // the title still opens the task detail
    await expect(detail.locator('[data-detail-row="task:'+id("q4a:"+t)+'"]')).toBeVisible();
    // When: the row's DTO has no When/deadline; they are read before the popover opens
    const pop=await openWhen(page,rowOf(detail,b),b);
    await expect(pop.locator('[data-day="'+localDay(1)+'"]')).toHaveAttribute("data-selected","true");
    await expect(await revealWhenDay(pop,deadline)).toHaveAttribute("aria-label",/Termín/);
    await clickWhenDay(pop,localDay(4));
    await expect(page.getByTestId("target-when-overdue")).toContainText("Po termínu");
    expect(net.count(WHEN)).toBe(0);
    await page.getByTestId("target-when-overdue").getByRole("button",{name:"Zrušit"}).click();
    await clickWhenDay(pop,localDay(2));
    await expect.poll(()=>plan("q4b:"+t),{timeout:30_000}).toBe(localDay(2));
    expect(net.count(WHEN)).toBe(1);
    expect(due("q4b:"+t)).toBe(deadline);
    // Esc closes only the popover, then the detail as before
    const again=await openWhen(page,rowOf(detail,b),b);
    await page.keyboard.press("Escape");
    await expect(again).toHaveCount(0);
    await expect(detail).toBeVisible();
    await expect(rowOf(detail,b).getByRole("button",{name:"Naplánovat: "+b,exact:true})).toBeFocused();

    // ACL: the actor is only a viewer of this shared project. No square, no When, and the server refuses.
    const viewer=store!.seed.revokeProjects[String(width)];
    const vt="Q4 cizí "+t,vid=id("q4v:"+t);
    withDb(db=>db.prepare("INSERT INTO tasks(id,project_id,title) VALUES (?,?,?)").run(vid,viewer.projectId,vt));
    await page.keyboard.press("Escape");
    await expect(detail).toHaveCount(0);
    const vDetail=await projectDetail(page,width,viewer.projectId,"shared");
    await expect(vDetail).toContainText(vt);
    await expect(vDetail.getByRole("button",{name:/^Dokončit úkol: /})).toHaveCount(0);
    await expect(vDetail.getByRole("button",{name:/^Naplánovat: /})).toHaveCount(0);
    const refused=await page.evaluate(async({taskId,areaId,generation})=>{
      const pre=await fetch("/api/target-staging/task-temporal/status?taskId="+encodeURIComponent(taskId),{headers:{accept:"application/json"}});
      const when=await fetch("/api/target-staging/task-temporal/personal-when/command?taskId="+encodeURIComponent(taskId),{headers:{accept:"application/json"}});
      const patch=await fetch("/api/target-staging/task-temporal/status",{method:"PATCH",headers:{accept:"application/json",
        "content-type":"application/json","x-lumi-target-protocol":"1"},body:JSON.stringify({commandId:crypto.randomUUID(),taskId,
        status:"completed",expectedRevision:"a".repeat(64),writeAreaId:areaId,restoreGeneration:generation})});
      return {pre:pre.status,when:when.status,patch:patch.status};
    },{taskId:vid,areaId:viewer.areaId,generation:store!.restoreGeneration});
    expect(refused.pre).not.toBe(200);
    expect(refused.when).not.toBe(200);
    expect(refused.patch).not.toBe(200);
    expect(one("SELECT status FROM tasks WHERE id=?",vid)?.status).toBe("open");
    // positive control: the same preflight IS answered for the actor's own task
    const own=await page.evaluate(async taskId=>(await fetch("/api/target-staging/task-temporal/status?taskId="+encodeURIComponent(taskId),
      {headers:{accept:"application/json"}})).status,id("q4a:"+t));
    expect(own).toBe(200);
  });
}

test("Q4b project detail: a failed When read never completes the task (the Undo could not restore its day)",async({page})=>{
  test.setTimeout(120_000);
  const t=stamp(),pid="q4bp:"+t,title="Q4b den "+t,raw="q4bt:"+t;
  withDb(db=>db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)").run(pid,specArea,"Q4b projekt "+t));
  task(raw,title,null,localDay(1),pid);
  const net=writes(page);
  let failRead=true;
  await page.route("**/api/target-staging/task-temporal/personal-when/command?*",async route=>{
    if(route.request().method()!=="GET"||!failRead)return route.fallback();
    await route.fulfill({status:503,headers:{"content-type":"application/json","cache-control":"no-store"},body:'{"error":"unavailable"}'});
  });
  const detail=await projectDetail(page,1280,pid);
  await square(detail,title).click();
  await expect(page.getByTestId("target-undo-toast")).toContainText("nepodařilo");
  expect(net.count(STATUS)).toBe(0);
  expect(status(raw)).toBe("open");
  expect(plan(raw)).toBe(localDay(1));
  failRead=false;
  await square(detail,title).click();
  await expect.poll(()=>status(raw),{timeout:30_000}).toBe("completed");
  expect(net.count(STATUS)).toBe(1);
  expect(net.bodies(STATUS)[0].previousWhenOn).toBe(localDay(1));
  await page.getByTestId("target-undo-toast").getByRole("button",{name:"Zpět"}).click();
  await expect.poll(()=>status(raw),{timeout:30_000}).toBe("open");
  await expect.poll(()=>plan(raw),{timeout:30_000}).toBe(localDay(1));
});

test("Q4c project detail: a held uncertain completion keeps its exact retry after the re-read and a closed toast",async({page})=>{
  test.setTimeout(150_000);
  const t=stamp(),pid="q4cp:"+t,title="Q4c nejisté "+t,raw="q4ct:"+t;
  withDb(db=>db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)").run(pid,specArea,"Q4c projekt "+t));
  task(raw,title,null,null,pid);
  const net=writes(page);
  let lose=true;
  await page.route("**/api/target-staging/task-temporal/status",async route=>{
    if(route.request().method()!=="PATCH"||!lose)return route.fallback();
    await route.fetch(); // the server commits, the answer is lost
    await route.fulfill({status:503,headers:{"content-type":"application/json","cache-control":"no-store"},body:'{"error":"unavailable"}'});
  });
  await page.route("**/api/target-staging/task-temporal/status/receipt",async route=>{
    if(!lose)return route.fallback();
    await route.fulfill({status:503,headers:{"content-type":"application/json","cache-control":"no-store"},body:'{"error":"unavailable"}'});
  });
  const detail=await projectDetail(page,1280,pid);
  await square(detail,title).click();
  await expect.poll(()=>status(raw),{timeout:30_000}).toBe("completed");
  const toast=page.getByTestId("target-undo-toast");
  await expect(toast).toContainText("není jistý");
  // the detail re-read now reports the task completed; the held retry still wins over that status
  await expect(rowOf(detail,title)).toHaveAttribute("data-task-status","completed",{timeout:30_000});
  await toast.getByRole("button",{name:"Zavřít"}).click();
  await expect(toast).toHaveCount(0);
  const retry=detail.getByRole("button",{name:"Zopakovat dokončení úkolu: "+title});
  await expect(retry).toBeVisible();
  await expect(detail.getByRole("img",{name:"Dokončeno: "+title})).toHaveCount(0);
  lose=false;
  await retry.click();
  await expect(toast).toContainText("Úkol dokončen: "+title+".",{timeout:30_000});
  const sent=net.bodies(STATUS);
  expect(sent).toHaveLength(2);
  expect(sent[1].commandId).toBe(sent[0].commandId);
  expect(sent.every(b=>b.status==="completed")).toBe(true);
});

test("Q8 a scope switch is a reset boundary: no lingering row, held command or toast title of the old scope",async({page})=>{
  test.setTimeout(150_000);
  const t=stamp(),held="Q8 nejisté "+t,ok="Q8 hotové "+t;
  task("q8h:"+t,held,null,localDay(2));task("q8o:"+t,ok,null,localDay(3));
  let lose=true;
  await page.route("**/api/target-staging/task-temporal/status",async route=>{
    if(route.request().method()!=="PATCH"||!lose)return route.fallback();
    await route.fetch();
    await route.fulfill({status:503,headers:{"content-type":"application/json","cache-control":"no-store"},body:'{"error":"unavailable"}'});
  });
  await page.route("**/api/target-staging/task-temporal/status/receipt",async route=>{
    if(!lose)return route.fallback();
    await route.fulfill({status:503,headers:{"content-type":"application/json","cache-control":"no-store"},body:'{"error":"unavailable"}'});
  });
  const list=await upcoming(page,1280);
  const toast=page.getByTestId("target-undo-toast");
  const option=(scope:string)=>page.locator('[data-testid="target-scope-switcher"]:visible [data-scope-option="'+scope+'"]').first();
  // uncertain completion, then switch to Sdílené at once
  await square(list,held).click();
  await expect(toast).toContainText("není jistý");
  await option("shared").click();
  await expect(page.getByTestId("target-upcoming")).toBeVisible({timeout:30_000});
  await expect(toast).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText(held);
  // committed completion, then switch at once
  lose=false;
  await option("personal").click();
  const personal=page.getByTestId("target-upcoming");
  await expect(square(personal,ok)).toBeVisible({timeout:30_000});
  await square(personal,ok).click();
  await expect(toast).toContainText("Úkol dokončen: "+ok+".");
  await option("shared").click();
  await expect(page.getByTestId("target-upcoming")).toBeVisible({timeout:30_000});
  await expect(toast).toHaveCount(0);
  await page.waitForTimeout(1500);
  await expect(page.locator("main")).not.toContainText(ok);
  await expect(page.locator("main")).not.toContainText(held);
});

test("Q9 a privacy hide during a delayed PATCH never restores a title, toast or held command",async({page})=>{
  test.setTimeout(150_000);
  const t=stamp(),title="Q9 skryté "+t,raw="q9:"+t;
  task(raw,title,null,localDay(2));
  let release:()=>void=()=>{};
  const barrier=new Promise<void>(resolve=>{release=resolve;});
  let seen=0;
  await page.route("**/api/target-staging/task-temporal/status",async route=>{
    if(route.request().method()!=="PATCH")return route.fallback();
    seen++;
    await barrier;
    try{await route.fetch();
      await route.fulfill({status:503,headers:{"content-type":"application/json","cache-control":"no-store"},body:'{"error":"unavailable"}'});
    }catch{/* the page aborted the request */}
  });
  const list=await upcoming(page,1280);
  await square(list,title).click();
  await expect.poll(()=>seen).toBe(1);
  await page.evaluate(()=>{
    Object.defineProperty(document,"visibilityState",{configurable:true,get:()=>"hidden"});
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByTestId("target-overview-error")).toBeVisible();
  release();
  await page.waitForTimeout(2000);
  const toast=page.getByTestId("target-undo-toast");
  await expect(toast).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(title);
  await page.evaluate(()=>{
    Reflect.deleteProperty(document,"visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByTestId("target-upcoming")).toBeVisible({timeout:30_000});
  await page.waitForTimeout(1500);
  await expect(toast).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Zopakovat dokončení úkolu: "+title})).toHaveCount(0);
  await expect(page.getByRole("img",{name:"Dokončeno: "+title})).toHaveCount(0);
});

const lost=(body='{"error":"unavailable"}')=>({status:503,headers:{"content-type":"application/json","cache-control":"no-store"},body});

test("#534B a stale Upcoming refresh after Undo keeps rows and retries once",async({page})=>{
  test.setTimeout(120_000);
  const t=stamp(),first="Obnova po Zpět "+t,second="Kdy po obnově "+t;
  const a="stale-a:"+t,b="stale-b:"+t;
  task(a,first,null,localDay(2));task(b,second,null,localDay(2));
  let armed=false,staleCount=0,retryCount=0;
  await page.route("**/api/target-staging/task-temporal/status",async route=>{
    if(route.request().method()==="PATCH"&&route.request().postDataJSON().status==="open"){
      const response=await route.fetch();armed=true;return route.fulfill({response});
    }
    return route.fallback();
  });
  await page.route("**/api/target-staging/task-temporal/my-plan-day?*",async route=>{
    if(armed&&staleCount===0){staleCount++;return route.fulfill({status:409,
      headers:{"content-type":"application/json","cache-control":"no-store"},body:'{"error":"read_stale_reload"}'});}
    if(staleCount)retryCount++;
    return route.fallback();
  });
  const list=await upcoming(page,1280);
  await square(list,first).click();
  await page.getByTestId("target-undo-toast").getByRole("button",{name:"Zpět"}).click();
  await expect.poll(()=>staleCount,{timeout:30_000}).toBe(1);
  await expect(list).toBeVisible();
  await expect(rowOf(list,second)).toBeVisible();
  await expect.poll(()=>retryCount,{timeout:30_000}).toBeGreaterThanOrEqual(1);
  await expect(rowOf(list,second).getByRole("button",{name:"Naplánovat: "+second,exact:true})).toBeAttached();
  await expect(page.getByTestId("target-overview-error")).toHaveCount(0);
});

test("#534B a slow post-write re-read keeps the completed check focused past the linger; Undo restores the row at once",async({page})=>{
  test.setTimeout(150_000);
  const t=stamp(),done="Pomalá obnova "+t,next="Zůstává "+t,back="Vrácený "+t;
  task("slow-a:"+t,done,null,localDay(2));task("slow-b:"+t,next,null,localDay(2));task("slow-c:"+t,back,null,localDay(2));
  const day="/api/target-staging/task-temporal/my-plan-day";
  let hold=false,held=0,release=()=>{};
  await page.route("**"+day+"?*",async route=>{
    if(hold){held++;await new Promise<void>(resolve=>{const previous=release;release=()=>{previous();resolve();};});}
    await route.fallback();
  });
  try{
    const list=await upcoming(page,1280);
    // Every re-read after the commit stays pending longer than the 8 s linger (a slow, loaded server).
    hold=true;
    await square(list,done).focus();
    await page.keyboard.press("Space");
    await expect.poll(()=>status("slow-a:"+t),{timeout:30_000}).toBe("completed");
    const check=list.getByRole("img",{name:"Dokončeno: "+done});
    await expect(check).toBeFocused({timeout:20_000});
    await expect.poll(()=>held,{timeout:20_000}).toBeGreaterThan(0);
    await page.waitForTimeout(9_500);
    // no fresh read yet: still the completed check (never an open square again), focus kept
    await expect(check).toBeFocused();
    await expect(square(list,done)).toHaveCount(0);
    hold=false;release();
    await expect(rowOf(list,done)).toHaveCount(0,{timeout:20_000});
    // the row left after the fresh read: focus moved to a remaining row of the list, not to <body>
    expect(await list.evaluate(el=>el.contains(document.activeElement))).toBe(true);
    // Undo after the re-read already dropped the row: the open row is back before the next read lands
    const dropped=page.waitForResponse(r=>new URL(r.url()).pathname===day&&r.status()===200);
    await square(list,back).click();
    await expect.poll(()=>status("slow-c:"+t),{timeout:30_000}).toBe("completed");
    await dropped;
    await expect(list.getByRole("img",{name:"Dokončeno: "+back})).toBeVisible();
    hold=true;held=0;
    await page.getByTestId("target-undo-toast").getByRole("button",{name:"Zpět"}).click();
    await expect.poll(()=>status("slow-c:"+t),{timeout:30_000}).toBe("open");
    await expect.poll(()=>held,{timeout:20_000}).toBeGreaterThan(0);
    await expect(square(list,back)).toBeVisible({timeout:2_000});
    hold=false;release();
    await expect(square(list,back)).toBeVisible({timeout:20_000});
  }finally{hold=false;release();}
});

test("#534B a re-read that answers while a When window is open never closes it (the row would move groups)",async({page})=>{
  test.setTimeout(120_000);
  const t=stamp(),title="Okno zůstává "+t,raw="keep-open:"+t,deadline=localDay(5);
  task(raw,title,deadline,localDay(7));
  const day="/api/target-staging/task-temporal/my-plan-day";
  let hold=false,held=0,release=()=>{};
  await page.route("**"+day+"?*",async route=>{
    if(hold){held++;await new Promise<void>(resolve=>{const previous=release;release=()=>{previous();resolve();};});}
    await route.fallback();
  });
  try{
    const list=await upcoming(page,1280);
    hold=true;
    await removeWhenOf(page,list,title);
    await expect.poll(()=>plan(raw),{timeout:30_000}).toBeNull();
    await expect.poll(()=>held,{timeout:20_000}).toBeGreaterThan(0); // the post-write re-read is pending
    // the window is opened on the row as still shown (day +7); then the re-read answers
    const p=await openWhen(page,rowOf(list,title),title);
    const answered=page.waitForResponse(r=>new URL(r.url()).pathname===day&&r.status()===200);
    hold=false;release();
    await answered;
    await page.waitForTimeout(1_000);
    await expect(p).toBeVisible();
    await p.getByTestId("target-when-someday").click();
    await expect.poll(()=>someday(raw),{timeout:30_000}).toBe(true);
    await expect(p).toHaveCount(0);
    // the held-back read runs once the window closed: the Someday task leaves Upcoming
    await expect(rowOf(list,title)).toHaveCount(0,{timeout:20_000});
  }finally{hold=false;release();}
});

test("#534B Undo overtakes several pending post-write list refreshes and waits at most for the one read in flight",async({page})=>{
  test.setTimeout(120_000);
  const t=stamp(),title="Rychlé Zpět "+t,raw="fast-undo:"+t;
  task(raw,title,null,localDay(0));task("fast-undo-2:"+t,"Rychlé Zpět soused "+t,null,localDay(1));
  // Slow list refreshes (1.5 s each, as on a loaded server); status reads and writes are untouched.
  const lists=/\/api\/target-staging\/(task-temporal\/my-plan-day|home\/summary|attention)\?/;
  let armed=false,tapAt=0,patchAnsweredAt=0,queuedAtTap=0;
  const refreshStarts:number[]=[];let undoReadsDoneAt=0;
  await page.route(lists,async route=>{
    if(!armed)return route.fallback();
    // a refresh that reaches the network after the tap but before the Undo PATCH answered was already
    // queued at the tap (the Undo's own refresh starts only after its PATCH answered)
    if(tapAt&&!patchAnsweredAt)queuedAtTap++;
    if(tapAt)refreshStarts.push(Date.now());
    await new Promise(resolve=>setTimeout(resolve,1_500));
    await route.fallback();
  });
  // the three requests the Undo needs (receipt, fresh preflight, PATCH): their own server time
  const own=new Map<import("@playwright/test").Request,number>();let serverMs=0;
  const undoPath=(r:import("@playwright/test").Request)=>/\/task-temporal\/status(\/receipt)?$/.test(new URL(r.url()).pathname);
  page.on("request",r=>{if(tapAt&&!patchAnsweredAt&&undoPath(r))own.set(r,Date.now());
    // the Undo's reads (receipt POST, preflight GET) are done when its PATCH is sent
    if(tapAt&&!undoReadsDoneAt&&undoPath(r)&&r.method()==="PATCH")undoReadsDoneAt=Date.now();});
  page.on("response",r=>{if(own.has(r.request())&&r.request().method()==="PATCH"&&!patchAnsweredAt)patchAnsweredAt=Date.now();});
  page.on("requestfinished",r=>{const s=own.get(r);if(s!==undefined)serverMs+=Date.now()-s;});
  const home1280=await home(page,1280);
  armed=true;
  await square(home1280,title).click();
  const toast=page.getByTestId("target-undo-toast");
  await expect(toast).toContainText("Úkol dokončen: "+title+".");
  await expect.poll(()=>status(raw),{timeout:30_000}).toBe("completed");
  // the post-write refreshes wait in the single read slot queue (test-build witness: two counts only)
  const queue=()=>page.evaluate(()=>(window as unknown as {__lumiE2EReadQueue:{active:number;waiting:number}}).__lumiE2EReadQueue);
  await expect.poll(async()=>{const q=await queue();return q.active+q.waiting;},{timeout:10_000}).toBeGreaterThanOrEqual(4);
  const pending=await queue();
  const undoResponse=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/target-staging/task-temporal/status"&&
    r.request().method()==="PATCH"&&r.request().postDataJSON()?.status==="open");
  tapAt=Date.now();
  await toast.getByRole("button",{name:"Zpět"}).click();
  const response=await undoResponse;
  const elapsed=Date.now()-tapAt;
  expect(response.status()).toBe(200);
  await expect.poll(()=>status(raw),{timeout:30_000}).toBe("open");
  const waited=elapsed-serverMs; // time the Undo spent queued behind other reads or in the client
  test.info().annotations.push({type:"undo-ms",description:`tap->PATCH ${elapsed} ms; own server time ${serverMs} ms; waited ${waited} ms; queue at tap ${JSON.stringify(pending)}; list refreshes still queued at tap ${queuedAtTap}`});
  console.log("#534B undo tap -> PATCH response ms:",elapsed,"own server ms:",serverMs,"waited ms:",waited,
    "queue at tap:",JSON.stringify(pending),"list refreshes queued at tap:",queuedAtTap);
  // several refreshes were really pending at the tap: in the read queue, and list reads that only reached
  // the network after the tap (none was dropped to make room)
  expect(pending.active+pending.waiting).toBeGreaterThanOrEqual(4);
  // Ordering (deterministic, load-independent): no queued list refresh reached the network between the
  // tap and the moment the Undo had its receipt and preflight done (its PATCH was sent): the Undo's
  // reads overtook every queued refresh and kept the single read slot together.
  expect(undoReadsDoneAt).toBeGreaterThan(0);
  expect(refreshStarts.filter(at=>at<undoReadsDoneAt),"no queued refresh ran before the Undo's reads").toEqual([]);
  // and the queued refreshes were not dropped: they still reach the network after the Undo
  await expect.poll(()=>refreshStarts.length,{timeout:30_000}).toBeGreaterThanOrEqual(1);
  // The absolute times (tap -> PATCH, waited) depend on machine load and are annotated, not asserted;
  // the 2 s target holds only while the Undo's own requests stay below it, see docs/ROADMAP.md #534B.
});

test("#534B a stale attention re-read after a list completion is retried: the check, its focus and Undo stay",async({page})=>{
  test.setTimeout(120_000);
  const t=stamp(),title="Pozornost 409 "+t,raw="att-stale:"+t;
  task(raw,title,null,localDay(-1)); // a passed When: the task is also an attention card
  let armed=false,stale=0,after=0;
  await page.route(/\/api\/target-staging\/attention\?/,async route=>{
    if(armed&&stale===0){stale++; // the re-read raced the write (read_stale_reload)
      return route.fulfill({status:409,headers:{"content-type":"application/json","cache-control":"no-store"},
        body:'{"error":"read_stale_reload"}'});}
    if(stale)after++;
    return route.fallback();
  });
  const lists=await home(page,390);
  await expect(page.getByTestId("target-home-attention-item").filter({hasText:title})).toBeVisible();
  armed=true;
  await square(lists,title).focus();
  await page.keyboard.press("Enter");
  await expect.poll(()=>status(raw),{timeout:30_000}).toBe("completed");
  await expect.poll(()=>stale,{timeout:20_000}).toBe(1);
  await expect.poll(()=>after,{timeout:20_000}).toBeGreaterThanOrEqual(1); // one bounded retry
  await expect(page.getByText("Upozornění nelze bezpečně načíst.")).toHaveCount(0);
  await expect(lists.getByRole("img",{name:"Dokončeno: "+title})).toBeFocused();
  const toast=page.getByTestId("target-undo-toast");
  await expect(toast).toContainText("Úkol dokončen: "+title+".");
  await toast.getByRole("button",{name:"Zpět"}).click();
  await expect.poll(()=>status(raw),{timeout:30_000}).toBe("open");
});

test("#534B Undo requested during another write is queued and restores the correct task",async({page})=>{
  test.setTimeout(150_000);
  const t=stamp(),first="Zpět čeká "+t,second="Souběžný zápis "+t;
  const a="busy-a:"+t,b="busy-b:"+t;
  task(a,first,null,localDay(2));task(b,second,null,localDay(2));
  let release!:()=>void,started!:()=>void;
  const blocked=new Promise<void>(resolve=>{release=resolve;});
  const arrived=new Promise<void>(resolve=>{started=resolve;});
  await page.route("**/api/target-staging/task-temporal/status",async route=>{
    if(route.request().method()==="PATCH"&&route.request().postDataJSON().taskId===id(b)){
      started();await blocked;
    }
    await route.fallback();
  });
  try{
    const list=await upcoming(page,1280);
    await square(list,first).click();
    const toast=page.getByTestId("target-undo-toast");
    await expect(toast).toContainText(first);
    await square(list,second).click();
    await arrived;
    await toast.getByRole("button",{name:"Zpět"}).click();
    await expect(toast).toContainText("čeká");
    release();
    await expect.poll(()=>status(a),{timeout:30_000}).toBe("open");
    await expect.poll(()=>status(b),{timeout:30_000}).toBe("completed");
    // B's confirmed completion keeps its own Undo: the late reopen of A never replaces it.
    await page.waitForTimeout(1500);
    await expect(toast).toContainText(second);
    await expect(toast.getByRole("button",{name:"Zpět"})).toBeVisible();
    await toast.getByRole("button",{name:"Zpět"}).click();
    await expect.poll(()=>status(b),{timeout:30_000}).toBe("open");
  }finally{release();}
});

test("#534B the project panel toast keeps its whole box and a reachable Undo in a full project",async({page})=>{
  test.setTimeout(150_000);
  const t=stamp(),pid="fullp:"+t;
  withDb(db=>db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)").run(pid,specArea,"Plný projekt "+t));
  const titles=Array.from({length:14},(_,i)=>"Plný úkol "+t+" "+String(i).padStart(2,"0"));
  titles.forEach((title,i)=>task("full:"+t+":"+String(i).padStart(2,"0"),title,null,null,pid));
  for(const width of [1280,390]){
    const detail=await projectDetail(page,width,pid);
    const title=titles[width===1280?0:1];
    await square(detail,title).click();
    const toast=detail.getByTestId("target-undo-toast");
    await expect(toast).toContainText(title,{timeout:30_000});
    const box=await toast.evaluate(el=>({h:el.getBoundingClientRect().height,need:el.scrollHeight}));
    expect(box.h,"the toast is not squeezed below its content").toBeGreaterThanOrEqual(box.need-1);
    const undo=toast.getByRole("button",{name:"Zpět"});
    const hit=await undo.evaluate(el=>{const r=el.getBoundingClientRect();
      const top=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return Boolean(top&&el.contains(top));});
    expect(hit,"Undo is hit-testable without scrolling").toBe(true);
    await undo.click();
    await expect(toast).toContainText("znovu otevřen",{timeout:30_000});
    await page.keyboard.press("Escape");
  }
});

test("#534B a passive overview read failure never pulls focus out of an unrelated control",async({page})=>{
  test.setTimeout(180_000);
  const t=stamp(),title="Fokus jinde "+t;
  task("focus-away:"+t,title,null,localDay(2));
  const list=await upcoming(page,1280);
  await expect(list).toContainText(title);
  // an unrelated control outside the overview (focusing the search field would switch the view)
  const search=page.getByRole("button",{name:"Nadcházející"}).first();
  await search.focus();
  await expect(search).toBeFocused();
  await page.route("**/api/target-staging/task-temporal/my-plan-day?*",route=>route.fulfill({status:503,
    headers:{"content-type":"application/json","cache-control":"no-store"},body:'{"error":"unavailable"}'}));
  // the next passive re-read (the 60 s ACL tick, no user action) fails for good
  await expect(page.getByTestId("target-overview-error")).toHaveCount(1,{timeout:100_000});
  await expect(search,"focus stays where the user was").toBeFocused();
  await page.unroute("**/api/target-staging/task-temporal/my-plan-day?*");
});

test("#534B Undo toast survives an open When dialog for more than nine seconds",async({page})=>{
  test.setTimeout(120_000);
  const t=stamp(),first="Pauza toastu "+t,second="Otevřené Kdy "+t;
  task("pause-a:"+t,first,null,localDay(2));task("pause-b:"+t,second,null,localDay(2));
  const list=await upcoming(page,390);
  await square(list,first).click();
  const toast=page.getByTestId("target-undo-toast");
  await expect(toast).toContainText(first);
  await openWhen(page,rowOf(list,second),second);
  await page.waitForTimeout(10_000);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("target-when-popover")).toHaveCount(0);
  await expect(toast).toBeVisible();
  await expect(toast).toContainText(first);
});

test("Q10 a revoked shared membership on the ACL tick removes the row even while its When popover is open",async({page})=>{
  test.setTimeout(180_000);
  const t=stamp(),title="Q10 sdílený "+t,raw="q10:"+t;
  const shared=store!.seed.revokeProjects["1280"];
  try{
  withDb(db=>{
    db.prepare("UPDATE area_members SET role='editor' WHERE area_id=? AND user_id=?").run(shared.areaId,store!.ownerUserId);
    db.prepare("INSERT INTO tasks(id,area_id,title,assignee_user_id) VALUES (?,?,?,?)").run(id(raw),shared.areaId,title,store!.ownerUserId);
    db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES (?,?,?)").run(store!.ownerUserId,id(raw),localDay(2));
  });
    await page.setViewportSize({width:1280,height:844});
    await page.goto("/?view=Upcoming&scope=shared");
    const list=page.getByTestId("target-upcoming");
    await expect(list).toContainText(title,{timeout:30_000});
    const pop=await openWhen(page,rowOf(list,title),title);
    await expect(pop).toBeVisible();
    // An admin removes the member (the store requires unassigning first), in one transaction.
    withDb(db=>{db.exec("BEGIN");
      db.prepare("UPDATE tasks SET assignee_user_id=NULL WHERE id=?").run(id(raw));
      db.prepare("DELETE FROM area_members WHERE area_id=? AND user_id=?").run(shared.areaId,store!.ownerUserId);
      db.exec("COMMIT");});
    // the next passive ACL tick (TARGET_POLL_MS = 60 s, unchanged session generation) re-reads even though
    // the popover is still open; the row and its popover leave together
    await expect(page.locator("main")).not.toContainText(title,{timeout:90_000});
    await expect(page.getByTestId("target-when-popover")).toHaveCount(0);
  }finally{
    withDb(db=>{
      db.prepare("UPDATE tasks SET assignee_user_id=NULL WHERE id=?").run(id(raw));
      db.prepare("DELETE FROM area_members WHERE area_id=? AND user_id=?").run(shared.areaId,store!.ownerUserId);
      db.prepare("INSERT INTO area_members(area_id,user_id,role) VALUES (?,?,'viewer')").run(shared.areaId,store!.ownerUserId);
    });
  }
});

test("Q10b a held uncertain completion of a task whose membership is then revoked is dropped after the next verified read",async({page})=>{
  test.setTimeout(180_000);
  const t=stamp(),title="Q10b držený "+t,raw="q10b:"+t;
  const shared=store!.seed.revokeProjects["1280"];
  try{
  withDb(db=>{
    db.prepare("UPDATE area_members SET role='editor' WHERE area_id=? AND user_id=?").run(shared.areaId,store!.ownerUserId);
    db.prepare("INSERT INTO tasks(id,area_id,title,assignee_user_id) VALUES (?,?,?,?)").run(id(raw),shared.areaId,title,store!.ownerUserId);
    db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES (?,?,?)").run(store!.ownerUserId,id(raw),localDay(2));
  });
  let lose=true;
  await page.route("**/api/target-staging/task-temporal/status",async route=>{
    if(route.request().method()!=="PATCH"||!lose)return route.fallback();
    await route.fetch();await route.fulfill(lost());
  });
  await page.route("**/api/target-staging/task-temporal/status/receipt",async route=>{
    if(!lose)return route.fallback();await route.fulfill(lost());
  });
    await page.setViewportSize({width:1280,height:844});
    await page.goto("/?view=Upcoming&scope=shared");
    const list=page.getByTestId("target-upcoming");
    await expect(square(list,title)).toBeVisible({timeout:30_000});
    await square(list,title).click();
    const toast=page.getByTestId("target-undo-toast");
    await expect(toast).toContainText("není jistý");
    // still a member: the re-read after the write keeps the held retry row and its toast
    await page.waitForTimeout(2000);
    await expect(list.getByRole("button",{name:"Zopakovat dokončení úkolu: "+title})).toBeVisible();
    withDb(db=>{db.exec("BEGIN");
      db.prepare("UPDATE tasks SET assignee_user_id=NULL WHERE id=?").run(id(raw));
      db.prepare("DELETE FROM area_members WHERE area_id=? AND user_id=?").run(shared.areaId,store!.ownerUserId);
      db.exec("COMMIT");});
    // the next verified ACL tick re-reads; the held row, its command and the toast naming it are dropped
    await expect(page.locator("body")).not.toContainText(title,{timeout:90_000});
    await expect(toast).toHaveCount(0);
  }finally{
    withDb(db=>{
      db.prepare("UPDATE tasks SET assignee_user_id=NULL WHERE id=?").run(id(raw));
      db.prepare("DELETE FROM area_members WHERE area_id=? AND user_id=?").run(shared.areaId,store!.ownerUserId);
      db.prepare("INSERT INTO area_members(area_id,user_id,role) VALUES (?,?,'viewer')").run(shared.areaId,store!.ownerUserId);
    });
  }
});

test("Q10c a transient failure of the access check keeps a held completion; a refusal drops it",async({page})=>{
  test.setTimeout(200_000);
  const t=stamp(),title="Q10c přechodné "+t,raw="q10c:"+t;
  task(raw,title,null,localDay(2));
  let lose=true,probe:"transient"|"refused"="transient",probes=0,passFirst=1;
  await page.route("**/api/target-staging/task-temporal/status",async route=>{
    if(route.request().method()!=="PATCH"||!lose)return route.fallback();
    await route.fetch();await route.fulfill(lost());
  });
  await page.route("**/api/target-staging/task-temporal/status/receipt",async route=>{
    if(!lose)return route.fallback();await route.fulfill(lost());
  });
  // the access check is the read-only status preflight GET (the completion's own preflight runs before)
  await page.route("**/api/target-staging/task-temporal/status?*",async route=>{
    if(route.request().method()!=="GET")return route.fallback();
    if(passFirst>0){passFirst--;return route.fallback();} // the completion's own preflight
    probes++;
    await route.fulfill(probe==="transient"?lost():{status:404,headers:{"content-type":"application/json","cache-control":"no-store"},body:'{"error":"Not found"}'});
  });
  const list=await upcoming(page,1280);
  await square(list,title).click();
  const toast=page.getByTestId("target-undo-toast");
  await expect(toast).toContainText("není jistý");
  // the post-write re-read no longer lists the (completed) task: its access check answers 503
  await expect.poll(()=>probes,{timeout:30_000}).toBeGreaterThan(0);
  await page.waitForTimeout(1500);
  // a 503 says nothing about access: the exact retry and its toast stay
  await expect(list.getByRole("button",{name:"Zopakovat dokončení úkolu: "+title})).toBeVisible();
  await expect(toast).toContainText("není jistý");
  probe="refused";
  const before=probes;
  // the next read of the list (wake revalidation or, at the latest, the 60 s ACL tick) re-checks it
  await expect.poll(async()=>{await blurFocus(page);return probes;},{timeout:90_000,intervals:[3000]}).toBeGreaterThan(before);
  await expect(page.locator("body")).not.toContainText(title,{timeout:30_000});
  await expect(toast).toHaveCount(0);
});

test("Q11 a failed list read after an uncertain completion drops the toast, the held command and the lingering title",async({page})=>{
  test.setTimeout(150_000);
  const t=stamp(),title="Q11 chyba "+t,raw="q11:"+t;
  task(raw,title,null,localDay(2));
  let lose=true,failRead=false;
  await page.route("**/api/target-staging/task-temporal/status",async route=>{
    if(route.request().method()!=="PATCH"||!lose)return route.fallback();
    await route.fetch();await route.fulfill(lost());
  });
  await page.route("**/api/target-staging/task-temporal/status/receipt",async route=>{
    if(!lose)return route.fallback();await route.fulfill(lost());
  });
  await page.route("**/api/target-staging/task-temporal/my-plan-day?*",async route=>{
    if(!failRead)return route.fallback();await route.fulfill(lost());
  });
  const list=await upcoming(page,1280);
  const toast=page.getByTestId("target-undo-toast");
  // The uncertain completion itself triggers the list re-read, which now fails (deterministic, no
  // dependence on an extra wake/tick event).
  failRead=true;
  await square(list,title).click();
  await expect.poll(()=>status(raw),{timeout:30_000}).toBe("completed"); // committed, answer lost
  await expect(page.getByTestId("target-overview-error")).toBeVisible({timeout:30_000});
  await expect(toast).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(title);
  // the next successful read shows only server truth: no lingering title, no retry square, no toast
  failRead=false;lose=false;
  await page.getByTestId("target-overview-error").getByRole("button",{name:"Zkusit znovu"}).first().click();
  await expect(page.getByTestId("target-upcoming")).toBeVisible({timeout:30_000});
  await page.waitForTimeout(1500);
  await expect(page.locator("main")).not.toContainText(title);
  await expect(toast).toHaveCount(0);
});

test("Q12 a held uncertain When offers only its exact retry: no popover, no new day, no unwanted PATCH",async({page})=>{
  test.setTimeout(150_000);
  const t=stamp(),title="Q12 kdy "+t,raw="q12:"+t;
  task(raw,title,null,localDay(2));
  const net=writes(page);
  let lose=true;
  await page.route("**/api/target-staging/task-temporal/personal-when/command",async route=>{
    if(route.request().method()!=="PATCH"||!lose)return route.fallback();
    await route.fetch();await route.fulfill(lost());
  });
  await page.route("**/api/target-staging/task-temporal/personal-when/command/receipt",async route=>{
    if(!lose)return route.fallback();await route.fulfill(lost());
  });
  const list=await upcoming(page,1280);
  const pop=await openWhen(page,rowOf(list,title),title);
  await clickWhenDay(pop,localDay(10));
  await expect.poll(()=>plan(raw),{timeout:30_000}).toBe(localDay(10)); // outside the seven-day list
  const toast=page.getByTestId("target-undo-toast");
  await expect(toast).toContainText("není jistý");
  await toast.getByRole("button",{name:"Zavřít"}).click();
  await expect(toast).toHaveCount(0);
  // the row now offers only the exact retry, never the popover for a new day
  const row=rowOf(list,title);
  await expect(row.getByRole("button",{name:"Naplánovat: "+title,exact:true})).toHaveCount(0);
  const retry=row.getByRole("button",{name:"Ověřit uložením znovu: "+title});
  await expect(retry).toBeVisible();
  expect(net.count(WHEN)).toBe(1);
  lose=false;
  await retry.click();
  await expect(toast).toContainText(title,{timeout:30_000});
  const sent=net.bodies(WHEN);
  expect(sent).toHaveLength(2);
  expect(sent[1].commandId).toBe(sent[0].commandId);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[1].whenOn).toBe(localDay(10));
});

test(`Q5 uncertain completion and Undo are honest: retries re-send the SAME command, never the opposite`,async({page})=>{
  test.setTimeout(180_000);
  const t=stamp(),title="Q5 nejisté "+t,raw="q5:"+t;
  task(raw,title,null,localDay(1));
  const net=writes(page);
  let mode:"lost-after-commit"|"fail-before"|"pass"="lost-after-commit";
  // Only responses are dropped; the real server receives (and in the first case commits) the PATCH.
  await page.route("**/api/target-staging/task-temporal/status",async route=>{
    if(route.request().method()!=="PATCH"||mode==="pass")return route.fallback();
    if(mode==="lost-after-commit")await route.fetch();
    await route.fulfill({status:503,headers:{"content-type":"application/json","cache-control":"no-store"},body:'{"error":"unavailable"}'});
  });
  await page.route("**/api/target-staging/task-temporal/status/receipt",async route=>{
    if(mode!=="lost-after-commit")return route.fallback();
    await route.fulfill({status:503,headers:{"content-type":"application/json","cache-control":"no-store"},body:'{"error":"unavailable"}'});
  });
  const list=await upcoming(page,1280);
  await square(list,title).click();
  await expect.poll(()=>status(raw),{timeout:30_000}).toBe("completed"); // committed, but the browser cannot know
  const toast=page.getByTestId("target-undo-toast");
  await expect(toast).toContainText("není jistý");
  await expect(toast).not.toContainText("nepodařilo");
  // the row keeps a retry square that names what it does
  const retry=list.getByRole("button",{name:"Zopakovat dokončení úkolu: "+title});
  await expect(retry).toBeVisible({timeout:20_000});
  mode="pass";
  await retry.click();
  await expect(toast).toContainText("Úkol dokončen: "+title+".");
  const completions=net.bodies(STATUS);
  expect(completions).toHaveLength(2);
  expect(completions[1].commandId).toBe(completions[0].commandId);
  expect(completions.every(b=>b.status==="completed")).toBe(true);
  // Undo fails before the server: the toast persists with a retry of the SAME undo command
  mode="fail-before";
  await toast.getByRole("button",{name:"Zpět"}).click();
  await expect(toast).toContainText("Výsledek vrácení",{timeout:30_000}); // Undo queues behind re-reads (#534)
  const again=toast.getByRole("button",{name:"Zkusit vrátit znovu"});
  await expect(again).toBeVisible();
  expect(status(raw)).toBe("completed");
  await page.waitForTimeout(10_000); // never times out while unconfirmed
  await expect(again).toBeVisible();
  mode="pass";
  await again.click();
  await expect.poll(()=>status(raw),{timeout:30_000}).toBe("open");
  const all=net.bodies(STATUS);
  expect(all).toHaveLength(4);
  expect(all[3].commandId).toBe(all[2].commandId);
  expect(all[2].status).toBe("open");
  expect(all[2].undoOf).toBeTruthy();
  // Undo restored the personal When recorded by the completion
  await expect.poll(()=>plan(raw),{timeout:30_000}).toBe(localDay(1));
});

test.describe("phone gesture (touch device emulation)",()=>{
  test.use({hasTouch:true});
  test("Q6 swipe right on an Upcoming row opens the When popover; vertical and edge starts do not; a button path exists at 390px",async({page})=>{
    test.setTimeout(120_000);
    const t=stamp(),title="Q6 tah "+t;
    task("q6:"+t,title,null,localDay(2));
    const net=writes(page);
    const list=await upcoming(page,390);
    const row=rowOf(list,title);
    await expect(row).toBeVisible();
    await page.addStyleTag({content:"html,body{overscroll-behavior-x:none}"});
    const url=page.url();
    const point=async():Promise<[number,number]>=>{
      await row.evaluate(el=>el.scrollIntoView({block:"center"}));
      const box=(await row.boundingBox())!;
      return [box.x+Math.min(140,box.width/2),box.y+box.height/2];
    };
    let [x,y]=await point();
    await touchSwipe(page,[x,y],[x+6,Math.max(5,y-140)]);
    await expect(page.getByTestId("target-when-popover")).toHaveCount(0);
    [x,y]=await point();
    // An edge start INSIDE the row (the row begins at 16 px; the guard is 24 px from the screen edge),
    // so the row's listener does see it and must ignore it.
    const rowLeft=(await row.boundingBox())!.x;
    const edge=Math.ceil(rowLeft)+2;
    expect(edge).toBeLessThan(24);
    await touchSwipe(page,[edge,y],[edge+190,y]);
    await expect(page).toHaveURL(url);
    await expect(page.getByTestId("target-when-popover")).toHaveCount(0);
    [x,y]=await point();
    await touchSwipe(page,[x,y],[x+130,y+4]);
    await expect(page.getByTestId("target-when-popover")).toBeVisible();
    expect(net.all()).toHaveLength(0); // a swipe never writes or completes
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("target-when-popover")).toHaveCount(0);
    await openWhen(page,row,title); // the labelled button opens the same popover
    expect(status("q6:"+t)).toBe("open");
  });
});

for(const width of [390,1280]){
  for(const theme of ["night","light"] as const){
    test(`Q7 square, icon and focus pixel contrast and screenshots at ${width}px in ${theme}`,async({page,baseURL},testInfo:TestInfo)=>{
      test.setTimeout(300_000);
      const t=stamp()+width+theme,today="Q7 dnes "+theme+" "+t,att="Q7 pozornost "+theme+" "+t,up="Q7 příště "+theme+" "+t;
      const pid="q7p:"+t,child="Q7 v projektu "+theme+" "+t;
      task("q7t:"+t,today,null,localDay(0));task("q7a:"+t,att,localDay(-1));task("q7u:"+t,up,localDay(6),localDay(3));
      withDb(db=>db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)").run(pid,specArea,"Q7 projekt "+t));
      task("q7c:"+t,child,null,null,pid);
      await page.addInitScript(({mode,origin})=>{if(location.origin===origin)localStorage.setItem("ai-executive-theme",mode);},
        {mode:theme,origin:new URL(baseURL!).origin});
      const measure=async(subject:string,el:Locator,minimum:number,kind:Parameters<typeof renderedContrast>[3])=>{
        await expect(el.first(),subject).toBeVisible();
        const witness=await renderedContrast(page,el.first(),minimum,kind,testInfo,subject);
        expect(witness.minimum,subject+" contrast").toBeGreaterThanOrEqual(minimum);
      };
      const lists=await home(page,width);
      await expect(page.locator("html")).toHaveAttribute("data-theme",theme);
      await page.evaluate(async()=>{await document.fonts.ready;});
      const sq=square(lists,today);
      await measure("Home list square",sq.locator(".targetQuickSquareShape"),3,"border");
      const attention=page.getByTestId("target-home-attention").getByTestId("target-home-attention-item").filter({hasText:att});
      await measure("Home attention square",square(attention,att).locator(".targetQuickSquareShape"),3,"border");
      await keyboardFocus(page,sq);
      await measure("Home square focus contour",sq,3,"focus");
      await page.mouse.move(2,2);
      await persistV2Evidence(testInfo,"quick-home-"+theme+"-"+width,{body:await page.screenshot({animations:"disabled"}),contentType:"image/png"});
      // the lingering completed row: check and muted title stay readable
      await sq.click();
      const done=lists.getByRole("img",{name:"Dokončeno: "+today});
      await expect(done).toBeVisible();
      await measure("lingering check",done,3,"text");
      await page.getByTestId("target-undo-toast").getByRole("button",{name:"Zpět"}).click();
      await expect.poll(()=>status("q7t:"+t),{timeout:30_000}).toBe("open");

      const list=await upcoming(page,width);
      const trigger=rowOf(list,up).getByRole("button",{name:"Naplánovat: "+up,exact:true});
      await keyboardFocus(page,trigger);
      await measure("calendar icon",trigger.locator("svg"),3,"text");
      await measure("calendar icon focus contour",trigger,3,"focus");
      await measure("Upcoming square",square(list,up).locator(".targetQuickSquareShape"),3,"border");
      await page.mouse.move(2,2);
      await persistV2Evidence(testInfo,"quick-upcoming-"+theme+"-"+width,{body:await page.screenshot({animations:"disabled"}),contentType:"image/png"});

      const detail=await projectDetail(page,width,pid);
      const dsq=square(detail,child);
      await measure("project task square",dsq.locator(".targetQuickSquareShape"),3,"border");
      await keyboardFocus(page,dsq);
      await measure("project task square focus contour",dsq,3,"focus");
      await dsq.click();
      const projectToast=detail.getByTestId("target-undo-toast");
      await expect(projectToast).toBeVisible();
      const panelBox=await detail.boundingBox(),toastBox=await projectToast.boundingBox();
      expect(panelBox).not.toBeNull();expect(toastBox).not.toBeNull();
      expect(toastBox!.x).toBeGreaterThanOrEqual(panelBox!.x-1);
      expect(toastBox!.y).toBeGreaterThanOrEqual(panelBox!.y-1);
      expect(toastBox!.x+toastBox!.width).toBeLessThanOrEqual(panelBox!.x+panelBox!.width+1);
      expect(toastBox!.y+toastBox!.height).toBeLessThanOrEqual(panelBox!.y+panelBox!.height+1);
      await persistV2Evidence(testInfo,"quick-project-"+theme+"-"+width,{body:await page.screenshot({animations:"disabled"}),contentType:"image/png"});
    });
  }
}

test.describe("phone without hover (mobile emulation)",()=>{
  test.use({hasTouch:true,isMobile:true,viewport:{width:390,height:844}});
  test("Q6b the When button is visible without hover on Home, Upcoming and project detail rows",async({page})=>{
    test.setTimeout(120_000);
    const t=stamp(),title="Q6b tlačítko "+t,pid="q6bp:"+t,ptitle="Q6b projektový "+t;
    task("q6b:"+t,title,null,localDay(0));
    const later="Q6b nadcházející "+t;task("q6bu:"+t,later,null,localDay(2));
    withDb(db=>db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)").run(pid,specArea,"Q6b projekt "+t));
    task("q6bp:"+t,ptitle,null,null,pid);
    expect(await page.evaluate(()=>matchMedia("(hover:none)").matches)).toBe(true);
    const opacity=(el:Locator)=>el.evaluate(node=>getComputedStyle(node).opacity);
    const trigger=(scope:Locator,name:string)=>scope.getByRole("button",{name:"Naplánovat: "+name,exact:true});
    await page.goto("/?view=Home&scope=personal");
    const lists=page.getByTestId("target-home");
    await expect(trigger(lists,title)).toBeVisible({timeout:30_000});
    expect(await opacity(trigger(lists,title))).toBe("1");
    await page.goto("/?view=Upcoming&scope=personal");
    const up=page.getByTestId("target-upcoming");
    await expect(trigger(up,later)).toBeVisible({timeout:30_000});
    expect(await opacity(trigger(up,later))).toBe("1");
    await page.goto("/?view=Projects&scope=personal");
    const list=page.getByTestId("target-scope-list");
    await expect(list).toBeVisible({timeout:30_000});
    await list.locator('[data-detail-row="project:'+pid+'"]').click();
    const detail=page.getByTestId("target-detail");
    await expect(trigger(detail,ptitle)).toBeVisible({timeout:20_000});
    expect(await opacity(trigger(detail,ptitle))).toBe("1");
  });
});
