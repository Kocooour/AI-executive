/** v28 shared project status helpers: CAS token, open-task digest and the
 * atomic auto-reopen used by task-adding writers. No HTTP and no I/O. */
import {createHash} from "node:crypto";
import type {DatabaseSync} from "node:sqlite";
import {TARGET_PROJECT_STATUS_MAX_TASKS} from "./target-project-status-schema";
import {canEditIsolatedTargetTaskTitle,canWriteIsolatedTargetArea,
  targetStoreRestoreGeneration} from "./target-task-write-preflight";

export const PROJECT_STATUS_MAX_TASKS=TARGET_PROJECT_STATUS_MAX_TASKS;
const sha=(value:unknown):string=>createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function hasProjectStatusSchema(db:DatabaseSync):boolean{
  try{
    return (db.prepare("SELECT value FROM metadata WHERE key='schema_version'")
      .get() as {value:string}|undefined)?.value==="28";
  }catch{return false;}
}
export const projectStatusReceiptKey=(actor:string,projectId:string,commandId:string):string=>
  sha(["lumi:project-status",actor,projectId,commandId.toLowerCase()]);
export const projectAutoReopenReceiptKey=(actor:string,projectId:string,taskKey:string):string=>
  sha(["lumi:project-auto-reopen",actor,projectId,taskKey]);

/** True when the task command `taskKey` auto-reopened the project. The auto-reopen receipt is
 * immutable, so an idempotent replay or a later receipt read reports the same reopen as the original. */
export function projectAutoReopenedBy(db:DatabaseSync,actor:string,projectId:string|null,taskKey:string):boolean{
  if(!projectId||!hasProjectStatusSchema(db))return false;
  return db.prepare("SELECT 1 FROM project_status_receipts WHERE receipt_key=? AND action='auto_reopen' AND project_id=?")
    .get(projectAutoReopenReceiptKey(actor,projectId,taskKey),projectId)!==undefined;
}

export type ProjectStatusRow={
  id:string;areaId:string;areaKind:"private"|"shared";status:"open"|"completed";
  completedAtMs:number|null;revision:number;policyRevision:number;
};
export function readProjectStatusRow(db:DatabaseSync,projectId:string):ProjectStatusRow|null{
  const row=db.prepare(`SELECT p.id AS id,a.id AS areaId,a.kind AS areaKind,p.status AS status,
      p.completed_at_ms AS completedAtMs,p.revision AS revision,a.policy_revision AS policyRevision
    FROM projects p JOIN areas a ON a.id=p.area_id WHERE p.id=?`).get(projectId) as ProjectStatusRow|undefined;
  if(!row||(row.status!=="open"&&row.status!=="completed")||
    !Number.isSafeInteger(row.revision)||row.revision<0||
    !Number.isSafeInteger(row.policyRevision)||row.policyRevision<0)return null;
  return row;
}
/** CAS token: project identity, status, revision, Area and policy epoch. */
export function projectStatusRevision(db:DatabaseSync,projectId:string):string|null{
  const row=readProjectStatusRow(db,projectId);
  const generation=targetStoreRestoreGeneration(db);
  return row&&generation?sha(["lumi:project-status-cas:v1",generation,row.id,row.areaId,
    row.areaKind,row.status,row.revision,row.policyRevision]):null;
}
export type OpenTask={id:string;revision:number};
export function readOpenProjectTasks(db:DatabaseSync,projectId:string):OpenTask[]{
  return db.prepare("SELECT id,revision FROM tasks WHERE project_id=? AND status='open' ORDER BY id COLLATE BINARY ASC")
    .all(projectId) as OpenTask[];
}
export const openTasksDigest=(tasks:readonly OpenTask[]):string=>
  sha(["lumi:project-open-tasks:v1",tasks.map(t=>[t.id,t.revision])]);

/** Server-derived, actor-scoped preview. Null unless the actor may WRITE the project's Area. */
export type ProjectStatusPreview={
  expectedRevision:string;status:"open"|"completed";openTaskCount:number;
  openTasksDigest:string;tooManyTasks:boolean;writeAreaId:string;
};
export function readProjectStatusPreview(
  db:DatabaseSync,actor:string,projectId:string,
):ProjectStatusPreview|null{
  try{
    if(!hasProjectStatusSchema(db))return null;
    const row=readProjectStatusRow(db,projectId);
    if(!row||!canWriteIsolatedTargetArea(db,actor,row.areaId))return null;
    const revision=projectStatusRevision(db,projectId);
    if(!revision)return null;
    const open=readOpenProjectTasks(db,projectId);
    return {expectedRevision:revision,status:row.status,openTaskCount:open.length,
      openTasksDigest:openTasksDigest(open),
      tooManyTasks:open.length>PROJECT_STATUS_MAX_TASKS,writeAreaId:row.areaId};
  }catch{return null;}
}

/** Every open task of the project must be writable by the actor (owner or editor/admin). */
export function actorMayWriteEveryTask(
  db:DatabaseSync,actor:string,tasks:readonly OpenTask[],
):boolean{
  return tasks.every(t=>canEditIsolatedTargetTaskTitle(db,actor,t.id));
}

/**
 * A task is being added to a project. A COMPLETED project reopens in the same
 * transaction (owner decision 2026-12-06). Reopening needs the same write right
 * as adding the task (Area owner or editor/admin); if it is absent the caller
 * must abort and roll back so no half-reopened state exists.
 * Returns "none" (nothing to do), "reopened" or "denied".
 */
export function reopenCompletedProjectForTask(
  db:DatabaseSync,actor:string,projectId:string,taskKey:string,now:number,
):"none"|"reopened"|"denied"{
  if(!hasProjectStatusSchema(db))return "none";
  const row=readProjectStatusRow(db,projectId);
  if(!row)return "denied";
  if(row.status==="open")return "none";
  if(!canWriteIsolatedTargetArea(db,actor,row.areaId))return "denied";
  const generation=targetStoreRestoreGeneration(db);
  if(!generation||!Number.isSafeInteger(now)||now<=0)return "denied";
  if(db.prepare("UPDATE projects SET status='open',completed_at_ms=NULL WHERE id=? AND status='completed'")
    .run(projectId).changes!==1)return "denied";
  const after=readProjectStatusRow(db,projectId);
  if(!after||after.revision!==row.revision+1)return "denied";
  const key=projectAutoReopenReceiptKey(actor,projectId,taskKey);
  if(db.prepare(`INSERT INTO project_status_receipts(receipt_key,request_digest,actor_user_id,project_id,
      action,scope,undo_of_receipt_key,restore_generation,project_revision_before,project_revision_after,
      task_count,committed_at_ms) VALUES (?,?,?,?,'auto_reopen','project_only',NULL,?,?,?,0,?)`)
    .run(key,sha(["lumi:project-auto-reopen-digest",projectId,taskKey]),actor,projectId,generation,
      row.revision,after.revision,now).changes!==1)return "denied";
  return "reopened";
}
