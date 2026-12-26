/** #573: actor-bound, read-only decisions about calendar events. No event data enters this process. */
import path from "node:path";
import {TargetStagingSessionAuthority} from "../lib/target-staging-session-authority.ts";
import {resolveChildActor} from "./target-staging-child-actor.mjs";

try {
  const stagingDirectory=process.env.AI_EXECUTIVE_TARGET_STAGING_DIRECTORY;
  const expectedRestoreGeneration=process.env.AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION;
  const ownerUserId=process.env.AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID;
  if(process.argv.length!==2||
     process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED!=="true"||
     process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_CALENDAR_TASKS_ENABLED!=="true"||
     !stagingDirectory||!path.isAbsolute(stagingDirectory)||
     !expectedRestoreGeneration||!ownerUserId)throw new Error("unavailable");
  const authority=new TargetStagingSessionAuthority({stagingDirectory,expectedRestoreGeneration});
  try {
    const identity=resolveChildActor({stagingDirectory,expectedRestoreGeneration,ownerUserId});
    // The calendars belong to the owner of this installation, so nobody else has decisions here.
    if(!identity||identity.actor!==ownerUserId)throw new Error("unauthorized");
    const result=authority.calendarTaskDecisions(identity.actor);
    if(!result)throw new Error("unavailable");
    process.stdout.write(JSON.stringify(result));
  }finally{authority.close();}
}catch{process.exitCode=1;}
