"use client";
/** #582: what Lumi remembers about the owner (Settings → Memory): correct, forget, answer proposals.
 * Renders nothing while the server does not offer it. New statements are added only in the chat. */
import {useCallback,useEffect,useRef,useState} from "react";
import {flushSync} from "react-dom";
import "./target-memory-settings.css";
import type {ConfirmRequest} from "./types";
import {changeMemory,readMemory,type MemoryCommand,type MemoryFailure,type MemoryItem,type MemoryPage,type MemoryRefusal}
  from "../../lib/target-memory-client";

const MAX_TEXT=300;
type State={kind:"loading"|"hidden"}|{kind:"error";reason:MemoryFailure}|{kind:"ready";page:MemoryPage};

export default function TargetMemorySettings({language="cs",askConfirm,onActive}:{
  language?:"cs"|"en";askConfirm:(request:ConfirmRequest)=>Promise<boolean>;onActive:(active:boolean)=>void;
}){
  const t=(cs:string,en:string)=>language==="cs"?cs:en;
  const [state,setState]=useState<State>({kind:"loading"});
  const [busy,setBusy]=useState(false);
  const busyRef=useRef(false);
  // `field` = shown at the edited text, where the owner is looking; otherwise at the edge of the screen.
  const [notice,setNotice]=useState<{text:string;bad:boolean;field?:boolean}|null>(null);
  const fieldRef=useRef<HTMLTextAreaElement|null>(null);
  const noticeRef=useRef<HTMLParagraphElement|null>(null);
  // `rebased` = the statement changed while it was being edited; its current wording is shown above the field.
  const [edit,setEdit]=useState<{number:number;recordedAt:number;text:string;rebased:boolean}|null>(null);
  useEffect(()=>{
    if(notice?.field&&fieldRef.current)fieldRef.current.focus();
    else if(notice)noticeRef.current?.focus({preventScroll:true});
    // It lies over the list, so a success leaves by itself. A problem stays until the next action.
    if(!notice||notice.bad)return;
    const timer=window.setTimeout(()=>setNotice(null),8000);
    return ()=>window.clearTimeout(timer);
  },[notice]);
  // Only the newest request may change the page.
  const sequence=useRef(0);
  const onActiveRef=useRef(onActive);
  onActiveRef.current=onActive;

  const show=useCallback((result:Awaited<ReturnType<typeof readMemory>>)=>{
    if(result.ok===true){setState({kind:"ready",page:result.page});onActiveRef.current(true);return;}
    if(result.reason==="disabled"){setState({kind:"hidden"});onActiveRef.current(false);return;}
    // An unread page never appears as a section: this server may not offer the memory at all.
    if(result.reason==="unauthorized")setEdit(null);
    setState({kind:"error",reason:result.reason});
  },[]);
  const load=useCallback(async(signal?:AbortSignal)=>{
    const mine=++sequence.current;
    let result=await readMemory(signal);
    for(const delay of [400,1200]){
      if(result.ok===true||result.reason!=="unavailable"||signal?.aborted||mine!==sequence.current)break;
      await new Promise<void>(resolve=>setTimeout(resolve,delay));
      if(signal?.aborted||mine!==sequence.current)return;
      result=await readMemory(signal);
    }
    if(signal?.aborted||mine!==sequence.current)return;
    show(result);
    return result;
  },[show]);

  useEffect(()=>{
    const controller=new AbortController();
    void load(controller.signal);
    const visible=()=>{if(document.visibilityState==="visible"&&!busyRef.current)void load(controller.signal);};
    // A page kept for the Back button must not hold the text.
    const leave=()=>{sequence.current++;flushSync(()=>{setEdit(null);setNotice(null);setState({kind:"loading"});});};
    const back=(event:PageTransitionEvent)=>{if(event.persisted)void load(controller.signal);};
    document.addEventListener("visibilitychange",visible);
    window.addEventListener("pagehide",leave);
    window.addEventListener("pageshow",back);
    return ()=>{
      controller.abort();
      document.removeEventListener("visibilitychange",visible);
      window.removeEventListener("pagehide",leave);
      window.removeEventListener("pageshow",back);
    };
  },[load]);

  const page=state.kind==="ready"?state.page:null;
  const refusals:Record<MemoryRefusal,string>={
    changed:t("Záznam se mezitím změnil. Vidíte aktuální stav.","This item changed meanwhile. You are looking at the current state."),
    full:t("Paměť je plná. Nejdřív něco smažte.","The memory is full. Forget something first."),
    duplicate:t("Totéž už si Lumi pamatuje v jiném záznamu.","Lumi already remembers this in another item."),
    secret:t("Tohle vypadá jako heslo nebo jiný tajný údaj. Patří do správce hesel.","This looks like a password or another secret. Keep it in a password manager."),
    other_person:t("Lumi si zatím pamatuje jen věci o vás a domácnosti, ne o blízkých.","Lumi remembers only things about you and the household for now, not about relatives."),
    too_long:t(`Vejde se nejvýš ${MAX_TEXT} znaků.`,`At most ${MAX_TEXT} characters fit.`),
    invalid:t("Napište prosím celou větu bez zvláštních znaků.","Please write a whole sentence without special characters."),
  };
  const failures:Record<Exclude<MemoryFailure,"disabled">,string>={
    unauthorized:t("Přihlášení vypršelo.","Your session ended."),
    limited:t("Příliš mnoho pokusů. Zkuste to za chvíli.","Too many attempts. Try again shortly."),
    unavailable:t("Paměť teď nejde načíst.","The memory cannot be loaded right now."),
  };
  const run=async(command:MemoryCommand,done:string)=>{
    if(busyRef.current)return;
    busyRef.current=true;setBusy(true);setNotice(null);
    const mine=++sequence.current;
    const result=await changeMemory(command);
    busyRef.current=false;setBusy(false);
    // The owner left the page meanwhile; it is read again on return.
    if(mine!==sequence.current)return;
    const say=(text:string,bad:boolean,field=false)=>setNotice({text,bad,field});
    if(result.ok===true){
      show(result);
      if(result.refused){
        const now=command.action==="edit"?result.page.statements.find(item=>item.number===command.number):undefined;
        say(refusals[result.refused],true,Boolean(now));
        if(command.action==="edit"&&now&&result.refused==="changed")
          setEdit({number:now.number,recordedAt:now.recordedAt,text:command.text,rebased:true});
        return;
      }
      if(command.action==="edit"||(command.action==="forget"&&command.number===edit?.number)||command.action==="forget_all")setEdit(null);
      say(done,false);
      return;
    }
    if(result.reason==="unavailable"){
      // The change may have been made although its answer was lost.
      say(t("Výsledek změny není potvrzený. Načítám aktuální stav.","The outcome is not confirmed. Loading the current state."),true);
      const actual=await load();
      if(actual?.ok!==true)return;
      if(command.action==="edit"&&actual.page.statements.some(item=>item.number===command.number&&item.text===command.text.replace(/\s+/g," ").trim()))setEdit(null);
      say(t("Spojení na chvíli vypadlo. Teď vidíte skutečný aktuální stav.","The connection dropped for a moment. You are now looking at the actual current state."),false);
      return;
    }
    if(result.reason==="limited"){say(failures.limited,true);return;}
    show(result);
  };
  const date=(at:number)=>new Date(at).toLocaleDateString(language==="cs"?"cs-CZ":"en-GB",{timeZone:"Europe/Prague"});
  const startEdit=async({number,recordedAt,text}:MemoryItem)=>{
    const before=page?.statements.find(item=>item.number===edit?.number);
    if(edit&&edit.text!==before?.text&&!(await askConfirm({title:t("Zahodit rozepsanou opravu?","Discard the unsaved correction?"),
      message:edit.text,confirmLabel:t("Zahodit","Discard"),danger:true})))return;
    setNotice(null);setEdit({number,recordedAt,text,rebased:false});
  };
  const cancelEdit=(number:number)=>{
    flushSync(()=>{setNotice(null);setEdit(null);});
    document.getElementById("memory-edit-"+number)?.focus();
  };
  const forget=async({number,recordedAt,text}:MemoryItem)=>{
    if(await askConfirm({title:t("Zapomenout?","Forget this?"),message:`${number}. ${text}`,confirmLabel:t("Zapomenout","Forget"),danger:true}))
      await run({action:"forget",number,recordedAt},t("Zapomenuto.","Forgotten."));
  };
  const forgetAll=async()=>{
    if(await askConfirm({title:t("Zapomenout všechno?","Forget everything?"),
      message:t("Lumi zapomene všechny záznamy i čekající návrhy. Nejde to vrátit.","Lumi forgets every item and every waiting suggestion. This cannot be undone."),
      confirmLabel:t("Zapomenout všechno","Forget everything"),danger:true}))
      await run({action:"forget_all"},t("Paměť je prázdná.","The memory is empty."));
  };

  if(state.kind==="hidden")return null;
  const orphan=edit&&page&&!page.statements.some(item=>item.number===edit.number)?edit:null;
  return <div className="targetMemory" data-testid="target-memory" aria-busy={busy||state.kind==="loading"}>
    <h2>{t("Co si Lumi pamatuje","What Lumi remembers")}</h2>
    {state.kind==="loading"&&<p role="status">{t("Načítám paměť…","Loading the memory…")}</p>}
    {state.kind==="error"&&<><p role="alert">{failures[state.reason as Exclude<MemoryFailure,"disabled">]}</p>
      <button type="button" onClick={()=>{setState({kind:"loading"});void load();}}>{t("Zkusit znovu","Try again")}</button></>}
    {page&&<>
      <p>{t("Nový záznam přidáte zprávou v chatu, například „Zapamatuj si, že ráno piju čaj.“","Add an item with a chat message, in Czech for now, for example “Zapamatuj si, že ráno piju čaj.”")}</p>
      {!page.exported&&<p role="alert">{t("Prohlížeč paměti zatím ukazuje starší stav. Lumi to zkouší znovu každou minutu.",
        "The memory viewer still shows an older state. Lumi tries again every minute.")}</p>}
      {page.proposals.length>0&&<div className="targetMemoryGroup" role="group" aria-label={t("Návrhy k potvrzení","Suggestions to confirm")}>
        <h3>{t("Návrhy k potvrzení","Suggestions to confirm")}</h3>
        <ul>{page.proposals.map(item=><li key={item.number}>
          <p>{item.text}</p>
          <div className="targetMemoryActions">
            <button type="button" disabled={busy} aria-label={t(`Zapamatovat ${item.number}`,`Remember ${item.number}`)}
              onClick={()=>void run({action:"confirm",number:item.number,recordedAt:item.recordedAt},t("Zapamatováno.","Remembered."))}>{t("Zapamatovat","Remember")}</button>
            <button type="button" disabled={busy} aria-label={t(`Neukládat ${item.number}`,`Dismiss ${item.number}`)}
              onClick={()=>void run({action:"reject",number:item.number,recordedAt:item.recordedAt},t("Návrh je zahozený.","Suggestion dismissed."))}>{t("Neukládat","Dismiss")}</button>
          </div></li>)}</ul>
      </div>}
      {orphan&&<div className="targetMemoryActions"><p>{t(`Záznam ${orphan.number} už neexistuje. Váš rozepsaný text: `,`Item ${orphan.number} no longer exists. Your unsaved text: `)}{orphan.text}</p>
        <button type="button" onClick={()=>{setNotice(null);setEdit(null);}}>{t("Zahodit text","Discard the text")}</button></div>}
      {page.statements.length===0?<p>{t("Lumi si zatím nic nepamatuje.","Lumi does not remember anything yet.")}</p>
        :<ul aria-label={t("Záznamy","Items")}>{page.statements.map(item=><li key={item.number}>
          {edit?.number===item.number?<form onSubmit={event=>{event.preventDefault();
              void run({action:"edit",number:edit.number,recordedAt:edit.recordedAt,text:edit.text},t("Opraveno.","Corrected."));}}>
            {edit.rebased&&<p>{t("Teď uloženo: ","Stored now: ")}{item.text}</p>}
            <label>{t(`Znění záznamu ${item.number}`,`Wording of item ${item.number}`)}
              <textarea ref={fieldRef} autoFocus rows={3} aria-invalid={notice?.field||undefined} aria-describedby={notice?.field?"memory-edit-problem":undefined} maxLength={MAX_TEXT} value={edit.text} onChange={event=>setEdit({...edit,text:event.target.value})}/></label>
            {notice?.field&&<p id="memory-edit-problem" className="targetMemoryProblem" role="alert">{notice.text}</p>}
            <div className="targetMemoryActions">
              <button type="submit" disabled={busy||!edit.text.trim()||edit.text.trim()===item.text}>{t("Uložit","Save")}</button>
              <button type="button" disabled={busy} onClick={()=>cancelEdit(item.number)}>{t("Zrušit","Cancel")}</button>
            </div>
          </form>:<>
            <p>{item.text}</p>
            <small>{t("Číslo","Number")} {item.number} · {date(item.recordedAt)}</small>
            <div className="targetMemoryActions">
              <button type="button" id={"memory-edit-"+item.number} disabled={busy} aria-label={t(`Opravit ${item.number}`,`Correct ${item.number}`)}
                onClick={()=>void startEdit(item)}>{t("Opravit","Correct")}</button>
              <button type="button" disabled={busy} aria-label={t(`Zapomenout ${item.number}`,`Forget ${item.number}`)}
                onClick={()=>void forget(item)}>{t("Zapomenout","Forget")}</button>
            </div></>}
        </li>)}</ul>}
      {page.proposing!==null&&<label className="targetMemoryToggle"><input type="checkbox" checked={page.proposing} disabled={busy}
        onChange={event=>void run({action:"proposals",on:event.target.checked},t("Uloženo.","Saved."))}/>
        {t("Lumi mi smí navrhnout, co si zapamatovat","Lumi may suggest what to remember")}</label>}
      <p>{t("Zapomenutý text zůstává ve starších zálohách, dokud nevyprší. Po obnovení takové zálohy se vrátí.","Forgotten text stays in older backups until they expire. Restoring such a backup brings it back.")}</p>
      {page.statements.length+page.proposals.length>0&&<button type="button" className="targetMemoryDanger" disabled={busy}
        onClick={()=>void forgetAll()}>{t("Zapomenout všechno","Forget everything")}</button>}
    </>}
    {notice&&!(notice.field&&page?.statements.some(item=>item.number===edit?.number))&&
      <p ref={noticeRef} className="targetMemoryNotice" tabIndex={-1} role={notice.bad?"alert":"status"}>{notice.text}</p>}
  </div>;
}
