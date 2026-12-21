"use client";
import {useEffect,useSyncExternalStore} from "react";
import type {LumiApp} from "../use-lumi-app";
import {useTargetRuntime,useTargetSession} from "../target-data-provider";
import {createTargetChat,EMPTY_TARGET_CHAT,type TargetChatError} from "../../../lib/target-assistant-client";

const noSubscription=()=>()=>{};
const empty=()=>EMPTY_TARGET_CHAT;
const noOutcome=()=>null;
const errorCopy:Record<TargetChatError,string>={
  private_model_unavailable:"targetAssistantPrivateUnavailable",
  model_unavailable:"targetAssistantModelUnavailable",
  offline:"assistantOffline",
  signed_out:"targetAssistantSignedOut",
  request_failed:"assistantRequestFailed",
};

export function TargetAssistantPanel({app,enabled}:{app:LumiApp;enabled:boolean}){
  // A closed panel must not register a runtime session, subscribe to ticks,
  // retain a transcript or continue an assistant request.
  if(!app.assistantOpen)return null;
  if(enabled)return <TargetChat app={app}/>;
  return <div className="assistantPanel">
    <div className="assistantHead"><b>{app.tr("assistant")}</b>
      <button aria-label={app.tr("close")} onClick={()=>app.setAssistantOpen(false)}>×</button></div>
    <p className="assistantContext" role="status">{app.tr("targetAssistantDisabled")}</p>
  </div>;
}

function TargetChat({app}:{app:LumiApp}){
  const runtime=useTargetRuntime();
  const outcome=useSyncExternalStore(runtime?.subscribeOutcome??noSubscription,
    runtime?.lastOutcome??noOutcome,noOutcome);
  const session=useTargetSession(contextVersion=>{
    const generation=contextVersion();
    return createTargetChat({
      generation,
      current:()=>runtime?.known()===true&&contextVersion()===generation&&runtime.lastOutcome()==="ok"&&
        document.visibilityState==="visible"&&navigator.onLine!==false,
      onRefusal:code=>{void runtime?.reportRefusal(code);},
    });
  },[app.authState]);
  // Refusals and conceal are also enforced inside the runtime before any late reply.
  useEffect(()=>{
    if(outcome!=="ok")session?.clear();
  },[session,outcome]);
  useEffect(()=>runtime?.subscribeTick(()=>{void session?.revalidate();}),[runtime,session]);
  const state=useSyncExternalStore(session?.subscribe??noSubscription,session?.snapshot??empty,empty);
  const {tr}=app;
  const ready=Boolean(session&&runtime?.known()&&outcome==="ok"&&!state.suspended&&!state.checking&&app.authState==="ready");
  const error=state.error?tr(errorCopy[state.error]):
    outcome==="signed_out"||app.authState==="required"?tr("targetAssistantSignedOut"):
    outcome==="unavailable"||app.offlineView||state.suspended?tr("assistantOffline"):
    outcome==="feature_off"?tr("targetAssistantDisabled"):"";
  return <div className="assistantPanel" data-testid="target-assistant">
    <div className="assistantHead">
      <b>{tr("assistant")}</b>
      <button aria-label={tr("close")} onClick={()=>app.setAssistantOpen(false)}>×</button>
    </div>
    <div className="assistantContext">{tr("targetAssistantContext")}</div>
    <div className="assistantMessages" aria-live="polite">
      {!state.messages.length&&<div className="assistantWelcome">
        <p>{tr("targetAssistantWelcome")}</p>
        <button type="button" disabled={!ready||state.busy}
          onClick={()=>void session?.send(tr("targetAssistantBriefPrompt"))}>{tr("todayBrief")}</button>
      </div>}
      {!state.checking&&state.messages.map((m,i)=><div className={"assistantTurn "+m.role} key={i}>
        <div className={"msg "+m.role}>{m.content}</div>
      </div>)}
      {(state.busy||state.checking)&&<p className="assistantThinking" role="status">{tr("working")}</p>}
      {error&&<p role="status">{error}</p>}
    </div>
    <form className="assistantComposer" onSubmit={event=>{event.preventDefault();void session?.send();}}>
      <input value={state.text} maxLength={2000} aria-label={tr("askAi")}
        onChange={event=>session?.setText(event.target.value)} placeholder={tr("askAi")+"…"}
        disabled={!ready||state.busy}/>
      {state.busy?<button type="button" onClick={()=>session?.cancel()}>{tr("cancel")}</button>:
        <button type="submit" disabled={!ready||!state.text.trim()}>{tr("send")}</button>}
    </form>
  </div>;
}
