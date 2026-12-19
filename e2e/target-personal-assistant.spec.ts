/** #549: real browser -> authenticated target route -> isolated SQLite ->
 * loopback OpenAI-compatible test process. No route mocks or production data. */
import {test,expect} from "./fixtures";
import {signIn} from "./helpers";
import {DatabaseSync} from "node:sqlite";
import {createServer} from "node:http";
import path from "node:path";
import type {Page} from "@playwright/test";

const mode=process.env.LUMI_TARGET_ASSISTANT_E2E;
test.skip(process.env.LUMI_TARGET_PERSONAL_ACCEPTANCE_E2E!=="true"||!["local","nonlocal"].includes(mode??""),
  "isolated opt-in #549 browser scenario only");
const store=JSON.parse(process.env.LUMI_E2E_TARGET_STORE||"null") as
  {directory:string;ownerUserId:string}|null;
const own="Dnes provést syntetický úkol 549";
const foreign="FOREIGN-PRIVATE-TASK-549";
const foreignProject="FOREIGN-PRIVATE-PROJECT-549";
const reply="Dnes máte: "+own;
function seed(){
  if(!store||!process.env.LUMI_E2E_RUN_DIR||
    store.directory!==path.join(process.env.LUMI_E2E_RUN_DIR,"target-store"))throw Error("Missing isolated store");
  const db=new DatabaseSync(path.join(store.directory,"lumi-target.sqlite"));
  try{
    db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000");
    const area=db.prepare("SELECT id FROM areas WHERE owner_user_id=? AND system_key='unassigned'")
      .get(store.ownerUserId) as {id:string};
    const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Prague",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
    db.prepare("INSERT OR IGNORE INTO identities(id) VALUES ('e2e-chat-other')").run();
    db.prepare("INSERT OR IGNORE INTO workspaces(id,kind,owner_user_id) VALUES ('ws-chat-other','personal','e2e-chat-other')").run();
    db.prepare("INSERT OR IGNORE INTO areas(id,title,kind,workspace_id,owner_user_id,system_key) VALUES ('area-chat-other','Other private','private','ws-chat-other','e2e-chat-other','unassigned')").run();
    db.prepare("INSERT OR IGNORE INTO projects(id,area_id,title) VALUES ('project-chat-other','area-chat-other',?)").run(foreignProject);
    db.prepare("INSERT OR IGNORE INTO tasks(id,project_id,title,due_on) VALUES ('task-chat-other','project-chat-other',?,?)").run(foreign,today);
    db.prepare("INSERT OR IGNORE INTO tasks(id,area_id,title,due_on) VALUES ('0-chat-owner',?,?,?)").run(area.id,own,today);
  }finally{db.close();}
}
async function open(page:Page){
  await page.locator(".topbar .aiButton").click();
  const panel=page.getByTestId("target-assistant");
  await expect(panel).toBeVisible();
  await expect(panel.locator("input")).toBeEnabled({timeout:30000});
  return panel;
}
for(const width of [390,1280])for(const theme of ["night","light"] as const){
  test("#549 "+mode+" "+width+" "+theme,async({page,baseURL},testInfo)=>{
    test.setTimeout(150000);
    seed();
    const captured:string[]=[];
    const fake=createServer(async(req,res)=>{
      if(req.method!=="POST"||req.url!=="/v1/chat/completions"){res.writeHead(404);res.end();return;}
      const chunks:Buffer[]=[];
      for await(const chunk of req)chunks.push(Buffer.from(chunk));
      const text=Buffer.concat(chunks).toString("utf8");captured.push(text);
      // Derive the answer from the actual server-built JSON, not a constant
      // detached from the private-data acceptance witness.
      const payload=JSON.parse(text) as {messages:{role:string;content:string}[]};
      const system=payload.messages.find(m=>m.role==="system")?.content??"";
      const raw=system.split("\nBEGIN DATA JSON\n")[1]?.split("\nEND DATA JSON")[0];
      const data=raw?JSON.parse(raw) as {tasks:{title:string;buckets:string[]}[]}:null;
      const task=data?.tasks.find(t=>t.title===own&&t.buckets.includes("today"));
      if(!task||text.includes(foreign)||text.includes(foreignProject)){
        res.writeHead(400);res.end();return;
      }
      res.setHeader("content-type","application/json");
      res.end(JSON.stringify({choices:[{finish_reason:"stop",message:{content:"Dnes máte: "+task.title}}]}));
    });
    await new Promise<void>((resolve,reject)=>{fake.once("error",reject);fake.listen(Number(process.env.LUMI_E2E_ASSISTANT_PORT),"127.0.0.1",resolve);});
    try{
      await page.setViewportSize({width,height:844});
      await page.addInitScript(({theme,origin})=>{if(location.origin===origin)localStorage.setItem("ai-executive-theme",theme);},
        {theme,origin:new URL(baseURL!).origin});
      const legacyRequests:string[]=[];
      page.on("request",req=>{if(new URL(req.url()).pathname==="/api/ai")legacyRequests.push(req.url());});
      await page.goto("/?view=MyPlanPreview&scope=personal");
      await expect(page.getByTestId("target-my-plan")).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme",theme);
      const panel=await open(page);
      const response=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/target-staging/assistant"&&r.request().method()==="POST");
      await panel.getByRole("button",{name:"Dnešní přehled"}).click();
      const answered=await response;
      expect(answered.request().postDataJSON()).toEqual({messages:[{role:"user",content:"Co mám dnes?"}]});
      if(mode==="local"){
        expect(answered.status()).toBe(200);
        await expect(panel.locator(".msg.assistant")).toHaveText(reply);
        expect(captured).toHaveLength(1);
        expect(answered.request().headers()["x-lumi-assistant-generation"]).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(answered.headers()["x-lumi-assistant-context"]).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(captured[0]).toContain(own);
        expect(captured[0]).not.toContain(foreign);
        expect(captured[0]).not.toContain(foreignProject);
        expect(captured[0]).not.toContain("0-chat-owner");
        expect(captured[0]).not.toContain("task-chat-other");
        await expect(panel).not.toContainText(foreign);
        await expect(panel.locator(".aiProposal,.aiUndo")).toHaveCount(0);
        await page.screenshot({path:testInfo.outputPath("assistant-"+theme+"-"+width+".png"),animations:"disabled",scale:"css"});
        await panel.getByRole("button",{name:"Zavřít"}).click();
        // Keep the same page (no navigation/reload), use the actual logout UI.
        if(width===390){
          await page.locator('.mobileNav [data-nav-tab="More"]').click();
          await page.locator('.mobileMore [data-nav-view="Settings"]').click();
        }else await page.locator('.sidebarActions [data-nav-system="Settings"]').click();
        await page.getByRole("button",{name:"Odhlásit se",exact:true}).click();
        await expect(page.locator('.authCard input[type="password"]')).toBeVisible({timeout:30000});
        await expect(page.locator(".assistantPanel")).toHaveCount(0);
        await signIn(page);
        const reopened=await open(page);
        await expect(reopened.locator(".msg")).toHaveCount(0);
        await expect(reopened).not.toContainText(reply);
      }else{
        expect(answered.status()).toBe(503);
        await expect(panel).toContainText("Soukromý lokální model není nastaven.");
        expect(captured).toHaveLength(0);
      }
      expect(legacyRequests).toEqual([]);
    }finally{
      fake.closeAllConnections();
      await new Promise<void>(resolve=>fake.close(()=>resolve()));
    }
  });
}
