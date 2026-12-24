"use client";
import type {ReactNode} from "react";
import {TARGET_PROJECT_TITLE_UPDATED} from "../../lib/target-project-title-edit-ui-gate";
/** R3-FE-3: read-only Projects / Notes lists of the main app in target mode.
 * Rows are exactly what the server global index returned for the selected
 * scope (Vše / Osobní / Sdílené) from the dedicated project-index / note-index
 * endpoint of this view's kind: no client-side kind picking, filtering or
 * counting, only presentation (titles grouped by Area).
 *
 * Lifecycle (as R3-FE-2): a read exists only for a server-confirmed runtime
 * generation; the feature session is created by useTargetSession (keyed by
 * generation and scope), so a generation or scope change disposes it and drops
 * every row at once. Hidden / pagehide / offline hide the titles; a 401 goes
 * through the refusal budget. Nothing is persisted and nothing is logged. */
import {useCallback,useEffect,useRef,useState} from "react";
import {useTargetSession} from "./target-data-provider";
import {TargetDataStatus} from "./target-data-status";
import {useTargetGate} from "./use-target-gate";
import {useTargetScope} from "./target-scope-state";
import {createKindIndexReadSession} from "../../lib/target-staging-kind-index-client";
import type {GlobalIndexFailure,GlobalIndexItem,GlobalIndexPage} from "../../lib/target-staging-global-index-client";
import {
  consumeGlobalIndexWake,initialGlobalIndexWakeGate,invalidateGlobalIndexWakeGate,
} from "../../lib/target-staging-global-index-lifecycle";
import {groupIndexRowsByArea,loadedRowCount} from "../../lib/target-scope-rows";
import {scopesCopy,type ScopesLanguage} from "../../lib/target-scopes-copy";
import {detailCopy} from "../../lib/target-detail-copy";
import {detailRowKey,focusPendingRow,openTargetDetail} from "./target-detail-state";
import {useTargetTick} from "./use-target-revalidation";
import {subscribeTargetChange} from "../../lib/target-data-invalidation";
import {detailIdOk} from "../../lib/target-detail-route";
import {queuedTargetFetch} from "../../lib/target-read-queue";
import {readWithTransientRetry} from "../../lib/target-scope-read-retry";
import TargetPrivateStructureCreate from "./target-private-project-create";
import {ProjectCompleteControl,ProjectCompleteFeedback,useProjectCompletion} from "./target-project-complete";

// Shared one-at-a-time read queue: the server answers 503 beyond two concurrent reads.
const readFetch=queuedTargetFetch();
import "./target-scopes.css";
import "./target-details.css";

const visibleOnline=()=>document.visibilityState!=="hidden"&&navigator.onLine;
/** #534: minimum age of a ready list before an ordinary (non-forced) wake re-reads it again. */
export const WAKE_REWALK_MIN_MS=10_000;
type Session=NonNullable<ReturnType<typeof useScopeSession>>;
type State=
  |{kind:"idle"}
  |{kind:"loading";session:Session}
  |{kind:"ready";session:Session;rowKind:"project"|"note";page:GlobalIndexPage;more:boolean;
    /** #534: the kept rows are being re-read (wake/tick): "load more" waits until the re-read answers
     * (the session is busy; a click would cancel the re-read and fail). */
    refreshing?:boolean;
    /** When the read behind these rows started (a local status override older than it is settled). */
    readAt?:number}
  |{kind:"error";reason:GlobalIndexFailure|"hidden"};

// Typing helper only: the hook is called through useTargetSession below.
function useScopeSession(kind:"project"|"note",scope:"all"|"personal"|"shared"){
  return useTargetSession(contextVersion=>createKindIndexReadSession(kind,{scope,contextVersion},readFetch),[kind,scope]);
}
/** Re-read from the first page and re-walk to `wanted` rows (the count the user had loaded), so a
 * refresh keeps the position; the caller replaces the rows only with the complete result. */
async function walkTo(live:Session,wanted:number){
  let result=await live.loadFirst();
  for(let guard=0;guard<20&&result.ok===true&&result.page.hasMore&&loadedRowCount(result.page)<wanted;guard++)
    result=await live.loadMore();
  return result;
}

export default function TargetScopeLists({kind,language="cs",detail=false,createProject=false,projectComplete=false,noteAction}:{
  /** v28: project circle with one-click completion (separately gated, default off). */
  projectComplete?:boolean;
  kind:"project"|"note";language?:ScopesLanguage;
  /** R3-FE-4a: rows open the authorized detail in the main app (else they stay text). */
  detail?:boolean;createProject?:boolean;noteAction?:ReactNode;
}){
  const copy=scopesCopy[language];
  const rowCopy=detailCopy[language];
  const scope=useTargetScope();
  const {gate,onRefusal,retry}=useTargetGate();
  const session=useScopeSession(kind,scope);
  const [state,setState]=useState<State>({kind:"idle"});
  const [nonce,setNonce]=useState(0);
  const epoch=useRef(0);
  const sessionRef=useRef(session);
  sessionRef.current=session;
  const statusRef=useRef<HTMLParagraphElement>(null);
  const stateRef=useRef(state);
  stateRef.current=state;
  const wakeGate=useRef(initialGlobalIndexWakeGate());
  const refusalRef=useRef(onRefusal);
  refusalRef.current=onRefusal;
  const ready=gate.kind==="ready";

  useEffect(()=>{
    if(state.kind==="error"&&state.reason==="signed-out")refusalRef.current();
  },[state]);

  // First page of the selected scope; reruns for a new session (scope or
  // generation change) and for an explicit reload / wake.
  useEffect(()=>{
    if(!session||!ready)return;
    const id=++epoch.current;
    if(document.visibilityState==="hidden"||!navigator.onLine){
      setState({kind:"error",reason:navigator.onLine?"hidden":"offline"});
      return ()=>{epoch.current++;};
    }
    // #534: a refresh of the SAME view (same session = same actor generation, kind and scope; e.g. a
    // focus wake) keeps the ready rows on screen while the server re-reads them (owner decision
    // 2026-12-08: rows may stay visible during this ACL verification read). Any other change (new
    // session), a privacy hide / offline (already an error state), a title update (idle) or a failed
    // read below still replaces them at once.
    const previous=stateRef.current;
    const kept=previous.kind==="ready"&&previous.session===session&&previous.rowKind===kind?previous:null;
    const wanted=kept?loadedRowCount(kept.page):0;
    setState(kept?{...kept,more:false,refreshing:true}:{kind:"loading",session});
    const readAt=Date.now();
    // A transient 409 (a write committed during the read) or 503 (busy) is retried, bounded.
    void readWithTransientRetry(()=>walkTo(session,wanted),{alive:()=>epoch.current===id&&visibleOnline()}).then(result=>{
      if(epoch.current!==id)return;
      if(result.ok===true)setState({kind:"ready",session,rowKind:kind,page:result.page,more:false,readAt});
      else if(result.reason==="superseded")return;
      else setState({kind:"error",reason:result.reason==="busy"||result.reason==="not-ready"?"stale":result.reason});
    }).catch(()=>{if(epoch.current===id)setState({kind:"error",reason:"unavailable"});});
    return ()=>{epoch.current++;};
  },[session,ready,nonce]);

  // R3-FE-4a: passive revalidation on the runtime tick (~60 s, visible + online only).
  // Membership loss does not change the auth generation, so the rows are re-read from
  // the first page and re-walked to the page count the user had loaded (position kept);
  // the new rows replace the old ones only as a whole, any failure hides them as usual.
  const tickRef=useRef<()=>void>(()=>{});
  const revalidate=()=>{
    const current=stateRef.current;
    const live=sessionRef.current;
    if(current.kind!=="ready"||current.more||!live||current.session!==live)return;
    const id=++epoch.current;
    const wanted=loadedRowCount(current.page);
    const readAt=Date.now();
    const walk=()=>walkTo(live,wanted);
    setState({...current,refreshing:true});
    void (async()=>{
      // #533: a transient failure (409 read_stale_reload while a write commits, 503 busy) of an
      // ALREADY READY list keeps the current rows and retries; only a lasting or a privacy failure
      // (signed-out, offline, hidden, rate-limited) hides them.
      const result=await readWithTransientRetry(walk,{alive:()=>epoch.current===id&&visibleOnline()});
      if(epoch.current!==id)return;
      if(result.ok===true)setState({kind:"ready",session:live,rowKind:kind,page:result.page,more:false,readAt});
      else if(result.reason==="superseded")return;
      else setState({kind:"error",reason:result.reason==="busy"||result.reason==="not-ready"?"stale":result.reason});
    })().catch(()=>{if(epoch.current===id)setState({kind:"error",reason:"unavailable"});});
  };
  tickRef.current=revalidate;
  const completion=useProjectCompletion({language,onChanged:()=>revalidate()});
  const reconcileStatus=completion.reconcile;
  useEffect(()=>{if(kind==='project'&&state.kind==='ready')reconcileStatus(state.page.items.map(e=>e.item as {id:string;status?:string}),state.readAt??0);},[kind,state,reconcileStatus]);
  useTargetTick(revalidate);

  // R3-FE-4b: an edit committed in the detail panel re-reads the rows (the same first-page walk as
  // the tick; the old rows are replaced only by the complete new result).
  useEffect(()=>subscribeTargetChange(()=>{
    if(document.visibilityState==="hidden"||!navigator.onLine)return;
    tickRef.current();
  }),[]);

  // R3-FE-4a: after a detail closed, focus returns to the row that opened it.
  useEffect(()=>{
    if(state.kind==="ready")focusPendingRow();
    else if(state.kind==="error"&&!document.querySelector('[data-testid="target-detail"]'))
      focusPendingRow(statusRef.current,true);
  },[state]);

  useEffect(()=>{
    const updated=()=>{if(kind!=="project")return;epoch.current++;sessionRef.current?.suspend();setState({kind:"idle"});
      if(document.visibilityState!=="hidden"&&navigator.onLine){sessionRef.current?.resume();setNonce(value=>value+1);}};
    window.addEventListener(TARGET_PROJECT_TITLE_UPDATED,updated);
    return ()=>window.removeEventListener(TARGET_PROJECT_TITLE_UPDATED,updated);
  },[kind]);

  // Privacy: titles never stay on screen while the tab is hidden or offline.
  useEffect(()=>{
    wakeGate.current=consumeGlobalIndexWake(wakeGate.current,Date.now(),true).gate;
    const hide=(reason:"hidden"|"offline"="hidden")=>{
      wakeGate.current=invalidateGlobalIndexWakeGate(wakeGate.current);
      epoch.current++;
      sessionRef.current?.suspend();
      setState({kind:"error",reason});
    };
    const wake=(force=false)=>{
      if(document.visibilityState==="hidden"||!navigator.onLine)return;
      const choice=consumeGlobalIndexWake(wakeGate.current,Date.now(),force);
      wakeGate.current=choice.gate;
      if(!choice.reload)return;
      // #534: a same-view wake re-walks every loaded page (rate-limited bucket shared with the sidebar
      // and the tick). A ready list read less than WAKE_REWALK_MIN_MS ago is still fresh: the 60 s ACL
      // tick keeps re-verifying it. After a hide/offline the list is an error state, never skipped.
      const current=stateRef.current;
      if(!force&&current.kind==="ready"&&current.readAt!==undefined&&Date.now()-current.readAt<WAKE_REWALK_MIN_MS)return;
      sessionRef.current?.resume();
      setNonce(value=>value+1);
    };
    const visibility=()=>document.visibilityState==="hidden"?hide():wake();
    const offline=()=>hide("offline");
    const online=()=>wake(true);
    const pagehide=()=>hide();
    const pageshow=(event:PageTransitionEvent)=>wake(event.persisted);
    const focus=()=>wake();
    document.addEventListener("visibilitychange",visibility);
    window.addEventListener("offline",offline);
    window.addEventListener("online",online);
    window.addEventListener("pagehide",pagehide);
    window.addEventListener("pageshow",pageshow);
    window.addEventListener("focus",focus);
    return ()=>{
      epoch.current++;
      document.removeEventListener("visibilitychange",visibility);
      window.removeEventListener("offline",offline);
      window.removeEventListener("online",online);
      window.removeEventListener("pagehide",pagehide);
      window.removeEventListener("pageshow",pageshow);
      window.removeEventListener("focus",focus);
    };
  },[]);

  const reload=useCallback(()=>{
    sessionRef.current?.resume();
    setNonce(value=>value+1);
  },[]);
  async function more(){
    if(state.kind!=="ready"||state.more||state.refreshing||!state.page.hasMore||state.session!==session||
      document.visibilityState==="hidden"||!navigator.onLine)return;
    const current=state;
    const id=++epoch.current;
    setState({...current,more:true});
    const result=await current.session.loadMore();
    if(epoch.current!==id)return;
    if(result.ok===true)setState({kind:"ready",session:current.session,rowKind:current.rowKind,page:result.page,more:false,readAt:current.readAt});
    else if(result.reason==="superseded")return;
    else setState({kind:"error",reason:result.reason==="busy"||result.reason==="not-ready"?"stale":result.reason});
  }

  if(gate.kind==="checking")
    return <div className="targetScopeGate" data-testid="target-scope-checking">
      <p role="status">{copy.gateChecking}</p>
    </div>;
  if(gate.kind==="feature_off")
    return <div className="targetScopeGate" data-testid="target-scope-feature-off">
      <TargetDataStatus error={{kind:"unavailable",action:"retry_later",message:copy.gateFeatureOff}}
        language={language} onAction={retry}/>
    </div>;
  if(gate.kind==="unavailable")
    return <div className="targetScopeGate" data-testid="target-scope-unavailable">
      <TargetDataStatus failure="unavailable" language={language} onAction={retry}/>
    </div>;
  if(gate.kind==="signed_out"||gate.kind==="refused")
    return <div className="targetScopeGate" data-testid={gate.kind==="refused"?"target-scope-refused":"target-scope-signed-out"}>
      <TargetDataStatus error={gate.kind==="refused"?{kind:"signed_out",action:"verify",
        message:copy.gateRefused}:undefined}
        language={language} failure={gate.kind==="signed_out"?"signed-out":undefined}
        onAction={retry}/>
    </div>;

  // Rows are shown only for the CURRENT session and scope: right after a scope
  // change the previous scope's rows are already gone from this render.
  const page=state.kind==="ready"&&state.session===session&&state.rowKind===kind&&state.page.scope===scope?state.page:null;
  const rows:GlobalIndexItem[]=page?page.items:[];
  const groups=groupIndexRowsByArea(rows);
  return <section className="targetScopeList" data-testid="target-scope-list"
    data-scope={scope} data-kind={kind} data-state={state.kind}
    aria-label={kind==="project"?copy.projectsRegion:copy.notesRegion}>
    <p ref={statusRef} role="status" tabIndex={-1} className={`targetScopeStatus${page&&state.kind==="ready"&&!state.more?" srOnly":""}`}>
      {state.kind==="error"?copy.hidden
        :state.kind==="ready"&&state.more?copy.loadingMore
        :page?copy.loaded:copy.loading}
    </p>
    {state.kind==="error"&&state.reason==="rate-limited"&&
      <TargetDataStatus failure="rate_limited" language={language} onAction={reload}/>}
    {state.kind==="error"&&state.reason!=="hidden"&&state.reason!=="rate-limited"&&
      <p role="alert">{copy.reasons[state.reason]}</p>}
    {state.kind==="error"&&state.reason!=="rate-limited"&&
      <button type="button" onClick={reload}>{copy.reload}</button>}
    {noteAction&&<section className="targetStructureCreate">{noteAction}</section>}
    {createProject&&kind==="project"&&scope!=="shared"&&page&&
      <TargetPrivateStructureCreate key={scope} kind="project" language={language}
        onCommitted={()=>revalidate()}/>}
    {page&&(rows.length===0&&!page.hasMore
      ?<p>{kind==="project"?copy.projectsEmpty:copy.notesEmpty}</p>
      :groups.map(group=><ul key={group.areaId} className="targetScopeGroup"
        data-area-kind={group.areaKind}
        aria-label={group.areaKind==="private"?copy.groupPersonal:copy.groupShared}>
        {group.items.map(entry=>{
          const circle=projectComplete&&kind==="project"&&(entry.item as {writable?:boolean}).writable===true
            ?completion.rowProps(entry.item.id,entry.item.title,
              (entry.item as {status?:"open"|"completed"}).status==="completed"?"completed":"open"):null;
          return <li key={entry.item.id} className="targetScopeRow" data-project-status={kind==="project"?(entry.item as {status?:string}).status:undefined}>
          {circle&&<ProjectCompleteControl {...circle}/>}
          {detail&&detailIdOk(entry.item.id)
            ?<button type="button" className="targetScopeRowButton"
                data-detail-row={detailRowKey(kind,entry.item.id)}
                aria-label={kind==="project"?rowCopy.rowOpenProject(entry.item.title):rowCopy.rowOpenNote(entry.item.title)}
                onClick={event=>openTargetDetail(kind==="project"
                  ?{kind:"project",id:entry.item.id,view:"Projects"}
                  :{kind:"note",id:entry.item.id,view:"Notes"},event.currentTarget)}>
                {entry.item.title}</button>
            :entry.item.title}
          {circle&&<ProjectCompleteFeedback {...circle}/>}
        </li>;})}
      </ul>))}
    {page&&page.hasMore&&state.kind==="ready"&&<button type="button" disabled={state.more||state.refreshing===true}
      onClick={()=>{statusRef.current?.focus();void more();}}>
      {state.more?copy.loadingMore:copy.loadMore}</button>}
    {projectComplete&&kind==="project"&&completion.overlay}
    {page&&<p className="targetScopeNote">{detail?copy.openDetailNote:kind==="note"?copy.notesTitleOnlyNote:copy.readOnlyNote}</p>}
  </section>;
}
