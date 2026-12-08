import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import path from "node:path";
import {test} from "node:test";
import {
  QUICK_LINGER_MS,mergeLingering,quickSquareIntent,quickRowWritable,quickCopy,undoAvailable,
} from "../lib/target-task-quick-actions.ts";
import {readMyPlanWhenState} from "../lib/target-staging-my-plan-when-client.ts";

const root=path.join(import.meta.dirname,"..");
const read=file=>readFileSync(path.join(root,file),"utf8");
const row=(taskId,title=taskId)=>({taskId,title,areaId:"a"});

test("#532 lingering completed rows stay in their own group, append once and expire",()=>{
  const now=1_000;
  const tasks=[row("a"),row("b")];
  const lingering=[
    {task:row("c"),group:"today",until:now+QUICK_LINGER_MS},
    {task:row("a"),group:"today",until:now+QUICK_LINGER_MS}, // still in the list: not duplicated
    {task:row("d"),group:"upcoming",until:now+10},           // other group
    {task:row("e"),group:"today",until:now},                 // expired
  ];
  assert.deepEqual(mergeLingering(tasks,lingering,"today",now).map(t=>t.taskId),["a","b","c"]);
  assert.deepEqual(mergeLingering(tasks,lingering,"upcoming",now).map(t=>t.taskId),["a","b","d"]);
  assert.deepEqual(mergeLingering([],[],"today",now),[]);
  // the input list is never mutated
  assert.equal(tasks.length,2);
  assert.equal(QUICK_LINGER_MS,8000);
});

test("#532 a tap re-sends a held command unchanged and never derives the opposite",()=>{
  const base={heldComplete:false,heldUndo:false,lingering:false,busy:false};
  assert.equal(quickSquareIntent(base),"complete");
  assert.equal(quickSquareIntent({...base,heldComplete:true}),"retry");
  assert.equal(quickSquareIntent({...base,heldUndo:true,lingering:true}),"retry-undo");
  assert.equal(quickSquareIntent({...base,lingering:true}),"inert");
  assert.equal(quickSquareIntent({...base,busy:true,heldComplete:true}),"inert");
});

test("#532 rows without a role in their DTO are writable only when private or assigned to me",()=>{
  assert.equal(quickRowWritable({areaKind:"private"}),true);
  assert.equal(quickRowWritable({areaKind:"shared",assignedToMe:true}),true);
  assert.equal(quickRowWritable({areaKind:"shared",assignedToMe:false}),false);
  assert.equal(quickRowWritable({areaKind:"shared"}),false);
  // the assignment implies an editor/admin role in the store (trigger), so the signal is sound
  assert.match(read("lib/target-store-bootstrap.ts"),/assignee must be a shared-area editor or admin/);
});

test("#532 copy tables have identical keys and name the task in every action label",()=>{
  const cs=quickCopy("cs"),en=quickCopy("en");
  assert.deepEqual(Object.keys(cs).sort(),Object.keys(en).sort());
  for(const copy of [cs,en])
    for(const key of ["completeTask","retryComplete","retryUndo","completed","reopened","uncertain","undoUncertain","whenUncertain"])
      assert.match(copy[key]("Nákup"),/Nákup/,key);
  assert.equal(cs.completeTask("X"),"Dokončit úkol: X"); // same accessible name as My Plan
  assert.equal(cs.completed("Hotovo?"),"Úkol dokončen: Hotovo?");
});
test("read failure announces lost Undo only when an Undo was still reachable",()=>{
  for(const copy of [quickCopy("cs"),quickCopy("en")]){
    assert.equal(undoAvailable(copy,[],false,false),false);
    assert.equal(undoAvailable(copy,[copy.whenRetry],false,false),false);
    assert.equal(undoAvailable(copy,[copy.undo],false,false),true);
    assert.equal(undoAvailable(copy,[copy.undoRetry],false,false),true);
    assert.equal(undoAvailable(copy,[],true,false),true);
    assert.equal(undoAvailable(copy,[],false,true),true);
  }
});

const okState=(body,due="2026-12-20")=>new Response(JSON.stringify(body),{status:200,headers:{
  "content-type":"application/json","cache-control":"no-store",...(due===null?{}:{"x-lumi-task-due-on":due})}});
const preview={expectedRevision:"a".repeat(64),expectedPrivateEpoch:1,expectedPlanRevision:null,
  whenOn:"2026-12-10",writeAreaId:"area-1",restoreGeneration:"765e4567-e89b-42d3-a456-426614174000"};

test("#532 readMyPlanWhenState is one same-origin no-store GET and validates the deadline witness",async()=>{
  const calls=[];
  const fetchImpl=async(url,init)=>{calls.push({url,init});return okState({...preview,someday:false});};
  const result=await readMyPlanWhenState({taskId:"t 1",areaId:"area-1"},fetchImpl);
  assert.deepEqual(result,{ok:true,state:{whenOn:"2026-12-10",someday:false,dueOn:"2026-12-20"}});
  assert.equal(calls.length,1);
  assert.equal(calls[0].init.method,"GET");
  assert.equal(calls[0].init.cache,"no-store");
  assert.equal(calls[0].url,"/api/target-staging/task-temporal/personal-when/command?taskId=t+1");
  assert.equal(calls[0].init.body,undefined);
  // "none" means no deadline; Someday without a day
  assert.deepEqual(await readMyPlanWhenState({taskId:"t",areaId:"area-1"},
    async()=>okState({...preview,whenOn:null,someday:true},"none")),
  {ok:true,state:{whenOn:null,someday:true,dueOn:null}});
  // fail closed: missing witness, foreign Area, malformed day, extra field, refusals
  for(const [response,reason] of [
    [okState(preview,null),"invalid-response"],
    [okState({...preview,writeAreaId:"other"}),"invalid-response"],
    [okState({...preview,whenOn:"2026-02-30"}),"invalid-response"],
    [okState({...preview,someday:true}),"invalid-response"],
    [okState({...preview,title:"leak"}),"invalid-response"],
    [okState(preview,"2026-13-01"),"invalid-response"],
    [new Response("{}",{status:403}),"signed-out"],
    [new Response("{}",{status:409}),"stale"],
    [new Response("{}",{status:503}),"unavailable"],
  ])assert.deepEqual(await readMyPlanWhenState({taskId:"t",areaId:"area-1"},async()=>response),{ok:false,reason});
  assert.deepEqual(await readMyPlanWhenState({taskId:"",areaId:"area-1"},async()=>{throw Error("no call");}),
    {ok:false,reason:"invalid-request"});
  assert.deepEqual(await readMyPlanWhenState({taskId:"t",areaId:"area-1"},async()=>{throw TypeError("net");}),
    {ok:false,reason:"offline"});
});

test("#532 the access probe drops cached task state only on a refusal, never on a transient answer",async()=>{
  const {probeMyPlanStatusAccess}=await import("../lib/target-staging-my-plan-status-client.ts");
  const seen=[];
  const answer=(status,headers={"cache-control":"no-store","content-type":"application/json"})=>async(url,init)=>{
    seen.push([url,init.method]);return new Response(status===200?"{}":"{}",{status,headers});
  };
  assert.equal(await probeMyPlanStatusAccess("t1",undefined,answer(200)),"granted");
  assert.equal(await probeMyPlanStatusAccess("t1",undefined,answer(404)),"denied");
  assert.equal(await probeMyPlanStatusAccess("t1",undefined,answer(400)),"transient");
  assert.equal(await probeMyPlanStatusAccess("t1",undefined,answer(401)),"signed-out");
  assert.equal(await probeMyPlanStatusAccess("t1",undefined,answer(403)),"signed-out");
  for(const status of [410,429,500,502,503])
    assert.equal(await probeMyPlanStatusAccess("t1",undefined,answer(status)),"transient",String(status));
  assert.equal(await probeMyPlanStatusAccess("t1",undefined,async()=>{throw new TypeError("offline");}),"transient");
  // an unsafe 200 (cacheable or not JSON) is not proof of access
  assert.equal(await probeMyPlanStatusAccess("t1",undefined,answer(200,{"content-type":"application/json"})),"transient");
  // read-only: only GETs of the status preflight
  assert.ok(seen.every(([url,method])=>method==="GET"&&url.startsWith("/api/target-staging/task-temporal/status?taskId=")));
});
