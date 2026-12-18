/** #549: ephemeral target-only conversation. No persistence or legacy AI calls.
 * Request ownership is checked after every await; conceal/disposal also aborts
 * the transport and invalidates replies even if a fetch ignores cancellation. */
export type TargetChatMessage={role:"user"|"assistant";content:string};
export type TargetChatError="private_model_unavailable"|"model_unavailable"|"offline"|"signed_out"|"request_failed";
type Snapshot={messages:readonly TargetChatMessage[];text:string;busy:boolean;error:TargetChatError|null;suspended:boolean};
export const EMPTY_TARGET_CHAT:Snapshot=Object.freeze({messages:[],text:"",busy:false,error:null,suspended:false});
const maxText=2000;
function clipped(text:string):string{
  const result=text.slice(0,maxText);
  return /[\uD800-\uDBFF]$/.test(result)?result.slice(0,-1):result;
}
function boundedHistory(messages:readonly TargetChatMessage[]):string{
  const history=messages.slice(-10).map(m=>({role:m.role,content:clipped(m.content)}));
  let body=JSON.stringify({messages:history});
  while(new TextEncoder().encode(body).length>16*1024&&history.length>1){
    history.shift();body=JSON.stringify({messages:history});
  }
  return body;
}

export function createTargetChat(options:{
  current:()=>boolean;
  onRefusal:(code:string)=>void;
  fetch?:typeof fetch;
  timeoutMs?:number;
}){
  let state=EMPTY_TARGET_CHAT;
  let disposed=false;
  let controller:AbortController|null=null;
  let timer:ReturnType<typeof setTimeout>|null=null;
  const listeners=new Set<()=>void>();
  const emit=(next:Snapshot)=>{state=next;for(const listener of listeners)listener();};
  const stop=()=>{
    if(timer!==null)clearTimeout(timer);
    timer=null;
    const active=controller;
    controller=null;active?.abort();
  };
  const clear=(suspended=false,error:TargetChatError|null=null)=>{
    stop();emit({...EMPTY_TARGET_CHAT,suspended,error});
  };
  function cancel(){
    if(!controller)return;
    stop();emit({...state,busy:false,error:null});
  }
  async function send(override?:string){
    const text=clipped((override??state.text).trim());
    if(disposed||state.suspended||state.busy||!text||!options.current())return;
    const messages:TargetChatMessage[]=[...state.messages,{role:"user",content:text}];
    const own=new AbortController();
    controller=own;
    emit({...state,messages,text:"",busy:true,error:null});
    const live=()=>!disposed&&controller===own&&!own.signal.aborted&&options.current();
    const finish=(error:TargetChatError|null,reply?:string)=>{
      if(!live())return;
      stop();
      emit({...state,busy:false,error,messages:reply===undefined?messages:
        [...messages,{role:"assistant",content:reply}]});
    };
    timer=setTimeout(()=>finish("model_unavailable"),options.timeoutMs??100000);
    try{
      const response=await (options.fetch??fetch)("/api/target-staging/assistant",{
        method:"POST",headers:{"content-type":"application/json"},
        cache:"no-store",credentials:"same-origin",redirect:"error",signal:own.signal,
        body:boundedHistory(messages),
      });
      if(!live())return;
      const body=await response.json().catch(()=>null);
      if(!live())return;
      if(response.status===401){
        clear(false,"signed_out");
        options.onRefusal(typeof body?.code==="string"?body.code:"unauthorized");
        return;
      }
      if(!response.ok){
        finish(body?.error==="private_model_unavailable"?"private_model_unavailable":
          body?.error==="model_unavailable"?"model_unavailable":"request_failed");
        return;
      }
      if(typeof body?.message!=="string"||!body.message.trim()||
        new TextEncoder().encode(body.message).length>8192){
        finish("request_failed");return;
      }
      finish(null,body.message);
    }catch(error){
      if(live())finish(error instanceof TypeError?"offline":"request_failed");
    }
  }
  return {
    snapshot:()=>state,
    subscribe(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};},
    setText(text:string){if(!disposed&&!state.suspended&&!state.busy)emit({...state,text:clipped(text)});},
    send,cancel,
    suspend(){if(!disposed)clear(true);},
    resume(){if(!disposed)clear(false);},
    dispose(){disposed=true;clear(true);},
    clear(){if(!disposed)clear(state.suspended);},
  };
}
