"use client";
/** E-1: private task candidates only. Mounted inside the verified Home reader;
 * no local persistence, no legacy fallback, no project inference. */
import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import {useTargetWake,useTargetTick} from "./use-target-revalidation";
import {wakeRetryDelay} from "../../lib/target-wake";
import {useTargetRuntime} from "./target-data-provider";
import {openTargetDetail} from "./target-detail-state";
import {targetAppFetch} from "../../lib/target-app-fetch";
import {subscribeTargetChange} from "../../lib/target-data-invalidation";
import {detailIdOk} from "../../lib/target-detail-route";
import {readHomeAttention,readMoreHomeAttention,changeHomeAttention,undoHomeAttention,HOME_ATTENTION_LIMIT,type HomeAttentionUndo}
  from "../../lib/target-home-attention-actions";
import type {AttentionPage,AttentionItem} from "../../lib/target-staging-attention-client";
import {TargetWhenAction} from "./target-row-actions";
import {TaskQuickSquare,useTaskQuick} from "./target-task-quick-actions";
import {readWithTransientRetry} from "../../lib/target-scope-read-retry";
import {prepareMyPlanWhen,dispatchMyPlanWhen} from "../../lib/target-staging-my-plan-when-client";
import {localMyPlanDate} from "../../lib/target-staging-my-plan-client";
import {prepareConfirmedWhenUndo,type ConfirmedWhen} from "../../lib/target-staging-my-plan-when-undo";
import {whenCopy,shortDay} from "../../lib/target-when-popover-copy";
import {deferCalendarFromFeed,type DeferCalendarFeed} from "../../lib/target-defer-calendar";
import {tomorrowMorning,validSnoozeTime} from "../../lib/target-attention-snooze-time";
import {createAttentionSnapshotFence,deferAttentionReadForInteraction,shouldDeferAttentionRefresh} from "../../lib/target-attention-read-interaction";
import type {WhenChoice} from "./target-when-popover";
import "./target-home-attention.css";

type Language="cs"|"en";
type State={kind:"loading"}|{kind:"error"}|{kind:"ready";page:AttentionPage};
type DisplayUndo={witness:HomeAttentionUndo;title:string;action:"snooze"|"dismiss"};
const DAY=86_400_000;
function localMinute(ms:number):string{
  const d=new Date(ms),pad=(n:number)=>String(n).padStart(2,"0");
  return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate())+
    "T"+pad(d.getHours())+":"+pad(d.getMinutes());
}
const labels={
  cs:{heading:"Vyžaduje pozornost",why:"Proč?",snooze:"Odložit",dismiss:"Skrýt",
    undo:"Zpět",more:"Další upozornění",less:"Méně upozornění",retry:"Zkusit znovu",
    error:"Upozornění nelze bezpečně načíst.",conflict:"Změnu se nepodařilo bezpečně potvrdit. Zkontrolujte aktuální stav.",
    uncertain:"Výsledek změny není potvrzen. Zkontrolujte aktuální stav.",
    unavailable:"Nepodařilo se spojit, zkuste to znovu.",undoSnooze:"Zpět: odložení úkolu ",undoDismiss:"Zpět: skrytí úkolu ",tomorrow:"Zítra 8:00",
    changed:"Upozornění bylo upraveno.",restored:"Upozornění bylo obnoveno.",
    day:"Za 24 hodin",week:"Za týden",custom:"Vlastní čas (čas zařízení)",confirm:"Potvrdit",
    cancel:"Zrušit",invalid:"Zvolte budoucí čas, nejvýše 30 dní od nynějška.",
    overdue:"Po termínu",soon:"Blíží se termín",passed:"Propadlé Kdy",sourceDue:"Zdroj: termín úkolu",
    sourceWhen:"Zdroj: osobní plán (Kdy)",evaluated:"Vyhodnoceno",loading:"Načítám upozornění…",open:"Otevřít úkol"},
  en:{heading:"Needs attention",why:"Why?",snooze:"Snooze",dismiss:"Dismiss",undo:"Undo",
    more:"More attention items",less:"Fewer attention items",retry:"Retry",
    error:"Attention items could not be loaded safely.",conflict:"The change could not be confirmed safely. Check the current state.",
    uncertain:"The outcome is unconfirmed. Check the current state.",
    unavailable:"Could not connect. Try again.",undoSnooze:"Undo snoozing task ",undoDismiss:"Undo dismissing task ",tomorrow:"Tomorrow at 8:00",
    changed:"Attention item updated.",restored:"Attention item restored.",
    day:"In 24 hours",week:"In a week",custom:"Custom time (device time)",confirm:"Confirm",
    cancel:"Cancel",invalid:"Choose a future time within 30 days.",
    overdue:"Overdue",soon:"Due soon",passed:"Planned day passed",sourceDue:"Source: task deadline",
    sourceWhen:"Source: personal plan (When)",evaluated:"Evaluated",loading:"Loading attention items…",open:"Open task"},
} as const;

export function TargetHomeAttention({language,openable,onRefusal,generation,whenWrite=false,planningRead=false,calendarFeed}:{
  language:Language;openable:boolean;onRefusal:()=>void;generation:string;
  /** v28: "Odložit" opens the When popover and moves the personal day (When write gate). */
  whenWrite?:boolean;planningRead?:boolean;calendarFeed?:DeferCalendarFeed;
}){
  const t=labels[language],runtime=useTargetRuntime();
  // #532: one-tap completion square with guarded Undo (shared Home controller); Odložit (D4) stays.
  const quick=useTaskQuick();
  const quickPopover=quick?.popover;
  const [state,setState]=useState<State>({kind:"loading"});
  const [hidden,setHidden]=useState(false);
  const [refresh,setRefresh]=useState(0);
  const [expanded,setExpanded]=useState(false);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  // Feedback is transient; an empty attention section must disappear even
  // after the final mutation. Undo has its own independent lifetime.
  useEffect(()=>{
    if(!notice)return;
    const timer=window.setTimeout(()=>setNotice(""),8_000);
    return ()=>window.clearTimeout(timer);
  },[notice]);
  const [undo,setUndo]=useState<DisplayUndo|null>(null);
  const [picker,setPicker]=useState<string|null>(null);
  const [custom,setCustom]=useState("");
  const whenPopoverKey=useRef<string|null>(null);
  useEffect(()=>()=>{
    if(whenPopoverKey.current)quickPopover?.("attention:"+whenPopoverKey.current,false);
  },[quickPopover]);
  const [whenUndo,setWhenUndo]=useState<{original:ConfirmedWhen;title:string}|null>(null);
  const wc=whenCopy(language);
  // Stable identity: the open When popover refetches its load whenever this object changes.
  const calendarDay=localMyPlanDate();
  const calendar=useMemo(()=>deferCalendarFromFeed(calendarFeed,calendarDay),[calendarFeed,calendarDay]);
  const heading=useRef<HTMLHeadingElement>(null);
  const sectionRef=useRef<HTMLElement>(null),feedbackRef=useRef<HTMLParagraphElement>(null);
  const undoRef=useRef<HTMLButtonElement>(null),retryRef=useRef<HTMLButtonElement>(null);
  const focusedBeforeSwap=useRef<Element|null>(null);
  const actionRef=useRef<AbortController|null>(null);
  const readRef=useRef<AbortController|null>(null);
  const moreRef=useRef<AbortController|null>(null);
  const snapshotFence=useRef(createAttentionSnapshotFence());
  const focusPending=useRef(false);
  const refreshPending=useRef(false);
  const pickerRef=useRef<string|null>(null);
  const aclRead=useRef(false);
  const displayed=useRef({state,expanded});
  displayed.current={state,expanded};
  // A refresh counter is not a loading-state transition. Keep the verified
  // snapshot and keyed DOM until the fresh read completes.
  const reload=useCallback((forceAcl=false)=>{
    const interacting=actionRef.current!==null||pickerRef.current!==null;
    if(shouldDeferAttentionRefresh(forceAcl,interacting)){refreshPending.current=true;return;}
    if(!forceAcl&&aclRead.current&&readRef.current){refreshPending.current=true;return;}
    // A verified tick has a security read even under an editor. The usual
    // post-interaction refresh is still coalesced until the editor/action ends.
    if(forceAcl&&interacting)refreshPending.current=true;
    snapshotFence.current.invalidate();
    moreRef.current?.abort();
    readRef.current?.abort();
    setRefresh(n=>n+1);
  },[]);
  const closePicker=useCallback(()=>{
    pickerRef.current=null;setPicker(null);setCustom("");
    if(refreshPending.current&&!actionRef.current){
      refreshPending.current=false;reload();
    }
  },[reload]);
  const openPicker=(key:string)=>{
    if(pickerRef.current===key){closePicker();return;}
    pickerRef.current=key;setPicker(key);setCustom("");
    if(deferAttentionReadForInteraction(readRef.current,aclRead.current))refreshPending.current=true;
  };
  const live=()=>Boolean(runtime?.known()&&runtime.generation()===generation&&
    document.visibilityState!=="hidden"&&navigator.onLine);
  const conceal=()=>{
    snapshotFence.current.invalidate();moreRef.current?.abort();moreRef.current=null;
    readRef.current?.abort();actionRef.current?.abort();actionRef.current=null;
    refreshPending.current=false;aclRead.current=false;focusPending.current=false;focusedBeforeSwap.current=null;pickerRef.current=null;
    setHidden(true);setState({kind:"loading"});setUndo(null);setNotice("");
    setBusy(false);setPicker(null);setExpanded(false);setCustom("");
    quick?.conceal();
  };
  const {markHidden}=useTargetWake({
    hide:conceal,signedOut:conceal,
    ready(result){if(result==="unavailable"){conceal();markHidden();return;}
      setHidden(false);reload();},
  });
  // Routine data invalidation never cancels a write or discards its
  // confirmed Undo. Defer until the editor or command/receipt settles.
  const revalidate=useCallback(()=>{
    if(actionRef.current||pickerRef.current!==null){
      // Keep ordinary invalidations separate from the mandatory ACL tick.
      // Preserve the editor and coalesce a fresh read when it settles.
      refreshPending.current=true;return;
    }
    reload();
  },[reload]);
  const aclTick=useCallback(()=>{aclRead.current=true;reload(true);},[reload]);
  useTargetTick(aclTick);
  useEffect(()=>subscribeTargetChange(revalidate),[revalidate]);
  // Test-build-only entry to the same ordinary invalidation path. No IDs,
  // data, writes, session verification or authorization bypass are exposed.
  useEffect(()=>{
    if(process.env.NEXT_PUBLIC_LUMI_E2E_ATTENTION_INVALIDATION!=="1")return;
    const invalidate=(event:Event)=>{event.preventDefault();revalidate();};
    window.addEventListener("lumi:e2e:attention-invalidate",invalidate);
    return ()=>window.removeEventListener("lumi:e2e:attention-invalidate",invalidate);
  },[revalidate]);
  useEffect(()=>{
    if(hidden)return;
    if(document.visibilityState==="hidden"||!navigator.onLine){markHidden();conceal();return;}
    const acl=aclRead.current;
    if(!acl&&(actionRef.current||pickerRef.current!==null)){refreshPending.current=true;return;}
    const controller=new AbortController();
    readRef.current=controller;
    const before=displayed.current;
    const count=before.expanded&&before.state.kind==="ready"?before.state.page.items.length:HOME_ATTENTION_LIMIT;
    const fail=(unauthorized=false)=>{
      if(controller.signal.aborted)return;
      if(acl)aclRead.current=false;
      snapshotFence.current.invalidate();moreRef.current?.abort();
      const active=document.activeElement;
      if(active&&sectionRef.current?.contains(active))focusedBeforeSwap.current=active;
      pickerRef.current=null;setPicker(null);setCustom("");setExpanded(false);
      {quick?.conceal();setState({kind:"error"});}setUndo(null);
      if(unauthorized)onRefusal();
    };
    void (async()=>{
      // #534B: a re-read of the SAME ready view (the cards stay on screen) gets the bounded transient
      // retry of the lists (one short retry for a 409 "stale", a back-off for 503): a stale answer that
      // merely raced the user's own write must not conceal the shared quick-action state (the list
      // completion's lingering check, focus and Undo). A refusal or a repeated failure still fails closed.
      let result=before.state.kind==="ready"
        ?(await readWithTransientRetry(async()=>{
          const read=await readHomeAttention(controller.signal,targetAppFetch,language);
          return read.status==="ok"?{ok:true as const,read}:{ok:false as const,reason:read.status,read};
        },{alive:()=>!controller.signal.aborted&&live()})).read
        :await readHomeAttention(controller.signal,targetAppFetch,language);
      // A fresh mount or a concealed wake can briefly encounter a busy
      // read child. Keep content concealed and re-verify the session before
      // each bounded retry. Never retry a refusal or a mutation.
      for(let attempt=0;before.state.kind==="loading"&&result.status==="unavailable";attempt++){
        const delay=wakeRetryDelay(result.status,attempt);
        if(delay===null||controller.signal.aborted||!live())break;
        await new Promise<void>(resolve=>{
          const finish=()=>{clearTimeout(timer);controller.signal.removeEventListener("abort",finish);resolve();};
          const timer=setTimeout(finish,delay);
          controller.signal.addEventListener("abort",finish,{once:true});
          if(controller.signal.aborted)finish();
        });
        if(controller.signal.aborted||!live()||!runtime)break;
        const verified=await runtime.refresh();
        // A signed-out session is a refusal, not a transient failure.
        if(verified==="signed_out"){result={status:"unauthorized"};break;}
        if(verified!=="ok"||controller.signal.aborted||!live())break;
        result=await readHomeAttention(controller.signal,targetAppFetch,language);
      }
      // Rebuild the expanded extent from one fresh pinned cursor chain;
      // never combine new first-page data with a stale appended page.
      while(!controller.signal.aborted&&result.status==="ok"&&
        result.page.hasMore&&result.page.items.length<count){
        result=await readMoreHomeAttention(result.page,controller.signal);
      }
      if(controller.signal.aborted)return;
      if(result.status!=="ok"){fail(result.status==="unauthorized");return;}
      snapshotFence.current.invalidate();moreRef.current?.abort();
      const page=result.page,active=document.activeElement;
      if(acl){
        aclRead.current=false;
        if(pickerRef.current!==null&&!page.items.some(item=>item.attentionKey===pickerRef.current)){
          // When is rendered in a portal outside sectionRef. Capture its
          // focused control before removing the owning row, so the existing
          // post-swap focus recovery moves to the section, not document.body.
          if(whenPopoverKey.current===pickerRef.current&&active?.closest('[data-testid="target-when-popover"]'))
            focusedBeforeSwap.current=active;
          if(whenPopoverKey.current)quickPopover?.("attention:"+whenPopoverKey.current,false);
          whenPopoverKey.current=null;pickerRef.current=null;setPicker(null);setCustom("");
        }
      }
      if(active&&sectionRef.current?.contains(active))focusedBeforeSwap.current=active;
      setState({kind:"ready",page});
      setUndo(old=>old&&old.witness.expectedHideEpoch!==page.attentionEpoch?null:old);
    })().catch(()=>fail()).finally(()=>{
      if(readRef.current===controller){
        readRef.current=null;
        if(refreshPending.current&&!actionRef.current&&pickerRef.current===null){
          refreshPending.current=false;reload();
        }
      }
    });
    return ()=>{controller.abort();if(readRef.current===controller)readRef.current=null;};
  },[refresh,generation,hidden,markHidden,onRefusal,language]);
  useEffect(()=>()=>{snapshotFence.current.invalidate();moreRef.current?.abort();readRef.current?.abort();actionRef.current?.abort();},[]);
  useEffect(()=>{
    if(state.kind==="loading")return;
    const previous=focusedBeforeSwap.current;focusedBeforeSwap.current=null;
    const active=document.activeElement;
    const lost=previous!==null&&active===document.body;
    // A keyed row can move without being destroyed; browsers may still
    // blur the moved node. Restore that exact element, not its heading.
    if(!focusPending.current&&lost&&previous instanceof HTMLElement&&previous.isConnected){
      previous.focus();return;
    }
    if(focusPending.current||lost){
      focusPending.current=false;
      // Do not steal focus from an unrelated control reached meanwhile.
      if(lost||active===document.body||sectionRef.current?.contains(active)){
        const empty=state.kind==="ready"&&!state.page.items.length;
        (empty&&undoRef.current?undoRef.current:heading.current||retryRef.current||feedbackRef.current)?.focus();
      }
    }
  },[state]);
  const start=()=>{
    if(actionRef.current||moreRef.current||!live()||hidden)return null;
    const controller=new AbortController();
    if(deferAttentionReadForInteraction(readRef.current,aclRead.current))refreshPending.current=true;
    actionRef.current=controller;setBusy(true);setNotice("");
    return controller;
  };
  const finish=(controller:AbortController)=>{
    if(actionRef.current===controller){actionRef.current=null;setBusy(false);
      if(refreshPending.current&&pickerRef.current===null){refreshPending.current=false;reload();}
    }
  };
  async function more(){
    if(state.kind!=="ready"||actionRef.current||moreRef.current||aclRead.current||!live()||hidden)return;
    const controller=new AbortController();
    const epoch=snapshotFence.current.capture();
    moreRef.current=controller;setBusy(true);setNotice("");
    try{
      const result=await readMoreHomeAttention(state.page,controller.signal);
      if(controller.signal.aborted||!snapshotFence.current.isCurrent(epoch)||!live())return;
      if(result.status==="ok"){setState({kind:"ready",page:result.page});setExpanded(true);}
      else{setUndo(null);{quick?.conceal();setState({kind:"error"});}setExpanded(false);
        if(result.status==="unauthorized")onRefusal();}
    }catch{if(!controller.signal.aborted&&snapshotFence.current.isCurrent(epoch)){{quick?.conceal();setState({kind:"error"});}setUndo(null);setExpanded(false);}}
    finally{if(moreRef.current===controller){moreRef.current=null;setBusy(false);}}
  }
  async function hide(item:AttentionItem,action:"snooze"|"dismiss",until:number|null){
    if(state.kind!=="ready")return;
    if(action==="snooze"&&!validSnoozeTime(until,Date.now())){
      setNotice(t.invalid);return;
    }
    const controller=start();if(!controller)return;
    setUndo(null);
    try{
      let committed:HomeAttentionUndo|null=null;
      const result=await changeHomeAttention({item,attentionEpoch:state.page.attentionEpoch},
        action,until,controller.signal,targetAppFetch,command=>{committed=command;});
      if(controller.signal.aborted||!live())return;
      if(result.status==="ok"){
        // The write committed: drop the row now so its actions cannot be used
        // again on a stale epoch while the authoritative re-read is pending.
        setState(current=>current.kind!=="ready"?current:{kind:"ready",page:{...current.page,
          items:current.page.items.filter(x=>x.attentionKey!==item.attentionKey)}});
        setUndo(committed?{witness:committed,title:item.title,action}:null);setNotice(t.changed);}
      else{setNotice(result.status==="uncertain"?t.uncertain:result.status==="unavailable"?t.unavailable:t.conflict);
        if(result.status==="unauthorized")onRefusal();}
      closePicker();focusPending.current=true;refreshPending.current=true;
    }catch{if(!controller.signal.aborted){closePicker();setNotice(t.uncertain);refreshPending.current=true;}}
    finally{finish(controller);}
  }
  /** "Odložit" moves the personal day (When); the task deadline is never touched. */
  async function reschedule(item:AttentionItem,choice:WhenChoice){
    if(state.kind!=="ready")return;
    const controller=start();if(!controller)return;
    setUndo(null);setWhenUndo(null);
    try{
      const prepared=await prepareMyPlanWhen({taskId:item.taskId,areaId:item.areaId,
        whenOn:choice.kind==="day"?choice.whenOn:null,...(choice.kind==="someday"?{someday:true}:{}),
        expectedDueOn:item.dueOn,signal:controller.signal},targetAppFetch);
      if(controller.signal.aborted||!live())return;
      if(prepared.ok===false){
        setNotice(prepared.reason==="signed-out"?t.conflict:prepared.reason==="unavailable"||prepared.reason==="offline"?t.unavailable:t.conflict);
        if(prepared.reason==="signed-out")onRefusal();
        closePicker();refreshPending.current=true;return;
      }
      const result=await dispatchMyPlanWhen(prepared.command,targetAppFetch,controller.signal);
      if(controller.signal.aborted||!live())return;
      if(result.kind==="committed"){
        // The When moved. A planned-day alert no longer applies; a deadline alert stays.
        if(item.ruleId==="planned_date_passed")
          setState(current=>current.kind!=="ready"?current:{kind:"ready",page:{...current.page,
            items:current.page.items.filter(x=>x.attentionKey!==item.attentionKey)}});
        setWhenUndo({original:{command:prepared.command,previousWhenOn:prepared.previousWhenOn,
          previousSomeday:prepared.previousSomeday},title:item.title});
        setNotice(choice.kind==="day"?wc.saved(shortDay(choice.whenOn,language)):choice.kind==="someday"?wc.savedSomeday:wc.savedNone);
      }else setNotice(result.kind==="uncertain"?t.uncertain:t.conflict);
      closePicker();focusPending.current=true;refreshPending.current=true;
    }catch{if(!controller.signal.aborted){closePicker();setNotice(t.uncertain);refreshPending.current=true;}}
    finally{finish(controller);}
  }
  async function restoreWhen(){
    if(!whenUndo)return;
    const controller=start();if(!controller)return;
    const {original}=whenUndo;setWhenUndo(null);
    try{
      const ready=await prepareConfirmedWhenUndo(original,targetAppFetch,controller.signal);
      if(controller.signal.aborted||!live())return;
      if(ready.kind!=="ready"){setNotice(t.conflict);refreshPending.current=true;return;}
      const result=await dispatchMyPlanWhen(ready.command,targetAppFetch,controller.signal);
      if(controller.signal.aborted||!live())return;
      setNotice(result.kind==="committed"?t.restored:result.kind==="uncertain"?t.uncertain:t.conflict);
      focusPending.current=true;refreshPending.current=true;
    }catch{if(!controller.signal.aborted){setNotice(t.uncertain);refreshPending.current=true;}}
    finally{finish(controller);}
  }
  async function restore(){
    if(!undo)return;
    const controller=start();if(!controller)return;
    const original=undo.witness;setUndo(null);
    try{
      const result=await undoHomeAttention(original,controller.signal);
      if(controller.signal.aborted||!live())return;
      setNotice(result.status==="ok"?t.restored:result.status==="uncertain"?t.uncertain:result.status==="unavailable"?t.unavailable:t.conflict);
      if(result.status==="unauthorized")onRefusal();
      focusPending.current=true;refreshPending.current=true;
    }catch{if(!controller.signal.aborted){setNotice(t.uncertain);refreshPending.current=true;}}
    finally{finish(controller);}
  }
  if(hidden)return null;
  // Mount the live region before any mutation, independent of rows and
  // transient loading/error states. Empty feedback adds no Home padding.
  const feedback=<p ref={feedbackRef} className="targetHomeAttentionFeedback" role="status"
    aria-live="polite" aria-atomic="true" tabIndex={-1}>{notice}</p>;
  const panel=()=>{
  if(state.kind==="loading")return <p role="status" className="srOnly">{t.loading}</p>;
  if(state.kind==="error")return <section role="status"><p>{t.error}</p>
    <button ref={retryRef} type="button" onClick={()=>reload()}>{t.retry}</button></section>;
  const {page}=state;
  if(page.explanationLanguage!==language||!page.explanations)return <p role="status" className="srOnly">{t.loading}</p>;
  const visible=expanded?page.items:page.items.slice(0,HOME_ATTENTION_LIMIT);
  // A just completed card lingers briefly as a check beside its Undo (D1), even if the re-read dropped it.
  const items=quick?quick.rows(visible,"attention"):visible;
  if(!items.length&&!undo)return null;
  const explanations=new Map(page.explanations.map(x=>[x.attentionKey,x]));
  return <section ref={sectionRef} className="targetOverviewSection targetHomeAttention" data-testid="target-home-attention"
    aria-label={t.heading}>
    <h2 tabIndex={-1} ref={heading}>{t.heading}</h2>
    {undo&&<button ref={undoRef} type="button" disabled={busy||picker!==null}
      aria-label={(undo.action==="snooze"?t.undoSnooze:t.undoDismiss)+undo.title}
      onClick={()=>void restore()}>{t.undo}</button>}
    {whenUndo&&<button type="button" disabled={busy||picker!==null} data-testid="target-home-attention-when-undo"
      aria-label={t.undoSnooze+whenUndo.title} onClick={()=>void restoreWhen()}>{t.undo}</button>}
    <ul>{items.map(item=>{
      const explanation=explanations.get(item.attentionKey);
      const lingering=quick?.isLingering(item.taskId)===true;
      return <li className="targetOverviewRow" key={item.attentionKey}
        data-testid="target-home-attention-item" data-rule={item.ruleId} data-lingering={lingering?"true":undefined}>
        {quick&&quick.statusWrite
          ?<TaskQuickSquare quick={quick} task={item} group="attention"
            tone={item.ruleId==="deadline_overdue"?"danger":item.ruleId==="deadline_soon"?"warning":undefined}/>
          :<span className="stagingMyPlanSquare targetHomeAttentionMarker" aria-hidden="true"/>}
        <div className="targetOverviewRowBody">
          {openable&&detailIdOk(item.taskId)
            ?<button type="button" className="stagingMyPlanOpen" data-detail-row={"task:"+item.taskId}
              aria-label={t.open+" "+item.title}
              onClick={event=>openTargetDetail({kind:"task",id:item.taskId,view:"Home"},event.currentTarget)}>
                <strong>{item.title}</strong></button>
            :<strong>{item.title}</strong>}
          {explanation&&<p className="targetHomeAttentionReason">{explanation.reason}</p>}
          {explanation&&<details className="targetOverviewWhy"><summary>{t.why}</summary>
            <p>{explanation.why}</p>
          </details>}
          {!lingering&&<div className="targetHomeAttentionActions">
            {whenWrite
              ?<TargetWhenAction language={language} taskId={item.taskId} title={item.title} today={localMyPlanDate()}
                whenOn={item.whenOn} someday={false} dueOn={item.dueOn} planningRead={planningRead} calendar={calendar}
                busy={busy} label={t.snooze} testId="target-home-attention-snooze"
                deadlineStays={item.ruleId!=="planned_date_passed"}
                onOpenChange={open=>{quickPopover?.("attention:"+item.attentionKey,open);
                  if(open){whenPopoverKey.current=item.attentionKey;openPicker(item.attentionKey);}else if(pickerRef.current===item.attentionKey){whenPopoverKey.current=null;closePicker();}}}
                onChoose={choice=>void reschedule(item,choice)}/>
              :<button type="button" disabled={busy} aria-expanded={picker===item.attentionKey}
                onClick={()=>openPicker(item.attentionKey)}>{t.snooze}</button>}
            <button type="button" disabled={busy} onClick={()=>void hide(item,"dismiss",null)}>{t.dismiss}</button>
          </div>}
          {/* Without When writes this is the only snooze UI. Keep it until the owner decides otherwise. */}
          {picker===item.attentionKey&&!(whenWrite&&whenPopoverKey.current===item.attentionKey)&&<div className="targetHomeAttentionActions">
            <button type="button" disabled={busy} onClick={()=>void hide(item,"snooze",tomorrowMorning(Date.now()))}>{t.tomorrow}</button>
            <button type="button" disabled={busy} onClick={()=>void hide(item,"snooze",Date.now()+DAY)}>{t.day}</button>
            <button type="button" disabled={busy} onClick={()=>void hide(item,"snooze",Date.now()+7*DAY)}>{t.week}</button>
            <label>{t.custom}<input type="datetime-local" value={custom} disabled={busy}
              min={localMinute(Math.floor(Date.now()/60_000)*60_000+60_000)} max={localMinute(Date.now()+30*DAY)}
              onChange={event=>setCustom(event.target.value)}/></label>
            <button type="button" disabled={busy||!custom} onClick={()=>void hide(item,"snooze",new Date(custom).getTime())}>{t.confirm}</button>
            <button type="button" disabled={busy} onClick={event=>{const row=event.currentTarget.closest("li");closePicker();
              row?.querySelector<HTMLButtonElement>(whenWrite?"[data-testid=target-home-attention-snooze]":"button[aria-expanded]")?.focus();}}>{t.cancel}</button>
          </div>}
        </div>
      </li>;
    })}</ul>
    {page.hasMore&&<button type="button" disabled={busy||picker!==null} onClick={()=>void more()}>{t.more}</button>}
    {expanded&&<button type="button" disabled={busy||picker!==null} onClick={()=>{setExpanded(false);reload();}}>{t.less}</button>}
  </section>;
  };
  return <>{feedback}{panel()}</>;
}
