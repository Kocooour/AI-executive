import assert from "node:assert/strict";
import {test} from "node:test";
const g=await import("../lib/target-when-grid.ts");

test("calendar month starts Monday, spans five or six full weeks and crosses the year",()=>{
  const days=g.whenGridDays("2026-12-09",0);
  assert.equal(days.length,35);assert.equal(days[0],"2026-11-30");assert.equal(days[34],"2027-01-03");
  const next=g.whenGridDays("2026-12-09",1);
  assert.equal(g.whenMonthStart("2026-12-09",1),"2027-01-01");
  assert.equal(next[0],"2026-12-28");assert.equal(next[34],"2027-01-31");
  assert.deepEqual(g.whenGridDays("2026-12-09",-3),days,"cannot navigate before the current month");
  const sunday=g.whenGridDays("2026-11-15",0);
  assert.equal(sunday.length,42);assert.equal(sunday[0],"2026-10-26");assert.equal(sunday[41],"2026-12-06");
  const feb=g.whenGridDays("2027-02-14",0);
  assert.equal(feb.length,35);assert.equal(feb[0],"2027-02-01");assert.equal(feb[34],"2027-03-07");
  assert.equal(g.whenGridDays("2028-02-14",0).includes("2028-02-29"),true);
});
test("Prague midnight #534: prior UTC day is present only if within the initial month grid",()=>{
  const cases=[
    ["2026-12-20T23:30:00Z","2026-12-21","2026-11-30",true], // Sunday -> Monday, same month
    ["2027-01-31T23:30:00Z","2027-02-01","2027-02-01",false], // Sunday -> Monday, new month
    ["2026-12-31T23:30:00Z","2027-01-01","2026-12-28",true], // year boundary, visible past padding
  ];
  const prague=new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Prague",year:"numeric",month:"2-digit",day:"2-digit"});
  for(const [instant,today,first,rendered] of cases){
    assert.equal(prague.format(new Date(instant)),today);
    const utcDay=instant.slice(0,10),days=g.whenGridDays(today,0);
    assert.ok(utcDay<today);
    assert.equal(days[0],first);
    assert.ok(days.includes(today));
    assert.equal(days.includes(utcDay),rendered);
    assert.deepEqual(g.whenGridDays(today,-1),days,"cannot navigate before this month");
  }
});
test("keyboard moves by day/week, clamps at today and crosses calendar month edges",()=>{
  assert.deepEqual(g.moveWhenFocus("2026-12-09",0,"2026-12-10","ArrowRight"),{day:"2026-12-11",page:0});
  assert.deepEqual(g.moveWhenFocus("2026-12-09",0,"2026-12-10","ArrowDown"),{day:"2026-12-17",page:0});
  assert.deepEqual(g.moveWhenFocus("2026-12-09",0,"2026-12-09","ArrowLeft"),{day:"2026-12-09",page:0});
  assert.deepEqual(g.moveWhenFocus("2026-12-09",0,"2026-12-31","ArrowRight"),{day:"2027-01-01",page:1});
  assert.deepEqual(g.moveWhenFocus("2026-12-09",1,"2027-01-01","ArrowLeft"),{day:"2026-12-31",page:0});
  assert.deepEqual(g.moveWhenFocus("2026-12-09",0,"2026-12-10","Home"),{day:"2026-12-09",page:0});
  assert.deepEqual(g.moveWhenFocus("2026-12-09",0,"2026-12-10","End"),{day:"2026-12-13",page:0});
  assert.deepEqual(g.moveWhenFocus("2026-12-09",0,"2026-12-10","PageUp"),{day:"2026-12-10",page:0});
  assert.deepEqual(g.moveWhenFocus("2026-12-09",0,"2026-12-31","PageDown"),{day:"2027-01-31",page:1});
  assert.deepEqual(g.moveWhenFocus("2026-12-09",1,"2027-01-31","PageDown"),{day:"2027-02-28",page:2});
  assert.deepEqual(g.moveWhenFocus("2026-12-09",1,"2027-01-01","PageUp"),{day:"2026-12-09",page:0});
  assert.equal(g.moveWhenFocus("2026-12-09",0,"2026-12-10","x"),null);
});
test("opening follows a future When, otherwise current month and tomorrow if selectable",()=>{
  assert.deepEqual(g.initialWhenFocus("2026-12-09","2027-02-20"),{day:"2027-02-20",page:2});
  assert.deepEqual(g.initialWhenFocus("2026-12-09","2026-12-09"),{day:"2026-12-09",page:0});
  assert.deepEqual(g.initialWhenFocus("2026-12-09","2026-12-01"),{day:"2026-12-10",page:0});
  assert.deepEqual(g.initialWhenFocus("2026-12-31",null),{day:"2026-12-31",page:0});
});
test("swipe: deliberate right swipe opens; vertical scroll, edge starts and short moves do not",()=>{
  const base={startX:100,startY:200,viewportWidth:390};
  assert.equal(g.classifySwipe({...base,x:180,y:210}),"open");
  assert.equal(g.classifySwipe({...base,x:130,y:205}),"pending");
  assert.equal(g.classifySwipe({...base,x:110,y:260}),"scroll");
  assert.equal(g.classifySwipe({...base,x:200,y:290}),"scroll");
  assert.equal(g.classifySwipe({...base,startX:10,x:120,y:200}),"ignore");
  assert.equal(g.classifySwipe({...base,startX:380,x:390,y:200}),"ignore");
  assert.equal(g.classifySwipe({...base,x:20,y:200}),"pending","leftward never opens");
  assert.equal(g.classifySwipe({...base,x:NaN,y:0}),"ignore");
});
