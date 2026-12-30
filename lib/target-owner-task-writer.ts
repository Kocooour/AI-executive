/**
 * One private task in "Nezařazeno" with its personal day and deadline, as the owner confirmed it in the
 * service assistant. All of it in one pinned BEGIN IMMEDIATE transaction. The server makes the task ID before
 * it asks for the confirmation, so the same command again finds the task instead of adding a second one.
 */
import {TARGET_STAGING_AUDIT_MAX_EVENTS,hasTargetInboxSchema} from "./target-store-bootstrap";
import {calendarTaskTitle} from "./calendar-task-suggestions";
import {isTargetStagingSessionTokenHash,lookupLiveTargetStagingSession} from "./target-staging-durable-session";
import {withPinnedTargetStagingWrite} from "./target-staging-pinned-write";
import {verifiedActor} from "./target-task-authenticated-read";
import type {TargetStagingReadCredential} from "./target-task-authenticated-read";
import type {TargetStagingReadStore} from "./target-task-staging-reader";
import {fingerprint} from "./target-task-staging-writer";
import {validTargetDueOn} from "./target-task-temporal-due-on-writer";
import {canWriteIsolatedTargetArea,targetStoreRestoreGeneration} from "./target-task-write-preflight";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export type OwnerTaskCommand={taskId:string;restoreGeneration:string;title:string;whenOn:string|null;dueOn:string|null};
export type OwnerTaskResult=
  |{ok:true;replayed?:true}
  |{ok:false;reason:"invalid_request"|"unauthorized"|"unavailable"|"session_revoked"|"resync_required"|"write_failed"};
const bad=(reason:Extract<OwnerTaskResult,{ok:false}>["reason"]):OwnerTaskResult=>({ok:false,reason});

export function validOwnerTaskCommand(value:unknown):value is OwnerTaskCommand{
  if(!value||typeof value!=="object"||Array.isArray(value))return false;
  const x=value as Record<string,unknown>;
  return Object.keys(x).sort().join(",")==="dueOn,restoreGeneration,taskId,title,whenOn"&&
    typeof x.taskId==="string"&&UUID.test(x.taskId)&&
    typeof x.restoreGeneration==="string"&&UUID.test(x.restoreGeneration)&&
    typeof x.title==="string"&&x.title!==""&&x.title===calendarTaskTitle(x.title)&&
    validTargetDueOn(x.whenOn)&&validTargetDueOn(x.dueOn);
}

export function writePreflightedOwnerTask(
  store:TargetStagingReadStore,credential:TargetStagingReadCredential,command:OwnerTaskCommand,
  durableSessionTokenHash?:string,
):OwnerTaskResult{
  if(!validOwnerTaskCommand(command))return bad("invalid_request");
  if(durableSessionTokenHash!==undefined&&!isTargetStagingSessionTokenHash(durableSessionTokenHash))
    return bad("unauthorized");
  return withPinnedTargetStagingWrite<OwnerTaskResult>(store,context=>{
    const {db}=context,actor=verifiedActor(db,credential,true),{taskId,title,whenOn,dueOn}=command;
    if(!actor)return bad("unauthorized");
    const sessionLive=()=>durableSessionTokenHash===undefined||
      lookupLiveTargetStagingSession(db,durableSessionTokenHash,Date.now())?.userId===actor;
    if(!sessionLive())return bad("session_revoked");
    if(targetStoreRestoreGeneration(db)?.toLowerCase()!==command.restoreGeneration)return bad("resync_required");
    const version=db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get() as {value:string}|undefined;
    const area=db.prepare(`SELECT id FROM areas WHERE owner_user_id=? AND kind='private'
      AND system_key='unassigned'`).get(actor) as {id:string}|undefined;
    if(!hasTargetInboxSchema(version?.value)||!area||!canWriteIsolatedTargetArea(db,actor,area.id,true))
      return bad("unavailable");
    // Only a repeated command knows this ID, also when the owner has moved, changed or deleted the task since.
    if(db.prepare("SELECT 1 FROM tasks WHERE id=? COLLATE NOCASE UNION ALL SELECT 1 FROM task_tombstones WHERE id=? COLLATE NOCASE")
      .get(taskId,taskId))return {ok:true,replayed:true};
    const events=(db.prepare("SELECT COUNT(*) AS n FROM change_log").get() as {n:number}).n;
    if(events>=TARGET_STAGING_AUDIT_MAX_EVENTS)return bad("unavailable");
    fingerprint(context.databaseFd);
    if(!context.stillPinned()||!context.noSidecars())return bad("unauthorized");
    db.prepare("INSERT INTO tasks(id,area_id,title,due_on) VALUES(?,?,?,?)").run(taskId,area.id,title,dueOn);
    if(whenOn)db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES(?,?,?)").run(actor,taskId,whenOn);
    // With a day or a deadline the owner has already sorted it; without them it waits in the Inbox like any new task.
    if(whenOn||dueOn)db.prepare(`UPDATE tasks SET triage_state='processed',triaged_at=?,triage_revision=triage_revision+1
      WHERE id=? AND triage_state='unprocessed'`).run(Date.now(),taskId);
    if(!sessionLive()||!context.stillPinned())return bad("session_revoked");
    return context.commit({kind:"task_create",payload:{}})?{ok:true}:bad("write_failed");
  },()=>bad("unauthorized"),()=>bad("write_failed"));
}
