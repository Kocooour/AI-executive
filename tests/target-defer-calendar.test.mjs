import assert from "node:assert/strict";
import {test} from "node:test";
const {deferCalendarFromFeed}=await import("../lib/target-defer-calendar.ts");
const {suggestNearestDay}=await import("../lib/target-defer-suggestion.ts");
const today="2026-12-07";
const local=(day,h,m=0)=>{const [y,mo,d]=day.split("-").map(Number);return new Date(y,mo-1,d,h,m).toISOString();};

test("no feed, no source, stale feed: never any capacity claim",()=>{
  assert.deepEqual(deferCalendarFromFeed(null,today),{state:"unknown"});
  assert.deepEqual(deferCalendarFromFeed(undefined,today),{state:"unknown"});
  assert.deepEqual(deferCalendarFromFeed({fresh:true,sourceCount:0,events:[]},today),{state:"disconnected"});
  assert.deepEqual(deferCalendarFromFeed({fresh:false,sourceCount:2,events:[]},today),{state:"stale"});
});
test("a fresh calendar gives free minutes per day and a fully blocked day is skipped by the suggestion",()=>{
  const feed={fresh:true,sourceCount:1,events:[{start:local("2026-12-08",8),end:local("2026-12-08",20),busy:true}]};
  const cal=deferCalendarFromFeed(feed,today);
  assert.equal(cal.state,"fresh");
  assert.equal(cal.freeMinutesByDay["2026-12-08"],0);
  assert.equal(cal.freeMinutesByDay["2026-12-09"],720);
  const s=suggestNearestDay({today,dueOn:null,loads:[],calendar:cal});
  assert.deepEqual([s.day,s.basis],["2026-12-09","load+calendar"]);
});
test("a stale feed with the same blocked day makes no capacity claim",()=>{
  const feed={fresh:false,sourceCount:1,events:[{start:local("2026-12-08",8),end:local("2026-12-08",20),busy:true}]};
  const s=suggestNearestDay({today,dueOn:null,loads:[],calendar:deferCalendarFromFeed(feed,today)});
  assert.deepEqual([s.day,s.basis],["2026-12-08","load"]);
});
