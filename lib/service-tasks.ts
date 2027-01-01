/** Tasks the owner adds through the service assistant: the switch, the write and what is said about it. */
import type {StagingPersonalReadConfig} from "./target-staging-read-process";
import {runStagingWriteChild} from "./target-staging-title-http-process";
import type {OwnerTaskCommand} from "./target-owner-task-writer";
import {describeTask,type OwnerTask} from "./service-task-command";

export const serviceTasksEnabled=()=>["AI_EXECUTIVE_SERVICE_TASKS_ENABLED","AI_EXECUTIVE_TARGET_STAGING_HTTP_WRITE_ENABLED"]
  .every(flag=>process.env[flag]==="true");
export const TASK_NOT_ADDED="Úkol jsem nepřidala, zápis úkolů je teď vypnutý nebo nedostupný.";

const UNCERTAIN="Nevím, jestli se úkol uložil, radši to zkontroluj v aplikaci.";

/** The view the task appears in: it goes by the earlier of its two dates, and Nadcházející reaches seven days ahead. */
export function whereToFind({whenOn,dueOn}:Pick<OwnerTask,"whenOn"|"dueOn">,now=new Date()):string{
  const day=[whenOn,dueOn].filter(Boolean).sort()[0];
  if(!day)return "Najdeš ho v Doručených.";
  const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Prague",year:"numeric",month:"2-digit",day:"2-digit"}).format(now);
  const ahead=(Date.parse(day+"T00:00:00Z")-Date.parse(today+"T00:00:00Z"))/86400000;
  return ahead<=1?"Najdeš ho v Mém plánu.":ahead<=7?"Najdeš ho v Nadcházejících.":"V Nadcházejících se ukáže týden předem.";
}

/** Saves the task and says what happened. A lost answer is asked for once more: the same ID cannot add it twice. */
export async function addOwnerTask(config:StagingPersonalReadConfig,task:OwnerTask,mayWrite:()=>boolean):Promise<string>{
  const command:OwnerTaskCommand={...task,restoreGeneration:config.expectedRestoreGeneration.toLowerCase()};
  for(let attempt=0;attempt<2;attempt++){
    // After a lost answer a refusal says nothing about the first attempt.
    if(!mayWrite()||!serviceTasksEnabled())return attempt?UNCERTAIN:TASK_NOT_ADDED;
    const result=await runStagingWriteChild(config,"target-staging-owner-task-child.mjs",JSON.stringify(command)) as
      {ok?:unknown;reason?:unknown}|null;
    if(result?.ok===true)return `Přidala jsem ${describeTask(task)}. ${whereToFind(task)}`;
    if(result?.ok===false&&result.reason!=="write_failed")return attempt?UNCERTAIN:TASK_NOT_ADDED;
  }
  return UNCERTAIN;
}
