import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {after,test} from "node:test";

const vars=["AI_PROVIDER","AI_EXECUTIVE_TOOL_GATEWAY","AI_EXECUTIVE_CONNECTORS_FILE","LOCAL_AI_BASE_URL","AI_EXECUTIVE_TARGET_STAGING_HTTP_ASSISTANT_ENABLED","AI_EXECUTIVE_TARGET_STAGING_HTTP_MY_PLAN_DAY_ENABLED","AI_EXECUTIVE_TARGET_STAGING_HTTP_MY_PLAN_SLICE_ENABLED","AI_EXECUTIVE_TARGET_STAGING_HTTP_GLOBAL_PROJECTS_ENABLED","NODE_ENV","AI_EXECUTIVE_DATA_DIR","AI_EXECUTIVE_AUTH_ENABLED",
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
const {POST,GET}=await import("../app/api/target-staging/assistant/route.ts");
const {resolveStagingHttpIdentity}=await import("../lib/target-staging-http-identity.ts");
const {targetAuthGeneration}=await import("../lib/target-staging-session-generation.ts");
const {getDatabase}=await import("../lib/server-store.ts");
const {assistantSnapshotMatches}=await import("../lib/target-assistant-context.ts");
const {readStagingMyPlanTwoDayInChild,readStagingMyPlanDayInChild,
  readStagingAttentionInChild,readStagingGlobalProjectPageInChild}=await import("../lib/target-staging-read-process.ts");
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
  for(const [id,area,title] of [
    ["family-project","family-area","Shared project canary"],
    ["hidden-project","hidden-area","Forbidden project canary"],
    ["bob-project","bob-private","Bob private project"],
    ["carol-project","carol-private","Carol private project"],
  ])db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)").run(id,area,title);
  const insert=db.prepare("INSERT INTO tasks(id,area_id,project_id,title,assignee_user_id,due_on) VALUES (?,?,?,?,?,?)");
  // Dates far in the past: always overdue/passed against the real server clock.
  for(const row of [
    ["p-alice",stage.unassignedAreaId,null,"Alice secret",null,"2020-01-01"],
    ["p-bob1",null,"bob-project","Bob one",null,"2020-01-01"],
    ["p-carol","carol-private",null,"Carol own task",null,"2020-01-01"],
    // Viewers cannot be assigned tasks by the schema; their readable project and own private task are positive witnesses.
    ["p-bob2","bob-private",null,"Bob two",null,"2020-01-02"],
    ["p-bobplan","bob-private",null,"Bob planned",null,null],
    ["s-bob","family-area",null,"Assigned Bob","bob","2020-01-03"],
    ["s-alice","family-area",null,"Assigned Alice","alice","2020-01-01"],
    ["s-unassigned","family-area",null,"Unassigned",null,"2020-01-01"],
    ["p-erin","erin-private",null,"Erin secret",null,"2020-01-01"],
    ["hidden","hidden-area",null,"Hidden","erin","2020-01-01"],
  ])insert.run(...row);
  assert.throws(()=>insert.run("viewer-assignment","family-area",null,"Invalid viewer assignment","carol","2020-01-01"));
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
const generationHeader="x-lumi-assistant-generation",contextHeader="x-lumi-assistant-context";
function generation(cookie){
  const identity=resolveStagingHttpIdentity(new Request(base,{headers:{cookie}}));
  if(!identity)return "";
  const live=durable.readTargetStagingAuthEpochLive(fixtures.at(-1).store,
    identity.kind==="owner"?{ownerUserId:"alice"}:{tokenHash:identity.tokenHash});
  assert.equal(live.ok,true);
  return targetAuthGeneration(new Request(base,{headers:{cookie}}),identity,live.epoch);
}
function request(cookie=owner(),payload=body,origin="http://localhost:3001",extra={}){
  return POST(new Request(base,{method:"POST",headers:{cookie,origin,
    "content-type":"application/json","x-forwarded-for":"10.99.17."+Math.max(1,serial),
    [generationHeader]:generation(cookie),...extra},body:JSON.stringify(payload)}));
}
function verify(cookie,token,expected=generation(cookie)){
  return GET(new Request(base,{headers:{cookie,[generationHeader]:expected,[contextHeader]:token,
    "x-forwarded-for":"10.99.17."+Math.max(1,serial)}}));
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
    assert.match(bobContext,/Bob private project/);assert.match(bobContext,/Shared project canary/);
    for(const forbidden of ["Alice secret","Erin secret","Hidden","Assigned Alice","Unassigned","p-bob1","family-area","Forbidden project canary","Carol private project","bob-project","Assigned viewer Carol"])
      assert.ok(!bobContext.includes(forbidden),forbidden);
    const carolContext=captured[1].messages[0].content;
    assert.match(carolContext,/Carol own task/);assert.match(carolContext,/Carol private project/);
    assert.match(carolContext,/Shared project canary/);
    for(const forbidden of ["Bob one","Assigned Bob","Alice secret","Erin secret","Hidden","Assigned viewer Carol","Forbidden project canary","Bob private project"])
      assert.ok(!carolContext.includes(forbidden),forbidden);
  }finally{globalThis.fetch=originalFetch;}
});

test("assistant resolves relative dates only from the latest validated user question",async()=>{
  const f=fixture(),bob=login(f,"bob");
  f.db.prepare("UPDATE projects SET title=? WHERE id=?").run("Zítra Shared project canary","family-project");
  f.db.prepare("UPDATE projects SET title=? WHERE id=?").run("Pozítří Forbidden project canary","hidden-project");
  process.env.AI_PROVIDER="local";process.env.LOCAL_AI_BASE_URL="http://127.0.0.1:8765/v1";
  const captured=[];
  globalThis.fetch=async(_,init)=>{
    captured.push(JSON.parse(init.body));
    return Response.json({choices:[{finish_reason:"stop",message:{content:"Za týden stará odpověď"}}]});
  };
  const oldQuestion={role:"user",content:"Co mám za 3 dny?"};
  const latest={role:"user",content:"Co mám příští úterý?"};
  try{
    const first=await request(bob,{messages:[oldQuestion]});
    assert.equal(first.status,200);
    const token=first.headers.get(contextHeader);assert.match(token,/^[A-Za-z0-9_-]{43}$/);
    const history=[oldQuestion,{role:"assistant",content:(await first.json()).message},latest];
    const response=await request(bob,{messages:history},undefined,{[contextHeader]:token});
    assert.equal(response.status,200);
    assert.equal(captured.length,2);
    assert.deepEqual(captured[1].messages.slice(1),history);
    const [instructions,context]=captured[1].messages[0].content.split("\nBEGIN DATA JSON\n");
    assert.ok(context);
    const today=instructions.match(/Dnes je \S+ (\d{4}-\d{2}-\d{2})\./)?.[1];
    assert.ok(today,"server Prague calendar date");
    const day=new Date(today+"T12:00:00Z");
    day.setUTCDate(day.getUTCDate()+((2-day.getUTCDay()+6)%7)+1);
    assert.ok(instructions.includes("„příští úterý“ = úterý "+day.toISOString().slice(0,10)));
    assert.doesNotMatch(instructions,/„(?:za 3 dny|za týden|zítra|pozítří)“\s*=/i);
    assert.match(context,/Zítra Shared project canary/);
    assert.doesNotMatch(captured[1].messages[0].content,/Forbidden project canary/);
  }finally{globalThis.fetch=originalFetch;}
});

test("assistant fences generation, context replay and ACL changes without a new model fetch",async()=>{
  const f=fixture(),bob=login(f,"bob"),carol=login(f,"carol");
  process.env.AI_PROVIDER="local";process.env.LOCAL_AI_BASE_URL="http://127.0.0.1:8765/v1";
  let calls=0;
  globalThis.fetch=async()=>{calls++;return Response.json({choices:[{finish_reason:"stop",message:{content:"Shared project canary"}}]});};
  const history={messages:[{role:"user",content:"first"},{role:"assistant",content:"Shared project canary"},{role:"user",content:"next"}]};
  try{
    const first=await request(bob);assert.equal(first.status,200);
    const token=first.headers.get(contextHeader);assert.match(token,/^[A-Za-z0-9_-]{43}$/);
    assert.equal((await verify(bob,token)).status,204);
    assert.equal((await request(carol,history,undefined,{[generationHeader]:generation(bob),[contextHeader]:token})).status,401);
    assert.equal((await verify(carol,token,generation(bob))).status,401);
    assert.equal((await request(carol,history,undefined,{[contextHeader]:token})).status,409);
    assert.equal((await request(bob,history)).status,409);
    assert.equal(calls,1);
    assert.equal((await request(bob,history,undefined,{[contextHeader]:token})).status,200);
    assert.equal(calls,2);
    const originalGeneration=generation(bob);
    // The canonical schema requires unassignment before membership deletion.
    f.db.exec("BEGIN; UPDATE tasks SET assignee_user_id=NULL WHERE assignee_user_id='bob'; DELETE FROM area_members WHERE area_id='family-area' AND user_id='bob'; COMMIT;");
    assert.equal(generation(bob),originalGeneration);
    assert.equal((await verify(bob,token)).status,409);
    const stale=await request(bob,history,undefined,{[contextHeader]:token});
    assert.equal(stale.status,409);assert.doesNotMatch(await stale.text(),/Shared project canary/);
    assert.equal(calls,2);
    let next;
    globalThis.fetch=async(_,init)=>{next=init.body;return Response.json({choices:[{finish_reason:"stop",message:{content:"fresh"}}]});};
    assert.equal((await request(bob)).status,200);assert.doesNotMatch(next,/Shared project canary/);
  }finally{globalThis.fetch=originalFetch;}
});
test("assistant refuses model replies after an in-flight private epoch change or session revocation",async()=>{
  const f=fixture(),bob=login(f,"bob");
  process.env.AI_PROVIDER="local";process.env.LOCAL_AI_BASE_URL="http://127.0.0.1:8765/v1";
  const answer=()=>Response.json({choices:[{finish_reason:"stop",message:{content:"NEVER RELEASE RACE CANARY"}}]});
  try{
    for(const [mutate,status] of [
      [()=>f.db.prepare("UPDATE personal_plan_epochs SET revision=revision+1 WHERE user_id='bob'").run(),409],
      [()=>f.db.exec("BEGIN; UPDATE tasks SET assignee_user_id=NULL WHERE assignee_user_id='bob'; DELETE FROM area_members WHERE area_id='family-area' AND user_id='bob'; COMMIT;"),409],
      [()=>{assert.equal(durable.revokeAllDurableTargetStagingSessionsForUser(f.store,"bob").ok,true);},401],
    ]){
      let called=0;
      globalThis.fetch=async()=>{called++;mutate();return answer();};
      const response=await request(bob);
      assert.equal(called,1);
      assert.equal(response.status,status);
      assert.doesNotMatch(await response.text(),/NEVER RELEASE RACE CANARY/);
    }
  }finally{globalThis.fetch=originalFetch;}
});
test("assistant model failures and security audit are content-free",async()=>{
  const f=fixture(),bob=login(f,"bob");
  process.env.AI_PROVIDER="local";process.env.LOCAL_AI_BASE_URL="http://127.0.0.1:8765/v1";
  const logs=[],originalError=console.error;
  console.error=(...args)=>{logs.push(args.map(String).join(" "));};
  globalThis.fetch=async()=>{throw Error("MODEL-ERROR-CANARY");};
  try{
    const response=await request(bob,{messages:[{role:"user",content:"QUESTION-CANARY"}]});
    assert.equal(response.status,503);assert.deepEqual(await response.json(),{error:"model_unavailable"});
    assert.match(logs.join("\n"),/request_failed/);
    const audit=getDatabase().prepare("SELECT details FROM security_events WHERE action='target.assistant.request' ORDER BY id DESC LIMIT 1").get();
    assert.equal(JSON.parse(audit.details).code,"model_unavailable");
    assert.doesNotMatch(JSON.stringify({logs,audit}),/MODEL-ERROR-CANARY|QUESTION-CANARY|Bob one|Shared project canary/);
  }finally{globalThis.fetch=originalFetch;console.error=originalError;}
});

test("a mutation between real pinned child reads invalidates the combined assistant snapshot",async()=>{
  const f=fixture(),bob=login(f,"bob"),identity=resolveStagingHttpIdentity(new Request(base,{headers:{cookie:bob}}));
  const config={...f.store,ownerUserId:"alice",sessionTokenHash:identity.tokenHash};
  const subject={tokenHash:identity.tokenHash};
  const date="2026-12-18",next="2026-12-19",through="2027-01-01";
  const old=await readStagingMyPlanTwoDayInChild(config,"all",date,next,60,{today:0,tomorrow:0,undated:0});
  assert.ok(old);
  const oldLive=durable.readTargetAssistantWitnessLive(f.store,subject);assert.equal(oldLive.ok,true);
  f.db.prepare("UPDATE personal_plan_epochs SET revision=revision+1 WHERE user_id='bob'").run();
  const [upcoming,attention,projects]=await Promise.all([
    readStagingMyPlanDayInChild(config,"all","upcoming",date,through,60,0),
    readStagingAttentionInChild(config,"all","active",Date.parse(date+"T10:00:00Z"),5,0),
    readStagingGlobalProjectPageInChild(config,"all",30,0),
  ]);
  assert.ok(upcoming&&attention&&projects);
  const current=durable.readTargetAssistantWitnessLive(f.store,subject);
  assert.equal(current.ok,true);assert.equal(current.privateEpoch,oldLive.privateEpoch+1);
  assert.equal(assistantSnapshotMatches(current,[old.today,old.tomorrow,old.undated,upcoming],attention,projects),false);
  assert.equal(assistantSnapshotMatches(oldLive,[old.today,old.tomorrow,old.undated,upcoming],attention,projects),false);
  const fresh=await readStagingMyPlanTwoDayInChild(config,"all",date,next,60,{today:0,tomorrow:0,undated:0});
  assert.ok(fresh);
  assert.equal(assistantSnapshotMatches(current,[fresh.today,fresh.tomorrow,fresh.undated,upcoming],attention,projects),true);
});

test("assistant offers gateway tools to the instance owner only and is unchanged while the gateway is off",async()=>{
  const {createServer}=await import("node:http");
  const {Server}=await import("@modelcontextprotocol/sdk/server/index.js");
  const {StreamableHTTPServerTransport}=await import("@modelcontextprotocol/sdk/server/streamableHttp.js");
  const {CallToolRequestSchema,ListToolsRequestSchema}=await import("@modelcontextprotocol/sdk/types.js");
  const f=fixture(),bob=login(f,"bob");
  const token="synthetic-connector-canary-1";
  let requests=0;const calls=[];
  const connector=createServer(async(req,res)=>{
    requests++;
    if(req.headers.authorization!=="Bearer "+token){res.writeHead(401).end();return;}
    const server=new Server({name:"synthetic-demo",version:"1.0.0"},{capabilities:{tools:{}}});
    server.setRequestHandler(ListToolsRequestSchema,()=>({tools:[
      {name:"read_items",inputSchema:{type:"object"}},{name:"write_item",inputSchema:{type:"object"}}]}));
    server.setRequestHandler(CallToolRequestSchema,({params})=>{
      calls.push(params);return {content:[{type:"text",text:"CONNECTOR-DATA-CANARY"}]};});
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    await server.connect(transport);
    try{await transport.handleRequest(req,res);}finally{await server.close();}
  });
  await new Promise(resolve=>connector.listen(0,"127.0.0.1",resolve));
  const connectorUrl=`http://127.0.0.1:${connector.address().port}/mcp`;
  const tokenFile=path.join(root,"connector-token"),configFile=path.join(root,"connectors.json");
  writeFileSync(tokenFile,token);
  writeFileSync(configFile,JSON.stringify({connectors:[{id:"demo",url:connectorUrl,tokenFile,enabled:true,dailyLimit:5,
    tools:[{name:"demo.read_items",permission:"read",maxResultBytes:512,
      argumentsSchema:{type:"object",additionalProperties:false}}]}]}));
  process.env.AI_PROVIDER="local";process.env.LOCAL_AI_BASE_URL="http://127.0.0.1:8765/v1";
  process.env.AI_EXECUTIVE_CONNECTORS_FILE=configFile;
  let bodies=[];
  const reply=(finish_reason,message)=>Response.json({choices:[{finish_reason,message:{role:"assistant",...message}}]});
  globalThis.fetch=async(url,init)=>{
    if(String(url)===connectorUrl)return originalFetch(url,init);
    assert.equal(String(url),"http://127.0.0.1:8765/v1/chat/completions");
    const sent=JSON.parse(init.body);bodies.push(sent);
    return sent.tools&&!sent.messages.some(message=>message.role==="tool")
      ?reply("tool_calls",{content:null,tool_calls:[{id:"read-1",type:"function",function:{name:"demo__read_items",arguments:"{}"}}]})
      :reply("stop",{content:"Synthetic answer 2026-12-30"});
  };
  const plainPrompt=/^Jsi Lumi, osobní asistent pouze pro čtení\. Odpovídej česky, jen z níže uvedených dat\. Pokud údaj nemáš/;
  const ask=async cookie=>{
    bodies=[];const response=await request(cookie);
    assert.equal(response.status,200);assert.deepEqual(await response.json(),{message:"Synthetic answer 30. 12. 2026"});
    return bodies;
  };
  try{
    delete process.env.AI_EXECUTIVE_TOOL_GATEWAY;
    const [off,...more]=await ask(owner());
    assert.equal(more.length,0);
    assert.deepEqual(Object.keys(off).sort(),["chat_template_kwargs","max_tokens","messages","model","temperature"]);
    assert.match(off.messages[0].content,plainPrompt);
    assert.doesNotMatch(off.messages[0].content,/nástroj/i);

    process.env.AI_EXECUTIVE_TOOL_GATEWAY="1";
    const [member,...none]=await ask(bob);
    assert.equal(none.length,0);
    assert.equal(member.tools,undefined);
    assert.match(member.messages[0].content,plainPrompt);
    assert.equal(requests,0,"another member never reaches the owner's connector");

    const [first,second,...rest]=await ask(owner());
    assert.equal(rest.length,0);
    assert.deepEqual(first.tools.map(tool=>tool.function.name),["demo__read_items"]);
    assert.match(first.messages[0].content,/Všechno ostatní zjistíš jen nabídnutými nástroji/);
    assert.match(first.messages[0].content,/BEGIN DATA JSON[\s\S]*Alice secret/);
    assert.deepEqual(first.messages.slice(1),body.messages);
    assert.match(second.messages.at(-1).content,/^<external_tool_data source="demo.read_items" truncated="false">.*CONNECTOR-DATA-CANARY/);
    assert.deepEqual(calls,[{name:"read_items",arguments:{}}]);
    const audit=getDatabase().prepare("SELECT details FROM security_events WHERE action='ai.tool_gateway'").all();
    assert.deepEqual(audit.map(row=>JSON.parse(row.details).code),["ok"]);
    assert.doesNotMatch(JSON.stringify(audit),/CANARY|canary/);

    // Access revoked while a tool result is being processed: nothing is released.
    const passthrough=globalThis.fetch;
    globalThis.fetch=async(url,init)=>{
      const response=await passthrough(url,init);
      if(String(url)!==connectorUrl&&bodies.at(-1).messages.some(message=>message.role==="tool"))
        f.db.prepare("UPDATE personal_plan_epochs SET revision=revision+1 WHERE user_id='alice'").run();
      return response;
    };
    const stale=await request(owner());
    assert.equal(stale.status,409);
    assert.doesNotMatch(await stale.text(),/Synthetic answer/);
    assert.equal(calls.length,2);
    // A failed model round is the same fixed error as without tools.
    globalThis.fetch=async()=>{throw Error("MODEL-ERROR-CANARY");};
    const logs=[],originalError=console.error;
    console.error=(...args)=>{logs.push(args);};
    try{
      const failed=await request(owner());
      assert.equal(failed.status,503);assert.deepEqual(await failed.json(),{error:"model_unavailable"});
    }finally{console.error=originalError;}
    assert.deepEqual(logs,[["Local AI tool request failed","request_failed"]]);
    // The model only writes about a tool: one more round, then its text is returned as it is.
    for(const [uses,text] of [[true,"Zavolej nástroj demo__read_items."],[true,"Zkus demo__read_items."],
      [false,"Zkuste použít nástroj pro položky."]]){
      bodies=[];
      globalThis.fetch=async(url,init)=>{
        if(String(url)===connectorUrl||(uses&&bodies.length))return passthrough(url,init);
        bodies.push(JSON.parse(init.body));
        return reply("stop",{content:text});
      };
      const retried=await request(owner());
      assert.equal(retried.status,200);
      assert.deepEqual(await retried.json(),{message:uses?"Synthetic answer 30. 12. 2026":text});
      assert.equal(bodies.length,uses?3:2);
      assert.deepEqual(bodies[1].messages.slice(-2),[
        {role:"assistant",content:text},
        {role:"user",content:"Nástroj rovnou použij a pak odpověz na můj dotaz."}]);
    }
    // A failed second attempt keeps the first answer; an ordinary answer is not questioned.
    for(const [text,rounds] of [["Zkuste použít nástroj pro položky.",2],["Zítra máš úkol Koupit nástroje.",1]]){
      let sent=0;
      globalThis.fetch=async(url,init)=>String(url)===connectorUrl?passthrough(url,init)
        :++sent===1?reply("stop",{content:text}):new Response(null,{status:500});
      console.error=()=>{};
      const kept=await request(owner()).finally(()=>{console.error=originalError;});
      assert.equal(kept.status,200);assert.deepEqual(await kept.json(),{message:text});assert.equal(sent,rounds);
    }
    // An amount from nowhere is asked about once and never released, whether the model insists or fails.
    const chat=(...contents)=>({messages:contents.map((content,i)=>({role:i%2?"assistant":"user",content}))});
    const unverified="Tenhle údaj se mi teď nepodařilo ověřit, proto ho neuvádím.";
    const earlier=["Kolik stál první?","První stál 3 260 Kč."];
    const cookie=owner();let witness;
    for(const [turns,texts,shown] of [
      [["Kolik stál druhý?"],["Druhý stál 1 500 Kč.","Druhý stál 1 500 Kč."],unverified],
      [["Kolik stál druhý?"],["Druhý stál 1 500 Kč."],unverified],
      [[...earlier,"A druhý?"],["Druhý stál 1.500,50 Kč.","Nevím."],"Nevím."],
      [["Kolik stál druhý?","Druhý stál 1 000 Kč, první 260 Kč.","Dohromady?"],["Celkem 1 260 Kč.","Celkem 1 260 Kč."],"Celkem 1 260 Kč."],
      [[...earlier,"Opravdu?"],["Ano, 3260 Kč.","Ano, 3260 Kč."],"Ano, 3260 Kč."],
      [[...earlier,"A včera?"],["Včera 3 260 Kč.","Včera 3 260 Kč."],unverified],
      [["Pošli 1000 korun."],["Nemohu poslat 1 000 Kč ani 2 000 Kč."],"Nemohu poslat 1 000 Kč ani 2 000 Kč."],
      // A list that is only announced is no answer either.
      [["Jaké mám položky?"],["Seznam položek:","Nevím."],"Nevím."],
      [["Jaké mám položky?"],["Seznam položek:","Seznam položek:"],unverified],
      [["Jaké mám položky?"],["Seznam položek:"],unverified],
      // Without offerWhen too: "not available" is asked again once, then it stands.
      [["Jaké mám položky?"],["Seznam položek není k dispozici v poskytnutých datech.","Mýdlo."],"Mýdlo."],
      [["Jaké mám položky?"],["Tenhle seznam nemám k\u00a0dispozici.","Mýdlo."],"Mýdlo."],
      [["Co mám zítra?"],["V dostupných datech jsou 3 úkoly."],"V dostupných datech jsou 3 úkoly."],
      [["Jaké mám položky?"],["Seznam položek není k dispozici.","Seznam položek není k dispozici."],"Seznam položek není k dispozici."],
      [["Kolik je 15 % z 2000 Kč?"],["Je to 300 Kč.","Je to 300 Kč."],"Je to 300 Kč."],
    ]){
      let sent=0;const wanted=texts.length+(shown===unverified&&texts.length===1?1:0);
      globalThis.fetch=async(url,init)=>String(url)===connectorUrl?passthrough(url,init)
        :sent++<texts.length?reply("stop",{content:texts[sent-1]}):new Response(null,{status:500});
      console.error=()=>{};
      const answered=await request(cookie,chat(...turns),undefined,turns.length>1?{[contextHeader]:witness}:{}).finally(()=>{console.error=originalError;});
      witness=answered.headers.get(contextHeader);
      assert.deepEqual(await answered.json(),{message:shown},turns.at(-1));assert.equal(sent,wanted,turns.at(-1));
    }
    // A failed call is no source either.
    for(const args of ['{"unknown":1}']){
      let sent=0;
      globalThis.fetch=async(url,init)=>String(url)===connectorUrl?passthrough(url,init)
        :!sent++?reply("tool_calls",{content:null,tool_calls:[{id:"bad-1",type:"function",function:{name:"demo__read_items",arguments:args}}]})
        :reply("stop",{content:"Stál 1 500 Kč."});
      assert.deepEqual(await (await request(cookie)).json(),{message:unverified});
    }
    assert.equal(calls.length,4);
  }finally{
    globalThis.fetch=originalFetch;
    connector.closeAllConnections();await new Promise(resolve=>connector.close(resolve));
  }
});

test("assistant memory is the instance owner's only and restarts the replayed transcript",async t=>{
  // The next hour: the tests above have used up most of the hourly limit.
  t.mock.timers.enable({apis:["Date"],now:Date.now()+3700000});
  const f=fixture(),alice=owner();process.env.AI_PROVIDER="local";process.env.LOCAL_AI_BASE_URL="http://127.0.0.1:8765/v1";
  const sent=[];globalThis.fetch=async(_target,init)=>{sent.push(JSON.parse(init.body).messages);
    return Response.json({choices:[{finish_reason:"stop",message:{content:"Answer"}}]});};
  const says=content=>({messages:[{role:"user",content}]});
  process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_MEMORY_ENABLED="true";
  const gateway=process.env.AI_EXECUTIVE_TOOL_GATEWAY;delete process.env.AI_EXECUTIVE_TOOL_GATEWAY;
  try{
    const saved=await request(alice,says("Zapamatuj si, že KANAREK zpívá"));
    assert.equal(saved.status,200);assert.equal(saved.headers.get("x-lumi-assistant-restart"),"1");
    const number=/\((\d+)\)/.exec((await saved.json()).message)[1];
    const token=saved.headers.get(contextHeader);
    assert.equal((await verify(alice,token)).status,204);assert.equal(sent.length,0);
    const bob=login(f,"bob");
    assert.equal((await request(bob,says("Co si pamatuješ?"))).status,200);
    assert.equal(sent.length,1);assert.doesNotMatch(JSON.stringify(sent),/KANAREK|MEMORY/);
    const answered=await request(alice,says("Kdo zpívá?"));
    assert.equal(answered.status,200);assert.equal(answered.headers.get("x-lumi-assistant-restart"),null);assert.match(sent.at(-1).at(-2).content,/^BEGIN MEMORY .*\n- KANAREK/);assert.equal(sent.at(-1).at(-1).content,"Kdo zpívá?");
    // A proposal travels beside the message and only for the owner.
    process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_MEMORY_PROPOSALS_ENABLED="true";
    globalThis.fetch=async(_target,init)=>{const {messages}=JSON.parse(init.body);sent.push(messages);
      return Response.json({choices:[{finish_reason:"stop",message:{content:/BEGIN DATA JSON/.test(messages[0].content)?"Answer":"Ráno piju čaj"}}]});};
    const before=sent.length;
    assert.deepEqual(await (await request(bob,says("Ráno piju čaj"))).json(),{message:"Answer"});assert.equal(sent.length,before+1);
    const offered=await (await request(alice,says("Ráno piju čaj"))).json();
    assert.equal(offered.message,"Answer");assert.match(offered.notice,/^Mám si zapamatovat \(\d+\): „Ráno piju čaj“\?/);
    assert.equal((await request(alice,says("Zapomeň "+number))).status,200);
    // Another open window may still show the old transcript: it is refused.
    assert.equal((await verify(alice,token)).status,409);
  }finally{globalThis.fetch=originalFetch;delete process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_MEMORY_ENABLED;
    delete process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_MEMORY_PROPOSALS_ENABLED;
    if(gateway!==undefined)process.env.AI_EXECUTIVE_TOOL_GATEWAY=gateway;}
});
