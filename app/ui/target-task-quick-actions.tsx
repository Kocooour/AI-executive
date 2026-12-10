"use client";
/** #532: the #529 task quick actions on Home (lists and attention cards), Today/Upcoming and the tasks of
 * a project detail. One write controller per LIST CONTAINER (`TaskQuickScope`): every piece of state a
 * revalidation must not drop (in-flight write, guarded Undo toast, unconfirmed command, lingering
 * completed row, open When popover) lives here, never in a row. Rows only render.
 *
 * Writes reuse the My Plan transports unchanged (status: preflight GET + one PATCH, receipt check; When:
 * preflight GET + one PATCH). The server is the only authority (session, Area ACL, CAS, restore
 * generation). An uncertain outcome holds the EXACT command: the next tap re-sends it (same commandId),
 * never an opposite command derived from a possibly stale row. */
import {createContext,useCallback,useContext,useEffect,useMemo,useReducer,useRef} from "react";
import {TargetUndoToast,TargetWhenAction,type UndoToastState} from "./target-row-actions";
import type {WhenChoice} from "./target-when-popover";
import {targetAppFetch} from "../../lib/target-app-fetch";
import {
  dispatchMyPlanStatus,prepareMyPlanStatus,probeMyPlanStatusAccess,type MyPlanStatusCommand,type MyPlanStatusFailure,
} from "../../lib/target-staging-my-plan-status-client";
import {prepareConfirmedMyPlanUndo} from "../../lib/target-staging-my-plan-undo";
import {withUrgentReadChain} from "../../lib/target-read-queue";
import {
  dispatchMyPlanWhen,prepareMyPlanWhen,readMyPlanWhenState,type MyPlanWhenCommand,type MyPlanWhenState,
} from "../../lib/target-staging-my-plan-when-client";
import {prepareConfirmedWhenUndo} from "../../lib/target-staging-my-plan-when-undo";
import {localMyPlanDate} from "../../lib/target-staging-my-plan-client";
import type {DeferCalendar} from "../../lib/target-defer-suggestion";
import {shortDay,whenCopy,type WhenPopoverLanguage} from "../../lib/target-when-popover-copy";
import {
  QUICK_LINGER_MS,mergeLingering,quickCopy,quickSquareIntent,undoAvailable,type QuickLinger,
} from "../../lib/target-task-quick-actions";
import "./target-when-popover.css";
import "./target-task-quick-actions.css";

/** What a row hands to the controller. `whenOn`/`dueOn` undefined = the list DTO does not carry them
 * (project detail): they are read (read-only GET) before the popover opens or a completion is sent. */
export type QuickTask={taskId:string;title:string;areaId:string;whenOn?:string|null;dueOn?:string|null;someday?:boolean};
type HeldComplete={command:MyPlanStatusCommand;task:QuickTask;group:string};
type HeldUndo={original:MyPlanStatusCommand;task:QuickTask;group:string};
type HeldWhen={command:MyPlanWhenCommand;task:QuickTask;group:string;previousWhenOn:string|null;previousSomeday:boolean;undo:boolean;label:string};

export type TaskQuickApi=ReturnType<typeof useTaskQuickController>;

function useTaskQuickController({language,statusWrite,whenWrite,onChanged,onRefusal}:{
  language:WhenPopoverLanguage;statusWrite:boolean;whenWrite:boolean;
  /** A write committed (or may have): re-read the affected lists. */
  onChanged:(taskId:string)=>void;onRefusal:()=>void;
}){
  const copy=quickCopy(language),wc=whenCopy(language);
  const [,render]=useReducer((n:number)=>n+1,0);
  // Everything lives in refs (read by late async results and toast closures), `render` repaints.
  const op=useRef<AbortController|null>(null);
  const toast=useRef<UndoToastState>(null);
  const queuedActions=useRef(new Map<string,{run:()=>void;taskId:string|null;task:QuickTask|null}>());
  const lingering=useRef<QuickLinger<QuickTask>[]>([]);
  /** A confirmed Undo reopened a task that the last re-read had already dropped: its open row comes
   * back at once (not only when the post-Undo re-read lands) until a fresh read lists it, for at most
   * one linger period. The task a toast names is access-verified like every other kept row. */
  const reopened=useRef(new Map<string,QuickLinger<QuickTask>>());
  /** Completions whose list has not yet been re-read by a read STARTED after the commit (value: commit
   * time). Their check stays past the linger period: otherwise a slow or stale re-read that still lists
   * the task would briefly show it as open again (and take keyboard focus with it). Only containers
   * that report their reads (verifyAbsent with a start time) use this; others expire on the clock. */
  const awaitingRead=useRef(new Map<string,number>());
  const readsReported=useRef(false);
  const heldComplete=useRef(new Map<string,HeldComplete>());
  const heldUndo=useRef(new Map<string,HeldUndo>());
  const heldWhen=useRef(new Map<string,HeldWhen>());
  /** The SAME undo command is re-sent after an uncertain attempt (keyed by the original commandId). */
  const undoCommands=useRef(new Map<string,MyPlanStatusCommand>());
  const whenUndoCommands=useRef(new Map<string,MyPlanWhenCommand>());
  const resolved=useRef(new Map<string,MyPlanWhenState>());
  const popovers=useRef(new Set<string>());
  const pendingReload=useRef<(()=>void)|null>(null);
  /** The square that had keyboard focus when its completion started: focus follows the row (check). */
  const refocus=useRef<{taskId:string;group:string}|null>(null);
  const live=useRef(true);
  /** Bumped by every privacy boundary: a late answer of an older epoch never re-fills any state. */
  const epoch=useRef(0);
  const changed=useRef(onChanged);changed.current=onChanged;
  const refused=useRef(onRefusal);refused.current=onRefusal;
  useEffect(()=>{live.current=true;return()=>{live.current=false;op.current?.abort();};},[]);

  /** A row with an unconfirmed command stays visible (its square is the exact retry) until settled. */
  const held=(taskId:string)=>heldUndo.current.has(taskId)||heldComplete.current.has(taskId);
  /** A lingering row leaves at its deadline, unless held or still waiting for its post-commit re-read. */
  const pinned=(l:QuickLinger<QuickTask>)=>held(l.task.taskId)||
    (readsReported.current&&awaitingRead.current.has(l.task.taskId));
  const staying=(l:QuickLinger<QuickTask>,now:number)=>l.until>now||pinned(l);
  const blocking=()=>op.current!==null||popovers.current.size>0;
  const flush=()=>{
    if(blocking()||!pendingReload.current)return;
    const reload=pendingReload.current;pendingReload.current=null;reload();
  };
  /** A routine re-read (verified tick, data change) waits while a write or a popover is open, then runs
   * once. Privacy boundaries (hide, offline, sign-out) never go through here: they conceal at once. */
  const deferReload=useCallback((reload:()=>void):boolean=>{
    if(!blocking())return false;
    pendingReload.current=reload;return true;
  },[]);

  // Lingering rows expire on their own clock.
  // Held rows never expire (they wait for their command), so they must not pin the next expiry.
  const nextExpiry=[...reopened.current.values()].reduce((m,r)=>Math.min(m,r.until),
    lingering.current.reduce((m,l)=>pinned(l)?m:Math.min(m,l.until),Infinity));
  useEffect(()=>{
    if(!Number.isFinite(nextExpiry))return;
    const timer=window.setTimeout(()=>{
      const now=Date.now();
      const expiring=new Set(lingering.current.filter(l=>!staying(l,now)).map(l=>l.task.taskId));
      const active=document.activeElement;
      // The focused row leaves: hand focus to the nearest remaining row of its list (never one that
      // leaves in this same tick), else to the list heading, never to <body>.
      if(active instanceof HTMLElement&&active.dataset.quickTask&&expiring.has(active.dataset.quickTask)){
        const row=active.closest("li"),list=row?.closest("ul");
        const stays=(li:Element|null|undefined)=>{
          const own=li?.querySelector<HTMLElement>("[data-quick-task]")?.dataset.quickTask;
          return li&&!(own&&expiring.has(own))?li.querySelector<HTMLElement>("button,[tabindex]"):null;
        };
        let next:HTMLElement|null=null;
        for(let li=row?.nextElementSibling;li&&!next;li=li.nextElementSibling)next=stays(li);
        for(let li=row?.previousElementSibling;li&&!next;li=li.previousElementSibling)next=stays(li);
        const heading=Array.from(list?.parentElement?.querySelectorAll<HTMLElement>("h2,h3")??[]).at(-1);
        if(next)next.focus({preventScroll:true});
        else if(heading){heading.tabIndex=-1;heading.focus({preventScroll:true});}
      }
      lingering.current=lingering.current.filter(l=>staying(l,now));
      for(const [taskId,r] of reopened.current)if(r.until<=now)reopened.current.delete(taskId);
      // (not while a write is in flight: that row is not lingering YET)
      if(refocus.current&&op.current===null&&!lingering.current.some(l=>l.task.taskId===refocus.current?.taskId))refocus.current=null;
      render();
    },Math.max(0,nextExpiry-Date.now())+20);
    return()=>window.clearTimeout(timer);
  },[nextExpiry]);

  /** The task a title-bearing toast names (null for generic notices): an access drop clears it. */
  const toastTask=useRef<string|null>(null);
  /** The task object named by the toast (areaId for its access verification). */
  const toastTaskRef=useRef<QuickTask|null>(null);
  const dismiss=useCallback(()=>{toast.current=null;toastTask.current=null;toastTaskRef.current=null;render();},[]);
  const showToast=(owner:string,next:NonNullable<UndoToastState>,mode:"replace"|"ownedOrEmpty",taskId?:string,task?:QuickTask)=>{
    const t=toast.current;
    if(mode==="replace"||!t||t.owner===owner){
      toast.current={...next,owner};toastTask.current=taskId??null;toastTaskRef.current=task??null;
    }
    render();
  };
  const clearToast=(owner:string)=>{
    if(toast.current?.owner===owner)dismiss();
  };
  const notice=(message:string)=>showToast("notice",{message,undoLabel:copy.close,onUndo:dismiss},"replace");
  const hasUndo=useCallback(()=>undoAvailable(copy,
    [toast.current?.undoLabel].filter((label):label is string=>Boolean(label)),
    heldUndo.current.size>0,[...heldWhen.current.values()].some(item=>item.undo)||whenUndoCommands.current.size>0),[copy]);
  const requestToastAction=()=>{
    const current=toast.current;
    if(!current||current.busy)return;
    if(current.undoLabel===copy.close){current.onUndo();return;}
    if(op.current){
      queuedActions.current.set(current.owner??"toast",{run:current.onUndo,taskId:toastTask.current,task:toastTaskRef.current});
      toast.current={...current,message:copy.waiting,busy:true,persist:true};render();
      return;
    }
    current.onUndo();
  };

  const begin=():AbortController|null=>{
    if(op.current||!live.current)return null;
    if(typeof document!=="undefined"&&(document.visibilityState==="hidden"||!navigator.onLine))return null;
    const controller=new AbortController();op.current=controller;render();
    return controller;
  };
  const end=(controller:AbortController,changedTask?:string)=>{
    if(op.current===controller)op.current=null;
    if(!live.current)return;
    if(!op.current&&queuedActions.current.size){
      const [key,action]=queuedActions.current.entries().next().value as [string,{run:()=>void;taskId:string|null;task:QuickTask|null}];
      queuedActions.current.delete(key);
      if(toast.current?.owner===key&&toast.current.busy){toast.current={...toast.current,busy:false};}
      action.run();
    }
    render();
    if(changedTask)changed.current(changedTask);
    flush();
  };
  const failureMessage=(reason:MyPlanStatusFailure|string)=>reason==="stale"?copy.stale:reason==="signed-out"?copy.signedOut:copy.failed;

  function addLinger(task:QuickTask,group:string){
    lingering.current=[...lingering.current.filter(l=>l.task.taskId!==task.taskId),
      {task,group,until:Date.now()+QUICK_LINGER_MS}];
  }
  function dropLinger(taskId:string){
    lingering.current=lingering.current.filter(l=>l.task.taskId!==taskId);awaitingRead.current.delete(taskId);
  }

  /** The completion result decides the row, the toast and what the next tap does. */
  function settleComplete(task:QuickTask,group:string,command:MyPlanStatusCommand,
    result:Awaited<ReturnType<typeof dispatchMyPlanStatus>>,sentBefore:boolean){
    const owner="complete:"+command.commandId;
    if(result.kind==="committed"){
      heldComplete.current.delete(task.taskId);
      addLinger(task,group);awaitingRead.current.set(task.taskId,Date.now());
      showToast(owner,{message:copy.completed(task.title),undoLabel:copy.undo,
        onUndo:()=>void undo(task.taskId,group,task,command)},"replace",task.taskId,task);
      return true;
    }
    if(result.kind==="uncertain"||(result.reason==="signed-out"&&sentBefore)){
      // Possibly committed: hold the exact command; never offer a plain failure or the opposite.
      heldComplete.current.set(task.taskId,{command,task,group});
      if(!lingering.current.some(l=>l.task.taskId===task.taskId))addLinger(task,group);
      showToast(owner,{message:copy.uncertain(task.title),undoLabel:wc.projectRetry,persist:true,dismissLabel:copy.close,
        onUndo:()=>void retryComplete(task.taskId)},"replace",task.taskId,task);
      return true;
    }
    heldComplete.current.delete(task.taskId);
    dropLinger(task.taskId);
    clearToast(owner);
    notice(failureMessage(result.reason));
    if(result.reason==="signed-out")refused.current();
    return result.reason==="stale";
  }
  async function complete(task:QuickTask,group:string){
    if(!statusWrite)return;
    const intent=quickSquareIntent({heldComplete:heldComplete.current.has(task.taskId),
      heldUndo:heldUndo.current.has(task.taskId),
      lingering:lingering.current.some(l=>l.task.taskId===task.taskId),busy:op.current!==null});
    if(intent==="retry"){await retryComplete(task.taskId);return;}
    if(intent==="retry-undo"){const h=heldUndo.current.get(task.taskId)!;await undo(task.taskId,h.group,h.task,h.original);return;}
    if(intent!=="complete")return;
    const controller=begin();if(!controller)return;
    const active=typeof document!=="undefined"?document.activeElement:null;
    // Keyed by task AND list group: the same task can have a second square (Home attention card + list).
    refocus.current=active instanceof HTMLElement&&active.dataset.quickTask===task.taskId&&active.dataset.quickGroup===group
      ?{taskId:task.taskId,group}:null;
    let touched:string|undefined;
    try{
      // The completion records the actor's When so that Undo can restore it (as in My Plan).
      // Completion drops the actor's When; without the recorded day the Undo could not restore it, so a
      // row whose DTO carries no When completes only after the read succeeded (never a silent loss).
      let previousWhenOn=task.whenOn;
      if(previousWhenOn===undefined){
        if(!whenWrite)return;
        const state=await readMyPlanWhenState({taskId:task.taskId,areaId:task.areaId,signal:controller.signal});
        if(controller.signal.aborted||!live.current)return;
        if(state.ok===false){
          notice(failureMessage(state.reason));
          if(state.reason==="signed-out")refused.current();
          if(state.reason==="stale")touched=task.taskId;
          return;
        }
        previousWhenOn=state.state.whenOn;
      }
      const prepared=await prepareMyPlanStatus({taskId:task.taskId,areaId:task.areaId,status:"completed",
        ...(previousWhenOn!==undefined?{previousWhenOn}:{}),signal:controller.signal});
      if(controller.signal.aborted||!live.current)return;
      if(prepared.ok===false){
        notice(failureMessage(prepared.reason));
        if(prepared.reason==="signed-out")refused.current();
        if(prepared.reason==="stale")touched=task.taskId;
        return;
      }
      const result=await dispatchMyPlanStatus(prepared.command,targetAppFetch,controller.signal);
      if(!live.current||controller.signal.aborted)return; // concealed/unmounted: settle nothing
      if(settleComplete(task,group,prepared.command,result,false))touched=task.taskId;
    }finally{end(controller,touched);}
  }
  async function retryComplete(taskId:string){
    const held=heldComplete.current.get(taskId);
    if(!held)return;
    const controller=begin();if(!controller)return;
    let touched:string|undefined;
    try{
      const result=await dispatchMyPlanStatus(held.command,targetAppFetch,controller.signal);
      if(!live.current||controller.signal.aborted)return; // concealed/unmounted: settle nothing
      if(settleComplete(held.task,held.group,held.command,result,true))touched=taskId;
    }finally{end(controller,touched);}
  }
  async function undo(taskId:string,group:string,task:QuickTask,original:MyPlanStatusCommand){
    const key=original.commandId,owner="complete:"+key;
    const controller=begin();if(!controller)return;
    let touched:string|undefined;
    const hold=(message:string)=>{
      heldUndo.current.set(taskId,{original,task,group});
      if(!lingering.current.some(l=>l.task.taskId===taskId))addLinger(task,group);
      showToast(owner,{message,undoLabel:copy.undoRetry,persist:true,dismissLabel:copy.close,
        onUndo:()=>void undo(taskId,group,task,original)},"replace",taskId,task);
    };
    if(toast.current?.owner===owner){toast.current={...toast.current,persist:true,busy:true};render();}
    try{
      let back=undoCommands.current.get(key);
      const sentBefore=back!==undefined;
      if(!back){
        // receipt + fresh preflight keep the read slot together (queued list refreshes wait)
        const ready=await withUrgentReadChain(()=>prepareConfirmedMyPlanUndo(original,targetAppFetch,controller.signal));
        if(controller.signal.aborted||!live.current)return;
        if(ready.kind==="signed-out"){heldUndo.current.delete(taskId);clearToast(owner);notice(copy.signedOut);refused.current();return;}
        if(ready.kind!=="ready"){
          if(ready.reason==="stale"){heldUndo.current.delete(taskId);dropLinger(taskId);clearToast(owner);notice(copy.stale);touched=taskId;}
          else hold(wc.projectUndoFailed);
          return;
        }
        back=ready.command;undoCommands.current.set(key,back);
      }
      const result=await dispatchMyPlanStatus(back,targetAppFetch,controller.signal);
      if(!live.current||controller.signal.aborted)return; // concealed/unmounted: settle nothing
      if(result.kind==="committed"){
        undoCommands.current.delete(key);heldUndo.current.delete(taskId);dropLinger(taskId);
        if(!presentTasks.current.has(taskId))reopened.current.set(taskId,{task,group,until:Date.now()+QUICK_LINGER_MS});
        clearToast(owner);
        // A queued Undo may finish after another action showed its own toast with an Undo: never take
        // that (newer) Undo away; the reopened row itself is the confirmation then.
        const other=toast.current;
        if(!other||other.undoLabel===copy.close)
          showToast("reopened:"+key,{message:copy.reopened(task.title),undoLabel:copy.close,onUndo:dismiss},"replace",taskId,task);
        touched=taskId;
      }else if(result.kind==="uncertain"||(result.reason==="signed-out"&&sentBefore)){
        hold(copy.undoUncertain(task.title));touched=taskId;
      }else{
        undoCommands.current.delete(key);heldUndo.current.delete(taskId);dropLinger(taskId);clearToast(owner);
        notice(failureMessage(result.reason));
        if(result.reason==="signed-out")refused.current();
        touched=taskId;
      }
    }finally{
      if(toast.current?.owner===owner&&toast.current.busy){toast.current={...toast.current,busy:false};}
      end(controller,touched);
    }
  }

  function whenMessage(task:QuickTask,command:MyPlanWhenCommand,lumi:boolean){
    const what=command.someday?wc.savedSomeday:command.whenOn===null?wc.savedNone
      :lumi?wc.savedLumi(shortDay(command.whenOn,language)):wc.saved(shortDay(command.whenOn,language));
    return copy.whenSaved(task.title,what);
  }
  function settleWhen(held:HeldWhen,result:Awaited<ReturnType<typeof dispatchMyPlanWhen>>,sentBefore:boolean){
    const owner="when:"+held.command.commandId;
    if(result.kind==="committed"){
      heldWhen.current.delete(held.task.taskId);
      if(held.undo){
        clearToast(owner);
        showToast("when-undone:"+held.command.commandId,{message:held.label,undoLabel:copy.close,onUndo:dismiss},"replace",held.task.taskId,held.task);
      }else showToast(owner,{message:held.label,undoLabel:copy.undo,
        onUndo:()=>void undoWhen(held)},"replace",held.task.taskId,held.task);
      return true;
    }
    if(result.kind==="uncertain"||(result.reason==="signed-out"&&sentBefore)){
      heldWhen.current.set(held.task.taskId,held);
      showToast(owner,{message:copy.whenUncertain(held.task.title),undoLabel:copy.whenRetry,persist:true,dismissLabel:copy.close,
        onUndo:()=>void retryWhen(held.task.taskId)},"replace",held.task.taskId,held.task);
      return true;
    }
    heldWhen.current.delete(held.task.taskId);
    clearToast(owner);
    notice(failureMessage(result.reason));
    if(result.reason==="signed-out")refused.current();
    return result.reason==="stale";
  }
  async function choose(task:QuickTask,choice:WhenChoice,group:string){
    if(!whenWrite)return;
    // A held (unconfirmed) When command is never replaced by a new choice and never re-sent for one: the
    // row offers only its exact retry (TaskQuickWhen). Re-show what is held instead of writing.
    const pending=heldWhen.current.get(task.taskId);
    if(pending){
      showToast("when:"+pending.command.commandId,{message:copy.whenUncertain(task.title),undoLabel:copy.whenRetry,persist:true,
        dismissLabel:copy.close,onUndo:()=>void retryWhen(task.taskId)},"replace",task.taskId,task);
      return;
    }
    const controller=begin();if(!controller)return;
    let touched:string|undefined;
    try{
      const known=resolved.current.get(task.taskId);
      const dueOn=task.dueOn!==undefined?task.dueOn:known?known.dueOn:undefined;
      const whenOn=choice.kind==="day"?choice.whenOn:null;
      const prepared=await prepareMyPlanWhen({taskId:task.taskId,areaId:task.areaId,whenOn,
        ...(choice.kind==="someday"?{someday:true}:{}),
        ...(dueOn!==undefined?{expectedDueOn:dueOn}:{}),signal:controller.signal},targetAppFetch);
      if(controller.signal.aborted||!live.current)return;
      if(prepared.ok===false){
        if(prepared.reason==="unchanged")return;
        notice(failureMessage(prepared.reason));
        if(prepared.reason==="signed-out")refused.current();
        if(prepared.reason==="stale")touched=task.taskId;
        return;
      }
      const held:HeldWhen={command:prepared.command,task,group,previousWhenOn:prepared.previousWhenOn,
        previousSomeday:prepared.previousSomeday,undo:false,
        label:whenMessage(task,prepared.command,choice.kind==="day"&&choice.fromLumi===true)};
      const result=await dispatchMyPlanWhen(prepared.command,targetAppFetch,controller.signal);
      if(!live.current||controller.signal.aborted)return; // concealed/unmounted: settle nothing
      if(settleWhen(held,result,false))touched=task.taskId;
    }finally{end(controller,touched);}
  }
  async function retryWhen(taskId:string){
    const held=heldWhen.current.get(taskId);
    if(!held)return;
    const controller=begin();if(!controller)return;
    let touched:string|undefined;
    try{
      const result=await dispatchMyPlanWhen(held.command,targetAppFetch,controller.signal);
      if(!live.current||controller.signal.aborted)return; // concealed/unmounted: settle nothing
      if(settleWhen(held,result,true))touched=taskId;
    }finally{end(controller,touched);}
  }
  async function undoWhen(original:HeldWhen){
    const key=original.command.commandId;
    const controller=begin();if(!controller)return;
    let touched:string|undefined;
    try{
      let back=whenUndoCommands.current.get(key);
      if(!back){
        const ready=await withUrgentReadChain(()=>prepareConfirmedWhenUndo({command:original.command,
          previousWhenOn:original.previousWhenOn,previousSomeday:original.previousSomeday},targetAppFetch,controller.signal));
        if(controller.signal.aborted||!live.current)return;
        if(ready.kind==="signed-out"){clearToast("when:"+key);notice(copy.signedOut);refused.current();return;}
        if(ready.kind!=="ready"){
          if(ready.reason==="stale"){clearToast("when:"+key);notice(copy.stale);touched=original.task.taskId;}
          else showToast("when:"+key,{message:wc.projectUndoFailed,undoLabel:copy.undoRetry,persist:true,dismissLabel:copy.close,
            onUndo:()=>void undoWhen(original)},"replace",original.task.taskId,original.task);
          return;
        }
        back=ready.command;whenUndoCommands.current.set(key,back);
      }
      // The reverse command restores the previous state; its toast names that state.
      const reverse:HeldWhen={command:back,task:original.task,group:original.group,previousWhenOn:original.command.whenOn,
        previousSomeday:original.command.someday===true,undo:true,label:whenMessage(original.task,back,false)};
      clearToast("when:"+key);
      const result=await dispatchMyPlanWhen(back,targetAppFetch,controller.signal);
      if(!live.current||controller.signal.aborted)return; // concealed/unmounted: settle nothing
      if(result.kind==="committed")whenUndoCommands.current.delete(key);
      if(settleWhen(reverse,result,false))touched=original.task.taskId;
    }finally{end(controller,touched);}
  }

  /** The popover of a row whose DTO has no When/deadline reads them first (one read-only GET). */
  const resolve=useCallback(async(task:QuickTask,signal:AbortSignal)=>{
    const started=epoch.current;
    const result=await readMyPlanWhenState({taskId:task.taskId,areaId:task.areaId,signal});
    if(signal.aborted||!live.current||epoch.current!==started)return null;
    if(result.ok===false){
      notice(failureMessage(result.reason));
      if(result.reason==="signed-out")refused.current();
      return null;
    }
    resolved.current.set(task.taskId,result.state);
    return result.state;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  const popover=useCallback((taskId:string,open:boolean)=>{
    const wasOpen=popovers.current.has(taskId);
    if(wasOpen===open)return;
    if(open)popovers.current.add(taskId);else popovers.current.delete(taskId);
    if(!open)flush();
    // A row may report closure from an unmount cleanup; never render its parent during cleanup.
    const started=epoch.current;
    queueMicrotask(()=>{if(live.current&&epoch.current===started)render();});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  /** Drops every state of ONE task (its row, held commands, retry/undo commands, a toast naming it). */
  const dropTask=(taskId:string)=>{
    lingering.current=lingering.current.filter(l=>l.task.taskId!==taskId);
    reopened.current.delete(taskId);awaitingRead.current.delete(taskId);
    const held=[heldComplete.current.get(taskId)?.command.commandId,heldUndo.current.get(taskId)?.original.commandId];
    for(const key of held)if(key)undoCommands.current.delete(key);
    const when=heldWhen.current.get(taskId);if(when)whenUndoCommands.current.delete(when.command.commandId);
    heldComplete.current.delete(taskId);heldUndo.current.delete(taskId);heldWhen.current.delete(taskId);
    resolved.current.delete(taskId);
    if(refocus.current?.taskId===taskId)refocus.current=null;
    for(const [key,action] of queuedActions.current)if(action.taskId===taskId)queuedActions.current.delete(key);
    if(toastTask.current===taskId){
      if(toast.current?.owner)queuedActions.current.delete(toast.current.owner);
      dismiss();
    }
    render();
  };
  const verifying=useRef(new Set<string>());
  const presentTasks=useRef(new Set<string>());
  /** A fresh authorized list no longer contains a task this controller still shows or holds (lingering
   * row, held command, toast). Completion legitimately removes it, but so does a lost membership: keep
   * it only while the actor-bound status preflight (read-only GET, no write) still answers for it.
   * A refusal (401/403/404) drops it; a transient failure keeps it until the next read re-checks. */
  const verifyAbsent=useCallback((present:ReadonlySet<string>,startedAt?:number)=>{
    presentTasks.current=new Set(present);
    if(startedAt!==undefined){
      readsReported.current=true;
      let settled=false;
      for(const [taskId,at] of awaitingRead.current)if(startedAt>=at){awaitingRead.current.delete(taskId);settled=true;}
      if(settled)render(); // re-arms the expiry timer of rows that only waited for this read
    }
    for(const taskId of reopened.current.keys())if(present.has(taskId))reopened.current.delete(taskId);
    // Plain lingering rows of a confirmed completion just expire (8 s) and cost no preflight (rate limit);
    // held commands and the task a toast names are verified.
    const tasks=new Map<string,QuickTask>();
    for(const l of lingering.current)
      if(held(l.task.taskId)||toastTask.current===l.task.taskId)tasks.set(l.task.taskId,l.task);
    if(toastTask.current&&!tasks.has(toastTask.current)){
      const named=toastTaskRef.current;if(named&&named.taskId===toastTask.current)tasks.set(named.taskId,named);
    }
    for(const h of heldComplete.current.values())tasks.set(h.task.taskId,h.task);
    for(const h of heldUndo.current.values())tasks.set(h.task.taskId,h.task);
    for(const h of heldWhen.current.values())tasks.set(h.task.taskId,h.task);
    for(const action of queuedActions.current.values())if(action.task)tasks.set(action.task.taskId,action.task);
    for(const r of reopened.current.values())tasks.set(r.task.taskId,r.task);
    for(const [taskId,task] of tasks){
      if(present.has(taskId)||verifying.current.has(taskId))continue;
      verifying.current.add(taskId);
      const started=epoch.current;
      void probeMyPlanStatusAccess(taskId).then(access=>{
        verifying.current.delete(taskId);
        if(!live.current||epoch.current!==started)return;
        // Only a refusal drops it; a transient answer (429/5xx/offline) keeps the held intent and the next
        // read re-checks. Hide, offline, sign-out, actor/scope change and read errors conceal elsewhere.
        if(access==="denied"||access==="signed-out")dropTask(taskId);
        if(access==="signed-out")refused.current();
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  /** Privacy boundary (hide/offline/sign-out/actor change): drop every title-bearing state at once. */
  const conceal=useCallback(()=>{
    epoch.current++;
    op.current?.abort();op.current=null;toast.current=null;queuedActions.current.clear();lingering.current=[];reopened.current.clear();awaitingRead.current.clear();
    heldComplete.current.clear();heldUndo.current.clear();heldWhen.current.clear();
    undoCommands.current.clear();whenUndoCommands.current.clear();resolved.current.clear();
    popovers.current.clear();pendingReload.current=null;refocus.current=null;toastTask.current=null;
    verifying.current.clear();presentTasks.current.clear();render();
  },[]);
  /** Focus is restored to the row's square/check only while nothing else took it (body = it was lost). */
  const restoreFocus=useCallback((taskId:string,group:string,el:HTMLElement|null)=>{
    const target=refocus.current;
    if(!target||target.taskId!==taskId||target.group!==group||!el)return;
    const active=document.activeElement;
    if(active===el)return; // still focused (the button while in flight, or the check after the swap)
    if(active&&active!==document.body)return void(refocus.current=null); // the user moved on
    el.focus({preventScroll:true});
  },[]);

  const busy=op.current!==null;
  /** Shown as completed (check, muted title): a lingering completion or an unconfirmed Undo of one. */
  // Only the expiry timer prunes lingering rows (after handing focus on): a render that happens after the
  // deadline but before the (possibly delayed) timer must not drop a focused row to <body>.
  const isLingering=(taskId:string)=>!heldComplete.current.has(taskId)&&
    (lingering.current.some(l=>l.task.taskId===taskId)||heldUndo.current.has(taskId));
  /** Rows of a group plus its lingering completed rows (D1): the row object the user tapped is kept as is,
   * so `T` is whatever the list renders. A row with an unconfirmed Undo keeps lingering until settled. */
  function rows<T extends QuickTask>(tasks:readonly T[],group:string):T[]{
    const keep=lingering.current.map(l=>({...l,until:Number.MAX_SAFE_INTEGER}));
    const merged=mergeLingering(tasks,keep as unknown as QuickLinger<T>[],group,Date.now());
    const shown=new Set(merged.map(task=>task.taskId));
    const heldOutside=[...heldWhen.current.values()].filter(h=>h.group===group&&
      !shown.has(h.task.taskId)&&!presentTasks.current.has(h.task.taskId)).map(h=>h.task as T);
    for(const task of heldOutside)shown.add(task.taskId);
    const back=[...reopened.current.values()].filter(r=>r.group===group&&!shown.has(r.task.taskId))
      .map(r=>r.task as T);
    const extra=[...heldOutside,...back];
    return extra.length?[...merged,...extra]:merged;
  }
  const overlay=<TargetUndoToast toast={toast.current} onAction={requestToastAction}
    onDismiss={dismiss} paused={popovers.current.size>0}/>;
  return {
    language,statusWrite,whenWrite,busy,overlay,copy,deferReload,conceal,hasUndo,popover,resolve,rows,isLingering,restoreFocus,
    verifyAbsent,heldWhen:(taskId:string)=>heldWhen.current.has(taskId),
    retryWhen:(taskId:string)=>void retryWhen(taskId),
    heldComplete:(taskId:string)=>heldComplete.current.has(taskId),
    heldUndo:(taskId:string)=>heldUndo.current.has(taskId),
    complete:(task:QuickTask,group:string)=>void complete(task,group),
    choose:(task:QuickTask,choice:WhenChoice,group:string)=>void choose(task,choice,group),
  };
}

const QuickContext=createContext<TaskQuickApi|null>(null);
/** One controller (and one toast slot) for every list rendered inside, e.g. Home attention + Home lists. */
export function TaskQuickScope({children,overlay=true,hidden=false,...options}:Parameters<typeof useTaskQuickController>[0]&{
  children:React.ReactNode;overlay?:boolean;
  /** The container concealed its content (privacy hide, error, gate): drop every title-bearing state. */
  hidden?:boolean;
}){
  const api=useTaskQuickController(options);
  const {conceal}=api;
  useEffect(()=>{if(hidden)conceal();},[hidden,conceal]);
  // Never paint a title-bearing toast while the container is concealed (not even before the effect).
  return <QuickContext.Provider value={api}>{children}{overlay&&!hidden&&api.overlay}</QuickContext.Provider>;
}
export const useTaskQuick=():TaskQuickApi|null=>useContext(QuickContext);

/** The completion square: a 44px button around the 20px square (Enter/Space are native). A lingering
 * completed row shows a muted check; a held command turns the square into its exact retry. */
export function TaskQuickSquare({quick,task,group,tone}:{quick:TaskQuickApi;task:QuickTask;group:string;
  tone?:"danger"|"warning"}){
  const {copy,restoreFocus}=quick;
  const heldUndo=quick.heldUndo(task.taskId),heldComplete=quick.heldComplete(task.taskId);
  const heldWhen=quick.heldWhen(task.taskId);
  const done=quick.isLingering(task.taskId)&&!heldUndo&&!heldComplete;
  // A keyboard completion swaps the button for the check (and a re-read may move the row): keep focus
  // on this row instead of dropping it to <body>.
  const el=useRef<HTMLElement|null>(null);
  useEffect(()=>{restoreFocus(task.taskId,group,el.current);});
  if(done)
    return <span ref={el} tabIndex={-1} className="stagingMyPlanSquare stagingMyPlanDone targetQuickDone" role="img"
      data-testid="target-quick-done" data-quick-task={task.taskId} data-quick-group={group} aria-label={copy.completedRow+": "+task.title}>✓</span>;
  const label=heldWhen?copy.whenUncertain(task.title):heldComplete?copy.retryComplete(task.title)
    :heldUndo?copy.retryUndo(task.title):copy.completeTask(task.title);
  return <button type="button" ref={node=>{el.current=node;}} className="targetQuickSquare" data-testid="target-quick-square"
    data-quick-task={task.taskId} data-quick-group={group}
    data-tone={tone} data-held={heldComplete||heldUndo?"true":undefined} data-done={heldUndo?"true":undefined}
    aria-label={label} aria-disabled={quick.busy||heldWhen||undefined}
    onClick={()=>{if(!quick.busy&&!heldWhen)quick.complete(task,group);}}>
    <span className="targetQuickSquareShape" aria-hidden="true">{heldUndo?"✓":""}</span>
  </button>;
}

/** The row's When trigger (calendar icon on hover and keyboard focus, always visible without hover) and
 * the phone swipe-right (from `TargetWhenAction`). Hidden on a lingering completed row. */
export function TaskQuickWhen({quick,task,group,planningRead,calendar}:{quick:TaskQuickApi;task:QuickTask;group:string;
  planningRead:boolean;calendar?:DeferCalendar}){
  // Per render (cheap): rows outlive re-reads, so a value fixed at mount would go stale after midnight.
  const today=localMyPlanDate();
  // A row that unmounts with its popover open (it left the list) must not keep re-reads blocked.
  const {popover}=quick,taskId=task.taskId;
  useEffect(()=>()=>popover(taskId,false),[popover,taskId]);
  if(!quick.whenWrite||quick.isLingering(task.taskId))return null;
  if(quick.heldWhen(task.taskId))
    // An unconfirmed When command: no popover, no swipe, no new choice; only its exact retry.
    return <div className="targetRowWhen">
      <button type="button" className="targetWhenTrigger targetQuickWhenRetry" data-testid="target-quick-when-retry"
        aria-label={quick.copy.whenRetry+": "+task.title} aria-disabled={quick.busy||undefined}
        onClick={()=>{if(!quick.busy)quick.retryWhen(task.taskId);}}><span aria-hidden="true">↻</span></button>
    </div>;
  const unknown=task.whenOn===undefined||task.dueOn===undefined;
  return <div className="targetRowWhen">
    <TargetWhenAction language={quick.language} taskId={task.taskId} title={task.title} today={today}
      whenOn={task.whenOn??null} someday={task.someday===true} dueOn={task.dueOn??null}
      planningRead={planningRead} calendar={calendar} busy={quick.busy}
      onOpenChange={open=>quick.popover(task.taskId,open)}
      resolve={unknown?signal=>quick.resolve(task,signal):undefined}
      onChoose={choice=>quick.choose(task,choice,group)}/>
  </div>;
}
