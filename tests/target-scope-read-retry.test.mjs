import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import path from "node:path";
import {test} from "node:test";
import {readWithTransientRetry,SCOPE_READ_RETRY_DELAYS_MS} from "../lib/target-scope-read-retry.ts";

const read=file=>readFileSync(path.join(import.meta.dirname,"..",file),"utf8");
const sequence=results=>{
  const calls={n:0};
  return {calls,read:async()=>results[Math.min(calls.n++,results.length-1)]};
};
const noSleep=async()=>{};

test("#533 a transient 409 read_stale_reload (a write committed during the read) is retried, not shown",async()=>{
  const s=sequence([{ok:false,reason:"stale"},{ok:true,page:"fresh"}]);
  const slept=[];
  const result=await readWithTransientRetry(s.read,{alive:()=>true,sleep:async ms=>{slept.push(ms);}});
  assert.deepEqual(result,{ok:true,page:"fresh"});
  assert.equal(s.calls.n,2);
  assert.deepEqual(slept,[SCOPE_READ_RETRY_DELAYS_MS[0]]);
});

test("#533 503 busy and session busy are transient; retries are bounded and the last failure is returned",async()=>{
  for(const reason of ["unavailable","busy"]){
    const s=sequence([{ok:false,reason}]);
    const result=await readWithTransientRetry(s.read,{alive:()=>true,sleep:noSleep});
    assert.deepEqual(result,{ok:false,reason});
    assert.equal(s.calls.n,SCOPE_READ_RETRY_DELAYS_MS.length+1,reason);
  }
});

test("#533 privacy and terminal failures are never retried",async()=>{
  for(const reason of ["signed-out","offline","rate-limited","invalid-response","invalid-request","aborted","superseded","not-ready"]){
    const s=sequence([{ok:false,reason},{ok:true}]);
    assert.deepEqual(await readWithTransientRetry(s.read,{alive:()=>true,sleep:noSleep}),{ok:false,reason},reason);
    assert.equal(s.calls.n,1,reason);
  }
});

test("#533 a superseded, hidden or offline caller stops retrying (before and after the backoff)",async()=>{
  const before=sequence([{ok:false,reason:"stale"},{ok:true}]);
  assert.deepEqual(await readWithTransientRetry(before.read,{alive:()=>false,sleep:noSleep}),{ok:false,reason:"stale"});
  assert.equal(before.calls.n,1);
  let alive=true;
  const after=sequence([{ok:false,reason:"stale"},{ok:true}]);
  const result=await readWithTransientRetry(after.read,{alive:()=>alive,sleep:async()=>{alive=false;}});
  assert.deepEqual(result,{ok:false,reason:"stale"});
  assert.equal(after.calls.n,1);
});

test("#533 the Projects/Notes list retries transient failures of the first load and of a ready list's revalidation",()=>{
  const lists=read("app/ui/target-scope-lists.tsx");
  assert.match(lists,/readWithTransientRetry\(\(\)=>session\.loadFirst\(\),\{alive:\(\)=>epoch\.current===id&&visibleOnline\(\)\}\)/);
  assert.match(lists,/readWithTransientRetry\(walk,\{alive:\(\)=>epoch\.current===id&&visibleOnline\(\)\}\)/);
});
