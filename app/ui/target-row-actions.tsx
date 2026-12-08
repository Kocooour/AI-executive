"use client";
/** Reusable row actions (#529): the hover/focus calendar trigger, the always-reachable "Naplánovat"
 * button, a mobile swipe-right gesture and the undo toast. A swipe only OPENS the When popover; it
 * never completes or deletes anything and is never the only path (the button is always reachable). */
import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import {fetchDeferLoad} from "../../lib/target-planning-client";
import {suggestNearestDay,type DeferCalendar,type DeferSuggestion} from "../../lib/target-defer-suggestion";
import {classifySwipe} from "../../lib/target-when-grid";
import {whenCopy,type WhenPopoverLanguage} from "../../lib/target-when-popover-copy";
import {TargetWhenPopover,type WhenChoice,type WhenSuggestionState} from "./target-when-popover";

const CalendarIcon=()=><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
  <rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4" strokeLinecap="round"/></svg>;

/** Calls `open` on a deliberate rightward touch swipe of the closest list row. */
export function useRowSwipeOpen(anchor:HTMLElement|null,enabled:boolean,open:()=>void){
  const openRef=useRef(open);openRef.current=open;
  useEffect(()=>{
    const row=anchor?.closest("li");
    if(!row||!enabled)return;
    // Touch events (not pointer events): once the browser starts a vertical pan it cancels the pointer
    // stream, while touch events keep flowing, so horizontal intent is decided from them alone.
    let start:{x:number;y:number}|null=null;
    let fired=false;
    row.classList.add("targetRowSwipe");
    const down=(e:TouchEvent)=>{
      if(e.touches.length!==1||(e.target as HTMLElement|null)?.closest?.("input,textarea,select")){start=null;return;}
      start={x:e.touches[0].clientX,y:e.touches[0].clientY};fired=false;
    };
    const move=(e:TouchEvent)=>{
      if(!start||fired||e.touches.length!==1)return;
      const verdict=classifySwipe({startX:start.x,startY:start.y,x:e.touches[0].clientX,y:e.touches[0].clientY,
        viewportWidth:window.innerWidth});
      if(verdict==="open"){fired=true;start=null;openRef.current();}
      else if(verdict==="scroll"||verdict==="ignore")start=null;
    };
    const end=()=>{start=null;};
    row.addEventListener("touchstart",down,{passive:true});row.addEventListener("touchmove",move,{passive:true});
    row.addEventListener("touchend",end);row.addEventListener("touchcancel",end);
    return()=>{row.removeEventListener("touchstart",down);row.removeEventListener("touchmove",move);
      row.removeEventListener("touchend",end);row.removeEventListener("touchcancel",end);
      row.classList.remove("targetRowSwipe");};
  },[anchor,enabled]);
}

export function TargetWhenAction({language,taskId,title,today,whenOn,someday,dueOn,planningRead,calendar,busy=false,
  onChoose,deadlineStays=false,onHide,testId,label,onOpenChange,onSnooze,snoozeLabel,resolve}:{
  language:WhenPopoverLanguage;taskId:string;title:string;today:string;whenOn:string|null;someday:boolean;
  dueOn:string|null;
  /** The ✦ read is gated separately (default off). */
  planningRead:boolean;calendar?:DeferCalendar;busy?:boolean;
  onChoose:(choice:WhenChoice)=>void;deadlineStays?:boolean;onHide?:()=>void;testId?:string;
  /** Visible text instead of the calendar icon (Home attention "Odložit"). */
  label?:string;onOpenChange?:(open:boolean)=>void;onSnooze?:()=>void;snoozeLabel?:string;
  /** #532: rows whose DTO carries no When/deadline read the actor's current state (read-only GET) before
   * the popover opens; null keeps it closed (the caller reports why). Without it the props are used. */
  resolve?:(signal:AbortSignal)=>Promise<{whenOn:string|null;someday:boolean;dueOn:string|null}|null>;
}){
  const copy=whenCopy(language);
  const [anchor,setAnchor]=useState<HTMLButtonElement|null>(null);
  const [open,setOpen]=useState(false);
  const [state,setState]=useState<WhenSuggestionState>(planningRead?"loading":"off");
  const [suggestion,setSuggestion]=useState<DeferSuggestion|null>(null);
  const cal=useMemo<DeferCalendar>(()=>calendar??{state:"unknown"},[calendar]);
  const [resolved,setResolved]=useState<{whenOn:string|null;someday:boolean;dueOn:string|null}|null>(null);
  const [resolving,setResolving]=useState(false);
  const resolveRef=useRef(resolve);resolveRef.current=resolve;
  const resolveAbort=useRef<AbortController|null>(null);
  useEffect(()=>()=>resolveAbort.current?.abort(),[]);
  const openIt=useCallback(()=>{
    if(busy)return;
    const read=resolveRef.current;
    if(!read){setOpen(true);return;}
    if(resolveAbort.current)return; // one read at a time; the popover opens when it answers
    const controller=new AbortController();resolveAbort.current=controller;setResolving(true);
    void read(controller.signal).then(state=>{
      if(controller.signal.aborted)return;
      if(state){setResolved(state);setOpen(true);}
    }).finally(()=>{if(resolveAbort.current===controller){resolveAbort.current=null;setResolving(false);}});
  },[busy]);
  const whenNow=resolve?resolved?.whenOn??null:whenOn;
  const somedayNow=resolve?resolved?.someday===true:someday;
  const dueNow=resolve?resolved?.dueOn??null:dueOn;
  useRowSwipeOpen(anchor,true,openIt);
  const openRef=useRef(onOpenChange);openRef.current=onOpenChange;
  const openState=useRef(open);openState.current=open;
  useEffect(()=>{openRef.current?.(open);},[open]);
  useEffect(()=>()=>{if(openState.current)openRef.current?.(false);},[]);

  // Read the load only while the popover is open: nothing is fetched for closed rows.
  useEffect(()=>{
    if(!open||!planningRead){setState(planningRead?"loading":"off");return;}
    const controller=new AbortController();
    setState("loading");setSuggestion(null);
    void fetchDeferLoad({taskId,date:today,signal:controller.signal}).then(result=>{
      if(controller.signal.aborted)return;
      if(result.ok===false){setState("none");return;}
      const s=suggestNearestDay({today,dueOn:result.load.dueOn,loads:result.load.loads,calendar:cal,currentWhenOn:whenNow});
      setSuggestion(s);setState(s?"ready":"none");
    });
    return()=>controller.abort();
  },[open,planningRead,taskId,today,cal,whenNow]);

  return <>
    <button type="button" ref={setAnchor} className={label?undefined:"targetWhenTrigger"} data-testid={testId??"target-when-trigger"}
      aria-label={label?label+": "+title:copy.trigger(title)} aria-haspopup="dialog" aria-expanded={open}
      disabled={label?busy:undefined} aria-busy={resolving||undefined}
      onClick={()=>{if(resolve&&!open)openIt();else setOpen(o=>!o);}}>{label??<CalendarIcon/>}</button>
    <TargetWhenPopover open={open} anchor={anchor} onClose={()=>setOpen(false)} language={language}
      title={title} today={today} whenOn={whenNow} someday={somedayNow} dueOn={dueNow}
      suggestion={suggestion} suggestionState={state} busy={busy}
      deadlineStays={deadlineStays} onHide={onHide} somedayEnabled={planningRead}
      onSnooze={onSnooze?()=>{setOpen(false);onSnooze();}:undefined} snoozeLabel={snoozeLabel}
      onChoose={choice=>{setOpen(false);onChoose(choice);}}/>
  </>;
}

/** `persist` keeps the toast until the action resolves (an in-flight or unconfirmed Undo must not
 * time out); `busy` marks the Undo as in flight (the caller still guards against a second command). */
export type UndoToastState={message:string;undoLabel:string;onUndo:()=>void;persist?:boolean;busy?:boolean;
  /** The operation that owns this toast: only it may clear or replace it with a late result. */
  owner?:string;
  /** A persistent toast gets a close control; closing never drops the retry path the owner keeps elsewhere. */
  dismissLabel?:string}|null;
/** A short, announced toast with a real Undo button (never auto-focuses, auto-hides when idle). */
export function TargetUndoToast({toast,onDismiss,onAction,ms=9000,paused=false}:{toast:UndoToastState;
  onDismiss:()=>void;onAction?:()=>void;ms?:number;paused?:boolean}){
  useEffect(()=>{
    if(!toast||toast.persist||paused)return;
    const t=window.setTimeout(onDismiss,ms);
    return()=>window.clearTimeout(t);
  },[toast,onDismiss,ms,paused]);
  if(!toast)return null;
  return <div className="targetUndoToast" role="status" aria-live="polite" data-testid="target-undo-toast" aria-busy={toast.busy||undefined}>
    <span data-testid="target-undo-toast-message">{toast.message}</span>
    <div className="targetUndoToastActions">
      <button type="button" data-testid="target-undo-toast-undo" aria-disabled={toast.busy||undefined}
        onClick={()=>{if(!toast.busy)(onAction??toast.onUndo)();}}>{toast.undoLabel}</button>
      {toast.dismissLabel&&<button type="button" data-testid="target-undo-toast-close" onClick={onDismiss}>{toast.dismissLabel}</button>}
    </div>
  </div>;
}
