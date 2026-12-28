"use client";
/** #573: tasks from calendar events. My Plan offers what reads like a task; the Calendar has a manual
 * "Create task". Both use one controller: one write at a time, and a command whose outcome is unknown is
 * kept in memory and sent again unchanged. Nothing is queued or stored in the browser. */
import {useCallback,useEffect,useRef,useState,type ReactNode} from "react";
import {useTargetGeneration,useTargetRuntime} from "./target-data-provider";
import {openTargetDetail} from "./target-detail-state";
import {refusalBudgetFor} from "../../lib/target-refusal-budget";
import {emitTargetChange,subscribeTargetChange} from "../../lib/target-data-invalidation";
import {fetchCalendarEventTasks,fetchCalendarSuggestions,sendCalendarTask,
  type CalendarEventTask,type CalendarEventTasks,type CalendarSuggestion,type CalendarSuggestions,
  type CalendarTaskWrite,type CalendarTaskWriteFailure} from "../../lib/target-calendar-tasks-client";
import {calendarSuggestionReason,calendarTaskDay,calendarTaskOnDay,calendarTaskToday,calendarTasksCopy,
  type CalendarTasksLanguage} from "../../lib/target-calendar-tasks-copy";
import "./target-calendar-tasks.css";

const SHOWN=3;
type Undo={eventKey:string;revision:number;restoreGeneration:string;taskId:string|null};
type Subject={title:string;day:string|null;series?:boolean;undoneTaskId?:string|null};
type Outcome=
  |{kind:"idle"}
  |{kind:"saving";subject:Subject}
  |{kind:"uncertain";command:CalendarTaskWrite;subject:Subject}
  |{kind:"done";action:CalendarTaskWrite["action"];subject:Subject;undo:Undo|null}
  |{kind:"failed";reason:Exclude<CalendarTaskWriteFailure,"uncertain">};

function useCalendarTaskWrites(generation:string,reload:(decidedKey?:string)=>void,onEventChanged?:()=>void){
  const runtime=useTargetRuntime();
  const [outcome,setOutcome]=useState<Outcome>({kind:"idle"});
  const busy=useRef(false);
  const epoch=useRef(0);
  const eventChanged=useRef(onEventChanged);
  eventChanged.current=onEventChanged;
  // Another identity (or leaving the screen) ends the right to show the previous one's result.
  useEffect(()=>{setOutcome({kind:"idle"});busy.current=false;return()=>{epoch.current++;};},[generation]);
  const refused=useCallback(()=>{
    if(runtime&&refusalBudgetFor(runtime).admit())void runtime.reportRefusal("session_revoked");
  },[runtime]);
  const run=useCallback(async(command:CalendarTaskWrite,subject:Subject,again=false)=>{
    if(busy.current)return;
    busy.current=true;
    const mine=epoch.current;
    setOutcome({kind:"saving",subject});
    const result=await sendCalendarTask(command);
    if(epoch.current!==mine)return;
    busy.current=false;
    if(result.ok===false){
      // "Too many requests" for the repeated command says nothing about the first attempt.
      if(result.reason==="uncertain"||(again&&result.reason==="busy")){setOutcome({kind:"uncertain",command,subject});return;}
      setOutcome({kind:"failed",reason:result.reason});
      if(result.reason==="signed-out")refused();else reload();
      if(result.reason==="event-changed")eventChanged.current?.();
      return;
    }
    const {eventKey,revision,taskId}=result.written;
    setOutcome({kind:"done",action:command.action,subject,undo:command.action==="undo"?null
      :{eventKey,revision,restoreGeneration:command.restoreGeneration,taskId}});
    // The screens that list tasks read them again; the row is never made up here.
    if(command.action==="accept"&&taskId)emitTargetChange({kind:"task",id:taskId,change:"updated"});
    if(command.action==="undo"&&subject.undoneTaskId)emitTargetChange({kind:"task",id:subject.undoneTaskId,change:"deleted"});
    reload(eventKey);
  },[reload,refused]);
  const undo=useCallback((from:Undo,subject:Subject)=>run({action:"undo",commandId:crypto.randomUUID(),
    restoreGeneration:from.restoreGeneration,eventKey:from.eventKey,expectedRevision:from.revision},
    {...subject,undoneTaskId:from.taskId}),[run]);
  return {outcome,run,undo,refused,close:useCallback(()=>setOutcome({kind:"idle"}),[]),
    blocked:outcome.kind==="saving"||outcome.kind==="uncertain"};
}
type Writes=ReturnType<typeof useCalendarTaskWrites>;

/** The result of the last action, with Undo. It takes the focus only when the pressed button is gone. */
function CalendarTaskOutcome({writes,today,language}:{writes:Writes;today:string;language:CalendarTasksLanguage}){
  const copy=calendarTasksCopy[language],{outcome}=writes;
  const box=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(outcome.kind==="idle"||outcome.kind==="saving")return;
    const frame=requestAnimationFrame(()=>{
      box.current?.scrollIntoView({block:"nearest"});
      const active=document.activeElement;
      if(active&&active!==document.body&&active.isConnected)return;
      (box.current?.querySelector("button")??box.current)?.focus({preventScroll:true});
    });
    return()=>cancelAnimationFrame(frame);
  },[outcome]);
  if(outcome.kind==="idle")return null;
  // The closed message leaves the focus on the next suggestion, otherwise on the page title.
  const close=()=>{
    const next=box.current?.closest(".lumiSuggestions")?.querySelector<HTMLElement>(".lumiSuggestionAccept")??
      document.querySelector<HTMLElement>(".appPane .pageTitleRow h1");
    writes.close();
    next?.focus({preventScroll:true});
  };
  const day=(subject:Subject)=>subject.day?calendarTaskOnDay(subject.day,today,language):"";
  const text=outcome.kind==="saving"?copy.saving
    :outcome.kind==="uncertain"?copy.uncertain
    :outcome.kind==="failed"?copy.failures[outcome.reason]
    :outcome.action==="undo"?copy.undone(outcome.subject.title)
    :outcome.action==="accept"?copy.accepted(outcome.subject.title,day(outcome.subject))
    :outcome.subject.series?copy.dismissedAll(outcome.subject.title):copy.dismissed(outcome.subject.title);
  return <div ref={box} tabIndex={-1} className="calendarTaskOutcome" data-testid="calendar-task-outcome" data-outcome={outcome.kind}
    role={outcome.kind==="failed"||outcome.kind==="uncertain"?"alert":"status"}>
    <span>{text}</span>
    {outcome.kind==="uncertain"&&<button type="button" onClick={()=>void writes.run(outcome.command,outcome.subject,true)}>{copy.retry}</button>}
    {outcome.kind==="done"&&outcome.undo&&<button type="button" onClick={()=>void writes.undo(outcome.undo!,outcome.subject)}>{copy.undo}</button>}
    {(outcome.kind==="done"||outcome.kind==="failed")&&
      <button type="button" className="calendarTaskOutcomeClose" aria-label={copy.close} onClick={close}>×</button>}
  </div>;
}

/** The one look of a Lumi suggestion on a list: dashed purple surface, ✦ and the words. */
export function LumiSuggestionCard({badge,title,facts,why,children}:{
  badge:string;title:string;facts:ReactNode;why:ReactNode;children:ReactNode;
}){
  return <article className="lumiSuggestionCard">
    <p className="lumiSuggestionBadge"><span aria-hidden="true">✦</span> {badge}</p>
    <h3>{title}</h3>
    <p className="lumiSuggestionFacts">{facts}</p>
    {why}
    <div className="lumiSuggestionActions">{children}</div>
  </article>;
}

/** `ready` is a verified plan of today; `version` changes whenever the plan or the calendar was read again. */
export function useCalendarSuggestions(enabled:boolean,ready:boolean,version:unknown,feed:unknown){
  const generation=useTargetGeneration();
  const [page,setPage]=useState<CalendarSuggestions|null>(null);
  const [turn,setTurn]=useState(0);
  const [all,setAll]=useState(false); // here, because the block leaves while the plan is read again
  const reload=useCallback((decidedKey?:string)=>{
    // The decided card leaves at once; the next read confirms it.
    if(decidedKey)setPage(old=>old&&{...old,suggestions:old.suggestions.filter(item=>
      item.eventKey!==decidedKey&&item.seriesKey!==decidedKey)});
    setTurn(n=>n+1);
  },[]);
  const writes=useCalendarTaskWrites(generation,reload);
  const {refused}=writes;
  useEffect(()=>{
    if(!enabled||!ready)return;
    const controller=new AbortController();
    void fetchCalendarSuggestions(controller.signal).then(result=>{
      if(controller.signal.aborted)return;
      setPage(result.ok?result.reply:null);
      if(result.ok===false&&result.reason==="signed-out")refused();
    });
    return()=>controller.abort();
  },[enabled,ready,version,feed,turn,generation,refused]);
  return {page:enabled?page:null,writes,all,setAll};
}

export function CalendarSuggestionBlock({state,language}:{
  state:ReturnType<typeof useCalendarSuggestions>;language:CalendarTasksLanguage;
}){
  const copy=calendarTasksCopy[language],{page,writes,all,setAll}=state;
  const list=useRef<HTMLUListElement>(null);
  const zone=page?.timeZone??Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today=calendarTaskToday(Date.now(),zone);
  const items=page?.suggestions??[];
  if(!items.length&&writes.outcome.kind==="idle")return null;
  const shown=all?items:items.slice(0,SHOWN);
  return <section className="lumiSuggestions" data-testid="calendar-suggestions"
    aria-label={copy.heading}>
    {items.length>0&&<h2>{copy.heading}</h2>}
    <CalendarTaskOutcome writes={writes} today={today} language={language}/>
    {items.length>0&&<ul ref={list}>{shown.map(item=><li key={item.eventKey}>
      <SuggestionItem item={item} page={page!} writes={writes} today={today} language={language}/></li>)}</ul>}
    {items.length>shown.length&&<button type="button" className="lumiSuggestionsMore" onClick={()=>{
      setAll(true);
      requestAnimationFrame(()=>list.current?.children[SHOWN]?.querySelector<HTMLElement>(".lumiSuggestionAccept")?.focus());
    }}>
      {copy.more(items.length-shown.length)}</button>}
  </section>;
}
function SuggestionItem({item,page,writes,today,language}:{
  item:CalendarSuggestion;page:CalendarSuggestions;writes:Writes;today:string;language:CalendarTasksLanguage;
}){
  const copy=calendarTasksCopy[language];
  const [choosing,setChoosing]=useState(false);
  const first=useRef<HTMLButtonElement>(null),dismiss=useRef<HTMLButtonElement>(null);
  const returning=useRef(false);
  useEffect(()=>{
    if(choosing)first.current?.focus();
    else if(returning.current){returning.current=false;dismiss.current?.focus();}
  },[choosing]);
  const cancel=()=>{returning.current=true;setChoosing(false);};
  const base=()=>({commandId:crypto.randomUUID(),restoreGeneration:page.restoreGeneration,
    eventKey:item.eventKey,displayDigest:item.displayDigest});
  const notTask=(scope:"event"|"series")=>{
    setChoosing(false);
    void writes.run({action:"dismiss",...base(),scope,
      expectedRevision:scope==="series"?item.seriesRevision:item.revision},
      {title:item.title,day:item.day,series:scope==="series"});
  };
  return <LumiSuggestionCard badge={copy.badge} title={item.title}
    facts={<>{calendarTaskDay(item.day,today,language)} · {copy.target}</>}
    why={<details><summary aria-label={copy.whyLabel(item.title)}>{copy.why}</summary>
      <p>{calendarSuggestionReason(item,today,page.timeZone,language)}</p></details>}>
    {choosing?<div role="group" className="lumiSuggestionChoice" aria-label={copy.dismissLabel(item.title)}
      onKeyDown={event=>{if(event.key==="Escape"){event.stopPropagation();cancel();}}}>
      <span>{copy.repeats}</span>
      <button ref={first} type="button" disabled={writes.blocked} onClick={()=>notTask("event")}>{copy.onlyThis}</button>
      <button type="button" disabled={writes.blocked} onClick={()=>notTask("series")}>{copy.allRepeats}</button>
      <button type="button" onClick={cancel}>{copy.cancel}</button>
    </div>:<>
      <button type="button" className="lumiSuggestionAccept" disabled={writes.blocked} aria-label={copy.acceptLabel(item.title)}
        onClick={()=>void writes.run({action:"accept",...base(),expectedRevision:item.revision,day:item.day},
          {title:item.title,day:item.day})}>{copy.accept}</button>
      <button ref={dismiss} type="button" disabled={writes.blocked} aria-label={copy.dismissLabel(item.title)}
        onClick={()=>item.seriesKey?setChoosing(true):notTask("event")}>{copy.dismiss}</button>
    </>}
  </LumiSuggestionCard>;
}

/** Calendar: the decision about every shown event. `version` changes when the calendar was read again. */
export function useCalendarEventTasks(enabled:boolean,range:{from:number;to:number}|null,version:unknown,
  onEventChanged:()=>void){
  const generation=useTargetGeneration();
  const [page,setPage]=useState<{generation:string;reply:CalendarEventTasks}|null>(null);
  const [turn,setTurn]=useState(0);
  const reload=useCallback((decidedKey?:string)=>{
    // Until the next read the decided event offers nothing, so a second press cannot replace the Undo.
    if(decidedKey)setPage(old=>old&&{...old,reply:{...old.reply,
      events:old.reply.events.filter(event=>event.eventKey!==decidedKey)}});
    setTurn(n=>n+1);
  },[]);
  const writes=useCalendarTaskWrites(generation,reload,onEventChanged);
  const {refused}=writes;
  const from=range?.from,to=range?.to,active=enabled&&generation!==""&&from!==undefined&&to!==undefined;
  // A task finished, moved or deleted elsewhere in the app may change what the event offers.
  useEffect(()=>active?subscribeTargetChange(()=>reload()):undefined,[active,reload]);
  useEffect(()=>{
    if(!active)return;
    const controller=new AbortController();
    void fetchCalendarEventTasks({from:from!,to:to!},controller.signal).then(result=>{
      if(controller.signal.aborted)return;
      setPage(result.ok?{generation,reply:result.reply}:null);
      if(result.ok===false&&result.reason==="signed-out")refused();
    });
    return()=>controller.abort();
  },[active,from,to,version,turn,generation,refused]);
  return {page:active&&page?.generation===generation?page.reply:null,writes};
}
type EventTasks=ReturnType<typeof useCalendarEventTasks>;

export function CalendarEventTaskOutcome({state,language}:{state:EventTasks;language:CalendarTasksLanguage}){
  const zone=state.page?.timeZone??Intl.DateTimeFormat().resolvedOptions().timeZone;
  return <CalendarTaskOutcome writes={state.writes} today={calendarTaskToday(Date.now(),zone)} language={language}/>;
}
/** What one event offers: create a task, or open the one it already has. */
export function CalendarEventTaskAction({state,eventId,language,canOpen,onAct}:{
  state:EventTasks;eventId:string;language:CalendarTasksLanguage;canOpen:boolean;onAct?:()=>void;
}){
  const copy=calendarTasksCopy[language],{page,writes}=state;
  const item:CalendarEventTask|undefined=page?.events.find(event=>event.eventId===eventId);
  if(!page||!item)return null;
  if(item.state==="task")return <div className="calendarEventTask">
    {item.taskId&&canOpen?<button type="button" data-event-open-task aria-label={copy.openLabel(item.title)}
      onClick={event=>{const id=item.taskId!,opener=event.currentTarget;onAct?.();openTargetDetail({kind:"task",id,view:"MyPlanPreview"},opener);}}>
      {copy.open}</button>:<p>{copy.already}</p>}
  </div>;
  const day=item.day;
  if(!item.canCreate||!day)return null;
  const today=calendarTaskToday(Date.now(),page.timeZone);
  return <div className="calendarEventTask">
    <p>{copy.willCreate(item.title,calendarTaskOnDay(day,today,language))}</p>
    <button type="button" data-event-new-task disabled={writes.blocked} aria-label={copy.createLabel(item.title)}
      onClick={()=>{
        onAct?.();
        void writes.run({action:"accept",commandId:crypto.randomUUID(),restoreGeneration:page.restoreGeneration,
          eventKey:item.eventKey,displayDigest:item.displayDigest,expectedRevision:item.revision,day},{title:item.title,day});
      }}>{copy.create}</button>
  </div>;
}
