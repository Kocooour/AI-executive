/** #573: strict parsing of the two short-lived calendar-task children. */
import {readStagingCalendarTasksInChild} from "./target-staging-read-process";
import type {StagingPersonalReadConfig} from "./target-staging-read-process";
import {logStagingFailure} from "./target-staging-failure-log";
import {runStagingWriteChild} from "./target-staging-title-http-process";
import type {CalendarTaskDecision} from "./calendar-task-suggestions";
import type {CalendarTaskCommand,CalendarTaskResult} from "./target-calendar-task-writer";

const HEX=/^[a-f0-9]{64}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const REASONS=new Set(["invalid_request","unauthorized","unavailable","stale_revision","event_changed",
  "task_changed","idempotency_conflict","session_revoked","resync_required","write_failed"]);
const object=(v:unknown):v is Record<string,unknown>=>Boolean(v)&&typeof v==="object"&&!Array.isArray(v);
const keys=(v:Record<string,unknown>)=>Object.keys(v).sort().join(",");
const revision=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0;
const task=(v:unknown):v is string|null=>v===null||(typeof v==="string"&&UUID.test(v));

export type CalendarTaskDecisions={timeZone:string;decisions:Map<string,CalendarTaskDecision>};
export function parseCalendarTaskDecisions(value:unknown):CalendarTaskDecisions|null{
  if(!object(value)||keys(value)!=="decisions,timeZone"||typeof value.timeZone!=="string"||
     !value.timeZone||value.timeZone.length>128||!Array.isArray(value.decisions))return null;
  const decisions=new Map<string,CalendarTaskDecision>();
  for(const item of value.decisions){
    if(!object(item)||keys(item)!=="commandId,eventKey,revision,state,taskId"||typeof item.eventKey!=="string"||
       !HEX.test(item.eventKey)||!revision(item.revision)||!task(item.taskId)||
       typeof item.commandId!=="string"||!UUID.test(item.commandId)||
       (item.state!=="task"&&item.state!=="not_task"&&item.state!=="undone")||
       (item.state!=="task"&&item.taskId!==null)||decisions.has(item.eventKey))return null;
    decisions.set(item.eventKey,{eventKey:item.eventKey,revision:item.revision,state:item.state,taskId:item.taskId,
      commandId:item.commandId});
  }
  return {timeZone:value.timeZone,decisions};
}
export function parseCalendarTaskResult(value:unknown):CalendarTaskResult|null{
  if(!object(value))return null;
  if(value.ok===true&&(keys(value)==="ok,revision,taskId"||
      (keys(value)==="ok,replayed,revision,taskId"&&value.replayed===true))&&
     revision(value.revision)&&task(value.taskId))
    return {ok:true,revision:value.revision,taskId:value.taskId,
      ...(value.replayed===true?{replayed:true as const}:{})};
  if(value.ok===false&&keys(value)==="ok,reason"&&typeof value.reason==="string"&&REASONS.has(value.reason))
    return {ok:false,reason:value.reason as Extract<CalendarTaskResult,{ok:false}>["reason"]};
  return null;
}
export async function readCalendarTaskDecisionsInChild(config:StagingPersonalReadConfig):Promise<CalendarTaskDecisions|null>{
  const payload=await readStagingCalendarTasksInChild(config);
  const result=parseCalendarTaskDecisions(payload);
  if(payload!==null&&!result)logStagingFailure("calendar_tasks_read","invalid_child_dto");
  return result;
}
export async function writeCalendarTaskInChild(config:StagingPersonalReadConfig,command:CalendarTaskCommand):
  Promise<CalendarTaskResult|null>{
  return parseCalendarTaskResult(await runStagingWriteChild(
    config,"target-staging-calendar-tasks-write-child.mjs",JSON.stringify(command)));
}
