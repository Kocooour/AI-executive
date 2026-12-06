import assert from "node:assert/strict";
import test from "node:test";
import {fetchC3bProposal} from "../lib/target-inbox-c3b-client.ts";
import {targetAppFetch} from "../lib/target-app-fetch.ts";

test("C-3b local rules queue leaves detail GET ahead of the next preview",async()=>{
  const originalFetch=globalThis.fetch;
  const order=[];
  let unblockFirst=()=>{},signalFirst=()=>{};
  const held=new Promise(resolve=>{unblockFirst=resolve;});
  const started=new Promise(resolve=>{signalFirst=resolve;});
  globalThis.fetch=async input=>{
    const url=String(input);
    if(url.includes("/api/target-staging/inbox/c3b?")){
      const taskId=new URL(url,"http://localhost").searchParams.get("taskId");
      order.push("rules:"+taskId);
      if(taskId==="task-a"){signalFirst();await held;}
      return Response.json({taskId,source:"rule",why:"Deterministic rule",
        actionTargetName:null,restoreGeneration:"123e4567-e89b-42d3-a456-426614174000",
        token:"c3b1."+"A".repeat(48),
        changes:{whenOn:"unchanged",projectId:"unchanged",
          taskAreaId:"unchanged",effectiveAreaId:"unchanged"}});
    }
    order.push("detail");
    return Response.json({ok:true});
  };
  try{
    const first=fetchC3bProposal("task-a",undefined,"rules");
    const second=fetchC3bProposal("task-b",undefined,"rules");
    await started;
    // The detail request enters the existing shared read queue while the
    // first preview is held. A second rule preview must NOT queue ahead of it.
    const detail=targetAppFetch("/api/target-staging/details/task-a");
    unblockFirst();
    const [one,two,response]=await Promise.all([first,second,detail]);
    assert.equal(one.ok,true);
    assert.equal(two.ok,true);
    assert.equal(response.ok,true);
    assert.deepEqual(order,["rules:task-a","detail","rules:task-b"]);
  }finally{
    unblockFirst();
    globalThis.fetch=originalFetch;
  }
});

test("C-3b Accept reply: projectReopened is parsed strictly (#533 P2-9)",async()=>{
  const {parseC3bAcceptReply}=await import("../lib/target-inbox-c3b-client.ts");
  assert.deepEqual(parseC3bAcceptReply({ok:true}),{projectReopened:false});
  assert.deepEqual(parseC3bAcceptReply({ok:true,replayed:true}),{projectReopened:false});
  assert.deepEqual(parseC3bAcceptReply({ok:true,projectReopened:true}),{projectReopened:true});
  assert.deepEqual(parseC3bAcceptReply({ok:true,replayed:true,projectReopened:true}),{projectReopened:true});
  assert.equal(parseC3bAcceptReply({ok:true,projectReopened:false}),null);
  assert.equal(parseC3bAcceptReply({ok:true,projectReopened:"yes"}),null);
  assert.equal(parseC3bAcceptReply({ok:true,replayed:false}),null);
  assert.equal(parseC3bAcceptReply({ok:true,extra:1}),null);
  assert.equal(parseC3bAcceptReply({ok:false}),null);
});

test("C-3b receipt: projectReopened only true and only on a committed Accept (#533)",async()=>{
  const {parseC3bReceipt}=await import("../lib/target-inbox-c3b-client.ts");
  const next={expectedTaskRevision:2,expectedTriageRevision:1,expectedPrivateEpoch:3,expectedPlanRevision:null};
  assert.deepEqual(parseC3bReceipt({ok:true,status:"committed",next}),{status:"committed",next});
  assert.deepEqual(parseC3bReceipt({ok:true,status:"committed",next,projectReopened:true}),
    {status:"committed",next,projectReopened:true});
  assert.equal(parseC3bReceipt({ok:true,status:"committed",next,projectReopened:false}),null);
  assert.equal(parseC3bReceipt({ok:true,status:"committed",next,projectReopened:"true"}),null);
  assert.equal(parseC3bReceipt({ok:true,status:"undone",next:null,projectReopened:true}),null);
  assert.equal(parseC3bReceipt({ok:true,status:"not_recorded",next:null,projectReopened:true}),null);
});
test("C-3b UI keeps the reopen notice when the Accept is confirmed later by receipt, cancel or verify (#533)",async()=>{
  const {readFileSync}=await import("node:fs");
  const c3b=readFileSync(new URL("../app/ui/target-inbox-c3b.tsx",import.meta.url),"utf8");
  const inbox=readFileSync(new URL("../app/ui/target-inbox.tsx",import.meta.url),"utf8");
  assert.match(c3b,/reopened\|\|checked\.value\.projectReopened/);
  assert.match(c3b,/reopened\|\|cancelled\.value\.projectReopened/);
  assert.match(inbox,/result\.value\.projectReopened\?\{projectReopened:true\}/);
  assert.match(inbox,/cancelled\.value\.projectReopened\?\{projectReopened:true\}/);
});
