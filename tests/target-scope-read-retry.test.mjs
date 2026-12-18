import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import path from "node:path";
import {test} from "node:test";
import {readWithTransientRetry,SCOPE_READ_RETRY_DELAYS_MS,STALE_READ_RETRY_DELAYS_MS} from "../lib/target-scope-read-retry.ts";

const read=file=>readFileSync(path.join(import.meta.dirname,"..",file),"utf8");
const sequence=results=>{
  const calls={n:0};
  return {calls,read:async()=>results[Math.min(calls.n++,results.length-1)]};
};
const noSleep=async()=>{};

test("three concurrent Home reads share one retry and network errors can retry",async()=>{
  let budget=1;
  const reads=Array.from({length:3},()=>sequence([{ok:false,reason:"offline"},{ok:true}]));
  const results=await Promise.all(reads.map(s=>readWithTransientRetry(s.read,{
    alive:()=>true,retryOffline:true,sleep:noSleep,
    reserveRetry:()=>{if(budget===0)return false;budget--;return true;},
  })));
  assert.equal(reads.reduce((sum,s)=>sum+s.calls.n,0),4);
  assert.equal(results.filter(result=>result.ok).length,1);
});

test("#533 a transient 409 read_stale_reload (a write committed during the read) is retried, not shown",async()=>{
  const s=sequence([{ok:false,reason:"stale"},{ok:true,page:"fresh"}]);
  const slept=[];
  const result=await readWithTransientRetry(s.read,{alive:()=>true,sleep:async ms=>{slept.push(ms);}});
  assert.deepEqual(result,{ok:true,page:"fresh"});
  assert.equal(s.calls.n,2);
  assert.deepEqual(slept,[STALE_READ_RETRY_DELAYS_MS[0]]);
});

test("#534 a 409 (may be an Area ACL/policy change) gets ONE short retry, then the failure is returned",async()=>{
  assert.deepEqual([...STALE_READ_RETRY_DELAYS_MS],[150]);
  const s=sequence([{ok:false,reason:"stale"}]);
  const slept=[];
  const result=await readWithTransientRetry(s.read,{alive:()=>true,sleep:async ms=>{slept.push(ms);}});
  assert.deepEqual(result,{ok:false,reason:"stale"});
  assert.equal(s.calls.n,2);
  assert.deepEqual(slept,[150]);
  // Old rows of a ready list stay at most this long beyond the reads themselves.
  assert.ok(slept.reduce((a,b)=>a+b,0)<=150);
  // A 503 in between does not reopen the 409 budget; the whole loop stays bounded.
  const mixed=sequence([{ok:false,reason:"stale"},{ok:false,reason:"busy"},{ok:false,reason:"stale"},{ok:true}]);
  const waits=[];
  assert.deepEqual(await readWithTransientRetry(mixed.read,{alive:()=>true,sleep:async ms=>{waits.push(ms);}}),{ok:false,reason:"stale"});
  assert.equal(mixed.calls.n,3);
  assert.deepEqual(waits,[150,SCOPE_READ_RETRY_DELAYS_MS[1]]);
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
  // The first load (wanted=0) and a same-view refresh (#534: wanted=the loaded row count) both start
  // from a fresh first page through walkTo.
  assert.match(lists,/readWithTransientRetry\(\(\)=>walkTo\(session,wanted\),\{alive:\(\)=>epoch\.current===id&&visibleOnline\(\)\}\)/);
  assert.match(lists,/async function walkTo\(live:Session,wanted:number\)\{\s*let result=await live\.loadFirst\(\);/);
  assert.match(lists,/const wanted=kept\?loadedRowCount\(kept\.page\):0;/);
  assert.match(lists,/readWithTransientRetry\(walk,\{alive:\(\)=>epoch\.current===id&&visibleOnline\(\)\}\)/);
});

test("#534 a same-view refresh (wake) keeps ready rows; a new session, hide, offline or failure replaces them",()=>{
  const lists=read("app/ui/target-scope-lists.tsx");
  // Kept only for the SAME session (actor generation, kind, scope) and the same row kind.
  assert.match(lists,/const kept=previous\.kind==="ready"&&previous\.session===session&&previous\.rowKind===kind\?previous:null;/);
  assert.match(lists,/setState\(kept\?\{\.\.\.kept,more:false,refreshing:true\}:\{kind:"loading",session\}\);/);
  // While kept rows re-read, "load more" waits (a click would cancel the re-read and fail).
  assert.match(lists,/state\.more\|\|state\.refreshing\|\|!state\.page\.hasMore/);
  assert.match(lists,/disabled=\{state\.more\|\|state\.refreshing===true\}/);
  // An ordinary wake re-walks a ready list at most every WAKE_REWALK_MIN_MS; hide/offline is an error state.
  assert.match(lists,/export const WAKE_REWALK_MIN_MS=10_000;/);
  assert.match(lists,/if\(!force&&current\.kind==="ready"&&current\.readAt!==undefined&&Date\.now\(\)-current\.readAt<WAKE_REWALK_MIN_MS\)return;/);
  // Rows render only for the current session and scope.
  assert.match(lists,/state\.session===session&&state\.rowKind===kind&&state\.page\.scope===scope/);
  // Hidden/offline before the read, the privacy hide, a title update and every failure still replace rows.
  assert.match(lists,/setState\(\{kind:"error",reason:navigator\.onLine\?"hidden":"offline"\}\);/);
  assert.match(lists,/sessionRef\.current\?\.suspend\(\);\s*setState\(\{kind:"error",reason\}\);/);
  assert.match(lists,/sessionRef\.current\?\.suspend\(\);setState\(\{kind:"idle"\}\);/);
  assert.match(lists,/else setState\(\{kind:"error",reason:result\.reason==="busy"\|\|result\.reason==="not-ready"\?"stale":result\.reason\}\);/);
  const sidebar=read("app/ui/target-sidebar-projects.tsx");
  assert.match(sidebar,/setState\(previous=>previous\.kind==="ready"&&previous\.session===session\?previous:\{kind:"idle"\}\);/);
  assert.match(sidebar,/state\.kind==="ready"&&state\.session===session&&state\.page\.scope===scope\?state\.page:null/);
  assert.match(sidebar,/hide:\(\)=>\{\s*epoch\.current\+\+;\s*sessionRef\.current\?\.suspend\(\);\s*setState\(\{kind:"error",reason:"hidden"\}\);/);
});
