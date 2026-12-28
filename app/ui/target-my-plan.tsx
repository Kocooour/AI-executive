"use client";
/** R3-FE-2: the server-authorized personal My Plan inside the main app.
 * Loaded lazily by the app root ONLY when the server page enabled it, so with
 * the flags off this module (and its CSS) is never fetched or executed.
 *
 * The plan is keyed by the runtime generation: any generation change
 * (sign-out broadcast, account switch, revocation, same-tab sign-in) unmounts
 * it, which drops every rendered task, pending command reference and Undo.
 * Nothing is read until the runtime holds a server-confirmed generation, and
 * nothing is persisted. */
import {useCallback,useEffect,useMemo,useRef,useState,useSyncExternalStore} from "react";
import {useTargetGeneration,useTargetRuntime} from "./target-data-provider";
import {TargetDataStatus} from "./target-data-status";
import {useTargetScope} from "./target-scope-state";
import type {DeferCalendarFeed} from "../../lib/target-defer-calendar";
import {TargetStagingMyPlanPreview} from "./target-staging-my-plan-preview";
import {openTargetDetail} from "./target-detail-state";
import {detailCopy} from "../../lib/target-detail-copy";
import {myPlanCopy,type MyPlanLanguage} from "../../lib/target-my-plan-copy";
import {targetMyPlanGate} from "../../lib/target-my-plan-embed";
import {refusalBudgetFor} from "../../lib/target-refusal-budget";
import {subscribePrivateTaskCreate} from "../../lib/target-private-task-create-coordinator";
import {emitTargetChange} from "../../lib/target-data-invalidation";
import "../target-staging/my-plan/preview/preview.css";
import "./target-my-plan.css";
import "./target-details.css";

export default function TargetMyPlan({gates,language="cs",scopeDriven=false,taskDetail=false,titleAccentHost,dateHost,planningRead=false,calendarFeed,calendarTasks=false}:{
  /** v28: ✦ suggestion + Someday group (separately gated, default off). */
  planningRead?:boolean;calendarFeed?:DeferCalendarFeed;
  /** #573: task suggestions from the calendar. */
  calendarTasks?:boolean;
  gates:{statusWrite:boolean;whenWrite:boolean};
  /** R3-FE-4a: task titles open the authorized task detail in the main app. */
  taskDetail?:boolean;
  titleAccentHost?:HTMLDivElement|null;
  dateHost?:HTMLDivElement|null;
  /** R3-FE-3: the global All / Personal / Shared scope drives the plan's area filter. */
  scopeDriven?:boolean;
  /** R3-FE-2b: follows the app language; Czech by default. */
  language?:MyPlanLanguage;
}){
  const copy=myPlanCopy[language];
  const scope=useTargetScope();
  const runtime=useTargetRuntime();
  const generation=useTargetGeneration();
  // Confirmed Quick Capture invalidates the My Plan read in the same tab.
  // The task is never added optimistically: the view re-reads authorized data.
  useEffect(()=>{
    if(!runtime?.known()||runtime.generation()!==generation)return;
    return subscribePrivateTaskCreate(runtime,generation,change=>{
      if(change.confirmedTaskId)
        emitTargetChange({kind:"task",id:change.confirmedTaskId,change:"updated"});
    });
  },[runtime,generation]);
  const subscribeOutcome=useMemo(
    ()=>(notify:()=>void)=>runtime?runtime.subscribeOutcome(notify):()=>{},[runtime]);
  const outcome=useSyncExternalStore(
    subscribeOutcome,()=>runtime?runtime.lastOutcome():null,()=>null);
  const [blocked,setBlocked]=useState(false);
  const ownBump=useRef(false);
  // A generation change we did not cause (sign-in, account switch) lifts the block.
  useEffect(()=>{
    if(ownBump.current){ownBump.current=false;return;}
    setBlocked(false);
  },[generation]);
  const onRefusal=useCallback(()=>{
    if(!runtime)return;
    if(!refusalBudgetFor(runtime).admit()){setBlocked(true);return;}
    ownBump.current=true;
    void runtime.reportRefusal("session_revoked");
  },[runtime]);
  const retry=useCallback(()=>{
    refusalBudgetFor(runtime).reset();
    setBlocked(false);
    void runtime?.refresh();
  },[runtime]);
  const gate=targetMyPlanGate(runtime,generation,outcome,blocked);
  if(gate.kind==="checking")
    return <div className="targetMyPlanGate" data-testid="target-my-plan-checking">
      <p role="status">{copy.gateChecking}</p>
    </div>;
  if(gate.kind==="feature_off")
    return <div className="targetMyPlanGate" data-testid="target-my-plan-feature-off">
      <TargetDataStatus error={{kind:"unavailable",action:"retry_later",
        message:copy.gateFeatureOff}}
        language={language} onAction={retry}/>
    </div>;
  if(gate.kind==="unavailable")
    return <div className="targetMyPlanGate" data-testid="target-my-plan-unavailable">
      <TargetDataStatus failure="unavailable" language={language} onAction={retry}/>
    </div>;
  if(gate.kind==="signed_out"||gate.kind==="refused")
    return <div className="targetMyPlanGate" data-testid={`target-my-plan-${gate.kind==="refused"?"refused":"signed-out"}`}>
      <TargetDataStatus error={gate.kind==="refused"?{kind:"signed_out",action:"verify",
        message:copy.gateRefused}:undefined}
        language={language}
        failure={gate.kind==="signed_out"?"signed-out":undefined}
        // Re-verify instead of reloading: if the session really ended, the app's
        // own sign-in screen takes over; a valid session shows the plan again.
        onAction={retry}/>
    </div>;
  return <TargetStagingMyPlanPreview key={gate.generation} embedded language={language}
    statusWriteEnabled={gates.statusWrite} whenWriteEnabled={gates.whenWrite} planningRead={planningRead} calendarFeed={calendarFeed} calendarTasks={calendarTasks}
    onRefusal={onRefusal} areaFilter={scopeDriven?scope:undefined}
    onOpenTask={taskDetail?(id,opener)=>openTargetDetail({kind:"task",id,view:"MyPlanPreview"},opener):undefined}
    openTaskLabel={detailCopy[language].planOpenTask} titleAccentHost={titleAccentHost} dateHost={dateHost}/>;
}
