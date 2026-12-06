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

export function ProjectCompleteControl({projectId,title,status,language,onChanged}:{
  projectId:string;title:string;status:"open"|"completed";language:WhenPopoverLanguage;onChanged:()=>void;
}){
  const copy=whenCopy(language);
  const [busy,setBusy]=useState(false);
  const [dialog,setDialog]=useState<ProjectStatusPreview|null>(null);
  const [toast,setToast]=useState<UndoToastState>(null);
  const [error,setError]=useState("");
  const circle=useRef<HTMLButtonElement|null>(null);
  const cancel=useRef<HTMLButtonElement|null>(null);
  const live=useRef(true);
  useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  useEffect(()=>{if(dialog)cancel.current?.focus();},[dialog]);
  const dismiss=useCallback(()=>setToast(null),[]);

  const undoing=useRef(false);
  async function undo(command:ProjectStatusCommand){
    // One Undo per completion: a second click must not send a second command.
    if(undoing.current)return;
    undoing.current=true;
    setToast(null);
    try{
    const fresh=await previewProjectStatus(projectId);
    if(!live.current)return;
    if(fresh.ok===false){setError(copy.stale);return;}
    const back=undoProjectCommand(command,fresh.preview);
    const result=await dispatchProjectStatus(back);
    if(!live.current)return;
    if(result.kind==="committed"){setError("");onChanged();}
    else setError(result.kind==="rejected"&&result.reason==="stale"?copy.stale:copy.failed);
    }finally{undoing.current=false;}
  }
  async function write(command:ProjectStatusCommand){
    setBusy(true);setError("");
    const result=await dispatchProjectStatus(command);
    if(!live.current)return;
    setBusy(false);
    if(result.kind==="committed"){
      onChanged();
      if(command.status==="completed")
        setToast({message:copy.projectCompleted(title)+(result.taskCount>0?" "+copy.projectTasksCompleted(result.taskCount):""),
          undoLabel:copy.undo,onUndo:()=>void undo(command)});
      else setToast({message:copy.projectReopened,undoLabel:copy.close,onUndo:dismiss});
    }else if(result.kind==="rejected"&&(result.reason==="open-tasks"||result.reason==="stale"))setError(copy.stale);
    else if(result.kind==="rejected"&&result.reason==="too-many-tasks")setError(copy.projectTooManyNow);
    else setError(copy.failed);
    queueMicrotask(()=>circle.current?.focus());
  }
  async function click(){
    if(busy)return;
    setBusy(true);setError("");
    const p=await previewProjectStatus(projectId);
    if(!live.current)return;
    if(p.ok===false){setBusy(false);setError(p.reason==="stale"?copy.stale:copy.failed);return;}
    const preview=p.preview;
    if(preview.status==="completed"){setBusy(false);await write(reopenProjectCommand(projectId,preview));return;}
    if(preview.openTaskCount===0){setBusy(false);await write(completeProjectCommand(projectId,preview,"project_only"));return;}
    setBusy(false);setDialog(preview);
  }
  const closeDialog=()=>{setDialog(null);queueMicrotask(()=>circle.current?.focus());};
  return <>
    <button type="button" ref={circle} className="targetProjectCircle" data-testid="target-project-circle"
      data-completed={status==="completed"?"true":undefined} disabled={busy}
      aria-label={status==="completed"?copy.reopenProject(title):copy.completeProject(title)}
      aria-pressed={status==="completed"} onClick={()=>void click()}>
      <span className="targetProjectCircleShape" aria-hidden="true">{status==="completed"?"✓":""}</span>
    </button>
    {error&&<span role="alert" className="targetProjectError" data-testid="target-project-error">{error}</span>}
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
        <h2 id="target-project-dialog-title">{copy.completeProject(title)}</h2>
        <p>{dialog.tooManyTasks?copy.projectTooMany(dialog.openTaskCount):copy.projectOpenTasks(dialog.openTaskCount)}</p>
        <div className="targetWhenRowActions">
          {!dialog.tooManyTasks&&<button type="button" data-testid="target-project-complete-with-tasks"
            onClick={()=>{const d=dialog;setDialog(null);void write(completeProjectCommand(projectId,d,"with_open_tasks"));}}>
            {copy.completeWithTasks}</button>}
          <button type="button" ref={cancel} data-testid="target-project-cancel" onClick={closeDialog}>{copy.cancel}</button>
        </div>
      </div>
    </div>,document.body)}
  </>;
}
