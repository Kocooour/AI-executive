/**
 * Off-site archive for total loss of the host (docs/OFFSITE-ARCHIVE.md). Operator CLI only, never HTTP or startup.
 *
 * It carries CONTENT, not a store: no sessions, devices, consents, receipts, tombstones, journal or witness. Recovery
 * therefore always goes into a NEW store with a new restore generation, and an old archive cannot bring back an
 * access or a consent that was revoked after it was made. It is NOT a source for target-staging-restore.mjs.
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, copyFileSync, constants } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describeFile, sha256File, writeCleanCopy } from "./backup-engine";
import { bootstrapIsolatedTargetStore, TARGET_STORE_FILENAME, TARGET_STORE_SCHEMA_VERSION } from "./target-store-bootstrap";
import { inspectIsolatedTargetStore } from "./target-store-preflight";

export const OFFSITE_FORMAT = "lumi-offsite-archive";
/** Raise when the content below changes shape; import refuses any other version. */
export const OFFSITE_VERSION = 1;
const MANIFEST = "manifest.json";
const CONTENT = "target.json";
const LEGACY = "legacy.sqlite";
const LEGACY_LIVE = "store.sqlite";

/**
 * Every column of a carried table is either exported or listed as derived. tests/offsite-archive.test.mjs fails for a
 * table or column of the current schema that is in none of the lists, so a schema change has to decide about it.
 */
export const carriedColumns = {
  areas: ["id", "title", "system_key"],
  projects: ["id", "area_id", "title", "status", "completed_at_ms"],
  tasks: ["id", "project_id", "area_id", "title", "status", "completed_at_ms", "due_on", "triage_state", "triaged_at"],
  notes: ["id", "project_id", "area_id", "title", "body"],
  personal_task_plans: ["task_id", "when_on"],
  personal_task_someday: ["task_id"],
} as const;
export type CarriedTable = keyof typeof carriedColumns;

/** Revisions and epochs restart in the new store; the rest follows from its single owner (no assignee in a private Area). */
export const derivedColumns: Record<CarriedTable, readonly string[]> = {
  areas: ["kind", "workspace_id", "owner_user_id", "workspace_kind", "policy_revision", "content_revision", "project_content_revision", "note_sync_revision"],
  projects: ["revision"],
  tasks: ["revision", "triage_revision", "assignee_user_id"],
  notes: ["revision"],
  personal_task_plans: ["user_id", "revision"],
  personal_task_someday: ["user_id", "revision"],
};

/** Deliberately not in the archive. */
export const droppedTables = [
  // Created by the bootstrap of the new store.
  "metadata", "identities", "workspaces", "personal_plan_epochs", "personal_attention_epochs", "personal_notification_epochs",
  "note_journal_floors",
  // Access and devices: always set up again.
  "staging_sessions", "restore_superseded_sessions", "personal_push_targets",
  // Shared Areas are refused at export, so there is no membership to carry.
  "area_members", "area_membership_receipts", "area_membership_audit",
  // Bookkeeping bound to the old store's journal and generation.
  "restore_generations", "change_log", "task_tombstones", "project_tombstones", "note_tombstones",
  "task_title_audit", "task_delete_audit", "project_title_audit", "note_edit_audit", "note_delete_audit", "note_lifecycle_audit",
  "note_change_journal", "task_triage_receipts", "project_status_receipts", "project_status_receipt_tasks",
  // Snoozed or dismissed alerts come back; notification settings start switched off.
  "personal_attention_states", "personal_attention_deliveries", "personal_attention_device_deliveries", "personal_notification_settings",
] as const;

/**
 * On top of lib/backup-scope.ts: owner data in a backup on the same host, but they hold credentials (also encrypted
 * ones) or a cache that depends on them. The accounts are connected again after recovery.
 */
export const legacyCredentialTables = ["calendar_sources", "calendar_accounts", "mail_sync_messages", "mail_sync_accounts", "mail_accounts"] as const;

type Row = Record<string, string | number | null>;
export type OffsiteContent = { ownerUserId: string } & Record<CarriedTable, Row[]>;
interface Manifest {
  format: typeof OFFSITE_FORMAT; version: number; createdAt: string; targetSchemaVersion: number;
  counts: Record<string, number>; legacyCounts: Record<string, number>;
  files: Record<string, { bytes: number; sha256: string }>;
}

/** Messages of this class are fixed texts without paths or content, so the CLI may print them. */
export class OffsiteArchiveError extends Error {}
const fail = (message: string): never => { throw new OffsiteArchiveError(message); };
const tables = Object.keys(carriedColumns) as CarriedTable[];

function readContent(db: DatabaseSync, exportedAtMs: number): OffsiteContent {
  const owners = db.prepare("SELECT id FROM identities").all() as { id: string }[];
  const shared = db.prepare("SELECT 1 FROM workspaces WHERE kind<>'personal' UNION ALL SELECT 1 FROM area_members LIMIT 1").get();
  if (owners.length !== 1 || shared) fail("the store has more than one user or a shared Area; this archive supports a single owner only");
  const content = { ownerUserId: owners[0].id } as OffsiteContent;
  for (const table of tables) {
    const columns = carriedColumns[table];
    const order = (columns as readonly string[]).includes("id") ? "id" : "task_id";
    content[table] = (db.prepare(`SELECT ${columns.join(",")} FROM ${table} ORDER BY ${order}`).all() as Row[]).map((row) => ({ ...row }));
  }
  // Tasks processed before triage existed have no time; a new store requires one.
  for (const task of content.tasks) if (task.triage_state === "processed") task.triaged_at ??= exportedAtMs;
  return content;
}

const countContent = (content: OffsiteContent) => Object.fromEntries(tables.map((table) => [table, content[table].length]));

function newDirectory(directory: string) {
  if (!path.isAbsolute(directory)) fail("paths must be absolute");
  if (existsSync(directory)) fail("the output directory already exists");
  mkdirSync(directory, { mode: 0o700 });
}

/** Runs `work` in a private temporary directory next to `sibling`; it may hold a full database, so it is always removed. */
function withWorkDirectory<T>(sibling: string, work: (directory: string) => T): T {
  const directory = mkdtempSync(path.join(path.dirname(sibling), ".lumi-offsite-"));
  try { return work(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

export interface OffsiteExportOptions {
  /** Live target store directory; only read. */
  targetDirectory: string;
  /** Live store.sqlite; only read. */
  legacyDatabase: string;
  /** New directory for the archive. */
  output: string;
  /** Optional new file: full, checked copy of lumi-target.sqlite for an ordinary restore. Holds access data, keep it on the host. */
  localTargetCopy?: string;
  now?: number;
}

export function exportOffsiteArchive(options: OffsiteExportOptions) {
  const { targetDirectory, legacyDatabase, output, localTargetCopy } = options;
  const now = options.now ?? Date.now();
  if (![targetDirectory, legacyDatabase, localTargetCopy ?? "/"].every(path.isAbsolute)) fail("paths must be absolute");
  if (localTargetCopy && existsSync(localTargetCopy)) fail("the local copy already exists");
  newDirectory(output);
  try {
    return withWorkDirectory(output, (work) => {
      // The server keeps running: one VACUUM INTO is a consistent snapshot, everything else works on the copy.
      const copy = path.join(work, TARGET_STORE_FILENAME);
      const live = new DatabaseSync(path.join(targetDirectory, TARGET_STORE_FILENAME), { readOnly: true });
      try {
        live.exec("PRAGMA busy_timeout = 10000");
        live.prepare("VACUUM INTO ?").run(copy);
      } finally { live.close(); }
      chmodSync(copy, 0o600);
      if (!inspectIsolatedTargetStore({ stagingDirectory: work, mode: "r2-model", requiredSchemaVersion: TARGET_STORE_SCHEMA_VERSION }).ok)
        fail("the target store did not pass its checks");
      const snapshot = new DatabaseSync(copy, { readOnly: true });
      let content: OffsiteContent;
      try { content = readContent(snapshot, now); } finally { snapshot.close(); }
      writeFileSync(path.join(output, CONTENT), JSON.stringify(content), { mode: 0o600, flag: "wx" });

      const legacyCopy = path.join(work, LEGACY);
      const legacy = new DatabaseSync(legacyDatabase, { readOnly: true });
      let legacyCounts: Record<string, number>;
      try {
        legacy.exec("PRAGMA busy_timeout = 10000");
        legacyCounts = writeCleanCopy(legacy, legacyCopy).counts;
      } finally { legacy.close(); }
      const cleaned = new DatabaseSync(legacyCopy);
      try {
        for (const table of legacyCredentialTables) {
          cleaned.exec(`DELETE FROM ${table}`);
          legacyCounts[table] = 0;
        }
        cleaned.exec("VACUUM");
      } finally { cleaned.close(); }
      copyFileSync(legacyCopy, path.join(output, LEGACY), constants.COPYFILE_EXCL);
      chmodSync(path.join(output, LEGACY), 0o600);

      const manifest: Manifest = {
        format: OFFSITE_FORMAT, version: OFFSITE_VERSION, createdAt: new Date(now).toISOString(),
        targetSchemaVersion: TARGET_STORE_SCHEMA_VERSION, counts: countContent(content), legacyCounts,
        files: Object.fromEntries([CONTENT, LEGACY].map((name) => [name, describeFile(path.join(output, name))])),
      };
      writeFileSync(path.join(output, MANIFEST), JSON.stringify(manifest, null, 2), { mode: 0o600, flag: "wx" });
      if (localTargetCopy) {
        copyFileSync(copy, localTargetCopy, constants.COPYFILE_EXCL);
        chmodSync(localTargetCopy, 0o600);
      }
      return { createdAt: manifest.createdAt, counts: manifest.counts, legacyCounts };
    });
  } catch (error) {
    rmSync(output, { recursive: true, force: true });
    throw error;
  }
}

function readArchive(directory: string): { manifest: Manifest; content: OffsiteContent } {
  const names = readdirSync(directory).sort();
  if (JSON.stringify(names) !== JSON.stringify([LEGACY, MANIFEST, CONTENT].sort()) ||
      names.some((name) => !lstatSync(path.join(directory, name)).isFile())) fail("the archive has missing or unexpected files");
  let manifest: Manifest;
  try { manifest = JSON.parse(readFileSync(path.join(directory, MANIFEST), "utf8")); } catch { return fail("the archive manifest is damaged"); }
  if (manifest?.format !== OFFSITE_FORMAT || manifest.version !== OFFSITE_VERSION) fail("the archive has another format version");
  for (const name of [CONTENT, LEGACY]) {
    if (manifest.files?.[name]?.sha256 !== sha256File(path.join(directory, name))) fail("an archive file does not match its checksum");
  }
  const content = JSON.parse(readFileSync(path.join(directory, CONTENT), "utf8")) as OffsiteContent;
  for (const table of tables) {
    const wanted = JSON.stringify(carriedColumns[table]);
    if (!Array.isArray(content?.[table]) || content[table].length !== manifest.counts?.[table] ||
        content[table].some((row) => JSON.stringify(Object.keys(row)) !== wanted)) fail("the archive content does not match its manifest");
  }
  return { manifest, content };
}

/** Inserts through the schema's own constraints and triggers, so the store ends as if the content had been written there. */
function writeContent(databasePath: string, content: OffsiteContent, workspaceId: string, unassignedAreaId: string) {
  const owner = content.ownerUserId;
  const db = new DatabaseSync(databasePath);
  try {
    db.exec("PRAGMA foreign_keys = ON; BEGIN IMMEDIATE");
    const area = db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id) VALUES (?,?,'private',?,?)");
    for (const row of content.areas) {
      if (row.system_key === null) area.run(row.id, row.title, workspaceId, owner);
      else if (row.id === unassignedAreaId) db.prepare("UPDATE areas SET title=? WHERE id=?").run(row.title, row.id);
      else fail("the archive has an unexpected system Area");
    }
    const insert = (table: CarriedTable, columns: readonly string[]) => {
      const statement = db.prepare(`INSERT INTO ${table}(${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`);
      return (row: Row) => statement.run(...columns.map((column) => row[column]));
    };
    content.projects.forEach(insert("projects", carriedColumns.projects));
    // A plan or Someday needs an open task, and a new task always starts in the Inbox: both states follow afterwards.
    content.tasks.forEach(insert("tasks", ["id", "project_id", "area_id", "title", "due_on"]));
    for (const table of ["personal_task_plans", "personal_task_someday"] as const) {
      const add = insert(table, ["user_id", ...carriedColumns[table]]);
      for (const row of content[table]) add({ user_id: owner, ...row });
    }
    const triage = db.prepare("UPDATE tasks SET triage_state='processed',triaged_at=?,triage_revision=triage_revision+1 WHERE id=?");
    const complete = db.prepare("UPDATE tasks SET status='completed',completed_at_ms=? WHERE id=?");
    for (const row of content.tasks) {
      if (row.triage_state === "processed") triage.run(row.triaged_at, row.id);
      if (row.status === "completed") complete.run(row.completed_at_ms, row.id);
    }
    content.notes.forEach(insert("notes", carriedColumns.notes));
    db.exec("COMMIT");
    const written = readContent(db, 0);
    if (JSON.stringify(written) !== JSON.stringify(content)) fail("the new store does not match the archive");
  } finally { db.close(); }
}

export interface OffsiteImportOptions {
  archive: string;
  /** New directory of the target store; its parent must exist. */
  targetDirectory: string;
  /** New data directory of the application; its parent must exist. */
  dataDirectory: string;
}

/** Recovery into NEW directories only. Nothing existing is ever opened for writing. */
export function importOffsiteArchive({ archive, targetDirectory, dataDirectory }: OffsiteImportOptions) {
  if (![archive, targetDirectory, dataDirectory].every(path.isAbsolute)) fail("paths must be absolute");
  if (existsSync(targetDirectory)) fail("the target directory already exists");
  const { manifest, content } = readArchive(archive);
  newDirectory(dataDirectory);
  let bootstrapped = false;
  try {
    const legacy = path.join(dataDirectory, LEGACY_LIVE);
    copyFileSync(path.join(archive, LEGACY), legacy, constants.COPYFILE_EXCL);
    chmodSync(legacy, 0o600);
    const store = bootstrapIsolatedTargetStore({ stagingDirectory: targetDirectory, ownerUserId: content.ownerUserId });
    bootstrapped = true;
    writeContent(store.databasePath, content, store.personalWorkspaceId, store.unassignedAreaId);
    for (const name of readdirSync(targetDirectory)) chmodSync(path.join(targetDirectory, name), 0o600);
    if (!inspectIsolatedTargetStore({
      stagingDirectory: targetDirectory, mode: "r2-model", expectedOwnerUserId: content.ownerUserId,
      expectedRestoreGeneration: store.restoreGeneration, requiredSchemaVersion: TARGET_STORE_SCHEMA_VERSION,
    }).ok) fail("the new target store did not pass its checks");
    return { createdAt: manifest.createdAt, counts: manifest.counts, ownerUserId: content.ownerUserId, restoreGeneration: store.restoreGeneration };
  } catch (error) {
    rmSync(dataDirectory, { recursive: true, force: true });
    if (bootstrapped) rmSync(targetDirectory, { recursive: true, force: true });
    throw error;
  }
}
