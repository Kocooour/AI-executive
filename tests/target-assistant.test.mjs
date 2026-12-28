import assert from "node:assert/strict";
import {test} from "node:test";
import {buildTargetAssistantContext} from "../lib/target-assistant-context.ts";
import {createTargetChat} from "../lib/target-assistant-client.ts";

const generation="g".repeat(43),token="t".repeat(43);
const ok=message=>Response.json({message},{headers:{"x-lumi-assistant-context":token}});
const task=(i,title="Task "+i)=>({taskId:"secret-id-"+i,title,projectId:"secret-project",
  areaKind:"private",whenOn:"2026-12-18",dueOn:null,noteBody:"NOTE-BODY-CANARY",email:"private@example.invalid"});
const input=(overrides={})=>({today:[],tomorrow:[],upcoming:[],attention:[],undated:[],
  projects:[{id:"secret-project",title:"Project",areaKind:"private",status:"active",ownerUserId:"PRIVATE-ACTOR"}],
  truncated:false,...overrides});
test("context allowlist excludes identifiers and notes, joins project and deduplicates",()=>{
  const value=input({today:[task(1)],attention:[task(1)],undated:[task(2)]});
  const raw=buildTargetAssistantContext(value),result=JSON.parse(raw);
  assert.equal(result.tasks.length,2);
  assert.deepEqual(result.tasks[0],{title:"Task 1",when:"2026-12-18",due:null,status:"open",
    area:"private",project:"Project",buckets:["today","attention"]});
  for(const secret of ["secret-id","secret-project","NOTE-BODY-CANARY","private@example.invalid","PRIVATE-ACTOR"])
    assert.ok(!raw.includes(secret));
  assert.equal(raw,buildTargetAssistantContext(value));
});
test("context task, project, undated and UTF-8 byte caps",()=>{
  const many=Array.from({length:100},(_,i)=>task(i));
  const result=JSON.parse(buildTargetAssistantContext(input({today:many})));
  assert.equal(result.tasks.length,60);assert.equal(result.truncated,true);
  assert.equal(JSON.parse(buildTargetAssistantContext(input({undated:many}))).tasks.length,10);
  const projects=Array.from({length:40},(_,i)=>({id:String(i),title:"P"+i,areaKind:"private",status:"active"}));
  assert.equal(JSON.parse(buildTargetAssistantContext(input({projects}))).projects.length,30);
  const raw=buildTargetAssistantContext(input({today:many.map((t,i)=>task(i,"Ž".repeat(2000)))}));
  assert.ok(Buffer.byteLength(raw)<=12*1024);assert.equal(JSON.parse(raw).truncated,true);
});
test("conceal, cancel, rotation and late responses cannot resurrect a conversation",async()=>{
  let resolve;const chat=createTargetChat({generation,current:()=>true,onRefusal:()=>{},
    fetch:()=>new Promise(r=>{resolve=r;})});
  const pending=chat.send("private question");assert.equal(chat.snapshot().busy,true);
  chat.suspend();assert.deepEqual(chat.snapshot().messages,[]);assert.equal(chat.snapshot().text,"");
  resolve(Response.json({message:"late private reply"}));await pending;
  chat.resume();assert.deepEqual(chat.snapshot().messages,[]);
  const pending2=chat.send("second");chat.cancel();
  resolve(Response.json({message:"late"}));await pending2;
  assert.equal(chat.snapshot().messages.length,1);assert.equal(chat.snapshot().busy,false);
  chat.dispose();assert.deepEqual(chat.snapshot().messages,[]);
});
test("server refusal clears text and history and reports session",async()=>{
  let code;const chat=createTargetChat({generation,current:()=>true,onRefusal:c=>{code=c;},
    fetch:async()=>Response.json({code:"session_revoked"},{status:401})});
  await chat.send("private question");
  assert.deepEqual(chat.snapshot().messages,[]);assert.equal(chat.snapshot().error,"signed_out");
  assert.equal(code,"session_revoked");chat.dispose();
});

test("generation and context MAC fence replay; cookie is reverified before display",async()=>{
  const requests=[];let valid=true;
  const chat=createTargetChat({generation,current:()=>true,onRefusal:()=>{},
    fetch:async(_,init)=>{
      requests.push(init);
      if(init.method==="GET")return new Response(null,{status:valid?204:409});
      return ok("shared canary");
    }});
  await chat.send("first");
  assert.equal(chat.snapshot().messages.at(-1).content,"shared canary");
  assert.equal(requests[0].headers["x-lumi-assistant-generation"],generation);
  assert.equal(requests[0].headers["x-lumi-assistant-context"],undefined);
  assert.equal(requests[1].method,"GET");
  assert.equal(requests[1].headers["x-lumi-assistant-context"],token);
  await chat.send("followup");
  assert.equal(requests[2].headers["x-lumi-assistant-context"],token);
  assert.match(requests[2].body,/shared canary/);
  valid=false;await chat.revalidate();
  assert.deepEqual(chat.snapshot().messages,[]);
  assert.equal(chat.snapshot().error,"context_changed");
  await chat.send("fresh");
  assert.deepEqual(JSON.parse(requests[5].body),{messages:[{role:"user",content:"fresh"}]});
  assert.equal(requests[5].headers["x-lumi-assistant-context"],undefined);
  assert.deepEqual(chat.snapshot().messages,[]);
  chat.dispose();
});
test("409 refusal discards previous transcript and generation mismatch on final probe does not show reply",async()=>{
  let posts=0,probes=0,refusalCode;
  const chat=createTargetChat({generation,current:()=>true,onRefusal:code=>{refusalCode=code;},
    fetch:async(_,init)=>{
      if(init.method==="GET")return ++probes===1?new Response(null,{status:204}):Response.json({}, {status:401});
      if(++posts===2)return Response.json({error:"read_stale_reload"},{status:409});
      return ok("old secret");
    }});
  await chat.send("first");assert.equal(chat.snapshot().messages.length,2);
  await chat.send("second");assert.deepEqual(chat.snapshot().messages,[]);
  await chat.send("third");assert.deepEqual(chat.snapshot().messages,[]);
  assert.equal(refusalCode,"unauthorized");chat.dispose();
});

test("failed send keeps the unsent question for retry, but never after sign-out",async()=>{
  let status=409;
  const chat=createTargetChat({generation,current:()=>true,onRefusal:()=>{},
    fetch:async(_,init)=>init.method==="POST"?Response.json({error:status===503?"model_unavailable":"x"},{status}):
      new Response(null,{status:204})});
  chat.setText("Co mám zítra?");await chat.send();
  assert.equal(chat.snapshot().error,"context_changed");
  assert.equal(chat.snapshot().text,"Co mám zítra?");
  assert.deepEqual(chat.snapshot().messages,[]);
  status=503;await chat.send();
  assert.equal(chat.snapshot().error,"model_unavailable");
  assert.equal(chat.snapshot().text,"Co mám zítra?");
  status=401;await chat.send();
  assert.equal(chat.snapshot().error,"signed_out");
  assert.equal(chat.snapshot().text,"");
  chat.dispose();
});

test("cancel during final cookie verification clears checking state and ignores late verification",async()=>{
  let resolveProbe;
  const chat=createTargetChat({generation,current:()=>true,onRefusal:()=>{},
    fetch:async(_,init)=>init.method==="POST"?ok("private reply"):new Promise(resolve=>{resolveProbe=resolve;})});
  const pending=chat.send("first");
  for(let i=0;i<20&&!resolveProbe;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(chat.snapshot().checking,true);
  chat.cancel();assert.equal(chat.snapshot().checking,false);
  assert.equal(chat.snapshot().busy,false);
  resolveProbe(new Response(null,{status:204}));await pending;
  assert.deepEqual(chat.snapshot().messages,[]);
  chat.dispose();
});

test("a server notice is shown under the answer but never sent back",async()=>{
  const sent=[];
  const chat=createTargetChat({generation,current:()=>true,onRefusal:()=>{},
    fetch:async(_,init)=>{
      if(init.method==="GET")return new Response(null,{status:204});
      sent.push(init.body);const {headers}=ok("x");
      return Response.json({message:"reply",notice:"Mám si zapamatovat (3)?"},{headers});
    }});
  await chat.send("first");await chat.send("next");
  assert.equal(chat.snapshot().messages[1].notice,"Mám si zapamatovat (3)?");
  assert.deepEqual(JSON.parse(sent[1]).messages,[{role:"user",content:"first"},{role:"assistant",content:"reply"},{role:"user",content:"next"}]);
  chat.dispose();
});

test("after a memory command the shown transcript is no longer sent back",async()=>{
  const sent=[];let restart=false;
  const chat=createTargetChat({generation,current:()=>true,onRefusal:()=>{},
    fetch:async(_,init)=>{
      if(init.method==="GET")return new Response(null,{status:204});
      sent.push(JSON.parse(init.body).messages.map(m=>m.content));
      const response=ok("reply "+sent.length);
      if(restart)response.headers.set("x-lumi-assistant-restart","1");
      return response;
    }});
  await chat.send("first");restart=true;await chat.send("Zapomeň 1");restart=false;
  await chat.send("next");await chat.send("last");
  assert.deepEqual(sent.slice(2),[["next"],["next","reply 3","last"]]);
  assert.equal(chat.snapshot().messages.length,8);chat.dispose();
});
