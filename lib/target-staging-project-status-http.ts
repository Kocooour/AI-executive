/** Default-off staging-only v28 project completion HTTP (#529): shared guards. */
import path from "node:path";
import type {StagingPersonalReadConfig} from "./target-staging-read-process";
import type {TargetProjectStatusCommand} from "./target-project-status-writer";
import {validTargetProjectStatusCommand} from "./target-project-status-writer";
import {isReadableStagingProjectId} from "./target-project-id";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTOR=/^[A-Za-z0-9_.:@-]{1,120}$/;
export const projectStatusHttpEnabled=()=>[
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED",
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_WRITE_ENABLED",
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_PROJECT_STATUS_WRITE_ENABLED",
].every(name=>process.env[name]==="true");
export function projectStatusHttpConfig():StagingPersonalReadConfig|null{
  const stagingDirectory=process.env.AI_EXECUTIVE_TARGET_STAGING_DIRECTORY;
  const expectedRestoreGeneration=process.env.AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION;
  const ownerUserId=process.env.AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID;
  if(!stagingDirectory||!path.isAbsolute(stagingDirectory)||
    !expectedRestoreGeneration||!UUID.test(expectedRestoreGeneration)||
    !ownerUserId||!ACTOR.test(ownerUserId))return null;
  return {stagingDirectory,expectedRestoreGeneration,ownerUserId};
}
export function projectStatusHttpUnchanged(config:StagingPersonalReadConfig):boolean{
  const current=projectStatusHttpConfig();
  return projectStatusHttpEnabled()&&current?.stagingDirectory===config.stagingDirectory&&
    current.expectedRestoreGeneration===config.expectedRestoreGeneration&&
    current.ownerUserId===config.ownerUserId;
}
export const projectStatusHttpAnswer=(status:number,error:string):Response=>
  Response.json({error},{status,headers:{"cache-control":"no-store"}});
export const projectStatusHttpCommand=(value:unknown):TargetProjectStatusCommand|null=>
  validTargetProjectStatusCommand(value)&&isReadableStagingProjectId(value.projectId)?value:null;
