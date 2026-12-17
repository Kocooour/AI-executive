/**
 * v28 project completion command (#529), staging only, default off.
 *
 * One authenticated pinned BEGIN IMMEDIATE transaction: live ACL for the project
 * Area and for EVERY affected task, restore generation, project CAS, idempotent
 * receipt, atomic multi-row write and a content-free journal intent. Any failed
 * check rolls the whole transaction back, so a rejection never has a partial effect.
 *
 * Rules: a project without open tasks completes with scope "project_only"; with
 * open tasks the caller must send scope "with_open_tasks" plus the digest of the
 * open set it showed the user. Undo is all-or-nothing and restores exactly the
 * tasks completed by the original command (never tasks that were already done).
 */
import {createHash} from "node:crypto";
import {isReadableStagingProjectId} from "./target-project-id";
import {
  PROJECT_STATUS_MAX_TASKS,actorMayWriteEveryTask,hasProjectStatusSchema,openTasksDigest,
  projectStatusReceiptKey,projectStatusRevision,readOpenProjectTasks,readProjectStatusRow,
} from "./target-project-status-core";
import {isTargetStagingSessionTokenHash,lookupLiveTargetStagingSession}
  from "./target-staging-durable-session";
import {withPinnedTargetStagingWrite} from "./target-staging-pinned-write";
import {verifiedActor} from "./target-task-authenticated-read";
import type {TargetStagingReadCredential} from "./target-task-authenticated-read";
import type {TargetStagingReadStore} from "./target-task-staging-reader";
import {fingerprint} from "./target-task-staging-writer";
import {canWriteIsolatedTargetArea,targetStoreRestoreGeneration}
  from "./target-task-write-preflight";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AREA=/^[A-Za-z0-9_.:@-]{1,120}$/;
const HEX64=/^[a-f0-9]{64}$/;

export interface TargetProjectStatusCommand {
  readonly commandId:string;
  readonly projectId:string;
  readonly status:"open"|"completed";
  readonly scope:"project_only"|"with_open_tasks";
  readonly expectedRevision:string;
  /** Only when completing: digest of the open task set the user saw. */
  readonly expectedOpenTasksDigest?:string;
  readonly writeAreaId:string;
  readonly restoreGeneration:string;
  /** Undo only: the exact committed completion this reverses. */
  readonly undoOf?:Omit<TargetProjectStatusCommand,"undoOf">;
}
export type TargetProjectStatusResult=
  | {ok:true;replayed?:true;taskCount?:number}
  | {ok:false;reason:"invalid_request"|"unauthorized"|"unavailable"|"stale_revision"|
      "idempotency_conflict"|"unchanged"|"write_failed"|"session_revoked"|
      "resync_required"|"write_area_mismatch"|"open_tasks_present"|"too_many_tasks"};

const denied=():TargetProjectStatusResult=>({ok:false,reason:"unauthorized"});
const failed=():TargetProjectStatusResult=>({ok:false,reason:"write_failed"});

export function validTargetProjectStatusCommand(input:unknown):input is TargetProjectStatusCommand{
  if(!input||typeof input!=="object"||Array.isArray(input))return false;
  const v=input as Record<string,unknown>;
  const undo=Object.prototype.hasOwnProperty.call(v,"undoOf");
  const digest=Object.prototype.hasOwnProperty.call(v,"expectedOpenTasksDigest");
  const base=["commandId","expectedRevision","projectId","restoreGeneration","scope","status","writeAreaId"];
  const expected=[...base,...(digest?["expectedOpenTasksDigest"]:[]),...(undo?["undoOf"]:[])].sort().join(",");
  if(Object.keys(v).sort().join(",")!==expected)return false;
  if(digest&&(v.status!=="completed"||typeof v.expectedOpenTasksDigest!=="string"||
    !HEX64.test(v.expectedOpenTasksDigest)))return false;
  if(v.status==="completed"&&!digest)return false;
  if(v.status==="open"&&v.scope!=="project_only")return false;
  if(undo){
    const p=v.undoOf;
    if(v.status!=="open"||!p||typeof p!=="object"||Array.isArray(p))return false;
    const o=p as Record<string,unknown>;
    if(o.status!=="completed"||Object.prototype.hasOwnProperty.call(o,"undoOf")||
      !validTargetProjectStatusCommand(o)||o.projectId!==v.projectId||
      o.writeAreaId!==v.writeAreaId||o.restoreGeneration!==v.restoreGeneration||
      o.commandId===v.commandId)return false;
  }
  return typeof v.commandId==="string"&&UUID.test(v.commandId)&&
    isReadableStagingProjectId(v.projectId)&&
    (v.status==="open"||v.status==="completed")&&
    (v.scope==="project_only"||v.scope==="with_open_tasks")&&
    typeof v.expectedRevision==="string"&&HEX64.test(v.expectedRevision)&&
    typeof v.writeAreaId==="string"&&AREA.test(v.writeAreaId)&&
    typeof v.restoreGeneration==="string"&&UUID.test(v.restoreGeneration);
}
export function projectStatusDigest(c:Omit<TargetProjectStatusCommand,"undoOf">&{undoOf?:unknown}):string{
  return createHash("sha256").update(JSON.stringify([
    "project-status-v1",c.projectId,c.status,c.scope,c.expectedRevision,
    c.expectedOpenTasksDigest??null,c.writeAreaId,c.restoreGeneration.toLowerCase(),
    c.undoOf?projectStatusDigest(c.undoOf as TargetProjectStatusCommand):null,
  ])).digest("hex");
}

type Receipt={receipt_key:string;request_digest:string;action:string;project_revision_after:number;task_count:number};

export function writePreflightedProjectStatus(
  store:TargetStagingReadStore,credential:TargetStagingReadCredential,
  command:TargetProjectStatusCommand,durableSessionTokenHash?:string,
):TargetProjectStatusResult{
  if(!validTargetProjectStatusCommand(command))return {ok:false,reason:"invalid_request"};
  if(durableSessionTokenHash!==undefined&&
    !isTargetStagingSessionTokenHash(durableSessionTokenHash))return denied();
  return withPinnedTargetStagingWrite<TargetProjectStatusResult>(store,context=>{
    const {db,databaseFd}=context;
    const actor=verifiedActor(db,credential,true);
    if(!actor)return denied();
    const sessionLive=():boolean=>{
      if(durableSessionTokenHash===undefined)return true;
      const live=lookupLiveTargetStagingSession(db,durableSessionTokenHash,Date.now());
      return live!==null&&live.userId===actor;
    };
    if(!sessionLive())return {ok:false,reason:"session_revoked"};
    if(!hasProjectStatusSchema(db))return {ok:false,reason:"unavailable"};
    if(targetStoreRestoreGeneration(db)!==command.restoreGeneration.toLowerCase())
      return {ok:false,reason:"resync_required"};
    const row=readProjectStatusRow(db,command.projectId);
    // Missing, foreign, viewer-only and unreadable projects are indistinguishable.
    if(!row||!canWriteIsolatedTargetArea(db,actor,row.areaId))return {ok:false,reason:"unavailable"};
    if(command.writeAreaId!==row.areaId)return {ok:false,reason:"write_area_mismatch"};

    const key=projectStatusReceiptKey(actor,command.projectId,command.commandId);
    const digest=projectStatusDigest(command);
    const prior=db.prepare("SELECT request_digest,task_count FROM project_status_receipts WHERE receipt_key=?")
      .get(key) as {request_digest:string;task_count:number}|undefined;
    if(prior)return prior.request_digest===digest
      ?{ok:true,replayed:true,taskCount:prior.task_count}:{ok:false,reason:"idempotency_conflict"};

    fingerprint(databaseFd);
    if(projectStatusRevision(db,command.projectId)!==command.expectedRevision)
      return {ok:false,reason:"stale_revision"};
    const now=Date.now();
    if(!Number.isSafeInteger(now)||now<=0)return failed();
    const generation=targetStoreRestoreGeneration(db);
    if(!generation)return failed();

    let action:"complete"|"reopen"|"undo";
    let tasks:{id:string;revision:number}[]=[];
    let originalKey:string|null=null;
    let restore:Map<string,string|null>=new Map();
    if(command.undoOf){
      action="undo";
      const original=command.undoOf;
      originalKey=projectStatusReceiptKey(actor,command.projectId,original.commandId);
      const origin=db.prepare("SELECT receipt_key,request_digest,action,project_revision_after,task_count FROM project_status_receipts WHERE receipt_key=?")
        .get(originalKey) as Receipt|undefined;
      if(!origin||origin.action!=="complete"||origin.request_digest!==projectStatusDigest(original))
        return {ok:false,reason:"stale_revision"};
      if(db.prepare("SELECT 1 FROM project_status_receipts WHERE undo_of_receipt_key=?").get(originalKey))
        return {ok:false,reason:"unchanged"};
      if(row.status!=="completed"||row.revision!==origin.project_revision_after)
        return {ok:false,reason:"stale_revision"};
      const children=db.prepare("SELECT task_id AS id,task_revision_after AS revision,prev_when_on AS prev FROM project_status_receipt_tasks WHERE receipt_key=? ORDER BY task_id COLLATE BINARY")
        .all(originalKey) as {id:string;revision:number;prev:string|null}[];
      for(const child of children){
        const t=db.prepare("SELECT status,revision,project_id AS projectId FROM tasks WHERE id=?")
          .get(child.id) as {status:string;revision:number;projectId:string|null}|undefined;
        // All-or-nothing: any later change to ANY recorded task rejects the whole Undo.
        if(!t||t.projectId!==command.projectId||t.status!=="completed"||t.revision!==child.revision)
          return {ok:false,reason:"stale_revision"};
      }
      tasks=children.map(c=>({id:c.id,revision:c.revision}));
      restore=new Map(children.map(c=>[c.id,c.prev]));
      if(!actorMayWriteEveryTask(db,actor,tasks))return {ok:false,reason:"unavailable"};
    }else if(command.status==="completed"){
      action="complete";
      if(row.status!=="open")return {ok:false,reason:"unchanged"};
      const open=readOpenProjectTasks(db,command.projectId);
      if(command.scope==="project_only"&&open.length>0)return {ok:false,reason:"open_tasks_present"};
      if(command.scope==="with_open_tasks"){
        if(openTasksDigest(open)!==command.expectedOpenTasksDigest)
          return {ok:false,reason:"stale_revision"};
        if(open.length>PROJECT_STATUS_MAX_TASKS)return {ok:false,reason:"too_many_tasks"};
        if(!actorMayWriteEveryTask(db,actor,open))return {ok:false,reason:"unavailable"};
        tasks=open;
      }else if(openTasksDigest(open)!==command.expectedOpenTasksDigest)
        return {ok:false,reason:"stale_revision"};
    }else{
      action="reopen";
      if(row.status!=="completed")return {ok:false,reason:"unchanged"};
    }
    if(!context.stillPinned()||!context.noSidecars())return denied();
    const count=db.prepare("SELECT COUNT(*) AS n FROM project_status_receipts").get() as {n:number};
    if(count.n>=8192)return failed();

    // --- the single atomic write ---
    const completing=action==="complete";
    const projectWrite=completing
      ?db.prepare("UPDATE projects SET status='completed',completed_at_ms=? WHERE id=? AND status='open'").run(now,command.projectId)
      :db.prepare("UPDATE projects SET status='open',completed_at_ms=NULL WHERE id=? AND status='completed'").run(command.projectId);
    if(projectWrite.changes!==1)return failed();
    const after=readProjectStatusRow(db,command.projectId);
    if(!after||after.revision!==row.revision+1)return failed();
    db.prepare(`INSERT INTO project_status_receipts(receipt_key,request_digest,actor_user_id,project_id,action,scope,
        undo_of_receipt_key,restore_generation,project_revision_before,project_revision_after,task_count,committed_at_ms)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(key,digest,actor,command.projectId,action,command.scope,originalKey,generation,
        row.revision,after.revision,tasks.length,now);
    for(const task of tasks){
      if(completing){
        // The actor's own plan is deleted by the reconcile trigger; remember it.
        const plan=db.prepare("SELECT when_on AS d FROM personal_task_plans WHERE user_id=? AND task_id=?")
          .get(actor,task.id) as {d:string}|undefined;
        if(db.prepare("UPDATE tasks SET status='completed',completed_at_ms=? WHERE id=? AND status='open'")
          .run(now,task.id).changes!==1)return failed();
        const t=db.prepare("SELECT revision FROM tasks WHERE id=?").get(task.id) as {revision:number}|undefined;
        if(!t||t.revision!==task.revision+1)return failed();
        db.prepare("INSERT INTO project_status_receipt_tasks(receipt_key,task_id,task_revision_after,prev_when_on) VALUES (?,?,?,?)")
          .run(key,task.id,t.revision,plan?.d??null);
      }else{
        if(db.prepare("UPDATE tasks SET status='open',completed_at_ms=NULL WHERE id=? AND status='completed'")
          .run(task.id).changes!==1)return failed();
        const day=restore.get(task.id)??null;
        if(day!==null)
          db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES (?,?,?)").run(actor,task.id,day);
      }
    }
    if(!sessionLive()||!context.stillPinned())return {ok:false,reason:"session_revoked"};
    const confirmed=context.commit({kind:"project_status",payload:{receiptHash:key,n:tasks.length}});
    return confirmed?{ok:true,taskCount:tasks.length}:failed();
  },denied,failed,1_000);
}
