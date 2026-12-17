import assert from "node:assert/strict";
import {test} from "node:test";
const g=await import("../lib/target-when-grid.ts");

test("grid is 35 days from the Monday of the current week and pages by 5 weeks",()=>{
  const days=g.whenGridDays("2026-12-09",0); // Wednesday
  assert.equal(days.length,35);assert.equal(days[0],"2026-12-07");assert.equal(days[34],"2027-01-10");
  assert.equal(g.whenGridDays("2026-12-09",1)[0],"2027-01-11");
  assert.equal(g.whenGridDays("2026-12-09",-3)[0],"2026-12-07","Zpět never goes before the current week");
  assert.equal(g.whenGridDays("2026-12-06",0)[0],"2026-11-30","Sunday belongs to the week that started on Monday");
});
test("keyboard moves by day/week, clamps before the grid and flips the page",()=>{
  assert.deepEqual(g.moveWhenFocus("2026-12-09",0,"2026-12-10","ArrowRight"),{day:"2026-12-11",page:0});
  assert.deepEqual(g.moveWhenFocus("2026-12-09",0,"2026-12-10","ArrowDown"),{day:"2026-12-17",page:0});
  assert.deepEqual(g.moveWhenFocus("2026-12-09",0,"2026-12-07","ArrowLeft"),{day:"2026-12-07",page:0});
  assert.deepEqual(g.moveWhenFocus("2026-12-09",0,"2027-01-10","ArrowRight"),{day:"2027-01-11",page:1});
  assert.deepEqual(g.moveWhenFocus("2026-12-09",1,"2027-01-11","ArrowLeft"),{day:"2027-01-10",page:0});
  assert.deepEqual(g.moveWhenFocus("2026-12-09",0,"2026-12-10","Home"),{day:"2026-12-07",page:0});
  assert.deepEqual(g.moveWhenFocus("2026-12-09",0,"2026-12-10","End"),{day:"2026-12-13",page:0});
  assert.equal(g.moveWhenFocus("2026-12-09",0,"2026-12-10","x"),null);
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
