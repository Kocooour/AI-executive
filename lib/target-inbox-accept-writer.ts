/**
 * C-3b: atomic Inbox Accept/Undo on canonical pinned target SQLite.
 *
 * Deliberately NOT attached to HTTP/UI until the cross-process AI consent and
 * live-release gates are complete. AI proposals are explicitly rejected here;
 * a later integration must add the external revoke/target consent lock before
 * enabling them. Rule proposals can be accepted only with a valid sealed
 * displayed action, not regenerated AI/rule content.
 *
 * Both entry points use one pinned BEGIN IMMEDIATE transaction and one
 * content-free target journal intent. Receipts live in bounded namespaced
 * target metadata (v27) because the v27 C-3a receipts cannot represent
 * compound task relocation + triage revisions. Do not reuse those receipts.
 */
import {projectAutoReopenedBy,reopenCompletedProjectForTask} from "./target-project-status-core";
import {readPersonalSomeday} from "./target-personal-someday";
import {createHash} from "node:crypto";
import type {DatabaseSync} from "node:sqlite";
import type {TargetStagingReadStore} from "./target-task-staging-reader";
import type {TargetStagingReadCredential} from "./target-task-authenticated-read";
import {verifiedActor} from "./target-task-authenticated-read";
import {withPinnedTargetStagingWrite} from "./target-staging-pinned-write";
import {fingerprint} from "./target-task-staging-writer";
import {lookupLiveTargetStagingSession,isTargetStagingSessionTokenHash}
  from "./target-staging-durable-session";
import {canEditIsolatedTargetTaskTitle,canWriteIsolatedTargetArea,
  targetStoreRestoreGeneration} from "./target-task-write-preflight";
import {readAuthorizedInboxSuggestionSnapshot}
  from "./target-inbox-suggestion-snapshot";
import {unsealInboxDisplayedAction,inboxLocalDate}
  from "./target-inbox-suggestion-commitment";
import {readTargetAttentionProfileZone} from "./target-attention-profile-zone";
import type {InboxSuggestedChanges} from "./target-inbox-suggestions";
import {inboxC3bSessionBinding} from "./target-inbox-c3b-runtime";
import {readTargetInboxAIConsent,targetInboxAIConsentMatchesFence}
  from "./target-inbox-ai-consent";
import {readInboxAIFenceGrant} from "./target-inbox-ai-consent-fence";
import {C3B_RECEIPT_MAX_ROWS,C3B_RECEIPT_WARNING_ROWS,
  C3B_RECEIPT_CANCEL_RESERVE,validateC3BMetadataBeforeCommit}
  from "./target-inbox-metadata-validation";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TASK=/^[^\u0000-\u001f\u007f]{1,512}$/u;
const validTask=(v:unknown):v is string=>
  typeof v==="string"&&TASK.test(v)&&v.trim()===v;
const HEX=/^[a-f0-9]{64}$/;
const ACCEPT="r3:c3b:accept:v1:";
const UNDO="r3:c3b:undo:v1:";
const MAX_RECEIPTS=C3B_RECEIPT_MAX_ROWS;
const MAX_RECEIPT_BYTES=8192;

export type InboxAcceptCommand={
  commandId:string;taskId:string;restoreGeneration:string;
  token:string;displayedWhy:string;displayedChanges:InboxSuggestedChanges;
};
export type InboxAcceptReceiptQuery={
  commandId:string;taskId:string;restoreGeneration:string;
};
const validReceiptQuery=(value:unknown):value is InboxAcceptReceiptQuery=>{
  if(!value||typeof value!=="object"||Array.isArray(value))return false;
  const x=value as Record<string,unknown>;
  return Object.keys(x).sort().join(",")===
    "commandId,restoreGeneration,taskId"&&
    typeof x.commandId==="string"&&UUID.test(x.commandId)&&
    typeof x.restoreGeneration==="string"&&UUID.test(x.restoreGeneration)&&
    validTask(x.taskId);
};
export type InboxAcceptUndoCommand={
  commandId:string;undoOfCommandId:string;taskId:string;
  restoreGeneration:string;
  expectedTaskRevision:number;expectedTriageRevision:number;
  expectedPrivateEpoch:number;expectedPlanRevision:number|null;
};
export type InboxAcceptResult=
  /** `projectReopened`: this Accept moved the task into a COMPLETED project, which it reopened
   * atomically (UX-UI point 9 / D5: the user is told, never a silent reopen). */
  |{ok:true;replayed?:true;projectReopened?:true}
  |{ok:false;reason:"invalid_request"|"unavailable"|"stale_revision"|
      "session_revoked"|"resync_required"|"idempotency_conflict"|"write_failed"};
type TaskRow={
  revision:number;triage_revision:number;triage_state:string;
  triaged_at:number|null;status:string;
  project_id:string|null;area_id:string|null;
};
type PlanRow={when_on:string;revision:number};
type CancelReceipt={v:1;kind:"cancelled";actor:string;taskId:string;
  commandId:string;restoreGeneration:string;cancelledAtMs:number};
/** Same original-Undo ledger key: a terminal tombstone prevents a late
 * in-flight Undo from reverting more recent edits after cancellation. */
type UndoCancelReceipt={v:1;kind:"undo_cancelled";actor:string;
  taskId:string;commandId:string;undoOfCommandId:string;
  restoreGeneration:string;cancelledAtMs:number};
type Receipt={
  v:1;kind:"accept";actor:string;taskId:string;digest:string;
  commandId:string;restoreGeneration:string;
  before:{projectId:string|null;areaId:string|null;effectiveAreaId:string;whenOn:string|null;
    planRevision:number|null;taskRevision:number;triageRevision:number;
    /** v28: a Someday row cleared by dating the task; Undo restores it. */
    somedayCleared?:true};
  after:{projectId:string|null;areaId:string|null;effectiveAreaId:string;whenOn:string|null;
    planRevision:number|null;taskRevision:number;triageRevision:number;
    triagedAtMs:number};
  committedAtMs:number;
};
const validEpoch=(n:unknown):n is number=>typeof n==="number"&&
  Number.isSafeInteger(n)&&n>=0;
const bad=(reason:Extract<InboxAcceptResult,{ok:false}>["reason"]):InboxAcceptResult=>
  ({ok:false,reason});
const validateAccept=(c:unknown):c is InboxAcceptCommand=>{
  if(!c||typeof c!=="object"||Array.isArray(c))return false;
  const x=c as Record<string,unknown>;
  return Object.keys(x).sort().join(",")===
    "commandId,displayedChanges,displayedWhy,restoreGeneration,taskId,token"&&
    typeof x.commandId==="string"&&UUID.test(x.commandId)&&
    validTask(x.taskId)&&
    typeof x.restoreGeneration==="string"&&UUID.test(x.restoreGeneration)&&
    typeof x.token==="string"&&x.token.length<=8192&&x.token.length>0&&
    typeof x.displayedWhy==="string"&&x.displayedWhy.length<=512&&
    x.displayedChanges!==null&&typeof x.displayedChanges==="object"&&
    !Array.isArray(x.displayedChanges);
};
const validateUndo=(c:unknown):c is InboxAcceptUndoCommand=>{
  if(!c||typeof c!=="object"||Array.isArray(c))return false;
  const x=c as Record<string,unknown>;
  return Object.keys(x).sort().join(",")===
    "commandId,expectedPlanRevision,expectedPrivateEpoch,expectedTaskRevision,expectedTriageRevision,restoreGeneration,taskId,undoOfCommandId"&&
    typeof x.commandId==="string"&&UUID.test(x.commandId)&&
    typeof x.undoOfCommandId==="string"&&UUID.test(x.undoOfCommandId)&&
    x.commandId.toLowerCase()!==x.undoOfCommandId.toLowerCase()&&
    validTask(x.taskId)&&
    typeof x.restoreGeneration==="string"&&UUID.test(x.restoreGeneration)&&
    validEpoch(x.expectedTaskRevision)&&validEpoch(x.expectedTriageRevision)&&
    validEpoch(x.expectedPrivateEpoch)&&
    (x.expectedPlanRevision===null||validEpoch(x.expectedPlanRevision));
};
const receiptKey=(prefix:string,actor:string,id:string):string=>
  prefix+createHash("sha256").update(JSON.stringify([
    "lumi:c3b:compound-inbox-receipt:v1",actor,id.toLowerCase(),
  ])).digest("hex");
const acceptDigest=(c:InboxAcceptCommand):string=>
  createHash("sha256").update(JSON.stringify([
    "lumi:c3b:accept-command:v1",c.commandId.toLowerCase(),c.taskId,
    c.restoreGeneration.toLowerCase(),c.token,c.displayedWhy,
    // Canonical field order, independent of the browser's object key order.
    c.displayedChanges.whenOn,c.displayedChanges.projectId,
    c.displayedChanges.taskAreaId,c.displayedChanges.effectiveAreaId,
  ])).digest("hex");
const undoDigest=(c:InboxAcceptUndoCommand):string=>
  createHash("sha256").update(JSON.stringify([
    "lumi:c3b:undo-command:v1",c.commandId.toLowerCase(),
    c.undoOfCommandId.toLowerCase(),c.taskId,c.restoreGeneration.toLowerCase(),
    c.expectedTaskRevision,c.expectedTriageRevision,c.expectedPrivateEpoch,
    c.expectedPlanRevision,
  ])).digest("hex");
const currentTask=(db:DatabaseSync,id:string):TaskRow|undefined=>
  db.prepare("SELECT revision,triage_revision,triage_state,triaged_at,status,"+
    "project_id,area_id FROM tasks WHERE id=?").get(id) as TaskRow|undefined;
const currentPlan=(db:DatabaseSync,actor:string,id:string):PlanRow|undefined=>
  db.prepare("SELECT when_on,revision FROM personal_task_plans WHERE user_id=? AND task_id=?")
    .get(actor,id) as PlanRow|undefined;
const currentPrivateEpoch=(db:DatabaseSync,actor:string):number|null=>{
  const r=db.prepare("SELECT revision FROM personal_plan_epochs WHERE user_id=?")
    .get(actor) as {revision:number}|undefined;
  return r&&validEpoch(r.revision)?r.revision:null;
};
const storeReceipt=(db:DatabaseSync,key:string,receipt:object):void=>{
  const encoded=JSON.stringify(receipt);
  if(Buffer.byteLength(encoded,"utf8")>MAX_RECEIPT_BYTES)
    throw Error("compound receipt capacity");
  db.prepare("INSERT INTO metadata(key,value) VALUES(?,?)")
    .run(key,encoded);
};
const readCancelReceipt=(db:DatabaseSync,key:string):CancelReceipt|null=>{
  try{
    const row=db.prepare("SELECT value FROM metadata WHERE key=?")
      .get(key) as {value:string}|undefined;
    if(!row||typeof row.value!=="string"||
       Buffer.byteLength(row.value,"utf8")>MAX_RECEIPT_BYTES)return null;
    const x:unknown=JSON.parse(row.value);
    if(!x||typeof x!=="object"||Array.isArray(x))return null;
    const v=x as Record<string,unknown>;
    return Object.keys(v).sort().join(",")===
      "actor,cancelledAtMs,commandId,kind,restoreGeneration,taskId,v"&&
      v.v===1&&v.kind==="cancelled"&&typeof v.actor==="string"&&
      validTask(v.taskId)&&
      typeof v.commandId==="string"&&UUID.test(v.commandId)&&
      typeof v.restoreGeneration==="string"&&UUID.test(v.restoreGeneration)&&
      validEpoch(v.cancelledAtMs)&&(v.cancelledAtMs as number)>0
      ?v as CancelReceipt:null;
  }catch{return null;}
};
const readReceipt=(db:DatabaseSync,key:string):Receipt|null=>{
  try{
    const row=db.prepare("SELECT value FROM metadata WHERE key=?")
      .get(key) as {value:string}|undefined;
    if(!row||typeof row.value!=="string"||Buffer.byteLength(row.value,"utf8")>MAX_RECEIPT_BYTES)return null;
    const v:unknown=JSON.parse(row.value);
    if(!v||typeof v!=="object"||Array.isArray(v))return null;
    const a=v as Receipt;
    return a.v===1&&a.kind==="accept"&&typeof a.actor==="string"&&
      typeof a.taskId==="string"&&HEX.test(a.digest)&&
      UUID.test(a.commandId)&&UUID.test(a.restoreGeneration)&&
      validEpoch(a.committedAtMs)&&a.before!==null&&a.after!==null&&
      validEpoch(a.before.taskRevision)&&validEpoch(a.before.triageRevision)&&
      validEpoch(a.after.taskRevision)&&validEpoch(a.after.triageRevision)&&
      validEpoch(a.after.triagedAtMs)?a:null;
  }catch{return null;}
};
/**
 * An Accept reserves TWO slots: its immutable receipt and a future Undo.
 * An Undo consumes that reserved slot. Otherwise a full ledger could
 * permanently prevent a previously successful Accept from being undone.
 */
export function inboxCompoundLedgerHasCapacity(
  receiptRows:number,activeAccepts:number,mode:"accept"|"undo"|"cancel",
):boolean{
  if(!validEpoch(receiptRows)||!validEpoch(activeAccepts)||
     activeAccepts>receiptRows||receiptRows>=MAX_RECEIPTS)return false;
  // Leave a non-Undo emergency window for terminal cancellations of
  // requests that timed out/lost their signed body before an Accept commit.
  // Undo's already-reserved slot is NEVER consumed by such a cancellation.
  const reserve=mode==="accept"?C3B_RECEIPT_CANCEL_RESERVE:0;
  return receiptRows+activeAccepts+(mode==="accept"?2:mode==="cancel"?1:0)<=
    MAX_RECEIPTS-reserve;
}
/** No actor, task or content in these owner-side capacity diagnostics. */
export type InboxCompoundLedgerCapacity={
  limit:number;used:number;reserved:number;remainingAccepts:number;warning:boolean;
};
export function inboxCompoundLedgerCapacity(receiptRows:number,activeAccepts:number):
  InboxCompoundLedgerCapacity|null{
  if(!validEpoch(receiptRows)||!validEpoch(activeAccepts)||
     activeAccepts>receiptRows||receiptRows>MAX_RECEIPTS)return null;
  const reserved=receiptRows+activeAccepts;
  return {limit:MAX_RECEIPTS,used:receiptRows,reserved,
    remainingAccepts:Math.max(0,Math.floor(
      (MAX_RECEIPTS-C3B_RECEIPT_CANCEL_RESERVE-reserved)/2)),
    warning:reserved>=C3B_RECEIPT_WARNING_ROWS};
}
/** Pinned read-only receipt headroom without releasing private UUIDs/IDs. */
export function readInboxCompoundLedgerCapacity(db:DatabaseSync):
  InboxCompoundLedgerCapacity|null{
  try{
    const row=db.prepare(`SELECT COUNT(*) AS n FROM metadata WHERE
      substr(key,1,?)=? OR substr(key,1,?)=?`)
      .get(ACCEPT.length,ACCEPT,UNDO.length,UNDO) as {n:number};
    const active=db.prepare(`SELECT COUNT(*) AS n FROM metadata a
      WHERE substr(a.key,1,?)=? AND json_extract(a.value,'$.kind')='accept' AND NOT EXISTS(
        SELECT 1 FROM metadata u
         WHERE u.key=?||substr(a.key,?)
      )`).get(ACCEPT.length,ACCEPT,UNDO,ACCEPT.length+1) as {n:number};
    return inboxCompoundLedgerCapacity(row.n,active.n);
  }catch{return null;}
}
const checkCapacity=(db:DatabaseSync,mode:"accept"|"undo"|"cancel"):boolean=>{
  const row=db.prepare(`SELECT COUNT(*) AS n FROM metadata WHERE
    substr(key,1,?)=? OR substr(key,1,?)=?`)
    .get(ACCEPT.length,ACCEPT,UNDO.length,UNDO) as {n:number};
  // The two receipts have the same SHA256 suffix for one original Accept;
  // the Undo key substitutes the prefix, without exposing any task content.
  const active=db.prepare(`SELECT COUNT(*) AS n FROM metadata a
    WHERE substr(a.key,1,?)=? AND json_extract(a.value,'$.kind')='accept' AND NOT EXISTS(
      SELECT 1 FROM metadata u
       WHERE u.key=?||substr(a.key,?)
    )`).get(ACCEPT.length,ACCEPT,UNDO,ACCEPT.length+1) as {n:number};
  return inboxCompoundLedgerHasCapacity(row.n,active.n,mode);
};
const sessionIsLive=(db:DatabaseSync,actor:string,hash:string|null):boolean=>{
  if(hash===null)return false;
  if(lookupLiveTargetStagingSession(db,hash,Date.now())?.userId===actor)return true;
  // Only the configured owner can use the owner-cookie binder; HTTP routes
  // authenticate and revalidate the cookie before and after the child write.
  const owner=process.env.AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID;
  const cookieBinding=process.env.AI_EXECUTIVE_TARGET_STAGING_C3B_OWNER_COOKIE_BINDING;
  return actor===owner&&cookieBinding?.length===64&&
    hash===inboxC3bSessionBinding(
      actor,targetStoreRestoreGeneration(db)??"",undefined,cookieBinding);
};

/** Internal core; call ONLY inside the canonical pinned BEGIN IMMEDIATE. */
function acceptLocked(db:DatabaseSync,actor:string,hash:string,
  c:InboxAcceptCommand,key:Uint8Array,
  fenceDb?:DatabaseSync):InboxAcceptResult{
  if(targetStoreRestoreGeneration(db)!==c.restoreGeneration.toLowerCase())
    return bad("resync_required");
  // Read right first: a fabricated command cannot probe another actor's
  // old receipt, even if its UUID and target identity were guessed.
  if(!canEditIsolatedTargetTaskTitle(db,actor,c.taskId,true))
    return bad("unavailable");
  const keyId=receiptKey(ACCEPT,actor,c.commandId),digest=acceptDigest(c);
  const existing=readReceipt(db,keyId);
  if(existing)return existing.actor===actor&&existing.taskId===c.taskId&&
      existing.digest===digest
      ?{ok:true,replayed:true,...(acceptReopenedProject(db,actor,existing.after.projectId,c.commandId)
        ?{projectReopened:true as const}:{})}
      :bad("idempotency_conflict");
  if(db.prepare("SELECT 1 FROM metadata WHERE key=?").get(keyId))
    return bad("idempotency_conflict");
  if(!checkCapacity(db,"accept"))return bad("write_failed");
  const proof=unsealInboxDisplayedAction(c.token,key,{
    actorUserId:actor,taskId:c.taskId,sessionTokenHash:hash,
    restoreGeneration:c.restoreGeneration,displayedChanges:c.displayedChanges,
    displayedWhy:c.displayedWhy,
  });
  if(!proof)return bad("stale_revision");
  if(proof.suggestion.source==="ai"){
    // The caller MUST hold a RESERVED write lock on the external, non-restore
    // fence during the entire pinned target write. Concurrent revoke must
    // acquire this same lock before it can be confirmed.
    if(!fenceDb?.isTransaction)return bad("unavailable");
    const target=readTargetInboxAIConsent(db,actor);
    const fence=readInboxAIFenceGrant(fenceDb,actor);
    if(!targetInboxAIConsentMatchesFence(target,fence,
          c.restoreGeneration)||target?.epoch!==proof.consentEpoch||
       target.dataScopeVersion!==proof.dataScopeVersion)
      return bad("stale_revision");
  }else if(proof.suggestion.source!=="rule"||proof.consentEpoch!==0)
    return bad("unavailable");
  // The token zone is only a claim about what was displayed. Verify the
  // CURRENT actor profile within this SAME pinned write transaction, even
  // when two zones happen to have the same local calendar day (including DST).
  const zone=readTargetAttentionProfileZone(db,actor);
  if(!zone||zone.timeZone!==proof.timeZone||
     zone.notificationEpoch!==proof.notificationEpoch||
     inboxLocalDate(Date.now(),zone.timeZone)!==proof.localDate)
    return bad("stale_revision");
  const snapshot=readAuthorizedInboxSuggestionSnapshot(
    db,actor,c.taskId,c.restoreGeneration);
  if(!snapshot||snapshot.taskWriteRevision!==proof.taskWriteRevision||
     snapshot.candidateFingerprint!==proof.candidateFingerprint||
     snapshot.taskRevision!==proof.taskRevision||
     snapshot.triageRevision!==proof.triageRevision||
     snapshot.personalPlanEpoch!==proof.personalPlanEpoch||
     snapshot.personalWhenRevision!==proof.personalWhenRevision||
     snapshot.timeZone!==proof.timeZone||
     snapshot.notificationEpoch!==proof.notificationEpoch)
    return bad("stale_revision");
  const task=currentTask(db,c.taskId),plan=currentPlan(db,actor,c.taskId);
  if(!task||!validEpoch(task.revision)||!validEpoch(task.triage_revision)||
     task.triage_state!=="unprocessed"||task.triaged_at!==null||
     task.status!=="open"||task.revision!==snapshot.taskRevision||
     task.triage_revision!==snapshot.triageRevision||
     (plan?.when_on??null)!==snapshot.personalWhenOn)
    return bad("stale_revision");
  const before={projectId:task.project_id,areaId:task.area_id,
    effectiveAreaId:snapshot.snapshot.currentAreaId,
    whenOn:plan?.when_on??null,planRevision:plan?.revision??null,
    taskRevision:task.revision,triageRevision:task.triage_revision};
  const action=proof.suggestion.changes;
  // A new project requires exactly the inherited private Area, a standalone
  // Area move requires no existing project and must never detach implicitly.
  let nextProject=task.project_id,nextArea=task.area_id;
  if(action.projectId!=="unchanged"){
    const project=snapshot.snapshot.privateOpenProjects.find(
      p=>p.id===action.projectId);
    if(!project||project.areaId!==action.effectiveAreaId||
       action.taskAreaId!==null)return bad("unavailable");
    nextProject=project.id;
    nextArea=null;
  }else if(action.taskAreaId!=="unchanged"){
    if(task.project_id!==null||action.taskAreaId===null||
       action.effectiveAreaId!==action.taskAreaId||
       !snapshot.snapshot.privateAreas.some(a=>a.id===action.taskAreaId))
      return bad("unavailable");
    nextArea=action.taskAreaId;
  }
  if(action.whenOn!=="unchanged"&&action.whenOn!==proof.localDate)
    return bad("invalid_request");
  const nextWhen=action.whenOn==="unchanged"?before.whenOn:action.whenOn;
  const planning=nextWhen!==before.whenOn;
  const relocated=nextProject!==task.project_id||nextArea!==task.area_id;
  if(relocated){
    const moved=db.prepare(`UPDATE tasks SET project_id=?,area_id=?
      WHERE id=? AND revision=? AND project_id IS ? AND area_id IS ?`)
      .run(nextProject,nextArea,c.taskId,task.revision,
        task.project_id,task.area_id);
    if(moved.changes!==1)return bad("stale_revision");
  }
  let projectReopened=false;
  if(relocated&&nextProject!==null){
    // Owner decision 2026-12-06: moving a task into a COMPLETED project reopens
    // it atomically; Undo of the accept leaves the project open.
    const reopened=reopenCompletedProjectForTask(db,actor,nextProject,
      "task:"+c.commandId.toLowerCase(),Date.now());
    if(reopened==="denied")return bad("unavailable");
    projectReopened=reopened==="reopened";
  }
  // v28: dating a Someday task clears Someday (exclusive states); Undo restores it.
  const somedayCleared=planning&&nextWhen!==null&&readPersonalSomeday(db,actor,c.taskId)!==null;
  if(somedayCleared&&db.prepare("DELETE FROM personal_task_someday WHERE user_id=? AND task_id=?")
    .run(actor,c.taskId).changes!==1)return bad("write_failed");
  if(planning){
    if(!plan){
      const inserted=db.prepare(`INSERT INTO personal_task_plans
        (user_id,task_id,when_on,revision) VALUES(?,?,?,0)`)
        .run(actor,c.taskId,nextWhen);
      if(inserted.changes!==1)return bad("write_failed");
    }else{
      const changedPlan=db.prepare(`UPDATE personal_task_plans SET when_on=?
        WHERE user_id=? AND task_id=? AND revision=? AND when_on=?`)
        .run(nextWhen,actor,c.taskId,plan.revision,plan.when_on);
      if(changedPlan.changes!==1)return bad("stale_revision");
    }
  }
  const now=Date.now();
  if(!Number.isSafeInteger(now)||now<=0)return bad("write_failed");
  const changed=db.prepare(`UPDATE tasks SET triage_state='processed',
    triaged_at=?,triage_revision=triage_revision+1
    WHERE id=? AND triage_state='unprocessed' AND triage_revision=?
      AND triaged_at IS NULL`).run(now,c.taskId,task.triage_revision);
  if(changed.changes!==1)return bad("stale_revision");
  const after=currentTask(db,c.taskId),afterPlan=currentPlan(db,actor,c.taskId);
  const expectedPlanRevision=planning?(plan?plan.revision+1:0):before.planRevision;
  const afterEpoch=currentPrivateEpoch(db,actor);
  if(!after||after.status!=="open"||after.triage_state!=="processed"||
     after.triaged_at!==now||
     after.triage_revision!==task.triage_revision+1||
     after.revision!==task.revision+(relocated?2:1)||
     after.project_id!==nextProject||after.area_id!==nextArea||
     (afterPlan?.when_on??null)!==nextWhen||
     (afterPlan?.revision??null)!==expectedPlanRevision||
     afterEpoch!==snapshot.personalPlanEpoch+(planning?1:0)+(somedayCleared?1:0))
    return bad("write_failed");
  storeReceipt(db,keyId,{
    v:1,kind:"accept",actor,taskId:c.taskId,digest,
    commandId:c.commandId.toLowerCase(),
    restoreGeneration:c.restoreGeneration.toLowerCase(),
    before:somedayCleared?{...before,somedayCleared:true as const}:before,
    after:{projectId:nextProject,areaId:nextArea,
      effectiveAreaId:action.effectiveAreaId==="unchanged"
        ?snapshot.snapshot.currentAreaId:action.effectiveAreaId,
      whenOn:afterPlan?.when_on??null,
      planRevision:afterPlan?.revision??null,
      taskRevision:after.revision,triageRevision:after.triage_revision,
      triagedAtMs:now},committedAtMs:now,
  } satisfies Receipt);
  return projectReopened?{ok:true,projectReopened:true}:{ok:true};
}
/** A replayed Accept reports the same reopen as the original (its auto-reopen receipt is immutable). */
function acceptReopenedProject(db:DatabaseSync,actor:string,projectId:string|null,commandId:string):boolean{
  return projectAutoReopenedBy(db,actor,projectId,"task:"+commandId.toLowerCase());
}

/** Internal core; called exclusively under pinned BEGIN IMMEDIATE. */
function undoLocked(db:DatabaseSync,actor:string,c:InboxAcceptUndoCommand):InboxAcceptResult{
  if(targetStoreRestoreGeneration(db)!==c.restoreGeneration.toLowerCase())
    return bad("resync_required");
  if(!canEditIsolatedTargetTaskTitle(db,actor,c.taskId,true))
    return bad("unavailable");
  const original=readReceipt(db,receiptKey(ACCEPT,actor,c.undoOfCommandId));
  if(!original||original.actor!==actor||original.taskId!==c.taskId||
     original.restoreGeneration!==c.restoreGeneration.toLowerCase())
    return bad("stale_revision");
  const undoKey=receiptKey(UNDO,actor,c.undoOfCommandId);
  const digest=undoDigest(c);
  const previous=db.prepare("SELECT value FROM metadata WHERE key=?")
    .get(undoKey) as {value:string}|undefined;
  if(previous){
    try{
      const r=JSON.parse(previous.value) as Record<string,unknown>;
      return r.kind==="undo"&&r.digest===digest&&
        r.commandId===c.commandId.toLowerCase()
        ?{ok:true,replayed:true}:bad("idempotency_conflict");
    }catch{return bad("idempotency_conflict");}
  }
  if(!checkCapacity(db,"undo"))return bad("write_failed");
  const task=currentTask(db,c.taskId),plan=currentPlan(db,actor,c.taskId);
  const epoch=currentPrivateEpoch(db,actor);
  if(!task||task.status!=="open"||
     task.triage_state!=="processed"||
     task.triaged_at!==original.after.triagedAtMs||
     task.revision!==original.after.taskRevision||
     task.triage_revision!==original.after.triageRevision||
     task.revision!==c.expectedTaskRevision||
     task.triage_revision!==c.expectedTriageRevision||
     task.project_id!==original.after.projectId||
     task.area_id!==original.after.areaId||
     (plan?.when_on??null)!==original.after.whenOn||
     (plan?.revision??null)!==original.after.planRevision||
     (plan?.revision??null)!==c.expectedPlanRevision||
     epoch===null||epoch!==c.expectedPrivateEpoch)
    return bad("stale_revision");
  const oldArea=original.before.projectId===null
    ?original.before.areaId
    :db.prepare("SELECT area_id AS areaId FROM projects WHERE id=?")
      .get(original.before.projectId)?.areaId;
  if(typeof oldArea!=="string"||
     oldArea!==original.before.effectiveAreaId||
     !canWriteIsolatedTargetArea(db,actor,oldArea,true))
    return bad("unavailable");
  if(original.before.projectId!==null){
    const project=db.prepare(`SELECT p.id FROM projects p
      JOIN areas a ON a.id=p.area_id
      JOIN workspaces w ON w.id=a.workspace_id
      WHERE p.id=? AND p.area_id=?
        AND a.kind='private' AND w.kind='personal'
        AND a.owner_user_id=? AND w.owner_user_id=?`)
      .get(original.before.projectId,oldArea,actor,actor);
    if(!project||original.before.areaId!==null)return bad("unavailable");
  }
  const liveEffectiveArea=task.project_id!==null
    ?db.prepare("SELECT area_id AS areaId FROM projects WHERE id=?")
      .get(task.project_id)?.areaId:task.area_id;
  if(liveEffectiveArea!==original.after.effectiveAreaId)return bad("stale_revision");
  const relocated=task.project_id!==original.before.projectId||
    task.area_id!==original.before.areaId;
  if(relocated){
    const r=db.prepare(`UPDATE tasks SET project_id=?,area_id=?
      WHERE id=? AND revision=? AND project_id IS ? AND area_id IS ?`)
      .run(original.before.projectId,original.before.areaId,
        c.taskId,task.revision,task.project_id,task.area_id);
    if(r.changes!==1)return bad("stale_revision");
  }
  const planning=original.before.whenOn!==original.after.whenOn;
  if(planning){
    if(original.before.whenOn===null){
      const removed=db.prepare(`DELETE FROM personal_task_plans
        WHERE user_id=? AND task_id=? AND revision=? AND when_on=?`)
        .run(actor,c.taskId,original.after.planRevision,original.after.whenOn);
      if(removed.changes!==1)return bad("stale_revision");
      if(original.before.somedayCleared===true&&
        db.prepare("INSERT INTO personal_task_someday(user_id,task_id) VALUES (?,?)")
          .run(actor,c.taskId).changes!==1)return bad("write_failed");
    }else{
      if(!plan||original.after.planRevision===null)return bad("stale_revision");
      const restored=db.prepare(`UPDATE personal_task_plans SET when_on=?
        WHERE user_id=? AND task_id=? AND revision=? AND when_on=?`)
        .run(original.before.whenOn,actor,c.taskId,
          original.after.planRevision,original.after.whenOn);
      if(restored.changes!==1)return bad("stale_revision");
    }
  }
  const r=db.prepare(`UPDATE tasks SET triage_state='unprocessed',
    triaged_at=NULL,triage_revision=triage_revision+1
    WHERE id=? AND triage_state='processed'
      AND triaged_at=? AND triage_revision=?`)
    .run(c.taskId,original.after.triagedAtMs,task.triage_revision);
  if(r.changes!==1)return bad("stale_revision");
  const after=currentTask(db,c.taskId),afterPlan=currentPlan(db,actor,c.taskId);
  const expectedRevertedPlanRevision=planning
    ?(original.before.whenOn===null?null:
        (original.after.planRevision as number)+1)
    :original.before.planRevision;
  if(!after||after.triage_state!=="unprocessed"||
     after.triaged_at!==null||
     after.revision!==task.revision+(relocated?2:1)||
     after.triage_revision!==task.triage_revision+1||
     after.project_id!==original.before.projectId||
     after.area_id!==original.before.areaId||
     (afterPlan?.when_on??null)!==original.before.whenOn||
     (afterPlan?.revision??null)!==expectedRevertedPlanRevision||
     currentPrivateEpoch(db,actor)!==epoch+(planning?1:0)+
       (original.before.somedayCleared===true?1:0))
    return bad("write_failed");
  storeReceipt(db,undoKey,{
    v:1,kind:"undo",actor,taskId:c.taskId,
    commandId:c.commandId.toLowerCase(),
    undoOfCommandId:c.undoOfCommandId.toLowerCase(),digest,
    restoreGeneration:c.restoreGeneration.toLowerCase(),
    committedAtMs:Math.max(Date.now(),original.committedAtMs),
  });
  return {ok:true};
}

/**
 * Read-only reconciliation for an uncertain original Accept. A missing
 * receipt is NOT proof a still-running write cannot commit; clients must
 * preserve their original UUID and never issue an automatic replacement.
 * Call only on a pinned preflighted actor snapshot, and revalidate the live
 * session/ACL before exposing this status through any future HTTP route.
 */
export type InboxAcceptReceiptView={
  status:"committed"|"undone"|"not_recorded"|"conflict"|"cancelled"|"undo_cancelled";
  next:{expectedTaskRevision:number;expectedTriageRevision:number;
    expectedPrivateEpoch:number;expectedPlanRevision:number|null}|null;
  /** #533: only on "committed": that Accept reopened a completed project (immutable auto-reopen
   * receipt), so a client that confirms an uncertain Accept late still shows the notice. */
  projectReopened?:true;
};
export function readInboxAcceptReceiptInSnapshot(
  db:DatabaseSync,actor:string,
  command:InboxAcceptCommand|InboxAcceptReceiptQuery,
):InboxAcceptReceiptView|null{
  const full=validateAccept(command);
  if(!full&&!validReceiptQuery(command))return null;
  if(
     !canEditIsolatedTargetTaskTitle(db,actor,command.taskId,true)||
     targetStoreRestoreGeneration(db)!==command.restoreGeneration.toLowerCase())
    return null;
  try{
    const keyId=receiptKey(ACCEPT,actor,command.commandId);
    const old=readReceipt(db,keyId);
    if(!old){
      if(db.prepare("SELECT 1 FROM metadata WHERE key=?").get(keyId)){
        const cancelled=readCancelReceipt(db,keyId);
        return cancelled&&cancelled.actor===actor&&
          cancelled.taskId===command.taskId&&
          cancelled.restoreGeneration===command.restoreGeneration.toLowerCase()&&
          cancelled.commandId===command.commandId.toLowerCase()
          ?{status:"cancelled",next:null}:{status:"conflict",next:null};
      }
      return {status:"not_recorded",next:null};
    }
    if(old.actor!==actor||old.taskId!==command.taskId||
       (full&&old.digest!==acceptDigest(command)))
      return {status:"conflict",next:null};
    const undoRow=db.prepare("SELECT value FROM metadata WHERE key=?").get(
      receiptKey(UNDO,actor,command.commandId)) as {value:string}|undefined;
    if(undoRow){
      if(typeof undoRow.value!=="string"||undoRow.value.length>MAX_RECEIPT_BYTES)
        return {status:"conflict",next:null};
      const terminal:unknown=JSON.parse(undoRow.value);
      if(!terminal||typeof terminal!=="object"||Array.isArray(terminal))
        return {status:"conflict",next:null};
      const t=terminal as Record<string,unknown>;
      if(t.actor!==actor||t.taskId!==command.taskId||
         t.undoOfCommandId!==command.commandId.toLowerCase()||
         t.restoreGeneration!==command.restoreGeneration.toLowerCase())
        return {status:"conflict",next:null};
      if(t.kind==="undo")return {status:"undone",next:null};
      if(t.kind==="undo_cancelled")return {status:"undo_cancelled",next:null};
      return {status:"conflict",next:null};
    }
    const row=currentTask(db,command.taskId);
    const plan=currentPlan(db,actor,command.taskId);
    const epoch=currentPrivateEpoch(db,actor);
    const next=row&&row.status==="open"&&row.triage_state==="processed"&&
      row.revision===old.after.taskRevision&&
      row.triage_revision===old.after.triageRevision&&
      row.triaged_at===old.after.triagedAtMs&&
      row.area_id===old.after.areaId&&
      row.project_id===old.after.projectId&&
      (plan?.when_on??null)===old.after.whenOn&&
      (plan?.revision??null)===old.after.planRevision&&
      epoch!==null?
        {expectedTaskRevision:row.revision,
          expectedTriageRevision:row.triage_revision,
          expectedPrivateEpoch:epoch,
          expectedPlanRevision:plan?.revision??null}:null;
    return acceptReopenedProject(db,actor,old.after.projectId,command.commandId)
      ?{status:"committed",next,projectReopened:true}:{status:"committed",next};
  }catch{return null;}
}

/**
 * Terminal actor-bound tombstone on the SAME actor/UUID key an Accept must
 * acquire. BEGIN IMMEDIATE serializes cancellation with any in-flight Accept.
 * No private title, token or AI content persists in the recovery marker.
 */
function cancelLocked(db:DatabaseSync,actor:string,
  command:InboxAcceptReceiptQuery,
):{view:InboxAcceptReceiptView;inserted:boolean}|null{
  if(!validReceiptQuery(command))return null;
  const view=readInboxAcceptReceiptInSnapshot(db,actor,command);
  if(!view)return null;
  if(view.status!=="not_recorded")return {view,inserted:false};
  if(!checkCapacity(db,"cancel"))return null;
  const cancelledAtMs=Date.now();
  if(!validEpoch(cancelledAtMs)||cancelledAtMs<=0)return null;
  storeReceipt(db,receiptKey(ACCEPT,actor,command.commandId),{
    v:1,kind:"cancelled",actor,taskId:command.taskId,
    commandId:command.commandId.toLowerCase(),
    restoreGeneration:command.restoreGeneration.toLowerCase(),
    cancelledAtMs,
  } satisfies CancelReceipt);
  return {view:{status:"cancelled",next:null},inserted:true};
}

/**
 * A permanently terminal Undo cancellation. It uses the SAME original Accept
 * keyed Undo receipt slot, the SAME pinned BEGIN IMMEDIATE lock and actor ACL
 * as Undo. An in-flight Undo can either commit first or lose to this marker;
 * never infer cancellation merely from missing receipt or a 409 response.
 * Once cancelled, this specific compound Undo is deliberately not reissued.
 */
function cancelUndoLocked(db:DatabaseSync,actor:string,
  command:InboxAcceptUndoCommand,
):{view:InboxAcceptReceiptView;inserted:boolean}|null{
  if(!validateUndo(command)||
     targetStoreRestoreGeneration(db)!==command.restoreGeneration.toLowerCase()||
     !canEditIsolatedTargetTaskTitle(db,actor,command.taskId,true))return null;
  const original=readReceipt(db,receiptKey(ACCEPT,actor,command.undoOfCommandId));
  if(!original||original.actor!==actor||original.taskId!==command.taskId||
     original.restoreGeneration!==command.restoreGeneration.toLowerCase())
    return null;
  const current=readInboxAcceptReceiptInSnapshot(db,actor,{
    commandId:command.undoOfCommandId,taskId:command.taskId,
    restoreGeneration:command.restoreGeneration,
  });
  if(!current||current.status==="conflict"||
     current.status==="cancelled"||current.status==="not_recorded")return null;
  if(current.status==="undone")return {view:current,inserted:false};
  if(current.status==="undo_cancelled"){
    // A different UUID must not inherit the old Undo's cancellation receipt.
    // Only the exact original command may replay the terminal outcome.
    const row=db.prepare("SELECT value FROM metadata WHERE key=?").get(
      receiptKey(UNDO,actor,command.undoOfCommandId)) as {value:string}|undefined;
    if(!row)return null;
    try{
      const x=JSON.parse(row.value) as UndoCancelReceipt;
      if(x.kind!=="undo_cancelled"||
         x.commandId!==command.commandId.toLowerCase()||
         x.undoOfCommandId!==command.undoOfCommandId.toLowerCase()||
         x.actor!==actor||x.taskId!==command.taskId||
         x.restoreGeneration!==command.restoreGeneration.toLowerCase())
        return null;
    }catch{return null;}
    return {view:current,inserted:false};
  }
  if(!checkCapacity(db,"undo"))return null;
  const cancelledAtMs=Math.max(Date.now(),original.committedAtMs);
  if(!validEpoch(cancelledAtMs)||cancelledAtMs<=0)return null;
  storeReceipt(db,receiptKey(UNDO,actor,command.undoOfCommandId),{
    v:1,kind:"undo_cancelled",actor,taskId:command.taskId,
    commandId:command.commandId.toLowerCase(),
    undoOfCommandId:command.undoOfCommandId.toLowerCase(),
    restoreGeneration:command.restoreGeneration.toLowerCase(),cancelledAtMs,
  } satisfies UndoCancelReceipt);
  return {view:{status:"undo_cancelled",next:null},inserted:true};
}
export function cancelPreflightedInboxSuggestedUndo(
  store:TargetStagingReadStore,credential:TargetStagingReadCredential,
  command:InboxAcceptUndoCommand,sessionTokenHash:string,
):InboxAcceptReceiptView|null{
  if(!validateUndo(command)||!isTargetStagingSessionTokenHash(sessionTokenHash))
    return null;
  return withPinnedTargetStagingWrite<InboxAcceptReceiptView|null>(store,ctx=>{
    const actor=verifiedActor(ctx.db,credential,true);
    if(!actor||!sessionIsLive(ctx.db,actor,sessionTokenHash)||
       !ctx.stillPinned()||!ctx.noSidecars())return null;
    fingerprint(ctx.databaseFd);
    const result=cancelUndoLocked(ctx.db,actor,command);
    if(!result)return null;
    if(!result.inserted)return result.view;
    if(!sessionIsLive(ctx.db,actor,sessionTokenHash)||!ctx.stillPinned()||
       !validateC3BMetadataBeforeCommit(ctx.db))
      return null;
    if(!ctx.commit({kind:"task_triage",payload:{}}))return null;
    return result.view;
  },()=>null,()=>null);
}

export function cancelPreflightedInboxSuggestedAction(
  store:TargetStagingReadStore,credential:TargetStagingReadCredential,
  command:InboxAcceptReceiptQuery,sessionTokenHash:string,
):InboxAcceptReceiptView|null{
  if(!validReceiptQuery(command)||!isTargetStagingSessionTokenHash(sessionTokenHash))
    return null;
  return withPinnedTargetStagingWrite<InboxAcceptReceiptView|null>(store,ctx=>{
    const actor=verifiedActor(ctx.db,credential,true);
    if(!actor||!sessionIsLive(ctx.db,actor,sessionTokenHash)||
       !ctx.stillPinned()||!ctx.noSidecars())return null;
    fingerprint(ctx.databaseFd);
    const result=cancelLocked(ctx.db,actor,command);
    if(!result)return null;
    if(!result.inserted)return result.view;
    if(!sessionIsLive(ctx.db,actor,sessionTokenHash)||!ctx.stillPinned()||
       !validateC3BMetadataBeforeCommit(ctx.db))
      return null;
    if(!ctx.commit({kind:"task_triage",payload:{}}))return null;
    return result.view;
  },()=>null,()=>null);
}

type WriteMode={mode:"accept";command:InboxAcceptCommand;key:Uint8Array;
  sessionTokenHash:string;fenceDb?:DatabaseSync}|{mode:"undo";
  command:InboxAcceptUndoCommand;sessionTokenHash:string};

/**
 * Single pinned command. The HTTP adapter MUST derive sessionTokenHash from
 * the authenticated cookie/session (never from the client body), and must not
 * call this from the event loop: use a bounded dedicated write worker.
 */
export function writePreflightedInboxSuggestedAction(
  store:TargetStagingReadStore,credential:TargetStagingReadCredential,
  work:WriteMode,
):InboxAcceptResult{
  if(!work||typeof work!=="object"||
     (work.mode==="accept"?!validateAccept(work.command):
       work.mode==="undo"?!validateUndo(work.command):true)||
     !isTargetStagingSessionTokenHash(work.sessionTokenHash))
    return bad("invalid_request");
  // The AI fence lock is acquired BEFORE the target BEGIN IMMEDIATE and
  // retained until the target write commits or rolls back. Rule actions do
  // not require a fence database and remain available offline.
  const fence=work.mode==="accept"?work.fenceDb:undefined;
  if(fence){
    try{fence.exec("BEGIN IMMEDIATE");}
    catch{return bad("unavailable");}
  }
  try{return withPinnedTargetStagingWrite<InboxAcceptResult>(store,ctx=>{
    const actor=verifiedActor(ctx.db,credential,true);
    if(!actor||!sessionIsLive(ctx.db,actor,work.sessionTokenHash))
      return bad("session_revoked");
    if(!ctx.stillPinned()||!ctx.noSidecars())return bad("unavailable");
    fingerprint(ctx.databaseFd);
    const result=work.mode==="accept"
      ?acceptLocked(ctx.db,actor,work.sessionTokenHash,work.command,
        work.key,work.fenceDb)
      :undoLocked(ctx.db,actor,work.command);
    if(!result.ok||result.replayed)return result;
    if(!sessionIsLive(ctx.db,actor,work.sessionTokenHash)||
       !ctx.stillPinned())return bad("session_revoked");
    if(!validateC3BMetadataBeforeCommit(ctx.db))return bad("write_failed");
    if(!ctx.commit({kind:"task_triage",payload:{}}))return bad("write_failed");
    return result;
  },()=>bad("unavailable"),()=>bad("write_failed"));
  }finally{
    // No contents are modified in the fence transaction; releasing the lock
    // serializes a revoke with the target Accept's commit boundary.
    if(fence?.isTransaction){
      try{fence.exec("COMMIT");}catch{try{fence.exec("ROLLBACK");}catch{}}
    }
  }
}
