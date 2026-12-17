"use client";
/** R3-FE-4b: edits inside the authorized detail panel (default-off, own UI flag).
 *
 * One write controller (lib/target-detail-write.ts) drives every edit; this file is the thin
 * React layer: capability probe (the server's read-only preflight decides whether controls
 * exist, never the scope), drafts held in memory only, a persistent live region for
 * pending / committed / conflict / uncertain, Esc cancels the edit before the panel closes,
 * and a confirm step before every delete. */
import {useCallback,useContext,useEffect,useMemo,useRef,useState,useSyncExternalStore} from "react";
import {TargetWhenAction} from "./target-row-actions";
import {PlanningReadContext} from "./target-planning-context";
import "./target-when-popover.css";
import {
  createWriteController,type WriteController,type WriteInput,type WriteState,
} from "../../lib/target-detail-write";
import {routeTargetFetch} from "../../lib/target-edit-fetch";
import {emitTargetChange} from "../../lib/target-data-invalidation";
import {
  MAX_NOTE_BODY_BYTES,MAX_TASK_TITLE,readNoteWriteContext,readTaskWriteContext,
} from "../../lib/target-staging-edit-clients";
import {localMyPlanDate} from "../../lib/target-staging-my-plan-client";
import {myPlanWhenTarget,prepareMyPlanWhen} from "../../lib/target-staging-my-plan-when-client";
import {prepareTaskDueOn} from "../../lib/target-staging-task-due-on-client";
import {TargetDateControls,useRetainedDateDraft} from "./target-date-controls";
import {editCopy,type EditCopy} from "../../lib/target-edit-copy";
import {useTargetScope} from "./target-scope-state";
import {useTargetGeneration,useTargetRuntime} from "./target-data-provider";
import {noteEditReloadMarker} from "../../lib/target-note-edit-reload";
import {subscribeTrackedNoteEdit,trackedNoteEdit} from "../../lib/target-note-edit-recovery";
import type {DetailLanguage} from "../../lib/target-detail-copy";
import type {TargetDetailContent} from "../../lib/target-detail-session";
import type {TargetUiEdits} from "../../lib/target-ui-config";
import type {TaskPreview} from "../../lib/target-staging-task-preview-client";
import type {NotePreview} from "../../lib/target-staging-note-preview-client";

export type Capability="off"|"checking"|"writable"|"readonly";
/** Which write families the SERVER currently accepts for the shown item (read-only preflights). */
export type Abilities={context:boolean;when:boolean;dueOn:boolean;/** The actor's current personal date, when the server reported it. */whenOn:string|null;
  /** v28: the actor currently holds the separate Someday state. */someday?:boolean};
const NO_ABILITIES:Abilities={context:false,when:false,dueOn:false,whenOn:null,someday:false};

export type EditDraft={
  mode:null|"title"|"note";title:string;body:string;
  /** What the edit started from; a save is refused as a conflict if the item no longer matches it. */
  base:null|{title:string;body:string};
  /** The text of the last save attempt, kept visible if that save hit a conflict. */
  kept:null|{title:string;body:string};
};
export const EMPTY_DRAFT:EditDraft={mode:null,title:"",body:"",base:null,kept:null};

export type DetailEditApi={
  flags:TargetUiEdits;
  copy:EditCopy;
  language:DetailLanguage;
  capability:Capability;
  abilities:Abilities;
  state:WriteState;
  online:boolean;
  draft:EditDraft;
  setDraft:(update:(old:EditDraft)=>EditDraft)=>void;
  run:(input:WriteInput)=>void;
  undo:()=>void;
  reconcile:()=>void;
  dismiss:()=>void;
  deleted:boolean;
  closeAfterDelete:()=>void;
};

const subscribeOnline=(notify:()=>void)=>{
  window.addEventListener("online",notify);
  window.addEventListener("offline",notify);
  return ()=>{window.removeEventListener("online",notify);window.removeEventListener("offline",notify);};
};

/** The edit kinds that exist for this content kind at all (flags only; the server still decides). */
export function kindHasEdits(kind:TargetDetailContent["kind"]|"task"|"note"|"project",flags:TargetUiEdits|undefined):boolean{
  if(!flags)return false;
  if(kind==="task")return flags.taskTitle||flags.taskStatus||flags.taskWhen||flags.taskDueOn===true||flags.taskDelete;
  if(kind==="note")return flags.noteEdit||flags.noteDelete;
  return false;
}

export function useDetailEdits(params:{
  route:{kind:"task"|"project"|"note";id:string};
  language:DetailLanguage;
  edits:TargetUiEdits|undefined;
  content:TargetDetailContent|null;
  /** The identity of the current read session: a new one means a new detail generation. */
  sessionKey:unknown;
  /** Content is removed (hidden, offline, signed out, stale ...). */
  removed:null|string;
  readFetch:typeof fetch;
  onRefusal:()=>void;
  revalidate:(afterTaskCommit?:boolean)=>void;
  refreshingTask:boolean;
  onDeleted:()=>void;
  onClose:()=>void;
}):DetailEditApi|null{
  const {route,language,edits,content,sessionKey,removed,readFetch,refreshingTask}=params;
  const enabled=kindHasEdits(route.kind,edits);
  const flags=edits??NO_EDITS;
  const copy=editCopy[language];
  const live=useRef(params);
  live.current=params;
  const routed=useMemo(()=>routeTargetFetch(readFetch,(input,init)=>fetch(input,init)),[readFetch]);
  const [controller]=useState<WriteController>(()=>createWriteController({
    fetch:(input,init)=>routed(input,init),
    online:()=>typeof navigator==="undefined"||navigator.onLine,
    onRefusal:()=>live.current.onRefusal(),
    onCommitted:info=>{
      const current=live.current;
      // The open detail is queued FIRST (the user is looking at it); the lists follow.
      if(info.deleted)current.onDeleted();
      else {
        // All task writes invalidate the previous proof, not only deadlines.
        // The panel supersedes any older read and hides stale task fields.
        const taskWrite=current.route.kind==="task";
        if(taskWrite)setVerifiedContent(null);
        current.revalidate(taskWrite);
      }
      emitTargetChange({
        kind:current.route.kind==="note"?"note":"task",id:current.route.id,
        change:info.deleted?"deleted":"updated",
      });
    },
    timeoutMs:30_000,
  }));
  const state=useSyncExternalStore(controller.subscribe,controller.getState,controller.getState);
  const online=useSyncExternalStore(subscribeOnline,()=>navigator.onLine,()=>true);
  const [draft,setDraftState]=useState<EditDraft>(EMPTY_DRAFT);
  const [capability,setCapability]=useState<Capability>("off");
  const [abilities,setAbilities]=useState<Abilities>(NO_ABILITIES);
  // Positive writer proof applies only to the exact detail response that was probed.
  // This also hides stale controls synchronously on a new read, before effects run.
  const [verifiedContent,setVerifiedContent]=useState<TargetDetailContent|null>(null);
  const currentContent=enabled&&content&&(content.kind==="task"||content.kind==="note");
  const checked=!refreshingTask&&verifiedContent===content&&currentContent;
  const shownCapability:Capability=checked?capability:currentContent?"checking":"off";
  const shownAbilities=checked?abilities:NO_ABILITIES;

  // New detail generation / scope / session: feedback and Undo are cleared; a possibly committed
  // write stays reconcilable. The unmount does the same and ignores any late response.
  // The reading scope is part of the generation here (as for the R3-FE-3 feedback rules): changing
  // it clears Undo and settled feedback, but never a write that may already have committed.
  const scope=useTargetScope();
  useEffect(()=>{controller.reset();},[controller,sessionKey,scope]);
  useEffect(()=>()=>{controller.reset();},[controller]);
  useEffect(()=>{controller.setOnline(online);},[controller,online]);
  // Content removed (hidden/offline/stale/signed out): nothing stays on screen, Undo is gone.
  // Drafts survive a mere hide/offline (own text, memory only) but not a loss of access.
  useEffect(()=>{
    if(removed===null)return;
    controller.reset();
    if(removed!=="hidden"&&removed!=="offline")setDraftState(EMPTY_DRAFT);
  },[controller,removed]);

  // The server decides editability: a read-only preflight per write family and loaded content.
  // A refusal means read-only (viewer, revoked, moved); a failure means no controls. Never
  // derived from scope, Area kind or any guess about the role.
  useEffect(()=>{
    if(!enabled||!content||(content.kind!=="task"&&content.kind!=="note")){
      setVerifiedContent(null);setCapability("off");setAbilities(NO_ABILITIES);return;
    }
    setVerifiedContent(null);setAbilities(NO_ABILITIES);setCapability("checking");
    // Never queue a writer probe against the pre-commit snapshot.
    if(refreshingTask)return;
    const abort=new AbortController();
    const probes:Promise<{context:boolean;when:boolean;dueOn:boolean;signedOut:boolean;whenOn:string|null;someday:boolean}>[]=[];
    const signal=abort.signal;
    const outcome=(kind:"context"|"when"|"dueOn",whenOn:string|null=null,someday=false)=>(r:{ok:boolean;reason?:string})=>({
      context:kind==="context"&&r.ok,when:kind==="when"&&r.ok,dueOn:kind==="dueOn"&&r.ok,signedOut:r.reason==="signed-out",whenOn,someday,
    });
    if(content.kind==="task"){
      const task=content.task;
      if(flags.taskTitle||flags.taskStatus||flags.taskDelete)
        probes.push(readTaskWriteContext(task.id,task.areaId,routed,signal).then(outcome("context")));
      if(flags.taskDueOn)
        probes.push(prepareTaskDueOn({taskId:task.id,areaId:task.areaId,dueOn:task.dueOn,signal},routed)
          .then(r=>outcome("dueOn")(r.ok===false?{ok:r.reason==="unchanged",reason:r.reason}:{ok:true})));
      if(flags.taskWhen&&(task.areaKind==="private"||task.assignedToMe===true))
        probes.push(prepareMyPlanWhen({taskId:task.id,areaId:task.areaId,whenOn:"2000-01-01",signal},routed)
          .then(r=>outcome("when",r.ok===true?r.previousWhenOn:r.reason==="unchanged"?"2000-01-01":null,r.ok===true&&r.previousSomeday)(
            r.ok===false?{ok:r.reason==="unchanged",reason:r.reason}:{ok:true})));
    }else probes.push(readNoteWriteContext(content.note.id,content.note.areaId,routed,signal).then(outcome("context")));
    void Promise.all(probes).then(results=>{
      if(signal.aborted)return;
      if(results.some(r=>r.signedOut))live.current.onRefusal();
      const next={context:results.some(r=>r.context),when:results.some(r=>r.when),dueOn:results.some(r=>r.dueOn),
        whenOn:results.find(r=>r.when)?.whenOn??null,someday:results.find(r=>r.when)?.someday===true};
      setAbilities(next);
      setCapability(next.context||next.when||next.dueOn?"writable":"readonly");
      setVerifiedContent(content);
    }).catch(()=>{if(!signal.aborted){setAbilities(NO_ABILITIES);setCapability("readonly");setVerifiedContent(content);}});
    return ()=>abort.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[enabled,content,routed,refreshingTask,flags.taskTitle,flags.taskStatus,flags.taskDelete,flags.taskWhen,flags.taskDueOn]);

  // Conflict: reload the authorized detail (the user's text stays visible in the draft);
  // commit of a title/note edit closes the editor.
  useEffect(()=>{
    if(state.kind==="conflict")live.current.revalidate();
    if(state.kind==="committed"&&(state.write==="taskTitle"||state.write==="noteEdit"))
      setDraftState(EMPTY_DRAFT);
    if(state.kind==="conflict"&&(state.write==="taskTitle"||state.write==="noteEdit"))
      setDraftState(old=>({...old,mode:null}));
  },[state]);

  const setDraft=useCallback((update:(old:EditDraft)=>EditDraft)=>setDraftState(update),[]);
  const run=useCallback((input:WriteInput)=>{void controller.run(input);},[controller]);
  const api=useMemo<DetailEditApi>(()=>({
    flags,copy,language,capability:shownCapability,abilities:shownAbilities,state,online,draft,setDraft,run,
    undo:()=>{void controller.undo();},
    reconcile:()=>{void controller.reconcile();},
    dismiss:()=>controller.dismiss(),
    deleted:state.kind==="committed"&&state.deleted,
    closeAfterDelete:()=>live.current.onClose(),
  }),[flags,copy,language,shownCapability,shownAbilities,state,online,draft,setDraft,run,controller]);
  return enabled?api:null;
}
const NO_EDITS:TargetUiEdits={
  taskTitle:false,taskStatus:false,taskWhen:false,taskDueOn:false,taskDelete:false,noteEdit:false,noteDelete:false,
};

const busy=(state:WriteState)=>state.kind==="pending"||state.kind==="uncertain";

function Feedback({api,checking=false,statusRef}:{api:DetailEditApi;checking?:boolean;statusRef?:React.RefObject<HTMLParagraphElement|null>}){
  const {copy,state,online}=api;
  let polite="";
  let alert="";
  if(state.kind==="pending")polite=copy.pending[state.write];
  else if(state.kind==="committed")polite=state.deleted?"":(state.undone?copy.undone[state.write]:copy.committed[state.write]);
  else if(state.kind==="offline")alert=copy.offlineBlocked;
  else if(state.kind==="conflict")alert=copy.conflict;
  else if(state.kind==="uncertain")
    alert=state.checking?copy.uncertainChecking:state.notRecorded?copy.uncertainNotRecorded:copy.uncertain;
  else if(state.kind==="error")alert=copy.errors[state.reason];
  else if(!online)polite=copy.offline;
  return <div className="targetDetailEditFeedback" data-testid="target-detail-edit-feedback"
    data-write-state={state.kind}>
    <p role="status" aria-live="polite" data-testid="target-detail-edit-status" ref={statusRef} tabIndex={-1}>{polite}</p>
    {alert&&<p role="alert" data-testid="target-detail-edit-alert">{alert}</p>}
    {state.kind==="uncertain"&&<p className="targetDetailMuted">{copy.uncertainBlocked}</p>}
    <div className="targetDetailEditActions">
      {state.kind==="committed"&&state.undoable&&
        <button type="button" data-testid="target-detail-edit-undo" disabled={!online||checking}
          onClick={()=>{statusRef?.current?.focus({preventScroll:true});api.undo();}}>{copy.undo}</button>}
      {state.kind==="uncertain"&&
        <button type="button" data-testid="target-detail-edit-check"
          disabled={state.checking||!online||checking} onClick={api.reconcile}>
          {state.checking?copy.uncertainChecking:copy.uncertainCheck}</button>}
      {(state.kind==="committed"||state.kind==="error"||state.kind==="offline"||(state.kind==="conflict"&&!api.draft.kept))&&
        <button type="button" data-testid="target-detail-edit-dismiss"
          onClick={api.dismiss}>{copy.dismiss}</button>}
    </div>
  </div>;
}

/** Esc leaves the edit / confirm before the panel (the shell ignores a prevented Escape). */
function escapeTo(handler:()=>void){
  return (event:React.KeyboardEvent)=>{
    if(event.key!=="Escape")return;
    event.preventDefault();
    event.stopPropagation();
    handler();
  };
}

const utf8=(text:string)=>new TextEncoder().encode(text).length;

function ConflictKept({api,kind,current}:{
  api:DetailEditApi;kind:"title"|"note";
  /** The freshly reloaded item: a re-edit starts from it. */
  current:{title:string;body:string};
}){
  const {copy,draft}=api;
  if(api.state.kind!=="conflict"||!draft.kept)return null;
  const kept=draft.kept;
  return <section className="targetDetailEditConflict" aria-label={copy.conflictDraft}
    data-testid="target-detail-edit-conflict">
    <p>{copy.conflictDraft}</p>
    <textarea readOnly rows={kind==="note"?6:2} aria-label={copy.conflictDraft}
      data-testid="target-detail-edit-kept" value={kind==="note"?kept.title+"\n\n"+kept.body:kept.title}/>
    <div className="targetDetailEditActions">
      <button type="button" data-testid="target-detail-edit-reuse" onClick={()=>{
        api.setDraft(old=>({mode:kind,title:kept.title,body:kept.body,base:current,kept:old.kept}));
        api.dismiss();
      }}>{copy.conflictReuse}</button>
      <button type="button" data-testid="target-detail-edit-discard" onClick={()=>{
        api.setDraft(()=>EMPTY_DRAFT);
        api.dismiss();
      }}>{copy.conflictDiscard}</button>
    </div>
  </section>;
}

/** Inline delete with an explicit confirm step; the safe choice (cancel) has the focus. */
function DeleteControl<T extends TaskPreview|NotePreview>({api,label,confirmText,base,revision,onDelete}:{
  api:DetailEditApi;label:string;confirmText:string;base:T;revision:string|null;
  onDelete:(base:T,revision:string|null)=>void;
}){
  const {copy}=api;
  // Pin the item and confirmation wording at the moment the user starts confirming.
  // A background refresh must never substitute a newly changed item underneath this dialog.
  const [confirmation,setConfirmation]=useState<{base:T;text:string;revision:string|null}|null>(null);
  const asking=confirmation!==null;
  const trigger=useRef<HTMLButtonElement|null>(null);
  const cancel=useRef<HTMLButtonElement|null>(null);
  const [restore,setRestore]=useState(false);
  useEffect(()=>{
    if(asking)cancel.current?.focus();
    else if(restore){trigger.current?.focus();setRestore(false);}
  },[asking,restore]);
  const close=()=>{setConfirmation(null);setRestore(true);};
  const off=busy(api.state)||!api.online;
  if(confirmation===null)
    return <button type="button" ref={trigger} className="targetDetailEditDanger"
      data-testid="target-detail-edit-delete" disabled={off} onClick={()=>setConfirmation({base,text:confirmText,revision})}>{label}</button>;
  return <div role="group" aria-label={confirmation.text} className="targetDetailEditConfirm"
    data-testid="target-detail-edit-confirm" onKeyDown={escapeTo(close)}>
    <p>{confirmation.text}</p>
    <div className="targetDetailEditActions">
      <button type="button" ref={cancel} data-testid="target-detail-edit-confirm-cancel"
        onClick={close}>{copy.confirmCancel}</button>
      <button type="button" className="targetDetailEditDanger" data-testid="target-detail-edit-confirm-yes"
        disabled={off} onClick={()=>{
          const approved=confirmation;setConfirmation(null);onDelete(approved.base,approved.revision);
        }}>{copy.confirmDelete}</button>
    </div>
  </div>;
}

function TitleEditor({api,task}:{api:DetailEditApi;task:TaskPreview}){
  const {copy,draft,state}=api;
  const [problem,setProblem]=useState<string|null>(null);
  const input=useRef<HTMLInputElement|null>(null);
  const trigger=useRef<HTMLButtonElement|null>(null);
  const wasEditing=useRef(false);
  const editing=draft.mode==="title";
  useEffect(()=>{
    if(editing)input.current?.focus();
    else if(wasEditing.current&&state.kind!=="conflict")trigger.current?.focus();
    wasEditing.current=editing;
  },[editing,state.kind]);
  const off=busy(state)||!api.online;
  if(!editing)
    return <button type="button" ref={trigger} data-testid="target-detail-edit-title"
      disabled={off} onClick={()=>{
        setProblem(null);
        api.setDraft(old=>({...old,mode:"title",title:old.kept?.title??task.title,
          base:{title:task.title,body:""}}));
      }}>{copy.editTitle}</button>;
  const save=()=>{
    const next=draft.title.trim();
    if(next.length===0){setProblem(copy.titleEmpty);return;}
    if(next.length>MAX_TASK_TITLE){setProblem(copy.titleTooLong);return;}
    if(next===(draft.base?.title??task.title)){setProblem(null);api.setDraft(()=>EMPTY_DRAFT);return;}
    setProblem(null);
    api.setDraft(old=>({...old,title:next,kept:{title:next,body:""}}));
    api.run({kind:"taskTitle",taskId:task.id,areaId:task.areaId,title:next,
      baseTitle:draft.base?.title??task.title});
  };
  const cancel=()=>{setProblem(null);api.setDraft(()=>EMPTY_DRAFT);};
  return <form className="targetDetailEditForm" data-testid="target-detail-edit-title-form"
    onSubmit={event=>{event.preventDefault();save();}} onKeyDown={escapeTo(cancel)}>
    <label>{copy.titleLabel}
      <input ref={input} type="text" value={draft.title} data-testid="target-detail-edit-title-input"
        maxLength={MAX_TASK_TITLE+1} aria-invalid={problem!==null} aria-describedby={problem?"edit-title-problem":undefined}
        disabled={off} onChange={event=>{setProblem(null);const value=event.target.value;
          api.setDraft(old=>({...old,title:value}));}}/>
    </label>
    {problem&&<p id="edit-title-problem" role="alert" data-testid="target-detail-edit-problem">{problem}</p>}
    <div className="targetDetailEditActions">
      <button type="submit" disabled={off} data-testid="target-detail-edit-save">{copy.save}</button>
      <button type="button" data-testid="target-detail-edit-cancel" disabled={state.kind==="pending"}
        onClick={cancel}>{copy.cancel}</button>
    </div>
  </form>;
}

export function TaskEdits({api,task,expectedRevision}:{
  api:DetailEditApi;task:TaskPreview;expectedRevision:string|null;
}){
  const {copy,capability,abilities,state,online,language}=api;
  // The edit owner stays mounted through benign ACL rechecks. A new identity,
  // scope, task or Area can never inherit a prior date draft.
  const generation=useTargetGeneration(),scope=useTargetScope();
  const planningRead=useContext(PlanningReadContext);
  const identity=JSON.stringify([generation,scope,task.id,task.areaId]);
  const checking=capability==="checking";
  const readonly=capability==="readonly";
  // Move focus before a write can unmount its initiating control. This live
  // region remains mounted through refresh and an authorized read-only result.
  const statusRef=useRef<HTMLParagraphElement|null>(null);
  const run=(input:WriteInput)=>{statusRef.current?.focus({preventScroll:true});api.run(input);};
  const whenDraft=useRetainedDateDraft({identity,
    snapshot:JSON.stringify([abilities.whenOn,task.dueOn]),value:abilities.whenOn,
    allowed:checking?null:capability==="writable"&&api.flags.taskWhen&&abilities.when});
  const dueDraft=useRetainedDateDraft({identity,
    snapshot:JSON.stringify([task.dueOn]),value:task.dueOn,
    allowed:checking?null:capability==="writable"&&api.flags.taskDueOn===true&&abilities.dueOn});
  const flags={
    ...api.flags,
    taskTitle:api.flags.taskTitle&&abilities.context,taskStatus:api.flags.taskStatus&&abilities.context,
    taskDelete:api.flags.taskDelete&&abilities.context,taskWhen:api.flags.taskWhen&&abilities.when,
    taskDueOn:api.flags.taskDueOn&&abilities.dueOn,
  };
  if(api.deleted)
    return <DeletedNotice api={api} text={copy.deletedTask}/>;
  if(capability==="off")return null;
  const off=busy(state)||!online;
  const when=flags.taskWhen&&(task.areaKind==="private"||task.assignedToMe===true);
  const today=localMyPlanDate();
  const whenButton=(choice:"today"|"tomorrow",label:string)=>
    myPlanWhenTarget(today,choice)===abilities.whenOn?null:<button type="button" data-testid={`target-detail-edit-when-${choice}`} disabled={off}
      onClick={()=>{
        const target=myPlanWhenTarget(today,choice);
        if(target!==null)run({kind:"taskWhen",taskId:task.id,areaId:task.areaId,whenOn:target});
      }}>{label}</button>;
  return <div className="targetDetailEdit" data-testid={checking||readonly?undefined:"target-detail-edit"}>
    {readonly?<div className="targetDetailMuted" data-testid="target-detail-edit-readonly">
      <p>{copy.readOnly}</p>{api.flags.taskDueOn&&<small>{copy.dueEditable}</small>}
    </div>:checking?<p className="targetDetailMuted" role="status" data-testid="target-detail-edit-checking">{copy.checkingTask}</p>:<>
    {!(state.kind==="conflict"&&api.draft.kept)&&<div className="targetDetailEditRow">
      {flags.taskTitle&&<TitleEditor api={{...api,run}} task={task}/>}
      {flags.taskStatus&&<button type="button" data-testid="target-detail-edit-status-toggle" disabled={off}
        onClick={()=>run({kind:"taskStatus",taskId:task.id,areaId:task.areaId,
          status:task.status==="completed"?"open":"completed"})}>
        {task.status==="completed"?copy.restore:copy.complete}</button>}
    </div>}
    {when&&<div className="targetDetailEditRow" role="group" aria-label={copy.whenGroup}>
      <span className="targetDetailEditLabel" aria-hidden="true">{copy.whenGroup}:</span>
      <TargetWhenAction language={language} taskId={task.id} title={task.title} today={today}
        whenOn={abilities.whenOn} someday={abilities.someday===true} dueOn={task.dueOn} planningRead={planningRead}
        busy={off} testId="target-detail-edit-schedule"
        onChoose={choice=>{
          if(choice.kind==="day")run({kind:"taskWhen",taskId:task.id,areaId:task.areaId,whenOn:choice.whenOn,expectedDueOn:task.dueOn});
          else if(choice.kind==="none")run({kind:"taskWhen",taskId:task.id,areaId:task.areaId,whenOn:null,expectedDueOn:task.dueOn});
          else run({kind:"taskWhen",taskId:task.id,areaId:task.areaId,whenOn:null,someday:true,expectedDueOn:task.dueOn});
        }}/>
      {whenButton("today",copy.whenToday)}{whenButton("tomorrow",copy.whenTomorrow)}
      <TargetDateControls key={task.id+":"+abilities.whenOn+":"+task.dueOn} value={abilities.whenOn}
        label={copy.whenDate} save={copy.save} remove={copy.whenRemove} actionContext={copy.whenGroup} disabled={off}
        testId="target-detail-edit-when-date" retained={whenDraft} changedNotice={copy.dateDraftChanged}
        deadlineWarning={{dueOn:task.dueOn,message:copy.whenAfterDeadline,confirm:copy.whenConfirmAfterDeadline,cancel:copy.whenCancelAfterDeadline}}
        onChange={whenOn=>run({kind:"taskWhen",taskId:task.id,areaId:task.areaId,whenOn,expectedDueOn:task.dueOn})}/>
    </div>}
    {flags.taskDueOn&&<div className="targetDetailEditRow" role="group" aria-label={copy.dueGroup}>
      <span className="targetDetailEditLabel" aria-hidden="true">{copy.dueGroup}:</span>
      <TargetDateControls key={task.id+":"+task.dueOn} value={task.dueOn}
        label={copy.dueDate} save={copy.save} remove={copy.dueRemove} actionContext={copy.dueGroup} disabled={off}
        testId="target-detail-edit-due-date" retained={dueDraft} changedNotice={copy.dateDraftChanged}
        onChange={dueOn=>run({kind:"taskDueOn",taskId:task.id,areaId:task.areaId,dueOn,baseDueOn:task.dueOn})}/>
      <small>{copy.dueEditable}</small>
    </div>}
    {api.flags.taskDueOn&&!flags.taskDueOn&&<small>{copy.dueEditable}</small>}
    <ConflictKept api={api} kind="title" current={{title:task.title,body:""}}/>
    {flags.taskDelete&&expectedRevision!==null&&<DeleteControl api={api} label={copy.deleteTask}
      confirmText={copy.confirmDeleteTask(task.title)} base={task} revision={expectedRevision}
      onDelete={(base,baseRevision)=>{
        if(baseRevision!==null)api.run({kind:"taskDelete",taskId:base.id,areaId:base.areaId,base,baseRevision});
      }}/>}
    </>}
    <Feedback api={api} checking={checking||readonly} statusRef={statusRef}/>
  </div>;
}

function DeletedNotice({api,text}:{api:DetailEditApi;text:string}){
  const ref=useRef<HTMLButtonElement|null>(null);
  useEffect(()=>{ref.current?.focus();},[]);
  return <div className="targetDetailEdit" data-testid="target-detail-edit-deleted">
    <p role="status">{text}</p>
    <button type="button" ref={ref} onClick={api.closeAfterDelete}>{api.copy.closeAfterDelete}</button>
  </div>;
}

function NoteEditor({api,note}:{api:DetailEditApi;note:NotePreview}){
  const {copy,draft,state}=api;
  const [problem,setProblem]=useState<string|null>(null);
  const first=useRef<HTMLInputElement|null>(null);
  const trigger=useRef<HTMLButtonElement|null>(null);
  const wasEditing=useRef(false);
  const editing=draft.mode==="note";
  useEffect(()=>{
    if(editing)first.current?.focus();
    else if(wasEditing.current&&state.kind!=="conflict")trigger.current?.focus();
    wasEditing.current=editing;
  },[editing,state.kind]);
  const off=busy(state)||!api.online;
  if(!editing)
    return <button type="button" ref={trigger} data-testid="target-detail-edit-note" disabled={off}
      onClick={()=>{
        setProblem(null);
        api.setDraft(old=>({...old,mode:"note",title:old.kept?.title??note.title,body:old.kept?.body??note.body,
          base:{title:note.title,body:note.body}}));
      }}>{copy.editNote}</button>;
  const save=()=>{
    const title=draft.title.trim();
    if(title.length===0){setProblem(copy.titleEmpty);return;}
    if(utf8(title)>4096){setProblem(copy.titleTooLong);return;}
    if(utf8(draft.body)>MAX_NOTE_BODY_BYTES){setProblem(copy.bodyTooLong);return;}
    const base=draft.base??{title:note.title,body:note.body};
    if(title===base.title&&draft.body===base.body){setProblem(null);api.setDraft(()=>EMPTY_DRAFT);return;}
    setProblem(null);
    api.setDraft(old=>({...old,title,kept:{title,body:old.body}}));
    api.run({kind:"noteEdit",noteId:note.id,areaId:note.areaId,title,body:draft.body,
      baseTitle:base.title,baseBody:base.body});
  };
  const cancel=()=>{setProblem(null);api.setDraft(()=>EMPTY_DRAFT);};
  return <form className="targetDetailEditForm" data-testid="target-detail-edit-note-form"
    onSubmit={event=>{event.preventDefault();save();}} onKeyDown={escapeTo(cancel)}>
    <label>{copy.titleLabel}
      <input ref={first} type="text" value={draft.title} data-testid="target-detail-edit-note-title"
        aria-invalid={problem!==null} disabled={off}
        onChange={event=>{setProblem(null);const value=event.target.value;api.setDraft(old=>({...old,title:value}));}}/>
    </label>
    <label>{copy.bodyLabel}
      <textarea rows={8} value={draft.body} data-testid="target-detail-edit-note-body" disabled={off}
        onChange={event=>{setProblem(null);const value=event.target.value;api.setDraft(old=>({...old,body:value}));}}/>
    </label>
    {problem&&<p role="alert" data-testid="target-detail-edit-problem">{problem}</p>}
    <div className="targetDetailEditActions">
      <button type="submit" disabled={off} data-testid="target-detail-edit-save">{copy.save}</button>
      <button type="button" data-testid="target-detail-edit-cancel" disabled={state.kind==="pending"}
        onClick={cancel}>{copy.cancel}</button>
    </div>
  </form>;
}

export function NoteEdits({api,note,managedNoteEdit=false}:{
  api:DetailEditApi;note:NotePreview;managedNoteEdit?:boolean;
}){
  const runtime=useTargetRuntime();
  const generation=useTargetGeneration();
  const [,notifyRecovery]=useState(0);
  // An uncertain PATCH is owned by the runtime beyond the panel's lifetime.
  // Re-check the content-free global tab barrier on tracked command changes.
  useEffect(()=>{
    if(!managedNoteEdit||!runtime||generation==="")return;
    return subscribeTrackedNoteEdit(runtime,generation,note.id,()=>notifyRecovery(old=>old+1));
  },[managedNoteEdit,runtime,generation,note.id]);
  const canDelete=()=>{
    if(!managedNoteEdit)return true;
    return runtime?.known()===true&&runtime.generation()===generation&&
      noteEditReloadMarker(generation).kind==="clear"&&
      trackedNoteEdit(runtime,generation,note.id)===null;
  };
  const blockedByManagedEdit=!canDelete();
  const {copy,capability,state}=api;
  // The recovery-safe TargetNoteEditor owns every note PATCH. This controller
  // handles only note DELETE, never a competing UUID-creating PATCH.
  const flags={...api.flags,noteEdit:!managedNoteEdit&&api.flags.noteEdit&&api.abilities.context,
    noteDelete:api.flags.noteDelete&&api.abilities.context};
  if(api.deleted)return <DeletedNotice api={api} text={copy.deletedNote}/>;
  if(capability==="checking"||capability==="off")
    return <p className="targetDetailMuted" role="status" data-testid="target-detail-edit-checking">{copy.checking}</p>;
  if(capability==="readonly")
    return <p className="targetDetailMuted" data-testid="target-detail-edit-readonly">{copy.readOnly}</p>;
  return <div className="targetDetailEdit" data-testid="target-detail-edit">
    {flags.noteEdit&&!(state.kind==="conflict"&&api.draft.kept)&&<div className="targetDetailEditRow"><NoteEditor api={api} note={note}/></div>}
    <ConflictKept api={api} kind="note" current={{title:note.title,body:note.body}}/>
    {flags.noteDelete&&!blockedByManagedEdit&&<DeleteControl api={api} label={copy.deleteNote}
      confirmText={copy.confirmDeleteNote(note.title)} base={note} revision={null}
      onDelete={base=>{
        // Confirmation may have been open when another note PATCH began.
        // Fail closed even if the button was rendered before its tab barrier.
        if(canDelete())api.run({kind:"noteDelete",noteId:base.id,areaId:base.areaId,base});
      }}/>}
    {flags.noteDelete&&blockedByManagedEdit&&
      <p className="targetDetailMuted" role="status" data-testid="target-detail-edit-note-recovery-blocked">
        {copy.uncertainBlocked}
      </p>}
    <Feedback api={api}/>
  </div>;
}
