"use client";
/** C-2: target-only Home and Upcoming; no legacy task store or cached rows. */
import {useCallback,useEffect,useMemo,useRef,useState,useSyncExternalStore} from "react";
import {useTargetGeneration,useTargetRuntime} from "./target-data-provider";
import {useTargetTick,useTargetWake} from "./use-target-revalidation";
import {useTargetScope} from "./target-scope-state";
import {TargetDataStatus} from "./target-data-status";
import {TargetHomeAttention} from "./target-home-attention";
import {deferCalendarFromFeed,type DeferCalendarFeed} from "../../lib/target-defer-calendar";
import type {DeferCalendar} from "../../lib/target-defer-suggestion";
import {TaskQuickScope,TaskQuickSquare,TaskQuickWhen,useTaskQuick,type TaskQuickApi} from "./target-task-quick-actions";
import {openTargetDetail} from "./target-detail-state";
import {detailIdOk} from "../../lib/target-detail-route";
import {targetOverviewGate} from "../../lib/target-my-plan-embed";
import {refusalBudgetFor} from "../../lib/target-refusal-budget";
import {subscribePrivateTaskCreate} from "../../lib/target-private-task-create-coordinator";
import {emitTargetChange,subscribeTargetChange} from "../../lib/target-data-invalidation";
import {localMyPlanDate,type MyPlanSliceFilter} from "../../lib/target-staging-my-plan-client";
import {readWithTransientRetry} from "../../lib/target-scope-read-retry";
import {
  c2AddDays,c2SevenDayGroups,fetchC2Day,fetchC2HomeSummary,
  type C2DayPage,type C2Summary,type C2Task,type C2Failure,
} from "../../lib/target-upcoming-home-client";
import "../target-staging/my-plan/preview/preview.css";
import "./target-overview.css";

type Language="cs"|"en";
type Kind="home"|"upcoming";
type Ready={
  status:"ready";key:string;today:C2DayPage|null;future:C2DayPage;summary:C2Summary|null;
  /** The view without the refresh counter: same actor generation, kind, scope and date. */
  base?:string;
};
type ViewState={status:"loading";key?:string}|{status:"error";key:string;reason:C2Failure}|Ready;
const local=(language:Language)=>language==="cs"?"cs-CZ":"en-GB";
const dayLabel=(day:string,language:Language)=>new Intl.DateTimeFormat(local(language),{
  weekday:"long",day:"numeric",month:"long",
}).format(new Date(day+"T12:00:00"));
const dateLabel=(day:string,language:Language)=>new Intl.DateTimeFormat(local(language),{
  day:"numeric",month:"numeric",year:"numeric",
}).format(new Date(day+"T12:00:00"));
const isSignedOut=(reason:C2Failure)=>reason==="signed-out";
function Why({task,language}:{task:C2Task;language:Language}){
  return <details className="targetOverviewWhy">
    <summary>{language==="cs"?"Proč?":"Why?"}</summary>
    <p>{language==="cs"?"Zobrazeny jsou položky, ke kterým máte přístup.":"Shows items you can access."}</p>
    {task.whenOn&&<p>{language==="cs"?"Osobní plán (When): ":"Personal plan (When): "}{dateLabel(task.whenOn,language)}</p>}
    {task.dueOn&&<p>{language==="cs"?"Termín: ":"Due date: "}{dateLabel(task.dueOn,language)}</p>}
    <p>{language==="cs"
      ?"Položka je přiřazena k nejbližšímu z těchto dat. Nemá automaticky označení naléhavosti."
      :"The earliest of these dates selects the day. This is not an urgency warning."}</p>
  </details>;
}
/** #532: with a quick-action scope the row gets the completion square, the When trigger and the swipe;
 * every row of these lists is the actor's own private task or a shared task assigned to them (editor or
 * admin by store invariant), the same writable signal as My Plan. */
function Row({task,language,view,openable,quick,group,planningRead,calendar}:{task:C2Task;language:Language;
  view:"Home"|"Upcoming";openable:boolean;quick:TaskQuickApi|null;group:string;planningRead:boolean;calendar?:DeferCalendar}){
  const lingering=quick?.isLingering(task.taskId)===true;
  return <li className="targetOverviewRow" data-lingering={lingering?"true":undefined}>
    {quick&&quick.statusWrite
      ?<TaskQuickSquare quick={quick} task={task} group={group}/>
      :<span className="stagingMyPlanSquare" aria-hidden="true"/>}
    <div className="targetOverviewRowBody">
      {openable&&detailIdOk(task.taskId)
        ?<button type="button" className="stagingMyPlanOpen"
          data-detail-row={"task:"+task.taskId}
          aria-label={(language==="cs"?"Otevřít úkol ":"Open task ")+task.title}
          onClick={event=>openTargetDetail({kind:"task",id:task.taskId,view},event.currentTarget)}>
          <strong>{task.title}</strong></button>
        :<strong>{task.title}</strong>}
      <Why task={task} language={language}/>
    </div>
    {quick&&<TaskQuickWhen quick={quick} task={task} group={group} planningRead={planningRead} calendar={calendar}/>}
  </li>;
}
function TargetOverviewRead({kind,language,generation,onRefusal,openable,planningRead=false,calendarFeed}:{
  kind:Kind;language:Language;generation:string;onRefusal:()=>void;openable:boolean;
  planningRead?:boolean;calendarFeed?:DeferCalendarFeed;
}){
  const quick=useTaskQuick();
  const scope=useTargetScope();
  const filter:MyPlanSliceFilter=scope;
  const summaryScope:C2Summary["scope"]=scope==="all"?"my-plan":scope;
  const [today,setToday]=useState(localMyPlanDate);
  const [refresh,setRefresh]=useState(0);
  const [privacyHidden,setPrivacyHidden]=useState(false);
  // A scope, actor generation, date or refresh change hides old rows DURING render,
  // before the effect cancels/reissues its bound server request.
  const baseKey=[generation,kind,filter,today].join(":");
  const viewKey=baseKey+":"+refresh;
  const [state,setState]=useState<ViewState>({status:"loading"});
  const stateRef=useRef(state);stateRef.current=state;
  const [undoDiscarded,setUndoDiscarded]=useState(false);
  const [moreBusy,setMoreBusy]=useState(false);
  const errorMessage=useRef<HTMLParagraphElement|null>(null);
  const readAbort=useRef<AbortController|null>(null);
  const moreAbort=useRef<AbortController|null>(null);
  const reloadNow=useCallback(()=>setRefresh(n=>n+1),[]);
  // #532 fail closed: an error state (read failure, hide, sign-out, stale page) also drops every pending
  // command, lingering row and toast title of the quick controller in the same render.
  const conceal=quick?.conceal;
  const hasUndo=quick?.hasUndo;
  const fail=useCallback((next:ViewState)=>{
    setUndoDiscarded(previous=>previous||Boolean(hasUndo?.()));
    conceal?.();setState(next);
  },[conceal,hasUndo]);
  const verifyAbsent=quick?.verifyAbsent;
  // #532: a routine re-read waits while a quick write or a When popover is open (it would unmount the
  // rows and drop the popover); it runs once they settle. Privacy hide/sign-out below never waits.
  const deferReload=quick?.deferReload;
  const reload=useCallback(()=>{if(deferReload?.(reloadNow))return;reloadNow();},[deferReload,reloadNow]);
  useEffect(()=>{
    // Only when focus was lost with the rows (body): a passive failure (tick, wake, hide) must never
    // pull focus out of an unrelated control such as an editor or the capture field.
    const active=document.activeElement;
    if((privacyHidden||state.status==="error")&&(!active||active===document.body))
      errorMessage.current?.focus({preventScroll:true});
  },[privacyHidden,state.status]);
  const calendar=useMemo(()=>deferCalendarFromFeed(calendarFeed,today),[calendarFeed,today]);
  // A session poll is also an ACL witness: membership revocation does not
  // necessarily rotate the authenticated actor generation.
  // The ACL witness tick is never deferred (not even by an open When popover): rows stay mounted
  // during the re-read, a revoked task leaves the list (closing its popover) when the read answers.
  // Sticky until a read lands: a routine reload that restarts the tick's read inherits it.
  const aclRead=useRef(false);
  useTargetTick(useCallback(()=>{aclRead.current=true;reloadNow();},[reloadNow]));
  // This overview owns its request controllers instead of a feature session.
  // Cancel them and remove titles on hide/offline/pagehide; wake only after
  // the runtime has freshly verified the authenticated session.
  const {markHidden}=useTargetWake({
    hide(reason){
      readAbort.current?.abort();moreAbort.current?.abort();
      setPrivacyHidden(true);
      setMoreBusy(false);
      fail({status:"error",key:viewKey,
        reason:reason==="offline"?"offline":"stale"});
    },
    ready(){
      setToday(localMyPlanDate());
      setPrivacyHidden(false);
      reload();
    },
    signedOut(){
      readAbort.current?.abort();moreAbort.current?.abort();
      setPrivacyHidden(true);
      setMoreBusy(false);
      fail({status:"error",key:viewKey,reason:"signed-out"});
    },
  });
  useEffect(()=>{
    const update=()=>{const now=localMyPlanDate();setToday(d=>d===now?d:now);};
    const interval=window.setInterval(update,60_000);
    document.addEventListener("visibilitychange",update);
    window.addEventListener("pageshow",update);
    return ()=>{window.clearInterval(interval);
      document.removeEventListener("visibilitychange",update);
      window.removeEventListener("pageshow",update);};
  },[]);
  useEffect(()=>subscribeTargetChange(reload),[reload]);
  useEffect(()=>{
    // Initial mount may already be hidden/offline without a transition event.
    // Mark the wake machine so online/visible triggers fresh verification.
    if(privacyHidden||document.visibilityState==="hidden"||!navigator.onLine){
      if(document.visibilityState==="hidden"||!navigator.onLine)markHidden();
      readAbort.current?.abort();moreAbort.current?.abort();
      fail({status:"error",key:viewKey,
        reason:!navigator.onLine?"offline":"stale"});
      return;
    }
    const end=c2AddDays(today,7);
    if(!end){fail({status:"error",key:viewKey,reason:"invalid-response"});return;}
    const controller=new AbortController();
    readAbort.current?.abort();moreAbort.current?.abort();
    readAbort.current=controller;
    const startedAt=Date.now();
    const acl=aclRead.current;
    // #532: a plain refresh of the SAME view (actor generation, kind, scope, date) keeps the rows on
    // screen while it re-reads (UX: loading keeps context; D1 lingering rows stay). Any other change,
    // privacy hide, sign-out or a failed read still replaces them at once.
    const sameView=stateRef.current.status==="ready"&&stateRef.current.base===baseKey;
    setState(previous=>previous.status==="ready"&&previous.base===baseKey?previous:{status:"loading",key:viewKey});
    setMoreBusy(false);
    let retryBudget=kind==="home"?1:Infinity;
    const read=<T extends {ok:true}|{ok:false;reason:string}>(request:()=>Promise<T>)=>sameView
      ?readWithTransientRetry(request,{
        alive:()=>!controller.signal.aborted&&document.visibilityState!=="hidden"&&navigator.onLine,
        reserveRetry:()=>{if(retryBudget<=0)return false;retryBudget--;return true;},
        retryOffline:true,
      })
      :request();
    const future=read(()=>fetchC2Day({window:"upcoming",evaluationDate:today,
      throughDate:end,areaFilter:filter,limit:kind==="home"?5:100,signal:controller.signal}));
    const all=kind==="home"
      ?Promise.all([future,read(()=>fetchC2Day({window:"today",evaluationDate:today,
        throughDate:null,areaFilter:filter,limit:5,signal:controller.signal})),
        read(()=>fetchC2HomeSummary(summaryScope,controller.signal))])
      :Promise.all([future]);
    void all.then(results=>{
      if(controller.signal.aborted)return;
      const failure=results.find(result=>!result.ok);
      if(failure&&!failure.ok){
        fail({status:"error",key:viewKey,reason:failure.reason});
        if(isSignedOut(failure.reason))onRefusal();
        return;
      }
      const upcoming=results[0];
      if(!upcoming?.ok){fail({status:"error",key:viewKey,reason:"invalid-response"});return;}
      const current=kind==="home"?results[1]:null;
      const totals=kind==="home"?results[2]:null;
      if((current&&!current.ok)||(totals&&!totals.ok)){
        fail({status:"error",key:viewKey,reason:"invalid-response"});return;
      }
      // #534B: a ROUTINE same-view re-read that answers while a When popover is open (or a quick write
      // runs) is not applied: it could move the row into another group and unmount its open popover.
      // It is read again once they settle. The ACL witness tick is never held back (owner decision).
      if(sameView&&!acl&&!aclRead.current&&deferReload?.(reloadNow))return;
      if(acl)aclRead.current=false;
      // Lingering/held rows the fresh authorized read no longer contains are re-verified (fail closed).
      verifyAbsent?.(new Set([...(upcoming.value as C2DayPage).tasks,
        ...(current&&current.ok?(current.value as C2DayPage).tasks:[])].map(task=>task.taskId)),startedAt);
      setUndoDiscarded(false);
      setState({status:"ready",key:viewKey,future:upcoming.value as C2DayPage,
        today:current&&current.ok?current.value as C2DayPage:null,
        summary:totals&&totals.ok?totals.value as C2Summary:null,base:baseKey});
    }).catch(()=>{if(!controller.signal.aborted)fail({status:"error",key:viewKey,reason:"unavailable"});});
    return ()=>{controller.abort();moreAbort.current?.abort();};
  },[today,filter,summaryScope,kind,refresh,generation,onRefusal,privacyHidden,markHidden,fail,verifyAbsent]);
  async function loadMore(){
    if(privacyHidden||document.visibilityState==="hidden"||!navigator.onLine||
      state.status!=="ready"||state.key!==viewKey||!state.future.hasMore||!state.future.nextCursor||moreBusy)return;
    const cursor=state.future.nextCursor;
    const end=c2AddDays(today,7);
    if(!end)return;
    const controller=new AbortController();
    moreAbort.current?.abort();moreAbort.current=controller;
    setMoreBusy(true);
    const result=await fetchC2Day({window:"upcoming",evaluationDate:today,
      throughDate:end,areaFilter:filter,limit:100,cursor,signal:controller.signal});
    if(controller.signal.aborted)return;
    setMoreBusy(false);
    if(result.ok===false){
      fail({status:"error",key:viewKey,reason:result.reason});
      if(isSignedOut(result.reason))onRefusal();
      return;
    }
    const previous=new Set(state.future.tasks.map(t=>t.taskId));
    if(result.value.tasks.some(task=>previous.has(task.taskId))||
      (result.value.tasks[0]&&state.future.tasks.length>0&&
        result.value.tasks[0].attentionOn<state.future.tasks[state.future.tasks.length-1].attentionOn)||
      result.value.nextCursor===cursor){
      fail({status:"error",key:viewKey,reason:"stale"});return;
    }
    setState({...state,future:{...result.value,tasks:[...state.future.tasks,...result.value.tasks]}});
  }
  const message=(language==="cs"
    ?{loading:"Načítám aktuální data…",empty:"Na příštích sedm dní nejsou žádné naplánované úkoly.",
      noToday:"Pro dnešek ani dřívější dny nejsou žádné úkoly.",
      error:"Aktuální údaje nelze bezpečně načíst.",retry:"Zkusit znovu",
      more:"Načíst další úkoly",moreBusy:"Načítám…"}
    :{loading:"Loading current records…",empty:"Nothing planned for the next seven days.",
      noToday:"No tasks for today or earlier.",error:"Current records could not be loaded safely.",
      retry:"Retry",more:"Load more tasks",moreBusy:"Loading…"});
  const revalidating=state.status==="ready"&&state.key!==viewKey&&state.base===baseKey;
  if(state.status==="loading"||(!privacyHidden&&state.key!==viewKey&&!revalidating)){
    if(kind!=="home")return <div data-testid="target-overview-loading" role="status">{message.loading}</div>;
    return <section className="targetOverview" data-testid="target-overview-loading" aria-busy="true">
      <ul className="homeLoadingRows" aria-hidden="true"><li/><li/><li/></ul>
      <p className="srOnly" role="status">{message.loading}</p>
    </section>;
  }
  if(privacyHidden||state.status==="error")return <div className="targetOverviewError" data-testid="target-overview-error">
    <p ref={errorMessage} tabIndex={-1}>{message.error} {undoDiscarded&&(language==="cs"
      ?"Zpět už není k dispozici; po obnovení zkontrolujte stav úkolu."
      :"Undo is no longer available; check the task after reloading.")}</p>
    <TargetDataStatus failure={state.status==="error"&&state.reason==="signed-out"?"signed-out":"unavailable"}
      language={language} onAction={reload}/>
  </div>;
  // Lingering completed rows (D1) are merged per group, so a group that just lost its last task stays.
  const groups=c2SevenDayGroups(state.future.tasks,today)
    .map(group=>({...group,tasks:quick?quick.rows(group.tasks,"day:"+group.day):group.tasks}));
  const todayRows=state.today?(quick?quick.rows(state.today.tasks,"home-today"):state.today.tasks):[];
  return <section className="targetOverview" data-testid={kind==="home"?"target-home":"target-upcoming"}
    data-target-source="authorized">
    {kind==="home"&&state.summary&&<>
      <p className="targetOverviewSubtle">{language==="cs"
        ?"Přehled úkolů a projektů – čísla ukazují počet, ne naléhavost."
        :"Overview of tasks and projects – numbers show counts, not urgency."}</p>
      <div className="targetOverviewTotals">
        <div><strong>{state.summary.counts.tasks}{state.summary.truncated.tasks?"+":""}</strong>
          <span>{language==="cs"?"úkolů celkem":"tasks in total"}</span></div>
        <div><strong>{state.summary.counts.projects}{state.summary.truncated.projects?"+":""}</strong>
          <span>{language==="cs"?"projektů celkem":"projects in total"}</span></div>
      </div>
      <section className="targetOverviewSection">
        <h2>{language==="cs"?"Dnes a dříve":"Today and earlier"}</h2>
        {todayRows.length
          ?<ul>{todayRows.map(task=><Row key={task.taskId} task={task}
              language={language} view="Home" openable={openable} quick={quick} group="home-today"
              planningRead={planningRead} calendar={calendar}/>)}</ul>
          :<p>{message.noToday}</p>}
      </section>
    </>}
    <section className="targetOverviewSection">
      <h2>{language==="cs"?"Následujících 7 dní":"Next 7 days"}</h2>
      {groups.every(group=>group.tasks.length===0)
        ?<p className="targetOverviewSubtle">{message.empty}</p>
        :groups.filter(group=>group.tasks.length>0).map(group=>
          <section key={group.day} className="targetOverviewDay" data-target-day={group.day}
            aria-label={dayLabel(group.day,language)}>
            <h3>{dayLabel(group.day,language)}</h3>
            <ul>{group.tasks.map(task=><Row key={task.taskId} task={task}
              language={language} view={kind==="home"?"Home":"Upcoming"} openable={openable} quick={quick}
              group={"day:"+group.day} planningRead={planningRead} calendar={calendar}/>)}</ul>
          </section>)}
      {kind==="upcoming"&&state.future.hasMore&&<button type="button"
        disabled={moreBusy} onClick={()=>void loadMore()}>
        {moreBusy?message.moreBusy:message.more}
      </button>}
      {kind==="home"&&state.future.hasMore&&<p className="targetOverviewSubtle">
        {language==="cs"?"Zobrazeno prvních pět položek pro období. Další najdete v Nadcházejících."
          :"Showing the first five items in this period. Open Upcoming for the rest."}
      </p>}
    </section>
  </section>;
}
export default function TargetOverview({kind,language="cs",taskDetail=false,attentionEnabled=false,statusWrite=false,whenWrite=false,planningRead=false,calendarFeed}:{
  /** v28: Home attention "Odložit" opens the When popover (When write gate). */
  whenWrite?:boolean;planningRead?:boolean;calendarFeed?:DeferCalendarFeed;
  /** #532: the My Plan status write gate also enables the completion square here (no new flag). */
  statusWrite?:boolean;
  kind:Kind;language?:Language;taskDetail?:boolean;attentionEnabled?:boolean;
}){
  const runtime=useTargetRuntime(),generation=useTargetGeneration();
  const scope=useTargetScope();
  const subscribe=useMemo(
    ()=>(notify:()=>void)=>runtime?runtime.subscribeOutcome(notify):()=>{},[runtime]);
  const outcome=useSyncExternalStore(
    subscribe,()=>runtime?runtime.lastOutcome():null,()=>null);
  const [blocked,setBlocked]=useState(false);
  const ownBump=useRef(false);
  useEffect(()=>{if(ownBump.current){ownBump.current=false;return;}setBlocked(false);},[generation]);
  const refusal=useCallback(()=>{
    if(!runtime)return;
    if(!refusalBudgetFor(runtime).admit()){setBlocked(true);return;}
    ownBump.current=true;
    void runtime.reportRefusal("session_revoked");
  },[runtime]);
  const retry=useCallback(()=>{
    refusalBudgetFor(runtime).reset();setBlocked(false);void runtime?.refresh();
  },[runtime]);
  useEffect(()=>{
    if(!runtime?.known()||runtime.generation()!==generation)return;
    return subscribePrivateTaskCreate(runtime,generation,change=>{
      if(change.confirmedTaskId)
        emitTargetChange({kind:"task",id:change.confirmedTaskId,change:"updated"});
    });
  },[runtime,generation]);
  // A failed same-generation poll must unmount the reader, abort pending
  // reads and erase cached titles until a successful verification remounts it.
  const gate=targetOverviewGate(runtime,generation,outcome,blocked);
  if(gate.kind!=="ready")return <div className="targetOverviewGate" data-testid="target-overview-gate">
    {gate.kind==="checking"
      ?<p role="status">{language==="cs"?"Ověřuji přístup…":"Checking access…"}</p>
      :<TargetDataStatus language={language} focusError
        failure={gate.kind==="signed_out"||gate.kind==="refused"?"signed-out":"unavailable"}
        onAction={retry}/>}
  </div>;
  // Independent readers share the verified runtime gate, not the overview's
  // transient loading state. Ordinary polls must never destroy an in-flight
  // attention receipt or its Undo witness. Scope and actor changes still remount.
  const content=<>
    {kind==="home"&&attentionEnabled&&scope!=="shared"&&<TargetHomeAttention
      key={gate.generation+":"+scope} generation={gate.generation} language={language}
      openable={taskDetail} onRefusal={refusal}
      whenWrite={whenWrite} planningRead={planningRead} calendarFeed={calendarFeed}/>}
    <TargetOverviewRead key={kind+":"+gate.generation} kind={kind}
      language={language} generation={gate.generation} openable={taskDetail} onRefusal={refusal}
      planningRead={planningRead} calendarFeed={calendarFeed}/>
  </>;
  // #532: one quick-action controller (and toast slot) for Home attention and the lists, keyed by the
  // verified generation: an actor change drops every pending command, Undo and lingering title.
  if(!statusWrite&&!whenWrite)return content;
  // Keyed by actor generation, view kind AND reading scope: a scope switch is a reset boundary, so no
  // lingering row, held command or toast title of the previous scope reaches the new list.
  return <TaskQuickScope key={gate.generation+":"+kind+":"+scope} language={language} statusWrite={statusWrite} whenWrite={whenWrite}
    onRefusal={refusal} onChanged={id=>emitTargetChange({kind:"task",id,change:"updated"})}>{content}</TaskQuickScope>;
}
