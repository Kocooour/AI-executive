import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const base = mkdtempSync(path.join(os.tmpdir(), "lumi-offsite-"));
process.env.AI_EXECUTIVE_DATA_DIR = path.join(base, "live-data");
mkdirSync(process.env.AI_EXECUTIVE_DATA_DIR);
after(() => rmSync(base, { recursive: true, force: true }));

const archive = await import("../lib/offsite-archive.ts");
const { bootstrapIsolatedTargetStore, TARGET_SCHEMA_SQL, TARGET_SCHEMA_V27_SQL } = await import("../lib/target-store-bootstrap.ts");
const { inspectIsolatedTargetStore } = await import("../lib/target-store-preflight.ts");
const store = await import("../lib/server-store.ts");
const scope = await import("../lib/backup-scope.ts");

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SECRET = "s3cr3t-marker";
const OWNER = "owner-1";
const hex = (digit) => digit.repeat(64);
let number = 0;
const fresh = (name) => path.join(base, `${name}-${number += 1}`);

function fillLegacy() {
  const db = store.getDatabase();
  const entity = (id, title) => ({ id, type: "task", title, status: "open", workspaceId: "personal", properties: {}, createdAt: 1, updatedAt: 1 });
  const current = store.readSnapshot();
  assert.equal(store.replaceSnapshot(current.revision, [...current.entities, entity("legacy-1", "Starý úkol")], current.relations).conflict, false);
  db.exec(`INSERT INTO metadata(key,value) VALUES ('vapid','${SECRET}')`);
  db.exec(`INSERT INTO calendar_sources(id,workspace_id,provider,label,encrypted_url,status,created_at,updated_at)
    VALUES ('c','personal','ics','x','${SECRET}','ok',1,1)`);
  db.exec(`INSERT INTO calendar_accounts(id,provider,label,encrypted_credentials,status,created_at,updated_at)
    VALUES ('a','icloud','x','${SECRET}','ok',1,1)`);
  db.exec(`INSERT INTO mail_accounts(id,provider,workspace_id,email,encrypted_refresh_token,created_at,updated_at)
    VALUES ('m','gmail','personal','${SECRET}@example.test','${SECRET}',1,1)`);
  return path.join(process.env.AI_EXECUTIVE_DATA_DIR, "store.sqlite");
}
const legacyDatabase = fillLegacy();

function targetStore() {
  const directory = fresh("target");
  const made = bootstrapIsolatedTargetStore({ stagingDirectory: directory, ownerUserId: OWNER });
  const db = new DatabaseSync(made.databasePath);
  db.exec(`PRAGMA foreign_keys=ON;
    UPDATE areas SET title='Nezařazené' WHERE system_key='unassigned';
    INSERT INTO areas(id,title,kind,workspace_id,owner_user_id) VALUES ('area-1','Dům 🏠','private','${made.personalWorkspaceId}','${OWNER}');
    INSERT INTO projects(id,area_id,title) VALUES ('p-open','area-1','Střecha');
    INSERT INTO projects(id,area_id,title,status,completed_at_ms) VALUES ('p-done','area-1','Plot','completed',1700000000000);
    INSERT INTO tasks(id,area_id,title) VALUES ('t-inbox','${made.unassignedAreaId}','Nový "úkol"
druhý řádek');
    INSERT INTO tasks(id,project_id,title,due_on) VALUES ('t-plan','p-open','Naplánovaný','2027-01-31');
    INSERT INTO tasks(id,project_id,title) VALUES ('t-someday','p-open','Někdy'),('t-done','p-done','Hotový'),('t-done-someday','p-open','Hotový někdy');
    INSERT INTO tasks(id,area_id,title) VALUES ('t-gone','area-1','${SECRET}');
    INSERT INTO personal_task_plans(user_id,task_id,when_on) VALUES ('${OWNER}','t-plan','2027-01-15');
    INSERT INTO personal_task_someday(user_id,task_id) VALUES ('${OWNER}','t-someday'),('${OWNER}','t-done-someday');
    UPDATE tasks SET triage_state='processed',triaged_at=1700000000001,triage_revision=1 WHERE id IN ('t-plan','t-done');
    UPDATE tasks SET title='Hotový úkol' WHERE id='t-done';
    UPDATE tasks SET status='completed',completed_at_ms=1700000000002 WHERE id IN ('t-done','t-done-someday');
    INSERT INTO notes(id,area_id,title,body) VALUES ('n-1','area-1','Poznámka','# Text
řádek');
    INSERT INTO notes(id,project_id,title,body) VALUES ('n-2','p-open','Prázdná','');
    INSERT INTO staging_sessions(id,user_id,token_hash,created_at_ms,expires_at_ms,revocation_epoch)
      VALUES ('00000000-0000-4000-8000-000000000001','${OWNER}','${hex("a")}',1700000000000,1700000060000,0);`);
  db.close();
  return { directory, ...made };
}

function exported(target = targetStore(), extra = {}) {
  const output = fresh("archive");
  const result = archive.exportOffsiteArchive({ targetDirectory: target.directory, legacyDatabase, output, ...extra });
  return { target, output, result, content: JSON.parse(readFileSync(path.join(output, "target.json"), "utf8")) };
}

const rows = (file, sql) => { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare(sql).all().map((r) => ({ ...r })); } finally { db.close(); } };

test("every table and column of the target schema is classified", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(TARGET_SCHEMA_SQL);
  const names = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((row) => row.name);
  assert.deepEqual([...Object.keys(archive.carriedColumns), ...archive.droppedTables].sort(), names.sort());
  for (const [table, columns] of Object.entries(archive.carriedColumns)) {
    const actual = db.prepare(`PRAGMA table_xinfo(${table})`).all().map((row) => row.name).sort();
    assert.deepEqual([...columns, ...archive.derivedColumns[table]].sort(), actual, table);
  }
  for (const table of archive.legacyCredentialTables) assert.ok(scope.includedTables.includes(table));
});

test("legacy columns that look like credentials are only in tables left out of the archive", () => {
  const left = new Set([...scope.emptiedInFileTables, ...archive.legacyCredentialTables]);
  const db = store.getDatabase();
  for (const table of scope.includedTables.filter((name) => !left.has(name))) {
    const suspicious = db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name).filter((name) => /encrypted|secret|token|password|credential|p256dh/i.test(name));
    assert.deepEqual(suspicious, [], table);
  }
});

test("export and recovery keep the content and nothing else", () => {
  const { target, output, result, content } = exported();
  assert.deepEqual(result.counts, { areas: 2, projects: 2, tasks: 6, notes: 2, personal_task_plans: 1, personal_task_someday: 2 });
  assert.equal(statSync(output).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(base).filter((name) => name.startsWith(".lumi-offsite-")), []);
  for (const name of readdirSync(output)) {
    assert.equal(statSync(path.join(output, name)).mode & 0o777, 0o600);
    const bytes = readFileSync(path.join(output, name), "latin1");
    assert.ok(!bytes.includes(hex("a")) && !bytes.includes(target.restoreGeneration), name);
    if (name === "legacy.sqlite") assert.ok(!bytes.includes(SECRET), "no credential, not even in free pages");
  }

  const targetDirectory = fresh("new-target"), dataDirectory = fresh("new-data");
  const recovered = archive.importOffsiteArchive({ archive: output, targetDirectory, dataDirectory });
  assert.notEqual(recovered.restoreGeneration, target.restoreGeneration);
  assert.deepEqual(inspectIsolatedTargetStore({ stagingDirectory: targetDirectory, mode: "r2-model",
    expectedOwnerUserId: OWNER, expectedRestoreGeneration: recovered.restoreGeneration }), { ok: true, mode: "r2-model", issues: [] });
  assert.deepEqual(exported({ directory: targetDirectory }).content, content);
  const file = path.join(targetDirectory, "lumi-target.sqlite");
  assert.deepEqual(rows(file, "SELECT * FROM staging_sessions"), []);
  assert.deepEqual(rows(file, "SELECT id,status,completed_at_ms,triage_state FROM tasks WHERE id='t-done'"),
    [{ id: "t-done", status: "completed", completed_at_ms: 1700000000002, triage_state: "processed" }]);
  assert.deepEqual(rows(file, "SELECT title FROM areas WHERE system_key='unassigned'"), [{ title: "Nezařazené" }]);
  assert.equal(rows(path.join(dataDirectory, "store.sqlite"), "SELECT COUNT(*) AS n FROM entities WHERE id='legacy-1'")[0].n, 1);
  assert.equal(rows(path.join(dataDirectory, "store.sqlite"), "SELECT COUNT(*) AS n FROM mail_accounts")[0].n, 0);
  // The application itself opens the recovered data.
  const opened = spawnSync(process.execPath, ["--experimental-loader", "./tests/ts-loader.mjs", "--input-type=module", "-e",
    `const { readSnapshot } = await import("./lib/server-store.ts");
     process.stdout.write(String(readSnapshot().entities.some((entity) => entity.id === "legacy-1")));`],
  { cwd: repo, encoding: "utf8", timeout: 60000, env: { ...process.env, AI_EXECUTIVE_DATA_DIR: dataDirectory } });
  assert.equal(opened.stdout, "true", opened.stderr);
});

test("a deleted item and an access revoked later do not come back", () => {
  const target = targetStore();
  const { output } = exported(target);
  const db = new DatabaseSync(path.join(target.directory, "lumi-target.sqlite"));
  db.exec("UPDATE identities SET revocation_epoch=revocation_epoch+1");
  db.close();
  const targetDirectory = fresh("new-target");
  archive.importOffsiteArchive({ archive: output, targetDirectory, dataDirectory: fresh("new-data") });
  const file = path.join(targetDirectory, "lumi-target.sqlite");
  for (const table of ["staging_sessions", "personal_push_targets", "restore_generations", "task_triage_receipts"])
    assert.equal(rows(file, `SELECT COUNT(*) AS n FROM ${table}`)[0].n, 0, table);
  // Only the six control keys of a new store: no consent, receipt or push baseline.
  assert.equal(rows(file, "SELECT COUNT(*) AS n FROM metadata")[0].n, 6);
  // The archive itself is not a store: used as one it is refused.
  assert.equal(inspectIsolatedTargetStore({ stagingDirectory: output, mode: "r2-model" }).ok, false);
});

test("tasks processed before triage had a time are carried", () => {
  const target = targetStore();
  const file = path.join(target.directory, "lumi-target.sqlite");
  const db = new DatabaseSync(file);
  const guard = db.prepare("SELECT sql FROM sqlite_schema WHERE name='task_triage_revision_guard'").get().sql;
  db.exec(`DROP TRIGGER task_triage_revision_guard; UPDATE tasks SET triage_state='processed',triage_revision=1 WHERE id='t-someday'; ${guard}`);
  db.close();
  const { output, content } = exported(target, { now: 1750000000000 });
  assert.equal(content.tasks.find((task) => task.id === "t-someday").triaged_at, 1750000000000);
  archive.importOffsiteArchive({ archive: output, targetDirectory: fresh("new-target"), dataDirectory: fresh("new-data") });
});

test("a store with another user, another schema or damage is refused and leaves nothing behind", () => {
  const other = targetStore();
  let db = new DatabaseSync(path.join(other.directory, "lumi-target.sqlite"));
  db.exec(`INSERT INTO identities(id) VALUES ('someone');
    INSERT INTO workspaces(id,kind,owner_user_id) VALUES ('w-2','personal','someone');
    INSERT INTO areas(id,title,kind,workspace_id,owner_user_id,system_key) VALUES ('u-2','x','private','w-2','someone','unassigned')`);
  db.close();
  const damaged = targetStore();
  db = new DatabaseSync(path.join(damaged.directory, "lumi-target.sqlite"));
  db.exec("DROP TRIGGER note_capacity_guard");
  db.close();
  const older = fresh("older");
  mkdirSync(older);
  db = new DatabaseSync(path.join(older, "lumi-target.sqlite"));
  db.exec(TARGET_SCHEMA_V27_SQL);
  db.close();
  for (const [directory, message] of [[other.directory, /single owner/], [damaged.directory, /checks/], [older, /checks/]]) {
    const output = fresh("archive");
    assert.throws(() => archive.exportOffsiteArchive({ targetDirectory: directory, legacyDatabase, output }), message);
    assert.equal(existsSync(output), false);
  }
});

test("a changed, incomplete or newer archive is refused before anything is created", () => {
  const change = {
    checksum: (dir) => writeFileSync(path.join(dir, "target.json"), readFileSync(path.join(dir, "target.json"), "utf8").replace("Plot", "Plod")),
    missing: (dir) => rmSync(path.join(dir, "legacy.sqlite")),
    extra: (dir) => writeFileSync(path.join(dir, "x"), ""),
    version: (dir) => writeFileSync(path.join(dir, "manifest.json"), readFileSync(path.join(dir, "manifest.json"), "utf8").replace('"version": 1', '"version": 2')),
  };
  for (const [name, apply] of Object.entries(change)) {
    const { output } = exported();
    apply(output);
    const targetDirectory = fresh("new-target"), dataDirectory = fresh("new-data");
    assert.throws(() => archive.importOffsiteArchive({ archive: output, targetDirectory, dataDirectory }), archive.OffsiteArchiveError, name);
    assert.ok(!existsSync(targetDirectory) && !existsSync(dataDirectory), name);
  }
});

test("recovery never touches an existing directory", () => {
  const { output, target } = exported();
  const before = readFileSync(path.join(target.directory, "lumi-target.sqlite"));
  const dataDirectory = fresh("new-data");
  assert.throws(() => archive.importOffsiteArchive({ archive: output, targetDirectory: target.directory, dataDirectory }), /already exists/);
  assert.equal(existsSync(dataDirectory), false);
  const targetDirectory = fresh("new-target");
  assert.throws(() => archive.importOffsiteArchive({ archive: output, targetDirectory, dataDirectory: process.env.AI_EXECUTIVE_DATA_DIR }), /already exists/);
  assert.ok(existsSync(legacyDatabase) && !existsSync(targetDirectory));
  assert.deepEqual(readFileSync(path.join(target.directory, "lumi-target.sqlite")), before);
});

test("command line: export with a local copy, recovery, private failures", () => {
  const run = (...args) => spawnSync(process.execPath, [path.join(repo, "scripts/offsite-archive.mjs"), ...args], { encoding: "utf8", timeout: 60000 });
  const target = targetStore();
  const output = fresh("archive"), local = fresh("local"), targetDirectory = fresh("new-target"), dataDirectory = fresh("new-data");
  const made = run("export", "--target", target.directory, "--legacy", legacyDatabase, "--out", output, "--local-copy", local);
  assert.equal(made.status, 0, made.stderr);
  assert.equal(JSON.parse(made.stdout).counts.tasks, 6);
  assert.equal(statSync(local).mode & 0o777, 0o600);
  assert.equal(rows(local, "SELECT COUNT(*) AS n FROM staging_sessions")[0].n, 1);
  const back = run("import", "--archive", output, "--target", targetDirectory, "--data-dir", dataDirectory);
  assert.equal(back.status, 0, back.stderr);
  assert.equal(JSON.parse(back.stdout).settings.AI_EXECUTIVE_TARGET_STAGING_DIRECTORY, targetDirectory);
  const refused = run("export", "--target", path.join(base, SECRET), "--legacy", legacyDatabase, "--out", fresh("archive"));
  assert.equal(refused.status, 1);
  assert.ok(!(refused.stdout + refused.stderr).includes(SECRET));
  assert.equal(run("import", "--archive", output).status, 2);
});
