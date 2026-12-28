/**
 * #573: events of every connected calendar for task suggestions, read from the local cache only
 * (no network). The owner's calendars are one set: the legacy workspace a calendar was added to
 * does not matter here.
 */
import {listAllCalendarEvents,listCalendarSources} from "./calendar";
import type {CalendarEvent} from "./calendar";
import {SUGGESTION_FRESH_MS} from "./calendar-task-suggestions";

/** Every connected calendar's copy of an event, unlike the merged feed for display: the digest of any copy
 * which was displayed must be found again. */
export const readCalendarTaskEvents=(from:number,to:number):CalendarEvent[]=>listAllCalendarEvents(from,to);
export type CalendarTaskSources={labels:Map<string,string>;fresh:Set<string>;connected:boolean;stale:boolean};
/** Which calendars were read recently enough to suggest from. */
export function readCalendarTaskSources(now:number):CalendarTaskSources{
  const sources=listCalendarSources();
  const fresh=new Set(sources.filter(source=>source.lastSuccessAt!==null&&
    now-source.lastSuccessAt<=SUGGESTION_FRESH_MS).map(source=>source.id));
  return {labels:new Map(sources.map(source=>[source.id,source.label])),fresh,
    connected:sources.length>0,stale:fresh.size<sources.length};
}
