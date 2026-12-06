"use client";
/** One-click project completion on the project circle (#529). A project without open tasks completes
 * at once; with open tasks a choice "Dokončit i úkoly" / "Zrušit" appears (never silent). The server
 * performs the write atomically and Undo restores exactly the tasks this action completed. */
import {useCallback,useEffect,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {
  completeProjectCommand,dispatchProjectStatus,previewProjectStatus,reopenProjectCommand,undoProjectCommand,
  type ProjectStatusCommand,type ProjectStatusPreview,
} from "../../lib/target-project-status-client";
import {whenCopy,type WhenPopoverLanguage} from "../../lib/target-when-popover-copy";
import {TargetUndoToast,type UndoToastState} from "./target-row-actions";
import "./target-when-popover.css";

type Status="open"|"completed";
type Dialog={projectId:string;title:string;preview:ProjectStatusPreview};

/** All project-completion state lives in the LIST CONTAINER (not in the row), so a list reload that
 * unmounts and remounts the rows (window focus revalidation, tick) can never drop the open dialog,
 * the guarded Undo toast, an error, or the status the user just set. */
export function useProjectCompletion({language,onChanged}:{language:WhenPopoverLanguage;onChanged:()=>void}){
  const copy=whenCopy(language);
  const [busyId,setBusyId]=useState<string|null>(null);
  const [dialog,setDialog]=useState<Dialog|null>(null);
  const [toast,setToast]=useState<UndoToastState>(null);
  const [errors,setErrors]=useState<Record<string,string>>({});
  const [overrides,setOverrides]=useState<Record<string,{status:Status;at:number}>>({});
  const [pending,setPending]=useState<Record<string,{command:ProjectStatusCommand;title:string}>>({});
  const pendingRef=useRef(pending);pendingRef.current=pending;
  const cancel=useRef<HTMLButtonElement|null>(null);
  const live=useRef(true);
  const undoing=useRef(false);
  const changed=useRef(onChanged);changed.current=onChanged;
  useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  useEffect(()=>{if(dialog)cancel.current?.focus();},[dialog]);
  const dismiss=useCallback(()=>setToast(null),[]);
  const setError=(id:string,message:string)=>setErrors(e=>{
    if(!message){if(!(id in e))return e;const {[id]:_,...rest}=e;return rest;}
    return {...e,[id]:message};
  });
  const focusCircle=(id:string)=>queueMicrotask(()=>
    document.querySelector<HTMLElement>('[data-project-circle="'+CSS.escape(id)+'"]')?.focus());
  const statusFor=(id:string,server:Status):Status=>overrides[id]?.status??server;
  /** The server list caught up: forget overrides that agree with it, and any override older than the
   * read behind these rows (that read already saw the commit, e.g. a later auto-reopen from detail). */
  const reconcile=useCallback((items:ReadonlyArray<{id:string;status?:string}>,readAt:number)=>{
    setOverrides(o=>{
      let next=o;
      for(const item of items){
        const held=o[item.id];
        if(held&&(held.status===item.status||readAt>held.at)){if(next===o)next={...o};delete next[item.id];}
      }
      return next;
    });
  },[]);

  /** Retry memory for Undo: the SAME undo command (same commandId) is re-sent after a transient
   * failure, so a retried Undo can never become a second, different write. */
  const undoCommands=useRef(new Map<string,ProjectStatusCommand>());
  const completedToast=(projectId:string,title:string,command:ProjectStatusCommand,taskCount:number)=>
    setToast({message:copy.projectCompletedMessage(title,taskCount),undoLabel:copy.undo,
      onUndo:()=>void undo(projectId,title,command,taskCount)});
  async function undo(projectId:string,title:string,command:ProjectStatusCommand,taskCount:number){
    // One Undo in flight per completion: a second click must not send a second command.
    if(undoing.current)return;
    undoing.current=true;
    const retryToast=(message:string)=>setToast({message,undoLabel:copy.undoRetry,persist:true,
      onUndo:()=>void undo(projectId,title,command,taskCount)});
    // Keep the toast (and its Undo) visible until the Undo is committed.
    setToast(t=>t?{...t,persist:true,busy:true}:t);
    try{
      let back=undoCommands.current.get(command.commandId);
      if(!back){
        const fresh=await previewProjectStatus(projectId);
        if(!live.current)return;
        if(fresh.ok===false){
          if(fresh.reason==="stale"){setToast(null);setError(projectId,copy.stale);changed.current();}
          else retryToast(copy.projectUndoFailed);
          return;
        }
        back=undoProjectCommand(command,fresh.preview);
        undoCommands.current.set(command.commandId,back);
      }
      const result=await dispatchProjectStatus(back);
      if(!live.current)return;
      if(result.kind==="committed"){
        undoCommands.current.delete(command.commandId);
        setToast(null);setError(projectId,"");setOverrides(o=>({...o,[projectId]:{status:"open",at:Date.now()}}));changed.current();
      }else if(result.kind==="uncertain")retryToast(copy.projectUndoUncertain);
      else{
        undoCommands.current.delete(command.commandId);
        setToast(null);
        setError(projectId,result.reason==="stale"||result.reason==="open-tasks"?copy.stale:copy.failed);
        if(result.reason==="stale")changed.current();
      }
    }finally{undoing.current=false;}
  }
  const forgetOverride=(projectId:string)=>setOverrides(o=>{if(!(projectId in o))return o;const {[projectId]:_,...rest}=o;return rest;});
  const setUncertain=(projectId:string,value:{command:ProjectStatusCommand;title:string}|null)=>setPending(p=>{
    if(!value){if(!(projectId in p))return p;const {[projectId]:_,...rest}=p;return rest;}
    return {...p,[projectId]:value};
  });
  async function write(projectId:string,title:string,command:ProjectStatusCommand){
    setBusyId(projectId);setError(projectId,"");
    const result=await dispatchProjectStatus(command);
    if(!live.current)return;
    setBusyId(null);
    if(result.kind==="committed"){
      setUncertain(projectId,null);
      setOverrides(o=>({...o,[projectId]:{status:command.status==="completed"?"completed":"open",at:Date.now()}}));
      changed.current();
      if(command.status==="completed")completedToast(projectId,title,command,result.taskCount);
      else setToast({message:copy.projectReopened,undoLabel:copy.close,onUndo:dismiss});
    }else if(result.kind==="uncertain"){
      // The write may have committed: never show it as a plain failure, and never let the next click
      // derive the opposite command from a stale circle. Only the same command may be retried.
      setUncertain(projectId,{command,title});
      setError(projectId,copy.projectUncertain);
    }else if(result.kind==="rejected"&&(result.reason==="open-tasks"||result.reason==="stale")){
      setUncertain(projectId,null);forgetOverride(projectId);setError(projectId,copy.stale);changed.current();
    }else if(result.kind==="rejected"&&result.reason==="too-many-tasks"){setUncertain(projectId,null);setError(projectId,copy.projectTooManyNow);}
    else{
      if(result.reason!=="signed-out")setUncertain(projectId,null);
      setError(projectId,pendingRef.current[projectId]&&result.reason==="signed-out"?copy.projectUncertain:copy.failed);
    }
    focusCircle(projectId);
  }
  async function retry(projectId:string){
    const held=pendingRef.current[projectId];
    if(!held||busyId)return;
    await write(projectId,held.title,held.command);
  }
  async function click(projectId:string,title:string,rendered:Status){
    if(busyId)return;
    if(pendingRef.current[projectId]){await retry(projectId);return;}
    setBusyId(projectId);setError(projectId,"");
    const p=await previewProjectStatus(projectId);
    if(!live.current)return;
    if(p.ok===false){
      setBusyId(null);setError(projectId,p.reason==="stale"?copy.stale:copy.failed);
      if(p.reason==="stale")changed.current();
      return;
    }
    const preview=p.preview;
    if(preview.status!==rendered){
      // The circle is stale (e.g. an earlier write committed after all): refresh, never send the opposite.
      setBusyId(null);forgetOverride(projectId);setError(projectId,copy.stale);changed.current();focusCircle(projectId);return;
    }
    if(preview.status==="completed"){setBusyId(null);await write(projectId,title,reopenProjectCommand(projectId,preview));return;}
    if(preview.openTaskCount===0){setBusyId(null);await write(projectId,title,completeProjectCommand(projectId,preview,"project_only"));return;}
    setBusyId(null);setDialog({projectId,title,preview});
  }
  const closeDialog=()=>{const id=dialog?.projectId;setDialog(null);if(id)focusCircle(id);};

  const overlay=<>
    <TargetUndoToast toast={toast} onDismiss={dismiss}/>
    {dialog&&typeof document!=="undefined"&&createPortal(<div className="targetProjectDialogBackdrop"
      onKeyDown={e=>{
        if(e.key==="Escape"){e.preventDefault();closeDialog();return;}
        if(e.key!=="Tab")return;
        // Modal: keep keyboard focus inside the dialog.
        const items=[...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not([disabled])")];
        if(items.length===0)return;
        const first=items[0],last=items[items.length-1];
        if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
        else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
      }}>
      <div className="targetProjectDialog" role="alertdialog" aria-modal="true" data-testid="target-project-dialog"
        aria-labelledby="target-project-dialog-title">
        <h2 id="target-project-dialog-title">{copy.completeProject(dialog.title)}</h2>
        <p>{dialog.preview.tooManyTasks?copy.projectTooMany(dialog.preview.openTaskCount):copy.projectOpenTasks(dialog.preview.openTaskCount)}</p>
        <div className="targetWhenRowActions">
          {!dialog.preview.tooManyTasks&&<button type="button" data-testid="target-project-complete-with-tasks"
            onClick={()=>{const d=dialog;setDialog(null);void write(d.projectId,d.title,completeProjectCommand(d.projectId,d.preview,"with_open_tasks"));}}>
            {copy.completeWithTasks}</button>}
          <button type="button" ref={cancel} data-testid="target-project-cancel" onClick={closeDialog}>{copy.cancel}</button>
        </div>
      </div>
    </div>,document.body)}
  </>;
  const uncertainFor=(id:string)=>id in pending;
  return {overlay,statusFor,reconcile,busyId,errors,click,retry,uncertainFor,retryLabel:copy.projectRetry};
}

/** The row's circle: purely presentational, all state comes from `useProjectCompletion`. */
export function ProjectCompleteControl({projectId,title,status,language,busy,error,onClick,uncertain=false,onRetry}:{
  projectId:string;title:string;status:Status;language:WhenPopoverLanguage;busy:boolean;error?:string;
  onClick:()=>void;uncertain?:boolean;onRetry?:()=>void;
}){
  const copy=whenCopy(language);
  return <>
    <button type="button" className="targetProjectCircle" data-testid="target-project-circle"
      data-project-circle={projectId}
      data-completed={status==="completed"?"true":undefined} disabled={busy}
      aria-label={status==="completed"?copy.reopenProject(title):copy.completeProject(title)}
      aria-pressed={status==="completed"} onClick={onClick}>
      <span className="targetProjectCircleShape" aria-hidden="true">{status==="completed"?"✓":""}</span>
    </button>
    {error&&<span role="alert" className="targetProjectError" data-testid="target-project-error"
      data-uncertain={uncertain?"true":undefined}>{error}</span>}
    {uncertain&&onRetry&&<button type="button" className="targetProjectRetry" data-testid="target-project-retry"
      disabled={busy} onClick={onRetry}>{copy.projectRetry}</button>}
  </>;
}
