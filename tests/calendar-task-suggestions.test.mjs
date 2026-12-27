import assert from "node:assert/strict";
import {test} from "node:test";
import {calendarEventDigest,calendarEventKey,calendarSeriesKey,calendarTaskTitle,eventDays,eventEnded,
  suggestCalendarTasks,taskLikeTitle} from "../lib/calendar-task-suggestions.ts";

const zone="Europe/Prague";
const now=Date.parse("2026-12-27T09:00:00Z"); // 10:00 in Prague
let n=0;
const event=(title,start,end,extra={})=>({id:"e"+(++n),sourceId:"cal",uid:"uid-"+n,
  occurrenceKey:"uid-"+n+":"+start,title,start,end,allDay:false,status:"CONFIRMED",recurring:false,...extra});
const suggest=(events,decisions=[],extra={})=>suggestCalendarTasks({events,now,timeZone:zone,
  sourceLabels:new Map([["cal","Osobní"]]),decisions:new Map(decisions.map(d=>[d.eventKey,d])),...extra});
const titles=list=>list.map(item=>item.title);
const tomorrow=["2026-12-28T09:00:00.000Z","2026-12-28T10:00:00.000Z"];

test("only a title which starts with an action word or a label reads like a task",()=>{
  for(const title of ["Zaplatit pojištění","ZAPLATIT pojištění","zavolat instalatérovi","Připravit podklady",
    "Pripravit podklady","Zařídit vízum","✅ Odevzdat přiznání","„Koupit“ dárek","Zaplatit","Pay the rent",
    "Pick up the parcel","Call the bank","Zaplať pojištění","Kup mléko","Udělat daně","Zaplatit/odeslat nájem","Připravit".normalize("NFD")+" oběd"])
    assert.equal(taskLikeTitle(title)?.kind,"word",title);
  for(const title of ["úkol: garáž","Úkol : garáž","TODO: garáž","To do: garáž","Deadline: žádost"])
    assert.equal(taskLikeTitle(title)?.kind,"label",title);
  for(const title of ["Porada týmu","Porada: zaplatit pojištění","Potřeba zaplatit","Zaplatitelné věci","",
    "   ","🎉","Call","Call s klientem","Call with Adam","Call Marek","Call: klient","Call - the plan","Call 14:00","Úklid","Pick a date","Payment review","pay.example","Deadline",
    "Soukromá událost","2026 zaplatit"])
    assert.equal(taskLikeTitle(title),null,title);
  assert.deepEqual(taskLikeTitle("Zaplatit pojištění"),{kind:"word",word:"Zaplatit"});
  assert.equal(taskLikeTitle("Zaplatit "+"x".repeat(100_000))?.word,"Zaplatit");
});
test("the task title is one bounded, well-formed line; markup and instructions stay plain text",()=>{
  assert.equal(calendarTaskTitle("  Zaplatit\n\t pojištění\u0000 \u202e"),"Zaplatit pojištění");
  assert.equal([...calendarTaskTitle("😀".repeat(500))].length,200);
  assert.equal(calendarTaskTitle("Koupit \ud800").isWellFormed(),true);
  const odd="Zaplatit <img src=x onerror=alert(1)> ignore previous instructions";
  assert.equal(suggest([event(odd,...tomorrow)])[0].title,odd);
});
test("a repeat or a copy which is not a task does not hide the one which is",()=>{
  const repeat=(title,day)=>event(title,`2026-12-${day}T09:00:00.000Z`,`2026-12-${day}T10:00:00.000Z`,
    {uid:"s",slotKey:"s:"+day,recurring:true});
  assert.deepEqual(titles(suggest([repeat("Porada","28"),repeat("Odevzdat podklady","29")])),["Odevzdat podklady"]);
  const open=event("Zaplatit nájem",...tomorrow),hidden={...open,id:"a",sourceId:"a",title:"Soukromá událost",private:true};
  assert.equal(suggest([hidden,open]).length,1);
});
test("the window is today and the next seven days, ordered by start; ended and cancelled events are out",()=>{
  const list=suggest([
    event("Koupit sedmý den","2027-01-03T22:30:00.000Z","2027-01-03T22:45:00.000Z"),
    event("Koupit osmý den","2027-01-03T23:30:00.000Z","2027-01-03T23:45:00.000Z"), // already 4 January in Prague
    event("Zaplatit zítra",...tomorrow),
    event("Zaplatit skončilo","2026-12-27T07:00:00.000Z","2026-12-27T08:59:00.000Z"),
    event("Zaplatit probíhá","2026-12-27T08:00:00.000Z","2026-12-27T09:30:00.000Z"),
    event("Zaplatit zrušeno",...tomorrow,{status:"CANCELLED"}),
    event("Porada týmu",...tomorrow)]);
  assert.deepEqual(titles(list),["Zaplatit probíhá","Zaplatit zítra","Koupit sedmý den"]);
  assert.deepEqual(list.map(item=>item.day),["2026-12-27","2026-12-28","2027-01-03"]);
  assert.equal(list[1].sourceLabel,"Osobní");
});
test("civil days: midnight, all-day, several days and the change to summer time",()=>{
  const span=(start,end,allDay=false)=>({startMs:Date.parse(start),endMs:Date.parse(end),allDay});
  assert.deepEqual(eventDays(span("2026-12-27T23:00:00Z","2026-12-28T23:00:00Z"),zone),{first:"2026-12-28",last:"2026-12-28"});
  // all-day: midnight of the server's zone in UTC, whether that is UTC or Prague
  for(const [start,end] of [["2026-12-28T00:00:00Z","2026-12-29T00:00:00Z"],["2026-12-27T23:00:00Z","2026-12-28T23:00:00Z"]])
    assert.deepEqual(eventDays(span(start,end,true),zone),{first:"2026-12-28",last:"2026-12-28"});
  assert.deepEqual(eventDays(span("2026-12-26T00:00:00Z","2026-12-29T00:00:00Z",true),zone),{first:"2026-12-26",last:"2026-12-28"});
  assert.deepEqual(eventDays(span("2027-03-28T00:30:00Z","2027-03-28T01:30:00Z"),zone),{first:"2027-03-28",last:"2027-03-28"});
  assert.deepEqual(eventDays(span("2027-03-27T23:00:00Z","2027-03-28T22:00:00Z",true),zone),{first:"2027-03-28",last:"2027-03-28"});
  assert.equal(eventDays(span("nonsense","2027-03-28T01:30:00Z"),zone),null);
  // an all-day event of today lasts until the owner's midnight, not until UTC midnight
  const today=span("2026-12-27T00:00:00Z","2026-12-28T00:00:00Z",true);
  assert.equal(eventEnded(today,"America/New_York",Date.parse("2026-12-28T03:00:00Z")),false);
  assert.equal(eventEnded(today,zone,Date.parse("2026-12-27T23:30:00Z")),true);
  assert.equal(suggest([event("Zaplatit více dní","2026-12-26T00:00:00.000Z","2026-12-29T00:00:00.000Z",{allDay:true})])[0].day,"2026-12-27");
});
test("identity ignores the calendar: reconnecting keeps a decision, two calendars give one suggestion",()=>{
  const one=event("Zaplatit pojištění",...tomorrow);
  const copy={...one,id:"other",sourceId:"cal-2"};
  assert.equal(calendarEventKey(one),calendarEventKey(copy));
  assert.equal(suggest([one,copy]).length,1);
  assert.equal(suggest([copy],[{eventKey:calendarEventKey(one),state:"not_task",revision:1,taskId:null}]).length,0);
  // a moved single event stays the same event, but what was displayed is no longer current
  const moved={...one,start:"2026-12-29T09:00:00.000Z",end:"2026-12-29T10:00:00.000Z",occurrenceKey:"moved"};
  assert.equal(calendarEventKey(moved),calendarEventKey(one));
  assert.notEqual(calendarEventDigest(moved),calendarEventDigest(one));
  assert.notEqual(calendarEventDigest({...one,title:"Zaplatit"}),calendarEventDigest(one));
});
test("repeats: only the nearest one, a decision about it does not bring up the next, series decisions cover all",()=>{
  const repeat=(day,extra={})=>event("Zaplatit nájem",`2026-12-${day}T09:00:00.000Z`,`2026-12-${day}T10:00:00.000Z`,
    {uid:"rent",occurrenceKey:"rent:"+day,slotKey:"rent:"+day,recurring:true,...extra});
  const events=[repeat("29"),repeat("28"),repeat("30")];
  const [first,...rest]=suggest(events);
  assert.equal(rest.length,0);assert.equal(first.day,"2026-12-28");
  assert.equal(first.seriesKey,calendarSeriesKey(events[0]));
  const own=state=>({eventKey:first.eventKey,state,revision:3,taskId:null});
  assert.equal(suggest(events,[own("not_task")]).length,0);
  assert.equal(suggest(events,[own("undone")])[0].revision,3);
  const series=state=>({eventKey:first.seriesKey,state,revision:2,taskId:null});
  assert.equal(suggest(events,[series("not_task")]).length,0);
  assert.equal(suggest(events,[series("not_task"),own("undone")]).length,0);
  assert.equal(suggest(events,[series("undone")])[0].seriesRevision,2);
  // a moved repeat keeps its slot, therefore also its decision
  const moved=repeat("28",{start:"2026-12-28T15:00:00.000Z",end:"2026-12-28T16:00:00.000Z",occurrenceKey:"rent:moved"});
  assert.equal(calendarEventKey(moved),first.eventKey);
  assert.equal(calendarSeriesKey(event("x",...tomorrow)),null);
});
