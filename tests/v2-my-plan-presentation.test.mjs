import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {myPlanTitleCount,myPlanDeadlineTone} from "../lib/v2-my-plan-presentation.ts";

const day="2026-12-03";
const page={evaluationDate:day,areaFilter:"personal",today:{tasks:[{},{}],hasMore:false},tomorrow:{tasks:[{}],hasMore:false},undated:{tasks:[{}],hasMore:false}};
test("title count is exact only for the current authorized bucket",()=>{
  assert.equal(myPlanTitleCount(page,day,day,"personal"),2);
  assert.equal(myPlanTitleCount(page,day,day,"shared"),null);
  assert.equal(myPlanTitleCount(page,"2026-12-02",day,"personal"),null);
  assert.equal(myPlanTitleCount(page,null,day,"personal"),null);
  assert.equal(myPlanTitleCount({...page,evaluationDate:"2026-12-02"},day,day,"personal"),null);
  assert.equal(myPlanTitleCount({...page,today:{tasks:[{}],hasMore:true}},day,day,"personal"),null);
  assert.equal(myPlanTitleCount({...page,today:{tasks:[],hasMore:false}},day,day,"personal"),null);
});
test("deadline-only contour semantics include tomorrow and year boundary",()=>{
  for(const [due,tone] of [[null,"plain"],["2026-12-02","danger"],[day,"warning"],["2026-12-04","warning"],["2026-12-05","plain"]]){
    assert.equal(myPlanDeadlineTone(due,day),tone);
  }
  assert.equal(myPlanDeadlineTone("2027-01-01","2026-12-31"),"warning");
});
test("scope band stays behind existing feature gate; no static target import",()=>{
  const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
  const root=read("app/ui/lumi-app-root.tsx");
  assert.doesNotMatch(root,/^import .*from ".\/target-scope-state";$/m);
  assert.ok(root.includes('dynamic(() => import("./target-scope-band"), { ssr: false })'));
  assert.ok(root.includes("{scopesOn && <TargetScopeBand />}"));
  const band=read("app/ui/target-scope-band.tsx");
  assert.ok(band.includes("useTargetScope()"));
  assert.doesNotMatch(band,/fetch\(|localStorage|indexedDB/);
});

test("a row shows one deciding date: the deadline first, a personal day only when it was moved from earlier",async()=>{
  const {myPlanRowMeta,myPlanWatchedCount,myPlanRowDay}=await import("../lib/v2-my-plan-presentation.ts");
  const today="2026-12-31",meta=(dueOn,whenOn,day=today)=>myPlanRowMeta({dueOn,whenOn},day,today);
  assert.deepEqual(meta("2026-12-29",today),{kind:"overdue",day:"2026-12-29"});
  assert.deepEqual(meta(today,"2026-12-28"),{kind:"today",day:today});
  assert.deepEqual(meta("2027-01-01",today),{kind:"tomorrow",day:"2027-01-01"});
  assert.deepEqual(meta("2027-01-02",today),{kind:"due",day:"2027-01-02"});
  assert.deepEqual(meta(null,"2026-12-28"),{kind:"planned",day:"2026-12-28"});
  assert.equal(meta(null,today),null);
  assert.equal(meta(null,null),null);
  assert.equal(myPlanWatchedCount([{dueOn:"2026-12-29"},{dueOn:"2027-01-01"},{dueOn:"2027-01-02"},{dueOn:null}],today),2);
  assert.equal(myPlanRowDay("2027-01-02",today,"cs-CZ").replace(/\s/g," "),"2. 1.");
  assert.match(myPlanRowDay("2028-01-02",today,"cs-CZ"),/2028/);
});
test("the title line is grammatical Czech and English",async()=>{
  const {myPlanCopy}=await import("../lib/target-my-plan-copy.ts");
  const cs=myPlanCopy.cs.titleSummary,en=myPlanCopy.en.titleSummary;
  assert.equal(cs(1,0),"Dnes 1 úkol.");
  assert.equal(cs(4,1),"Dnes 4 úkoly, z toho 1 hlídaný.");
  assert.equal(cs(5,2),"Dnes 5 úkolů, z toho 2 hlídané.");
  assert.equal(cs(12,5),"Dnes 12 úkolů, z toho 5 hlídaných.");
  assert.equal(en(1,0),"Today 1 task.");
  assert.equal(en(3,1),"Today 3 tasks, 1 watched.");
});
