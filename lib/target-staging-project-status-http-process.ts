/** Bounded subprocess serializer for the v28 project status write. */
import type {StagingPersonalReadConfig} from "./target-staging-read-process";
import type {TargetProjectStatusCommand} from "./target-project-status-writer";
import {runStagingWriteChild} from "./target-staging-title-http-process";

export type ProjectStatusWriteReply=
  | {ok:true;replayed?:true;taskCount:number}
  | {ok:false;reason:"unavailable"|"stale_revision"|"idempotency_conflict"|"unchanged"|
      "write_failed"|"session_revoked"|"resync_required"|"write_area_mismatch"|
      "open_tasks_present"|"too_many_tasks"};
const REASONS=["unavailable","stale_revision","idempotency_conflict","unchanged","write_failed",
  "session_revoked","resync_required","write_area_mismatch","open_tasks_present","too_many_tasks"];
export function parseProjectStatusWriteReply(v:unknown):ProjectStatusWriteReply|null{
  if(!v||typeof v!=="object"||Array.isArray(v))return null;
  const r=v as Record<string,unknown>;
  const keys=Object.keys(r).sort().join(",");
  if(r.ok===true&&Number.isSafeInteger(r.taskCount)&&(r.taskCount as number)>=0&&
    (keys==="ok,taskCount"||(keys==="ok,replayed,taskCount"&&r.replayed===true)))
    return {ok:true,...(r.replayed===true?{replayed:true as const}:{}),taskCount:r.taskCount as number};
  if(r.ok===false&&keys==="ok,reason"&&typeof r.reason==="string"&&REASONS.includes(r.reason))
    return {ok:false,reason:r.reason as Extract<ProjectStatusWriteReply,{ok:false}>["reason"]};
  return null;
}
export async function writeProjectStatusInChild(
  config:StagingPersonalReadConfig,command:TargetProjectStatusCommand,
):Promise<ProjectStatusWriteReply|null>{
  return parseProjectStatusWriteReply(await runStagingWriteChild(
    config,"target-staging-project-status-write-child.mjs",JSON.stringify(command)));
}
