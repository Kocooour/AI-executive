// Creates the REAL isolated target store of the personal acceptance run (opt-in
// LUMI_TARGET_PERSONAL_ACCEPTANCE_E2E). Run by playwright.config.ts with
// `node --experimental-loader scripts/target-staging-ts-loader.mjs`:
//   node ... e2e/target-personal-store-setup.mjs <run-dir> <owner-user-id> [1 = run dir created by the config]
// Prints the staging settings as JSON. The directory lives inside the Playwright run dir;
// no legacy data path or production state is touched. Direct SQL seeds ONLY what no
// route can create yet: private Area projects and a shared Area for an ACL
// revocation-between-search-and-click regression (one viewer per viewport).
import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PERSONAL_ACCEPTANCE_TIME_ZONE } from "./target-personal-time-zone.ts";

const [runDir, owner, createdByConfig] = process.argv.slice(2);
const fail = (message) => { process.stderr.write(`target-personal-store-setup: ${message}\n`); process.exit(2); };
if (!runDir || !path.isAbsolute(runDir) || !owner) fail("usage: <absolute run dir> <owner user id> [created-by-config]");
// The caller's REAL data directory (the one the bootstrap guard protects) is resolved BEFORE anything else and is
// never overridden here, so the guard stays meaningful: the run dir must neither equal nor lie inside it.
const real = (value) => { try { return realpathSync(value); } catch { return path.resolve(value); } };
const within = (child, parent) => child === parent || child.startsWith(parent + path.sep);
const { resolveDataDirectory } = await import("../lib/data-dir.ts");
const callerData = real(resolveDataDirectory());
const run = real(runDir);
if (within(run, callerData)) fail(`the run dir ${run} is inside the live data directory ${callerData}; refusing`);
if (createdByConfig !== "1" && !within(run, real(os.tmpdir()))) fail(`a preset run dir must live under ${real(os.tmpdir())}; refusing ${run}`);
if (!path.basename(run).startsWith("lumi-e2e-")) fail("the run dir must be a lumi-e2e-* directory");
const { bootstrapIsolatedTargetStore } = await import("../lib/target-store-bootstrap.ts");
const stage = bootstrapIsolatedTargetStore({ stagingDirectory: path.join(runDir, "target-store"), ownerUserId: owner });

// Only the explicitly opted-in C-3b real-store browser suite gets a separate
// independent, disposable consent fence. Never use or alter the fixed
// /var/lib/ai-executive-target production fence. Initial consent is OFF.
if(process.env.LUMI_TARGET_INBOX_C3B_E2E==="true"){
  const {provisionInboxAIFenceSchema,verifiedInboxAIFencePath}
    =await import("../lib/target-inbox-ai-consent-fence.ts");
  const fencePath=path.join(runDir,"inbox-ai-consent-fence.sqlite");
  const previous=process.umask(0o077);
  let fence;
  try{fence=new DatabaseSync(fencePath);}
  finally{process.umask(previous);}
  try{
    if(!provisionInboxAIFenceSchema(fence)||
       verifiedInboxAIFencePath(fencePath,stage.directory)!==fencePath)
      fail("C-3b external test consent fence invalid");
  }finally{fence.close();}
}


// Distinct project/task fixtures per viewport AND per spec: each real-store
// acceptance mutates titles, so parallel or sequential specs must not collide.
const seed = { areaId: "area:e2e:rodina", areaTitle: "Rodina",
  createAreaId: "area:e2e:create:private", createAreaTitle: "Tvoření",
  createLargeProjectId: "project:e2e:create:paginated",
  projects: {}, searchProjects: {}, revokeProjects: {}, c3bProjects:{}, c3bCompletedProjects:{} };
for (const width of ["390", "1280"]) {
  seed.projects[width] = {
    projectId: `project:e2e:${width}`, projectTitle: `Seed Projekt ${width}`,
    taskId: `task:e2e:${width}`, taskTitle: `Seed úkol v projektu ${width}`,
  };
  seed.searchProjects[width] = {
    projectId: `project:e2e:search:${width}`, projectTitle: `Seed Projekt Search ${width}`,
    taskId: `task:e2e:search:${width}`, taskTitle: `Seed úkol Search ${width}`,
  };
  if(process.env.LUMI_TARGET_INBOX_C3B_E2E==="true")
    seed.c3bProjects[width]={
      projectId:seed.projects[width].projectId,
      projectTitle:seed.projects[width].projectTitle,
      taskId:"0-c3b:"+width,
      taskTitle:"Dnes připravit "+seed.projects[width].projectTitle,
    };
  // #533 P2-9: an Accept into a COMPLETED project reopens it and says so.
  if(process.env.LUMI_TARGET_INBOX_C3B_E2E==="true")
    seed.c3bCompletedProjects[width]={
      projectId:`project:e2e:c3b-completed:${width}`,
      projectTitle:`Altán hotový ${width}`,
      taskId:"0-c3b-completed:"+width,
      taskTitle:`Dnes připravit Altán hotový ${width}`,
    };
  seed.revokeProjects[width] = {
    adminId: `owner:e2e:revoke:${width}`,
    workspaceId: `workspace:e2e:revoke:${width}`,
    areaId: `area:e2e:revoke:${width}`,
    projectId: `project:e2e:revoke:${width}`,
    projectTitle: `Revocable confidential project ${width}`,
  };
}
const db = new DatabaseSync(stage.databasePath);
try {
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000");
  // The opt-in personal and C-3b acceptance profiles compare the server-side civil
  // day with Playwright's, which differs from UTC around midnight. E-1, push and the
  // other Inbox fixtures retain bootstrap defaults.
  if(process.env.LUMI_TARGET_PERSONAL_ACCEPTANCE_E2E==="true"||
     process.env.LUMI_TARGET_INBOX_C3B_E2E==="true")
    db.prepare("UPDATE personal_notification_settings SET time_zone=? WHERE user_id=?")
      .run(PERSONAL_ACCEPTANCE_TIME_ZONE,owner);
  const workspace = db.prepare("SELECT id FROM workspaces WHERE kind='personal' AND owner_user_id=?").get(owner);
  db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id) VALUES (?,?,'private',?,?)")
    .run(seed.areaId, seed.areaTitle, workspace.id, owner);
  // A/3: distinct writable private Area for browser-only project-create coverage.
  db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id) VALUES (?, ?, 'private', ?, ?)")
    .run(seed.createAreaId, seed.createAreaTitle, workspace.id, owner);
  // A/3 pagination regression: 35 rows with IDs strictly BEFORE any UUID.
  // A newly-created UUID must still be openable without fetching all pages.
  db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)")
    .run(seed.createLargeProjectId,seed.createAreaId,"A/3 paginated project");
  if(process.env.LUMI_TARGET_INBOX_C3B_E2E==="true"){
    const create=db.prepare("INSERT INTO tasks(id,area_id,title) VALUES (?,?,?)");
    for(const entry of Object.values(seed.c3bProjects))
      create.run(entry.taskId,seed.createAreaId,entry.taskTitle);
    for(const entry of Object.values(seed.c3bCompletedProjects)){
      db.prepare("INSERT INTO projects(id,area_id,title,status,completed_at_ms) VALUES (?,?,?,'completed',?)")
        .run(entry.projectId,seed.areaId,entry.projectTitle,Date.now());
      create.run(entry.taskId,seed.createAreaId,entry.taskTitle);
    }
  }
  const insertExistingTask=db.prepare("INSERT INTO tasks(id,project_id,title) VALUES (?,?,?)");
  for(let i=0;i<35;i++)
    insertExistingTask.run("0-create:"+String(i).padStart(3,"0"),
      seed.createLargeProjectId,"Previously created task "+i);
  // C-3a pagination security acceptance needs an actual second Inbox page,
  // without changing fixture sizes for unrelated browser workflows.
  if(process.env.LUMI_TARGET_INBOX_E2E==="true")
    for(let i=35;i<60;i++)
      insertExistingTask.run("0-create:"+String(i).padStart(3,"0"),
        seed.createLargeProjectId,"Inbox pagination fixture "+i);
  for (const item of [...Object.values(seed.projects), ...Object.values(seed.searchProjects)]) {
    db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)").run(item.projectId, seed.areaId, item.projectTitle);
    db.prepare("INSERT INTO tasks(id,project_id,title) VALUES (?,?,?)").run(item.taskId, item.projectId, item.taskTitle);
  }
  // The signed-in synthetic owner is a viewer, *not* the admin of these shared
  // Areas. Deleting only that viewer later leaves a valid admin and enforces a
  // real authorization refusal on the existing project route.
  for (const item of Object.values(seed.revokeProjects)) {
    db.prepare("INSERT INTO identities(id) VALUES (?)").run(item.adminId);
    // Canonical preflight requires EVERY identity (even a synthetic shared
    // admin) to own a personal workspace and its protected Unassigned Area.
    // Mirror bootstrapIsolatedTargetStore's ordinary per-identity skeleton.
    const personalWorkspaceId=`workspace:personal:${item.adminId}`;
    const unassignedAreaId=`area:unassigned:${item.adminId}`;
    db.prepare("INSERT INTO workspaces(id,kind,owner_user_id) VALUES (?,'personal',?)")
      .run(personalWorkspaceId, item.adminId);
    db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id,system_key) VALUES (?,'Nezařazeno','private',?,?,'unassigned')")
      .run(unassignedAreaId, personalWorkspaceId, item.adminId);
    db.prepare("INSERT INTO workspaces(id,kind,owner_user_id) VALUES (?,'shared',?)")
      .run(item.workspaceId, item.adminId);
    db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id) VALUES (?,'Revocable Area','shared',?,?)")
      .run(item.areaId, item.workspaceId, item.adminId);
    db.prepare("INSERT INTO area_members(area_id,user_id,role) VALUES (?,?,'admin')")
      .run(item.areaId, item.adminId);
    db.prepare("INSERT INTO area_members(area_id,user_id,role) VALUES (?,?,'viewer')")
      .run(item.areaId, owner);
    db.prepare("INSERT INTO projects(id,area_id,title) VALUES (?,?,?)")
      .run(item.projectId, item.areaId, item.projectTitle);
  }
} finally {
  db.close();
}
// Fail at fixture creation, not inside opaque browser read children: a test
// database must satisfy both canonical staging and shared-Area invariants.
const { inspectIsolatedTargetStore } = await import("../lib/target-store-preflight.ts");
const preflight = inspectIsolatedTargetStore({
  stagingDirectory:stage.directory,
  expectedOwnerUserId:owner,
  expectedRestoreGeneration:stage.restoreGeneration,
  mode:"r2-model",
});
if(!preflight.ok)fail("fixture failed canonical preflight: "+preflight.issues.join(","));
process.stdout.write(JSON.stringify({
  directory: stage.directory, restoreGeneration: stage.restoreGeneration, ownerUserId: owner, seed,
}) + "\n");
