/** Actions prepared now and run later (service assistant). The caller keeps only the ID: the exact calls stay
 * here, so it can neither change them nor run them twice, too early or too late. */
import { randomUUID } from "node:crypto";
import { getDatabase } from "./server-store";
import type { ToolUse } from "./server-ai-provider";
import type { OwnerEvent } from "./service-events";
import type { OwnerTask } from "./service-task-command";

const MINUTE = 60_000;
export const MAX_AHEAD_MS = 7 * 24 * 60 * MINUTE;
/** An action that comes late can do harm: the lights go out on people who have come back meanwhile. */
export const LATE_MS = 5 * MINUTE;
export const MAX_WAITING_ACTIONS = 20;

export type PlannedAction = { calls: readonly ToolUse[]; question: string } | { task: OwnerTask } | { event: OwnerEvent };

export const validActionTime = (at: unknown, now: number): at is number =>
  typeof at === "number" && Number.isSafeInteger(at) && at > now && at <= now + MAX_AHEAD_MS;

/** Removes what can never run: the expired ones and those of a scope that has ended. */
const forgetStale = (scope: string, now: number): void => {
  getDatabase().prepare("DELETE FROM planned_actions WHERE run_at < ? OR scope <> ?").run(now - LATE_MS, scope);
};

/** Null when too many wait already. Prepared actions nobody confirmed simply run out. */
export function prepareAction(scope: string, action: PlannedAction, runAt: number, now = Date.now()): string | null {
  const database = getDatabase(), id = randomUUID();
  forgetStale(scope, now);
  const result = database.prepare(`INSERT INTO planned_actions (id, scope, run_at, payload)
    SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM planned_actions) < ?`)
    .run(id, scope, runAt, JSON.stringify(action), MAX_WAITING_ACTIONS);
  return Number(result.changes) === 1 ? id : null;
}

/** Hands the action out once and only at its time. It is gone before it runs, so a crash never repeats it. */
export function takeAction(scope: string, id: string, now = Date.now()): PlannedAction | null {
  const row = getDatabase().prepare("DELETE FROM planned_actions WHERE id = ? AND scope = ? AND run_at <= ? AND run_at >= ? RETURNING payload")
    .get(id, scope, now, now - LATE_MS) as { payload: string } | undefined;
  if (!row) return null;
  forgetStale(scope, now);
  return JSON.parse(row.payload) as PlannedAction;
}

/** True when it existed. */
export const cancelAction = (scope: string, id: string): boolean =>
  Number(getDatabase().prepare("DELETE FROM planned_actions WHERE id = ? AND scope = ?").run(id, scope).changes) === 1;
