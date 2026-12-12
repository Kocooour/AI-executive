/** Routine reads may be delayed while an editor or command is active. ACL
 * reads must keep running so an inaccessible card is removed promptly. */
export function deferAttentionReadForInteraction(controller:AbortController|null,aclRead:boolean):boolean{
  if(!controller)return false;
  if(!aclRead)controller.abort();
  return true;
}
