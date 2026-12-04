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
