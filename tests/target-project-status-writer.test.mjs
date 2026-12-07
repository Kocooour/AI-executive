import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdtempSync,mkdirSync,rmSync,readFileSync,writeFileSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {after,test} from "node:test";

const root=mkdtempSync(path.join(os.tmpdir(),"lumi-v28-project-status-"));
const legacy=path.join(root,"legacy");mkdirSync(legacy);
writeFileSync(path.join(legacy,"sentinel"),"unchanged");
const oldData=process.env.AI_EXECUTIVE_DATA_DIR;process.env.AI_EXECUTIVE_DATA_DIR=legacy;
const {bootstrapIsolatedTargetStore}=await import("../lib/target-store-bootstrap.ts");
const {TargetStagingSessionAuthority}=await import("../lib/target-staging-session-authority.ts");
const {inspectIsolatedTargetStore}=await import("../lib/target-store-preflight.ts");
const {validTargetProjectStatusCommand}=await import("../lib/target-project-status-writer.ts");
const all=[];
function fixture(){
  const stage=bootstrapIsolatedTargetStore({stagingDirectory:path.join(root,randomUUID()),ownerUserId:"alice"});
  const db=new DatabaseSync(stage.databasePath);db.exec("PRAGMA foreign_keys=ON");
  for(const actor of ["bob","carol","dave"]){
    db.prepare("INSERT INTO identities(id) VALUES (?)").run(actor);
    db.prepare("INSERT INTO workspaces(id,kind,owner_user_id) VALUES (?,'personal',?)").run(actor+"-ws",actor);
    db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id,system_key) VALUES (?,?,'private',?,?,'unassigned')").run(actor+"-area",actor,actor+"-ws",actor);
  }
  db.prepare("INSERT INTO workspaces(id,kind,owner_user_id) VALUES ('family','shared','alice')").run();
  db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id) VALUES ('family-area','Family','shared','family','alice')").run();
  for(const [who,role] of [["alice","admin"],["bob","editor"],["carol","viewer"]])
    db.prepare("INSERT INTO area_members(area_id,user_id,role) VALUES ('family-area',?,?)").run(who,role);
  const p=db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)");
  p.run("empty",stage.unassignedAreaId,"Empty");p.run("mine",stage.unassignedAreaId,"Mine");
  p.run("shared","family-area","Shared");p.run("bobs","bob-area","Bob private");
  const t=db.prepare("INSERT INTO tasks(id,project_id,title,assignee_user_id) VALUES (?,?,?,?)");
  t.run("m1","mine","One",null);t.run("m2","mine","Two",null);
  t.run("s1","shared","Alice shared","alice");t.run("s2","shared","Bob shared","bob");t.run("s3","shared","Free",null);
  t.run("b1","bobs","Bob task",null);
  db.prepare("UPDATE tasks SET status='completed',completed_at_ms=1 WHERE id='m2'").run();
  db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES ('alice','m1','2026-12-20')").run();
  const authority=new TargetStagingSessionAuthority({stagingDirectory:stage.directory,expectedRestoreGeneration:stage.restoreGeneration});
  const fx={stage,db,authority,store:{stagingDirectory:stage.directory,expectedRestoreGeneration:stage.restoreGeneration}};
  all.push(fx);return fx;
}
after(()=>{for(const fx of all){fx.authority.close();fx.db.close();}
  if(oldData===undefined)delete process.env.AI_EXECUTIVE_DATA_DIR;else process.env.AI_EXECUTIVE_DATA_DIR=oldData;
  assert.equal(readFileSync(path.join(legacy,"sentinel"),"utf8"),"unchanged");
  rmSync(root,{recursive:true,force:true});});
const token=(fx,who)=>fx.authority.issueWritable(who).sessionToken;
function complete(fx,who,projectId,scope,overrides={}){
  const p=fx.authority.previewProjectStatus(who,projectId);
  assert.ok(p,"preview for "+who+" "+projectId);
  return {commandId:randomUUID(),projectId,status:"completed",scope,expectedRevision:p.expectedRevision,
    expectedOpenTasksDigest:p.openTasksDigest,writeAreaId:p.writeAreaId,
    restoreGeneration:fx.stage.restoreGeneration,...overrides};
}
const proj=(fx,id)=>({...fx.db.prepare("SELECT status,completed_at_ms IS NOT NULL AS has,revision FROM projects WHERE id=?").get(id)});
const taskStatus=(fx,id)=>fx.db.prepare("SELECT status FROM tasks WHERE id=?").get(id).status;
const snapshot=fx=>JSON.stringify([fx.db.prepare("SELECT id,status,revision FROM tasks ORDER BY id").all(),fx.db.prepare("SELECT id,status,revision FROM projects ORDER BY id").all()]);

test("command contract is strict",()=>{
  const fx=fixture();const c=complete(fx,"alice","empty","project_only");
  assert.equal(validTargetProjectStatusCommand(c),true);
  for(const bad of [{status:"open"},{actor:"bob"},{scope:"x"},{expectedOpenTasksDigest:"zz"},{expectedRevision:"a"}])
    assert.equal(validTargetProjectStatusCommand({...c,...bad}),false,JSON.stringify(bad));
  const {expectedOpenTasksDigest,...noDigest}=c;
  assert.equal(validTargetProjectStatusCommand(noDigest),false);
});
test("a project without open tasks completes in one write and Undo restores it",()=>{
  const fx=fixture(),tk=token(fx,"alice");
  const c=complete(fx,"alice","empty","project_only");
  assert.deepEqual(fx.authority.changeProjectStatus(tk,c),{ok:true,taskCount:0});
  assert.deepEqual(proj(fx,"empty"),{status:"completed",has:1,revision:1});
  assert.deepEqual(fx.authority.changeProjectStatus(tk,c),{ok:true,replayed:true,taskCount:0});
  assert.equal(proj(fx,"empty").revision,1,"replay writes nothing");
  assert.equal(fx.authority.changeProjectStatus(tk,{...c,expectedRevision:"f".repeat(64)}).reason,"idempotency_conflict");
  const p=fx.authority.previewProjectStatus("alice","empty");
  const undo={commandId:randomUUID(),projectId:"empty",status:"open",scope:"project_only",
    expectedRevision:p.expectedRevision,writeAreaId:p.writeAreaId,
    restoreGeneration:fx.stage.restoreGeneration,undoOf:c};
  assert.deepEqual(fx.authority.changeProjectStatus(tk,undo),{ok:true,taskCount:0});
  assert.deepEqual(proj(fx,"empty"),{status:"open",has:0,revision:2});
  assert.equal(inspectIsolatedTargetStore({...fx.store,mode:"r2-model"}).ok,true);
});
test("open tasks: refused without the explicit scope; atomic with it; exact Undo set",()=>{
  const fx=fixture(),tk=token(fx,"alice");
  const before=snapshot(fx);
  const refused=complete(fx,"alice","mine","project_only");
  assert.deepEqual(fx.authority.changeProjectStatus(tk,refused),{ok:false,reason:"open_tasks_present"});
  assert.equal(snapshot(fx),before,"no partial effect");
  const stale=complete(fx,"alice","mine","with_open_tasks",{expectedOpenTasksDigest:"a".repeat(64)});
  assert.deepEqual(fx.authority.changeProjectStatus(tk,stale),{ok:false,reason:"stale_revision"});
  assert.equal(snapshot(fx),before);
  const c=complete(fx,"alice","mine","with_open_tasks");
  assert.equal(fx.authority.previewProjectStatus("alice","mine").openTaskCount,1,"already-done m2 is not counted");
  assert.deepEqual(fx.authority.changeProjectStatus(tk,c),{ok:true,taskCount:1});
  assert.equal(proj(fx,"mine").status,"completed");
  assert.equal(taskStatus(fx,"m1"),"completed");assert.equal(taskStatus(fx,"m2"),"completed");
  assert.equal(fx.db.prepare("SELECT COUNT(*) AS n FROM personal_task_plans WHERE task_id='m1'").get().n,0);
  const m2rev=fx.db.prepare("SELECT revision FROM tasks WHERE id='m2'").get().revision;
  const p=fx.authority.previewProjectStatus("alice","mine");
  const undo={commandId:randomUUID(),projectId:"mine",status:"open",scope:"project_only",
    expectedRevision:p.expectedRevision,writeAreaId:p.writeAreaId,restoreGeneration:fx.stage.restoreGeneration,undoOf:c};
  assert.deepEqual(fx.authority.changeProjectStatus(tk,undo),{ok:true,taskCount:1});
  assert.equal(proj(fx,"mine").status,"open");
  assert.equal(taskStatus(fx,"m1"),"open");
  assert.equal(taskStatus(fx,"m2"),"completed","a task that was already done stays done");
  assert.equal(fx.db.prepare("SELECT revision FROM tasks WHERE id='m2'").get().revision,m2rev);
  assert.equal(fx.db.prepare("SELECT when_on AS d FROM personal_task_plans WHERE user_id='alice' AND task_id='m1'").get().d,"2026-12-20","the actor's own day returns");
  assert.equal(fx.db.prepare("SELECT COUNT(*) AS n FROM project_status_receipt_tasks").get().n,1);
  assert.equal(inspectIsolatedTargetStore({...fx.store,mode:"r2-model"}).ok,true);
});
test("Undo is all-or-nothing when any affected row changed afterwards",()=>{
  const fx=fixture(),tk=token(fx,"alice");
  const c=complete(fx,"alice","mine","with_open_tasks");
  assert.equal(fx.authority.changeProjectStatus(tk,c).ok,true);
  fx.db.prepare("UPDATE tasks SET title='Edited' WHERE id='m1'").run();
  const p=fx.authority.previewProjectStatus("alice","mine");
  const undo={commandId:randomUUID(),projectId:"mine",status:"open",scope:"project_only",
    expectedRevision:p.expectedRevision,writeAreaId:p.writeAreaId,restoreGeneration:fx.stage.restoreGeneration,undoOf:c};
  const before=snapshot(fx);
  assert.deepEqual(fx.authority.changeProjectStatus(tk,undo),{ok:false,reason:"stale_revision"});
  assert.equal(snapshot(fx),before,"no partial reversal");
});
test("shared Area: authorization of the project and every task, no partial effect",()=>{
  const fx=fixture();const before=snapshot(fx);
  // viewer and non-members get no preview and no write
  assert.equal(fx.authority.previewProjectStatus("carol","shared"),null);
  assert.equal(fx.authority.previewProjectStatus("dave","shared"),null);
  assert.equal(fx.authority.previewProjectStatus("alice","bobs"),null,"foreign private project");
  const bobCommand=complete(fx,"bob","shared","with_open_tasks");
  for(const who of ["carol","dave"]){
    const r=fx.authority.changeProjectStatus(token(fx,who),{...bobCommand,commandId:randomUUID()});
    assert.equal(r.ok,false);assert.notEqual(r.reason,"stale_revision");
  }
  assert.equal(fx.authority.changeProjectStatus(token(fx,"alice"),{...bobCommand,projectId:"bobs"}).ok,false);
  assert.equal(snapshot(fx),before);
  // an editor completes the project including tasks assigned to others, atomically
  assert.deepEqual(fx.authority.changeProjectStatus(token(fx,"bob"),bobCommand),{ok:true,taskCount:3});
  assert.deepEqual(["s1","s2","s3"].map(id=>taskStatus(fx,id)),["completed","completed","completed"]);
  // a task made unwritable (task in a revoked state) rolls the whole write back
});
test("revoked write permission between preview and write rejects without effect",()=>{
  const fx=fixture();
  const c=complete(fx,"bob","shared","with_open_tasks");
  fx.db.prepare("UPDATE tasks SET assignee_user_id=NULL WHERE assignee_user_id='bob'").run();
  fx.db.prepare("UPDATE area_members SET role='viewer' WHERE area_id='family-area' AND user_id='bob'").run();
  const before=snapshot(fx);
  const r=fx.authority.changeProjectStatus(token(fx,"bob"),c);
  assert.equal(r.ok,false);assert.equal(snapshot(fx),before);
});
test("more than 200 open tasks is a deterministic refusal",()=>{
  const fx=fixture();
  const ins=fx.db.prepare("INSERT INTO tasks(id,project_id,title) VALUES (?,?,?)");
  for(let i=0;i<201;i++)ins.run("bulk"+i,"empty","Bulk "+i);
  const p=fx.authority.previewProjectStatus("alice","empty");
  assert.equal(p.tooManyTasks,true);assert.equal(p.openTaskCount,201);
  const before=snapshot(fx);
  assert.deepEqual(fx.authority.changeProjectStatus(token(fx,"alice"),complete(fx,"alice","empty","with_open_tasks")),
    {ok:false,reason:"too_many_tasks"});
  assert.equal(snapshot(fx),before);
});
test("reopen: completed project reopens; unchanged and stale CAS are refused",()=>{
  const fx=fixture(),tk=token(fx,"alice");
  assert.equal(fx.authority.changeProjectStatus(tk,complete(fx,"alice","empty","project_only")).ok,true);
  const p=fx.authority.previewProjectStatus("alice","empty");
  const reopen={commandId:randomUUID(),projectId:"empty",status:"open",scope:"project_only",
    expectedRevision:p.expectedRevision,writeAreaId:p.writeAreaId,restoreGeneration:fx.stage.restoreGeneration};
  assert.equal(fx.authority.changeProjectStatus(tk,{...reopen,expectedRevision:"e".repeat(64),commandId:randomUUID()}).reason,"stale_revision");
  assert.deepEqual(fx.authority.changeProjectStatus(tk,reopen),{ok:true,taskCount:0});
  assert.equal(proj(fx,"empty").status,"open");
  const again=fx.authority.previewProjectStatus("alice","empty");
  assert.equal(fx.authority.changeProjectStatus(tk,{...reopen,commandId:randomUUID(),expectedRevision:again.expectedRevision}).reason,"unchanged");
});

test("adding a task to a completed project reopens it atomically with a receipt",()=>{
  const fx=fixture(),tk=token(fx,"alice");
  assert.equal(fx.authority.changeProjectStatus(tk,complete(fx,"alice","empty","project_only")).ok,true);
  const taskId=randomUUID();
  const created=fx.authority.createPrivateStructure(tk,"project-task",{
    commandId:randomUUID(),projectId:"empty",taskId,title:"New work",
    restoreGeneration:fx.stage.restoreGeneration});
  assert.equal(created.ok,true,JSON.stringify(created));
  assert.equal(created.projectReopened,true,"the create reports the reopen (#533), never silent");
  assert.deepEqual(proj(fx,"empty"),{status:"open",has:0,revision:2});
  assert.equal(fx.db.prepare("SELECT status FROM tasks WHERE id=?").get(taskId).status,"open");
  const receipt=fx.db.prepare("SELECT action,project_revision_before AS b,project_revision_after AS a FROM project_status_receipts WHERE action='auto_reopen'").get();
  assert.deepEqual({...receipt},{action:"auto_reopen",b:1,a:2});
  assert.equal(inspectIsolatedTargetStore({...fx.store,mode:"r2-model"}).ok,true);
  // An already open project is untouched by a further task.
  const before=proj(fx,"empty").revision;
  assert.equal(fx.authority.createPrivateStructure(tk,"project-task",{
    commandId:randomUUID(),projectId:"empty",taskId:randomUUID(),title:"More",
    restoreGeneration:fx.stage.restoreGeneration}).ok,true);
  assert.equal(proj(fx,"empty").revision,before);
});

test("#533 project-task create reports projectReopened from the immutable receipt: original, replay, recovery",()=>{
  const fx=fixture(),tk=token(fx,"alice");
  assert.equal(fx.authority.changeProjectStatus(tk,complete(fx,"alice","empty","project_only")).ok,true);
  const command={commandId:randomUUID(),projectId:"empty",taskId:randomUUID(),title:"Reopening work",
    restoreGeneration:fx.stage.restoreGeneration};
  assert.deepEqual(fx.authority.createPrivateStructure(tk,"project-task",command),{ok:true,projectReopened:true});
  // The project is open now: the replay still reports the ORIGINAL reopen (from its receipt).
  assert.deepEqual(fx.authority.createPrivateStructure(tk,"project-task",command),
    {ok:true,replayed:true,projectReopened:true});
  const recovered=fx.authority.privateStructureCreateRecovery(tk,"project-task",command.commandId);
  assert.equal(recovered.status,"committed");
  assert.equal(recovered.projectReopened,true);
  assert.equal(recovered.id,command.taskId);
  // A further task into the now OPEN project: no flag, neither originally, on replay nor in recovery.
  const plain={...command,commandId:randomUUID(),taskId:randomUUID(),title:"Plain"};
  assert.deepEqual(fx.authority.createPrivateStructure(tk,"project-task",plain),{ok:true});
  assert.deepEqual(fx.authority.createPrivateStructure(tk,"project-task",plain),{ok:true,replayed:true});
  assert.equal("projectReopened" in fx.authority.privateStructureCreateRecovery(tk,"project-task",plain.commandId),false);
  // A project create never carries the flag.
  const area=fx.db.prepare("SELECT area_id FROM projects WHERE id='empty'").get().area_id;
  const project={commandId:randomUUID(),projectId:randomUUID(),areaId:area,title:"New project",
    restoreGeneration:fx.stage.restoreGeneration};
  assert.deepEqual(fx.authority.createPrivateStructure(tk,"project",project),{ok:true});
  assert.equal(fx.db.prepare("SELECT COUNT(*) AS n FROM project_status_receipts WHERE action='auto_reopen'").get().n,1);
});
