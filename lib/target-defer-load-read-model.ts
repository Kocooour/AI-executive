/**
 * v28 (#529): read-only planning inputs for the When popover.
 *
 *  - defer load: per-day COUNTS only (never ids, titles or other users' data).
 *      own     = the actor's own open work, by the My Plan day rule (earliest of the
 *                actor's When and the shared deadline), excluding the task itself and
 *                tasks the actor parked in Someday;
 *      shared  = open shared tasks of Areas the actor belongs to that are assigned
 *                to someone else or to nobody, by their SHARED deadline only (G-A2):
 *                another member's When, Someday, blocks or attention never count.
 *  - Someday list: the actor's own Someday tasks.
 * Always called inside one preflighted pinned read snapshot.
 */
import type {DatabaseSync} from "node:sqlite";
import {readAuthorizedPersonalWhenCommandPreview} from "./target-personal-when-command-read";
import {hasSomedaySchema} from "./target-personal-someday";
import {temporalCalendarOrdinal} from "./target-task-temporal-read-model";

export const DEFER_LOAD_DAYS=90;
const ACTOR=/^[A-Za-z0-9_.:@-]{1,120}$/;
const addDays=(day:string,n:number):string=>{
  const d=new Date(day+"T12:00:00.000Z");d.setUTCDate(d.getUTCDate()+n);
  return d.toISOString().slice(0,10);
};
export type DeferLoadDay={day:string;own:number;shared:number};
export type DeferLoad={dueOn:string|null;evaluationDate:string;loads:DeferLoadDay[]};

export function readAuthorizedDeferLoad(
  db:DatabaseSync,actor:string,taskId:string,evaluationDate:string,restoreGeneration:string,
):DeferLoad|null{
  if(typeof actor!=="string"||!ACTOR.test(actor)||temporalCalendarOrdinal(evaluationDate)===null)return null;
  try{
    // The popover is only offered for a task the actor may plan: same gate as the When write.
    const preview=readAuthorizedPersonalWhenCommandPreview(db,actor,taskId,restoreGeneration);
    if(!preview)return null;
    const from=addDays(evaluationDate,1),to=addDays(evaluationDate,DEFER_LOAD_DAYS);
    const someday=hasSomedaySchema(db)
      ?"AND NOT EXISTS(SELECT 1 FROM personal_task_someday sd WHERE sd.user_id=? AND sd.task_id=t.id)":"";
    const ownArgs=[actor,actor,taskId,actor,actor,...(someday?[actor]:[])];
    const rows=db.prepare(`
      WITH own AS (
        SELECT CASE WHEN plan.when_on IS NULL THEN t.due_on
          WHEN t.due_on IS NULL THEN plan.when_on
          WHEN plan.when_on <= t.due_on THEN plan.when_on ELSE t.due_on END AS day
        FROM tasks t LEFT JOIN projects p ON p.id=t.project_id
        JOIN areas a ON a.id=COALESCE(t.area_id,p.area_id)
        JOIN workspaces w ON w.id=a.workspace_id AND w.owner_user_id=a.owner_user_id
        LEFT JOIN area_members m ON m.area_id=a.id AND m.user_id=?
        LEFT JOIN personal_task_plans plan ON plan.task_id=t.id AND plan.user_id=?
        WHERE t.status='open' AND t.id<>?
          AND ((a.kind='private' AND w.kind='personal' AND a.owner_user_id=?)
            OR (a.kind='shared' AND w.kind='shared' AND m.role IN ('editor','admin')
                AND t.assignee_user_id=?))
          ${someday}
      ), shared AS (
        SELECT t.due_on AS day
        FROM tasks t LEFT JOIN projects p ON p.id=t.project_id
        JOIN areas a ON a.id=COALESCE(t.area_id,p.area_id)
        JOIN workspaces w ON w.id=a.workspace_id AND w.owner_user_id=a.owner_user_id
        JOIN area_members m ON m.area_id=a.id AND m.user_id=?
        WHERE a.kind='shared' AND w.kind='shared' AND m.role IN ('viewer','editor','admin')
          AND t.status='open' AND t.due_on IS NOT NULL AND t.id<>?
          AND (t.assignee_user_id IS NULL OR t.assignee_user_id<>?)
      )
      SELECT day,SUM(own) AS own,SUM(shared) AS shared FROM (
        SELECT day,COUNT(*) AS own,0 AS shared FROM own WHERE day>=? AND day<=? GROUP BY day
        UNION ALL
        SELECT day,0 AS own,COUNT(*) AS shared FROM shared WHERE day>=? AND day<=? GROUP BY day
      ) GROUP BY day ORDER BY day COLLATE BINARY`).all(
        ...ownArgs,actor,taskId,actor,from,to,from,to) as {day:string;own:number;shared:number}[];
    const loads=rows.map(r=>({day:r.day,own:Number(r.own),shared:Number(r.shared)}));
    if(loads.some(l=>temporalCalendarOrdinal(l.day)===null||!Number.isSafeInteger(l.own)||
      !Number.isSafeInteger(l.shared)||l.own<0||l.shared<0))return null;
    return {dueOn:preview.dueOn,evaluationDate,loads};
  }catch{return null;}
}

export type SomedayTask={taskId:string;title:string;projectId:string|null;
  areaId:string;areaKind:"private"|"shared";dueOn:string|null};
export const SOMEDAY_LIST_LIMIT=100;
export function readAuthorizedSomedayTasks(db:DatabaseSync,actor:string):{tasks:SomedayTask[];hasMore:boolean}|null{
  if(typeof actor!=="string"||!ACTOR.test(actor))return null;
  try{
    if(!hasSomedaySchema(db))return {tasks:[],hasMore:false};
    const rows=db.prepare(`SELECT t.id AS taskId,t.title AS title,t.project_id AS projectId,
        a.id AS areaId,a.kind AS areaKind,t.due_on AS dueOn
      FROM personal_task_someday s JOIN tasks t ON t.id=s.task_id
      LEFT JOIN projects p ON p.id=t.project_id
      JOIN areas a ON a.id=COALESCE(t.area_id,p.area_id)
      JOIN workspaces w ON w.id=a.workspace_id AND w.owner_user_id=a.owner_user_id
      LEFT JOIN area_members m ON m.area_id=a.id AND m.user_id=s.user_id
      WHERE s.user_id=? AND t.status='open'
        AND ((a.kind='private' AND w.kind='personal' AND a.owner_user_id=s.user_id)
          OR (a.kind='shared' AND w.kind='shared' AND m.role IN ('editor','admin')
              AND t.assignee_user_id=s.user_id))
      ORDER BY t.id COLLATE BINARY LIMIT ?`).all(actor,SOMEDAY_LIST_LIMIT+1) as SomedayTask[];
    return {tasks:rows.slice(0,SOMEDAY_LIST_LIMIT),hasMore:rows.length>SOMEDAY_LIST_LIMIT};
  }catch{return null;}
}
