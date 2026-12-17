/** v28 actor-private Someday helpers. A v27 store has no Someday table; every
 * reader treats that as "no Someday" and every writer refuses to create one. */
import type {DatabaseSync} from "node:sqlite";

export function hasSomedaySchema(db:DatabaseSync):boolean{
  try{
    return db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='personal_task_someday'")
      .get()!==undefined;
  }catch{return false;}
}
export function readPersonalSomeday(
  db:DatabaseSync,actor:string,taskId:string,
):{revision:number}|null{
  if(!hasSomedaySchema(db))return null;
  const row=db.prepare("SELECT revision FROM personal_task_someday WHERE user_id=? AND task_id=?")
    .get(actor,taskId) as {revision:number}|undefined;
  return row&&Number.isSafeInteger(row.revision)&&row.revision>=0?{revision:row.revision}:null;
}
