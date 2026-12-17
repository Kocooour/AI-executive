/**
 * Explicit staging-only v27 -> v28 upgrade (#529): project completion, Someday
 * and the project status receipt ledger. Additive DDL only, no data rewrite.
 * NEVER called at startup or by an HTTP request; no production run is implied.
 */
import { TARGET_PROJECT_STATUS_SCHEMA_SQL } from "./target-project-status-schema";
import { TARGET_STORE_SCHEMA_VERSION, TARGET_STORE_V27_SCHEMA_VERSION } from "./target-store-bootstrap";
import { inspectIsolatedTargetStore } from "./target-store-preflight";
import { withPinnedTargetStagingWrite } from "./target-staging-pinned-write";
import type { TargetStagingReadStore } from "./target-task-staging-reader";

export type TargetProjectStatusSchemaUpgradeResult =
  | {ok:true; status:"upgraded"|"already_current"}
  | {ok:false; reason:"unavailable"|"write_failed"|"confirm_untrusted"};

export function upgradeTargetStagingProjectStatusV27(
  store: TargetStagingReadStore,
): TargetProjectStatusSchemaUpgradeResult {
  return withPinnedTargetStagingWrite<TargetProjectStatusSchemaUpgradeResult>(
    store, context => {
      const {db} = context;
      const version = (db.prepare("SELECT value FROM metadata WHERE key='schema_version'")
        .get() as {value:string}|undefined)?.value;
      if (version === String(TARGET_STORE_SCHEMA_VERSION)) return {ok:true,status:"already_current"};
      // The pinned writer validated the exact canonical v27 DDL, data, restore chain and witness.
      if (version !== String(TARGET_STORE_V27_SCHEMA_VERSION) ||
          !context.stillPinned() || !context.noSidecars())
        return {ok:false,reason:"unavailable"};
      db.exec(TARGET_PROJECT_STATUS_SCHEMA_SQL);
      const updated = db.prepare(
        "UPDATE metadata SET value=? WHERE key='schema_version' AND value=?",
      ).run(String(TARGET_STORE_SCHEMA_VERSION), String(TARGET_STORE_V27_SCHEMA_VERSION));
      if (updated.changes !== 1 || !context.stillPinned()) return {ok:false,reason:"write_failed"};
      const preflight = inspectIsolatedTargetStore({
        stagingDirectory: context.directory,
        expectedRestoreGeneration: store.expectedRestoreGeneration,
        mode: "r2-model",
      }, {db, fd: context.databaseFd});
      if (!preflight.ok) return {ok:false,reason:"write_failed"};
      const confirmed = context.commit({kind:"schema_upgrade",payload:{from:27,to:28}});
      return confirmed ? {ok:true,status:"upgraded"} : {ok:false,reason:"confirm_untrusted"};
    },
    () => ({ok:false,reason:"unavailable"}),
    () => ({ok:false,reason:"write_failed"}),
    5_000,
  );
}
