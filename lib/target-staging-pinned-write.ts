/**
 * R2 staging-only pinned-file write transaction, shared by every staging writer
 * (task title, durable session issuance and revocation). Not a route and not a
 * production VFS.
 *
 * Node SQLite cannot attach to a pinned fd. Hold a no-follow source fd and
 * fail closed unless the SQLite open adds exactly one regular-file descriptor
 * matching that inode. This is only a staging best-effort check, not a
 * production-safe fd-backed VFS or protection against hostile FD/path races.
 * BEGIN IMMEDIATE serializes writers; canonical preflight runs inside it.
 * Any failure or an un-committed body rolls back.
 */
import { randomUUID } from "node:crypto";
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync,
  readdirSync, realpathSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TARGET_STORE_FILENAME, verifyExistingTargetStagingPath } from "./target-store-bootstrap";
import {
  appendTargetStagingJournalLine, checkTargetStagingJournal, evaluateTargetStagingAnchor,
  openTargetStagingJournal, parseTargetStagingAnchor, scanTargetStagingJournalFd, warmTargetStagingJournal,
  TARGET_STAGING_JOURNAL_FILENAME,
  readTargetStagingJournalFacts, resolveTargetStagingJournalTail, serializeTargetStagingJournalLine,
  truncateTargetStagingJournal, witnessViewOf,
} from "./target-staging-anchor-journal";
import type {
  TargetStagingAnchorVerdict, TargetStagingJournalFact, TargetStagingJournalKind,
  TargetStagingJournalPayload,
} from "./target-staging-anchor-journal";
import {
  attachTargetStagingWitness, readAttachedTargetStagingWitness, recordTargetStagingWitnessCommit,
} from "./target-staging-anchor-witness";
import { inspectIsolatedTargetStore } from "./target-store-preflight";
import { logStagingFailure } from "./target-staging-failure-log";
import type { TargetStagingReadStore } from "./target-task-staging-reader";

/** Internal control-flow marker: every boundary failure collapses to null. */
class PinDenied extends Error {}

const GENERATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface TargetStagingPinnedWriteContext {
  readonly db: DatabaseSync;
  readonly databaseFd: number;
  readonly directory: string;
  readonly databasePath: string;
  /** Path still names the pinned inode (no swap, hard link or symlink). */
  stillPinned(): boolean;
  /** No -journal/-shm/-wal sidecar exists next to the pinned database. */
  noSidecars(): boolean;
  /**
   * Commit. A body that returns without calling this is rolled back. R2c.4a: `entry`
   * is the content-free journal record of this write; the intent is appended and
   * fsynced just before COMMIT (a failure rolls the transaction back), `anchor_seq` is
   * advanced in the same transaction and the confirm follows the COMMIT.
   * Returns true when the `confirm` was appended after the COMMIT (a TRUSTED store); false when the
   * COMMIT happened but the confirm was withheld or failed (untrusted store or paths swapped in the
   * window; the next writer resolves a benign case, a hostile one fails closed). Only the restore
   * tool acts on it: it must not report success for a restore whose confirm is missing.
   * Throws (transaction rolled back) when nothing was committed.
   */
  commit(entry: TargetStagingJournalEntry): boolean;
}

export interface TargetStagingJournalEntry {
  readonly kind: TargetStagingJournalKind;
  /** Content-free fields only (IDs, hashes, roles, numbers). Never titles or credentials. */
  readonly payload: TargetStagingJournalPayload;
}

/**
 * R2c.4b restore context: the write context plus the facts of the verified journal. The body
 * replays the confirmed security intents in (backupAnchor, confirmedThrough] and calls `commit` with
 * kind "restore"; the helper sets from/through/previousGeneration itself and stamps the intent, its
 * witness row and its confirm with `newGeneration`.
 */
export interface TargetStagingPinnedRestoreContext extends TargetStagingPinnedWriteContext {
  /** `anchor_seq` of the restored backup (A). */
  readonly backupAnchor: number;
  /** Highest CONFIRMED intent (H) = the highest witnessed commit (W). */
  readonly confirmedThrough: number;
  /** Journal generation in effect (the configured one). */
  readonly previousGeneration: string;
  /** restore_generation stored in the backup's own metadata. */
  readonly backupGeneration: string;
  /** Fresh generation which this restore introduces. */
  readonly newGeneration: string;
  /** Journal number the restore intent will get. */
  readonly intentNumber: number;
  /** Generation of journal intent `n` (0 = genesis), or null when it does not exist. */
  generationAt(n: number): string | null;
  /** The intent exists and was confirmed. */
  isConfirmed(n: number): boolean;
  /** Confirmed security intents (and restores) of the WHOLE journal, in order. */
  facts(): readonly TargetStagingJournalFact[] | null;
}

export function noTargetStagingSidecars(
  databasePath: string, suffixes: readonly string[] = ["-journal", "-shm", "-wal"],
): boolean {
  for (const suffix of suffixes) {
    try {
      lstatSync(databasePath + suffix);
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
  }
  return true;
}

/**
 * SQLite may unlink its rollback journal while another process is in lstat:
 * on Linux a regular inode can momentarily have nlink=0 before its pathname
 * vanishes. A zero-link observation is NOT a trustworthy file we may open,
 * but it is also not evidence of a planted hard link. Refuse this attempt as
 * retryable contention; never allow it to proceed until the path is absent.
 * A symlink, a directory/FIFO, or a multi-link inode remains a strict denial.
 */
export function targetStagingRollbackSidecarShape(
  sidecar: { isFile(): boolean; isSymbolicLink(): boolean; nlink: number },
): "retryable" | "denied" {
  if (!sidecar.isFile() || sidecar.isSymbolicLink() ||
      !Number.isInteger(sidecar.nlink) || sidecar.nlink < 0 || sidecar.nlink > 1)
    return "denied";
  return "retryable"; // nlink 1 = ordinary sidecar; 0 = concurrent unlink
}

/**
 * A rollback sidecar seen AFTER BEGIN IMMEDIATE, but BEFORE this transaction has
 * written anything, cannot be ours. A regular single-link sidecar is ambiguous:
 * another writer may have just released its lock while SQLite was unlinking it.
 * It is retryable contention, not evidence of an untrusted database. All
 * structural anomalies (WAL/SHM, symlink, hardlink, wrong file type, I/O error)
 * remain strict boundary denials.
 */
export function classifyPostLockTargetStagingSidecar(
  databasePath: string,
): "clear" | "retryable" | "denied" {
  if (!noTargetStagingSidecars(databasePath, ["-wal", "-shm"])) return "denied";
  try {
    const sidecar = lstatSync(databasePath + "-journal");
    return targetStagingRollbackSidecarShape(sidecar);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "clear" : "denied";
  }
}

/**
 * A regular SQLite rollback sidecar at busy-timeout cannot be proved orphaned
 * without an atomic observation of both the journal and its writer. Even two
 * lock-free /proc/locks samples can race the unlink after a legitimate COMMIT.
 * Refuse the write as retryable contention, WITHOUT opening SQLite or touching
 * either DB or journal. The separate structural checks still deny symlinks,
 * hard links, invalid file types, WAL/SHM and replaced database inodes.
 */
/** A numeric fd can be reused after another file closes: prove a net-new
 * pinned-inode handle, rather than a numeric fd absent from the first scan. */
export function hasNewPinnedReadDescriptor(
  before: ReadonlyMap<number, { dev: number; ino: number }>,
  after: ReadonlyMap<number, { dev: number; ino: number }>,
  pinned: { dev: number; ino: number },
): boolean {
  const matches = (v: { dev: number; ino: number }) => v.dev === pinned.dev && v.ino === pinned.ino;
  let count = 0;
  for (const v of after.values()) if (matches(v)) count++;
  for (const v of before.values()) if (matches(v)) count--;
  return count > 0;
}

export interface PinnedTargetStagingFiles {
  readonly directory: string;
  readonly databasePath: string;
  readonly databaseFd: number;
  /** `/proc|/dev/fd/<directory fd>`: open siblings below the pinned directory without a path walk. */
  readonly directoryFdPath: string;
  /** Path still names the pinned inode (no swap, hard link or symlink). */
  stillPinned(): boolean;
  /**
   * Open SQLite on the verified path. The read-only proof permits recycled
   * descriptor numbers; the writer retains its strict fd-set check.
   * afterSnapshotBeforeSQLiteOpen is a synchronous, internal TEST-ONLY seam,
   * never populated by staging routes or writer code.
   */
  openDatabase(options: {
    readOnly: boolean;
    afterSnapshotBeforeSQLiteOpen?: () => void;
  }): { db: DatabaseSync; verifyOpened(): boolean };
  close(): void;
}

/**
 * Shared by writers and the live read check: a no-follow directory fd owned by
 * this uid with mode 0700, whose /proc|/dev/fd realpath equals the verified
 * directory, and a database fd opened THROUGH that directory fd whose
 * dev/ino/nlink match the lstat of the path. Returns null (fail closed) on any
 * boundary failure. Same staging-only limits as the writer: this is not a
 * production fd-backed VFS.
 */
export function pinTargetStagingFiles(stagingDirectory: string): PinnedTargetStagingFiles | null {
  const descriptorRoot = process.platform === "linux" ? "/proc/self/fd"
    : process.platform === "darwin" ? "/dev/fd" : null;
  if (!descriptorRoot || constants.O_DIRECTORY === undefined ||
      constants.O_NOFOLLOW === undefined) return null;
  let directoryFd: number | null = null;
  let databaseFd: number | null = null;
  try {
    const directory = verifyExistingTargetStagingPath(stagingDirectory);
    directoryFd = openSync(directory,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    if (realpathSync(descriptorRoot + "/" + directoryFd) !== directory) throw new PinDenied();
    // Only the bootstrap-created private staging directory is accepted. Never
    // open a path shared with a different user or a legacy production store.
    const stagingStat = fstatSync(directoryFd);
    if (!process.getuid || stagingStat.uid !== process.getuid() ||
        (stagingStat.mode & 0o077) !== 0) throw new PinDenied();
    const databasePath = path.join(directory, TARGET_STORE_FILENAME);
    const info = lstatSync(databasePath);
    if (!info.isFile() || info.isSymbolicLink()) throw new PinDenied();
    databaseFd = openSync(descriptorRoot + "/" + directoryFd + "/" + TARGET_STORE_FILENAME,
      constants.O_RDONLY | constants.O_NOFOLLOW);
    const pinned = fstatSync(databaseFd);
    if (!pinned.isFile() || pinned.nlink !== 1 ||
        pinned.dev !== info.dev || pinned.ino !== info.ino) throw new PinDenied();
    // A WAL-mode source may create -wal/-shm even on a read-only SQLite open.
    // Reject it from the pinned header first.
    const header = Buffer.alloc(20);
    if (readSync(databaseFd, header, 0, header.length, 0) !== header.length ||
        header.toString("ascii", 0, 16) !== "SQLite format 3\0" ||
        header[18] !== 1 || header[19] !== 1) throw new PinDenied();

    // Observe newly opened *regular-file descriptors*, rather than accepting
    // a rising count of ANY descriptors pointing to the pinned inode. An
    // unexpected concurrent file open makes the operation fail closed.
    const regularFiles = (): Map<number, { dev: number; ino: number }> => {
      const result = new Map<number, { dev: number; ino: number }>();
      for (const name of readdirSync(descriptorRoot)) {
        if (!/^[0-9]+$/.test(name)) continue;
        try {
          const fd = Number(name);
          const stat = fstatSync(fd);
          if (stat.isFile()) result.set(fd, { dev: stat.dev, ino: stat.ino });
        } catch { /* directory enumeration FD may close before fstat */ }
      }
      return result;
    };
    const stillPinned = (): boolean => {
      try {
        const current = lstatSync(databasePath);
        return current.isFile() && !current.isSymbolicLink() &&
          current.nlink === 1 && current.dev === pinned.dev && current.ino === pinned.ino;
      } catch { return false; }
    };
    const dirFd = directoryFd;
    const dbFd = databaseFd;
    directoryFd = null;
    databaseFd = null;
    return {
      directory, databasePath, databaseFd: dbFd, stillPinned,
      directoryFdPath: descriptorRoot + "/" + dirFd,
      openDatabase: options => {
        const beforeOpen = regularFiles();
        // Deterministically reproduce concurrent descriptor recycling in tests.
        // No production call passes this hook; writer opens cannot supply it.
        if (options.afterSnapshotBeforeSQLiteOpen) {
          if (!options.readOnly) throw new PinDenied();
          options.afterSnapshotBeforeSQLiteOpen();
        }
        const db = new DatabaseSync(databasePath, { readOnly: options.readOnly });
        return {
          db,
          verifyOpened: () => {
            const afterOpen = regularFiles();
            const newlyOpened = [...afterOpen].filter(([fd]) => !beforeOpen.has(fd));
            // Writers keep the strict rule (exactly one new regular file, the pinned
            // inode). A read-only open in a long-lived server may see unrelated
            // concurrent opens, so it only requires that the pinned inode was opened.
            const matches = (entry: [number, { dev: number; ino: number }]) =>
              entry[1].dev === pinned.dev && entry[1].ino === pinned.ino;
            return (options.readOnly ? hasNewPinnedReadDescriptor(beforeOpen, afterOpen, pinned)
              : newlyOpened.length === 1 && matches(newlyOpened[0])) && stillPinned();
          },
        };
      },
      close: () => {
        try { closeSync(dbFd); } catch { /* fail closed */ }
        try { closeSync(dirFd); } catch { /* fail closed */ }
      },
    };
  } catch (error) {
    logStagingFailure("pin_files", error instanceof PinDenied ? "boundary_denied" : "exception", error);
    if (databaseFd !== null) { try { closeSync(databaseFd); } catch { /* fail closed */ } }
    if (directoryFd !== null) { try { closeSync(directoryFd); } catch { /* fail closed */ } }
    return null;
  }
}

/**
 * The single trust rule of every journal-modifying step (pre-body tail resolution AND the
 * post-COMMIT confirm), for the normal writer and the restore mode alike. Must run inside a write
 * transaction on a connection with the witness ATTACHed. Returns the complete-line scan, the anchor
 * and the witnessed number only when the journal, the main `anchor_seq` and the atomic SQLite witness
 * agree; otherwise null and the caller must not modify the store.
 *  - "ok" (every writer, and the restore's own post-COMMIT confirm under the NEW generation):
 *    anchor === witness and the journal verdict is "ok".
 *  - "restore_pending" (the restore's pre-body state ONLY): the DB anchor is below the highest
 *    witnessed commit of a verified journal.
 * A restored main DB may equal the last JSONL confirm yet trail a COMMITTED unconfirmed intent: only
 * the witness detects that.
 */
export function trustedTargetStagingTail(
  connection: DatabaseSync, journal: number, generation: string, directoryFdPath: string,
  requirement: "ok" | "restore_pending" = "ok",
): { scan: NonNullable<ReturnType<typeof scanTargetStagingJournalFd>>; anchor: number; witnessed: number } | null {
  const anchor = parseTargetStagingAnchor((connection.prepare("SELECT value FROM metadata WHERE key='anchor_seq'")
    .get() as { value: unknown } | undefined)?.value);
  const scan = scanTargetStagingJournalFd(journal, generation);
  if (!scan || anchor === null) return null;
  const witnessed = readAttachedTargetStagingWitness(connection, generation, directoryFdPath, witnessViewOf(scan));
  if (witnessed === null) return null;
  if (requirement === "restore_pending" ? !(anchor < witnessed) :
      anchor !== witnessed || evaluateTargetStagingAnchor(scan.state, anchor) !== "ok") return null;
  return { scan, anchor, witnessed };
}

/**
 * Post-COMMIT step, inside a fresh write transaction: append `confirm n` only for a TRUSTED
 * store (same verdict as before the write, including the witness, under the generation the intent
 * introduced) whose tail is still the pending intent n. The paths are checked before AND after the
 * verdict. An untrusted store (e.g. restored in place since the COMMIT) is left byte-for-byte
 * untouched, fragment included; the next writer refuses it. Returns true only
 * for a newly appended confirm or the same already-confirmed, witnessed intent.
 */
export function appendTargetStagingConfirmIfTrusted(
  connection: DatabaseSync, journal: number, generation: string,
  directoryFdPath: string, n: number, pathsStillTrusted: () => boolean,
  expectedIntentHash?: string,
): boolean {
  // The canonical main/witness/journal paths must still name the inodes this connection holds
  // (an atomic rename of an older copy leaves the open connection on the old inode).
  if (!pathsStillTrusted()) return false;
  const trusted = trustedTargetStagingTail(connection, journal, generation, directoryFdPath, "ok");
  if (!trusted || !pathsStillTrusted()) return false;
  if (trusted.scan.torn) truncateTargetStagingJournal(journal, trusted.scan.completeBytes);
  if (trusted.scan.state.pending !== n) {
    // A competing writer can resolve our committed intent before we reacquire
    // the lock. Only acknowledge the exact hash after the full journal/anchor/
    // witness check, never an aborted or unknown intent or an untrusted path.
    return expectedIntentHash !== undefined && trusted.anchor >= n &&
      trusted.scan.intentStatuses.get(n) === "confirmed" &&
      trusted.scan.intentHashes.get(n) === expectedIntentHash && pathsStillTrusted();
  }
  if(expectedIntentHash !== undefined && trusted.scan.intentHashes.get(n) !== expectedIntentHash)return false;
  appendTargetStagingJournalLine(journal, serializeTargetStagingJournalLine({
    n, t: "confirm", k: null, p: null, g: generation, prev: trusted.scan.state.lastHash,
  }).text);
  return true;
}

/**
 * Establish the pinned connection, take the RESERVED write lock, run the
 * canonical r2-model preflight on that very connection, then call body. The
 * caller cannot supply a DatabaseSync, file descriptor or generation.
 * `denied` is returned for every boundary failure, `failed` for any exception.
 */
export function withPinnedTargetStagingWrite<T>(
  store: TargetStagingReadStore,
  body: (context: TargetStagingPinnedWriteContext) => T,
  denied: () => T,
  failed: () => T,
  /**
   * Bounded lock wait (default 200 ms). Every pinned writer, INCLUDING the title
   * writer which previously failed immediately, now blocks synchronously (the
   * thread sleeps inside SQLite) for up to this long when another connection
   * holds a lock. COMMIT needs an exclusive lock and can briefly race with the
   * SHARED locks of live session checks; waiting a little avoids failing a
   * correct command, while the bound keeps a stuck holder from hanging the
   * process. A holder longer than the bound still fails the write (write_failed).
   */
  busyTimeoutMs = 200,
): T {
  return runPinnedTargetStagingTransaction<T, TargetStagingPinnedWriteContext>(
    "write", store, body, denied, failed, busyTimeoutMs);
}

/**
 * R2c.4b operator restore. Same pinned open, preflight, journal open and witness ATTACH as the
 * writer, but it accepts EXACTLY the `restore_pending` state (DB anchor below the highest witnessed
 * commit of a verified journal) and nothing else; `journal_invalid`, an unreadable store and a store
 * which is in step with its journal still refuse. A normal writer keeps refusing a restore_pending
 * store: the trust rule is not weakened for it. The backup's own restore_generation must pass the
 * canonical preflight (it is checked against its own metadata, the provenance against the journal is
 * the caller's job via generationAt).
 */
export function withPinnedTargetStagingRestore<T>(
  store: TargetStagingReadStore,
  body: (context: TargetStagingPinnedRestoreContext) => T,
  denied: () => T,
  failed: () => T,
  busyTimeoutMs = 5_000,
): T {
  return runPinnedTargetStagingTransaction<T, TargetStagingPinnedRestoreContext>(
    "restore", store, body, denied, failed, busyTimeoutMs);
}

function runPinnedTargetStagingTransaction<T, C>(
  mode: "write" | "restore",
  store: TargetStagingReadStore,
  body: (context: C) => T,
  denied: () => T,
  failed: () => T,
  busyTimeoutMs: number,
): T {
  const restore = mode === "restore";
  // Diagnostic stages are fixed literals, never database data, paths or SQL.
  // Opt in only for synthetic stress investigations; classification is unchanged.
  const deny = (stage: string): T => {
    if (process.env.AI_EXECUTIVE_TARGET_STAGING_DIAGNOSTICS === "1") {
      logStagingFailure(stage, "boundary_denied");
    }
    return denied();
  };
  let stage = "arguments";
  if (!store || typeof store.stagingDirectory !== "string" ||
      typeof store.expectedRestoreGeneration !== "string" ||
      !GENERATION.test(store.expectedRestoreGeneration) ||
      !Number.isInteger(busyTimeoutMs) || busyTimeoutMs < 0 || busyTimeoutMs > 10_000) return deny("arguments");

  let files: PinnedTargetStagingFiles | null = null;
  let db: DatabaseSync | null = null;
  let transaction = false;
  let journalFd: number | null = null;
  try {
    stage = "pin_files";
    files = pinTargetStagingFiles(store.stagingDirectory);
    if (!files) return deny("pin_files");
    // A *different* writer creates a SQLite -journal while committing. This check
    // precedes our SQLite lock (opening a DB with an untrusted sidecar could perform
    // crash recovery), so a single observation must not become an auth/trust denial.
    // Give a legitimate in-flight writer the same bounded grace as busy_timeout.
    // A sidecar that does not disappear is still refused WITHOUT opening SQLite:
    // the operator must handle a stale or hot journal, never this writer.
    stage = "prelock_sidecar";
    const sidecarDeadline = Date.now() + busyTimeoutMs;
    const sidecarSleep = new Int32Array(new SharedArrayBuffer(4));
    while (!noTargetStagingSidecars(files.databasePath, ["-journal"])) {
      // WAL/SHM are never part of this rollback-mode store; neither is a
      // replaced main DB or a non-regular/symlinked rollback sidecar.
      if (!files.stillPinned() ||
          !noTargetStagingSidecars(files.databasePath, ["-wal", "-shm"])) return deny("prelock_identity_or_wal");
      try {
        const sidecar = lstatSync(files.databasePath + "-journal");
        if (sidecar.isFile() && !sidecar.isSymbolicLink() && sidecar.nlink === 0 &&
            process.env.AI_EXECUTIVE_TARGET_STAGING_DIAGNOSTICS === "1") {
          logStagingFailure("prelock_sidecar_unlink", "retryable_contention");
        }
        if (targetStagingRollbackSidecarShape(sidecar) === "denied") {
          // Static, content-free categories let the stress test distinguish a
          // planted link from a nonregular file, rather than guessing at races.
          if (sidecar.isSymbolicLink()) return deny("prelock_sidecar_symlink");
          if (!sidecar.isFile()) return deny("prelock_sidecar_nonregular");
          return deny("prelock_sidecar_linkcount");
        }
      } catch (error) {
        // ENOENT means the journal disappeared between observations. All
        // other filesystem errors are trust/boundary failures, not contention.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return deny("prelock_sidecar_io");
        continue;
      }
      const remaining = sidecarDeadline - Date.now();
      if (remaining <= 0) {
        // No finite sample of journal metadata or /proc/locks can prove
        // the writer is gone: unlock and journal unlink are not atomic.
        // A valid regular sidecar is always retryable contention, not an
        // authorization/trust denial. Do NOT open SQLite or mutate either file.
        if (process.env.AI_EXECUTIVE_TARGET_STAGING_DIAGNOSTICS === "1")
          logStagingFailure("prelock_sidecar_timeout", "retryable_contention");
        return failed();
      }
      Atomics.wait(sidecarSleep, 0, 0, Math.min(5, remaining));
    }
    if (!noTargetStagingSidecars(files.databasePath, ["-wal", "-shm"]) ||
        !files.stillPinned()) return deny("preopen_identity_or_wal");
    // R2c.4a: the (possibly long) cold chain verification happens BEFORE the write lock.
    stage = "warm_journal";
    warmTargetStagingJournal(files.directoryFdPath, store.expectedRestoreGeneration);
    stage = "open_database";
    const opened = files.openDatabase({ readOnly: false });
    db = opened.db;
    // Set the bounded wait BEFORE the first SQLite read and ATTACH: a short
    // EXCLUSIVE lock held by another connection must not fail immediately.
    db.exec(`PRAGMA busy_timeout=${busyTimeoutMs}`);
    // Prove that SQLite opened the pinned main inode BEFORE ATTACH adds the
    // second (witness) database descriptor.
    db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get();
    if (!opened.verifyOpened()) return deny("sqlite_descriptor_identity");
    // ATTACH before BEGIN IMMEDIATE: the two durable SQLite files commit as one
    // rollback-journal transaction (no WAL). A lost JSONL confirm is no longer
    // ambiguous after a restore of just the main DB.
    // ATTACH MUST use the durable canonical filesystem pathname, not the
    // /proc/self/fd/N alias: SQLite records attached journal paths in its
    // crash-recovery super-journal, which must remain valid after process exit.
    stage = "attach_witness";
    const witness = attachTargetStagingWitness(db, files.directory, store.expectedRestoreGeneration);
    if (!witness) return deny("attach_witness");
    stage = "begin_immediate";
    db.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
    transaction = true;
    db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get();
    // Identity of the journal fd, recorded right after it is opened (below). Until then it is null
    // and no journal check applies; afterwards the canonical journal path must keep naming that very
    // inode, otherwise an atomic rename of an older journal would send the intent/confirm to an
    // orphaned inode while the write is acknowledged.
    let journalPin: { dev: number; ino: number } | null = null;
    const journalStillPinned = (): boolean => {
      if (journalPin === null) return true;
      if (files === null) return false;
      try {
        const current = lstatSync(files.directoryFdPath + "/" + TARGET_STAGING_JOURNAL_FILENAME);
        return current.isFile() && !current.isSymbolicLink() && current.nlink === 1 &&
          current.dev === journalPin.dev && current.ino === journalPin.ino;
      } catch { return false; }
    };
    // Inode identities only: inside the open write transaction SQLite's own rollback `-journal`
    // legitimately exists, so the no-sidecar rule applies only outside it (pathsStillTrusted).
    const identitiesStillTrusted = (): boolean => files !== null && files.stillPinned() &&
      witness.stillAttached() && journalStillPinned();
    const pathsStillTrusted = (): boolean => identitiesStillTrusted() &&
      noTargetStagingSidecars(files!.databasePath);
    if (!identitiesStillTrusted()) return deny("postlock_identity");
    // This transaction has not written to main yet: a well-shaped rollback
    // sidecar is not ours and cannot distinguish in-flight unlink from a stale
    // journal. Do not open it or mutate it; fail this attempt as retryable.
    // A previous transaction may still be unlinking its journal after the
    // SQLite RESERVED lock becomes available. Give that unlink a bounded
    // chance to finish instead of spuriously failing a valid CAS loser before
    // it can observe the winner's revision. Never open or remove the sidecar.
    const postLockDeadline = Date.now() + busyTimeoutMs;
    while (true) {
      const postLockSidecar = classifyPostLockTargetStagingSidecar(files.databasePath);
      if (postLockSidecar === "denied") return deny("postlock_sidecar_structure");
      if (postLockSidecar === "clear") break;
      const remaining = postLockDeadline - Date.now();
      if (remaining <= 0) {
        if (process.env.AI_EXECUTIVE_TARGET_STAGING_DIAGNOSTICS === "1")
          logStagingFailure("postlock_sidecar_timeout", "retryable_contention");
        return failed();
      }
      Atomics.wait(sidecarSleep, 0, 0, Math.min(5, remaining));
      if (!identitiesStillTrusted()) return deny("postlock_identity");
    }

    // A restored backup carries its own restore_generation in its metadata; it is checked by the
    // canonical preflight against ITSELF, and against the journal further below.
    let dbGeneration = store.expectedRestoreGeneration;
    if (restore) {
      const raw = (db.prepare("SELECT value FROM metadata WHERE key='restore_generation'")
        .get() as { value: unknown } | undefined)?.value;
      if (typeof raw !== "string" || !GENERATION.test(raw)) return deny("restore_generation");
      dbGeneration = raw;
    }

    // All checks, including current roles and the pinned source integrity check,
    // occur under the same SQLite RESERVED write lock.
    stage = "preflight";
    const preflight = inspectIsolatedTargetStore({
      stagingDirectory: files.directory,
      expectedRestoreGeneration: dbGeneration,
      mode: "r2-model",
    }, { db, fd: files.databaseFd });
    if (!preflight.ok) {
      if (process.env.AI_EXECUTIVE_TARGET_STAGING_DIAGNOSTICS === "1") {
        for (const code of preflight.issues) logStagingFailure("preflight", code);
      }
      return deny("preflight");
    }
    const connection = db;
    const pinnedFiles = files;

    // R2c.4a: verify the journal against the DB anchor under the write lock (no commit
    // can interleave) and resolve a trailing unconfirmed intent of a crashed writer.
    stage = "journal_open";
    journalFd = openTargetStagingJournal(pinnedFiles.directoryFdPath, true);
    if (journalFd === null) return deny("journal_open");
    const journal = journalFd;
    const journalInfo = fstatSync(journal);
    journalPin = { dev: journalInfo.dev, ino: journalInfo.ino };
    // Verdict first, on the complete lines: an untrusted store is never modified. The restore
    // mode differs only in accepting the restore_pending state (anchor below the witness).
    stage = "journal_and_witness_tail";
    const trustedTail = trustedTargetStagingTail(connection, journal, store.expectedRestoreGeneration,
      pinnedFiles.directoryFdPath, restore ? "restore_pending" : "ok");
    if (!trustedTail) return deny("journal_and_witness_tail");
    if (!pathsStillTrusted()) return deny("tail_path_identity");
    const { scan, anchor, witnessed } = trustedTail;
    let state = scan.state;
    if (scan.torn) {
      // Under the write lock nobody else appends: cut the unfinished fragment (a failed or
      // killed append) back to the last complete line before resolving the tail.
      truncateTargetStagingJournal(journal, scan.completeBytes);
    }
    let generation = state.generation;
    const statuses = new Map(scan.intentStatuses);
    if (state.pending !== null) {
      // A writer decides by its own anchor; the restore has only a stale anchor, so the atomic
      // witness (committed together with the main DB) is the authority for the trailing intent.
      const tail = resolveTargetStagingJournalTail(state, restore ? witnessed : anchor);
      if (tail.action !== "none") {
        // A restore intent is resolved with the NEW generation it introduced (also when aborted).
        const resolutionGeneration = state.pendingRestore ? state.pendingRestore.to : generation;
        const line = serializeTargetStagingJournalLine({
          n: tail.n, t: tail.action, k: null, p: null, g: resolutionGeneration, prev: state.lastHash,
        });
        appendTargetStagingJournalLine(journal, line.text);
        if (tail.action === "confirm" && state.pendingRestore) generation = state.pendingRestore.to;
        statuses.set(tail.n, tail.action === "confirm" ? "confirmed" : "aborted");
        state = { ...state, generation, confirmed: tail.action === "confirm" ? Math.max(state.confirmed, tail.n) : state.confirmed,
          pending: null, pendingRestore: null, lastHash: line.hash, records: state.records + 1 };
      }
    }
    // After the resolution the generation in effect must be the configured one.
    if (generation.toLowerCase() !== store.expectedRestoreGeneration.toLowerCase()) return deny("tail_generation");
    if (restore && (!(anchor < state.confirmed) || witnessed !== state.confirmed)) return deny("restore_anchor");
    stage = "write_body";
    let tailState = state;
    const seqBefore = Number((connection.prepare("SELECT COALESCE(MAX(seq),0) AS n FROM change_log")
      .get() as { n: number }).n);
    let committed = false;
    const newGeneration = restore ? randomUUID() : generation;
    const commit = (entry: TargetStagingJournalEntry): boolean => {
      // Only the restore helper may write a restore record, and it writes nothing else.
      if (committed || !entry || typeof entry.kind !== "string" || (entry.kind === "restore") !== restore) {
        throw new Error();
      }
      committed = true;
      // Nothing durable yet: a swapped main/witness/journal inode rolls the transaction back.
      if (!identitiesStillTrusted()) throw new Error();
      const seqAfter = Number((connection.prepare("SELECT COALESCE(MAX(seq),0) AS n FROM change_log")
        .get() as { n: number }).n);
      const n = tailState.lastIntent + 1;
      const payload = restore
        ? { ...entry.payload, from: anchor, through: tailState.confirmed, previousGeneration: generation }
        : entry.payload;
      const intent = serializeTargetStagingJournalLine({
        n, t: "intent", k: entry.kind,
        p: { ...payload, ...(seqAfter > seqBefore ? { seq: [seqBefore + 1, seqAfter] } : {}) },
        g: newGeneration, prev: tailState.lastHash,
      });
      // Durable BEFORE the commit: a thrown error here rolls the transaction back.
      appendTargetStagingJournalLine(journal, intent.text);
      tailState = { ...tailState, lastIntent: n, pending: n, lastHash: intent.hash, records: tailState.records + 1 };
      const advanced = connection.prepare("UPDATE metadata SET value = ? WHERE key = 'anchor_seq'")
        .run(String(n));
      if (advanced.changes !== 1) throw new Error();
      // This insert and the main anchor update are one SQLite ATTACH commit.
      // Without it a crash after COMMIT, before JSONL confirm, is ambiguous.
      recordTargetStagingWitnessCommit(connection, n, intent.hash, newGeneration);
      // Last check before COMMIT narrows the window (a rename after it is the accepted residual).
      if (!identitiesStillTrusted()) throw new Error();
      try {
        connection.exec("COMMIT");
      } catch (commitError) {
        // COMMIT may throw AFTER it took effect (e.g. an I/O error on the final fsync/close). Decide from
        // the CONNECTION STATE, never from a failed ROLLBACK; isTransaction === true means the transaction
        // is still open (nothing committed): roll back (keep `transaction` set if that fails so the
        // finally retries) and fail with the original error. Only when it is false has the transaction
        // ended, and then only the durable state decides whether that was our commit (anchor and
        // witness row both carry intent n) or an automatic rollback. A non-boolean value (a runtime
        // without DatabaseSync.isTransaction; this repo targets Node 22, see CI) is unknown: a COMMIT that
        // throws is then treated as NOT committed (failed / write_failed) even if it took effect: fail
        // closed, never claim durable. The restore's "never write_failed after a committed COMMIT" holds
        // only where isTransaction is available. A committed restore must still get its
        // confirm attempt, never a plain failure.
        const open = (connection as unknown as { isTransaction?: unknown }).isTransaction;
        if (open !== false) {
          try { connection.exec("ROLLBACK"); transaction = false; } catch { /* the finally retries */ }
          throw commitError;
        }
        transaction = false;
        let durable = false;
        try {
          const anchorRow = connection.prepare("SELECT value FROM metadata WHERE key='anchor_seq'")
            .get() as { value: unknown } | undefined;
          const witnessRow = connection.prepare(
            "SELECT 1 AS present FROM lumi_witness.commits WHERE n = ? AND journal_hash = ?")
            .get(n, intent.hash) as { present: number } | undefined;
          durable = String(anchorRow?.value) === String(n) && witnessRow?.present === 1;
        } catch { durable = false; }
        // A normal writer that cannot tell reports failure (an acknowledged-false-negative: the write
        // may exist; the next writer resolves the trailing intent). The restore path never does.
        if (!durable) throw commitError;
      }
      transaction = false;
      // After the commit, under a FRESH write lock (the chain is linear: an append must be
      // computed from the tail read while holding the lock, because another writer may have
      // resolved this very intent already): append the confirm unless the store is untrusted.
      // A failure here only leaves a trailing intent which the next writer resolves (anchor == intent).
      // For a restore the store must now be fully trusted under the NEW generation.
      let confirmed = false;
      try {
        connection.exec("BEGIN IMMEDIATE");
        transaction = true;
        confirmed = appendTargetStagingConfirmIfTrusted(connection, journal, newGeneration,
          pinnedFiles.directoryFdPath, n, pathsStillTrusted, intent.hash);
        connection.exec("ROLLBACK");
        transaction = false;
      } catch (error) {
        if (process.env.AI_EXECUTIVE_TARGET_STAGING_DIAGNOSTICS === "1")
          logStagingFailure("postcommit_confirm", "exception", error);
      }
      if (!confirmed && process.env.AI_EXECUTIVE_TARGET_STAGING_DIAGNOSTICS === "1")
        logStagingFailure("postcommit_confirm", "unconfirmed");
      return confirmed;
    };
    const base: TargetStagingPinnedWriteContext = {
      db: connection, databaseFd: pinnedFiles.databaseFd, directory: pinnedFiles.directory,
      databasePath: pinnedFiles.databasePath, stillPinned: pinnedFiles.stillPinned,
      noSidecars: () => noTargetStagingSidecars(pinnedFiles.databasePath),
      commit,
    };
    if (!restore) return body(base as unknown as C);
    const generations = scan.generations;
    let cachedFacts: readonly TargetStagingJournalFact[] | null | undefined;
    const context: TargetStagingPinnedRestoreContext = {
      ...base,
      backupAnchor: anchor, confirmedThrough: state.confirmed, previousGeneration: generation,
      backupGeneration: dbGeneration, newGeneration, intentNumber: state.lastIntent + 1,
      generationAt: n => generations.get(n) ?? null,
      isConfirmed: n => n === 0 || statuses.get(n) === "confirmed",
      facts: () => {
        if (cachedFacts === undefined) cachedFacts = readTargetStagingJournalFacts(journal, statuses);
        return cachedFacts;
      },
    };
    return body(context as unknown as C);
  } catch (error) {
    if (process.env.AI_EXECUTIVE_TARGET_STAGING_DIAGNOSTICS === "1") {
      logStagingFailure(stage, "exception", error);
    }
    return failed();
  } finally {
    if (db) {
      if (transaction) {
        try { db.exec("ROLLBACK"); } catch { /* fail closed */ }
      }
      try { db.close(); } catch { /* fail closed */ }
    }
    if (journalFd !== null) { try { closeSync(journalFd); } catch { /* fail closed */ } }
    if (files) files.close();
  }
}

/**
 * Journal verdict for the connection the caller already holds a SQLite lock on (a SHARED
 * read snapshot of the live store). The anchor is read from `db`, the journal is opened
 * below the pinned directory fd; see evaluateTargetStagingAnchor for the rules.
 */
export function checkPinnedTargetStagingAnchor(
  files: PinnedTargetStagingFiles, db: DatabaseSync, generation: string,
): TargetStagingAnchorVerdict {
  try {
    const raw = (db.prepare("SELECT value FROM metadata WHERE key='anchor_seq'")
      .get() as { value: unknown } | undefined)?.value;
    return checkTargetStagingJournal(files.directoryFdPath, raw, generation);
  } catch { return "journal_invalid"; }
}
