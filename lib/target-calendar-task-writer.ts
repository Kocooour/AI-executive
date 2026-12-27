/**
 * #573: accept a calendar event as one private task, decide "not a task", and Undo either.
 *
 * One pinned BEGIN IMMEDIATE transaction writes the task, its personal day, the triage state and the
 * decision row together. The event itself is read by the HTTP parent from the calendar cache and passed
 * in; the browser never supplies a title or a day. The day is computed here, from the owner's own
 * profile time zone in the same transaction. Nothing here can write to a calendar.
 */
import {randomUUID} from "node:crypto";
import type {DatabaseSync} from "node:sqlite";
import {localDay} from "./calendar-decisions";
import {addDays,calendarTaskTitle,eventDays,eventEnded,taskDay} from "./calendar-task-suggestions";
import type {CalendarTaskDecision} from "./calendar-task-suggestions";
import {CALENDAR_TASK_KEEP_DAYS,CALENDAR_TASK_MAX_ROWS,calendarTaskRowKey,readCalendarTaskRows}
  from "./target-calendar-task-metadata";
import type {CalendarTaskRow} from "./target-calendar-task-metadata";
import {readTargetAttentionProfileZone} from "./target-attention-profile-zone";
import {deleteTargetTaskRowLocked,targetTaskDeleteReceiptDigest,targetTaskDeleteReceiptKey}
  from "./target-task-delete-writer";
import {isTargetStagingSessionTokenHash,lookupLiveTargetStagingSession} from "./target-staging-durable-session";
import {withPinnedTargetStagingWrite} from "./target-staging-pinned-write";
import {TARGET_STAGING_AUDIT_MAX_EVENTS,hasTargetInboxSchema} from "./target-store-bootstrap";
import {verifiedActor} from "./target-task-authenticated-read";
import type {TargetStagingReadCredential} from "./target-task-authenticated-read";
import type {TargetStagingReadStore} from "./target-task-staging-reader";
import {fingerprint} from "./target-task-staging-writer";
import {canEditIsolatedTargetTaskTitle,canWriteIsolatedTargetArea,targetStoreRestoreGeneration,
  targetTaskWriteRevision} from "./target-task-write-preflight";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HEX=/^[a-f0-9]{64}$/;

type Base={commandId:string;restoreGeneration:string;eventKey:string;expectedRevision:number};
export type CalendarTaskCommand=
  /** `day` is what the owner was shown; it is only compared with the day computed here. */
  |Base&{action:"accept";title:string;day:string;startMs:number;endMs:number;allDay:boolean}
  /** `eventKey` is the series key when `scope` is "series". */
  |Base&{action:"dismiss";scope:"event"|"series";startMs:number;endMs:number;allDay:boolean}
  |Base&{action:"undo"};
export type CalendarTaskResult=
  |{ok:true;revision:number;taskId:string|null;replayed?:true}
  |{ok:false;reason:"invalid_request"|"unauthorized"|"unavailable"|"stale_revision"|"event_changed"|
      "task_changed"|"idempotency_conflict"|"session_revoked"|"resync_required"|"write_failed"};
const FIELDS={accept:"action,allDay,commandId,day,endMs,eventKey,expectedRevision,restoreGeneration,startMs,title",
  dismiss:"action,allDay,commandId,endMs,eventKey,expectedRevision,restoreGeneration,scope,startMs",
  undo:"action,commandId,eventKey,expectedRevision,restoreGeneration"} as const;

export function validCalendarTaskCommand(value:unknown):value is CalendarTaskCommand{
  if(!value||typeof value!=="object"||Array.isArray(value))return false;
  const x=value as Record<string,unknown>;
  if(x.action!=="accept"&&x.action!=="dismiss"&&x.action!=="undo")return false;
  if(Object.keys(x).sort().join(",")!==FIELDS[x.action]||
     typeof x.commandId!=="string"||!UUID.test(x.commandId)||
     typeof x.restoreGeneration!=="string"||!UUID.test(x.restoreGeneration)||
     typeof x.eventKey!=="string"||!HEX.test(x.eventKey)||
     typeof x.expectedRevision!=="number"||!Number.isSafeInteger(x.expectedRevision)||x.expectedRevision<0)
    return false;
  if(x.action==="undo")return true;
  return typeof x.allDay==="boolean"&&Number.isSafeInteger(x.startMs)&&Number.isSafeInteger(x.endMs)&&
    (x.action==="dismiss"?x.scope==="event"||x.scope==="series"
      :typeof x.day==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(x.day)&&typeof x.title==="string"&&x.title!==""&&x.title===calendarTaskTitle(x.title));
}
const bad=(reason:Extract<CalendarTaskResult,{ok:false}>["reason"]):CalendarTaskResult=>({ok:false,reason});

type LiveTask={revision:number;triage_revision:number;triage_state:string;status:string;
  plan_revision:number|null;when_on:string|null};
const liveTask=(db:DatabaseSync,actor:string,taskId:string):LiveTask|undefined=>
  db.prepare(`SELECT t.revision,t.triage_revision,t.triage_state,t.status,
      p.revision AS plan_revision,p.when_on FROM tasks t
      LEFT JOIN personal_task_plans p ON p.task_id=t.id AND p.user_id=?
      WHERE t.id=?`).get(actor,taskId) as LiveTask|undefined;
/** Whether the event still has its task, even one the owner can no longer open. A task deleted later
 * counts as "not a task": the owner has already decided, so the event is not suggested again. */
const taskExists=(db:DatabaseSync,row:CalendarTaskRow):boolean=>
  row.taskId!==null&&db.prepare("SELECT 1 FROM tasks WHERE id=?").get(row.taskId)!==undefined;

/** The actor's decisions, inside the caller's snapshot. Null fails closed. */
export function readCalendarTaskDecisions(db:DatabaseSync,actor:string):
  {timeZone:string;decisions:CalendarTaskDecision[]}|null{
  const zone=readTargetAttentionProfileZone(db,actor),rows=readCalendarTaskRows(db);
  if(!zone||!rows)return null;
  return {timeZone:zone.timeZone,decisions:rows.filter(row=>row.actor===actor).map(row=>{
    const exists=taskExists(db,row);
    return {eventKey:row.eventKey,revision:row.revision,commandId:row.commandId,
      taskId:exists&&canEditIsolatedTargetTaskTitle(db,actor,row.taskId as string,false)?row.taskId:null,
      state:row.state==="task"&&!exists?"not_task" as const:row.state};
  })};
}

/** Inserts the task exactly as confirmed: private, no deadline, already processed, planned for `whenOn`. */
function insertTask(db:DatabaseSync,actor:string,title:string,whenOn:string,now:number):
  {taskId:string;after:NonNullable<CalendarTaskRow["after"]>}|null{
  const area=db.prepare(`SELECT id FROM areas WHERE owner_user_id=? AND kind='private'
    AND system_key='unassigned'`).get(actor) as {id:string}|undefined;
  if(!area||!canWriteIsolatedTargetArea(db,actor,area.id,true))return null;
  const events=(db.prepare("SELECT COUNT(*) AS n FROM change_log").get() as {n:number}).n;
  if(events>=TARGET_STAGING_AUDIT_MAX_EVENTS)return null;
  const taskId=randomUUID();
  if(db.prepare("SELECT 1 FROM tasks WHERE id=? UNION ALL SELECT 1 FROM task_tombstones WHERE id=?")
    .get(taskId,taskId))return null;
  db.prepare("INSERT INTO tasks(id,area_id,title) VALUES(?,?,?)").run(taskId,area.id,title);
  db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES(?,?,?)").run(actor,taskId,whenOn);
  // A trigger requires every task to be inserted unprocessed; the owner has just confirmed this one.
  db.prepare(`UPDATE tasks SET triage_state='processed',triaged_at=?,triage_revision=triage_revision+1
    WHERE id=? AND triage_state='unprocessed'`).run(now,taskId);
  const row=liveTask(db,actor,taskId);
  if(!row||row.status!=="open"||row.triage_state!=="processed"||row.when_on!==whenOn||
     row.plan_revision===null)return null;
  return {taskId,after:{taskRevision:row.revision,triageRevision:row.triage_revision,
    planRevision:row.plan_revision,whenOn}};
}
const unchanged=(task:LiveTask|undefined,after:NonNullable<CalendarTaskRow["after"]>):boolean=>
  task!==undefined&&task.status==="open"&&task.triage_state==="processed"&&
  task.revision===after.taskRevision&&task.triage_revision===after.triageRevision&&
  task.plan_revision===after.planRevision&&task.when_on===after.whenOn;

/** Drops decisions about events long past. An open task keeps its row, so an event moved far ahead
 * cannot be suggested a second time. */
function prune(db:DatabaseSync,rows:readonly CalendarTaskRow[],keepKey:string,today:string):number{
  const limit=addDays(today,-CALENDAR_TASK_KEEP_DAYS);
  let left=rows.length;
  for(const row of rows){
    if(row.endsOn===null||row.endsOn>=limit||row.eventKey===keepKey)continue;
    if(row.taskId!==null&&(db.prepare("SELECT status FROM tasks WHERE id=?").get(row.taskId) as
      {status:string}|undefined)?.status==="open")continue;
    db.prepare("DELETE FROM metadata WHERE key=?").run(calendarTaskRowKey(row.actor,row.eventKey));
    left--;
  }
  return left;
}

type Locked=Extract<CalendarTaskResult,{ok:false}>|
  {ok:true;revision:number;taskId:string|null;replayed?:true;kind?:"task_create"|"delete"|"task_triage"};
function applyLocked(db:DatabaseSync,actor:string,command:CalendarTaskCommand,now:number):Locked{
  const fail=(reason:Extract<CalendarTaskResult,{ok:false}>["reason"]):Locked=>({ok:false,reason});
  const generation=targetStoreRestoreGeneration(db);
  if(!generation||generation.toLowerCase()!==command.restoreGeneration)return fail("resync_required");
  const version=db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get() as {value:string}|undefined;
  const zone=readTargetAttentionProfileZone(db,actor),rows=readCalendarTaskRows(db);
  if(!hasTargetInboxSchema(version?.value)||!zone||!rows)return fail("unavailable");
  const row=rows.find(item=>item.actor===actor&&item.eventKey===command.eventKey);
  const outcome={accept:"task",dismiss:"not_task",undo:"undone"} as const;
  // The same command again (a retry after a lost response) reports the first result.
  if(row?.commandId===command.commandId)return row.state===outcome[command.action]
    ?{ok:true,replayed:true,revision:row.revision,taskId:row.taskId}:fail("idempotency_conflict");
  if((row?.revision??0)!==command.expectedRevision)return fail("stale_revision");

  let next:Pick<CalendarTaskRow,"scope"|"state"|"taskId"|"endsOn"|"after">;
  let kind:"task_create"|"delete"|"task_triage"="task_triage";
  const today=localDay(now,zone.timeZone);
  if(command.action==="undo"){
    if(!row||row.state==="undone")return fail("stale_revision");
    // A task deleted meanwhile leaves only the decision to take back.
    if(taskExists(db,row)){
      const taskId=row.taskId as string;
      if(!canEditIsolatedTargetTaskTitle(db,actor,taskId,true)||
         !unchanged(liveTask(db,actor,taskId),row.after as NonNullable<CalendarTaskRow["after"]>))
        return fail("task_changed");
      const expectedRevision=targetTaskWriteRevision(db,taskId);
      const area=db.prepare("SELECT area_id AS id FROM tasks WHERE id=?").get(taskId) as {id:string|null};
      if(!expectedRevision||!area.id)return fail("task_changed");
      const request={commandId:command.commandId,taskId,expectedRevision,writeAreaId:area.id,
        restoreGeneration:command.restoreGeneration};
      if(!deleteTargetTaskRowLocked(db,actor,{taskId,expectedRevision,restoreGeneration:generation,
        receiptKey:targetTaskDeleteReceiptKey(actor,taskId,command.commandId),
        receiptDigest:targetTaskDeleteReceiptDigest(request)}))return fail("write_failed");
      kind="delete";
    }
    next={scope:row.scope,state:"undone",taskId:null,endsOn:row.endsOn,after:null};
  }else{
    // An event which already has its task cannot get a second one, nor be dismissed under it.
    if(row&&taskExists(db,row))return fail("stale_revision");
    const days=eventDays(command,zone.timeZone);
    if(!days)return fail("invalid_request");
    if(eventEnded(command,zone.timeZone,now))return fail("event_changed");
    if(command.action==="dismiss")next={scope:command.scope,state:"not_task",taskId:null,
      endsOn:command.scope==="series"?null:days.last,after:null};
    else{
      // The profile time zone or the date changed since the owner saw the suggestion.
      if(command.day!==taskDay(command,zone.timeZone,now))return fail("event_changed");
      const created=insertTask(db,actor,command.title,command.day,now);
      if(!created)return fail("write_failed");
      kind="task_create";
      next={scope:"event",state:"task",endsOn:days.last,...created};
    }
    if(row&&row.scope!==next.scope)return fail("invalid_request");
  }
  const left=prune(db,rows,command.eventKey,today);
  if(!row&&left>=CALENDAR_TASK_MAX_ROWS)return fail("write_failed");
  const revision=(row?.revision??0)+1;
  const value:CalendarTaskRow={v:1,actor,eventKey:command.eventKey,...next,
    commandId:command.commandId,revision,updatedAtMs:now};
  const key=calendarTaskRowKey(actor,command.eventKey);
  if(row)db.prepare("UPDATE metadata SET value=? WHERE key=?").run(JSON.stringify(value),key);
  else db.prepare("INSERT INTO metadata(key,value) VALUES(?,?)").run(key,JSON.stringify(value));
  // Never commit a row the store's own preflight would later refuse.
  if(!readCalendarTaskRows(db))return fail("write_failed");
  return {ok:true,revision,taskId:next.taskId,kind};
}

export function writePreflightedCalendarTask(
  store:TargetStagingReadStore,credential:TargetStagingReadCredential,command:CalendarTaskCommand,
  durableSessionTokenHash?:string,
):CalendarTaskResult{
  if(!validCalendarTaskCommand(command))return bad("invalid_request");
  if(durableSessionTokenHash!==undefined&&!isTargetStagingSessionTokenHash(durableSessionTokenHash))
    return bad("unauthorized");
  return withPinnedTargetStagingWrite<CalendarTaskResult>(store,context=>{
    const {db}=context,actor=verifiedActor(db,credential,true);
    if(!actor)return bad("unauthorized");
    const sessionLive=()=>durableSessionTokenHash===undefined||
      lookupLiveTargetStagingSession(db,durableSessionTokenHash,Date.now())?.userId===actor;
    if(!sessionLive())return bad("session_revoked");
    fingerprint(context.databaseFd);
    if(!context.stillPinned()||!context.noSidecars())return bad("unauthorized");
    // Any failure below returns without a commit, which rolls back the task and the decision together.
    const result=applyLocked(db,actor,command,Date.now());
    if(result.ok===false||!result.kind)return result;
    if(!sessionLive()||!context.stillPinned())return bad("session_revoked");
    if(!context.commit({kind:result.kind,payload:{}}))return bad("write_failed");
    return {ok:true,revision:result.revision,taskId:result.taskId};
  },()=>bad("unauthorized"),()=>bad("write_failed"));
}
