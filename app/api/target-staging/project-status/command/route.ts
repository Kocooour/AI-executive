/** v28 (#529): default-off staging-only project completion. GET = actor-scoped CAS preview,
 * PATCH = atomic complete / reopen / Undo. All authority is server-derived. */
import {HttpInputError,enforceRateLimit,readJsonBody,requireTargetSameOrigin}
  from "../../../../../lib/http-security";
import {logStagingFailure} from "../../../../../lib/target-staging-failure-log";
import {
  resolveStagingHttpIdentity,stagingAnchorRefusal,stagingUnauthenticatedRefusal,
  stagingUnauthorizedRefusal,stagingChildSessionConfig,admitStagingIdentity,
  stagingIdentityRefusal,verifyStagingIdentityBeforeRelease,
} from "../../../../../lib/target-staging-http-identity";
import {
  projectStatusHttpEnabled,projectStatusHttpConfig,projectStatusHttpUnchanged,
  projectStatusHttpAnswer,projectStatusHttpCommand,
} from "../../../../../lib/target-staging-project-status-http";
import {isReadableStagingProjectId} from "../../../../../lib/target-project-id";
import {readStagingProjectStatusPreviewInChild} from "../../../../../lib/target-staging-read-process";
import {writeProjectStatusInChild} from "../../../../../lib/target-staging-project-status-http-process";
import {
  targetProtocolRefusal,legacySnapshotRefusal,resyncRequiredResponse,
  writeAreaMismatchResponse,
} from "../../../../../lib/target-staging-write-contract";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"cache-control":"no-store"};
const refuse=projectStatusHttpAnswer;

export async function GET(request:Request):Promise<Response>{
  if(!projectStatusHttpEnabled())return refuse(404,"Not found");
  const anchor=stagingAnchorRefusal(request,true);
  if(anchor)return anchor;
  const identity=resolveStagingHttpIdentity(request);
  if(!identity)return stagingUnauthenticatedRefusal(request);
  const base=projectStatusHttpConfig();
  if(!base)return refuse(503,"Staging unavailable");
  const admitted=admitStagingIdentity(request,identity,base);
  if(admitted)return admitted;
  try{
    const query=new URL(request.url).searchParams;
    if([...query.keys()].some(k=>k!=="projectId")||query.getAll("projectId").length!==1||
      !isReadableStagingProjectId(query.get("projectId")))return refuse(400,"Invalid request");
    const projectId=query.get("projectId") as string;
    const limited=enforceRateLimit(request,"target-staging-project-status-preview",60,600000);
    if(limited)return Response.json({error:"Too many requests"},{
      status:429,headers:{...headers,"retry-after":String(limited.retryAfter)}});
    const result=await readStagingProjectStatusPreviewInChild(
      {...base,...stagingChildSessionConfig(identity)},projectId);
    const released=verifyStagingIdentityBeforeRelease(request,identity,base);
    if(released!=="ok")return stagingIdentityRefusal(released);
    if(!projectStatusHttpUnchanged(base))return refuse(503,"Staging unavailable");
    if(result?.ok===false)return refuse(404,"Not found");
    if(!result)return refuse(503,"Staging unavailable");
    const p=result.preview;
    return Response.json({
      expectedRevision:p.expectedRevision,status:p.status,openTaskCount:p.openTaskCount,
      openTasksDigest:p.openTasksDigest,tooManyTasks:p.tooManyTasks,writeAreaId:p.writeAreaId,
      restoreGeneration:base.expectedRestoreGeneration,
    },{headers});
  }catch(error){
    logStagingFailure("target-staging/project-status-preview","route_exception",error);
    return refuse(503,"Staging unavailable");
  }
}

export async function PATCH(request:Request):Promise<Response>{
  if(!projectStatusHttpEnabled())return refuse(404,"Not found");
  const anchor=stagingAnchorRefusal(request,true);
  if(anchor)return anchor;
  const identity=resolveStagingHttpIdentity(request);
  if(!identity)return stagingUnauthenticatedRefusal(request);
  const base=projectStatusHttpConfig();
  if(!base)return refuse(503,"Staging unavailable");
  try{
    requireTargetSameOrigin(request);
    const admitted=admitStagingIdentity(request,identity,base);
    if(admitted)return admitted;
    if(new URL(request.url).search!=="")return refuse(400,"Invalid request");
    const protocol=targetProtocolRefusal(request);
    if(protocol)return protocol;
    const limited=enforceRateLimit(request,"target-staging-project-status-write",30,600000);
    if(limited)return Response.json({error:"Too many requests"},{
      status:429,headers:{...headers,"retry-after":String(limited.retryAfter)}});
    const body=await readJsonBody<unknown>(request,32*1024,{strictUtf8:true});
    const legacy=legacySnapshotRefusal(body);
    if(legacy)return legacy;
    const command=projectStatusHttpCommand(body);
    if(!command)return refuse(400,"Invalid request");
    const before=verifyStagingIdentityBeforeRelease(request,identity,base);
    if(before!=="ok")return stagingIdentityRefusal(before);
    if(!projectStatusHttpUnchanged(base))return refuse(503,"Staging unavailable");
    const result=await writeProjectStatusInChild({...base,...stagingChildSessionConfig(identity)},command);
    if(identity.kind==="owner"){
      const after=verifyStagingIdentityBeforeRelease(request,identity,base);
      if(after!=="ok")return stagingIdentityRefusal(after);
    }
    if(result?.ok===false&&result.reason==="session_revoked")
      return stagingUnauthorizedRefusal(request,identity,base);
    if(!result&&identity.kind==="session"){
      const after=verifyStagingIdentityBeforeRelease(request,identity,base);
      if(after!=="ok")return stagingIdentityRefusal(after);
    }
    if(!projectStatusHttpUnchanged(base)||!result)return refuse(503,"Staging unavailable");
    if(result.ok===false){
      if(result.reason==="unavailable")return refuse(404,"Not found");
      if(result.reason==="resync_required")return resyncRequiredResponse();
      if(result.reason==="write_area_mismatch")return writeAreaMismatchResponse();
      if(["stale_revision","idempotency_conflict","unchanged","open_tasks_present","too_many_tasks"]
        .includes(result.reason))
        return Response.json({error:result.reason==="stale_revision"||result.reason==="idempotency_conflict"
          ||result.reason==="unchanged"?"Revision conflict":result.reason},{status:409,headers});
      return refuse(503,"Staging unavailable");
    }
    return Response.json({ok:true,...(result.replayed?{replayed:true}:{}),taskCount:result.taskCount},{headers});
  }catch(error){
    if(error instanceof HttpInputError)return refuse(error.status,error.message);
    logStagingFailure("target-staging/project-status-write","route_exception",error);
    return refuse(503,"Staging unavailable");
  }
}
