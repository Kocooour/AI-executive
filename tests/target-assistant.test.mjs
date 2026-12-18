import assert from "node:assert/strict";
import {test} from "node:test";
import {buildTargetAssistantContext} from "../lib/target-assistant-context.ts";
import {createTargetChat} from "../lib/target-assistant-client.ts";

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
  let resolve;const chat=createTargetChat({current:()=>true,onRefusal:()=>{},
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
  let code;const chat=createTargetChat({current:()=>true,onRefusal:c=>{code=c;},
    fetch:async()=>Response.json({code:"session_revoked"},{status:401})});
  await chat.send("private question");
  assert.deepEqual(chat.snapshot().messages,[]);assert.equal(chat.snapshot().error,"signed_out");
  assert.equal(code,"session_revoked");chat.dispose();
});
