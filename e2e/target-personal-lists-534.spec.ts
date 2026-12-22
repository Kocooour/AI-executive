/** #534 part A through the REAL isolated personal-v1 stack (browser -> Next routes -> real SQLite).
 * No route mocking and no fabricated responses. Run in the personal acceptance workflow
 * (LUMI_TARGET_PERSONAL_ACCEPTANCE_E2E=true).
 *  1. A focus/pageshow wake of the SAME view keeps the Projects/Notes rows (and the sidebar) on screen
 *     while the server re-reads them: the DOM is sampled every 250 ms and watched by a MutationObserver.
 *  2. A privacy hide still removes the titles at once and only a fresh read brings them back.
 *  3. After an Area access removal the old shared row disappears within the documented bound
 *     (two reads + one 150 ms retry of a 409 read_stale_reload) of the next read.
 *  4. Dates: with the browser clock frozen at 23:30 UTC (00:30 Europe/Prague) My Plan, the When grid
 *     and the stored plan use the browser's day, not the UTC day.
 *  5. Sign-out (real server logout) removes the titles and wakes never bring them back. Runs last.
 * Data lives in this spec's own private Area / shared Area (prefix 0-534-) and is closed at the end. */
import {test,expect} from "./fixtures";
import type {Page} from "@playwright/test";
import {DatabaseSync} from "node:sqlite";
import path from "node:path";
import {clickWhenDay,freezeBrowserClock,localDay,monthGrid,openWhen,resetBrowserClock,revealWhenDay} from "./target-when-helpers";
import {closeSpecArea,ensureSpecArea,openTasksIn} from "./target-spec-isolation";
import {PERSONAL_ACCEPTANCE_TIME_ZONE} from "./target-personal-time-zone";

test.skip(process.env.LUMI_TARGET_PERSONAL_ACCEPTANCE_E2E!=="true",
  "requires the isolated real target SQLite and authenticated owner profile");

type Store={directory:string;ownerUserId:string};
const store=JSON.parse(process.env.LUMI_E2E_TARGET_STORE||"null") as Store|null;
const SPEC_AREA="area:e2e:spec:lists-534",SPEC_AREA_TITLE="E2E Seznamy 534";
const withDb=<T>(fn:(db:DatabaseSync)=>T):T=>{
  if(!store)throw Error("real synthetic store required");
  const db=new DatabaseSync(path.join(store.directory,"lumi-target.sqlite"));
  try{db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000");return fn(db);}finally{db.close();}
};
const stamp=()=>Math.random().toString(36).slice(2,8);
/** Documented bound (docs/ROADMAP.md #534): rows of a revoked Area leave the list within two
 * reads + 150 ms of the next read; reads go through the one-at-a-time read queue on a shared CI
 * machine, so the browser bound is 5 s from the wake. */
const ACL_REMOVAL_BOUND_MS=5_000;

test.beforeAll(()=>{if(store)ensureSpecArea(store,SPEC_AREA,SPEC_AREA_TITLE);});
test.afterAll(()=>{
  if(!store)return;
  closeSpecArea(store,SPEC_AREA);
  expect(openTasksIn(store,SPEC_AREA)).toBe(0);
});

/** Ids sort before every pre-seeded row, so the rows are on the first page of every index. */
function seedRows(kind:"project"|"note",t:string,count=3):string[]{
  return withDb(db=>Array.from({length:count},(_,i)=>{
    const title=(kind==="project"?"534 projekt ":"534 poznámka ")+t+" "+i;
    if(kind==="project")db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)").run("0-534-p-"+t+"-"+i,SPEC_AREA,title);
    else db.prepare("INSERT INTO notes(id,area_id,title,body) VALUES (?,?,?,'')").run("0-534-n-"+t+"-"+i,SPEC_AREA,title);
    return title;
  }));
}
/** A shared Area administered by another synthetic identity; the owner is a viewer. */
function seedSharedProject(t:string):{areaId:string;title:string}{
  const admin="owner:e2e:534:"+t,areaId="area:e2e:534:shared:"+t,title="534 sdílený projekt "+t;
  withDb(db=>{
    db.prepare("INSERT INTO identities(id) VALUES (?)").run(admin);
    db.prepare("INSERT INTO workspaces(id,kind,owner_user_id) VALUES (?,'personal',?)").run("workspace:personal:"+admin,admin);
    db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id,system_key) VALUES (?,'Nezařazeno','private',?,?,'unassigned')")
      .run("area:unassigned:"+admin,"workspace:personal:"+admin,admin);
    db.prepare("INSERT INTO workspaces(id,kind,owner_user_id) VALUES (?,'shared',?)").run("workspace:e2e:534:"+t,admin);
    db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id) VALUES (?,'Sdílená 534','shared',?,?)")
      .run(areaId,"workspace:e2e:534:"+t,admin);
    db.prepare("INSERT INTO area_members(area_id,user_id,role) VALUES (?,?,'admin')").run(areaId,admin);
    db.prepare("INSERT INTO area_members(area_id,user_id,role) VALUES (?,?,'viewer')").run(areaId,store!.ownerUserId);
    db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)").run("0-534-s-"+t,areaId,title);
  });
  return {areaId,title};
}

type Sample={state:string;present:number;sidebar:number};
/** Samples the list every 250 ms AND records every DOM mutation that shows a non-ready state or loses
 * a title. Content-free besides the counts. */
async function startSampler(page:Page,titles:string[]){
  await page.evaluate(titles=>{
    const w=window as unknown as {__s534:{samples:Sample[];drops:Sample[];timer:number;observer:MutationObserver}};
    type Sample={state:string;present:number;sidebar:number};
    const snap=():Sample=>{
      const list=document.querySelector('[data-testid="target-scope-list"]');
      const text=list?.textContent??"";
      const side=document.querySelector('[data-testid="target-sidebar-projects"]')?.textContent??"";
      return {state:list?.getAttribute("data-state")??"missing",
        present:titles.filter(title=>text.includes(title)).length,
        sidebar:titles.filter(title=>side.includes(title)).length};
    };
    const bad=(s:Sample)=>s.state!=="ready"||s.present!==titles.length;
    const state={samples:[snap()],drops:[] as Sample[],timer:0,observer:new MutationObserver(()=>{
      const s=snap();if(bad(s))state.drops.push(s);})};
    state.timer=window.setInterval(()=>{state.samples.push(snap());},250);
    state.observer.observe(document.body,{subtree:true,childList:true,attributes:true,characterData:true});
    w.__s534=state;
  },titles);
}
async function stopSampler(page:Page):Promise<{samples:Sample[];drops:Sample[]}>{
  return page.evaluate(()=>{
    const w=window as unknown as {__s534:{samples:Sample[];drops:Sample[];timer:number;observer:MutationObserver}};
    type Sample={state:string;present:number;sidebar:number};
    window.clearInterval(w.__s534.timer);w.__s534.observer.disconnect();
    return {samples:w.__s534.samples,drops:w.__s534.drops};
  });
}
const indexReads=(page:Page,kind:"project"|"note")=>{
  const seen={n:0};
  page.on("request",r=>{
    if(r.method()==="GET"&&new URL(r.url()).pathname===`/api/target-staging/${kind}-index/global`)seen.n++;
  });
  return seen;
};
/** Returning to the window: focus (and a non-BFCache pageshow) without a hidden phase. */
async function wake(page:Page,pageshow=false){
  await page.evaluate(pageshow=>{
    window.dispatchEvent(new Event("focus"));
    if(pageshow)window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:false}));
  },pageshow);
}
const sleep=(page:Page,ms:number)=>page.waitForTimeout(ms);
/** A ready list read less than WAKE_REWALK_MIN_MS (10 s) ago is not re-read by an ordinary wake. */
const STALE_FOR_WAKE_MS=10_500;

for(const [kind,view] of [["project","Projects"],["note","Notes"]] as const){
  for(const width of kind==="project"?[390,1280]:[1280]){
    test(`#534 ${view}: a wake of the same view never shows a loading state and keeps every row at ${width}px`,async({page})=>{
      test.setTimeout(120_000);
      const titles=seedRows(kind,stamp()+width);
      const reads=indexReads(page,kind);
      await page.setViewportSize({width,height:844});
      await page.goto(`/?view=${view}&scope=personal`);
      const list=page.getByTestId("target-scope-list");
      for(const title of titles)await expect(list).toContainText(title);
      await expect(list).toHaveAttribute("data-state","ready");
      const sidebarShown=kind==="project"&&width===1280&&await page.getByTestId("target-sidebar-projects").isVisible();
      if(sidebarShown)for(const title of titles)await expect(page.getByTestId("target-sidebar-projects")).toContainText(title);
      // A wake right after the read is throttled (no new read: rate-limit budget of the multi-page walk).
      const fresh=reads.n;
      await wake(page);await sleep(page,800);
      expect(reads.n-fresh,"a wake within 10 s of the last read does not re-read").toBe(0);
      await sleep(page,STALE_FOR_WAKE_MS);
      const before=reads.n;
      await startSampler(page,titles);
      // Ordinary returns to the window, then frequent wakes (faster than a read can finish).
      for(let i=0;i<6;i++){await wake(page,i%2===1);await sleep(page,450);}
      for(let i=0;i<12;i++){await wake(page,true);await sleep(page,120);}
      await sleep(page,1500);
      const {samples,drops}=await stopSampler(page);
      // after 10 s the first wake re-reads; the rest of the burst is within 10 s of that read
      expect(reads.n-before,"the wakes really re-read the list from the server").toBeGreaterThanOrEqual(1);
      expect(samples.length).toBeGreaterThanOrEqual(20);
      expect(samples.filter(s=>s.state!=="ready"),"no loading/error state while the same view re-reads").toEqual([]);
      expect(samples.filter(s=>s.present!==titles.length),"every row stays").toEqual([]);
      expect(drops,"no DOM mutation ever showed a non-ready state or dropped a row").toEqual([]);
      if(sidebarShown)expect(samples.filter(s=>s.sidebar!==titles.length),"sidebar titles stay").toEqual([]);
      await expect(list).toHaveAttribute("data-state","ready");
      for(const title of titles)await expect(list).toContainText(title);

      // Privacy is unchanged: a hidden tab removes the titles at once (next frames), a fresh read
      // after the return brings them back.
      const afterHide=await page.evaluate(titles=>new Promise<number>(resolve=>{
        Object.defineProperty(document,"visibilityState",{configurable:true,get:()=>"hidden"});
        document.dispatchEvent(new Event("visibilitychange"));
        requestAnimationFrame(()=>requestAnimationFrame(()=>
          resolve(titles.filter(title=>document.body.textContent?.includes(title)).length)));
      }),titles);
      expect(afterHide,"titles hidden within two frames of the hide").toBe(0);
      await expect(list).toHaveAttribute("data-state","error");
      const readsBeforeReturn=reads.n;
      await page.evaluate(()=>{
        Reflect.deleteProperty(document,"visibilityState");
        document.dispatchEvent(new Event("visibilitychange"));
      });
      for(const title of titles)await expect(list).toContainText(title);
      expect(reads.n,"rows return only through a fresh server read").toBeGreaterThan(readsBeforeReturn);
    });
  }
}

test("#534 Projects: a wake re-walks every loaded page, and \"Načíst další\" waits until that re-read answers",async({page})=>{
  test.setTimeout(150_000);
  const t=stamp();
  // 120 rows: after one "Načíst další" two pages are loaded and more are still available.
  // Ids and titles sort AFTER every other row of this spec, so later tests' first page is not crowded.
  const all=withDb(db=>Array.from({length:120},(_,i)=>{
    const title="534 zz projekt "+t+" "+i;
    db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)").run("0-534-z-"+t+"-"+i,SPEC_AREA,title);
    return title;
  }));
  const reads=indexReads(page,"project");
  try{
    await page.setViewportSize({width:1280,height:844});
    await page.goto("/?view=Projects&scope=personal");
    const list=page.getByTestId("target-scope-list");
    await expect(list).toHaveAttribute("data-state","ready",{timeout:30_000});
    const more=list.getByRole("button",{name:"Načíst další"});
    // exact row titles (textContent concatenates rows without a separator)
    const mine=async()=>{
      const shown=new Set(await list.locator("button,span").evaluateAll(nodes=>nodes.map(n=>n.textContent?.trim()??"")));
      return all.filter(title=>shown.has(title));
    };
    const firstPage=(await mine()).length;
    await expect(more).toBeEnabled({timeout:30_000}); // a mount-time re-read may still be running
    await more.click();
    // the titles of this test that are on the two loaded pages (more than one page's worth)
    await expect.poll(async()=>(await mine()).length,{timeout:30_000}).toBeGreaterThan(firstPage);
    await expect(list).toHaveAttribute("data-state","ready");
    const titles=await mine();
    expect(titles.length).toBeGreaterThan(50);
    await expect(more).toBeVisible();
    // a slow server: every index read takes 1.5 s
    await page.route("**/api/target-staging/project-index/**",async route=>{
      await new Promise(resolve=>setTimeout(resolve,1500));await route.continue();
    });
    await sleep(page,STALE_FOR_WAKE_MS);
    const before=reads.n;
    await startSampler(page,titles);
    await wake(page);
    await sleep(page,300);
    // while the kept rows are re-read, load more is disabled (a click would cancel the re-read and fail)
    await expect(more).toBeDisabled();
    await expect.poll(()=>reads.n-before,{timeout:30_000,message:"the wake re-walks both loaded pages"}).toBeGreaterThanOrEqual(2);
    await expect(more).toBeEnabled({timeout:30_000});
    await sleep(page,500);
    const {samples,drops}=await stopSampler(page);
    expect(samples.filter(s=>s.state!=="ready"),"no loading/error state during the multi-page re-read").toEqual([]);
    expect(samples.filter(s=>s.present!==titles.length),"every loaded row stays").toEqual([]);
    expect(drops).toEqual([]);
    await page.unroute("**/api/target-staging/project-index/**");
  }finally{
    // later tests read the first page: this test's 120 rows must not crowd it
    withDb(db=>db.prepare("UPDATE projects SET status='completed',completed_at_ms=? WHERE id LIKE ? AND status='open'")
      .run(Date.now(),"0-534-z-"+t+"-%"));
  }
});

test("#534 Area access removal: the revoked shared row leaves the list within the documented bound",async({page})=>{
  test.setTimeout(120_000);
  const t=stamp();
  const shared=seedSharedProject(t);
  const own=seedRows("project",t,1);
  await page.setViewportSize({width:1280,height:844});
  await page.goto("/?view=Projects&scope=all");
  const list=page.getByTestId("target-scope-list");
  await expect(list).toContainText(shared.title);
  await expect(list).toContainText(own[0]);
  await expect(list).toHaveAttribute("data-state","ready");
  // Remove the owner's access (the ACL / policy change), then return to the window.
  withDb(db=>db.prepare("DELETE FROM area_members WHERE area_id=? AND user_id=?").run(shared.areaId,store!.ownerUserId));
  // (an ordinary wake re-reads a list older than 10 s; the 60 s ACL tick covers fresher ones)
  await sleep(page,STALE_FOR_WAKE_MS);
  const started=Date.now();
  await wake(page);
  await expect(list).not.toContainText(shared.title,{timeout:ACL_REMOVAL_BOUND_MS});
  const elapsed=Date.now()-started;
  expect(elapsed,"revoked row gone within "+ACL_REMOVAL_BOUND_MS+" ms").toBeLessThanOrEqual(ACL_REMOVAL_BOUND_MS);
  // The authorized rest re-appears from the fresh read; the revoked title never comes back.
  await expect(list).toContainText(own[0]);
  for(let i=0;i<5;i++){await wake(page,true);await sleep(page,400);
    expect(await list.textContent()).not.toContain(shared.title);}
  test.info().annotations.push({type:"acl-removal-ms",description:String(elapsed)});
});

test("#534 dates follow the browser's Europe/Prague day with the clock frozen at 23:30 UTC (00:30 Prague)",async({page})=>{
  test.setTimeout(120_000);
  try{
    // The 23:30 UTC instant closest to now (at most ~12 h away from the server clock).
    const now=new Date();
    const base=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()-(now.getUTCHours()<12?1:0),23,30));
    const frozen=await freezeBrowserClock(page,base.toISOString());
    const utcDay=new Date(frozen).toISOString().slice(0,10);
    expect(localDay(0),"00:30 in Prague is already the next calendar day").not.toBe(utcDay);
    expect(localDay(-1)).toBe(utcDay);
    expect(withDb(db=>(db.prepare("SELECT time_zone FROM personal_notification_settings WHERE user_id=?")
      .get(store!.ownerUserId) as {time_zone:string}).time_zone)).toBe(PERSONAL_ACCEPTANCE_TIME_ZONE);
    const t=stamp(),title="534 datum "+t,id="0-534-d-"+t;
    withDb(db=>{
      db.prepare("INSERT INTO tasks(id,area_id,title) VALUES (?,?,?)").run(id,SPEC_AREA,title);
      db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES (?,?,?)").run(store!.ownerUserId,id,localDay(0));
    });
    await page.setViewportSize({width:1280,height:844});
    await page.goto("/?view=MyPlanPreview&scope=personal");
    const root=page.getByTestId("target-my-plan");
    await expect(root).toBeVisible();
    expect(await page.evaluate(()=>Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe(PERSONAL_ACCEPTANCE_TIME_ZONE);
    expect(await page.evaluate(()=>Date.now())).toBe(frozen);
    // Planned for the browser's today: shown in "Dnes a dřívější".
    await expect(page.getByRole("region",{name:/^Dnes a dřívější/}).getByText(title,{exact:true})).toBeVisible();
    const popover=await openWhen(page,root,title);
    expect(await popover.locator(".targetWhenDay").first().getAttribute("data-day")).toBe(monthGrid(localDay(0)).monday);
    await expect(popover.locator('[data-day="'+localDay(0)+'"]')).toHaveAttribute("aria-current","date");
    // In a calendar month starting on Monday the preceding UTC day may be outside the grid.
    const pastCell=popover.locator('[data-day="'+utcDay+'"]');
    await expect(popover.getByTestId("target-when-prev")).toBeDisabled();
    if(utcDay<monthGrid(localDay(0)).monday){
      await expect(pastCell).toHaveCount(0);
    }else{
      // A rendered UTC day must be explicitly past and cannot be selected.
      await expect(pastCell).toHaveAttribute("data-past","true");
      await expect(pastCell).toBeDisabled();
    }
    await expect(await revealWhenDay(popover,localDay(1))).toHaveAttribute("aria-label",/Zítra/);
    await clickWhenDay(popover,localDay(3));
    await expect.poll(()=>withDb(db=>(db.prepare("SELECT when_on AS d FROM personal_task_plans WHERE task_id=? AND user_id=?")
      .get(id,store!.ownerUserId) as {d?:string}|undefined)?.d??null)).toBe(localDay(3));
    await expect(root.getByRole("region",{name:/^Dnes a dřívější/})
      .filter({hasNot:page.getByText(title,{exact:true})})).toBeVisible();
  }finally{resetBrowserClock();}
});

// Last: a real logout revokes the shared owner cookie (the fixture signs in again for the next test).
test("#534 sign-out removes the list titles and wakes never bring them back",async({page})=>{
  test.setTimeout(120_000);
  const titles=seedRows("project",stamp());
  await page.setViewportSize({width:1280,height:844});
  await page.goto("/?view=Projects&scope=personal");
  const list=page.getByTestId("target-scope-list");
  for(const title of titles)await expect(list).toContainText(title);
  expect(await page.evaluate(()=>fetch("/api/auth/logout",{method:"POST"}).then(r=>r.status))).toBe(200);
  // Return to the window: the list re-reads (401) and the runtime re-verifies (signed out).
  await wake(page);
  await page.evaluate(()=>window.dispatchEvent(new Event("lumi:auth-signed-in")));
  for(const title of titles)await expect(page.getByText(title)).toHaveCount(0);
  for(let i=0;i<6;i++){
    await wake(page,i%2===0);await sleep(page,400);
    const text=await page.evaluate(()=>document.body.textContent??"");
    for(const title of titles)expect(text,"title back after sign-out").not.toContain(title);
  }
  // Next test's newly issued cookie must be strictly later than the revocation.
  await sleep(page,2100);
});
