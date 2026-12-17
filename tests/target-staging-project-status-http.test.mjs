import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {after,test} from "node:test";

const flags=["AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED","AI_EXECUTIVE_TARGET_STAGING_HTTP_WRITE_ENABLED",
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_PROJECT_STATUS_WRITE_ENABLED","AI_EXECUTIVE_TARGET_STAGING_HTTP_DEFER_LOAD_ENABLED"];
const vars=["NODE_ENV","AI_EXECUTIVE_DATA_DIR","AI_EXECUTIVE_AUTH_ENABLED","AI_EXECUTIVE_PASSWORD_HASH",
  "AI_EXECUTIVE_SESSION_SECRET",...flags,"AI_EXECUTIVE_TARGET_STAGING_DIRECTORY",
  "AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION","AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID"];
const previous=Object.fromEntries(vars.map(k=>[k,process.env[k]]));
const root=mkdtempSync(path.join(os.tmpdir(),"lumi-v28-status-http-"));
const legacy=path.join(root,"legacy");mkdirSync(legacy);
writeFileSync(path.join(legacy,"sentinel"),"unchanged");
Object.assign(process.env,{
  NODE_ENV:"production",AI_EXECUTIVE_DATA_DIR:legacy,AI_EXECUTIVE_AUTH_ENABLED:"true",
  AI_EXECUTIVE_PASSWORD_HASH:"scrypt:"+Buffer.alloc(16,1).toString("base64url")+":"+Buffer.alloc(64,2).toString("base64url"),
  AI_EXECUTIVE_SESSION_SECRET:"synthetic-project-status-http-session-secret-longer-than-32",
});
const setFlags=on=>{for(const f of flags){if(on)process.env[f]="true";else delete process.env[f];}};
const {bootstrapIsolatedTargetStore}=await import("../lib/target-store-bootstrap.ts");
const durable=await import("../lib/target-staging-durable-session.ts");
const {createSessionToken,sessionCookieName}=await import("./support/owner-session-test-cookie.mjs");
const status=await import("../app/api/target-staging/project-status/command/route.ts");
const planning=await import("../app/api/target-staging/task-temporal/planning/route.ts");
const {randomUUID}=await import("node:crypto");

const fixtures=[];let n=0;
after(()=>{for(const f of fixtures)f.db.close();
  for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  assert.equal(readFileSync(path.join(legacy,"sentinel"),"utf8"),"unchanged");
  rmSync(root,{recursive:true,force:true});});
function fixture(){
  setFlags(true);
  const stage=bootstrapIsolatedTargetStore({stagingDirectory:path.join(root,"s"+(++n)),ownerUserId:"alice"});
  const db=new DatabaseSync(stage.databasePath);db.exec("PRAGMA foreign_keys=ON");
  for(const who of ["bob","carol"]){
    db.prepare("INSERT INTO identities(id) VALUES (?)").run(who);
    db.prepare("INSERT INTO workspaces(id,kind,owner_user_id) VALUES (?,'personal',?)").run(who+"-ws",who);
    db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id,system_key) VALUES (?,?,'private',?,?,'unassigned')").run(who+"-area",who,who+"-ws",who);
  }
  db.prepare("INSERT INTO workspaces(id,kind,owner_user_id) VALUES ('family','shared','alice')").run();
  db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id) VALUES ('family-area','Family','shared','family','alice')").run();
  for(const [who,role] of [["alice","admin"],["bob","editor"],["carol","viewer"]])
    db.prepare("INSERT INTO area_members(area_id,user_id,role) VALUES ('family-area',?,?)").run(who,role);
  db.prepare("INSERT INTO projects(id,area_id,title) VALUES ('mine',?,'Mine')").run(stage.unassignedAreaId);
  db.prepare("INSERT INTO projects(id,area_id,title) VALUES ('shared','family-area','Shared')").run();
  db.prepare("INSERT INTO tasks(id,project_id,title) VALUES ('m1','mine','One')").run();
  db.prepare("INSERT INTO tasks(id,area_id,title) VALUES ('plain',?,'Plain')").run(stage.unassignedAreaId);
  Object.assign(process.env,{
    AI_EXECUTIVE_TARGET_STAGING_DIRECTORY:stage.directory,
    AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION:stage.restoreGeneration,
    AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID:"alice"});
  const fx={db,stage,store:{stagingDirectory:stage.directory,expectedRestoreGeneration:stage.restoreGeneration}};
  fixtures.push(fx);return fx;
}
const owner=()=>sessionCookieName+"="+createSessionToken();
const login=(f,who)=>{const x=durable.issueDurableTargetStagingSession(f.store,who,900);assert.equal(x.ok,true);
  return durable.TARGET_STAGING_SESSION_COOKIE+"="+x.sessionToken;};
const base="http://localhost:3001/api/target-staging/project-status/command";
const get=(q,cookie=owner())=>status.GET(new Request(base+q,{headers:{cookie,"x-forwarded-for":"10.7.1.1"}}));
const patch=(body,cookie=owner(),extra={})=>status.PATCH(new Request(base,{method:"PATCH",headers:{
  cookie,"content-type":"application/json","x-forwarded-for":"10.7.1.2",origin:"http://localhost:3001",
  "x-lumi-target-protocol":"1",...extra},body:typeof body==="string"?body:JSON.stringify(body)}));
const plan=(q,cookie=owner())=>planning.GET(new Request("http://localhost:3001/api/target-staging/task-temporal/planning"+q,{headers:{cookie,"x-forwarded-for":"10.7.1.3"}}));

test("both routes are default off and need an authenticated actor",async()=>{
  const f=fixture();setFlags(false);
  assert.equal((await get("?projectId=mine")).status,404);
  assert.equal((await patch({})).status,404);
  assert.equal((await plan("?kind=someday")).status,404);
  setFlags(true);
  assert.equal((await status.GET(new Request(base+"?projectId=mine"))).status,401);
  assert.equal((await plan("?kind=someday","")).status,401);
  void f;
});
test("preview and atomic completion over HTTP; replay; viewers, foreign data and extra fields are refused",async()=>{
  const f=fixture();
  const prev=await get("?projectId=mine");
  assert.equal(prev.status,200);
  const p=await prev.json();
  assert.deepEqual(Object.keys(p).sort(),["expectedRevision","openTaskCount","openTasksDigest","restoreGeneration","status","tooManyTasks","writeAreaId"]);
  assert.equal(p.openTaskCount,1);
  const command={commandId:randomUUID(),projectId:"mine",status:"completed",scope:"project_only",
    expectedRevision:p.expectedRevision,expectedOpenTasksDigest:p.openTasksDigest,
    writeAreaId:p.writeAreaId,restoreGeneration:p.restoreGeneration};
  const refused=await patch(command);
  assert.equal(refused.status,409);assert.deepEqual(await refused.json(),{error:"open_tasks_present"});
  assert.equal(f.db.prepare("SELECT status FROM projects WHERE id='mine'").get().status,"open");
  const withTasks={...command,commandId:randomUUID(),scope:"with_open_tasks"};
  const ok=await patch(withTasks);
  assert.equal(ok.status,200);assert.deepEqual(await ok.json(),{ok:true,taskCount:1});
  assert.equal(f.db.prepare("SELECT status FROM tasks WHERE id='m1'").get().status,"completed");
  const again=await patch(withTasks);
  assert.deepEqual(await again.json(),{ok:true,replayed:true,taskCount:1});
  assert.equal((await patch({...withTasks,actorUserId:"bob"})).status,400);
  assert.equal((await patch(withTasks,owner(),{origin:"http://evil.example"})).status>=400,true);
  // the viewer has neither preview nor write; a foreign private project does not exist for them
  const viewer=login(f,"carol");
  assert.equal((await get("?projectId=shared",viewer)).status,404);
  assert.equal((await get("?projectId=mine",viewer)).status,404);
  assert.equal((await patch({...withTasks,commandId:randomUUID(),projectId:"shared"},viewer)).status,404);
  assert.equal((await get("?projectId=mine&extra=1")).status,400);
});
test("planning reads: strict query, counts only, nothing for a task the actor cannot plan",async()=>{
  const f=fixture();
  const ok=await plan("?kind=defer-load&taskId=plain&date=2026-12-07");
  assert.equal(ok.status,200);
  const body=await ok.json();
  assert.deepEqual(Object.keys(body).sort(),["dueOn","evaluationDate","loads","restoreGeneration"]);
  assert.equal((await plan("?kind=defer-load&taskId=plain")).status,400);
  assert.equal((await plan("?kind=defer-load&taskId=plain&date=2026-02-30")).status,400);
  assert.equal((await plan("?kind=someday&taskId=plain")).status,400);
  assert.equal((await plan("?kind=defer-load&taskId=m1&date=2026-12-07",login(f,"carol"))).status,404);
  const someday=await plan("?kind=someday");
  assert.equal(someday.status,200);assert.deepEqual((await someday.json()).tasks,[]);
});
