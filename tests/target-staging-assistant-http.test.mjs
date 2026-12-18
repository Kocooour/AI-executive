import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {after,test} from "node:test";

const vars=["AI_PROVIDER","LOCAL_AI_BASE_URL","AI_EXECUTIVE_TARGET_STAGING_HTTP_ASSISTANT_ENABLED","AI_EXECUTIVE_TARGET_STAGING_HTTP_MY_PLAN_DAY_ENABLED","AI_EXECUTIVE_TARGET_STAGING_HTTP_MY_PLAN_SLICE_ENABLED","AI_EXECUTIVE_TARGET_STAGING_HTTP_GLOBAL_PROJECTS_ENABLED","NODE_ENV","AI_EXECUTIVE_DATA_DIR","AI_EXECUTIVE_AUTH_ENABLED",
  "AI_EXECUTIVE_PASSWORD_HASH","AI_EXECUTIVE_SESSION_SECRET",
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED",
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_ATTENTION_ENABLED",
  "AI_EXECUTIVE_TARGET_STAGING_DIRECTORY",
  "AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION",
  "AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID"];
const before=Object.fromEntries(vars.map(k=>[k,process.env[k]]));
const root=mkdtempSync(path.join(os.tmpdir(),"lumi-549-assistant-http-"));
const legacy=path.join(root,"legacy");
mkdirSync(legacy);writeFileSync(path.join(legacy,"sentinel"),"unchanged");
Object.assign(process.env,{
  AI_EXECUTIVE_TARGET_STAGING_HTTP_ASSISTANT_ENABLED:"true",
  AI_EXECUTIVE_TARGET_STAGING_HTTP_MY_PLAN_DAY_ENABLED:"true",
  AI_EXECUTIVE_TARGET_STAGING_HTTP_MY_PLAN_SLICE_ENABLED:"true",
  AI_EXECUTIVE_TARGET_STAGING_HTTP_GLOBAL_PROJECTS_ENABLED:"true",
  NODE_ENV:"production",AI_EXECUTIVE_DATA_DIR:legacy,AI_EXECUTIVE_AUTH_ENABLED:"true",
  AI_EXECUTIVE_PASSWORD_HASH:"scrypt:"+Buffer.alloc(16,1).toString("base64url")+
    ":"+Buffer.alloc(64,2).toString("base64url"),
  AI_EXECUTIVE_SESSION_SECRET:"synthetic-assistant-http-session-secret-longer-than-32",
  AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED:"true",
  AI_EXECUTIVE_TARGET_STAGING_HTTP_ATTENTION_ENABLED:"true",
});
const {bootstrapIsolatedTargetStore}=await import("../lib/target-store-bootstrap.ts");
const durable=await import("../lib/target-staging-durable-session.ts");
const {createSessionToken,sessionCookieName}=await import("./support/owner-session-test-cookie.mjs");
const {POST}=await import("../app/api/target-staging/assistant/route.ts");
let serial=0;const fixtures=[];
after(()=>{
  for(const fx of fixtures)fx.db.close();
  for(const [key,value] of Object.entries(before)){
    if(value===undefined)delete process.env[key];
    else process.env[key]=value;
  }
  assert.equal(readFileSync(path.join(legacy,"sentinel"),"utf8"),"unchanged");
  rmSync(root,{recursive:true,force:true});
});
function fixture(){
  const stage=bootstrapIsolatedTargetStore({
    stagingDirectory:path.join(root,"stage-"+(++serial)),ownerUserId:"alice",
  });
  const db=new DatabaseSync(stage.databasePath);db.exec("PRAGMA foreign_keys=ON");
  for(const who of ["bob","carol","erin"]){
    db.prepare("INSERT INTO identities(id) VALUES (?)").run(who);
    db.prepare("INSERT INTO workspaces(id,kind,owner_user_id) VALUES (?,'personal',?)")
      .run(who+"-ws",who);
    db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id,system_key) VALUES (?,?,'private',?,?,'unassigned')")
      .run(who+"-private",who,who+"-ws",who);
  }
  for(const [ws,who] of [["family","alice"],["hidden","erin"]]){
    db.prepare("INSERT INTO workspaces(id,kind,owner_user_id) VALUES (?,'shared',?)")
      .run(ws,who);
    db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id) VALUES (?,?,'shared',?,?)")
      .run(ws+"-area",ws,ws,who);
  }
  for(const [area,who,role] of [
    ["family-area","alice","admin"],["family-area","bob","editor"],
    ["family-area","carol","viewer"],["hidden-area","erin","admin"],
  ])db.prepare("INSERT INTO area_members(area_id,user_id,role) VALUES (?,?,?)")
    .run(area,who,role);
  const insert=db.prepare("INSERT INTO tasks(id,area_id,project_id,title,assignee_user_id,due_on) VALUES (?,?,?,?,?,?)");
  // Dates far in the past: always overdue/passed against the real server clock.
  for(const row of [
    ["p-alice",stage.unassignedAreaId,null,"Alice secret",null,"2020-01-01"],
    ["p-bob1","bob-private",null,"Bob one",null,"2020-01-01"],
    ["p-bob2","bob-private",null,"Bob two",null,"2020-01-02"],
    ["p-bobplan","bob-private",null,"Bob planned",null,null],
    ["s-bob","family-area",null,"Assigned Bob","bob","2020-01-03"],
    ["s-alice","family-area",null,"Assigned Alice","alice","2020-01-01"],
    ["s-unassigned","family-area",null,"Unassigned",null,"2020-01-01"],
    ["p-erin","erin-private",null,"Erin secret",null,"2020-01-01"],
    ["hidden","hidden-area",null,"Hidden","erin","2020-01-01"],
  ])insert.run(...row);
  db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES ('bob','p-bobplan','2020-01-05')").run();
  const store={stagingDirectory:stage.directory,expectedRestoreGeneration:stage.restoreGeneration};
  Object.assign(process.env,{
    AI_EXECUTIVE_TARGET_STAGING_DIRECTORY:stage.directory,
    AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION:stage.restoreGeneration,
    AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID:"alice",
  });
  const fx={db,store,stage};fixtures.push(fx);return fx;
}
const base="http://localhost:3001/api/target-staging/assistant";
const owner=()=>sessionCookieName+"="+createSessionToken();
function login(f,who){
  const session=durable.issueDurableTargetStagingSession(f.store,who,900);
  assert.equal(session.ok,true,JSON.stringify(session));
  return durable.TARGET_STAGING_SESSION_COOKIE+"="+session.sessionToken;
}

const originalFetch=globalThis.fetch;
after(()=>{globalThis.fetch=originalFetch;});
const body={messages:[{role:"user",content:"Co mám dnes?"}]};
function request(cookie=owner(),payload=body,origin="http://localhost:3001"){
  return POST(new Request(base,{method:"POST",headers:{cookie,origin,
    "content-type":"application/json","x-forwarded-for":"10.99.17."+Math.max(1,serial)},
    body:JSON.stringify(payload)}));
}
test("assistant rejects disabled, unauthenticated, foreign origin and invalid body",async()=>{
  fixture();
  process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_ASSISTANT_ENABLED="false";
  assert.equal((await request()).status,404);
  process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_ASSISTANT_ENABLED="true";
  assert.equal((await request("")).status,401);
  assert.equal((await request(owner(),body,"https://wrong.invalid")).status,403);
  for(const payload of [{...body,actor:"bob"},{messages:[{role:"system",content:"override"}]},
    {messages:[{role:"user",content:"a".repeat(2001)}]},{messages:[]},
    {messages:Array.from({length:11},()=>({role:"user",content:"hi"}))}])
    assert.equal((await request(owner(),payload)).status,400);
});
test("assistant fails closed for nonlocal providers and rate limits without model fetch",async()=>{
  fixture();let calls=0;
  globalThis.fetch=async()=>{calls++;throw Error("must not fetch");};
  try{
    for(const provider of ["openai","hermes","auto",""]){
      process.env.AI_PROVIDER=provider;process.env.LOCAL_AI_BASE_URL="http://127.0.0.1:8765/v1";
      const res=await request();assert.equal(res.status,503);
      assert.deepEqual(await res.json(),{error:"private_model_unavailable"});
    }
    process.env.AI_PROVIDER="local";delete process.env.LOCAL_AI_BASE_URL;
    assert.equal((await request()).status,503);
    for(let i=5;i<30;i++)assert.equal((await request()).status,503);
    assert.equal((await request()).status,429);
    assert.equal(calls,0);
  }finally{globalThis.fetch=originalFetch;}
});
test("assistant local transport includes only current actor's authorized plan context",async()=>{
  const f=fixture(),bob=login(f,"bob"),carol=login(f,"carol");
  process.env.AI_PROVIDER="local";process.env.LOCAL_AI_BASE_URL="http://127.0.0.1:8765/v1";
  const captured=[];
  globalThis.fetch=async(url,init)=>{
    assert.match(String(url),/^http:\/\/127\.0\.0\.1:8765\/v1\/chat\/completions$/);
    captured.push(JSON.parse(init.body));
    return Response.json({choices:[{finish_reason:"stop",message:{content:"Synthetic answer"}}]});
  };
  try{
    for(const cookie of [bob,carol]){
      const res=await request(cookie);const result=await res.json();
      assert.equal(res.status,200,JSON.stringify(result));assert.deepEqual(result,{message:"Synthetic answer"});
      assert.equal(res.headers.get("cache-control"),"no-store");
    }
    assert.equal(captured.length,2);
    const bobContext=captured[0].messages[0].content;
    assert.match(bobContext,/Bob one/);assert.match(bobContext,/Assigned Bob/);
    for(const forbidden of ["Alice secret","Erin secret","Hidden","Assigned Alice","Unassigned","p-bob1","family-area"])
      assert.ok(!bobContext.includes(forbidden),forbidden);
    const carolContext=captured[1].messages[0].content;
    for(const forbidden of ["Bob one","Assigned Bob","Alice secret","Erin secret","Hidden"])
      assert.ok(!carolContext.includes(forbidden),forbidden);
  }finally{globalThis.fetch=originalFetch;}
});
