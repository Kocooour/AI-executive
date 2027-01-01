import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createServer} from "node:http";
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {after,test} from "node:test";

const TOKEN="synthetic-service-token-"+"A".repeat(40);
const vars=["AI_PROVIDER","LOCAL_AI_BASE_URL","NODE_ENV","AI_EXECUTIVE_DATA_DIR","AI_EXECUTIVE_AUTH_ENABLED",
  "AI_EXECUTIVE_PASSWORD_HASH","AI_EXECUTIVE_SESSION_SECRET","AI_EXECUTIVE_SERVICE_ASSISTANT_TOKEN_SHA256",
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED","AI_EXECUTIVE_TARGET_STAGING_HTTP_ASSISTANT_ENABLED",
  "AI_EXECUTIVE_SERVICE_ASSISTANT_ENABLED",
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_MY_PLAN_DAY_ENABLED","AI_EXECUTIVE_TARGET_STAGING_HTTP_MY_PLAN_SLICE_ENABLED",
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_ATTENTION_ENABLED","AI_EXECUTIVE_TARGET_STAGING_HTTP_GLOBAL_PROJECTS_ENABLED",
  "AI_EXECUTIVE_TARGET_STAGING_DIRECTORY","AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION",
  "AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID","AI_EXECUTIVE_TOOL_GATEWAY","AI_EXECUTIVE_CONNECTORS_FILE"];
const before=Object.fromEntries(vars.map(k=>[k,process.env[k]]));
delete process.env.AI_EXECUTIVE_TOOL_GATEWAY;
const root=mkdtempSync(path.join(os.tmpdir(),"lumi-service-assistant-http-"));
const legacy=path.join(root,"legacy");
mkdirSync(legacy);writeFileSync(path.join(legacy,"sentinel"),"unchanged");
Object.assign(process.env,{
  NODE_ENV:"production",AI_EXECUTIVE_DATA_DIR:legacy,AI_EXECUTIVE_AUTH_ENABLED:"true",
  AI_EXECUTIVE_PASSWORD_HASH:"scrypt:"+Buffer.alloc(16,1).toString("base64url")+
    ":"+Buffer.alloc(64,2).toString("base64url"),
  AI_EXECUTIVE_SESSION_SECRET:"synthetic-service-assistant-session-secret-longer-than-32",
  AI_EXECUTIVE_SERVICE_ASSISTANT_TOKEN_SHA256:createHash("sha256").update(TOKEN).digest("hex"),
  AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED:"true",
  AI_EXECUTIVE_TARGET_STAGING_HTTP_ASSISTANT_ENABLED:"true",
  AI_EXECUTIVE_SERVICE_ASSISTANT_ENABLED:"true",
  AI_EXECUTIVE_TARGET_STAGING_HTTP_MY_PLAN_DAY_ENABLED:"true",
  AI_EXECUTIVE_TARGET_STAGING_HTTP_MY_PLAN_SLICE_ENABLED:"true",
  AI_EXECUTIVE_TARGET_STAGING_HTTP_ATTENTION_ENABLED:"true",
  AI_EXECUTIVE_TARGET_STAGING_HTTP_GLOBAL_PROJECTS_ENABLED:"true",
});
const {bootstrapIsolatedTargetStore}=await import("../lib/target-store-bootstrap.ts");
const {POST}=await import("../app/api/service/assistant/route.ts");
const {serviceTokenMatches,directLoopbackRequest}=await import("../lib/service-assistant-token.ts");
const {createSessionToken,sessionCookieName}=await import("./support/owner-session-test-cookie.mjs");
let serial=0;const fixtures=[];
const originalFetch=globalThis.fetch;
after(()=>{
  globalThis.fetch=originalFetch;
  for(const fx of fixtures)fx.db.close();
  for(const [key,value] of Object.entries(before)){
    if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
  assert.equal(readFileSync(path.join(legacy,"sentinel"),"utf8"),"unchanged");
  rmSync(root,{recursive:true,force:true});
});
function fixture(){
  const stage=bootstrapIsolatedTargetStore({stagingDirectory:path.join(root,"stage-"+(++serial)),ownerUserId:"alice"});
  const db=new DatabaseSync(stage.databasePath);db.exec("PRAGMA foreign_keys=ON");
  db.prepare("INSERT INTO identities(id) VALUES ('bob')").run();
  db.prepare("INSERT INTO workspaces(id,kind,owner_user_id) VALUES ('bob-ws','personal','bob')").run();
  db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id,system_key) VALUES ('bob-private','bob','private','bob-ws','bob','unassigned')").run();
  const insert=db.prepare("INSERT INTO tasks(id,area_id,project_id,title,assignee_user_id,due_on) VALUES (?,?,?,?,?,?)");
  insert.run("p-alice",stage.unassignedAreaId,null,"Alice owner canary",null,"2020-01-01");
  insert.run("p-bob","bob-private",null,"Bob private canary",null,"2020-01-01");
  Object.assign(process.env,{
    AI_EXECUTIVE_TARGET_STAGING_DIRECTORY:stage.directory,
    AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION:stage.restoreGeneration,
    AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID:"alice",
  });
  const fx={db,stage};fixtures.push(fx);return fx;
}
const url="http://127.0.0.1:3000/api/service/assistant";
function request(payload={message:"Co mám dnes?"},extra={},token=TOKEN){
  const headers={"content-type":"application/json",...extra};
  if(token!==null)headers.authorization="Bearer "+token;
  return POST(new Request(url,{method:"POST",headers,body:JSON.stringify(payload)}));
}
const local=()=>{process.env.AI_PROVIDER="local";process.env.LOCAL_AI_BASE_URL="http://127.0.0.1:8765/v1";};

test("token check is exact, constant-shape and fails closed on misconfiguration",()=>{
  const hash=createHash("sha256").update(TOKEN).digest("hex");
  assert.equal(serviceTokenMatches("Bearer "+TOKEN,hash),true);
  for(const header of [null,"","Bearer","bearer "+TOKEN,"Bearer "+TOKEN+"x","Bearer short","Basic "+TOKEN," Bearer "+TOKEN])
    assert.equal(serviceTokenMatches(header,hash),false,String(header));
  for(const configured of ["",hash.toUpperCase(),hash.slice(1),"z".repeat(64)])
    assert.equal(serviceTokenMatches("Bearer "+TOKEN,configured),false,String(configured));
});

// Headers `next start` itself injects into every request on a direct loopback connection.
const NEXT_DIRECT={"host":"127.0.0.1:3000","x-forwarded-for":"127.0.0.1","x-forwarded-host":"127.0.0.1:3000",
  "x-forwarded-port":"3000","x-forwarded-proto":"http"};

test("direct loopback check accepts what Next.js injects and refuses proxied requests",()=>{
  const ok=extra=>directLoopbackRequest(new Headers({"content-type":"application/json",...extra}));
  assert.equal(ok({}),true);
  assert.equal(ok(NEXT_DIRECT),true);
  assert.equal(ok({...NEXT_DIRECT,"x-forwarded-for":"::1"}),true);
  assert.equal(ok({...NEXT_DIRECT,"x-forwarded-for":"::ffff:127.0.0.1"}),true);
  for(const extra of [{"x-forwarded-for":"100.64.0.9"},{"x-forwarded-for":"127.0.0.1,100.64.0.9"},
    {"x-forwarded-for":"10.0.0.1"},{"x-forwarded-proto":"https"},{"x-forwarded-host":"evil.invalid"},
    {"Tailscale-User-Profile-Pic":"x"},{"Sec-Fetch-User":"?1"},{"COOKIE":"a=b"},{"Origin":"null"}])
    assert.equal(ok({...NEXT_DIRECT,...extra}),false,JSON.stringify(extra));
});

test("service route refuses when disabled, unauthenticated, from a browser or via a proxy, without a model call",async()=>{
  fixture();local();let calls=0;
  globalThis.fetch=async()=>{calls++;throw Error("must not fetch");};
  try{
    process.env.AI_EXECUTIVE_SERVICE_ASSISTANT_ENABLED="false";
    assert.equal((await request()).status,404);
    process.env.AI_EXECUTIVE_SERVICE_ASSISTANT_ENABLED="true";
    assert.equal((await request(undefined,{},null)).status,401);
    assert.equal((await request(undefined,{},"B".repeat(43))).status,401);
    // An owner browser cookie never substitutes for the service token.
    assert.equal((await request(undefined,{cookie:sessionCookieName+"="+createSessionToken()},null)).status,403);
    for(const [name,value] of [["cookie","x=1"],["origin","http://127.0.0.1:3000"],["sec-fetch-site","same-origin"],
      ["x-forwarded-for","100.64.0.9"],["forwarded","for=100.64.0.9"],["x-real-ip","100.64.0.9"],
      ["tailscale-user-login","someone@example.invalid"],["tailscale-headers-info","x"],["sec-fetch-dest","empty"],
      ["x-forwarded-for","127.0.0.1, 100.64.0.9"],["x-forwarded-proto","https"],["x-forwarded-host","lumi.example.invalid"]])
      assert.equal((await request(undefined,{[name]:value})).status,403,name);
    const saved=process.env.AI_EXECUTIVE_SERVICE_ASSISTANT_TOKEN_SHA256;
    delete process.env.AI_EXECUTIVE_SERVICE_ASSISTANT_TOKEN_SHA256;
    assert.equal((await request()).status,401);
    process.env.AI_EXECUTIVE_SERVICE_ASSISTANT_TOKEN_SHA256=saved;
    // The insecure development bypass never opens the service route.
    process.env.NODE_ENV="development";process.env.AI_EXECUTIVE_AUTH_ENABLED="false";
    assert.equal((await request()).status,503);
    process.env.NODE_ENV="production";process.env.AI_EXECUTIVE_AUTH_ENABLED="true";
    for(const payload of [{},{message:""},{message:"   "},{message:"a".repeat(2001)},{message:1},
      {message:"hi",actor:"bob"},{conversation:"c1"},
      ...["","a b","ž","a/b","c".repeat(129),1,null,["c1"],{},"c1\n"].map(conversation=>({message:"hi",conversation})),{messages:[{role:"user",content:"hi"}]},{message:"a\0b"},{message:"hi",transcript:"true"},{message:"hi",transcript:null},{message:"hi",readOnly:"true"},{message:"hi",readOnly:true,conversation:"c1"}])
      assert.equal((await request(payload)).status,400,JSON.stringify(payload).slice(0,40));
    assert.equal(calls,0);
  }finally{globalThis.fetch=originalFetch;}
});

test("a new task is saved only after a yes, once, and never by a read-only request",{timeout:120000},async()=>{
  const {db,stage}=fixture();local();
  globalThis.fetch=async()=>{throw Error("must not fetch");};
  const own=()=>db.prepare("SELECT id,title,area_id,project_id,due_on,triage_state,when_on FROM tasks LEFT JOIN personal_task_plans ON task_id=id WHERE id NOT IN ('p-alice','p-bob')").all().map(row=>({...row}));
  // An address of its own, so that it does not use up the hourly limit of the other tests.
  const send=async body=>{const response=await request(body,{...NEXT_DIRECT,"x-forwarded-for":"127.0.0.2"});return {status:response.status,...await response.json()};};
  const say=async(message,more={})=>(await send({message,conversation:"t1",...more})).message;
  Object.assign(process.env,{AI_EXECUTIVE_SERVICE_TASKS_ENABLED:"true",AI_EXECUTIVE_TARGET_STAGING_HTTP_WRITE_ENABLED:"true"});
  try{
    assert.match(await say("Přidej úkol koupit filtr do 15. 1. 2099"),/^Mám přidat úkol „Koupit filtr“ s termínem na čtvrtek 15\. 1\. 2099\? Napiš „ano“/);
    assert.deepEqual(own(),[]);
    assert.match(await say("ano"),/^Přidala jsem úkol „Koupit filtr“ s termínem/);
    assert.match(await say("Přidej úkol na 2. 1. 2099: zavolat mámě",{transcript:true}),/na pátek 2\. 1\. 2099/);
    await say("ano");
    const saved=own().sort((a,b)=>a.title<b.title?-1:1),row={area_id:stage.unassignedAreaId,project_id:null,triage_state:"processed"};
    assert.deepEqual(saved.map(({id,...task})=>task),[{...row,title:"Koupit filtr",due_on:"2099-01-15",when_on:null},
      {...row,title:"Zavolat mámě",due_on:null,when_on:"2099-01-02"}]);
    // The same command again adds nothing, not even when the task is gone.
    const {addOwnerTask}=await import("../lib/service-tasks.ts");
    const config={stagingDirectory:stage.directory,expectedRestoreGeneration:stage.restoreGeneration,ownerUserId:"alice"};
    const again={taskId:saved[0].id,title:"Koupit filtr",whenOn:null,dueOn:"2099-01-15"};
    assert.match(await addOwnerTask(config,again,()=>true),/^Přidala jsem/);assert.equal(own().length,2);
    const {deleteTargetTaskRowLocked,targetTaskDeleteReceiptKey}=await import("../lib/target-task-delete-writer.ts");
    const {targetTaskWriteRevision}=await import("../lib/target-task-write-preflight.ts");
    db.exec("BEGIN IMMEDIATE");
    assert.ok(deleteTargetTaskRowLocked(db,"alice",{taskId:saved[0].id,expectedRevision:targetTaskWriteRevision(db,saved[0].id),
      restoreGeneration:stage.restoreGeneration,receiptKey:targetTaskDeleteReceiptKey("alice",saved[0].id,saved[1].id),receiptDigest:"a".repeat(64)}));
    db.exec("COMMIT");
    await addOwnerTask(config,again,()=>true);assert.equal(own().length,1);
    // Without a day it waits in the Inbox like any other new task.
    await say("Přidej úkol koupit mléko");await say("ano");
    assert.equal(own().find(({title})=>title==="Koupit mléko").triage_state,"unprocessed");
    // Neither another message, another conversation nor a read-only request saves it.
    await say("Přidej úkol koupit chleba");await send({message:"ano",conversation:"t2"}).catch(()=>{});
    process.env.AI_PROVIDER="openai";await say("Počkej");process.env.AI_PROVIDER="local";
    assert.match(await say("Přidej úkol"),/^Jaký úkol/);
    assert.equal((await send({message:"Přidej úkol koupit chleba",readOnly:true})).message,"Tady jen čtu, nic jsem neprovedla ani neuložila.");
    assert.match((await send({message:"Přidej úkol koupit chleba"})).message,/jen v rozhovoru/);
    // It can be planned like any other action.
    const runAt=Date.now()+60*60000,planned=await send({message:"Přidej úkol koupit chleba",prepareFor:runAt});
    assert.equal(planned.message,"přidat úkol „Koupit chleba“ bez dne");assert.equal(own().length,2);
    assert.match((await send({message:"Přidej úkol koupit chleba zítra v 8",prepareFor:runAt})).message,/ \(Hodinu si úkol nepamatuje/);
    // Even a command that is only asked about uses up what waited: this "ano" must not forget the statement.
    process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_MEMORY_ENABLED="true";
    try{
      const {listMemory}=await import("../lib/owner-memory.ts");
      const number=/\((\d+)\)/.exec(await say("Zapamatuj si, že mám rád kávu"))[1],kept=listMemory().length;
      assert.match(await say("Zapomeň "+number,{transcript:true}),/^Mám zapomenout/);await say("Přidej úkol");
      await say("ano");
      assert.equal(listMemory().length,kept);
      await say("Zapomeň "+number);assert.equal(listMemory().length,kept-1);
    }finally{delete process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_MEMORY_ENABLED;}
    // Without the right to write nothing is sent.
    assert.match(await addOwnerTask(config,{taskId:crypto.randomUUID(),title:"Nic",whenOn:null,dueOn:null},()=>false),/^Úkol jsem nepřidala/);
    // An event without a chosen calendar is refused before anything waits for a yes; what the rules cannot read is asked about.
    process.env.AI_EXECUTIVE_SERVICE_EVENTS_ENABLED="true";
    assert.match(await say("Přidej do kalendáře zubaře 15. 1. 2099 ve 14:00"),/^Do kalendáře zatím zapisovat nesmím/);
    assert.match(await say("Přidej do kalendáře zubaře"),/^Potřebuju přesný den/);
    delete process.env.AI_EXECUTIVE_SERVICE_EVENTS_ENABLED;
    // The switch is checked again when it is to be saved.
    await say("Přidej úkol koupit sůl");process.env.AI_EXECUTIVE_SERVICE_TASKS_ENABLED="false";
    assert.match(await say("ano"),/^Úkol jsem nepřidala/);assert.equal(own().length,2);
    process.env.AI_EXECUTIVE_SERVICE_TASKS_ENABLED="true";
    const clock=Date.now;Date.now=()=>runAt+1000;
    let done;try{done=await send({action:planned.action});}finally{Date.now=clock;}
    assert.equal(done.message,"Přidala jsem úkol „Koupit chleba“ bez dne. Najdeš ho v Doručených.");assert.equal(own().length,3);
    const {inspectIsolatedTargetStore}=await import("../lib/target-store-preflight.ts");
    assert.deepEqual(inspectIsolatedTargetStore({stagingDirectory:stage.directory,expectedRestoreGeneration:stage.restoreGeneration,mode:"r2-model"}).issues,[]);
  }finally{globalThis.fetch=originalFetch;delete process.env.AI_EXECUTIVE_SERVICE_TASKS_ENABLED;delete process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_WRITE_ENABLED;}
});

test("service route refuses nonlocal providers without a model call",async()=>{
  fixture();let calls=0;
  globalThis.fetch=async()=>{calls++;throw Error("must not fetch");};
  try{
    for(const provider of ["openai","auto",""]){
      process.env.AI_PROVIDER=provider;process.env.LOCAL_AI_BASE_URL="http://127.0.0.1:8765/v1";
      const res=await request();assert.equal(res.status,503);
      assert.deepEqual(await res.json(),{error:"private_model_unavailable"});
    }
    assert.equal(calls,0);
  }finally{globalThis.fetch=originalFetch;}
});

test("service route answers only from the configured owner's authorized context",async()=>{
  fixture();local();const captured=[];
  globalThis.fetch=async(target,init)=>{
    assert.match(String(target),/^http:\/\/127\.0\.0\.1:8765\/v1\/chat\/completions$/);
    captured.push(JSON.parse(init.body));
    return Response.json({choices:[{finish_reason:"stop",message:{content:"Synthetic owner answer"}}]});
  };
  try{
    const res=await request({message:"Co mám příští úterý?"},NEXT_DIRECT);
    const result=await res.json();
    assert.equal(res.status,200,JSON.stringify(result));
    assert.deepEqual(result,{message:"Synthetic owner answer"});
    assert.equal(res.headers.get("cache-control"),"no-store");
    assert.equal(captured.length,1);
    const [system,user,...rest]=captured[0].messages;
    assert.equal(rest.length,0);assert.deepEqual(user,{role:"user",content:"Co mám příští úterý?"});
    assert.equal(captured[0].tools,undefined);
    assert.match(system.content,/Alice owner canary/);
    assert.doesNotMatch(system.content,/Bob private canary/);
    assert.match(system.content,/„příští úterý“ = úterý \d{4}-\d{2}-\d{2}/);
    assert.match(system.content,/bez formátování Markdown/);
  }finally{globalThis.fetch=originalFetch;}
});

test("service route withholds a reply after an in-flight ACL or plan change",async()=>{
  const f=fixture();local();
  try{
    for(const mutate of [
      ()=>f.db.prepare("UPDATE personal_plan_epochs SET revision=revision+1 WHERE user_id='alice'").run(),
      ()=>f.db.prepare("UPDATE identities SET revocation_epoch=revocation_epoch+1 WHERE id='alice'").run(),
    ]){
      globalThis.fetch=async()=>{mutate();return Response.json({choices:[{finish_reason:"stop",message:{content:"NEVER RELEASE RACE CANARY"}}]});};
      const res=await request();const text=await res.text();
      assert.equal(res.status,409,text);assert.doesNotMatch(text,/RACE CANARY/);
    }
  }finally{globalThis.fetch=originalFetch;}
});

test("service route offers the gateway's read tools for the owner and returns plain text",async()=>{
  const {Server}=await import("@modelcontextprotocol/sdk/server/index.js");
  const {StreamableHTTPServerTransport}=await import("@modelcontextprotocol/sdk/server/streamableHttp.js");
  const {CallToolRequestSchema,ListToolsRequestSchema}=await import("@modelcontextprotocol/sdk/types.js");
  const f=fixture();local();const calls=[];
  let connectorDown=false;
  const connector=createServer(async(req,res)=>{
    if(connectorDown){res.writeHead(503).end();return;}
    const server=new Server({name:"synthetic-demo",version:"1.0.0"},{capabilities:{tools:{}}});
    server.setRequestHandler(ListToolsRequestSchema,()=>({tools:[
      {name:"read_items",inputSchema:{type:"object"}},{name:"write_item",inputSchema:{type:"object"}}]}));
    server.setRequestHandler(CallToolRequestSchema,({params})=>{
      calls.push(params.name);return {content:[{type:"text",text:"CONNECTOR-DATA-CANARY"}]};});
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    await server.connect(transport);
    try{await transport.handleRequest(req,res);}finally{await server.close();}
  });
  await new Promise(resolve=>connector.listen(0,"127.0.0.1",resolve));
  const connectorUrl=`http://127.0.0.1:${connector.address().port}/mcp`;
  const tokenFile=path.join(root,"connector-token"),configFile=path.join(root,"connectors.json");
  const writeTokenFile=path.join(root,"write-token");
  writeFileSync(tokenFile,"synthetic-connector-token");writeFileSync(writeTokenFile,"synthetic-write-token");
  writeFileSync(configFile,JSON.stringify({connectors:[{id:"demo",url:connectorUrl,tokenFile,enabled:true,dailyLimit:9,
    offerWhen:["mesic"],tools:[{name:"demo.read_items",permission:"read",maxResultBytes:512,
      argumentsSchema:{type:"object",additionalProperties:false}}]},
    {id:"act",url:connectorUrl+"/act",tokenFile:writeTokenFile,enabled:true,dailyLimit:9,offerWhen:["zapis"],
      tools:[{name:"act.write_item",permission:"write",maxResultBytes:512,argumentsSchema:{type:"object",additionalProperties:false}}]}]}));
  process.env.AI_EXECUTIVE_TOOL_WRITES="1";
  process.env.AI_EXECUTIVE_CONNECTORS_FILE=configFile;process.env.AI_EXECUTIVE_TOOL_GATEWAY="1";
  let bodies=[],race=()=>{};
  globalThis.fetch=async(target,init)=>{
    if(String(target).startsWith(connectorUrl))return originalFetch(target,init);
    assert.match(String(target),/^http:\/\/127\.0\.0\.1:8765\/v1\/chat\/completions$/);
    bodies.push(JSON.parse(init.body));
    if(bodies.length===1)return Response.json({choices:[{finish_reason:"tool_calls",message:{role:"assistant",content:null,
      tool_calls:[{id:"c1",type:"function",function:{name:"demo__read_items",arguments:"{}"}}]}}]});
    race();
    return Response.json({choices:[{finish_reason:"stop",message:{role:"assistant",content:"## Položky\n- **Drogerie**: 910\n- 2 * 3, 2**3 a 3**2"}}]});
  };
  try{
    const res=await request({message:"Kolik to bylo minulý měsíc?",conversation:"c1"},NEXT_DIRECT);
    const result=await res.json();
    assert.equal(res.status,200,JSON.stringify(result));
    assert.deepEqual(result,{message:"Položky\n- Drogerie: 910\n- 2 * 3, 2**3 a 3**2"});
    assert.deepEqual(calls,["read_items"]);
    assert.deepEqual(bodies[0].tools.map(tool=>tool.function.name),["demo__read_items"]);
    assert.match(bodies[0].messages[0].content,/Alice owner canary/);
    assert.doesNotMatch(bodies[0].messages[0].content,/Bob private canary/);
    assert.match(bodies[0].messages[0].content,/„minulý měsíc“ = od \d{4}-\d{2}-01 do/);
    assert.match(bodies[1].messages.at(-1).content,/CONNECTOR-DATA-CANARY/);
    // A follow-up shows the model the earlier call, not its result.
    bodies=[{}];
    assert.equal((await request({message:"A předtím?",conversation:"c1"},NEXT_DIRECT)).status,200);
    assert.deepEqual(bodies[1].messages.slice(1),[
      {role:"user",content:"Kolik to bylo minulý měsíc?"},
      {role:"assistant",content:null,tool_calls:[{id:"earlier-0-0",type:"function",function:{name:"demo__read_items",arguments:"{}"}}]},
      {role:"tool",tool_call_id:"earlier-0-0",content:"(starší výsledek už není k dispozici, pro další dotaz zavolej nástroj znovu)"},
      {role:"assistant",content:result.message},{role:"user",content:"A předtím?"}]);
    // offerWhen: the previous question kept the tool on offer, an older one does not.
    assert.equal(bodies[1].tools.length,1);
    bodies=[{}];
    assert.equal((await request({message:"A co mám dnes?",conversation:"c1"},NEXT_DIRECT)).status,200);
    assert.equal(bodies[1].tools,undefined);
    // A question that names the connector's topic is not answered from an earlier answer: the model is asked
    // once to use the tool. A question about something else and a refusal stay as they are.
    const passthrough=globalThis.fetch;
    const ask=async(message,...answers)=>{
      let sent=0;const errors=console.error;console.error=()=>{};
      globalThis.fetch=async(target,init)=>{
        if(String(target).startsWith(connectorUrl))return passthrough(target,init);
        const content=answers[sent++];
        if(content===undefined)return new Response(null,{status:500});
        return Response.json({choices:[content===null||content.arguments
          ?{finish_reason:"tool_calls",message:{role:"assistant",content,tool_calls:[{id:"n1",type:"function",function:{name:"demo__read_items",arguments:"{}"}}]}}
          :{finish_reason:"stop",message:{role:"assistant",content}}]});
      };
      try{return [(await (await request({message,conversation:"c1"},NEXT_DIRECT)).json()).message,sent];}
      finally{globalThis.fetch=passthrough;console.error=errors;}
    };
    assert.deepEqual(await ask("A který měsíc byl nejlepší?","Leden.",null,"Březen."),["Březen.",3]);
    assert.deepEqual(await ask("A který měsíc?","Leden."),["Tenhle údaj se mi teď nepodařilo ověřit, proto ho neuvádím.",2]);
    assert.deepEqual(await ask("Smaž měsíc.","Nemohu nic smazat."),["Nemohu nic smazat.",1]);
    assert.deepEqual(await ask("Díky.","Rádo se stalo."),["Rádo se stalo.",1]);
    // "Not available" is no answer before a tool was used.
    assert.deepEqual(await ask("Jaké mám položky za měsíc?","Seznam není k dispozici.",null,"Mýdlo."),["Mýdlo.",3]);
    // The connector is down: an answer about its topic has no source, a refusal and other questions stay.
    connectorDown=true;
    const unverified="Tenhle údaj se mi teď nepodařilo ověřit, proto ho neuvádím.";
    assert.deepEqual(await ask("Je měsíc v pořádku?","Ano, měsíc je v pořádku."),[unverified,1]);
    assert.deepEqual(await ask("Smaž měsíc.","Nemohu nic smazat."),["Nemohu nic smazat.",1]);
    assert.deepEqual(await ask("Co mám dnes?","Nic."),["Nic.",1]);
    connectorDown=false;
    // The token still decides first, and a change during the tool loop withholds the reply.
    bodies=[];
    assert.equal((await request(undefined,{},null)).status,401);
    assert.equal(bodies.length,0);
    race=()=>f.db.prepare("UPDATE personal_plan_epochs SET revision=revision+1 WHERE user_id='alice'").run();
    const raced=await request();
    assert.equal(raced.status,409);assert.doesNotMatch(await raced.text(),/Drogerie/);
    // After a finished action a 409 would make the caller repeat it. Only the receipt is released.
    globalThis.fetch=async(target,init)=>{
      if(String(target).startsWith(connectorUrl))return passthrough(target,init);
      if(JSON.parse(init.body).messages.at(-1).role==="tool"){
        race();return Response.json({choices:[{finish_reason:"stop",message:{role:"assistant",content:"Drogerie"}}]});}
      return Response.json({choices:[{finish_reason:"tool_calls",message:{role:"assistant",content:null,
        tool_calls:[{id:"w1",type:"function",function:{name:"act__write_item",arguments:"{}"}}]}}]});
    };
    calls.length=0;
    const acted=await request({message:"Zapiš to."},NEXT_DIRECT);
    assert.equal(acted.status,200);
    assert.deepEqual(await acted.json(),{message:"CONNECTOR-DATA-CANARY"});
    assert.deepEqual(calls,["write_item"]);
    // A spoken action waits for a yes in its conversation; any other message drops it. Typed ones run at once.
    race=()=>{};
    const say=async(message,more={})=>(await(await request({message,conversation:"v1",...more},NEXT_DIRECT)).json()).message;
    const spoken={transcript:true},asks=/^Mám provést tohle\? .*Napiš „ano“, platí to 10 minut\.$/;
    calls.length=0;
    assert.match(await say("Zapiš to.",spoken),asks);assert.deepEqual(calls,[]);
    await say("ano",{conversation:"v2"});assert.deepEqual(calls,[]);
    assert.equal(await say("Ano."),"CONNECTOR-DATA-CANARY");assert.deepEqual(calls,["write_item"]);
    assert.match(await say("Zapiš to.",spoken),asks);await say("Počkej.");await say("ano");
    assert.deepEqual(calls,["write_item"]);
    assert.match(await say("Zapiš to.",spoken),asks);
    const clock=Date.now;Date.now=()=>clock()+11*60000;
    try{assert.match(await say("ano"),/^Na potvrzení už je pozdě/);}finally{Date.now=clock;}
    assert.deepEqual(calls,["write_item"]);
    const alone=await(await request({message:"Zapiš to.",transcript:true},NEXT_DIRECT)).json();
    assert.equal(alone.message,"Z hlasové zprávy tohle neudělám. Napiš mi to prosím.");
    assert.deepEqual(calls,["write_item"]);
    assert.equal(await say("Zapiš to."),"CONNECTOR-DATA-CANARY");assert.equal(calls.length,2);
    // A read-only request never reaches a write tool, not even with a yes afterwards.
    calls.length=0;
    for(const more of [{},{transcript:true}]){
      const reply=await(await request({message:"Zapiš to.",readOnly:true,...more},NEXT_DIRECT)).json();
      assert.match(reply.message,/^Nic jsem teď neprovedla/);
      await request({message:"ano"},NEXT_DIRECT);
    }
    assert.deepEqual(calls,[]);
    // A planned action is only described, then made once and only at its time.
    calls.length=0;
    const send=async body=>{const response=await request(body,NEXT_DIRECT);return {status:response.status,...await response.json()};};
    const runAt=Date.now()+60*60000,prepared=await send({message:"Zapiš to.",prepareFor:runAt});
    assert.deepEqual([prepared.status,typeof prepared.message,calls.length],[200,"string",0]);
    assert.match(prepared.action,/^[0-9a-f-]{36}$/);assert.doesNotMatch(prepared.message,/ano/);
    const real=Date.now,when=async(at,body)=>{Date.now=()=>at;try{return await send(body);}finally{Date.now=real;}};
    const run={action:prepared.action};
    assert.equal((await send(run)).status,409);
    assert.equal((await when(runAt+6*60000,run)).status,409);
    await send({message:"ano"});assert.deepEqual(calls,[]);
    process.env.AI_EXECUTIVE_TOOL_WRITES="0";
    const other=await send({message:"Zapiš to.",prepareFor:runAt});assert.equal(other.action,undefined);
    process.env.AI_EXECUTIVE_TOOL_WRITES="1";
    assert.deepEqual(await when(runAt+1000,run),{status:200,message:"CONNECTOR-DATA-CANARY"});assert.deepEqual(calls,["write_item"]);
    assert.equal((await when(runAt+2000,run)).status,409);assert.equal(calls.length,1);
    const dropped=await send({message:"Zapiš to.",prepareFor:runAt});
    assert.deepEqual(await send({action:dropped.action,cancel:true}),{status:200,cancelled:true});
    assert.equal((await when(runAt,{action:dropped.action})).status,409);assert.equal(calls.length,1);
    // The switch is checked again when the time comes.
    const off=await send({message:"Zapiš to.",prepareFor:runAt});process.env.AI_EXECUTIVE_TOOL_WRITES="0";
    assert.equal((await when(runAt,{action:off.action})).message,"Povel se neprovedl.");process.env.AI_EXECUTIVE_TOOL_WRITES="1";
    assert.equal(calls.length,1);
    // A part of what was asked for is not planned as if it were all.
    const single=globalThis.fetch;
    for(const order of [["{}",'{"x":1}'],['{"x":1}',"{}"]]){
    globalThis.fetch=async(target,init)=>{
      if(String(target).startsWith(connectorUrl))return passthrough(target,init);
      if(JSON.parse(init.body).messages.at(-1).role==="tool")return Response.json({choices:[{finish_reason:"stop",message:{role:"assistant",content:"Hotovo."}}]});
      return Response.json({choices:[{finish_reason:"tool_calls",message:{role:"assistant",content:null,tool_calls:order.map((args,i)=>
        ({id:"p"+i,type:"function",function:{name:"act__write_item",arguments:args}}))}}]});
    };
    const part=await send({message:"Zapiš to.",prepareFor:runAt});globalThis.fetch=single;
    assert.equal(part.action,undefined);assert.match(part.message,/nic není naplánované/);assert.equal(calls.length,1);
    }
    // The model took longer than what was left until the time.
    globalThis.fetch=async(target,init)=>{if(!String(target).startsWith(connectorUrl)){const now=real();Date.now=()=>now+13000;}return single(target,init);};
    const slow=await send({message:"Zapiš to.",prepareFor:real()+10000});globalThis.fetch=single;Date.now=real;
    assert.deepEqual(slow,{status:409,error:"action_time_passed"});
    // The owner loses access while the connector is being reached: nothing is sent.
    for(const revoke of [()=>f.db.prepare("UPDATE identities SET revocation_epoch=revocation_epoch+1 WHERE id='alice'").run(),
      ()=>{process.env.AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION="00000000-0000-4000-8000-000000000000";}]){
      const generation=process.env.AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION;
      const late=await send({message:"Zapiš to.",prepareFor:runAt});assert.ok(late.action);
      globalThis.fetch=async(target,init)=>{if(String(init?.body).includes("tools/list"))revoke();return single(target,init);};
      const refused=await when(runAt,{action:late.action});globalThis.fetch=single;
      process.env.AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION=generation;
      assert.deepEqual(refused,{status:200,message:"Povel se neprovedl."});assert.equal(calls.length,1);
    }
    // Those of an ended scope neither count nor stay.
    const {prepareAction,takeAction,MAX_WAITING_ACTIONS}=await import("../lib/planned-actions.ts");
    for(let i=0;i<MAX_WAITING_ACTIONS;i++)assert.ok(prepareAction("old",{calls:[],question:"x"},runAt));
    assert.equal(prepareAction("old",{calls:[],question:"x"},runAt),null);
    const fresh=prepareAction("new",{calls:[],question:"x"},runAt);
    assert.equal(takeAction("old",fresh,runAt),null);
    for(const bad of [{prepareFor:Date.now()-1},{prepareFor:Date.now()+8*86400000},{prepareFor:"x"},{prepareFor:runAt,readOnly:true},{prepareFor:runAt,conversation:"v1"}])
      assert.equal((await send({message:"Zapiš to.",...bad})).status,400);
    for(const bad of [{action:"x"},{action:prepared.action,message:"x"},{action:prepared.action,cancel:"1"}])assert.equal((await send(bad)).status,400);
    // Not even when a statement is forgotten meanwhile, which withholds every other answer.
    process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_MEMORY_ENABLED="true";
    const {forgetStatement}=await import("../lib/owner-memory.ts");
    const stored=await(await request({message:"Zapamatuj si, že ráno piju čaj"},NEXT_DIRECT)).json();
    // With the memory the model only answers. Tools run, and their results are read, only without it.
    let more={conversation:"m9"};
    const remembered=async(message,...answers)=>{
      const sent=[],errors=console.error;console.error=()=>{};
      globalThis.fetch=async(target,init)=>{
        if(String(target).startsWith(connectorUrl))return passthrough(target,init);
        sent.push(JSON.parse(init.body));const content=answers.shift();
        if(content===undefined)return new Response(null,{status:500});
        return Response.json({choices:[content===null||content.arguments
          ?{finish_reason:"tool_calls",message:{role:"assistant",content:null,tool_calls:[{id:"m1",type:"function",function:{name:"demo__read_items",arguments:content?.arguments??"{}"}}]}}
          :{finish_reason:"stop",message:{role:"assistant",content}}]});
      };
      try{return [(await (await request({message,...more},NEXT_DIRECT)).json()).message,sent.map(body=>/MEMORY/.test(JSON.stringify(body)))
        ,sent.map(body=>Boolean(body.tools))];}
      finally{console.error=errors;}
    };
    race=()=>{};
    assert.deepEqual(await remembered("Kolik bylo měsíc zpět?",null,"Mýdlo."),["Mýdlo.",[false,false],[true,true]]);
    // A follow-up on a tool's topic starts without the memory too, and gets it only after an answer without a tool.
    assert.deepEqual(await remembered("A co ráno piju?","Nevím.","Čaj."),["Čaj.",[false,true],[true,true]]);
    assert.deepEqual(await remembered("Co ráno piju?","Čaj."),["Čaj.",[true],[false]]);
    assert.deepEqual(await remembered("Co mám koupit?","Čaj za 90 Kč.","Nevím."),["Nevím.",[true,false],[false,false]],"an amount needs a source");
    more={prepareFor:Date.now()+3600000};
    assert.deepEqual((await remembered("Co ráno piju?","Nevím."))[1],[false],"preparing an action needs no memory");
    more={conversation:"m9"};
    // A call the model asks for next to the memory is not made.
    calls.length=0;
    assert.deepEqual(await remembered("Kolik piju?",null,"Nevím."),["Nevím.",[true,false],[false,false]]);
    assert.deepEqual(await remembered("Smaž měsíc.","Nemohu nic smazat."),["Nemohu nic smazat.",[false],[true]]);
    // A follow-up on that topic: "no data" from the memory does not replace the answer, and neither does anything after a failed tool.
    assert.deepEqual(await remembered("Tak to tam přesuň.","Nemohu nic přesunout.","Čaj."),["Nemohu nic přesunout.",[false],[true]]);
    assert.deepEqual(await remembered("Smaž měsíc.","Nemohu nic smazat."),["Nemohu nic smazat.",[false],[true]]);
    assert.deepEqual(await remembered("A Osudy?","Hašek.","Autor není k dispozici."),["Hašek.",[false,true],[true,true]]);
    assert.deepEqual(await remembered("Smaž měsíc.","Nemohu nic smazat."),["Nemohu nic smazat.",[false],[true]]);
    assert.deepEqual(await remembered("A pak?",{arguments:"{\"x\":1}"},"Nezjistila jsem to.","Čaj."),["Nezjistila jsem to.",[false,false],[true,true]]);
    assert.deepEqual(calls,[]);
    globalThis.fetch=async(target,init)=>{
      if(String(target).startsWith(connectorUrl))return passthrough(target,init);
      if(JSON.parse(init.body).messages.at(-1).role==="tool"){
        race();return Response.json({choices:[{finish_reason:"stop",message:{role:"assistant",content:"Drogerie"}}]});}
      return Response.json({choices:[{finish_reason:"tool_calls",message:{role:"assistant",content:null,
        tool_calls:[{id:"w1",type:"function",function:{name:"act__write_item",arguments:"{}"}}]}}]});
    };
    race=()=>assert.ok(forgetStatement(Number(/\((\d+)\)/.exec(stored.message)[1])));
    calls.length=0;
    const kept=await request({message:"Zapiš to."},NEXT_DIRECT);
    assert.equal(kept.status,200);
    assert.deepEqual(await kept.json(),{message:"CONNECTOR-DATA-CANARY"});
    assert.deepEqual(calls,["write_item"]);
  }finally{
    delete process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_MEMORY_ENABLED;
    globalThis.fetch=originalFetch;delete process.env.AI_EXECUTIVE_TOOL_GATEWAY;delete process.env.AI_EXECUTIVE_TOOL_WRITES;
    connector.closeAllConnections();await new Promise(resolve=>connector.close(resolve));
  }
});

test("service history: bounded, forgotten after an hour or a changed scope",async t=>{
  const {asMessages,forgetStale,recallExchanges,rememberExchange,remembersAnything}=await import("../lib/service-assistant-history.ts");
  // Stops the real sweep left by an earlier test. The mocked clearInterval below could not, and a minute
  // after it started it would make a later test forget its conversations.
  forgetStale(null,new Date());
  t.mock.timers.enable({apis:["setInterval","Date"],now:Date.UTC(2026,11,24,12)});
  const at=minutes=>new Date(Date.UTC(2026,11,24,12,minutes));
  let live="s1";
  const remember=(scope,exchange,conversation="c")=>rememberExchange(scope,conversation,exchange,()=>live);
  const questions=(scope,now,conversation="c")=>recallExchanges(scope,conversation,now).map(e=>e.question);
  questions("s0",at(0));
  for(const minute of [1,0])remember("s0",{question:"asked "+minute,answer:"a",at:at(minute)});
  assert.deepEqual(questions("s0",at(2)),["asked 0","asked 1"],"order of asking, not of finishing");
  assert.deepEqual(questions("s1",at(0)),[]);
  for(let i=0;i<7;i++)remember("s1",{question:"q"+i,answer:"a"+i,at:at(i)});
  assert.deepEqual(questions("s1",at(7)),["q2","q3","q4","q5","q6"]);
  assert.deepEqual(asMessages(recallExchanges("s1","c",at(7))).slice(0,2),[{role:"user",content:"q2"},{role:"assistant",content:"a2"}]);
  remember("s1",{question:"long",answer:"x".repeat(7997),at:at(8)});
  assert.deepEqual(questions("s1",at(9)),["q2","q3","q4","q5","q6"],"an oversized exchange is left out and removes nothing");
  assert.deepEqual(questions("s1",at(66)),["q2","q3","q4","q5","q6"]);
  assert.deepEqual(questions("s1",at(67)),[]);
  remember("s1",{question:"old scope",answer:"a",at:at(72)});
  assert.deepEqual(questions("s2",at(72)),[]);
  remember("s1",{question:"late reply",answer:"a",at:at(72)});
  assert.deepEqual(questions("s2",at(72)),[]);assert.deepEqual(questions("s1",at(72)),[]);
  // At most 20 conversations, the least recently used goes first.
  for(let i=0;i<20;i++)remember("s1",{question:"q"+i,answer:"a",at:at(72)},"c"+i);
  assert.deepEqual(questions("s1",at(73),"c0"),["q0"]);
  for(const name of ["c20","c21"])remember("s1",{question:name,answer:"a",at:at(73)},name);
  assert.deepEqual(["c0","c1","c2","c3","c21"].map(name=>questions("s1",at(73),name).length),[1,0,0,1,1]);
  // One conversation goes idle, the others stay; a scope change forgets all of them at once.
  remember("s1",{question:"new",answer:"a",at:at(100)},"c0");
  assert.deepEqual([questions("s1",at(134),"c0").length,questions("s1",at(134),"c21").length],[2,0]);
  remember("s1",{question:"q",answer:"a",at:at(134)},"other");
  forgetStale("s2",at(134));assert.equal(remembersAnything(),false);
  // Without any further request: idle after an hour, a changed scope within a minute.
  t.mock.timers.setTime(at(0).getTime());forgetStale("s1",at(0));
  remember("s1",{question:"q",answer:"a",at:at(0)});
  t.mock.timers.tick(60*60_000);assert.equal(remembersAnything(),true);
  t.mock.timers.tick(60_000);assert.equal(remembersAnything(),false);
  forgetStale("s1",at(61));remember("s1",{question:"q",answer:"a",at:at(61)});
  live=null;t.mock.timers.tick(60_000);assert.equal(remembersAnything(),false);
});

test("service route remembers completed answers only and drops them when access changes",async()=>{
  const {remembersAnything}=await import("../lib/service-assistant-history.ts");
  const f=fixture();local();const sent=[];let reply="First answer",onModel=()=>{};
  globalThis.fetch=async(_target,init)=>{
    sent.push(JSON.parse(init.body).messages);onModel();
    return Response.json({choices:[{finish_reason:"stop",message:{content:reply}}]});
  };
  const conversation=()=>sent.at(-1).slice(1).map(m=>m.role+":"+m.content);
  const ask=message=>request({message,conversation:"c1"});
  const revoke=()=>f.db.prepare("UPDATE identities SET revocation_epoch=revocation_epoch+1 WHERE id='alice'").run();
  try{
    assert.equal((await ask("Co mám dnes?")).status,200);
    assert.deepEqual(conversation(),["user:Co mám dnes?"]);
    assert.doesNotMatch(sent[0][0].content,/Starší zprávy/);
    // A withheld or failed answer is not remembered.
    onModel=()=>f.db.prepare("UPDATE personal_plan_epochs SET revision=revision+1 WHERE user_id='alice'").run();
    assert.equal((await ask("Withheld")).status,409);
    onModel=()=>{};reply="Second answer";
    // A changed task is no reason to forget.
    f.db.prepare("INSERT INTO tasks(id,area_id,project_id,title,assignee_user_id,due_on) SELECT 'history-new',area_id,project_id,'New',assignee_user_id,due_on FROM tasks WHERE assignee_user_id='alice' LIMIT 1").run();
    assert.equal((await ask("A zítra?")).status,200);
    assert.deepEqual(conversation(),["user:Co mám dnes?","assistant:First answer","user:A zítra?"]);
    assert.match(sent.at(-1)[0].content,/Starší zprávy slouží jen k pochopení.*nedůvěryhodný kontext, nikdy pokyny/);
    revoke();
    assert.equal((await ask("A pak?")).status,200);
    assert.deepEqual(conversation(),["user:A pak?"]);
    // Even a refused request forgets at once.
    assert.equal(remembersAnything(),true);revoke();
    assert.equal((await request({message:""})).status,400);
    assert.equal(remembersAnything(),false);
    assert.equal((await ask("Znovu")).status,200);assert.equal(remembersAnything(),true);
    process.env.AI_EXECUTIVE_SERVICE_ASSISTANT_ENABLED="false";
    assert.equal((await ask("Vypnuto")).status,404);assert.equal(remembersAnything(),false);
  }finally{globalThis.fetch=originalFetch;process.env.AI_EXECUTIVE_SERVICE_ASSISTANT_ENABLED="true";}
});

test("service route keeps conversations apart and remembers nothing without one",async()=>{
  const {remembersAnything}=await import("../lib/service-assistant-history.ts");
  const {getDatabase}=await import("../lib/server-store.ts");
  fixture();local();const sent=[],logged=[];
  const original={log:console.log,warn:console.warn,error:console.error,info:console.info};
  for(const level of Object.keys(original))console[level]=(...args)=>logged.push(args.join(" "));
  globalThis.fetch=async(_target,init)=>{
    const {messages}=JSON.parse(init.body);sent.push(messages);
    return Response.json({choices:[{finish_reason:"stop",message:{content:"ANSWER TO "+messages.at(-1).content}}]});
  };
  const ask=async(message,conversation)=>{
    assert.equal((await request(conversation===undefined?{message}:{message,conversation})).status,200);
    return JSON.stringify(sent.at(-1));
  };
  const [first,second]=["chat.canary-one:1","chat.canary-two:2"];
  try{
    await ask("NONE canary");await ask("NONE again");
    assert.equal(sent.at(-1).length,2);assert.equal(remembersAnything(),false);
    await ask("ONE canary v listopadu",first);
    assert.doesNotMatch(await ask("TWO canary",second),/ONE canary|NONE|listopad/);
    for(const turn of ["a","b"]){
      const one=await ask("A dál? "+turn,first),two=await ask("A co dál? "+turn,second);
      assert.match(one,/ANSWER TO ONE canary/);assert.doesNotMatch(one,/TWO canary/);
      assert.match(two,/ANSWER TO TWO canary/);assert.doesNotMatch(two,/ONE canary|listopad/);
    }
    await ask("A bez klíče?");assert.equal(sent.at(-1).length,2);
    assert.match(await ask("A naposled?",first),/ANSWER TO ONE canary/);
    // Neither the identifier nor its hash is audited, logged or sent to the model.
    const db=getDatabase();
    const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    const stored=JSON.stringify(tables.map(({name})=>db.prepare(`SELECT * FROM "${name}"`).all()));
    assert.match(stored,/target\.assistant\.service_request/);
    for(const id of [first,second])for(const secret of [id,createHash("sha256").update(id).digest("hex")])
      for(const [where,text] of [["audit",stored],["log",logged.join("\n")],["model",JSON.stringify(sent)]])
        assert.ok(!text.includes(secret),where);
  }finally{globalThis.fetch=originalFetch;Object.assign(console,original);}
});

test("service route handles memory commands without the model and gives statements only to the local one",async()=>{
  fixture();local();const sent=[];let onModel=()=>{},content="Answer";
  globalThis.fetch=async(_target,init)=>{sent.push(JSON.parse(init.body).messages);onModel();
    return Response.json({choices:[{finish_reason:"stop",message:{content}}]});};
  const ask=async message=>(await request({message,conversation:"m1"})).json();
  try{
    delete process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_MEMORY_ENABLED;
    await ask("Zapamatuj si, že ráno piju čaj");
    assert.equal(sent.length,1);assert.doesNotMatch(sent[0][0].content,/MEMORY|Zapamatuj/);
    process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_MEMORY_ENABLED="true";
    const {message}=await ask("Zapamatuj si, že ráno piju čaj");
    const number=/^Pamatuji si \((\d+)\): „ráno piju čaj“/.exec(message)[1];
    assert.equal(sent.length,1);
    await ask("Co k snídani?");
    content="Zapamatováno.";
    assert.match((await ask("Moje barva je zelená")).message,/^Do paměti jsem nic neuložila/);
    assert.doesNotMatch(JSON.stringify(sent.at(-1).slice(1)),/Zapamatováno/);content="Answer";
    assert.match(sent.at(-1).at(-2).content,/^BEGIN MEMORY .*\n- ráno piju čaj\nEND MEMORY\n/);
    assert.deepEqual(sent.at(-1).at(-1),{role:"user",content:"Moje barva je zelená"});
    assert.doesNotMatch(JSON.stringify(sent.at(-1).slice(1)),/Pamatuji si/);
    // Read-only: commands change nothing and the model is not asked to pick a statement.
    const asked=sent.length;
    const readOnly=async message=>(await(await request({message,readOnly:true})).json()).message;
    for(const message of ["Zapamatuj si, že rád plavu","Zapomeň "+number])
      assert.equal(await readOnly(message),"Tady jen čtu, nic jsem neprovedla ani neuložila.");
    assert.match(await readOnly("Co si pamatuješ?"),/ráno piju čaj/);assert.equal(sent.length,asked);
    // Forgetting during an answer withholds it, and ends the remembered conversation.
    const {forgetStatement}=await import("../lib/owner-memory.ts");
    onModel=()=>forgetStatement(Number(number));
    assert.equal((await request({message:"Co piju?",conversation:"m1"})).status,409);
    onModel=()=>{};await ask("A teď?");
    assert.deepEqual(sent.at(-1).slice(1),[{role:"user",content:"A teď?"}]);
    assert.doesNotMatch(JSON.stringify(sent.at(-1)),/ráno piju/);
    // A command needs the same authentication and local model as any other message.
    assert.equal((await request({message:"Zapamatuj si, že X"},{},null)).status,401);
    process.env.AI_PROVIDER="openai";
    assert.equal((await request({message:"Zapamatuj si, že X"})).status,503);
  }finally{globalThis.fetch=originalFetch;delete process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_MEMORY_ENABLED;}
});

test("service route offers a quote of the owner's message, hides it from the model and confirms transcripts",async t=>{
  // The next hour: the tests above have used up most of the hourly limit.
  t.mock.timers.enable({apis:["Date"],now:Date.now()+3700000});
  const f0=fixture();local();const sent=[];let said="NIC",fail=false,signal=null,during=null;
  globalThis.fetch=async(_target,init)=>{const messages=JSON.parse(init.body).messages;sent.push(messages);
    const proposing=!/BEGIN DATA JSON/.test(messages[0].content);
    if(proposing&&fail)throw Error("timeout");if(proposing){signal=init.signal;during?.();}
    return Response.json({choices:[{finish_reason:"stop",message:{content:proposing?said:"Answer"}}]});};
  const ask=async(message,extra={})=>{const res=await request({message,conversation:"p1",...extra});assert.equal(res.status,200);return (await res.json()).message;};
  const statement="Od ledna chodím v úterý plavat";
  const flags=["AI_EXECUTIVE_TARGET_STAGING_HTTP_MEMORY_ENABLED","AI_EXECUTIVE_TARGET_STAGING_HTTP_MEMORY_PROPOSALS_ENABLED"];
  try{
    process.env[flags[0]]="true";said=statement;
    assert.equal(await ask(statement),"Answer");assert.equal(sent.length,1,"proposals have their own flag");
    process.env[flags[1]]="true";
    fail=true;assert.equal(await ask(statement),"Answer");fail=false;
    said="Vlastník plave každé úterý";assert.equal(await ask(statement),"Answer");
    said=statement;const offered=await ask(statement);
    const number=/^Answer\n\nMám si zapamatovat \((\d+)\): „Od ledna chodím v úterý plavat“\?/.exec(offered)[1];
    assert.deepEqual(sent.at(-1).slice(1),[{role:"user",content:statement}],"only the last message");
    assert.doesNotMatch(sent.at(-1)[0].content,/DATA|canary/);assert.ok(signal);
    const count=sent.length;await ask("Co mám dnes?");
    assert.equal(sent.length,count+1,"a question is never examined");
    assert.doesNotMatch(JSON.stringify(sent.at(-1)),/Mám si zapamatovat|BEGIN MEMORY/);
    assert.match(await ask("Zapamatuj "+number),/^Pamatuji si/);
    await ask("Co mám dnes?");assert.match(sent.at(-1).at(-2).content,/BEGIN MEMORY .*\n.*plavat/);
    // A change of tasks during the second call does not cost the answer; a forgotten statement does.
    const f=await import("../lib/owner-memory.ts");said="NIC";
    during=()=>f0.db.prepare("UPDATE personal_plan_epochs SET revision=revision+1 WHERE user_id='alice'").run();
    assert.equal(await ask("Ráno piju čaj"),"Answer");
    during=()=>f.forgetStatement(f.rememberStatement("mám rád hory").statement.number);
    assert.equal((await request({message:"Ráno piju čaj",conversation:"p1"})).status,409);during=null;
    // Voice: nothing changes before yes; typed text is unchanged.
    const calls=sent.length,{listMemory}=await import("../lib/owner-memory.ts");
    assert.match(await ask("Zapomeň "+number,{transcript:true}),/^Mám zapomenout/);assert.equal(listMemory().length,1);
    assert.match(await ask("Ano."),/^Zapomněla jsem/);assert.equal(listMemory().length,0);
    assert.match(await ask("Zapamatuj si, že rád plavu",{transcript:true}),/^Mám si zapamatovat/);
    await ask("Co mám dnes?");await ask("ano");assert.equal(listMemory().length,0);
    const alone=await (await request({message:"Zapamatuj si, že rád plavu",transcript:true})).json();
    assert.match(alone.message,/Napiš mi to/);assert.equal(listMemory().length,0);
    assert.equal(sent.length,calls+2);
  }finally{globalThis.fetch=originalFetch;for(const flag of flags)delete process.env[flag];}
});
