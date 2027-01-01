import assert from "node:assert/strict";
import {test} from "node:test";
import {fetchC2Day} from "../lib/target-upcoming-home-client.ts";
import {CALENDAR_TASK_PAGES,calendarTasksOn,mergeCalendarDays,readCalendarDayTasks} from "../lib/target-calendar-day-tasks.ts";

const row=(taskId,whenOn,dueOn=null)=>({taskId,title:"T "+taskId,projectId:null,areaId:"a",areaKind:"private",dueOn,whenOn,
  attentionOn:[whenOn,dueOn].filter(Boolean).sort()[0]});
const ok=(tasks,nextCursor=null)=>({ok:true,value:{tasks,hasMore:nextCursor!==null,nextCursor}});
const signal=new AbortController().signal,range={from:"2026-03-29",to:"2026-04-05"};

test("#601 a task is on its planned day, one with a bare deadline on that day, from every page of the private list",async()=>{
  const asked=[];
  const result=await readCalendarDayTasks(range,signal,async input=>{
    asked.push(input);
    return asked.length===1?ok([row("old",null,"2026-03-28"),row("a","2026-03-29","2026-03-01")],"c.1")
      :ok([row("b",null,"2026-04-02"),row("late","2026-04-06","2026-04-05")]);
  });
  assert.deepEqual(result,{ok:true,partial:false,tasks:[
    {id:"a",title:"T a",day:"2026-03-29",deadline:false},{id:"b",title:"T b",day:"2026-04-02",deadline:true}]});
  assert.deepEqual(asked.map(x=>[x.window,x.evaluationDate,x.throughDate,x.areaFilter,x.cursor]),
    [["today","2026-04-05",null,"personal",undefined],["today","2026-04-05",null,"personal","c.1"]]);
});
test("#601 a failed page shows nothing, a stale one is read once more, too many pages are said",async()=>{
  let n=0;
  assert.deepEqual(await readCalendarDayTasks(range,signal,async()=>n++?{ok:false,reason:"offline"}:ok([row("a","2026-03-30")],"c.1")),
    {ok:false,reason:"offline"});
  n=0;
  assert.equal((await readCalendarDayTasks(range,signal,async()=>n++?ok([]):{ok:false,reason:"stale"})).ok,true);
  n=0;
  const many=await readCalendarDayTasks(range,signal,async()=>ok([row("t"+n++,"2026-03-30")],"c."+n));
  assert.equal(many.partial,true);
  assert.equal(many.tasks.length,CALENDAR_TASK_PAGES);
});
test("#601 a list that changed between two pages is read again from the first one",async()=>{
  const body=(tasks,nextCursor)=>({tasks,hasMore:nextCursor!==null,nextCursor,window:"today",evaluationDate:range.to,throughDate:null,areaFilter:"personal"});
  for(const error of ["Cursor stale","Cursor expired"]){
    const cursors=[];
    const answer=(json,status=200)=>new Response(JSON.stringify(json),{status,headers:{"cache-control":"no-store","content-type":"application/json"}});
    const result=await readCalendarDayTasks(range,signal,input=>fetchC2Day(input,async url=>{
      cursors.push(new URL(url,"http://x").searchParams.get("cursor"));
      return cursors.length===2?answer({error},409)
        :answer(cursors.length===1?body([row("a","2026-03-30")],"c.1"):body([row("b","2026-03-31")],null));
    }));
    assert.deepEqual(result.ok&&result.tasks.map(t=>t.id),["b"]);
    assert.deepEqual(cursors,[null,"c.1",null]);
  }
});
test("#601 a task is left out only when an event shown that day leads to it",()=>{
  const tasks=[{id:"a",title:"A",day:"2026-03-30",deadline:false},{id:"b",title:"B",day:"2026-03-30",deadline:false}];
  const links=[{eventId:"e1",taskId:"a"},{eventId:"e2",taskId:null}];
  const ids=(...shown)=>calendarTasksOn(tasks,"2026-03-30",shown.map(id=>({id})),links).map(t=>t.id);
  assert.deepEqual(ids("e1","e2"),["b"]);
  assert.deepEqual(ids("e2"),["a","b"]);
});
test("#601 the coming days list events before the tasks of the same day",()=>{
  const task=(id,day)=>({id,title:id,day,deadline:false});
  const merged=mergeCalendarDays([{day:"2026-03-30",event:"e1"},{day:"2026-04-01",event:"e2"}],[task("x","2026-03-30"),task("y","2026-03-31")]);
  assert.deepEqual(merged.map(i=>"event" in i?i.event:i.task.id),["e1","x","y","e2"]);
});
