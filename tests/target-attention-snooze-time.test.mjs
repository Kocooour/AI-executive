import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {tomorrowMorning,validSnoozeTime,SNOOZE_MAX_MS} from "../lib/target-attention-snooze-time.ts";
import {createAttentionSnapshotFence,deferAttentionReadForInteraction} from "../lib/target-attention-read-interaction.ts";

test("tomorrow preset follows the device calendar across a clock change",()=>{
  const original=process.env.TZ;
  process.env.TZ="Europe/Prague";
  try{
    const now=new Date(2026,2,28,12).getTime();
    assert.equal(tomorrowMorning(now),new Date(2026,2,29,8).getTime());
  }finally{if(original===undefined)delete process.env.TZ;else process.env.TZ=original;}
});

test("ACL tick bypasses picker deferral and closes a removed card's picker",()=>{
  const source=readFileSync(new URL("../app/ui/target-home-attention.tsx",import.meta.url),"utf8");
  assert.match(source,/const aclTick=useCallback\(\(\)=>\{aclRead\.current=true;reload\(true\);\}/);
  assert.match(source,/if\(!forceAcl&&aclRead\.current&&readRef\.current\)\{refreshPending\.current=true;return;\}/);
  assert.match(source,/snapshotFence\.current\.invalidate\(\);\s*moreRef\.current\?\.abort\(\)/);
  assert.match(source,/controller\.signal\.aborted\|\|!snapshotFence\.current\.isCurrent\(epoch\)\|\|!live\(\)/);
  assert.match(source,/if\(!acl&&\(actionRef\.current\|\|pickerRef\.current!==null\)\)/);
  assert.match(source,/!page\.items\.some\(item=>item\.attentionKey===pickerRef\.current\)/);
  assert.match(source,/pickerRef\.current=null;setPicker\(null\);setCustom\(""\)/);
  const guardedReads=source.match(/deferAttentionReadForInteraction\(readRef\.current,aclRead\.current\)/g)??[];
  assert.equal(guardedReads.length,2,"opening a picker and starting an action use the same guard");
});

test("interaction aborts routine reads but never an in-flight ACL read",()=>{
  for(const acl of [false,true]){
    const controller=new AbortController();
    assert.equal(deferAttentionReadForInteraction(controller,acl),true);
    assert.equal(controller.signal.aborted,!acl);
  }
  assert.equal(deferAttentionReadForInteraction(null,true),false);
});

test("a delayed page cannot replace a newer ACL snapshot or refusal",async()=>{
  for(const aclResult of ["fresh","error"]){
    const fence=createAttentionSnapshotFence();
    let release;
    const delayed=new Promise(resolve=>{release=resolve;});
    let displayed="old";
    const epoch=fence.capture();
    const more=delayed.then(page=>{if(fence.isCurrent(epoch))displayed=page;});
    fence.invalidate();
    displayed=aclResult;
    release("old-page");
    await more;
    assert.equal(displayed,aclResult);
    assert.equal(fence.isCurrent(fence.capture()),true);
  }
});

test("custom time must be in the future and at most 30 days away",()=>{
  const now=1_000_000;
  for(const time of [null,NaN,Infinity,now-1,now,now+SNOOZE_MAX_MS+1])assert.equal(validSnoozeTime(time,now),false);
  for(const time of [now+1,now+SNOOZE_MAX_MS])assert.equal(validSnoozeTime(time,now),true);
});
