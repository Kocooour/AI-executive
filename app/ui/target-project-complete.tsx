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
 * the guarded Undo toast, an error, or the status the user just set.
 *
 * #533: the toast is one slot, but every operation OWNS its toast (`owner`): a later result of
 * project A never clears or replaces project B's toast. Undo state is per project: an Undo of A in
 * flight never blocks B's Undo, and an unconfirmed Undo of A stays reachable on A's row (same cached
 * undo command) even after B's toast replaced A's or the user dismissed it. */
type UndoHeld={title:string;command:ProjectStatusCommand;taskCount:number;message:string};
const omit=<T,>(record:Record<string,T>,key:string):Record<string,T>=>{
  if(!(key in record))return record;const {[key]:_,...rest}=record;void _;return rest;
};
export function useProjectCompletion({language,onChanged}:{language:WhenPopoverLanguage;onChanged:()=>void}){
  const copy=whenCopy(language);
  const [busyId,setBusyId]=useState<string|null>(null);
  const [dialog,setDialog]=useState<Dialog|null>(null);
  const [toast,setToast]=useState<UndoToastState>(null);
  const [errors,setErrors]=useState<Record<string,string>>({});
  const [overrides,setOverrides]=useState<Record<string,{status:Status;at:number}>>({});
  const [pending,setPending]=useState<Record<string,{command:ProjectStatusCommand;title:string}>>({});
  const pendingRef=useRef(pending);pendingRef.current=pending;
  /** Unconfirmed Undo per project (uncertain outcome or not sent yet): retry stays on the row. */
  const [undoHeld,setUndoHeld]=useState<Record<string,UndoHeld>>({});
  const undoHeldRef=useRef(undoHeld);undoHeldRef.current=undoHeld;
  const [undoBusy,setUndoBusy]=useState<Record<string,true>>({});
  const cancel=useRef<HTMLButtonElement|null>(null);
  const live=useRef(true);
  /** Undo in flight, keyed by the ORIGINAL completion's commandId (one per completion). */
  const undoing=useRef(new Set<string>());
  const changed=useRef(onChanged);changed.current=onChanged;
  useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  useEffect(()=>{if(dialog)cancel.current?.focus();},[dialog]);
  const dismiss=useCallback(()=>setToast(null),[]);
  /** Replace the slot (a new user action) or only fill it when empty / already ours (a late result). */
  const showToast=(owner:string,next:NonNullable<UndoToastState>,mode:"replace"|"ownedOrEmpty")=>
    setToast(t=>mode==="replace"||!t||t.owner===owner?{...next,owner}:t);
  const clearToast=(owner:string)=>setToast(t=>t&&t.owner===owner?null:t);
  const patchToast=(owner:string,patch:Partial<NonNullable<UndoToastState>>)=>
    setToast(t=>t&&t.owner===owner?{...t,...patch}:t);
  const setError=(id:string,message:string)=>setErrors(e=>{
    if(!message)return omit(e,id);
    return {...e,[id]:message};
  });
  const focusCircle=(id:string)=>queueMicrotask(()=>
    document.querySelector<HTMLElement>('[data-project-circle="'+CSS.escape(id)+'"]')?.focus());
  const statusFor=(id:string,server:Status):Status=>overrides[id]?.status??server;
  /** Retry memory for Undo: the SAME undo command (same commandId) is re-sent after a transient
   * failure, so a retried Undo can never become a second, different write. */
  const undoCommands=useRef(new Map<string,ProjectStatusCommand>());
  /** #533 P3: the latest confirmed completion per project (its toast owner and when the browser saw the
   * commit), so a later reopen of THAT project can withdraw its now contradicting toast and Undo. */
  const completions=useRef(new Map<string,{key:string;at:number}>());
  /** The project is open again (a fresh read, e.g. after adding a task in detail reopened it): drop
   * its completion toast and any held Undo, unless that Undo is in flight. Other projects untouched. */
  const withdrawCompletion=useCallback((projectId:string)=>{
    const done=completions.current.get(projectId);
    if(!done||undoing.current.has(done.key))return;
    completions.current.delete(projectId);
    undoCommands.current.delete(done.key);
    setToast(t=>t&&t.owner==="complete:"+done.key?null:t);
    setUndoHeld(h=>omit(h,projectId));
  },[]);
  /** The server list caught up: forget overrides that agree with it, and any override older than the
   * read behind these rows (that read already saw the commit, e.g. a later auto-reopen from detail). */
  const reconcile=useCallback((items:ReadonlyArray<{id:string;status?:string}>,readAt:number)=>{
    for(const item of items){
      // Only a read that STARTED after the browser saw the completion commit can prove a reopen.
      const done=completions.current.get(item.id);
      if(done&&item.status==="open"&&readAt>done.at)withdrawCompletion(item.id);
    }
    setOverrides(o=>{
      let next=o;
      for(const item of items){
        const held=o[item.id];
        if(held&&(held.status===item.status||readAt>held.at)){if(next===o)next={...o};delete next[item.id];}
      }
      return next;
    });
  },[withdrawCompletion]);

  const completedToast=(projectId:string,title:string,command:ProjectStatusCommand,taskCount:number)=>
    showToast("complete:"+command.commandId,{message:copy.projectCompletedMessage(title,taskCount),undoLabel:copy.undo,
      onUndo:()=>void undo(projectId,title,command,taskCount)},"replace");
  async function undo(projectId:string,title:string,command:ProjectStatusCommand,taskCount:number){
    const key=command.commandId,owner="complete:"+key;
    // One Undo in flight per completion: a second click must not send a second command.
    if(undoing.current.has(key))return;
    undoing.current.add(key);
    setUndoBusy(b=>({...b,[projectId]:true}));
    const hold=(message:string)=>{
      setUndoHeld(h=>({...h,[projectId]:{title,command,taskCount,message}}));
      showToast(owner,{message,undoLabel:copy.undoRetry,persist:true,dismissLabel:copy.close,
        onUndo:()=>void undo(projectId,title,command,taskCount)},"ownedOrEmpty");
    };
    const release=()=>{setUndoHeld(h=>omit(h,projectId));
      if(completions.current.get(projectId)?.key===key)completions.current.delete(projectId);};
    // Keep the toast (and its Undo) visible until the Undo is committed.
    patchToast(owner,{persist:true,busy:true});
    try{
      let back=undoCommands.current.get(key);
      // A cached command was SENT before: its outcome is unknown until the server confirms it.
      const sentBefore=back!==undefined;
      if(!back){
        const fresh=await previewProjectStatus(projectId);
        if(!live.current)return;
        if(fresh.ok===false){
          if(fresh.reason==="stale"){clearToast(owner);release();setError(projectId,copy.stale);changed.current();}
          else hold(copy.projectUndoFailed);
          return;
        }
        back=undoProjectCommand(command,fresh.preview);
        undoCommands.current.set(key,back);
      }
      const result=await dispatchProjectStatus(back);
      if(!live.current)return;
      if(result.kind==="committed"){
        undoCommands.current.delete(key);
        clearToast(owner);release();setError(projectId,"");
        setOverrides(o=>({...o,[projectId]:{status:"open",at:Date.now()}}));changed.current();
      }else if(result.kind==="uncertain"||(result.reason==="signed-out"&&sentBefore))
        // Signed out after an uncertain attempt proves nothing about that attempt: keep the SAME command.
        hold(copy.projectUndoUncertain);
      else{
        undoCommands.current.delete(key);
        clearToast(owner);release();
        setError(projectId,result.reason==="stale"||result.reason==="open-tasks"?copy.stale:copy.failed);
        if(result.reason==="stale")changed.current();
      }
    }finally{
      undoing.current.delete(key);
      setUndoBusy(b=>omit(b,projectId));
    }
  }
  /** Row retry of an unconfirmed Undo (also after its toast was replaced or dismissed). */
  async function retryUndo(projectId:string){
    const held=undoHeldRef.current[projectId];
    if(!held)return;
    await undo(projectId,held.title,held.command,held.taskCount);
  }
  const forgetOverride=(projectId:string)=>setOverrides(o=>omit(o,projectId));
  const setUncertain=(projectId:string,value:{command:ProjectStatusCommand;title:string}|null)=>setPending(p=>{
    if(!value)return omit(p,projectId);
    return {...p,[projectId]:value};
  });
  async function write(projectId:string,title:string,command:ProjectStatusCommand){
    setBusyId(projectId);setError(projectId,"");
    const result=await dispatchProjectStatus(command);
    if(!live.current)return;
    setBusyId(null);
    if(result.kind==="committed"){
      setUncertain(projectId,null);
      const at=Date.now();
      if(command.status==="completed")completions.current.set(projectId,{key:command.commandId,at});
      else completions.current.delete(projectId);
      setOverrides(o=>({...o,[projectId]:{status:command.status==="completed"?"completed":"open",at}}));
      changed.current();
      if(command.status==="completed")completedToast(projectId,title,command,result.taskCount);
      else showToast("reopen:"+command.commandId,{message:copy.projectReopened,undoLabel:copy.close,onUndo:dismiss},"replace");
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
    // An unconfirmed Undo is held: the circle re-sends exactly that Undo, never a different write.
    if(undoHeldRef.current[projectId]){await retryUndo(projectId);return;}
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
  /** Everything a row's circle needs; one place decides what a click on that row does. */
  const rowProps=(id:string,title:string,server:Status)=>{
    const status=statusFor(id,server);
    const write=pending[id],held=undoHeld[id];
    const retryKind:RetryKind|undefined=write?(write.command.status==="completed"?"complete":"reopen"):held?"undo":undefined;
    return {projectId:id,title,status,language,busy:busyId===id||id in undoBusy,
      error:held?.message??errors[id],uncertain:!!write||!!held,retryKind,
      retryLabel:held?copy.undoRetry:copy.projectRetry,
      onRetry:()=>void (write?retry(id):retryUndo(id)),
      onClick:()=>void click(id,title,status)};
  };
  return {overlay,statusFor,reconcile,busyId,errors,click,retry,retryUndo,uncertainFor,rowProps,retryLabel:copy.projectRetry};
}
type RetryKind="complete"|"reopen"|"undo";

/** The row's circle: purely presentational, all state comes from `useProjectCompletion`. Its error and
 * retry are rendered by `ProjectCompleteFeedback` after the row title. */
export function ProjectCompleteControl({projectId,title,status,language,busy,onClick,retryKind}:{
  projectId:string;title:string;status:Status;language:WhenPopoverLanguage;busy:boolean;onClick:()=>void;
  /** Set while an unconfirmed command is held: the click re-sends it, and the label says so. */
  retryKind?:RetryKind;
}){
  const copy=whenCopy(language);
  return <button type="button" className="targetProjectCircle" data-testid="target-project-circle"
      data-project-circle={projectId}
      data-completed={status==="completed"?"true":undefined} disabled={busy}
      aria-label={retryKind?copy.retryProjectAction(retryKind,title)
        :status==="completed"?copy.reopenProject(title):copy.completeProject(title)}
      aria-pressed={status==="completed"} onClick={onClick}>
      <span className="targetProjectCircleShape" aria-hidden="true">{status==="completed"?"✓":""}</span>
    </button>;
}

/** #533 P2: the row's error and retry, rendered AFTER the title on their own full-width line (never
 * squeezed between the circle and the title). Takes the same props as `ProjectCompleteControl`. */
export function ProjectCompleteFeedback({title,language,busy,error,uncertain=false,onRetry,retryLabel}:{
  title:string;language:WhenPopoverLanguage;busy:boolean;error?:string;uncertain?:boolean;onRetry?:()=>void;retryLabel?:string;
}){
  const copy=whenCopy(language);
  const retry=uncertain&&!!onRetry;
  if(!error&&!retry)return null;
  return <div className="targetProjectFeedback" data-testid="target-project-feedback">
    {error&&<span role="alert" className="targetProjectError" data-testid="target-project-error"
      data-uncertain={uncertain?"true":undefined}>{error}</span>}
    {retry&&<button type="button" className="targetProjectRetry" data-testid="target-project-retry"
      aria-label={copy.retryButtonName(retryLabel??copy.projectRetry,title)}
      disabled={busy} onClick={onRetry}>{retryLabel??copy.projectRetry}</button>}
  </div>;
}
