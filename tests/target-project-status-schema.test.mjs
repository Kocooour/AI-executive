import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,readFileSync,rmSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import {createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {after,test} from "node:test";
import {DROP_V28_SQL} from "./support/target-v28-downgrade.mjs";

const root=mkdtempSync(path.join(os.tmpdir(),"lumi-v28-status-"));
const legacy=path.join(root,"legacy");mkdirSync(legacy);
const prev=process.env.AI_EXECUTIVE_DATA_DIR;process.env.AI_EXECUTIVE_DATA_DIR=legacy;
const {bootstrapIsolatedTargetStore,TARGET_STORE_SCHEMA_VERSION}=await import("../lib/target-store-bootstrap.ts");
const {upgradeTargetStagingProjectStatusV27}=await import("../lib/target-project-status-schema-upgrade.ts");
const {inspectIsolatedTargetStore}=await import("../lib/target-store-preflight.ts");
const sha=f=>createHash("sha256").update(readFileSync(f)).digest("hex");
let n=0;const open=[];
after(()=>{for(const d of open)try{d.close()}catch{}
  if(prev===undefined)delete process.env.AI_EXECUTIVE_DATA_DIR;else process.env.AI_EXECUTIVE_DATA_DIR=prev;
  rmSync(root,{recursive:true,force:true});});
function fresh(){
  const stage=bootstrapIsolatedTargetStore({stagingDirectory:path.join(root,"s"+(++n)),ownerUserId:"alice"});
  const store={stagingDirectory:stage.directory,expectedRestoreGeneration:stage.restoreGeneration};
  const db=new DatabaseSync(stage.databasePath);db.exec("PRAGMA foreign_keys=ON");open.push(db);
  return {stage,store,db};
}
const schema=db=>JSON.stringify(db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name,tbl_name").all());
const insertV27=({stage,db})=>{
  db.prepare("INSERT INTO projects(id,area_id,title) VALUES ('p',?,'P')").run(stage.unassignedAreaId);
  db.prepare("INSERT INTO tasks(id,area_id,title) VALUES ('t',?,'T')").run(stage.unassignedAreaId);
};
const v27=(name)=>{const f=fresh();insertV27(f);f.db.exec(DROP_V28_SQL);return f;};

test("fresh store is v28 and passes the current-schema check",()=>{
  const f=fresh();
  assert.equal(TARGET_STORE_SCHEMA_VERSION,28);
  assert.equal(inspectIsolatedTargetStore({...f.store,mode:"r2-model",requiredSchemaVersion:28}).ok,true);
});

test("explicit v27 to v28 upgrade is exact, preserves rows and equals a fresh schema",()=>{
  const f=v27();
  assert.equal(inspectIsolatedTargetStore({...f.store,mode:"r2-model"}).ok,true,"v27 is canonical before upgrading");
  assert.deepEqual(inspectIsolatedTargetStore({...f.store,mode:"r2-model",requiredSchemaVersion:28}).issues,["schema_invalid"]);
  const before=f.db.prepare("SELECT id,title,status,revision FROM tasks WHERE id='t'").get();
  assert.deepEqual(upgradeTargetStagingProjectStatusV27(f.store),{ok:true,status:"upgraded"});
  assert.deepEqual({...f.db.prepare("SELECT id,title,status,revision FROM tasks WHERE id='t'").get()},{...before});
  assert.deepEqual({...f.db.prepare("SELECT status,completed_at_ms,revision FROM projects WHERE id='p'").get()},
    {status:"open",completed_at_ms:null,revision:0},"existing projects stay open and unrevised");
  assert.equal(f.db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get().value,"28");
  assert.equal(inspectIsolatedTargetStore({...f.store,mode:"r2-model",requiredSchemaVersion:28}).ok,true);
  assert.equal(schema(f.db),schema(fresh().db),"upgraded schema text equals fresh bootstrap");
  const journal=readFileSync(path.join(f.stage.directory,"lumi-target.journal"),"utf8");
  assert.match(journal,/"from":27/);assert.match(journal,/"to":28/);
  assert.deepEqual(upgradeTargetStagingProjectStatusV27(f.store),{ok:true,status:"already_current"});
});

test("tampered v27 schema fails closed without touching database or journal",()=>{
  const f=v27();
  f.db.exec("DROP TRIGGER task_triage_revision_guard");
  const paths=[f.stage.databasePath,path.join(f.stage.directory,"lumi-target.journal")];
  const before=paths.map(sha);
  assert.equal(upgradeTargetStagingProjectStatusV27(f.store).ok,false);
  assert.deepEqual(paths.map(sha),before);
});

test("project completion keeps status and time coherent and bumps the revision",()=>{
  const f=fresh();insertV27(f);const {db}=f;
  assert.throws(()=>db.prepare("UPDATE projects SET status='completed' WHERE id='p'").run(),/matching completion time/);
  assert.throws(()=>db.prepare("UPDATE projects SET completed_at_ms=5 WHERE id='p'").run(),/matching completion time/);
  assert.throws(()=>db.prepare("INSERT INTO projects(id,area_id,title,status) VALUES ('x',?,'X','completed')").run(f.stage.unassignedAreaId),/matching completion time/);
  const log=()=>db.prepare("SELECT COUNT(*) AS n FROM change_log WHERE entity_kind='project' AND entity_id='p'").get().n;
  const l=log();
  db.prepare("UPDATE projects SET status='completed',completed_at_ms=10 WHERE id='p'").run();
  assert.equal(db.prepare("SELECT revision FROM projects WHERE id='p'").get().revision,1);
  assert.equal(log(),l+1,"the sync change log records the completion");
  db.prepare("UPDATE projects SET status='open',completed_at_ms=NULL WHERE id='p'").run();
  assert.equal(db.prepare("SELECT revision FROM projects WHERE id='p'").get().revision,2);
  assert.equal(inspectIsolatedTargetStore({...f.store,mode:"r2-model"}).ok,true);
});

test("Someday is exclusive with a day, ACL-bound, epoch accounted and purged on completion",()=>{
  const f=fresh();insertV27(f);const {db}=f;
  const epoch=()=>db.prepare("SELECT revision FROM personal_plan_epochs WHERE user_id='alice'").get().revision;
  const e=epoch();
  db.prepare("INSERT INTO personal_task_someday(user_id,task_id) VALUES ('alice','t')").run();
  assert.equal(epoch(),e+1);
  assert.throws(()=>db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES ('alice','t','2026-12-10')").run(),/mutually exclusive/);
  assert.throws(()=>db.prepare("UPDATE personal_task_someday SET revision=1").run(),/immutable/);
  db.prepare("DELETE FROM personal_task_someday WHERE user_id='alice' AND task_id='t'").run();
  assert.equal(epoch(),e+2);
  db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES ('alice','t','2026-12-10')").run();
  assert.throws(()=>db.prepare("INSERT INTO personal_task_someday(user_id,task_id) VALUES ('alice','t')").run());
  db.prepare("DELETE FROM personal_task_plans").run();
  db.prepare("INSERT INTO personal_task_someday(user_id,task_id) VALUES ('alice','t')").run();
  assert.equal(inspectIsolatedTargetStore({...f.store,mode:"r2-model"}).ok,true);
  db.prepare("DELETE FROM personal_task_someday").run();
  db.prepare("INSERT INTO identities(id) VALUES ('bob')").run();
  assert.throws(()=>db.prepare("INSERT INTO personal_task_someday(user_id,task_id) VALUES ('bob','t')").run(),/owned or assigned/);
  db.prepare("INSERT INTO personal_task_someday(user_id,task_id) VALUES ('alice','t')").run();
  db.prepare("UPDATE tasks SET status='completed',completed_at_ms=5 WHERE id='t'").run();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM personal_task_someday").get().n,1,"Someday survives completion so Undo restores it");
  db.prepare("UPDATE tasks SET status='open',completed_at_ms=NULL WHERE id='t'").run();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM personal_task_someday").get().n,1);
  db.prepare("INSERT INTO identities(id) VALUES ('mallory')").run();
  db.prepare("INSERT INTO workspaces(id,kind,owner_user_id) VALUES ('fam','shared','alice')").run();
  db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id) VALUES ('fam-a','F','shared','fam','alice')").run();
  db.prepare("INSERT INTO area_members(area_id,user_id,role) VALUES ('fam-a','alice','admin')").run();
  db.prepare("UPDATE tasks SET project_id=NULL,area_id='fam-a' WHERE id='t'").run();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM personal_task_someday").get().n,0,"losing the right to plan removes Someday");
});

test("preflight rejects Someday rows forged around the guards",()=>{
  const f=fresh();insertV27(f);const {db}=f;
  db.prepare("INSERT INTO personal_task_someday(user_id,task_id) VALUES ('alice','t')").run();
  const guard=db.prepare("SELECT sql FROM sqlite_schema WHERE name='personal_task_plan_someday_exclusive'").get().sql;
  db.exec("DROP TRIGGER personal_task_plan_someday_exclusive");
  db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES ('alice','t','2026-12-10')").run();
  db.exec(guard);
  assert.ok(inspectIsolatedTargetStore({...f.store,mode:"r2-model"}).issues.includes("personal_plan_invalid"));
});

test("project status receipts are immutable and bounded",()=>{
  const f=fresh();insertV27(f);const {db}=f;
  const key="a".repeat(64);
  db.prepare("INSERT INTO project_status_receipts VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(key,"b".repeat(64),"alice","p","complete","project_only",null,f.stage.restoreGeneration,0,1,0,5);
  assert.throws(()=>db.prepare("UPDATE project_status_receipts SET task_count=0").run(),/immutable/);
  assert.throws(()=>db.prepare("DELETE FROM project_status_receipts").run(),/permanent/);
  assert.throws(()=>db.prepare("INSERT INTO project_status_receipts VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(key,"b".repeat(64),"alice","p","complete","project_only",null,f.stage.restoreGeneration,1,2,0,5));
  assert.throws(()=>db.prepare("INSERT INTO project_status_receipts VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("c".repeat(64),"b".repeat(64),"alice","p","undo","project_only",null,f.stage.restoreGeneration,0,1,0,5),/CHECK/);
  assert.equal(inspectIsolatedTargetStore({...f.store,mode:"r2-model"}).ok,true);
});
