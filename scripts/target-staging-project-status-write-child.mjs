/** v28: short-lived, actor-bound, staging-only project completion/reopen/Undo. */
import path from "node:path";
import {TargetStagingSessionAuthority} from "../lib/target-staging-session-authority.ts";
import {validTargetProjectStatusCommand} from "../lib/target-project-status-writer.ts";
import {resolveChildActor} from "./target-staging-child-actor.mjs";
import {readTitleCommand} from "./target-staging-title-stdin.mjs";

const directory=process.env.AI_EXECUTIVE_TARGET_STAGING_DIRECTORY;
const generation=process.env.AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION;
const owner=process.env.AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID;
try {
  if (process.argv.length!==2 ||
      process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED!=="true" ||
      process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_WRITE_ENABLED!=="true" ||
      process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_PROJECT_STATUS_WRITE_ENABLED!=="true" ||
      !directory || !path.isAbsolute(directory) || !generation || !owner)
    throw new Error("unavailable");
  const request=await readTitleCommand(process.stdin);
  if (!validTargetProjectStatusCommand(request)) throw new Error("invalid");
  const authority=new TargetStagingSessionAuthority({
    stagingDirectory:directory,expectedRestoreGeneration:generation,
  });
  try {
    const identity=resolveChildActor({
      stagingDirectory:directory,expectedRestoreGeneration:generation,ownerUserId:owner,
    });
    if (!identity) throw new Error("unauthorized");
    const issued=authority.issueWritable(identity.actor);
    if (!issued) throw new Error("unavailable");
    const result=authority.changeProjectStatus(issued.sessionToken,request,identity.sessionTokenHash);
    if (result.ok) process.stdout.write(JSON.stringify({
      ok:true,...(result.replayed?{replayed:true}:{}),taskCount:result.taskCount??0}));
    else if (["unavailable","stale_revision","idempotency_conflict","unchanged",
      "write_failed","session_revoked","resync_required","write_area_mismatch",
      "open_tasks_present","too_many_tasks"].includes(result.reason))
      process.stdout.write(JSON.stringify({ok:false,reason:result.reason}));
    else throw new Error("unavailable");
  } finally { authority.close(); }
} catch { process.exitCode=1; }
