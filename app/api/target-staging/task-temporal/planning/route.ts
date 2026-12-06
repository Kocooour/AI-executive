/** v28 (#529): default-off read-only planning inputs.
 *  GET ?kind=defer-load&taskId=…&date=YYYY-MM-DD  per-day load COUNTS for a plannable task
 *  GET ?kind=someday                               the actor's own Someday tasks
 * Actor, Area ACL and every foreign-data rule are server-derived. */
import {enforceRateLimit} from "../../../../../lib/http-security";
import {logStagingFailure} from "../../../../../lib/target-staging-failure-log";
import {
  resolveStagingHttpIdentity,stagingAnchorRefusal,stagingUnauthenticatedRefusal,
  stagingChildSessionConfig,admitStagingIdentity,stagingIdentityRefusal,
  verifyStagingIdentityBeforeRelease,
} from "../../../../../lib/target-staging-http-identity";
import {planningHttpEnabled,planningHttpConfig,planningHttpUnchanged,planningHttpAnswer}
  from "../../../../../lib/target-staging-planning-http";
import {readStagingDeferLoadInChild,readStagingSomedayTasksInChild}
  from "../../../../../lib/target-staging-read-process";
import {temporalCalendarOrdinal} from "../../../../../lib/target-task-temporal-read-model";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"cache-control":"no-store"};
const refuse=planningHttpAnswer;

export async function GET(request:Request):Promise<Response>{
  if(!planningHttpEnabled())return refuse(404,"Not found");
  const anchor=stagingAnchorRefusal(request,true);
  if(anchor)return anchor;
  const identity=resolveStagingHttpIdentity(request);
  if(!identity)return stagingUnauthenticatedRefusal(request);
  const base=planningHttpConfig();
  if(!base)return refuse(503,"Staging unavailable");
  const admitted=admitStagingIdentity(request,identity,base);
  if(admitted)return admitted;
  try{
    const query=new URL(request.url).searchParams;
    const kind=query.get("kind");
    const allowed=kind==="someday"?["kind"]:["kind","taskId","date"];
    if((kind!=="someday"&&kind!=="defer-load")||[...query.keys()].some(k=>!allowed.includes(k))||
      query.getAll("kind").length!==1)return refuse(400,"Invalid request");
    const taskId=query.get("taskId"),date=query.get("date");
    if(kind==="defer-load"&&(query.getAll("taskId").length!==1||query.getAll("date").length!==1||
      !taskId||Buffer.byteLength(taskId,"utf8")>4096||taskId.includes("\0")||!taskId.isWellFormed()||
      !date||temporalCalendarOrdinal(date)===null))return refuse(400,"Invalid request");
    const limited=enforceRateLimit(request,"target-staging-planning-read",120,600000);
    if(limited)return Response.json({error:"Too many requests"},{
      status:429,headers:{...headers,"retry-after":String(limited.retryAfter)}});
    const config={...base,...stagingChildSessionConfig(identity)};
    const result=kind==="someday"?await readStagingSomedayTasksInChild(config)
      :await readStagingDeferLoadInChild(config,taskId as string,date as string);
    const released=verifyStagingIdentityBeforeRelease(request,identity,base);
    if(released!=="ok")return stagingIdentityRefusal(released);
    if(!planningHttpUnchanged(base))return refuse(503,"Staging unavailable");
    if(result?.ok===false)return refuse(404,"Not found");
    if(!result)return refuse(503,"Staging unavailable");
    if("load" in result)return Response.json({...result.load,
      restoreGeneration:base.expectedRestoreGeneration},{headers});
    return Response.json({tasks:result.tasks,hasMore:result.hasMore,
      restoreGeneration:base.expectedRestoreGeneration},{headers});
  }catch(error){
    logStagingFailure("target-staging/planning-read","route_exception",error);
    return refuse(503,"Staging unavailable");
  }
}
