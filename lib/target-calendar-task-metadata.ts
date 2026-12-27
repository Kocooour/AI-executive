/**
 * #573: canonical metadata namespace with the owner's decisions about calendar events. One row per
 * actor and event (or series), so the primary key itself prevents a second task for one event.
 * A row holds opaque digests, a task ID, dates and revisions; never a title, place or event UID.
 * Leaf module: the store preflight and the writer both use it.
 */
import {createHash} from "node:crypto";
import type {DatabaseSync} from "node:sqlite";
import type {CalendarTaskState} from "./calendar-task-suggestions";

export const CALENDAR_TASK_PREFIX="r3:calendar-task:v1:";
/** Bounded so that the largest reply of the read child stays well under its 1 MiB limit. */
export const CALENDAR_TASK_MAX_ROWS=3072;
/** Rows about single events are removed this long after the event; series decisions stay. Longer than
 * the 90 days the calendar cache reaches ahead, so a postponed event normally keeps its decision. */
export const CALENDAR_TASK_KEEP_DAYS=120;
const MAX_BYTES=1024;
const HEX=/^[a-f0-9]{64}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type CalendarTaskRow={
  v:1;actor:string;eventKey:string;scope:"event"|"series";state:CalendarTaskState;
  taskId:string|null;commandId:string;revision:number;
  /** Last civil day of the event; null for a series. */
  endsOn:string|null;updatedAtMs:number;
  /** The created task exactly as committed: Undo deletes it only while nothing has changed. */
  after:{taskRevision:number;triageRevision:number;planRevision:number;whenOn:string}|null;
};
const count=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
const day=(x:unknown):x is string=>typeof x==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&
  Number.isFinite(Date.parse(x+"T00:00:00Z"))&&new Date(x+"T00:00:00Z").toISOString().slice(0,10)===x;
const object=(x:unknown):x is Record<string,unknown>=>Boolean(x)&&typeof x==="object"&&!Array.isArray(x);
const keys=(x:Record<string,unknown>)=>Object.keys(x).sort().join(",");

export const calendarTaskRowKey=(actor:string,eventKey:string):string=>CALENDAR_TASK_PREFIX+
  createHash("sha256").update(JSON.stringify(["lumi:calendar-task:row:v1",actor,eventKey])).digest("hex");

export function parseCalendarTaskRow(key:unknown,value:unknown):CalendarTaskRow|null{
  if(typeof key!=="string"||typeof value!=="string"||Buffer.byteLength(value,"utf8")>MAX_BYTES)return null;
  let x:unknown;
  try{x=JSON.parse(value);}catch{return null;}
  if(!object(x)||keys(x)!=="actor,after,commandId,endsOn,eventKey,revision,scope,state,taskId,updatedAtMs,v"||
     x.v!==1||typeof x.actor!=="string"||typeof x.eventKey!=="string"||!HEX.test(x.eventKey)||
     key!==calendarTaskRowKey(x.actor,x.eventKey)||
     typeof x.commandId!=="string"||!UUID.test(x.commandId)||
     !count(x.revision)||x.revision<1||!count(x.updatedAtMs)||x.updatedAtMs<1)return null;
  if(x.scope==="series"?x.endsOn!==null:x.scope!=="event"||!day(x.endsOn))return null;
  if(x.state==="task"){
    const a=x.after;
    if(x.scope!=="event"||typeof x.taskId!=="string"||!UUID.test(x.taskId)||!object(a)||
       keys(a)!=="planRevision,taskRevision,triageRevision,whenOn"||!count(a.taskRevision)||
       !count(a.triageRevision)||!count(a.planRevision)||!day(a.whenOn))return null;
  }else if((x.state!=="not_task"&&x.state!=="undone")||x.taskId!==null||x.after!==null)return null;
  return x as CalendarTaskRow;
}

export function validateCalendarTaskMetadata(rows:readonly {key:unknown;value:unknown}[],actorIds:readonly string[]):
  {valid:boolean;count:number}{
  const own=rows.filter(row=>typeof row.key==="string"&&row.key.startsWith(CALENDAR_TASK_PREFIX));
  const actors=new Set(actorIds),tasks=new Set<string>();
  const valid=own.length<=CALENDAR_TASK_MAX_ROWS&&own.every(row=>{
    const parsed=parseCalendarTaskRow(row.key,row.value);
    if(!parsed||!actors.has(parsed.actor))return false;
    if(parsed.taskId===null)return true;
    if(tasks.has(parsed.taskId))return false;
    tasks.add(parsed.taskId);
    return true;
  });
  return {valid,count:own.length};
}

/** Every decision row of the namespace; null when any is malformed (the caller fails closed). */
export function readCalendarTaskRows(db:DatabaseSync):CalendarTaskRow[]|null{
  const rows=(db.prepare("SELECT key,value FROM metadata WHERE substr(key,1,?)=?")
    .all(CALENDAR_TASK_PREFIX.length,CALENDAR_TASK_PREFIX) as {key:unknown;value:unknown}[])
    .map(row=>parseCalendarTaskRow(row.key,row.value));
  return rows.includes(null)?null:rows as CalendarTaskRow[];
}
