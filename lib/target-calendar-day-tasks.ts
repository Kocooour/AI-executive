/** #601: open tasks by civil day for the target Calendar. Read-only: the authorized day read of Upcoming
 * (`fetchC2Day`), asked from the day before, so that the first shown day is part of its window. A task is on
 * the earliest of its planned day and its deadline, exactly once, as everywhere else in the app. */
import {addDays} from "./target-defer-suggestion";
import {readWithTransientRetry} from "./target-scope-read-retry";
import {fetchC2Day,type C2Failure,type C2Task} from "./target-upcoming-home-client";

export type CalendarDayTask={id:string;title:string;day:string;deadline:boolean};
export type CalendarDayTasksResult=
  |{ok:true;tasks:CalendarDayTask[];partial:boolean}
  |{ok:false;reason:C2Failure};
/** Far more than a week of private tasks; what is left out is said on the screen. */
export const CALENDAR_TASK_PAGES=5;

const dayTask=({taskId,title,attentionOn,whenOn}:C2Task):CalendarDayTask=>
  ({id:taskId,title,day:attentionOn,deadline:whenOn!==attentionOn});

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
    const result=await read({window:"upcoming",evaluationDate:addDays(from,-1),throughDate:to,
      areaFilter:"all",limit:100,cursor,signal});
    if(result.ok===false)return {ok:false,reason:result.reason};
    for(const task of result.value.tasks){
      if(seen.has(task.taskId))return {ok:false,reason:"stale"};
      seen.add(task.taskId);tasks.push(dayTask(task));
    }
    if(!result.value.hasMore||result.value.nextCursor===null)return {ok:true,tasks,partial:false};
    cursor=result.value.nextCursor;
  }
  return {ok:true,tasks,partial:true};
}

/** The tasks of one day, without those the Calendar already shows that day as the event they were made from. */
export function calendarTasksOn(tasks:readonly CalendarDayTask[],day:string,
  events:readonly {taskId:string|null;day:string|null}[]):CalendarDayTask[]{
  return tasks.filter(task=>task.day===day&&!events.some(event=>event.taskId===task.id&&event.day===day));
}
/** Events and tasks of the coming days in one list: by day, the events of a day (in their order) before its tasks. */
export function mergeCalendarDays<E>(events:readonly {day:string;event:E}[],tasks:readonly CalendarDayTask[]):
  ({event:E}|{task:CalendarDayTask})[]{
  return [...events.map(({day,event})=>({day,kind:0,item:{event}})),...tasks.map(task=>({day:task.day,kind:1,item:{task}}))]
    .sort((a,b)=>a.day.localeCompare(b.day)||a.kind-b.kind).map(({item})=>item);
}
