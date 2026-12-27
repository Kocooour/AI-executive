/**
 * #573: which calendar events read like a task. Pure and deterministic: `now`, the time zone and the
 * owner's decisions are inputs; no clock, storage, network or model. Event titles are written by anyone
 * who can send an invitation, so they are only matched against a fixed word list and shown as text.
 */
import {createHash} from "node:crypto";
import {localDay} from "./calendar-decisions";

const DAY_MS=86_400_000;
export const SUGGESTION_WINDOW_DAYS=7;
/** The calendar is refreshed once it is 30 minutes old, checked every 5 minutes: a healthy calendar is
 * therefore up to about 35 minutes old, and a 30-minute limit would make suggestions flicker. */
export const SUGGESTION_FRESH_MS=60*60_000;
export const MAX_TASK_TITLE_LENGTH=200;

export interface CalendarTaskEvent{
  id:string;sourceId:string;uid:string;occurrenceKey:string;slotKey?:string;
  title:string;start:string;end:string;allDay:boolean;status:string;recurring?:boolean;private?:boolean;
}
export type CalendarTaskState="task"|"not_task"|"undone";
/** `taskId` is null for a "task" which exists but which the owner can no longer open. */
export interface CalendarTaskDecision{eventKey:string;state:CalendarTaskState;revision:number;taskId:string|null;commandId:string}
export type SuggestionReason={kind:"word"|"label";word:string};
export interface CalendarTaskSuggestion{
  eventKey:string;seriesKey:string|null;revision:number;seriesRevision:number;
  displayDigest:string;title:string;start:string;end:string;allDay:boolean;
  /** The day the task would get: the event's own day, or today for one already under way. */
  day:string;sourceLabel:string;reason:SuggestionReason;
}

const sha=(parts:readonly unknown[]):string=>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** Opaque identity of one event. Without the source id, so a decision survives disconnecting and
 * reconnecting a calendar, and one event present in two calendars is one item. */
export function calendarEventKey(event:Pick<CalendarTaskEvent,"uid"|"slotKey"|"occurrenceKey"|"recurring">):string{
  return event.recurring===false
    ?sha(["lumi:calendar-task:event:v1",event.uid])
    :sha(["lumi:calendar-task:occurrence:v1",event.slotKey||event.occurrenceKey]);
}
/** Identity of every repeat of a series; null for an event known to happen once. */
export function calendarSeriesKey(event:Pick<CalendarTaskEvent,"uid"|"recurring">):string|null{
  return event.recurring===false||!event.uid?null:sha(["lumi:calendar-task:series:v1",event.uid]);
}
/** What the person saw. A confirmed event whose digest changed meanwhile must not be written. */
export const calendarEventDigest=(event:Pick<CalendarTaskEvent,"title"|"start"|"end"|"allDay"|"status">):string=>
  sha(["lumi:calendar-task:display:v1",event.title,event.start,event.end,event.allDay,event.status]);

/** The title a task gets: one well-formed line without control or direction-override characters. */
export function calendarTaskTitle(value:string):string{
  const line=value.toWellFormed().replace(/[\u202a-\u202e\u2066-\u2069]/gu,"")
    .replace(/[\p{Cc}\s]+/gu," ").trim();
  return [...line].slice(0,MAX_TASK_TITLE_LENGTH).join("").trim();
}

export type EventSpan={startMs:number;endMs:number;allDay:boolean};
/** First and last civil day. An all-day event starts and ends (exclusively) at midnight of the
 * server's zone, given in UTC: half a day inside is its date in UTC for any zone within ±12 h. */
export function eventDays(span:EventSpan,timeZone:string):{first:string;last:string}|null{
  const {startMs,endMs,allDay}=span;
  if(!Number.isSafeInteger(startMs)||!Number.isSafeInteger(endMs)||
     Math.abs(startMs)>8e15||Math.abs(endMs)>8e15)return null;
  const day=(ms:number)=>allDay?new Date(ms).toISOString().slice(0,10):localDay(ms,timeZone);
  const first=day(allDay?startMs+DAY_MS/2:startMs);
  const last=endMs>startMs?day(allDay?endMs-DAY_MS/2:endMs-1):first;
  return /^\d{4}-\d{2}-\d{2}$/.test(first)&&/^\d{4}-\d{2}-\d{2}$/.test(last)
    ?{first,last:last<first?first:last}:null;
}
export function eventEnded(span:EventSpan,timeZone:string,now:number):boolean{
  const days=eventDays(span,timeZone);
  if(!days)return true;
  return span.allDay?days.last<localDay(now,timeZone):Math.max(span.startMs,span.endMs)<=now;
}
/** The day a task from this event gets: the event's first day, or today for one already under way. */
export function taskDay(span:EventSpan,timeZone:string,now:number):string|null{
  const days=eventDays(span,timeZone),today=localDay(now,timeZone);
  return days&&(days.first<today?today:days.first);
}
export const addDays=(day:string,days:number):string=>
  new Date(Date.parse(day+"T00:00:00Z")+days*DAY_MS).toISOString().slice(0,10);
export const eventSpan=(event:Pick<CalendarTaskEvent,"start"|"end"|"allDay">):EventSpan=>
  ({startMs:Date.parse(event.start),endMs:Date.parse(event.end),allDay:event.allDay});

const WORDS=new Set((
  // Czech, without diacritics.
  "zaplatit platit uhradit zavolat volat objednat koupit nakoupit dokoupit vyzvednout odevzdat poslat "+
  "odeslat zaslat pripravit zaridit vyridit prodlouzit obnovit podat dokoncit napsat sepsat odpovedet "+
  "zkontrolovat overit zrusit vypovedet rezervovat zarezervovat vratit doplnit vyplnit opravit uklidit "+
  "podepsat vytisknout zabalit domluvit nahlasit prihlasit odhlasit aktualizovat vymenit predat dorucit "+
  "zalohovat vybrat najit udelat vyresit zjistit doplatit potvrdit naplanovat "+
  // The same as an order to oneself; forms which are also nouns ("úklid", "vrat") are left out.
  "zaplat zavolej objednej kup nakup vyzvedni odevzdej posli odesli priprav zarid vyrid prodluz obnov podej "+
  "dokonci napis odpovez zkontroluj zrus rezervuj zarezervuj vypln oprav podepis vytiskni zabal domluv vymen "+
  "udelej vyres zjisti doplat potvrd naplanuj "+
  // English: only verbs that rarely open the name of a meeting (not "check", "book", "order", "return").
  "pay buy submit send prepare renew finish cancel reply").split(" "));
const LABELS=new Set(["ukol","todo","to do","to-do","task","deadline"]);
/** "Call Marek" or "Call: Q3" in a calendar is nearly always a meeting, "Call the bank" is a task. */
const CALL_TASK=new Set(["the","my","back"]);
const plain=(value:string)=>value.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase();

/** Why a title reads like a task, or null. Only its first word (or an explicit label) counts. */
export function taskLikeTitle(title:string):SuggestionReason|null{
  const text=calendarTaskTitle(title).normalize("NFC").replace(/^[^\p{L}\p{N}]+/u,"");
  const label=/^([\p{L}][\p{L} -]{0,11}?)\s*:/u.exec(text);
  if(label&&LABELS.has(plain(label[1])))return {kind:"label",word:label[1]};
  const words=text.match(/[\p{L}\p{N}]+/gu)??[];
  if(!words.length||!text.startsWith(words[0]))return null;
  // "Zaplatit-li" or "pay.example" is not the bare word.
  if(/^[-_.@'’][\p{L}\p{N}]/u.test(text.slice(words[0].length)))return null;
  const first=plain(words[0]),second=plain(words[1]??"");
  if(WORDS.has(first)||(first==="pick"&&second==="up")||
     (first==="call"&&CALL_TASK.has(second)&&/^\s+\p{L}/u.test(text.slice(words[0].length))))
    return {kind:"word",word:words[0]};
  return null;
}

/** The decision in force for an event: its own first, then the one for its whole series. */
export function decisionInForce(decisions:ReadonlyMap<string,CalendarTaskDecision>,eventKey:string,seriesKey:string|null):
  CalendarTaskDecision|null{
  const own=decisions.get(eventKey);
  if(own&&own.state!=="undone")return own;
  const series=seriesKey?decisions.get(seriesKey):undefined;
  return series&&series.state!=="undone"?series:null;
}

/** Suggestions ordered by the start of the event. `events` should come only from fresh calendars. */
export function suggestCalendarTasks(input:{
  events:readonly CalendarTaskEvent[];sourceLabels:ReadonlyMap<string,string>;
  decisions:ReadonlyMap<string,CalendarTaskDecision>;now:number;timeZone:string;
}):CalendarTaskSuggestion[]{
  const {decisions,now,timeZone}=input;
  const today=localDay(now,timeZone),lastDay=addDays(today,SUGGESTION_WINDOW_DAYS);
  const upcoming=input.events.filter(event=>!/^cancell?ed$/i.test(event.status)&&
      !eventEnded(eventSpan(event),timeZone,now))
    .sort((a,b)=>Date.parse(a.start)-Date.parse(b.start)||
      (a.sourceId<b.sourceId?-1:a.sourceId>b.sourceId?1:0)||(a.id<b.id?-1:1));
  const seen=new Set<string>(),result:CalendarTaskSuggestion[]=[];
  for(const event of upcoming){
    // First, so that "Porada", or a copy hidden as private, does not stand in for a repeat which is a task.
    const title=calendarTaskTitle(event.title),reason=event.private?null:taskLikeTitle(event.title);
    if(!title||!reason)continue;
    const eventKey=calendarEventKey(event),seriesKey=calendarSeriesKey(event);
    // One item per event, and only the nearest repeat of a series: a decision about that one does not
    // immediately bring up the next.
    if(seen.has(eventKey)||(seriesKey&&seen.has(seriesKey)))continue;
    seen.add(eventKey);
    if(seriesKey)seen.add(seriesKey);
    const day=taskDay(eventSpan(event),timeZone,now);
    if(!day||day>lastDay||decisionInForce(decisions,eventKey,seriesKey))continue;
    result.push({eventKey,seriesKey,
      revision:decisions.get(eventKey)?.revision??0,
      seriesRevision:(seriesKey?decisions.get(seriesKey)?.revision:0)??0,
      displayDigest:calendarEventDigest(event),title,start:event.start,end:event.end,allDay:event.allDay,
      day,
      sourceLabel:input.sourceLabels.get(event.sourceId)??"",reason});
  }
  return result;
}
