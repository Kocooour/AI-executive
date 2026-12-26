/**
 * #573: events of every connected calendar for task suggestions, read from the local cache only
 * (no network). The owner's calendars are one set: the legacy workspace a calendar was added to
 * does not matter here.
 */
import {listCalendarSources} from "./calendar";
import type {CalendarEvent} from "./calendar";
import {SUGGESTION_FRESH_MS} from "./calendar-task-suggestions";
import {getDatabase} from "./server-store";

const MAX_EVENTS=5000;
const MAX_RANGE_MS=120*86_400_000;

export function readCalendarTaskEvents(from:number,to:number):CalendarEvent[]{
  if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from||to-from>MAX_RANGE_MS)
    throw new Error("Invalid calendar range");
  return getDatabase().prepare(`SELECT payload FROM calendar_events
    WHERE end_at > ? AND start_at < ? ORDER BY start_at,id LIMIT ?`).all(from,to,MAX_EVENTS)
    .map(row=>JSON.parse(String((row as {payload:string}).payload)) as CalendarEvent);
}
export type CalendarTaskSources={labels:Map<string,string>;fresh:Set<string>;connected:boolean;stale:boolean};
/** Which calendars were read recently enough to suggest from. */
export function readCalendarTaskSources(now:number):CalendarTaskSources{
  const sources=listCalendarSources();
  const fresh=new Set(sources.filter(source=>source.lastSuccessAt!==null&&
    now-source.lastSuccessAt<=SUGGESTION_FRESH_MS).map(source=>source.id));
  return {labels:new Map(sources.map(source=>[source.id,source.label])),fresh,
    connected:sources.length>0,stale:fresh.size<sources.length};
}
