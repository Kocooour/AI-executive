import test from "node:test";
import assert from "node:assert/strict";
import {fetchCalendarEventTasks,fetchCalendarSuggestions,sendCalendarTask}
  from "../lib/target-calendar-tasks-client.ts";
import {calendarSuggestionReason,calendarTaskDay,calendarTaskOnDay} from "../lib/target-calendar-tasks-copy.ts";

const uuid="11111111-1111-4111-8111-111111111111",hex=c=>c.repeat(64);
const item={eventKey:hex("a"),seriesKey:null,revision:0,seriesRevision:0,displayDigest:hex("b"),
  title:"Zaplatit pojištění",start:"2026-12-30T09:00:00.000Z",end:"2026-12-30T10:00:00.000Z",allDay:false,
  day:"2026-12-30",sourceLabel:"Osobní",reason:{kind:"word",word:"Zaplatit"}};
const page={restoreGeneration:uuid,connected:true,stale:false,timeZone:"Europe/Prague",suggestions:[item]};
const answer=(status,body,headers={})=>async()=>Response.json(body,{status,headers:{"cache-control":"no-store",...headers}});
const accept={action:"accept",commandId:uuid,restoreGeneration:uuid,eventKey:hex("a"),expectedRevision:0,
  displayDigest:hex("b"),day:"2026-12-30"};

test("suggestions are accepted only in the exact shape",async()=>{
  assert.deepEqual(await fetchCalendarSuggestions(undefined,answer(200,page)),{ok:true,reply:page});
  for(const bad of [{...page,extra:1},{...page,timeZone:"Nowhere/City"},{...page,suggestions:[{...item,day:"2026-02-30"}]},
    {...page,suggestions:[{...item,location:"x"}]},{...page,suggestions:[{...item,eventKey:"a"}]},
    {...page,suggestions:Array(21).fill(item)}])
    assert.deepEqual(await fetchCalendarSuggestions(undefined,answer(200,bad)),{ok:false,reason:"unavailable"});
  assert.deepEqual(await fetchCalendarSuggestions(undefined,answer(200,page,{"cache-control":"max-age=60"})),
    {ok:false,reason:"unavailable"});
});
test("a switched-off feature and a foreign calendar offer nothing; a lost session is reported",async()=>{
  for(const [status,reason] of [[401,"signed-out"],[403,"hidden"],[404,"hidden"],[503,"unavailable"]])
    assert.deepEqual(await fetchCalendarSuggestions(undefined,answer(status,{error:"x"})),{ok:false,reason});
});
test("the Calendar range is sent as exact instants",async()=>{
  let url="";
  const reply={restoreGeneration:uuid,timeZone:"Europe/Prague",events:[]};
  const result=await fetchCalendarEventTasks({from:0,to:86_400_000},undefined,async input=>{url=String(input);return answer(200,reply)();});
  assert.equal(result.ok,true);
  assert.equal(url,"/api/target-staging/calendar-tasks?from=1970-01-01T00%3A00%3A00.000Z&to=1970-01-02T00%3A00%3A00.000Z");
});
test("every outcome of a write is told apart, and an unknown one is never called a failure",async()=>{
  const ok={ok:true,eventKey:hex("a"),revision:1,taskId:"t"};
  assert.deepEqual(await sendCalendarTask(accept,answer(200,ok)),{ok:true,written:{eventKey:hex("a"),revision:1,taskId:"t"}});
  assert.equal((await sendCalendarTask(accept,answer(200,{...ok,replayed:true}))).ok,true);
  assert.deepEqual(await sendCalendarTask(accept,answer(409,{error:"Resync required",code:"resync_required"})),{ok:false,reason:"refused"});
  for(const [status,error,reason] of [[409,"event_changed","event-changed"],[409,"task_changed","task-changed"],
    [409,"Revision conflict","conflict"],[401,"x","signed-out"],[429,"x","busy"],
    [400,"x","refused"],[403,"x","refused"],[500,"x","uncertain"],[503,"x","uncertain"]])
    assert.deepEqual(await sendCalendarTask(accept,answer(status,{error})),{ok:false,reason},`${status} ${error}`);
  assert.deepEqual(await sendCalendarTask(accept,async()=>{throw new TypeError("offline");}),{ok:false,reason:"uncertain"});
  assert.deepEqual(await sendCalendarTask(accept,answer(200,{ok:true})),{ok:false,reason:"uncertain"});
});
test("a write carries the protocol header and no event title",async()=>{
  let init;
  await sendCalendarTask(accept,async(_url,options)=>{init=options;return answer(409,{error:"event_changed"})();});
  assert.equal(init.method,"POST");
  assert.equal(init.headers["x-lumi-target-protocol"],"1");
  assert.deepEqual(JSON.parse(init.body),accept);
});
test("the reason names the word, the calendar and the day in the owner's time zone",()=>{
  assert.equal(calendarSuggestionReason(item,"2026-12-29","Europe/Prague","cs"),
    "Název začíná slovem „Zaplatit“. Z kalendáře Osobní, zítra, 10:00.");
  assert.equal(calendarSuggestionReason({...item,allDay:true,sourceLabel:"",reason:{kind:"label",word:"úkol"}},
    "2026-12-30","Europe/Prague","cs"),"Název je označený „úkol:“. Z kalendáře, dnes.");
  // Under way since yesterday: yesterday's clock time says nothing about today.
  assert.equal(calendarSuggestionReason({...item,start:"2026-12-29T09:00:00.000Z"},"2026-12-30","Europe/Prague","en"),
    "The title starts with “Zaplatit”. From the calendar Osobní, today.");
  assert.equal(calendarTaskDay("2027-01-01","2026-12-31","cs"),"zítra");
  for(const [day,text] of [["2026-12-30","středu 30. prosince"],["2027-01-02","sobotu 2. ledna"],
    ["2027-01-03","neděli 3. ledna"],["2027-01-04","pondělí 4. ledna"],["2026-12-29","zítra"]])
    assert.equal(calendarTaskOnDay(day,"2026-12-28","cs"),text);
  assert.match(calendarTaskDay("2027-01-04","2026-12-31","cs"),/^pondělí 4\. ledna$/);
});
