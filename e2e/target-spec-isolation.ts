/** #534: per-spec data isolation on the shared real isolated store of ONE Playwright process.
 * Several personal acceptance specs run against the same synthetic SQLite store when they are
 * invoked together (any order). Each spec therefore writes into its OWN private Area (prefix) and
 * closes the tasks and projects it left open when it ends (cleanup), so the next spec's OPEN task
 * lists (My Plan, Home, Someday) do not contain the previous spec's rows. Completed projects and
 * notes still appear in the Projects/Notes indexes (they do not filter by status), and shared test
 * Areas of a spec stay in the store. Synthetic store only. */
import {DatabaseSync} from "node:sqlite";
import path from "node:path";

export type IsolatedStore={directory:string;ownerUserId:string};

function withStore<T>(store:IsolatedStore,fn:(db:DatabaseSync)=>T):T{
  const db=new DatabaseSync(path.join(store.directory,"lumi-target.sqlite"));
  try{db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000");return fn(db);}
  finally{db.close();}
}

const SPEC_AREA=/^area:e2e:spec:[a-z0-9-]+$/;
function specArea(areaId:string):void{
  if(!SPEC_AREA.test(areaId))throw Error("spec Area ids use the area:e2e:spec: prefix");
}

/** Creates (once) a private Area of the signed-in owner, used only by one spec. */
export function ensureSpecArea(store:IsolatedStore,areaId:string,title:string):string{
  specArea(areaId);
  withStore(store,db=>{
    const workspace=db.prepare("SELECT id FROM workspaces WHERE kind='personal' AND owner_user_id=?")
      .get(store.ownerUserId) as {id:string}|undefined;
    if(!workspace)throw Error("owner has no personal workspace");
    if(!db.prepare("SELECT 1 AS x FROM areas WHERE id=?").get(areaId))
      db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id) VALUES (?,?,'private',?,?)")
        .run(areaId,title,workspace.id,store.ownerUserId);
  });
  return areaId;
}

/** Completes every task and project the spec left open in its Area (a completed task also loses its
 * personal When plan through the store's reconcile trigger, and leaves Someday). */
export function closeSpecArea(store:IsolatedStore,areaId:string):{tasks:number;projects:number}{
  specArea(areaId);
  return withStore(store,db=>{
    const now=Date.now();
    const tasks=db.prepare(`UPDATE tasks SET status='completed',completed_at_ms=?
      WHERE status='open' AND (area_id=? OR project_id IN (SELECT id FROM projects WHERE area_id=?))`)
      .run(now,areaId,areaId).changes;
    const projects=db.prepare("UPDATE projects SET status='completed',completed_at_ms=? WHERE status='open' AND area_id=?")
      .run(now,areaId).changes;
    return {tasks:Number(tasks),projects:Number(projects)};
  });
}

/** Open tasks of `areaId` (for a cleanup assertion). */
export function openTasksIn(store:IsolatedStore,areaId:string):number{
  specArea(areaId);
  return withStore(store,db=>Number((db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE status='open'
    AND (area_id=? OR project_id IN (SELECT id FROM projects WHERE area_id=?))`).get(areaId,areaId) as {n:number}).n));
}
