/** v28: actor-bound, read-only project completion CAS preview. */
import path from "node:path";
import {TargetStagingSessionAuthority} from "../lib/target-staging-session-authority.ts";
import {resolveChildActor} from "./target-staging-child-actor.mjs";

try {
  const [projectId,extra]=process.argv.slice(2);
  const stagingDirectory=process.env.AI_EXECUTIVE_TARGET_STAGING_DIRECTORY;
  const expectedRestoreGeneration=process.env.AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION;
  const ownerUserId=process.env.AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID;
  if(extra!==undefined||typeof projectId!=="string"||!projectId||
     Buffer.byteLength(projectId,"utf8")>4096||projectId.includes("\0")||
     !projectId.isWellFormed()||
     process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED!=="true"||
     process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_WRITE_ENABLED!=="true"||
     process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_PROJECT_STATUS_WRITE_ENABLED!=="true"||
     !stagingDirectory||!path.isAbsolute(stagingDirectory)||
     !expectedRestoreGeneration||!ownerUserId)throw new Error("unavailable");
  const authority=new TargetStagingSessionAuthority({stagingDirectory,expectedRestoreGeneration});
  try {
    const identity=resolveChildActor({stagingDirectory,expectedRestoreGeneration,ownerUserId});
    if(!identity)throw new Error("unauthorized");
    const preview=authority.previewProjectStatus(identity.actor,projectId);
    process.stdout.write(JSON.stringify(preview?{ok:true,...preview}:{ok:false,reason:"inaccessible"}));
  }finally{authority.close();}
}catch{process.exitCode=1;}
