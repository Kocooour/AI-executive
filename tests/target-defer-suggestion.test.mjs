import assert from "node:assert/strict";
import {test} from "node:test";
const {suggestNearestDay,BUSY_DAY_TASKS,addDays}=await import("../lib/target-defer-suggestion.ts");
const today="2026-12-07";
const none={state:"unknown"};
const load=(day,own,shared=0)=>({day,own,shared});

test("deterministic fixture: full tomorrow, free day after tomorrow",()=>{
  const input={today,dueOn:null,loads:[load("2026-12-08",BUSY_DAY_TASKS)],calendar:none};
  const a=suggestNearestDay(input),b=suggestNearestDay(JSON.parse(JSON.stringify(input)));
  assert.deepEqual(a,b);
  assert.equal(a.day,"2026-12-09");assert.equal(a.basis,"load");assert.equal(a.reason,"noDue");
});
test("shared load of other members counts toward a busy day",()=>{
  const r=suggestNearestDay({today,dueOn:null,loads:[load("2026-12-08",1,3)],calendar:none});
  assert.equal(r.day,"2026-12-09");
});
test("never exceeds the deadline when a day fits before it",()=>{
  const r=suggestNearestDay({today,dueOn:"2026-12-10",loads:[load("2026-12-08",4),load("2026-12-09",4)],calendar:none});
  assert.deepEqual([r.day,r.afterDueOn,r.reason],["2026-12-10",false,"beforeDue"]);
});
test("nothing before the deadline: nearest later day and an overdue confirmation",()=>{
  const r=suggestNearestDay({today,dueOn:"2026-12-09",loads:[load("2026-12-08",4),load("2026-12-09",5)],calendar:none});
  assert.deepEqual([r.day,r.afterDueOn,r.reason],["2026-12-10",true,"afterDue"]);
});
test("a deadline that already passed always suggests an after-deadline day",()=>{
  for(const due of ["2026-12-01",today]){
    const r=suggestNearestDay({today,dueOn:due,loads:[],calendar:none});
    assert.deepEqual([r.day,r.afterDueOn],["2026-12-08",true],due);
  }
});
test("a stale, disconnected or unknown calendar never claims capacity",()=>{
  for(const state of ["stale","disconnected","unknown"]){
    const r=suggestNearestDay({today,dueOn:null,loads:[],calendar:{state,freeMinutesByDay:{"2026-12-08":600}}});
    assert.equal(r.basis,"load");assert.equal(r.day,"2026-12-08");
  }
  // even a calendar that says tomorrow is blocked is ignored when it is not fresh
  const r=suggestNearestDay({today,dueOn:null,loads:[],calendar:{state:"stale",freeMinutesByDay:{"2026-12-08":0}}});
  assert.equal(r.day,"2026-12-08");
});
test("a fresh calendar skips days without a 30 minute free window and labels its basis",()=>{
  const calendar={state:"fresh",freeMinutesByDay:{"2026-12-08":20,"2026-12-09":45}};
  const r=suggestNearestDay({today,dueOn:null,loads:[],calendar});
  assert.deepEqual([r.day,r.basis],["2026-12-09","load+calendar"]);
  const uncovered=suggestNearestDay({today,dueOn:null,loads:[],calendar:{state:"fresh",freeMinutesByDay:{"2026-12-08":10}}});
  assert.deepEqual([uncovered.day,uncovered.basis],["2026-12-09","load"],"a day the calendar does not cover is load only");
});
test("month, year boundary and invalid input",()=>{
  assert.equal(addDays("2026-12-31",1),"2027-01-01");
  assert.equal(suggestNearestDay({today:"2026-12-31",dueOn:null,loads:[],calendar:none}).day,"2027-01-01");
  assert.equal(suggestNearestDay({today:"2026-02-30",dueOn:null,loads:[],calendar:none}),null);
  assert.equal(suggestNearestDay({today,dueOn:"nope",loads:[],calendar:none}),null);
  assert.equal(suggestNearestDay({today,dueOn:null,loads:[{day:"x",own:1,shared:0}],calendar:none}),null);
});
test("no suitable day inside the horizon",()=>{
  const loads=[];for(let i=1;i<=35;i++)loads.push(load(addDays(today,i),9));
  assert.equal(suggestNearestDay({today,dueOn:null,loads,calendar:none}),null);
});
test("the task's current When day is never suggested (Použít would be a silent no-op)",()=>{
  const r=suggestNearestDay({today,dueOn:null,loads:[],calendar:none,currentWhenOn:"2026-12-08"});
  assert.equal(r.day,"2026-12-09");
  const due=suggestNearestDay({today,dueOn:"2026-12-08",loads:[],calendar:none,currentWhenOn:"2026-12-08"});
  assert.notEqual(due.day,"2026-12-08");assert.equal(due.afterDueOn,true);
  assert.equal(suggestNearestDay({today,dueOn:null,loads:[],calendar:none,currentWhenOn:"2026-12-20"}).day,"2026-12-08");
});
