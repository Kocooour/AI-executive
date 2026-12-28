/** #549: ephemeral target-only conversation. No persistence or legacy AI calls.
 * Generation and the server-issued context MAC fence every replay. The
 * browser also checks the current cookie + MAC before displaying a reply. */
/** `notice` is the server's own sentence under an answer. It is shown and never sent back. */
export type TargetChatMessage={role:"user"|"assistant";content:string;notice?:string};
export type TargetChatError="private_model_unavailable"|"model_unavailable"|"offline"|"signed_out"|"context_changed"|"request_failed";
type Snapshot={messages:readonly TargetChatMessage[];text:string;busy:boolean;checking:boolean;error:TargetChatError|null;suspended:boolean};
export const EMPTY_TARGET_CHAT:Snapshot=Object.freeze({messages:[],text:"",busy:false,checking:false,error:null,suspended:false});
const maxText=2000;
const endpoint="/api/target-staging/assistant";
const generationHeader="x-lumi-assistant-generation",contextHeader="x-lumi-assistant-context",restartHeader="x-lumi-assistant-restart";
const witnessShape=/^[A-Za-z0-9_-]{43}$/;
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
  generation:string;
  current:()=>boolean;
  onRefusal:(code:string)=>void;
  fetch?:typeof fetch;
  timeoutMs?:number;
}){
  let state=EMPTY_TARGET_CHAT;
  let disposed=false;
  let witness:string|null=null;
  /** Earlier messages stay on screen but are not sent back (after a memory command). */
  let sendFrom=0;
  let controller:AbortController|null=null;
  let probe:AbortController|null=null;
  let timer:ReturnType<typeof setTimeout>|null=null;
  const listeners=new Set<()=>void>();
  const emit=(next:Snapshot)=>{state=next;for(const listener of listeners)listener();};
  const request=(init:RequestInit)=> (options.fetch??fetch)(endpoint,{
    ...init,cache:"no-store",credentials:"same-origin",redirect:"error",
  });
  const authHeaders=(token:string|null):Record<string,string>=>({
    [generationHeader]:options.generation,...(token?{[contextHeader]:token}:{}),
  });
  const stopProbe=()=>{const active=probe;probe=null;active?.abort();};
  const stop=()=>{
    if(timer!==null)clearTimeout(timer);
    timer=null;
    const active=controller;
    controller=null;active?.abort();
  };
  const clear=(suspended=false,error:TargetChatError|null=null)=>{
    stop();stopProbe();witness=null;sendFrom=0;emit({...EMPTY_TARGET_CHAT,suspended,error});
  };
  async function refusal(response:Response,live:()=>boolean){
    const body=await response.json().catch(()=>null);
    if(!live())return;
    if(response.status===401){
      clear(false,"signed_out");
      options.onRefusal(typeof body?.code==="string"?body.code:"unauthorized");
    }else clear(false,response.status===409?"context_changed":"request_failed");
  }
  // After a failed send, keep the user's own unsent question for a retry (never across sign-out or conceal).
  const keepQuestion=(text:string)=>{
    if(!disposed&&!state.suspended&&state.error&&state.error!=="signed_out"&&!state.busy&&!state.text)
      emit({...state,text});
  };
  function cancel(){
    if(!controller)return;
    if(state.checking){clear(false);return;}
    stop();stopProbe();emit({...state,busy:false,checking:false,error:null});
  }
  async function revalidate(){
    if(disposed||state.suspended||!witness||probe||!options.current())return;
    const own=new AbortController(),token=witness;
    probe=own;emit({...state,checking:true});
    const live=()=>!disposed&&probe===own&&witness===token&&!own.signal.aborted&&options.current();
    const timeout=setTimeout(()=>{if(live())clear(false,"request_failed");},8000);
    try{
      const response=await request({method:"GET",headers:authHeaders(token),signal:own.signal});
      if(!live())return;
      if(response.status!==204){await refusal(response,live);return;}
      probe=null;emit({...state,checking:false});
    }catch{if(live())clear(false,"request_failed");}
    finally{clearTimeout(timeout);if(probe===own){probe=null;emit({...state,checking:false});}}
  }
  async function send(override?:string){
    const text=clipped((override??state.text).trim());
    if(disposed||state.suspended||state.busy||state.checking||!text||!options.current())return;
    const messages:TargetChatMessage[]=[...state.messages,{role:"user",content:text}];
    const own=new AbortController();
    controller=own;
    emit({...state,messages,text:"",busy:true,error:null});
    const live=()=>!disposed&&controller===own&&!own.signal.aborted&&options.current();
    const finish=(error:TargetChatError|null,reply?:string,notice?:string)=>{
      if(!live())return;
      stop();stopProbe();
      emit({...state,busy:false,checking:false,error,messages:reply===undefined?messages:
        [...messages,{role:"assistant",content:reply,...(notice?{notice}:{})}]});
    };
    timer=setTimeout(()=>{if(live()){clear(false,"model_unavailable");keepQuestion(text);}},options.timeoutMs??100000);
    try{
      await post();
    }finally{
      if(controller===null)keepQuestion(text);
    }
    async function post(){
    try{
      const response=await request({method:"POST",
        headers:{"content-type":"application/json",...authHeaders(witness)},signal:own.signal,
        body:boundedHistory(witness?messages.slice(sendFrom):messages.slice(-1)),
      });
      if(!live())return;
      if(response.status===401||response.status===409||response.status===403||response.status===404){
        await refusal(response,live);return;
      }
      const body=await response.json().catch(()=>null);
      if(!live())return;
      if(!response.ok){
        if(body?.error==="private_model_unavailable"||body?.error==="model_unavailable")
          clear(false,body.error);
        else clear(false,"request_failed");
        return;
      }
      const token=response.headers.get(contextHeader);
      if(!token||!witnessShape.test(token)||typeof body?.message!=="string"||!body.message.trim()||
        new TextEncoder().encode(body.message).length>8192){
        clear(false,"request_failed");return;
      }
      // A cookie may have rotated since POST dispatch, before the runtime's
      // next tick. Do not expose a reply until the browser's current cookie
      // is checked against the exact generation and snapshot that produced it.
      stopProbe();
      // Hide any existing transcript while checking the current cookie.
      emit({...state,checking:true});
      const verified=await request({method:"GET",headers:authHeaders(token),signal:own.signal});
      if(!live())return;
      if(verified.status!==204){await refusal(verified,live);return;}
      if(response.headers.get(restartHeader)==="1")sendFrom=messages.length+1;
      witness=token;finish(null,body.message,typeof body.notice==="string"?body.notice.slice(0,1000):undefined);
    }catch(error){
      if(live())clear(false,error instanceof TypeError?"offline":"request_failed");
    }
    }
  }
  return {
    snapshot:()=>state,
    subscribe(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};},
    setText(text:string){if(!disposed&&!state.suspended&&!state.busy&&!state.checking)emit({...state,text:clipped(text)});},
    send,cancel,revalidate,
    suspend(){if(!disposed)clear(true);},
    resume(){if(!disposed)clear(false);},
    dispose(){disposed=true;clear(true);},
    clear(){if(!disposed)clear(state.suspended);},
  };
}
