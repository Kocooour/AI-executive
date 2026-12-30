/** Bounded, short-lived staging title workers. No title or credentials enter argv. */
import { spawn } from "node:child_process";
import path from "node:path";
import type { StagingPersonalReadConfig } from "./target-staging-read-process";
import {projectTitleWorkerProofKey} from "./target-project-title-identity";
import {inboxWorkerProofKey} from "./target-inbox-command-identity";
import type { TargetStagingTaskTitleWriteRequest } from "./target-task-staging-writer";
import type { TargetStagingTaskDeleteRequest } from "./target-task-delete-writer";

const REVISION = /^[a-f0-9]{64}$/;
const MAX_OUTPUT = 1024;
const TIMEOUT_MS = 20_000;
let active = 0;
// C-3b rule previews and consent status are OPTIONAL reads, despite using
// the shared staging *write* child runner. Without admission control, a
// preview and its consent poll fill both slots and a C-3a Process/Undo or
// receipt gets an immediate 503, stranding the original UUID. Reserve one
// slot for actual commands/recovery and serve optional reads fairly.
const OPTIONAL_C3B_WAIT_MS = 3_000;
const MAX_OPTIONAL_C3B_WAITERS = 16;
let optionalC3bActive = false;
const optionalC3bWaiters:Array<()=>void>=[];
function isOptionalC3bChild(scriptName:string,input:string):boolean{
  if(scriptName!=="target-staging-inbox-c3b-child.mjs")return false;
  // All callers construct this operation field server-side, before the
  // optional task ID. Invalid/unrecognized commands are never prioritized.
  return input.startsWith('{"operation":"preview",')||
    input.startsWith('{"operation":"consent_read",')||
    input==='{"operation":"consent_read"}';
}
async function acquireOptionalC3b():Promise<boolean>{
  if(!optionalC3bActive&&optionalC3bWaiters.length===0){
    optionalC3bActive=true;return true;
  }
  if(optionalC3bWaiters.length>=MAX_OPTIONAL_C3B_WAITERS)return false;
  return new Promise<boolean>(resolve=>{
    let settled=false;
    const grant=()=>{
      if(settled)return;
      settled=true;clearTimeout(timer);resolve(true);
    };
    const timer=setTimeout(()=>{
      if(settled)return;
      settled=true;
      const index=optionalC3bWaiters.indexOf(grant);
      if(index>=0)optionalC3bWaiters.splice(index,1);
      resolve(false);
    },OPTIONAL_C3B_WAIT_MS);
    optionalC3bWaiters.push(grant);
  });
}
function releaseOptionalC3b():void{
  const next=optionalC3bWaiters.shift();
  if(next)next(); // hand off the reserved optional slot without overtaking
  else optionalC3bActive=false;
}

type Preview = { ok: true; snapshotRevision: string } |
  { ok: false; reason: "unavailable" | "stale_revision" };
type Write = { ok: true; replayed?: true } |
  { ok: false; reason: "unavailable" | "stale_revision" |
    "idempotency_conflict" | "unchanged" | "write_failed" | "session_revoked" |
    "resync_required" | "write_area_mismatch" | "cancelled" };
type DeleteWrite = { ok: true; replayed?: true } |
  { ok: false; reason: "unavailable" | "stale_revision" |
    "idempotency_conflict" | "write_failed" | "session_revoked" |
    "resync_required" | "write_area_mismatch" };
type Status = { ok: true; status: "committed" | "not_recorded" } |
  { ok: false; reason: "unavailable" | "idempotency_conflict" |
    "resync_required" | "write_area_mismatch" };

function parsePreview(value: unknown): Preview | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const keys = Object.keys(v).sort().join(",");
  if (keys === "ok,snapshotRevision" && v.ok === true &&
      typeof v.snapshotRevision === "string" && REVISION.test(v.snapshotRevision)) {
    return { ok: true, snapshotRevision: v.snapshotRevision };
  }
  if (keys === "ok,reason" && v.ok === false &&
      (v.reason === "unavailable" || v.reason === "stale_revision")) {
    return { ok: false, reason: v.reason };
  }
  return null;
}

function parseWrite(value: unknown): Write | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const keys = Object.keys(v).sort().join(",");
  if (v.ok === true && keys === "ok") return { ok: true };
  if (v.ok === true && keys === "ok,replayed" && v.replayed === true) {
    return { ok: true, replayed: true };
  }
  if (v.ok === false && keys === "ok,reason" &&
      (v.reason === "unavailable" || v.reason === "stale_revision" ||
       v.reason === "idempotency_conflict" || v.reason === "unchanged" ||
       v.reason === "write_failed" || v.reason === "session_revoked" ||
       v.reason === "resync_required" || v.reason === "write_area_mismatch" ||
       v.reason === "cancelled")) return { ok: false, reason: v.reason };
  return null;
}

function parseDeleteWrite(value: unknown): DeleteWrite | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const keys = Object.keys(v).sort().join(",");
  if (v.ok === true && keys === "ok") return { ok: true };
  if (v.ok === true && keys === "ok,replayed" && v.replayed === true) {
    return { ok: true, replayed: true };
  }
  if (v.ok === false && keys === "ok,reason" &&
      (v.reason === "unavailable" || v.reason === "stale_revision" ||
       v.reason === "idempotency_conflict" || v.reason === "write_failed" ||
       v.reason === "session_revoked" || v.reason === "resync_required" ||
       v.reason === "write_area_mismatch")) {
    return { ok: false, reason: v.reason };
  }
  return null;
}

function parseStatus(value: unknown): Status | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const keys = Object.keys(v).sort().join(",");
  if (v.ok === true && keys === "ok,status" &&
      (v.status === "committed" || v.status === "not_recorded")) {
    return { ok: true, status: v.status };
  }
  if (v.ok === false && keys === "ok,reason" &&
      (v.reason === "unavailable" || v.reason === "idempotency_conflict" ||
       v.reason === "resync_required" || v.reason === "write_area_mismatch")) {
    return { ok: false, reason: v.reason };
  }
  return null;
}

async function run(config: StagingPersonalReadConfig, scriptName: string,
  input: string, maxOutput = MAX_OUTPUT): Promise<unknown | null> {
  if (Buffer.byteLength(input) > 192 * 1024) return null;
  const optionalC3b=isOptionalC3bChild(scriptName,input);
  if(optionalC3b&&!await acquireOptionalC3b())return null;
  try {
    if(active>=2)return null;
    active++;
    try {
      return await new Promise<unknown | null>(resolve => {
      const cwd = process.cwd();
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(process.execPath, [
          "--experimental-loader", path.join(cwd, "scripts/target-staging-ts-loader.mjs"),
          path.join(cwd, "scripts", scriptName),
        ], {
          cwd, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
          env: {
            NODE_ENV: process.env.NODE_ENV || "production",
            AI_EXECUTIVE_DATA_DIR: process.env.AI_EXECUTIVE_DATA_DIR || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_INBOX_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_INBOX_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_C3B_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_C3B_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_INBOX_WRITE_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_INBOX_WRITE_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_WRITE_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_WRITE_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_PROJECT_TITLE_WRITE_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_PROJECT_TITLE_WRITE_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_TEMPORAL_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_TEMPORAL_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_TEMPORAL_WRITE_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_TEMPORAL_WRITE_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_TEMPORAL_DUE_ON_WRITE_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_TEMPORAL_DUE_ON_WRITE_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_PERSONAL_WHEN_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_PERSONAL_WHEN_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_PERSONAL_WHEN_WRITE_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_PERSONAL_WHEN_WRITE_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_PROJECT_STATUS_WRITE_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_PROJECT_STATUS_WRITE_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_DEFER_LOAD_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_DEFER_LOAD_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_ATTENTION_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_ATTENTION_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_ATTENTION_WRITE_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_ATTENTION_WRITE_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_NOTIFICATIONS_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_NOTIFICATIONS_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_NOTIFICATIONS_WRITE_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_NOTIFICATIONS_WRITE_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_NOTES_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_NOTES_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_NOTES_WRITE_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_NOTES_WRITE_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_NOTES_CREATE_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_NOTES_CREATE_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_TASKS_CREATE_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_TASKS_CREATE_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_PROJECTS_CREATE_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_PROJECTS_CREATE_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_PROJECT_TASKS_CREATE_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_PROJECT_TASKS_CREATE_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_HTTP_CALENDAR_TASKS_ENABLED: process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_CALENDAR_TASKS_ENABLED || "",
            AI_EXECUTIVE_SERVICE_TASKS_ENABLED: process.env.AI_EXECUTIVE_SERVICE_TASKS_ENABLED || "",
            AI_EXECUTIVE_TARGET_STAGING_DIRECTORY: config.stagingDirectory,
            AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION: config.expectedRestoreGeneration,
            AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID: config.ownerUserId,
            AI_EXECUTIVE_TARGET_STAGING_SESSION_HASH: config.sessionTokenHash || "",
            // The project-title writer independently rechecks the actor proof
            // INSIDE its pinned transaction. Pass a domain-separated key only
            // to that worker, never the application's session signing secret.
            ...(scriptName === "target-staging-project-title-write-child.mjs"
              ? {AI_EXECUTIVE_TARGET_STAGING_PROJECT_TITLE_PROOF_KEY: projectTitleWorkerProofKey() || ""}
              : {}),
            ...(scriptName.startsWith("target-staging-inbox-")
              ? {AI_EXECUTIVE_TARGET_STAGING_INBOX_PROOF_KEY:inboxWorkerProofKey()||""}
              : {}),
            // Only the C-3b private child may ever see the OpenAI credential.
            // Its own actor-private two-store consent gate still protects fetch.
            ...(scriptName==="target-staging-inbox-c3b-child.mjs"
              ? {OPENAI_API_KEY:process.env.OPENAI_API_KEY||"",
                 OPENAI_MODEL:process.env.OPENAI_MODEL||"",
                 AI_EXECUTIVE_TARGET_STAGING_C3B_OWNER_COOKIE_BINDING:
                   config.c3bOwnerCookieBinding||"",
                 // Only an explicitly isolated browser-test server opts into
                 // a local synthetic consent fence and mock classifier.
                 ...(process.env.AI_EXECUTIVE_E2E==="true"&&
                     process.env.LUMI_TARGET_INBOX_C3B_E2E==="true"
                   ?{AI_EXECUTIVE_E2E:"true",LUMI_TARGET_INBOX_C3B_E2E:"true"}:{})}:{}),
          },
        });
      } catch { resolve(null); return; }
      let done = false;
      let failed = false;
      const finish = (result: unknown | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => { failed = true; child.kill("SIGKILL"); }, TIMEOUT_MS);
      const chunks: Buffer[] = [];
      let size = 0;
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxOutput) { failed = true; child.kill("SIGKILL"); }
        else chunks.push(chunk);
      });
      child.on("error", () => { failed = true; finish(null); });
      child.on("close", code => {
        if (failed || code !== 0 || size > maxOutput) return finish(null);
        try { finish(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
        catch { finish(null); }
      });
      child.stdin.on("error", () => { failed = true; child.kill("SIGKILL"); });
      child.stdin.end(input);
      });
    } finally {active--;}
  } finally {if(optionalC3b)releaseOptionalC3b();}
}

/** Shared bounded-child runner for sibling staging write commands (membership). */
export const runStagingWriteChild = run;

export async function previewPrivateTaskTitleInChild(
  config: StagingPersonalReadConfig, taskId: string, expectedRevision?: string,
): Promise<Preview | null> {
  const value = await run(config, "target-staging-title-preview-child.mjs",
    JSON.stringify({ taskId, ...(expectedRevision === undefined ? {} : { expectedRevision }) }));
  return parsePreview(value);
}

export async function writePrivateTaskTitleInChild(
  config: StagingPersonalReadConfig, request: TargetStagingTaskTitleWriteRequest,
): Promise<Write | null> {
  const value = await run(config, "target-staging-title-write-child.mjs", JSON.stringify(request));
  return parseWrite(value);
}

export async function readPrivateTaskTitleCommandStatusInChild(
  config: StagingPersonalReadConfig, request: TargetStagingTaskTitleWriteRequest,
): Promise<Status | null> {
  const value = await run(config, "target-staging-title-status-child.mjs", JSON.stringify(request));
  return parseStatus(value);
}


/** R2c.1 task delete command (private owner or shared editor/admin; ACL re-checked in the write TX). */
export async function deleteTaskInChild(
  config: StagingPersonalReadConfig, request: TargetStagingTaskDeleteRequest,
): Promise<DeleteWrite | null> {
  const value = await run(config, "target-staging-delete-write-child.mjs", JSON.stringify(request));
  return parseDeleteWrite(value);
}

export async function readTaskDeleteCommandStatusInChild(
  config: StagingPersonalReadConfig, request: TargetStagingTaskDeleteRequest,
): Promise<Status | null> {
  const value = await run(config, "target-staging-delete-status-child.mjs", JSON.stringify(request));
  return parseStatus(value);
}

/** A read-only note status child returns no note content and no receipt key. */
export async function readStagingNoteEditCommandStatusInChild(
  config: StagingPersonalReadConfig,
  request: import("./target-note-staging-writer").TargetStagingNoteEditRequest,
): Promise<Status | null> {
  const value = await run(config, "target-staging-note-status-child.mjs", JSON.stringify(request));
  return parseStatus(value);
}

/** Read-only content-free receipt lookup after a tab reload. */
export async function readStagingNoteEditRecoveryInChild(
  config:StagingPersonalReadConfig,commandId:string,
):Promise<import("./target-note-command-status").TargetNoteEditRecovery|null>{
  const value=await run(config,"target-staging-note-recovery-child.mjs",JSON.stringify({commandId}));
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const v=value as Record<string,unknown>;
  if(v.ok===true&&v.status==="not_recorded"&&Object.keys(v).sort().join(",")==="ok,status")
    return {ok:true,status:"not_recorded"};
  if(v.ok===true&&v.status==="committed"&&typeof v.noteId==="string"&&
     typeof v.areaId==="string"&&Object.keys(v).sort().join(",")==="areaId,noteId,ok,status")
    return {ok:true,status:"committed",noteId:v.noteId,areaId:v.areaId};
  if(v.ok===false&&v.reason==="unavailable"&&Object.keys(v).sort().join(",")==="ok,reason")
    return {ok:false,reason:"unavailable"};
  return null;
}

/** R2d.2c.2d: bounded staging-only note edit child. All content travels through stdin. */
export async function writeStagingNoteInChild(
  config: StagingPersonalReadConfig,
  request: import("./target-note-staging-writer").TargetStagingNoteEditRequest,
): Promise<Write | null> {
  const value = await run(config, "target-staging-note-write-child.mjs", JSON.stringify(request));
  return parseWrite(value);
}


/** R2d.2c.2f.4: bounded, read-only note delete command-status worker. */
export async function readStagingNoteDeleteCommandStatusInChild(
  config: StagingPersonalReadConfig,
  request: import("./target-note-delete-writer").TargetStagingNoteDeleteRequest,
): Promise<Status | null> {
  const value = await run(config, "target-staging-note-delete-status-child.mjs", JSON.stringify(request));
  return parseStatus(value);
}

/** R2d.2c.2f.3: bounded HTTP note deletion worker, no note contents in output. */
export async function deleteStagingNoteInChild(
  config: StagingPersonalReadConfig,
  request: import("./target-note-delete-writer").TargetStagingNoteDeleteRequest,
): Promise<DeleteWrite | null> {
  const value = await run(config, "target-staging-note-delete-child.mjs", JSON.stringify(request));
  return parseDeleteWrite(value);
}

/** Content-free actor-scoped project rename receipt lookup. */
export async function readProjectTitleRecoveryInChild(
  config:StagingPersonalReadConfig,commandId:string,
):Promise<import("./target-project-title-command-status").TargetProjectTitleRecovery|null>{
  const value=await run(config,"target-staging-project-title-recovery-child.mjs",JSON.stringify({commandId}));
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const v=value as Record<string,unknown>,keys=Object.keys(v).sort().join(",");
  if(v.ok===true&&v.status==="not_recorded"&&keys==="ok,status")
    return {ok:true,status:"not_recorded"};
  if(v.ok===true&&v.status==="committed"&&keys==="areaId,ok,projectId,status"&&
    typeof v.projectId==="string"&&typeof v.areaId==="string")
    return {ok:true,status:"committed",projectId:v.projectId,areaId:v.areaId};
  if(v.ok===false&&v.reason==="unavailable"&&keys==="ok,reason")
    return {ok:false,reason:"unavailable"};
  return null;
}

type TitleCancel = {ok:true;status:"committed"|"cancelled"}|
  {ok:false;reason:"unavailable"|"session_revoked"|"resync_required"|"write_failed"};
export async function cancelProjectTitleInChild(
  config:StagingPersonalReadConfig,
  request:import("./target-project-title-cancel").ProjectTitleCancelCommand,
  expectedActorUserId:string,
):Promise<TitleCancel|null>{
  // Actor ID comes ONLY from the independently authorized server read,
  // never from user JSON. The child rechecks it within the write transaction.
  const v=await run(config,"target-staging-project-title-cancel-child.mjs",
    JSON.stringify({command:request,expectedActorUserId}));
  if(!v||typeof v!=="object"||Array.isArray(v))return null;
  const x=v as Record<string,unknown>,keys=Object.keys(x).sort().join(",");
  if(keys==="ok,status"&&x.ok===true&&(x.status==="cancelled"||x.status==="committed"))
    return {ok:true,status:x.status};
  if(keys==="ok,reason"&&x.ok===false&&
    (x.reason==="unavailable"||x.reason==="session_revoked"||x.reason==="resync_required"||x.reason==="write_failed"))
    return {ok:false,reason:x.reason};
  return null;
}

/** Bounded project rename worker; request content is passed only via stdin. */
export async function writeProjectTitleInChild(
  config: StagingPersonalReadConfig, request: import("./target-project-title-writer").ProjectTitleCommand,
  expectedActorUserId:string,
): Promise<Write | null> {
  return parseWrite(await run(config, "target-staging-project-title-write-child.mjs",
    JSON.stringify({command:request,expectedActorUserId})));
}
