/** Short-lived, owner-bound write of one task confirmed in the service assistant. */
import path from "node:path";
import {TargetStagingSessionAuthority} from "../lib/target-staging-session-authority.ts";
import {validOwnerTaskCommand} from "../lib/target-owner-task-writer.ts";
import {resolveChildActor} from "./target-staging-child-actor.mjs";
import {readTitleCommand} from "./target-staging-title-stdin.mjs";

try {
  const stagingDirectory=process.env.AI_EXECUTIVE_TARGET_STAGING_DIRECTORY;
  const expectedRestoreGeneration=process.env.AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION;
  const ownerUserId=process.env.AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID;
  if(process.argv.length!==2||
     process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED!=="true"||
     process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_WRITE_ENABLED!=="true"||
     process.env.AI_EXECUTIVE_SERVICE_TASKS_ENABLED!=="true"||
     !stagingDirectory||!path.isAbsolute(stagingDirectory)||
     !expectedRestoreGeneration||!ownerUserId)throw new Error("unavailable");
  const command=await readTitleCommand(process.stdin);
  if(!validOwnerTaskCommand(command))throw new Error("invalid");
  const authority=new TargetStagingSessionAuthority({stagingDirectory,expectedRestoreGeneration});
  try {
    const identity=resolveChildActor({stagingDirectory,expectedRestoreGeneration,ownerUserId});
    if(!identity||identity.actor!==ownerUserId)throw new Error("unauthorized");
    const issued=authority.issueWritable(identity.actor);
    if(!issued)throw new Error("unavailable");
    process.stdout.write(JSON.stringify(
      authority.writeOwnerTask(issued.sessionToken,command,identity.sessionTokenHash)));
  }finally{authority.close();}
}catch{process.exitCode=1;}
