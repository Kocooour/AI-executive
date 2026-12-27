#!/usr/bin/env node
// Off-site archive of the owner's content and its recovery into new directories (docs/OFFSITE-ARCHIVE.md).
// Run as the account that owns the data. Prints counts, dates and settings, never content or raw error texts.
import { register } from "node:module";
import { parseArgs } from "node:util";
import { safeFailureReason } from "./r4-cli-errors.mjs";

const USAGE = `usage:
  offsite-archive.mjs export --target <store dir> --legacy <store.sqlite> --out <new dir> [--local-copy <new file>]
  offsite-archive.mjs import --archive <dir> --target <new store dir> --data-dir <new data dir>`;
const COMMANDS = { export: ["target", "legacy", "out"], import: ["archive", "target", "data-dir"] };

process.umask(0o077);
process.removeAllListeners("warning");
const [command, ...rest] = process.argv.slice(2);
let options = null;
try {
  options = parseArgs({ args: rest, options: Object.fromEntries(
    [...(COMMANDS[command] ?? []), ...(command === "export" ? ["local-copy"] : [])].map((name) => [name, { type: "string" }])) }).values;
} catch { /* usage below */ }
if (!options || !COMMANDS[command]?.every((name) => options[name])) {
  process.stderr.write(USAGE + "\n");
  process.exit(2);
}

register(new URL("./target-staging-ts-loader.mjs", import.meta.url), import.meta.url);
const { exportOffsiteArchive, importOffsiteArchive, OffsiteArchiveError } = await import("../lib/offsite-archive.ts");
try {
  if (command === "export") {
    const result = exportOffsiteArchive({
      targetDirectory: options.target, legacyDatabase: options.legacy, output: options.out, localTargetCopy: options["local-copy"] });
    process.stdout.write(JSON.stringify({ ok: true, ...result }) + "\n");
  } else {
    const result = importOffsiteArchive({ archive: options.archive, targetDirectory: options.target, dataDirectory: options["data-dir"] });
    process.stdout.write(JSON.stringify({ ok: true, createdAt: result.createdAt, counts: result.counts, settings: {
      AI_EXECUTIVE_DATA_DIR: options["data-dir"],
      AI_EXECUTIVE_TARGET_STAGING_DIRECTORY: options.target,
      AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID: result.ownerUserId,
      AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION: result.restoreGeneration,
    } }, null, 2) + "\n");
  }
} catch (error) {
  process.stderr.write("offsite archive: FAIL: " + (error instanceof OffsiteArchiveError ? error.message : safeFailureReason(error)) + "\n");
  process.exitCode = 1;
}
