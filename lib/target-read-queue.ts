/** R3-FE-4a: the staging server runs at most TWO read children at once (503
 * "concurrency_limit" beyond that, process-wide). A cold load or a wake used to start
 * the sidebar list, the Projects/Notes list and the open detail together, so one of them
 * regularly got a 503. Reads of detail/list screens therefore go through ONE shared
 * client-side queue of 1 request at a time; the slot is handed over directly to the next
 * waiter (no gap in which a newcomer could jump the queue). A request aborted while
 * waiting leaves the queue without ever touching the network. */
const LIMIT=1;
// The server only permits two read children concurrently. Aborting a
// client request cannot prove that a fetch which ignored abort has stopped;
// keep counting that underlying fetch until its promise actually settles.
const NETWORK_LIMIT=2;
let networkInFlight=0;
let active=0;
type Waiter={resume:()=>void;priority:boolean};
const waiting:Waiter[]=[];
const MAX_URGENT_BURST=4;
let urgentBurst=0;
/** #534B: open Undo preparations (receipt, then a fresh preflight). Between their two reads the client
 * parses the first answer; without a hold the single slot went to a queued list refresh in that gap and
 * the Undo waited behind it. While a chain is open a free slot is not handed to a ROUTINE read (urgent
 * reads still go first); it never starts a second read child and always ends in `finally`. */
let urgentChains=0;

/** Status/When preflights and receipts are read children too. Admit them before routine list
 * refreshes, preserving FIFO within each class and the single physical read slot. */
function urgentRead(input:Parameters<typeof fetch>[0],init?:RequestInit):boolean{
  const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
  if(method!=="GET"&&method!=="POST")return false;
  try{
    const raw=input instanceof Request?input.url:String(input);
    const path=new URL(raw,"https://lumi.invalid").pathname;
    return path==="/api/target-staging/task-temporal/status"||
      path==="/api/target-staging/task-temporal/status/receipt"||
      path==="/api/target-staging/task-temporal/personal-when/command"||
      path==="/api/target-staging/task-temporal/personal-when/command/receipt";
  }catch{return false;}
}

function abortError(signal:AbortSignal|null|undefined):unknown{
  return signal?.reason??new DOMException("Aborted","AbortError");
}
function release():void{
  const urgent=waiting.findIndex(waiter=>waiter.priority);
  const routine=urgentChains>0&&urgentBurst<MAX_URGENT_BURST?-1:waiting.findIndex(waiter=>!waiter.priority);
  const index=urgent>=0&&(routine<0||urgentBurst<MAX_URGENT_BURST)?urgent:routine;
  const next=index<0?undefined:waiting.splice(index,1)[0];
  if(next)urgentBurst=next.priority?urgentBurst+1:0;
  else urgentBurst=0;
  if(next)next.resume(); // the slot passes directly to the chosen waiter
  else active--;
}

/** Runs an Undo preparation as one urgent chain (see `urgentChains`). */
export async function withUrgentReadChain<T>(run:()=>Promise<T>):Promise<T>{
  urgentChains++;
  try{return await run();}
  finally{
    urgentChains--;
    // The slot may have been left free for the chain: hand it to the next waiter now.
    if(urgentChains===0&&active<LIMIT&&waiting.length){active++;release();}
  }
}

export function queuedTargetFetch(fetchImpl:typeof fetch=fetch):typeof fetch{
  return (async(input:Parameters<typeof fetch>[0],init?:RequestInit)=>{
    const signal=init?.signal;
    if(signal?.aborted)throw abortError(signal);
    if(active>=LIMIT||(urgentChains>0&&!urgentRead(input,init))){
      await new Promise<void>((resolve,reject)=>{
        const waiter:Waiter={priority:urgentRead(input,init),resume:()=>{
          signal?.removeEventListener("abort",onAbort);resolve();
        }};
        const onAbort=()=>{
          const index=waiting.indexOf(waiter);
          if(index>=0)waiting.splice(index,1);
          reject(abortError(signal));
        };
        waiting.push(waiter);
        // Test-build-only, passive observation of actual admission contention.
        // Never publish URLs, IDs, headers, payloads or a mutation hook.
        if(process.env.NEXT_PUBLIC_LUMI_E2E_QUEUE_WITNESS==="1"&&typeof window!=="undefined"){
          try{
            const raw=input instanceof Request?input.url:String(input);
            const url=new URL(raw,window.location.href);
            if(url.origin===window.location.origin){
              const name=url.pathname==="/api/target-staging/notes/create-targets"?"area":
                url.pathname==="/api/target-staging/inbox"?"inbox":null;
              if(name)performance.mark("lumi-e2e:queue-wait:"+name);
            }
          }catch{/* instrumentation must never affect queue admission */}
        }
        signal?.addEventListener("abort",onAbort,{once:true});
      });
    }else active++;
    try{
      if(signal?.aborted)throw abortError(signal);
      // Abort releases the *logical* queue slot promptly, but a transport
      // ignoring cancellation still occupies one of the two physical slots.
      // Never start more requests while those zombie fetches remain pending.
      // Fail closed instead of hanging the UI or exceeding the backend limit.
      const pending=Promise.resolve().then(()=>{
        if(signal?.aborted)throw abortError(signal);
        if(networkInFlight>=NETWORK_LIMIT)
          throw new Error("Target read capacity exhausted");
        networkInFlight++;
        let network:Promise<Response>;
        try{network=Promise.resolve(fetchImpl(input,init));}
        catch(error){networkInFlight--;throw error;}
        // Count the underlying network promise, not the abort race. Attach
        // both handlers so rejected/late operations cannot leak capacity.
        void network.then(()=>{networkInFlight--;},()=>{networkInFlight--;});
        return network;
      });
      if(!signal)return await pending;
      let onAbort=()=>{};
      const stopped=new Promise<never>((_,reject)=>{
        onAbort=()=>reject(abortError(signal));
        signal.addEventListener("abort",onAbort,{once:true});
      });
      try{
        const response=await Promise.race([pending,stopped]);
        if(signal.aborted){
          try{void response.body?.cancel().catch(()=>{});}catch{/* best effort */}
          throw abortError(signal);
        }
        return response;
      }
      catch(error){
        if(signal.aborted)void pending.then(response=>{
          try{void response.body?.cancel().catch(()=>{});}catch{/* discard late response */}
        },()=>{});
        throw error;
      }finally{signal.removeEventListener("abort",onAbort);}
    }finally{release();}
  }) as typeof fetch;
}

/** Test/inspection only. */
export function targetReadQueueState():{active:number;waiting:number}{
  return {active,waiting:waiting.length};
}
// Test-build-only, passive: the browser acceptance test reads how many reads are admitted or waiting
// (two counts, never a URL, ID, payload or a way to change admission).
if(process.env.NEXT_PUBLIC_LUMI_E2E_QUEUE_WITNESS==="1"&&typeof window!=="undefined"){
  try{Object.defineProperty(window,"__lumiE2EReadQueue",{configurable:true,get:targetReadQueueState});}
  catch{/* instrumentation must never affect the queue */}
}
