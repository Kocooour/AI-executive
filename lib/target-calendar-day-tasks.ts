/** #601: the owner's private open tasks by civil day for the target Calendar. Read-only. A task is on its
 * planned day (Kdy), one without it on the day of its deadline, exactly once.
 * The authorized day read (`fetchC2Day`) selects by the EARLIER of the two dates, so a task planned for today
 * with a past deadline is only in its `today` window. That window up to the last shown day holds every task of
 * the shown days (neither date is before the earlier one); the rest of it is left out here. */
import {readWithTransientRetry} from "./target-scope-read-retry";
import {fetchC2Day,type C2Failure,type C2Task} from "./target-upcoming-home-client";

export type CalendarDayTask={id:string;title:string;day:string;deadline:boolean};
export type CalendarDayTasksResult=
  |{ok:true;tasks:CalendarDayTask[];partial:boolean}
  |{ok:false;reason:C2Failure};
/** Far more than the open private tasks up to a shown day; what is left out is said on the screen. */
export const CALENDAR_TASK_PAGES=5;

const dayTask=({taskId,title,attentionOn,whenOn}:C2Task):CalendarDayTask=>
  ({id:taskId,title,day:whenOn??attentionOn,deadline:whenOn===null});

/** All pages of `from`..`to` (both included), or a failure: a part of a changed list is never shown. */
export async function readCalendarDayTasks(range:{from:string;to:string},signal:AbortSignal,
  read:typeof fetchC2Day=fetchC2Day):Promise<CalendarDayTasksResult>{
  const all=()=>pages(range,signal,read);
  return readWithTransientRetry(all,{alive:()=>!signal.aborted});
}
async function pages({from,to}:{from:string;to:string},signal:AbortSignal,
  read:typeof fetchC2Day):Promise<CalendarDayTasksResult>{
  const tasks:CalendarDayTask[]=[],seen=new Set<string>();
  let cursor:string|undefined;
  for(let n=0;n<CALENDAR_TASK_PAGES;n++){
    const result=await read({window:"today",evaluationDate:to,throughDate:null,
      areaFilter:"personal",limit:100,cursor,signal});
    if(result.ok===false)return {ok:false,reason:result.reason};
    for(const task of result.value.tasks){
      if(seen.has(task.taskId))return {ok:false,reason:"stale"};
      seen.add(task.taskId);
      const item=dayTask(task);
      if(item.day>=from&&item.day<=to)tasks.push(item);
    }
    if(!result.value.hasMore||result.value.nextCursor===null)return {ok:true,tasks,partial:false};
    cursor=result.value.nextCursor;
  }
  return {ok:true,tasks,partial:true};
}

/** The tasks of one day, without those which an event on the screen that day (`shown`) already leads to.
 * `links` covers more events than the screen does, so a link alone hides nothing. */
export function calendarTasksOn(tasks:readonly CalendarDayTask[],day:string,
  shown:readonly {id:string}[],links:readonly {eventId:string;taskId:string|null}[]):CalendarDayTask[]{
  const visible=new Set(shown.map(event=>event.id));
  const linked=new Set(links.filter(link=>visible.has(link.eventId)).map(link=>link.taskId));
  return tasks.filter(task=>task.day===day&&!linked.has(task.id));
}
/** Events and tasks of the coming days in one list: by day, the events of a day (in their order) before its tasks. */
export function mergeCalendarDays<E>(events:readonly {day:string;event:E}[],tasks:readonly CalendarDayTask[]):
  ({event:E}|{task:CalendarDayTask})[]{
  return [...events.map(({day,event})=>({day,kind:0,item:{event}})),...tasks.map(task=>({day:task.day,kind:1,item:{task}}))]
    .sort((a,b)=>a.day.localeCompare(b.day)||a.kind-b.kind).map(({item})=>item);
}
