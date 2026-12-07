/** v28 project completion transport. One preview GET and exactly one PATCH per intentional change;
 * the server decides actor, ACL, CAS, the open-task rule and the exact Undo set. */
import {targetAppFetch} from "./target-app-fetch";

export type ProjectStatusFailure="signed-out"|"stale"|"unavailable"|"invalid-response"|"invalid-request"|
  "offline"|"aborted"|"open-tasks"|"too-many-tasks";
export type ProjectStatusPreview={expectedRevision:string;status:"open"|"completed";openTaskCount:number;
  openTasksDigest:string;tooManyTasks:boolean;writeAreaId:string;restoreGeneration:string};
export type ProjectStatusCommand={
  commandId:string;projectId:string;status:"open"|"completed";scope:"project_only"|"with_open_tasks";
  expectedRevision:string;expectedOpenTasksDigest?:string;writeAreaId:string;restoreGeneration:string;
  undoOf?:Omit<ProjectStatusCommand,"undoOf">;
};
export type ProjectStatusDispatch=
  |{kind:"committed";command:ProjectStatusCommand;taskCount:number}
  |{kind:"uncertain";command:ProjectStatusCommand}
  |{kind:"rejected";reason:ProjectStatusFailure};
const url="/api/target-staging/project-status/command";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hex=/^[a-f0-9]{64}$/;
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const exact=(x:Record<string,unknown>,keys:string[])=>Object.keys(x).sort().join(",")===keys.slice().sort().join(",");
const safe=(r:Response)=>!r.redirected&&r.headers.get("cache-control")?.toLowerCase().includes("no-store")===true&&
  r.headers.get("content-type")?.toLowerCase().includes("application/json")===true;
const failure=(s:number):ProjectStatusFailure=>s===401||s===403?"signed-out":s===409?"stale":s===400?"invalid-request":"unavailable";

export async function previewProjectStatus(
  projectId:string,signal?:AbortSignal,fetchImpl:typeof fetch=targetAppFetch,
):Promise<{ok:true;preview:ProjectStatusPreview}|{ok:false;reason:ProjectStatusFailure}>{
  if(!projectId||signal?.aborted)return {ok:false,reason:signal?.aborted?"aborted":"invalid-request"};
  let response:Response;
  try{response=await fetchImpl(url+"?"+new URLSearchParams({projectId}),{method:"GET",credentials:"same-origin",
    cache:"no-store",redirect:"error",headers:{accept:"application/json"},signal});}
  catch{return {ok:false,reason:signal?.aborted?"aborted":"offline"};}
  if(signal?.aborted)return {ok:false,reason:"aborted"};
  if(response.status!==200)return {ok:false,reason:failure(response.status)};
  if(!safe(response))return {ok:false,reason:"invalid-response"};
  try{
    const b:unknown=await response.json();
    if(!obj(b)||!exact(b,["expectedRevision","status","openTaskCount","openTasksDigest","tooManyTasks","writeAreaId","restoreGeneration"])||
      typeof b.expectedRevision!=="string"||!hex.test(b.expectedRevision)||
      (b.status!=="open"&&b.status!=="completed")||!Number.isSafeInteger(b.openTaskCount)||(b.openTaskCount as number)<0||
      typeof b.openTasksDigest!=="string"||!hex.test(b.openTasksDigest)||typeof b.tooManyTasks!=="boolean"||
      typeof b.writeAreaId!=="string"||!b.writeAreaId||typeof b.restoreGeneration!=="string"||!uuid.test(b.restoreGeneration))
      return {ok:false,reason:"invalid-response"};
    return {ok:true,preview:b as unknown as ProjectStatusPreview};
  }catch{return {ok:false,reason:"invalid-response"};}
}
export function completeProjectCommand(
  projectId:string,p:ProjectStatusPreview,scope:"project_only"|"with_open_tasks",commandId=crypto.randomUUID(),
):ProjectStatusCommand{
  return {commandId,projectId,status:"completed",scope,expectedRevision:p.expectedRevision,
    expectedOpenTasksDigest:p.openTasksDigest,writeAreaId:p.writeAreaId,restoreGeneration:p.restoreGeneration};
}
export function reopenProjectCommand(projectId:string,p:ProjectStatusPreview,commandId=crypto.randomUUID()):ProjectStatusCommand{
  return {commandId,projectId,status:"open",scope:"project_only",expectedRevision:p.expectedRevision,
    writeAreaId:p.writeAreaId,restoreGeneration:p.restoreGeneration};
}
/** Undo needs a fresh CAS; it carries the exact original command so the server can verify its receipt. */
export function undoProjectCommand(
  original:ProjectStatusCommand,p:ProjectStatusPreview,commandId=crypto.randomUUID(),
):ProjectStatusCommand{
  const {undoOf:_ignored,...prior}=original;void _ignored;
  return {commandId,projectId:original.projectId,status:"open",scope:"project_only",
    expectedRevision:p.expectedRevision,writeAreaId:p.writeAreaId,restoreGeneration:p.restoreGeneration,undoOf:prior};
}
export async function dispatchProjectStatus(
  command:ProjectStatusCommand,signal?:AbortSignal,fetchImpl:typeof fetch=targetAppFetch,
):Promise<ProjectStatusDispatch>{
  if(signal?.aborted)return {kind:"rejected",reason:"aborted"};
  let response:Response|undefined;
  try{response=await fetchImpl(url,{method:"PATCH",credentials:"same-origin",cache:"no-store",redirect:"error",
    headers:{accept:"application/json","content-type":"application/json","x-lumi-target-protocol":"1"},
    body:JSON.stringify(command),signal});}
  catch{/* outcome unknown */}
  if(!response||signal?.aborted)return {kind:"uncertain",command};
  if(response.status===409){
    try{
      const b:unknown=await response.json();
      if(obj(b)&&b.error==="open_tasks_present")return {kind:"rejected",reason:"open-tasks"};
      if(obj(b)&&b.error==="too_many_tasks")return {kind:"rejected",reason:"too-many-tasks"};
    }catch{/* fallthrough */}
    return {kind:"rejected",reason:"stale"};
  }
  if(response.status===400||response.status===404)return {kind:"rejected",reason:failure(response.status)};
  if(response.status===200&&safe(response)){
    try{
      const b:unknown=await response.json();
      if(obj(b)&&b.ok===true&&Number.isSafeInteger(b.taskCount))
        return {kind:"committed",command,taskCount:b.taskCount as number};
    }catch{/* a malformed success may still be committed */}
  }
  if(response.status===401||response.status===403)return {kind:"rejected",reason:"signed-out"};
  return {kind:"uncertain",command};
}
