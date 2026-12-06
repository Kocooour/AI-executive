/** Test helper: remove exactly the v28 (#529) objects from a fresh store so older
 * canonical fixtures can be derived (the project-status SQL is purely additive). */
export const DROP_V28_SQL=[
  "DROP TRIGGER personal_task_plan_someday_exclusive",
  "DROP TRIGGER personal_task_someday_task_reconcile",
  "DROP TRIGGER personal_task_someday_membership_delete",
  "DROP TRIGGER personal_task_someday_membership_downgrade",
  "DROP TRIGGER personal_task_someday_project_move",
  "DROP TRIGGER project_status_coherence_insert",
  "DROP TRIGGER project_status_coherence_update",
  "DROP TRIGGER project_status_revision_bump",
  "DROP TABLE project_status_receipt_tasks",
  "DROP TABLE project_status_receipts",
  "DROP TABLE personal_task_someday",
  "ALTER TABLE projects DROP COLUMN completed_at_ms",
  "ALTER TABLE projects DROP COLUMN status",
  "UPDATE metadata SET value='27' WHERE key='schema_version'",
].join(";\n")+";";
