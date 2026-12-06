/**
 * v28 additive DDL (issue #529): project completion, the actor-private Someday
 * state and the project status receipt ledger. Executed identically for a fresh
 * store and by the explicit, pinned v27 -> v28 upgrade (never at startup or from
 * an HTTP request), so the canonical schema text of both is byte-identical.
 */
export const TARGET_PROJECT_STATUS_MAX_TASKS = 200;
export const TARGET_PROJECT_STATUS_MAX_RECEIPTS = 8192;
export const TARGET_SOMEDAY_MAX_ROWS = 4096;

const PLAN_ACL = (user: string, task: string) =>
  `EXISTS (SELECT 1 FROM tasks t LEFT JOIN projects p ON p.id=t.project_id
    JOIN areas a ON a.id=COALESCE(t.area_id,p.area_id)
    LEFT JOIN area_members m ON m.area_id=a.id AND m.user_id=${user}
   WHERE t.id=${task} AND t.status='open' AND
    ((a.kind='private' AND a.owner_user_id=${user}) OR
     (a.kind='shared' AND t.assignee_user_id=${user} AND m.role IN ('editor','admin'))))`;

const COHERENT = (row: string) =>
  `NOT ((${row}.status='open' AND ${row}.completed_at_ms IS NULL) OR (${row}.status='completed' AND ${row}.completed_at_ms IS NOT NULL))`;

export const TARGET_PROJECT_STATUS_SCHEMA_SQL = [
  "ALTER TABLE projects ADD COLUMN status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','completed'));",
  "ALTER TABLE projects ADD COLUMN completed_at_ms INTEGER DEFAULT NULL CHECK(completed_at_ms IS NULL OR (typeof(completed_at_ms)='integer' AND completed_at_ms>=0 AND completed_at_ms<=9007199254740991));",
  `CREATE TRIGGER project_status_coherence_insert BEFORE INSERT ON projects WHEN ${COHERENT("NEW")} BEGIN SELECT RAISE(ABORT,'project status requires matching completion time'); END;`,
  `CREATE TRIGGER project_status_coherence_update BEFORE UPDATE OF status,completed_at_ms ON projects WHEN ${COHERENT("NEW")} BEGIN SELECT RAISE(ABORT,'project status requires matching completion time'); END;`,
  "CREATE TRIGGER project_status_revision_bump AFTER UPDATE OF status,completed_at_ms ON projects WHEN NEW.status IS NOT OLD.status OR NEW.completed_at_ms IS NOT OLD.completed_at_ms BEGIN UPDATE projects SET revision=OLD.revision+1 WHERE id=NEW.id; END;",

  // Actor-private Someday. A row means "Someday"; no row in either table means
  // no When; a personal_task_plans row means a concrete day. The two never coexist.
  `CREATE TABLE personal_task_someday (
  user_id TEXT NOT NULL REFERENCES identities(id),
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 0 CHECK(typeof(revision)='integer' AND revision >= 0 AND revision < 9007199254740991),
  PRIMARY KEY(user_id,task_id)
) WITHOUT ROWID;`,
  `CREATE TRIGGER personal_task_someday_insert_guard BEFORE INSERT ON personal_task_someday
WHEN NOT ${PLAN_ACL("NEW.user_id", "NEW.task_id")}
  OR EXISTS(SELECT 1 FROM personal_task_plans WHERE user_id=NEW.user_id AND task_id=NEW.task_id)
BEGIN SELECT RAISE(ABORT,'someday requires owned or assigned editable task without a day'); END;`,
  `CREATE TRIGGER personal_task_plan_someday_exclusive BEFORE INSERT ON personal_task_plans
WHEN EXISTS(SELECT 1 FROM personal_task_someday WHERE user_id=NEW.user_id AND task_id=NEW.task_id)
BEGIN SELECT RAISE(ABORT,'plan and someday are mutually exclusive'); END;`,
  "CREATE TRIGGER personal_task_someday_immutable BEFORE UPDATE ON personal_task_someday BEGIN SELECT RAISE(ABORT,'someday rows are immutable'); END;",
  `CREATE TRIGGER personal_task_someday_no_replace BEFORE INSERT ON personal_task_someday
WHEN EXISTS(SELECT 1 FROM personal_task_someday WHERE user_id=NEW.user_id AND task_id=NEW.task_id)
BEGIN SELECT RAISE(ABORT,'someday replacement forbidden'); END;`,
  `CREATE TRIGGER personal_task_someday_capacity BEFORE INSERT ON personal_task_someday
WHEN (SELECT COUNT(*) FROM personal_task_someday) >= ${TARGET_SOMEDAY_MAX_ROWS}
BEGIN SELECT RAISE(ABORT,'someday capacity reached'); END;`,
  `CREATE TRIGGER personal_task_someday_insert_epoch AFTER INSERT ON personal_task_someday BEGIN
  UPDATE personal_plan_epochs SET revision=revision+1 WHERE user_id=NEW.user_id;
END;`,
  `CREATE TRIGGER personal_task_someday_delete_epoch AFTER DELETE ON personal_task_someday BEGIN
  UPDATE personal_plan_epochs SET revision=revision+1 WHERE user_id=OLD.user_id;
END;`,
  // Unlike a day, Someday survives completion (so Undo restores it without extra
  // state) and is only purged when the actor loses the right to plan the task.
  `CREATE TRIGGER personal_task_someday_task_reconcile AFTER UPDATE OF
  assignee_user_id,project_id,area_id ON tasks
BEGIN
  DELETE FROM personal_task_someday WHERE task_id=NEW.id AND
    (NOT EXISTS (
      SELECT 1 FROM areas a LEFT JOIN area_members m
        ON m.area_id=a.id AND m.user_id=personal_task_someday.user_id
       WHERE a.id=COALESCE(NEW.area_id,
         (SELECT area_id FROM projects WHERE id=NEW.project_id))
         AND ((a.kind='private' AND a.owner_user_id=personal_task_someday.user_id)
           OR (a.kind='shared' AND NEW.assignee_user_id=personal_task_someday.user_id
               AND m.role IN ('editor','admin')))
    ));
END;`,
  `CREATE TRIGGER personal_task_someday_membership_delete AFTER DELETE ON area_members BEGIN
  DELETE FROM personal_task_someday WHERE user_id=OLD.user_id
    AND task_id IN (SELECT task_id FROM task_effective_areas
      WHERE effective_area_id=OLD.area_id);
END;`,
  `CREATE TRIGGER personal_task_someday_membership_downgrade AFTER UPDATE OF role ON area_members
WHEN NEW.role='viewer' AND OLD.role IN ('editor','admin')
BEGIN
  DELETE FROM personal_task_someday WHERE user_id=NEW.user_id
    AND task_id IN (SELECT task_id FROM task_effective_areas
      WHERE effective_area_id=NEW.area_id);
END;`,
  `CREATE TRIGGER personal_task_someday_project_move AFTER UPDATE OF area_id ON projects
WHEN NEW.area_id IS NOT OLD.area_id
BEGIN
  DELETE FROM personal_task_someday WHERE task_id IN (
    SELECT t.id FROM tasks t WHERE t.project_id=NEW.id AND NOT EXISTS (
      SELECT 1 FROM areas a LEFT JOIN area_members m
        ON m.area_id=a.id AND m.user_id=personal_task_someday.user_id
       WHERE a.id=NEW.area_id AND
         ((a.kind='private' AND a.owner_user_id=personal_task_someday.user_id)
         OR (a.kind='shared' AND t.assignee_user_id=personal_task_someday.user_id
             AND m.role IN ('editor','admin')))
    ));
END;`,

  // Content-free, immutable receipt ledger of project status commands. The
  // child rows are the exact set of tasks completed by one action (Undo set).
  `CREATE TABLE project_status_receipts (
  receipt_key TEXT PRIMARY KEY CHECK(length(receipt_key)=64 AND receipt_key NOT GLOB '*[^0-9a-f]*'),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
  actor_user_id TEXT NOT NULL REFERENCES identities(id),
  project_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('complete','reopen','undo','auto_reopen')),
  scope TEXT NOT NULL CHECK(scope IN ('project_only','with_open_tasks')),
  undo_of_receipt_key TEXT UNIQUE REFERENCES project_status_receipts(receipt_key),
  restore_generation TEXT NOT NULL,
  project_revision_before INTEGER NOT NULL CHECK(typeof(project_revision_before)='integer' AND project_revision_before>=0),
  project_revision_after INTEGER NOT NULL CHECK(typeof(project_revision_after)='integer' AND project_revision_after=project_revision_before+1),
  task_count INTEGER NOT NULL CHECK(typeof(task_count)='integer' AND task_count>=0 AND task_count<=${TARGET_PROJECT_STATUS_MAX_TASKS}),
  committed_at_ms INTEGER NOT NULL CHECK(typeof(committed_at_ms)='integer' AND committed_at_ms>0),
  CHECK((action='undo' AND undo_of_receipt_key IS NOT NULL) OR (action<>'undo' AND undo_of_receipt_key IS NULL))
) WITHOUT ROWID;`,
  "CREATE INDEX project_status_receipts_by_project ON project_status_receipts(project_id,committed_at_ms);",
  `CREATE TABLE project_status_receipt_tasks (
  receipt_key TEXT NOT NULL REFERENCES project_status_receipts(receipt_key),
  task_id TEXT NOT NULL,
  task_revision_after INTEGER NOT NULL CHECK(typeof(task_revision_after)='integer' AND task_revision_after>=0),
  prev_when_on TEXT DEFAULT NULL CHECK(prev_when_on IS NULL OR (length(prev_when_on)=10 AND prev_when_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')),
  PRIMARY KEY(receipt_key,task_id)
) WITHOUT ROWID;`,
  "CREATE TRIGGER project_status_receipts_immutable_update BEFORE UPDATE ON project_status_receipts BEGIN SELECT RAISE(ABORT,'project status receipts are immutable'); END;",
  "CREATE TRIGGER project_status_receipts_no_delete BEFORE DELETE ON project_status_receipts BEGIN SELECT RAISE(ABORT,'project status receipts are permanent'); END;",
  `CREATE TRIGGER project_status_receipts_no_replace BEFORE INSERT ON project_status_receipts
WHEN EXISTS(SELECT 1 FROM project_status_receipts WHERE receipt_key=NEW.receipt_key OR (NEW.undo_of_receipt_key IS NOT NULL AND undo_of_receipt_key=NEW.undo_of_receipt_key))
BEGIN SELECT RAISE(ABORT,'project status receipt replacement forbidden'); END;`,
  `CREATE TRIGGER project_status_receipts_capacity BEFORE INSERT ON project_status_receipts
WHEN (SELECT COUNT(*) FROM project_status_receipts) >= ${TARGET_PROJECT_STATUS_MAX_RECEIPTS}
BEGIN SELECT RAISE(ABORT,'project status receipt capacity reached'); END;`,
  "CREATE TRIGGER project_status_receipt_tasks_immutable_update BEFORE UPDATE ON project_status_receipt_tasks BEGIN SELECT RAISE(ABORT,'project status receipt tasks are immutable'); END;",
  "CREATE TRIGGER project_status_receipt_tasks_no_delete BEFORE DELETE ON project_status_receipt_tasks BEGIN SELECT RAISE(ABORT,'project status receipt tasks are permanent'); END;",
].join("\n");
