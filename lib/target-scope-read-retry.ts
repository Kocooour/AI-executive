/** #533: a Projects/Notes index read can fail TRANSIENTLY while the user is working:
 * the server answers 409 "read_stale_reload" when a write commits during the read (e.g. the
 * user's own project completion racing a focus wake), and 503 when its two read children are
 * busy. Such a failure is retried a bounded number of times instead of hiding every row at once;
 * any other failure (signed-out, offline, rate-limited, invalid) is returned immediately.
 * A retry is a fresh first-page read through the same session (server ACL decides each time). */
export const TRANSIENT_SCOPE_READ_FAILURES:ReadonlySet<string>=new Set(["stale","unavailable","busy"]);
export const SCOPE_READ_RETRY_DELAYS_MS:readonly number[]=[250,750,1500];

export type ScopeReadOutcome={ok:true}|{ok:false;reason:string};

export async function readWithTransientRetry<R extends ScopeReadOutcome>(
  read:()=>Promise<R>,
  options:{
    /** False once the caller's read was superseded, hidden or went offline: stop retrying. */
    alive:()=>boolean;
    delays?:readonly number[];
    sleep?:(ms:number)=>Promise<void>;
  },
):Promise<R>{
  const delays=options.delays??SCOPE_READ_RETRY_DELAYS_MS;
  const sleep=options.sleep??(ms=>new Promise<void>(resolve=>setTimeout(resolve,ms)));
  let result=await read();
  for(let attempt=0;attempt<delays.length;attempt++){
    if(result.ok===true||!TRANSIENT_SCOPE_READ_FAILURES.has(result.reason)||!options.alive())return result;
    await sleep(delays[attempt]);
    if(!options.alive())return result;
    result=await read();
  }
  return result;
}
