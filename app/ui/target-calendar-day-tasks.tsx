"use client";
/** #601: the owner's open tasks in the target-only Calendar, beside its events. Read-only: a row opens the
 * task's detail. Titles live only in this component's memory and go away on hide, offline and sign-out. */
import {useCallback,useEffect,useLayoutEffect,useMemo,useState,useSyncExternalStore,type ReactNode} from "react";
import {useTargetGeneration,useTargetRuntime} from "./target-data-provider";
import {openTargetDetail} from "./target-detail-state";
import {useTargetTick,useTargetWake} from "./use-target-revalidation";
import {targetOverviewGate} from "../../lib/target-my-plan-embed";
import {refusalBudgetFor} from "../../lib/target-refusal-budget";
import {subscribeTargetChange} from "../../lib/target-data-invalidation";
import {subscribePrivateTaskCreate} from "../../lib/target-private-task-create-coordinator";
import {detailIdOk} from "../../lib/target-detail-route";
import "./target-calendar-tasks.css";
import {readCalendarDayTasks,type CalendarDayTask} from "../../lib/target-calendar-day-tasks";

type Language="cs"|"en";
const copy={
  cs:{untimed:"Bez času",task:"Úkol",deadline:"Úkol · termín",due:"termín",open:(title:string)=>`Otevřít úkol: ${title}`,
    failed:"Úkoly se nepodařilo načíst.",retry:"Zkusit znovu",partial:"Úkolů je moc, zobrazuji jen první z nich."},
  en:{untimed:"No time",task:"Task",deadline:"Task · deadline",due:"deadline",open:(title:string)=>`Open task: ${title}`,
    failed:"Tasks could not be loaded.",retry:"Retry",partial:"There are too many tasks, only the first ones are shown."},
};
type Read={key:string}&({status:"ready";tasks:CalendarDayTask[];partial:boolean}|{status:"failed"});

type ReaderProps={from:string;to:string;onState:(state:CalendarDayTasks|null)=>void};
/** Mounted only on the open Calendar (which itself stays mounted elsewhere), so no other screen reads or
 * re-verifies the session because of it. Leaving the Calendar takes the titles away as well.
 * The same gate as Home and Upcoming: a session check that fails, even within one login, ends the read and
 * takes the titles away until a check succeeds. */
export function CalendarDayTasksReader(props:ReaderProps){
  const runtime=useTargetRuntime(),generation=useTargetGeneration();
  const subscribe=useMemo(()=>(notify:()=>void)=>runtime?runtime.subscribeOutcome(notify):()=>{},[runtime]);
  const outcome=useSyncExternalStore(subscribe,()=>runtime?runtime.lastOutcome():null,()=>null);
  const gate=targetOverviewGate(runtime,generation,outcome);
  if(gate.kind==="ready")return <VerifiedReader key={gate.generation} {...props}/>;
  return gate.kind==="checking"?null:<UnverifiedReader onState={props.onState}/>;
}
function UnverifiedReader({onState}:Pick<ReaderProps,"onState">){
  const runtime=useTargetRuntime();
  useLayoutEffect(()=>{
    onState({read:{key:"",status:"failed"},reload:()=>{refusalBudgetFor(runtime).reset();void runtime?.refresh();}});
    return()=>onState(null);
  },[runtime,onState]);
  return null;
}
function VerifiedReader({from,to,onState}:ReaderProps){
  const {read,reload}=useCalendarDayTasks(from,to);
  useLayoutEffect(()=>{onState({read,reload});},[read,reload,onState]);
  useLayoutEffect(()=>()=>onState(null),[onState]);
  return null;
}
function useCalendarDayTasks(from:string,to:string){
  const runtime=useTargetRuntime(),generation=useTargetGeneration();
  const [read,setRead]=useState<Read|null>(null);
  const [turn,setTurn]=useState(0),[hidden,setHidden]=useState(false);
  const active=generation!=="",key=`${generation}:${from}:${to}`;
  const reload=useCallback(()=>setTurn(n=>n+1),[]);
  const conceal=()=>{setHidden(true);setRead(null);};
  const {markHidden}=useTargetWake({hide:conceal,signedOut:conceal,ready:()=>{setHidden(false);reload();}});
  // Access can change without a new session, so the minute poll reads again as well.
  useTargetTick(reload);
  useEffect(()=>active?subscribeTargetChange(reload):undefined,[active,reload]);
  useEffect(()=>active&&runtime?subscribePrivateTaskCreate(runtime,generation,change=>{
    if(change.confirmedTaskId)reload();
  }):undefined,[active,runtime,generation,reload]);
  useEffect(()=>{
    if(!active||hidden)return;
    if(document.visibilityState==="hidden"||!navigator.onLine){markHidden();setHidden(true);setRead(null);return;}
    const controller=new AbortController();
    void readCalendarDayTasks({from,to},controller.signal).then(result=>{
      if(controller.signal.aborted)return;
      if(result.ok===true){setRead({key,status:"ready",tasks:result.tasks,partial:result.partial});return;}
      setRead({key,status:"failed"});
      if(result.reason==="signed-out"&&runtime&&refusalBudgetFor(runtime).admit())void runtime.reportRefusal("session_revoked");
    });
    return()=>controller.abort();
  },[active,hidden,from,to,key,turn,runtime,markHidden]);
  return {read:active&&!hidden&&read?.key===key?read:null,reload};
}
export type CalendarDayTasks=ReturnType<typeof useCalendarDayTasks>;

function TaskTitle({task,day,language,canOpen,className,children}:{
  task:CalendarDayTask;language:Language;canOpen:boolean;className:string;children:ReactNode;
  /** Shown beside the title; the button's name says it too. */
  day?:string;
}){
  if(!canOpen||!detailIdOk(task.id))return <div className={className}>{children}</div>;
  return <button type="button" className={className} data-detail-row={"task:"+task.id}
    aria-label={[copy[language].open(task.title),day,task.deadline&&copy[language].due].filter(Boolean).join(", ")}
    onClick={event=>openTargetDetail({kind:"task",id:task.id,view:"MyPlanPreview"},event.currentTarget)}>{children}</button>;
}
/** The tasks of the shown day, above its time axis. Also says when the tasks could not be read. */
export function CalendarDayTaskList({state,tasks,language,canOpen}:{
  state:CalendarDayTasks|null;tasks:readonly CalendarDayTask[];language:Language;canOpen:boolean;
}){
  const t=copy[language],read=state?.read;
  if(read?.status==="failed")return <div className="calendarSourceNotice" data-testid="calendar-tasks-failed">
    <p role="alert">{t.failed}</p><button type="button" onClick={state?.reload}>{t.retry}</button></div>;
  if(!tasks.length&&!read?.partial)return null;
  return <section className="dayTimelineUntimed" data-testid="calendar-day-tasks" aria-labelledby="calendar-day-tasks-title">
    <h4 id="calendar-day-tasks-title">{t.untimed}</h4>
    <ul>{tasks.map(task=><li key={task.id}>
      <TaskTitle task={task} language={language} canOpen={canOpen} className="calendarDayTask">
        <strong>{task.title}</strong><small>{task.deadline?t.deadline:t.task}</small></TaskTitle></li>)}</ul>
    {read?.partial&&<p role="status">{t.partial}</p>}
  </section>;
}
/** One task in the list of the coming days. */
export function CalendarTaskCard({task,language,canOpen}:{task:CalendarDayTask;language:Language;canOpen:boolean}){
  const day=new Intl.DateTimeFormat(language==="cs"?"cs-CZ":"en-GB",{weekday:"short",day:"numeric",month:"short",timeZone:"UTC"})
    .format(new Date(task.day+"T12:00:00Z"));
  return <article className="calendarAgendaItem" data-calendar-task={task.id}>
    <TaskTitle task={task} day={day} language={language} canOpen={canOpen} className="calendarAgendaOpen">
      <span>{day}</span><strong>{task.title}</strong><small>{task.deadline?copy[language].deadline:copy[language].task}</small>
    </TaskTitle>
  </article>;
}
