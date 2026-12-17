/** Default-off v28 planning reads (defer load + Someday list): shared guards. */
import path from "node:path";
import type {StagingPersonalReadConfig} from "./target-staging-read-process";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTOR=/^[A-Za-z0-9_.:@-]{1,120}$/;
export const planningHttpEnabled=()=>[
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED",
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_DEFER_LOAD_ENABLED",
].every(name=>process.env[name]==="true");
export function planningHttpConfig():StagingPersonalReadConfig|null{
  const stagingDirectory=process.env.AI_EXECUTIVE_TARGET_STAGING_DIRECTORY;
  const expectedRestoreGeneration=process.env.AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION;
  const ownerUserId=process.env.AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID;
  if(!stagingDirectory||!path.isAbsolute(stagingDirectory)||
    !expectedRestoreGeneration||!UUID.test(expectedRestoreGeneration)||
    !ownerUserId||!ACTOR.test(ownerUserId))return null;
  return {stagingDirectory,expectedRestoreGeneration,ownerUserId};
}
export function planningHttpUnchanged(config:StagingPersonalReadConfig):boolean{
  const current=planningHttpConfig();
  return planningHttpEnabled()&&current?.stagingDirectory===config.stagingDirectory&&
    current.expectedRestoreGeneration===config.expectedRestoreGeneration&&
    current.ownerUserId===config.ownerUserId;
}
export const planningHttpAnswer=(status:number,error:string):Response=>
  Response.json({error},{status,headers:{"cache-control":"no-store"}});
