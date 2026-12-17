/** Routine reads may be delayed while an editor or command is active. ACL
 * reads must keep running so an inaccessible card is removed promptly. */
export function deferAttentionReadForInteraction(controller:AbortController|null,aclRead:boolean):boolean{
  if(!controller)return false;
  if(!aclRead)controller.abort();
  return true;
}

/** A page response is usable only while its original snapshot remains current. */
export function createAttentionSnapshotFence(){
  let epoch=0;
  return {invalidate:()=>{epoch++;},capture:()=>epoch,isCurrent:(value:number)=>value===epoch};
}

/** Ordinary invalidation/retry must wait for an editor or command, unlike
 * the verified 60-second ACL tick. The caller coalesces deferred requests. */
export function shouldDeferAttentionRefresh(forceAcl:boolean,interacting:boolean):boolean{
  return !forceAcl&&interacting;
}
