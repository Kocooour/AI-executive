/** Tasks the owner adds through the service assistant: the switch, the write and what is said about it. */
import type {StagingPersonalReadConfig} from "./target-staging-read-process";
import {runStagingWriteChild} from "./target-staging-title-http-process";
import type {OwnerTaskCommand} from "./target-owner-task-writer";
import {describeTask,type OwnerTask} from "./service-task-command";

export const serviceTasksEnabled=()=>["AI_EXECUTIVE_SERVICE_TASKS_ENABLED","AI_EXECUTIVE_TARGET_STAGING_HTTP_WRITE_ENABLED"]
  .every(flag=>process.env[flag]==="true");
export const TASK_NOT_ADDED="Úkol jsem nepřidala, zápis úkolů je teď vypnutý nebo nedostupný.";

const UNCERTAIN="Nevím, jestli se úkol uložil, radši to zkontroluj v aplikaci.";

/** Saves the task and says what happened. A lost answer is asked for once more: the same ID cannot add it twice. */
export async function addOwnerTask(config:StagingPersonalReadConfig,task:OwnerTask,mayWrite:()=>boolean):Promise<string>{
  const command:OwnerTaskCommand={...task,restoreGeneration:config.expectedRestoreGeneration.toLowerCase()};
  for(let attempt=0;attempt<2;attempt++){
    // After a lost answer a refusal says nothing about the first attempt.
    if(!mayWrite()||!serviceTasksEnabled())return attempt?UNCERTAIN:TASK_NOT_ADDED;
    const result=await runStagingWriteChild(config,"target-staging-owner-task-child.mjs",JSON.stringify(command)) as
      {ok?:unknown;reason?:unknown}|null;
    if(result?.ok===true)return `Přidala jsem ${describeTask(task)}.`;
    if(result?.ok===false&&result.reason!=="write_failed")return attempt?UNCERTAIN:TASK_NOT_ADDED;
  }
  return UNCERTAIN;
}
