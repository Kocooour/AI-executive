/** #533: a Projects/Notes index read can fail TRANSIENTLY while the user is working:
 * the server answers 409 "read_stale_reload" when a write commits during the read (e.g. the
 * user's own project completion racing a focus wake), and 503 when its two read children are
 * busy. Such a failure is retried a bounded number of times instead of hiding every row at once;
 * any other failure (signed-out, offline, rate-limited, invalid) is returned immediately.
 * A retry is a fresh first-page read through the same session (server ACL decides each time).
 *
 * #534: the SAME 409 "read_stale_reload" also answers a read that raced an Area membership / role /
 * policy change (the server's release check does not tell the two apart, and telling them apart
 * would be an API contract change). While a ready list retries, its old rows stay on screen, so a
 * 409 gets only ONE short retry (STALE_READ_RETRY_DELAYS_MS): a write that merely committed during
 * the first read is over by then, and an ACL change is either reflected by that fresh read (the
 * revoked rows are gone) or the second 409 hides every row. Worst case after an access removal:
 * two reads + 150 ms. A 503 (busy, no authorization meaning) keeps the longer back-off. */
export const TRANSIENT_SCOPE_READ_FAILURES:ReadonlySet<string>=new Set(["stale","unavailable","busy"]);
export const SCOPE_READ_RETRY_DELAYS_MS:readonly number[]=[250,750,1500];
export const STALE_READ_RETRY_DELAYS_MS:readonly number[]=[150];

export type ScopeReadOutcome={ok:true}|{ok:false;reason:string};

export async function readWithTransientRetry<R extends ScopeReadOutcome>(
  read:()=>Promise<R>,
  options:{
    /** False once the caller's read was superseded, hidden or went offline: stop retrying. */
    alive:()=>boolean;
    reserveRetry?:()=>boolean;
    retryOffline?:boolean;
    delays?:readonly number[];
    /** Back-off for a 409 "stale" (may be an ACL change: kept short, see above). */
    staleDelays?:readonly number[];
    sleep?:(ms:number)=>Promise<void>;
  },
):Promise<R>{
  const delays=options.delays??SCOPE_READ_RETRY_DELAYS_MS;
  const staleDelays=options.staleDelays??STALE_READ_RETRY_DELAYS_MS;
  const sleep=options.sleep??(ms=>new Promise<void>(resolve=>setTimeout(resolve,ms)));
  let result=await read();
  let staleRetries=0;
  for(let attempt=0;attempt<delays.length;attempt++){
    if(result.ok===true||(!TRANSIENT_SCOPE_READ_FAILURES.has(result.reason)&&!(options.retryOffline&&result.reason==="offline"))||!options.alive())return result;
    if(options.reserveRetry&&!options.reserveRetry())return result;
    let wait=delays[attempt];
    if(result.reason==="stale"){
      if(staleRetries>=staleDelays.length)return result;
      wait=staleDelays[staleRetries++];
    }
    await sleep(wait);
    if(!options.alive())return result;
    result=await read();
  }
  return result;
}
