/** v28: actor-bound, read-only planning inputs (defer load counts, Someday list). */
import path from "node:path";
import {TargetStagingSessionAuthority} from "../lib/target-staging-session-authority.ts";
import {resolveChildActor} from "./target-staging-child-actor.mjs";

try {
  const [kind,taskId,evaluationDate,extra]=process.argv.slice(2);
  const stagingDirectory=process.env.AI_EXECUTIVE_TARGET_STAGING_DIRECTORY;
  const expectedRestoreGeneration=process.env.AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION;
  const ownerUserId=process.env.AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID;
  const loadKind=kind==="defer-load";
  if(extra!==undefined||(kind!=="someday"&&!loadKind)||
     (loadKind&&(typeof taskId!=="string"||!taskId||Buffer.byteLength(taskId,"utf8")>4096||
       taskId.includes("\0")||!taskId.isWellFormed()||!/^\d{4}-\d{2}-\d{2}$/.test(evaluationDate||"")))||
     (!loadKind&&(taskId!==undefined||evaluationDate!==undefined))||
     process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED!=="true"||
     process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_DEFER_LOAD_ENABLED!=="true"||
     !stagingDirectory||!path.isAbsolute(stagingDirectory)||
     !expectedRestoreGeneration||!ownerUserId)throw new Error("unavailable");
  const authority=new TargetStagingSessionAuthority({stagingDirectory,expectedRestoreGeneration});
  try {
    const identity=resolveChildActor({stagingDirectory,expectedRestoreGeneration,ownerUserId});
    if(!identity)throw new Error("unauthorized");
    const value=loadKind?authority.deferLoad(identity.actor,taskId,evaluationDate)
      :authority.somedayTasks(identity.actor);
    process.stdout.write(JSON.stringify(value?{ok:true,kind,...value}:{ok:false,reason:"inaccessible"}));
  }finally{authority.close();}
}catch{process.exitCode=1;}
