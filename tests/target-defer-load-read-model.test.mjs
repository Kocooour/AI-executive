import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdtempSync,mkdirSync,rmSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {after,test} from "node:test";

const root=mkdtempSync(path.join(os.tmpdir(),"lumi-v28-defer-load-"));
const legacy=path.join(root,"legacy");mkdirSync(legacy);
const old=process.env.AI_EXECUTIVE_DATA_DIR;process.env.AI_EXECUTIVE_DATA_DIR=legacy;
const {bootstrapIsolatedTargetStore}=await import("../lib/target-store-bootstrap.ts");
const {readAuthorizedDeferLoad,readAuthorizedSomedayTasks}=await import("../lib/target-defer-load-read-model.ts");
const {parseStagingDeferLoad,parseStagingSomedayTasks}=await import("../lib/target-staging-read-process.ts");
const dbs=[];
after(()=>{for(const d of dbs)d.close();
  if(old===undefined)delete process.env.AI_EXECUTIVE_DATA_DIR;else process.env.AI_EXECUTIVE_DATA_DIR=old;
  rmSync(root,{recursive:true,force:true});});
function fixture(){
  const stage=bootstrapIsolatedTargetStore({stagingDirectory:path.join(root,randomUUID()),ownerUserId:"alice"});
  const db=new DatabaseSync(stage.databasePath);db.exec("PRAGMA foreign_keys=ON");dbs.push(db);
  for(const who of ["bob","carol","dave"]){
    db.prepare("INSERT INTO identities(id) VALUES (?)").run(who);
    db.prepare("INSERT INTO workspaces(id,kind,owner_user_id) VALUES (?,'personal',?)").run(who+"-ws",who);
    db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id,system_key) VALUES (?,?,'private',?,?,'unassigned')").run(who+"-p",who,who+"-ws",who);
  }
  db.prepare("INSERT INTO workspaces(id,kind,owner_user_id) VALUES ('fam','shared','alice')").run();
  db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id) VALUES ('fam-a','Family','shared','fam','alice')").run();
  db.prepare("INSERT INTO workspaces(id,kind,owner_user_id) VALUES ('hid','shared','carol')").run();
  db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id) VALUES ('hid-a','Hidden','shared','hid','carol')").run();
  for(const [a,u,r] of [["fam-a","alice","admin"],["fam-a","bob","editor"],["fam-a","carol","viewer"],["hid-a","carol","admin"],["hid-a","dave","editor"]])
    db.prepare("INSERT INTO area_members(area_id,user_id,role) VALUES (?,?,?)").run(a,u,r);
  const t=db.prepare("INSERT INTO tasks(id,area_id,title,assignee_user_id,due_on) VALUES (?,?,?,?,?)");
  t.run("subject",stage.unassignedAreaId,"Subject",null,"2026-12-20");
  t.run("a-private",stage.unassignedAreaId,"Alice private",null,"2026-12-09");
  t.run("a-planned",stage.unassignedAreaId,"Alice planned",null,null);
  t.run("a-someday",stage.unassignedAreaId,"Alice someday",null,"2026-12-09");
  t.run("a-shared",'fam-a',"Alice shared","alice","2026-12-09");
  t.run("bob-shared","fam-a","Bob shared","bob","2026-12-09");
  t.run("free-shared","fam-a","Unassigned",null,"2026-12-09");
  return {stage,db,t};
}
const mk=()=>{
  const f=fixture();
  f.db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES ('alice','a-planned','2026-12-10')").run();
  f.db.prepare("INSERT INTO personal_task_someday(user_id,task_id) VALUES ('alice','a-someday')").run();
  // another member's private schedule and hidden-Area work, none of it may leak
  f.db.prepare("INSERT INTO tasks(id,area_id,title,assignee_user_id,due_on) VALUES ('bob-private','bob-p','Bob secret',NULL,'2026-12-09')").run();
  f.db.prepare("INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES ('bob','bob-shared','2026-12-09')").run();
  f.db.prepare("INSERT INTO tasks(id,area_id,title,assignee_user_id,due_on) VALUES ('hidden','hid-a','Hidden Area',NULL,'2026-12-09')").run();
  return f;
};
const load=(f,actor,task="subject")=>readAuthorizedDeferLoad(f.db,actor,task,"2026-12-07",f.stage.restoreGeneration);
const byDay=l=>Object.fromEntries(l.loads.map(x=>[x.day,[x.own,x.shared]]));

test("own work by the actor's own When, shared work of others by the shared deadline only",()=>{
  const f=mk(),l=load(f,"alice");
  assert.equal(l.dueOn,"2026-12-20");
  const days=byDay(l);
  // 12-09: a-private (due) + a-shared (own, shared+assigned to alice) = own 2; bob-shared and free-shared = shared 2;
  // Someday task is excluded; a-planned moves to 12-10 by the actor's When
  assert.deepEqual(days["2026-12-09"],[2,2]);
  assert.deepEqual(days["2026-12-10"],[1,0]);
  assert.equal(JSON.stringify(l).includes("secret"),false);
});
test("another member's When, Someday, private tasks and hidden Areas never change or appear",()=>{
  const f=mk();const before=JSON.stringify(load(f,"alice"));
  f.db.prepare("UPDATE personal_task_plans SET when_on='2026-12-15' WHERE user_id='bob'").run();
  f.db.prepare("INSERT INTO personal_task_someday(user_id,task_id) VALUES ('bob','bob-private')").run();
  f.db.prepare("INSERT INTO tasks(id,area_id,title,due_on) VALUES ('more-private','bob-p','x','2026-12-12')").run();
  f.db.prepare("INSERT INTO tasks(id,area_id,title,due_on) VALUES ('more-hidden','hid-a','x','2026-12-12')").run();
  assert.equal(JSON.stringify(load(f,"alice")),before);
  // a changed shared deadline of someone else's task DOES move the count (G-A2)
  f.db.prepare("UPDATE tasks SET due_on='2026-12-11' WHERE id='bob-shared'").run();
  assert.notEqual(JSON.stringify(load(f,"alice")),before);
});
test("not plannable or inaccessible tasks give no answer",()=>{
  const f=mk();
  assert.equal(load(f,"alice","bob-private"),null,"foreign private task");
  assert.equal(load(f,"alice","hidden"),null,"inaccessible Area");
  assert.equal(load(f,"carol","free-shared"),null,"viewer cannot plan");
  assert.equal(load(f,"alice","bob-shared"),null,"another member's task is not the actor's plan");
  assert.equal(load(f,"alice","missing"),null);
  assert.equal(readAuthorizedDeferLoad(f.db,"alice","subject","2026-02-30",f.stage.restoreGeneration),null);
});
test("Someday list holds only the actor's own tasks",()=>{
  const f=mk();
  f.db.prepare("INSERT INTO personal_task_someday(user_id,task_id) VALUES ('bob','bob-private')").run();
  assert.deepEqual(readAuthorizedSomedayTasks(f.db,"alice").tasks.map(t=>t.taskId),["a-someday"]);
  assert.deepEqual(readAuthorizedSomedayTasks(f.db,"bob").tasks.map(t=>t.taskId),["bob-private"]);
  assert.deepEqual(readAuthorizedSomedayTasks(f.db,"dave").tasks,[]);
});
test("My Plan day read leaves Someday tasks out of every window",async()=>{
  const {readAuthorizedMyPlanDayTaskPage}=await import("../lib/target-my-plan-day-task-read-model.ts");
  const f=mk();
  const ids=window=>readAuthorizedMyPlanDayTaskPage(f.db,{actorUserId:"alice",areaFilter:"all",
    window,evaluationDate:"2026-12-07",throughDate:window==="upcoming"?"2026-12-31":null,limit:100,offset:0,
    restoreGeneration:f.stage.restoreGeneration}).tasks.map(t=>t.taskId);
  for(const w of ["today","upcoming","undated"])assert.equal(ids(w).includes("a-someday"),false,w);
  assert.equal(ids("upcoming").includes("a-private"),true);
});
test("child DTO parsers are strict",()=>{
  const ok={ok:true,kind:"defer-load",dueOn:null,evaluationDate:"2026-12-07",loads:[{day:"2026-12-08",own:1,shared:0}]};
  assert.equal(parseStagingDeferLoad(ok,"2026-12-07").ok,true);
  for(const bad of [{...ok,actor:"alice"},{...ok,loads:[{day:"2026-12-08",own:1,shared:0,title:"x"}]},
    {...ok,loads:[{day:"2026-12-09",own:1,shared:0},{day:"2026-12-08",own:1,shared:0}]},
    {...ok,evaluationDate:"2026-12-08"},{...ok,loads:[{day:"2026-12-08",own:-1,shared:0}]}])
    assert.equal(parseStagingDeferLoad(bad,"2026-12-07"),null);
  assert.equal(parseStagingSomedayTasks({ok:true,kind:"someday",hasMore:false,tasks:[{taskId:"t",title:"T",projectId:null,areaId:"a",areaKind:"private",dueOn:null,actor:"x"}]}),null);
});
