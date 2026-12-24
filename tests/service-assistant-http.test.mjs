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
      {message:"hi",actor:"bob"},{messages:[{role:"user",content:"hi"}]},{message:"a\0b"}])
      assert.equal((await request(payload)).status,400,JSON.stringify(payload).slice(0,40));
    assert.equal(calls,0);
  }finally{globalThis.fetch=originalFetch;}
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
  const connector=createServer(async(req,res)=>{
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
  writeFileSync(tokenFile,"synthetic-connector-token");
  writeFileSync(configFile,JSON.stringify({connectors:[{id:"demo",url:connectorUrl,tokenFile,enabled:true,dailyLimit:5,
    tools:[{name:"demo.read_items",permission:"read",maxResultBytes:512,
      argumentsSchema:{type:"object",additionalProperties:false}}]}]}));
  process.env.AI_EXECUTIVE_CONNECTORS_FILE=configFile;process.env.AI_EXECUTIVE_TOOL_GATEWAY="1";
  let bodies=[],race=()=>{};
  globalThis.fetch=async(target,init)=>{
    if(String(target)===connectorUrl)return originalFetch(target,init);
    assert.match(String(target),/^http:\/\/127\.0\.0\.1:8765\/v1\/chat\/completions$/);
    bodies.push(JSON.parse(init.body));
    if(bodies.length===1)return Response.json({choices:[{finish_reason:"tool_calls",message:{role:"assistant",content:null,
      tool_calls:[{id:"c1",type:"function",function:{name:"demo__read_items",arguments:"{}"}}]}}]});
    race();
    return Response.json({choices:[{finish_reason:"stop",message:{role:"assistant",content:"## Položky\n- **Drogerie**: 910\n- 2 * 3, 2**3 a 3**2"}}]});
  };
  try{
    const res=await request({message:"Kolik to bylo minulý měsíc?"},NEXT_DIRECT);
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
    assert.equal((await request({message:"A předtím?"},NEXT_DIRECT)).status,200);
    assert.deepEqual(bodies[1].messages.slice(1),[
      {role:"user",content:"Kolik to bylo minulý měsíc?"},
      {role:"assistant",content:null,tool_calls:[{id:"earlier-0-0",type:"function",function:{name:"demo__read_items",arguments:"{}"}}]},
      {role:"tool",tool_call_id:"earlier-0-0",content:"(starší výsledek už není k dispozici)"},
      {role:"assistant",content:result.message},{role:"user",content:"A předtím?"}]);
    // The token still decides first, and a change during the tool loop withholds the reply.
    bodies=[];
    assert.equal((await request(undefined,{},null)).status,401);
    assert.equal(bodies.length,0);
    race=()=>f.db.prepare("UPDATE personal_plan_epochs SET revision=revision+1 WHERE user_id='alice'").run();
    const raced=await request();
    assert.equal(raced.status,409);assert.doesNotMatch(await raced.text(),/Drogerie/);
  }finally{
    globalThis.fetch=originalFetch;delete process.env.AI_EXECUTIVE_TOOL_GATEWAY;
    connector.closeAllConnections();await new Promise(resolve=>connector.close(resolve));
  }
});

test("service history: bounded, forgotten after an hour or a changed scope",async()=>{
  const {asMessages,recallExchanges,rememberExchange}=await import("../lib/service-assistant-history.ts");
  const at=minutes=>new Date(Date.UTC(2026,11,24,12,minutes));
  recallExchanges("s0",at(0));
  for(const minute of [1,0])rememberExchange("s0",{question:"asked "+minute,answer:"a",at:at(minute)});
  assert.deepEqual(recallExchanges("s0",at(2)).map(e=>e.question),["asked 0","asked 1"],"order of asking, not of finishing");
  const questions=(scope,now)=>recallExchanges(scope,now).map(e=>e.question);
  assert.deepEqual(questions("s1",at(0)),[]);
  for(let i=0;i<7;i++)rememberExchange("s1",{question:"q"+i,answer:"a"+i,at:at(i)});
  assert.deepEqual(questions("s1",at(7)),["q2","q3","q4","q5","q6"]);
  assert.deepEqual(asMessages(recallExchanges("s1",at(7))).slice(0,2),[{role:"user",content:"q2"},{role:"assistant",content:"a2"}]);
  rememberExchange("s1",{question:"long",answer:"x".repeat(7999),at:at(8)});
  assert.deepEqual(questions("s1",at(9)),[],"an oversized exchange is not kept");
  rememberExchange("s1",{question:"kept",answer:"a",at:at(10)});
  assert.deepEqual(questions("s1",at(70)),["kept"]);
  assert.deepEqual(questions("s1",at(71)),[]);
  rememberExchange("s1",{question:"old scope",answer:"a",at:at(72)});
  assert.deepEqual(questions("s2",at(72)),[]);
  rememberExchange("s1",{question:"late reply",answer:"a",at:at(72)});
  assert.deepEqual(questions("s2",at(72)),[]);assert.deepEqual(questions("s1",at(72)),[]);
});

test("service route remembers completed answers only and drops them when access changes",async()=>{
  const f=fixture();local();const sent=[];let reply="First answer",onModel=()=>{};
  globalThis.fetch=async(_target,init)=>{
    sent.push(JSON.parse(init.body).messages);onModel();
    return Response.json({choices:[{finish_reason:"stop",message:{content:reply}}]});
  };
  const conversation=()=>sent.at(-1).slice(1).map(m=>m.role+":"+m.content);
  try{
    assert.equal((await request({message:"Co mám dnes?"})).status,200);
    assert.deepEqual(conversation(),["user:Co mám dnes?"]);
    assert.doesNotMatch(sent[0][0].content,/Starší zprávy/);
    // A withheld or failed answer is not remembered.
    onModel=()=>f.db.prepare("UPDATE personal_plan_epochs SET revision=revision+1 WHERE user_id='alice'").run();
    assert.equal((await request({message:"Withheld"})).status,409);
    onModel=()=>{};reply="Second answer";
    // A changed task is no reason to forget.
    f.db.prepare("INSERT INTO tasks(id,area_id,project_id,title,assignee_user_id,due_on) SELECT 'history-new',area_id,project_id,'New',assignee_user_id,due_on FROM tasks WHERE assignee_user_id='alice' LIMIT 1").run();
    assert.equal((await request({message:"A zítra?"})).status,200);
    assert.deepEqual(conversation(),["user:Co mám dnes?","assistant:First answer","user:A zítra?"]);
    assert.match(sent.at(-1)[0].content,/Starší zprávy slouží jen k pochopení/);
    f.db.prepare("UPDATE identities SET revocation_epoch=revocation_epoch+1 WHERE id='alice'").run();
    assert.equal((await request({message:"A pak?"})).status,200);
    assert.deepEqual(conversation(),["user:A pak?"]);
  }finally{globalThis.fetch=originalFetch;}
});
