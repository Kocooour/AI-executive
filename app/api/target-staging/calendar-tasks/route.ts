/**
 * #573, default-off: task suggestions from the owner's connected calendars.
 *   GET                 what Lumi suggests now
 *   GET ?from=&to=      the decision about every event of a range (Calendar view)
 *   POST                accept / dismiss / undo one of them
 * The browser names an event only by an opaque key and the digest of what it displayed; the title
 * and times are read again from the calendar cache. Calendars are never written.
 */
import {HttpInputError,enforceRateLimit,readJsonBody,requireTargetSameOrigin}
  from "../../../../lib/http-security";
import {logStagingFailure} from "../../../../lib/target-staging-failure-log";
import {
  resolveStagingHttpIdentity,stagingAnchorRefusal,stagingUnauthenticatedRefusal,
  stagingUnauthorizedRefusal,stagingChildSessionConfig,admitStagingIdentity,
  stagingIdentityRefusal,verifyStagingIdentityBeforeRelease,
} from "../../../../lib/target-staging-http-identity";
import {targetProtocolRefusal,legacySnapshotRefusal,resyncRequiredResponse}
  from "../../../../lib/target-staging-write-contract";
import {
  calendarTasksHttpEnabled,calendarTasksHttpConfig,calendarTasksHttpUnchanged,calendarTasksAnswer,
  calendarTasksNotOwner,calendarTaskRange,calendarTaskPage,calendarTaskRangePage,
  calendarTaskRequest,resolveCalendarTaskCommand,recordedCalendarTaskCommand,
} from "../../../../lib/target-staging-calendar-tasks-http";
import {readCalendarTaskDecisionsInChild,writeCalendarTaskInChild}
  from "../../../../lib/target-staging-calendar-tasks-http-process";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"cache-control":"no-store"};
const refuse=calendarTasksAnswer;

export async function GET(request:Request):Promise<Response>{
  if(!calendarTasksHttpEnabled())return refuse(404,"Not found");
  const anchor=stagingAnchorRefusal(request,true);
  if(anchor)return anchor;
  const identity=resolveStagingHttpIdentity(request);
  if(!identity)return stagingUnauthenticatedRefusal(request);
  const base=calendarTasksHttpConfig();
  if(!base)return refuse(503,"Staging unavailable");
  const admitted=admitStagingIdentity(request,identity,base);
  if(admitted)return admitted;
  try{
    const notOwner=calendarTasksNotOwner(identity,base);
    if(notOwner)return notOwner;
    const range=calendarTaskRange(new URL(request.url).searchParams);
    if(range==="invalid")return refuse(400,"Invalid request");
    const limited=enforceRateLimit(request,"target-staging-calendar-tasks-read",120,600000);
    if(limited)return Response.json({error:"Too many requests"},{
      status:429,headers:{...headers,"retry-after":String(limited.retryAfter)}});
    const known=await readCalendarTaskDecisionsInChild({...base,...stagingChildSessionConfig(identity)});
    const body=known&&(range?calendarTaskRangePage(known,range,Date.now()):calendarTaskPage(known,Date.now()));
    const released=verifyStagingIdentityBeforeRelease(request,identity,base);
    if(released!=="ok")return stagingIdentityRefusal(released);
    if(!body||!calendarTasksHttpUnchanged(base))return refuse(503,"Staging unavailable");
    return Response.json({restoreGeneration:base.expectedRestoreGeneration,...body},{headers});
  }catch(error){
    logStagingFailure("target-staging/calendar-tasks-read","route_exception",error);
    return refuse(503,"Staging unavailable");
  }
}

export async function POST(request:Request):Promise<Response>{
  if(!calendarTasksHttpEnabled())return refuse(404,"Not found");
  const anchor=stagingAnchorRefusal(request,true);
  if(anchor)return anchor;
  const identity=resolveStagingHttpIdentity(request);
  if(!identity)return stagingUnauthenticatedRefusal(request);
  const base=calendarTasksHttpConfig();
  if(!base)return refuse(503,"Staging unavailable");
  try{
    requireTargetSameOrigin(request);
    const admitted=admitStagingIdentity(request,identity,base);
    if(admitted)return admitted;
    const notOwner=calendarTasksNotOwner(identity,base);
    if(notOwner)return notOwner;
    if(new URL(request.url).search!=="")return refuse(400,"Invalid request");
    const protocol=targetProtocolRefusal(request);
    if(protocol)return protocol;
    const limited=enforceRateLimit(request,"target-staging-calendar-tasks-write",60,600000);
    if(limited)return Response.json({error:"Too many requests"},{
      status:429,headers:{...headers,"retry-after":String(limited.retryAfter)}});
    const body=await readJsonBody<unknown>(request,4*1024,{strictUtf8:true});
    const legacy=legacySnapshotRefusal(body);
    if(legacy)return legacy;
    const input=calendarTaskRequest(body);
    if(!input)return refuse(400,"Invalid request");
    const command=resolveCalendarTaskCommand(input,Date.now());
    const before=verifyStagingIdentityBeforeRelease(request,identity,base);
    if(before!=="ok")return stagingIdentityRefusal(before);
    if(!calendarTasksHttpUnchanged(base))return refuse(503,"Staging unavailable");
    if(command==="changed"){
      const known=input.restoreGeneration===base.expectedRestoreGeneration.toLowerCase()
        ?await readCalendarTaskDecisionsInChild({...base,...stagingChildSessionConfig(identity)}):null;
      const released=verifyStagingIdentityBeforeRelease(request,identity,base);
      if(released!=="ok")return stagingIdentityRefusal(released);
      if(input.restoreGeneration!==base.expectedRestoreGeneration.toLowerCase())return resyncRequiredResponse();
      if(!known||!calendarTasksHttpUnchanged(base))return refuse(503,"Staging unavailable");
      const recorded=recordedCalendarTaskCommand(input,known);
      return recorded?Response.json({ok:true,eventKey:recorded.eventKey,revision:recorded.revision,
        taskId:recorded.taskId,replayed:true},{headers}):refuse(409,"event_changed");
    }
    const result=await writeCalendarTaskInChild({...base,...stagingChildSessionConfig(identity)},command);
    if(result?.ok===false&&result.reason==="session_revoked")
      return stagingUnauthorizedRefusal(request,identity,base);
    const after=verifyStagingIdentityBeforeRelease(request,identity,base);
    if(after!=="ok")return stagingIdentityRefusal(after);
    if(!result||!calendarTasksHttpUnchanged(base))return refuse(503,"Staging unavailable");
    if(result.ok===true)return Response.json({ok:true,eventKey:command.eventKey,revision:result.revision,
      taskId:result.taskId,...(result.replayed?{replayed:true}:{})},{headers});
    if(result.reason==="resync_required")return resyncRequiredResponse();
    if(result.reason==="event_changed")return refuse(409,"event_changed");
    if(result.reason==="task_changed")return refuse(409,"task_changed");
    if(result.reason==="stale_revision"||result.reason==="idempotency_conflict")
      return refuse(409,"Revision conflict");
    if(result.reason==="invalid_request")return refuse(400,"Invalid request");
    return refuse(503,"Staging unavailable");
  }catch(error){
    if(error instanceof HttpInputError)return refuse(error.status,error.message);
    logStagingFailure("target-staging/calendar-tasks-write","route_exception",error);
    return refuse(503,"Staging unavailable");
  }
}
