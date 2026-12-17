import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import path from "node:path";
import {test} from "node:test";
import {queuedTargetFetch,targetReadQueueState,URGENT_CHAIN_HOLD_MS} from "../lib/target-read-queue.ts";

const read=file=>readFileSync(path.join(import.meta.dirname,"..",file),"utf8");
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));

test("a routine read inside an idle urgent chain does not deadlock",async()=>{
  const {withUrgentReadChain}=await import("../lib/target-read-queue.ts");
  const q=queuedTargetFetch(async()=>new Response("ok"));
  const response=await withUrgentReadChain(()=>q("/routine"));
  assert.equal(response.status,200);
  assert.deepEqual(targetReadQueueState(),{active:0,waiting:0});
});

function slowFetch(){
  let running=0,peak=0;
  const releases=[];
  const order=[];
  const impl=async url=>{
    order.push(String(url));
    running++;peak=Math.max(peak,running);
    await new Promise(resolve=>releases.push(resolve));
    running--;
    return new Response("{}");
  };
  return {impl,peak:()=>peak,release:()=>releases.shift()?.(),order,pending:()=>releases.length};
}

test("reads go one at a time in arrival order, so the server's 2-child limit is never exceeded",async()=>{
  const f=slowFetch();
  const q=queuedTargetFetch(f.impl);
  const all=[q("/a"),q("/b"),q("/c")];
  await tick();
  assert.deepEqual(f.order,["/a"]);
  assert.deepEqual(targetReadQueueState(),{active:1,waiting:2});
  f.release();await tick();
  assert.deepEqual(f.order,["/a","/b"]);
  f.release();await tick();f.release();
  await Promise.all(all);
  assert.deepEqual(f.order,["/a","/b","/c"]);
  assert.equal(f.peak(),1);
  assert.deepEqual(targetReadQueueState(),{active:0,waiting:0});
});

test("a newcomer cannot jump the queue while the slot is handed over",async()=>{
  const f=slowFetch();
  const q=queuedTargetFetch(f.impl);
  const first=q("/a"),second=q("/b");
  await tick();
  f.release();
  const third=q("/c"); // arrives exactly when /a finished
  await tick();
  assert.deepEqual(f.order,["/a","/b"]);
  f.release();await tick();f.release();
  await Promise.all([first,second,third]);
  assert.deepEqual(f.order,["/a","/b","/c"]);
});

test("Undo preflights and receipts pass six list refreshes without overtaking each other",async()=>{
  const f=slowFetch();
  const q=queuedTargetFetch(f.impl);
  const first=q("/routine-0");
  const routine=Array.from({length:6},(_,index)=>q("/routine-"+(index+1)));
  const undoPreflight=q("/api/target-staging/task-temporal/status?taskId=t1");
  const undoReceipt=q("/api/target-staging/task-temporal/status/receipt",{method:"POST"});
  await tick();
  assert.deepEqual(f.order,["/routine-0"]);
  f.release();await tick();
  assert.match(f.order[1],/\/status\?/);
  f.release();await tick();
  assert.match(f.order[2],/\/status\/receipt$/);
  f.release();await tick();
  assert.equal(f.order[3],"/routine-1");
  for(let index=0;index<6;index++){f.release();await tick();}
  await Promise.all([first,...routine,undoPreflight,undoReceipt]);
  assert.deepEqual(f.order.slice(3),Array.from({length:6},(_,index)=>"/routine-"+(index+1)));
  assert.equal(f.peak(),1,"priority never starts a second child");
  assert.deepEqual(targetReadQueueState(),{active:0,waiting:0});
});

test("status and When reads retain FIFO priority while routine reads make bounded progress",async()=>{
  const f=slowFetch(),q=queuedTargetFetch(f.impl);
  const first=q("/first");
  const routine=q("/routine");
  const paths=["/api/target-staging/task-temporal/status",
    "/api/target-staging/task-temporal/status/receipt",
    "/api/target-staging/task-temporal/personal-when/command",
    "/api/target-staging/task-temporal/personal-when/command/receipt",
    "/api/target-staging/task-temporal/status?next=1"];
  const urgent=paths.map(p=>q(p,{method:p.includes("receipt")?"POST":"GET"}));
  await tick();
  for(let i=0;i<7;i++){f.release();await tick();}
  const responses=await Promise.all([first,routine,...urgent]);
  assert.ok(responses.every(response=>response.ok));
  assert.deepEqual(f.order,["/first",...paths.slice(0,4),"/routine",paths[4]]);
  assert.equal(f.peak(),1);
  assert.deepEqual(targetReadQueueState(),{active:0,waiting:0});
});

test("a request aborted while waiting never reaches the network and frees its place",async()=>{
  const f=slowFetch();
  const q=queuedTargetFetch(f.impl);
  const first=q("/a");
  const controller=new AbortController();
  const waiting=q("/b",{signal:controller.signal});
  const after=q("/c");
  await tick();
  controller.abort();
  await assert.rejects(waiting);
  assert.deepEqual(targetReadQueueState(),{active:1,waiting:1});
  f.release();await tick();f.release();
  await Promise.all([first,after]);
  assert.deepEqual(f.order,["/a","/c"]);
  await assert.rejects(q("/d",{signal:controller.signal}),"an already aborted signal never starts");
  assert.deepEqual(targetReadQueueState(),{active:0,waiting:0});
});

test("a failing request releases the slot",async()=>{
  const q=queuedTargetFetch(async()=>{throw new TypeError("offline");});
  await assert.rejects(q("/a"));
  await assert.rejects(q("/b"));
  assert.deepEqual(targetReadQueueState(),{active:0,waiting:0});
});

test("detail, list and sidebar reads all share the queue",()=>{
  for(const file of ["app/ui/target-detail-panel.tsx","app/ui/target-scope-lists.tsx","app/ui/target-sidebar-projects.tsx"]){
    const source=read(file);
    assert.match(source,/const readFetch=queuedTargetFetch\(\);/,file);
    assert.match(source,/readFetch\)/,file);
  }
});

test('aborting active read releases the slot even when fetch ignores abort',async()=>{
 let deliver;
 const calls=[];
 const q=queuedTargetFetch(url=>{
   calls.push(String(url));
   return String(url)==="/stuck"?new Promise(resolve=>{deliver=resolve;})
     :Promise.resolve(new Response("ok"));
 });
 const controller=new AbortController();
 const stuck=q("/stuck",{signal:controller.signal});
 const healthy=q("/healthy");
 await tick();
 assert.deepEqual(targetReadQueueState(),{active:1,waiting:1});
 controller.abort();
 await assert.rejects(stuck);
 assert.equal((await healthy).status,200);
 assert.deepEqual(calls,["/stuck","/healthy"]);
 assert.deepEqual(targetReadQueueState(),{active:0,waiting:0});
 let cancelled=false;
 deliver(new Response(new ReadableStream({cancel(){cancelled=true;}})));
 await tick();
 assert.equal(cancelled,true,'late response stream must not leak into another session');
});

test('repeated aborts never exceed two physical reads while transports ignore cancellation',async()=>{
 const pending=[];
 const started=[];
 let physical=0,peak=0;
 const q=queuedTargetFetch(url=>{
   const name=String(url);started.push(name);
   physical++;peak=Math.max(peak,physical);
   return new Promise(resolve=>pending.push(()=>{
     physical--;resolve(new Response("finished"));
   }));
 });
 const firstController=new AbortController();
 const first=q("/zombie-1",{signal:firstController.signal});
 await tick();
 firstController.abort();
 await assert.rejects(first);
 assert.deepEqual(targetReadQueueState(),{active:0,waiting:0});

 const secondController=new AbortController();
 const second=q("/zombie-2",{signal:secondController.signal});
 await tick();
 secondController.abort();
 await assert.rejects(second);
 assert.equal(physical,2,'both ignored-abort HTTP operations remain physically active');

 // A third request must fail promptly rather than dispatching a new server
 // child, even though both previous logical queue slots were released.
 await assert.rejects(q("/blocked"),/Target read capacity exhausted/);
 assert.deepEqual(started,["/zombie-1","/zombie-2"]);
 assert.equal(peak,2);
 assert.deepEqual(targetReadQueueState(),{active:0,waiting:0});

 // When the underlying HTTP promise actually settles, a physical slot is
 // available again. Its late content must not be delivered to either actor.
 pending[0]();
 await tick();
 const healthy=q("/healthy");
 await tick();
 assert.deepEqual(started,["/zombie-1","/zombie-2","/healthy"]);
 assert.equal(physical,2);
 pending[2]();
 assert.equal((await healthy).status,200);
 pending[1]();
 await tick();
 assert.equal(physical,0);
 assert.equal(peak,2);
 assert.deepEqual(targetReadQueueState(),{active:0,waiting:0});
});

test('abort before the dispatch microtask never starts an HTTP read',async()=>{
 let started=0;
 const q=queuedTargetFetch(async()=>{started++;return new Response("not expected");});
 const controller=new AbortController();
 const pending=q("/pre-aborted",{signal:controller.signal});
 controller.abort();
 await assert.rejects(pending);
 await tick();
 assert.equal(started,0);
 assert.deepEqual(targetReadQueueState(),{active:0,waiting:0});
});

test("C-3a: aborted Inbox transport and cancelled chooser wake cannot starve a reauthorized Area read",async()=>{
  const started=[];
  let completeInbox;
  let cancelledBody=false;
  const q=queuedTargetFetch(url=>{
    started.push(String(url));
    if(String(url)==="/api/target-staging/inbox")
      return new Promise(resolve=>{completeInbox=resolve;});
    return Promise.resolve(new Response('{"areas":[]}',{
      status:200,headers:{"content-type":"application/json","cache-control":"no-store"},
    }));
  });
  const badgeController=new AbortController();
  const badge=q("/api/target-staging/inbox",{signal:badgeController.signal});
  await tick();
  const oldWakeController=new AbortController();
  const stale=q("/api/target-staging/notes/create-targets",{
    signal:oldWakeController.signal,
  });
  await tick();
  assert.deepEqual(started,["/api/target-staging/inbox"],
    "an unverified chooser read must queue behind the badge");
  oldWakeController.abort();
  await assert.rejects(stale);
  badgeController.abort();
  await assert.rejects(badge);
  // The old badge transport can ignore abort. Only a NEW chooser request
  // under an independently verified session may occupy the freed logical slot.
  const retried=q("/api/target-staging/notes/create-targets");
  const response=await retried;
  assert.equal(response.status,200);
  assert.deepEqual(started,[
    "/api/target-staging/inbox",
    "/api/target-staging/notes/create-targets",
  ],"cancelled chooser never reaches the network; retry does");
  assert.deepEqual(targetReadQueueState(),{active:0,waiting:0});
  completeInbox(new Response(new ReadableStream({
    cancel(){cancelledBody=true;},
  })));
  await tick();
  assert.equal(cancelledBody,true,"late, aborted Inbox content cannot be observed");
  const later=await q("/api/target-staging/notes/create-targets");
  assert.equal(later.status,200);
  assert.deepEqual(targetReadQueueState(),{active:0,waiting:0});
});

test("Undo keeps the bounded slot between its receipt and preflight ahead of queued refreshes",async()=>{
  const {withUrgentReadChain}=await import("../lib/target-read-queue.ts");
  const f=slowFetch(),q=queuedTargetFetch(f.impl);
  const first=q("/routine-0");
  const routine=Array.from({length:4},(_,index)=>q("/routine-"+(index+1)));
  let preflight;
  const chain=withUrgentReadChain(async()=>{
    const receipt=await q("/api/target-staging/task-temporal/status/receipt",{method:"POST"});
    // the client parses the receipt before it asks for the preflight: the slot must not go to a list
    await new Promise(resolve=>setTimeout(resolve,5));
    preflight=q("/api/target-staging/task-temporal/status?taskId=t1");
    return [receipt,await preflight];
  });
  await tick();
  f.release();await tick(); // /routine-0 done: the receipt goes first
  assert.match(f.order[1],/\/status\/receipt$/);
  f.release();
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(f.order.length,3,"exactly one read admitted after the receipt");
  assert.match(f.order[2],/\/status\?taskId=t1$/);
  assert.deepEqual(targetReadQueueState(),{active:1,waiting:4});
  f.release();
  await chain;
  await tick();
  assert.equal(f.order[3],"/routine-1");
  for(let index=0;index<4;index++){f.release();await tick();}
  await Promise.all([first,...routine]);
  assert.deepEqual(f.order.slice(3),["/routine-1","/routine-2","/routine-3","/routine-4"]);
  assert.equal(f.peak(),1,"the chain never starts a second child");
  assert.deepEqual(targetReadQueueState(),{active:0,waiting:0});
});

test("a failing Undo chain releases its hold and routine reads continue",async()=>{
  const {withUrgentReadChain}=await import("../lib/target-read-queue.ts");
  const f=slowFetch(),q=queuedTargetFetch(f.impl);
  const first=q("/routine-0");
  const failed=withUrgentReadChain(async()=>{throw new Error("offline");});
  const later=q("/routine-1");
  await assert.rejects(failed);
  f.release();await tick();
  assert.deepEqual(f.order,["/routine-0","/routine-1"]);
  f.release();
  await Promise.all([first,later]);
  assert.deepEqual(targetReadQueueState(),{active:0,waiting:0});
});

test("a routine read inside a chain after an urgent receipt waits only for the bounded hold",{timeout:3000},async()=>{
  const {withUrgentReadChain}=await import("../lib/target-read-queue.ts");
  const calls=[];
  const q=queuedTargetFetch(async url=>{calls.push(String(url));return new Response("ok");});
  await withUrgentReadChain(async()=>{
    await q("/api/target-staging/task-temporal/status/receipt",{method:"POST"});
    const before=performance.now();
    const routine=q("/inside-chain");
    await tick();
    assert.equal(calls.length,1,"routine cannot take the held slot immediately");
    assert.equal((await routine).status,200);
    assert.ok(performance.now()-before>=URGENT_CHAIN_HOLD_MS-20);
    assert.deepEqual(calls,["/api/target-staging/task-temporal/status/receipt","/inside-chain"]);
  });
  assert.deepEqual(targetReadQueueState(),{active:0,waiting:0});
});

for(const mode of ["abort","error"]){
  test("Undo "+mode+" closes a held chain and frees routine work",{timeout:3000},async()=>{
    const {withUrgentReadChain}=await import("../lib/target-read-queue.ts");
    const controller=new AbortController();
    const q=queuedTargetFetch(async()=>new Response("ok"));
    let routine;
    const chain=withUrgentReadChain(async()=>{
      await q("/api/target-staging/task-temporal/status/receipt",{method:"POST"});
      routine=q("/routine-after-"+mode);
      if(mode==="abort"){
        controller.abort();
        await q("/api/target-staging/task-temporal/status",{signal:controller.signal});
      }else throw new Error("offline");
    });
    await assert.rejects(chain);
    assert.equal((await routine).status,200);
    assert.deepEqual(targetReadQueueState(),{active:0,waiting:0});
  });
}
