/** UI-09e only: mock all item data, test two real destination pages. */
import {test,expect} from "./fixtures";
const index="/target-staging/global-index/preview";
const indexApi="**/api/target-staging/global-index?*";
const indexPage={
  scope:"all" as const,
  items:[
    {kind:"note",item:{id:"n-3",title:"Ověřená poznámka",areaId:"area-shared",areaKind:"shared",projectId:null,revision:4}},
    {kind:"project",item:{id:"p-1",title:"Ověřený projekt",areaId:"area-private",areaKind:"private",status:"open",writable:true}},
    {kind:"task",item:{id:"t-2",title:"Úkol bez detailu",areaId:"area-private",areaKind:"private",projectId:null,status:"open",dueOn:null}},
  ],
  hasMore:false,nextCursor:null,
};
async function setupIndex(page:import("@playwright/test").Page){
  let indexGets=0;
  await page.route(indexApi,route=>{
    indexGets++;
    return route.fulfill({status:200,headers:{"content-type":"application/json","cache-control":"no-store"},body:JSON.stringify(indexPage)});
  });
  return ()=>indexGets;
}

test.skip(process.env.LUMI_INDEX_DETAIL_PREVIEW_E2E!=="true",
  "Cross-preview links require explicit isolated opt-in");
test("UI-09e links need an explicit fresh detail GET, and tasks have no link",async({page})=>{
  let noteGets=0,projectGets=0;
  const indexGets=await setupIndex(page);
  await page.route("**/api/target-staging/notes/n-3",route=>{
    noteGets++;
    return route.fulfill({status:200,headers:{
      "content-type":"application/json","cache-control":"no-store",
    },body:JSON.stringify({note:{
      id:"n-3",title:"Ověřená poznámka",body:"Výhradně ověřený obsah",
      areaId:"area-shared",areaKind:"shared",projectId:null,revision:4,
    }})});
  });
  await page.route("**/api/target-staging/projects/p-1/tasks?*",route=>{
    projectGets++;
    return route.fulfill({status:200,headers:{
      "content-type":"application/json","cache-control":"no-store",
    },body:JSON.stringify({
      project:{id:"p-1",title:"Ověřený projekt",areaId:"area-private",areaKind:"private"},
      tasks:[],hasMore:false,nextCursor:null,
    })});
  });

  await page.goto(index);
  const note=page.getByRole("link",{name:"Otevřít poznámku: Ověřená poznámka"});
  const project=page.getByRole("link",{name:"Otevřít projekt: Ověřený projekt"});
  await expect(note).toHaveAttribute("href","/target-staging/notes/n-3/preview");
  await expect(project).toHaveAttribute("href","/target-staging/projects/p-1/preview");
  await expect(page.getByText("Úkol bez detailu")).toBeVisible();
  await expect(page.getByRole("link",{name:/Úkol bez detailu/})).toHaveCount(0);
  expect(indexGets()).toBe(1);
  expect(noteGets).toBe(0);
  expect(projectGets).toBe(0);

  await note.click();
  await expect(page).toHaveURL(/\/target-staging\/notes\/n-3\/preview$/);
  await expect(page.getByRole("heading",{name:"Detail poznámky"})).toBeVisible();
  await expect(page.locator(".stagingNoteBody")).toHaveCount(0);
  expect(noteGets).toBe(0); // navigation never itself requests note body
  await page.getByRole("button",{name:"Načíst poznámku"}).click();
  await expect(page.locator(".stagingNoteBody")).toHaveText("Výhradně ověřený obsah");
  expect(noteGets).toBe(1);

  await page.goto(index); // independent newly authorized index read
  await expect(page.getByRole("link",{name:"Otevřít projekt: Ověřený projekt"})).toBeVisible();
  expect(indexGets()).toBeGreaterThan(1); // navigating back must reauthorize the index
  await page.getByRole("link",{name:"Otevřít projekt: Ověřený projekt"}).click();
  await expect(page).toHaveURL(/\/target-staging\/projects\/p-1\/preview$/);
  await expect(page.getByRole("heading",{name:"Úkoly projektu"})).toBeVisible();
  await expect(page.getByText("Ověřený projekt")).toHaveCount(0);
  expect(projectGets).toBe(0);
  await page.getByRole("button",{name:"Ověřit a načíst projekt"}).click();
  await expect(page.getByRole("heading",{name:"Ověřený projekt"})).toBeVisible();
  expect(projectGets).toBe(1);
});
test("UI-09e revoked note detail stays absent after following a legitimate index link",async({page})=>{
  await setupIndex(page);
  await page.route("**/api/target-staging/notes/n-3",route=>
    route.fulfill({status:404,headers:{"cache-control":"no-store","content-type":"application/json"},
      body:JSON.stringify({error:"Not found"})}));
  await page.goto(index);
  await page.getByRole("link",{name:"Otevřít poznámku: Ověřená poznámka"}).click();
  await page.getByRole("button",{name:"Načíst poznámku"}).click();
  await expect(page.locator(".stagingNoteBody")).toHaveCount(0);
  await expect(page.locator(".stagingNoteError[role=alert]")).toContainText("Poznámka není dostupná");
});


// Reproduce a fast user's arrival at the server-rendered destination while
// Next's external scripts are still in flight. No timing sleeps, synthetic
// authorization state, or automatic read: the actual UI must stay disabled.
for(const scenario of [
  {kind:"note",url:"/target-staging/notes/n-3/preview",
    endpoint:"**/api/target-staging/notes/n-3",
    button:"Načíst poznámku",content:".stagingNoteBody",expected:"Výhradně ověřený obsah",
    payload:{note:{id:"n-3",title:"Ověřená poznámka",body:"Výhradně ověřený obsah",
      areaId:"area-shared",areaKind:"shared",projectId:null,revision:4}}},
  {kind:"project",url:"/target-staging/projects/p-1/preview",
    endpoint:"**/api/target-staging/projects/p-1/tasks?*",
    button:"Ověřit a načíst projekt",content:".stagingProjectTasks section[aria-label='Autorizovaný detail projektu'] h2",
    expected:"Ověřený projekt",
    payload:{project:{id:"p-1",title:"Ověřený projekt",areaId:"area-private",areaKind:"private"},
      tasks:[],hasMore:false,nextCursor:null}},
] as const){
  test("UI-09e "+scenario.kind+" explicit read waits for client initialization",async({page})=>{
    let gets=0;
    await page.route(scenario.endpoint,route=>{
      expect(route.request().method()).toBe("GET");
      gets++;
      return route.fulfill({status:200,headers:{"content-type":"application/json","cache-control":"no-store"},
        body:JSON.stringify(scenario.payload)});
    });
    let held=0;
    let release!:()=>void;
    const pendingScripts=new Promise<void>(resolve=>{release=resolve;});
    const scripts="**/_next/static/**";
    const hold=async(route:import("@playwright/test").Route)=>{
      if(route.request().resourceType()==="script"){
        held++;
        await pendingScripts;
      }
      await route.continue();
    };
    await page.route(scripts,hold);
    const button=page.getByRole("button",{name:scenario.button,exact:true});
    try{
      // Commit waits only for the document response, not the held scripts.
      await page.goto(scenario.url,{waitUntil:"commit"});
      await expect.poll(()=>held).toBeGreaterThan(0);
      await expect(button).toBeVisible();
      await expect(button).toBeDisabled();
      // Native disabled activation must not queue a read that executes later.
      await button.evaluate(el=>(el as HTMLButtonElement).click());
      await expect(page.locator(scenario.content)).toHaveCount(0);
      expect(gets).toBe(0);
    }finally{
      release();
    }
    await expect(button).toBeEnabled();
    await page.unroute(scripts,hold);
    await expect(page.locator(scenario.content)).toHaveCount(0);
    expect(gets).toBe(0);
    await button.click();
    await expect(page.locator(scenario.content)).toHaveText(scenario.expected);
    expect(gets).toBe(1);
  });
}
