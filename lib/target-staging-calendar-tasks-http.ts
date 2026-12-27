/** #573: guards, request shape and response pages of `/api/target-staging/calendar-tasks`. */
import path from "node:path";
import type {StagingPersonalReadConfig} from "./target-staging-read-process";
import type {StagingHttpIdentity} from "./target-staging-http-identity";
import type {CalendarTaskDecisions} from "./target-staging-calendar-tasks-http-process";
import type {CalendarTaskDecision} from "./calendar-task-suggestions";
import type {CalendarTaskCommand} from "./target-calendar-task-writer";
import {verifyDurableTargetStagingSessionLiveCoded} from "./target-staging-durable-session";
import {readCalendarTaskEvents,readCalendarTaskSources} from "./calendar-task-source";
import {SUGGESTION_WINDOW_DAYS,calendarEventDigest,calendarEventKey,calendarSeriesKey,calendarTaskTitle,
  taskDay,decisionInForce,eventEnded,eventSpan,suggestCalendarTasks} from "./calendar-task-suggestions";

const DAY_MS=86_400_000;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEX=/^[a-f0-9]{64}$/;
const ACTOR=/^[A-Za-z0-9_.:@-]{1,120}$/;
const INSTANT=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
/** The list is short on purpose; the client shows three and offers the rest. */
export const MAX_SUGGESTIONS=20;
const MAX_RANGE_DAYS=62;
/** How far ahead an event can be turned into a task by hand from the Calendar. */
const LOOKUP_DAYS=118;

export const calendarTasksHttpEnabled=()=>[
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED",
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_WRITE_ENABLED",
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_CALENDAR_TASKS_ENABLED",
].every(name=>process.env[name]==="true");
export function calendarTasksHttpConfig():StagingPersonalReadConfig|null{
  const stagingDirectory=process.env.AI_EXECUTIVE_TARGET_STAGING_DIRECTORY;
  const expectedRestoreGeneration=process.env.AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION;
  const ownerUserId=process.env.AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID;
  if(!stagingDirectory||!path.isAbsolute(stagingDirectory)||
    !expectedRestoreGeneration||!UUID.test(expectedRestoreGeneration)||
    !ownerUserId||!ACTOR.test(ownerUserId))return null;
  return {stagingDirectory,expectedRestoreGeneration,ownerUserId};
}
export function calendarTasksHttpUnchanged(config:StagingPersonalReadConfig):boolean{
  const current=calendarTasksHttpConfig();
  return calendarTasksHttpEnabled()&&current?.stagingDirectory===config.stagingDirectory&&
    current.expectedRestoreGeneration===config.expectedRestoreGeneration&&
    current.ownerUserId===config.ownerUserId;
}
export const calendarTasksAnswer=(status:number,error:string):Response=>
  Response.json({error},{status,headers:{"cache-control":"no-store"}});

/** The connected calendars are the owner's: another member learns neither titles nor counts. */
export function calendarTasksNotOwner(identity:StagingHttpIdentity,base:StagingPersonalReadConfig):Response|null{
  if(identity.kind==="owner")return null;
  const live=verifyDurableTargetStagingSessionLiveCoded(base,identity.tokenHash);
  if(live.ok===false)return live.reason==="unavailable"
    ?calendarTasksAnswer(503,"Staging unavailable"):calendarTasksAnswer(401,"Authentication required");
  return live.userId===base.ownerUserId?null:calendarTasksAnswer(403,"Forbidden");
}

export type CalendarTaskRange={from:number;to:number};
export function calendarTaskRange(query:URLSearchParams):CalendarTaskRange|null|"invalid"{
  const names=[...query.keys()].sort().join(",");
  if(names==="")return null;
  const from=query.get("from")??"",to=query.get("to")??"";
  if(names!=="from,to"||!INSTANT.test(from)||!INSTANT.test(to))return "invalid";
  const range={from:Date.parse(from),to:Date.parse(to)};
  return Number.isFinite(range.from)&&Number.isFinite(range.to)&&range.to>range.from&&
    range.to-range.from<=MAX_RANGE_DAYS*DAY_MS?range:"invalid";
}

export function calendarTaskPage(known:CalendarTaskDecisions,now:number){
  const sources=readCalendarTaskSources(now);
  // A day of slack on both sides: civil days are decided by the rules, in the owner's time zone.
  const events=sources.fresh.size===0?[]:readCalendarTaskEvents(now-DAY_MS,now+(SUGGESTION_WINDOW_DAYS+2)*DAY_MS)
    .filter(event=>sources.fresh.has(event.sourceId));
  const all=suggestCalendarTasks({events,sourceLabels:sources.labels,decisions:known.decisions,
    now,timeZone:known.timeZone});
  return {connected:sources.connected,stale:sources.stale,timeZone:known.timeZone,
    suggestions:all.slice(0,MAX_SUGGESTIONS)};
}

export function calendarTaskRangePage(known:CalendarTaskDecisions,range:CalendarTaskRange,now:number){
  return {timeZone:known.timeZone,events:readCalendarTaskEvents(range.from,range.to).map(event=>{
    const eventKey=calendarEventKey(event),seriesKey=calendarSeriesKey(event);
    const decision=decisionInForce(known.decisions,eventKey,seriesKey);
    return {eventId:event.id,eventKey,seriesKey,
      revision:known.decisions.get(eventKey)?.revision??0,
      seriesRevision:(seriesKey?known.decisions.get(seriesKey)?.revision:0)??0,
      displayDigest:calendarEventDigest(event),
      // What the task would be: shown before the owner confirms.
      title:calendarTaskTitle(event.title),day:taskDay(eventSpan(event),known.timeZone,now),
      state:decision?.state??"none",decisionKey:decision?.eventKey??null,taskId:decision?.taskId??null,
      // A private event has no title of its own here, so there is nothing to name the task by.
      canCreate:decision?.state!=="task"&&!event.private&&calendarTaskTitle(event.title)!==""&&
        Date.parse(event.start)<now+LOOKUP_DAYS*DAY_MS&&!eventEnded(eventSpan(event),known.timeZone,now)};
  })};
}

type RequestBase={commandId:string;restoreGeneration:string;eventKey:string;expectedRevision:number};
export type CalendarTaskRequest=
  |RequestBase&{action:"accept";displayDigest:string;day:string}
  |RequestBase&{action:"dismiss";displayDigest:string;scope:"event"|"series"}
  |RequestBase&{action:"undo"};
const FIELDS:Record<string,string>={
  accept:"action,commandId,day,displayDigest,eventKey,expectedRevision,restoreGeneration",
  dismiss:"action,commandId,displayDigest,eventKey,expectedRevision,restoreGeneration,scope",
  undo:"action,commandId,eventKey,expectedRevision,restoreGeneration"};
export function calendarTaskRequest(value:unknown):CalendarTaskRequest|null{
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const x=value as Record<string,unknown>;
  if(typeof x.action!=="string"||!Object.hasOwn(FIELDS,x.action)||
     Object.keys(x).sort().join(",")!==FIELDS[x.action]||
     typeof x.commandId!=="string"||!UUID.test(x.commandId)||
     typeof x.restoreGeneration!=="string"||!UUID.test(x.restoreGeneration)||
     typeof x.eventKey!=="string"||!HEX.test(x.eventKey)||
     typeof x.expectedRevision!=="number"||!Number.isSafeInteger(x.expectedRevision)||x.expectedRevision<0||
     (x.action!=="undo"&&(typeof x.displayDigest!=="string"||!HEX.test(x.displayDigest)))||
     (x.action==="accept"&&(typeof x.day!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(x.day)))||
     (x.action==="dismiss"&&x.scope!=="event"&&x.scope!=="series"))return null;
  return {...x,commandId:x.commandId.toLowerCase(),
    restoreGeneration:x.restoreGeneration.toLowerCase()} as CalendarTaskRequest;
}

/** Completes the request from the calendar cache. "changed": the event is gone or no longer looks
 * the way it was displayed, so nothing may be written. */
export function resolveCalendarTaskCommand(input:CalendarTaskRequest,now:number):CalendarTaskCommand|"changed"{
  const {commandId,restoreGeneration,eventKey,expectedRevision}=input;
  if(input.action==="undo")return {action:"undo",commandId,restoreGeneration,eventKey,expectedRevision};
  // The same event may be in two calendars; either copy counts if it is the one displayed.
  const event=readCalendarTaskEvents(now-DAY_MS,now+LOOKUP_DAYS*DAY_MS).find(item=>
    calendarEventKey(item)===eventKey&&calendarEventDigest(item)===input.displayDigest);
  if(!event)return "changed";
  const span=eventSpan(event);
  if(input.action==="accept"){
    const title=calendarTaskTitle(event.title);
    return title&&!event.private?{action:"accept",commandId,restoreGeneration,eventKey,expectedRevision,title,day:input.day,...span}:"changed";
  }
  const key=input.scope==="series"?calendarSeriesKey(event):eventKey;
  return key?{action:"dismiss",commandId,restoreGeneration,eventKey:key,expectedRevision,scope:input.scope,...span}:"changed";
}

/** A retry after a lost response, when the event has changed since: the command may already be
 * recorded, and then its first result is the answer. A series row has another key than the event. */
export function recordedCalendarTaskCommand(input:CalendarTaskRequest,known:CalendarTaskDecisions):CalendarTaskDecision|null{
  const row=[...known.decisions.values()].find(item=>item.commandId===input.commandId);
  if(!row||input.action==="undo"||row.state==="undone"||(input.action==="dismiss"&&row.state!=="not_task")||
     (row.eventKey!==input.eventKey&&!(input.action==="dismiss"&&input.scope==="series")))return null;
  return row;
}
