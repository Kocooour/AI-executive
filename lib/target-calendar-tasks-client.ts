/** #573: strict transport of `/api/target-staging/calendar-tasks`. An event is named only by the opaque
 * key and the digest of what was displayed; the title and the day are never sent as something to store.
 * A write with an unknown outcome keeps its command: sending the SAME command again is safe, because the
 * server answers a repeated `commandId` with the first result. */
import {targetAppFetch} from "./target-app-fetch";
import {validWhenDay} from "./target-when-grid";

const base="/api/target-staging/calendar-tasks";
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEX=/^[a-f0-9]{64}$/;
const WRITE_TIMEOUT_MS=20_000;

export type CalendarSuggestion={
  eventKey:string;seriesKey:string|null;revision:number;seriesRevision:number;displayDigest:string;
  title:string;start:string;end:string;allDay:boolean;day:string;sourceLabel:string;
  reason:{kind:"word"|"label";word:string};
};
export type CalendarSuggestions={restoreGeneration:string;connected:boolean;stale:boolean;timeZone:string;
  suggestions:CalendarSuggestion[]};
export type CalendarEventTask={
  eventId:string;eventKey:string;seriesKey:string|null;revision:number;seriesRevision:number;
  displayDigest:string;title:string;day:string|null;state:"none"|"task"|"not_task"|"undone";
  decisionKey:string|null;taskId:string|null;canCreate:boolean;
};
export type CalendarEventTasks={restoreGeneration:string;timeZone:string;events:CalendarEventTask[]};
export type CalendarTaskReadFailure="signed-out"|"hidden"|"unavailable"|"aborted";
export type CalendarTaskWriteFailure="signed-out"|"event-changed"|"task-changed"|"conflict"|"busy"|"refused"|"uncertain";

type CommandBase={commandId:string;restoreGeneration:string;eventKey:string;expectedRevision:number};
export type CalendarTaskWrite=
  |CommandBase&{action:"accept";displayDigest:string;day:string}
  |CommandBase&{action:"dismiss";displayDigest:string;scope:"event"|"series"}
  |CommandBase&{action:"undo"};
export type CalendarTaskWritten={eventKey:string;revision:number;taskId:string|null};

const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const exact=(x:Record<string,unknown>,keys:string)=>Object.keys(x).sort().join(",")===keys.split(",").sort().join(",");
const text=(x:unknown,max:number):x is string=>typeof x==="string"&&x.length<=max;
const count=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0;
const key=(x:unknown):x is string=>typeof x==="string"&&HEX.test(x);
const instant=(x:unknown):x is string=>typeof x==="string"&&x.length<=40&&Number.isFinite(Date.parse(x));
const zone=(x:unknown):x is string=>{
  if(typeof x!=="string"||!x)return false;
  try{new Intl.DateTimeFormat("en",{timeZone:x});return true;}catch{return false;}
};
const safe=(r:Response)=>!r.redirected&&r.headers.get("cache-control")?.toLowerCase().includes("no-store")===true&&
  r.headers.get("content-type")?.toLowerCase().includes("application/json")===true;
const keys=(x:Record<string,unknown>)=>key(x.eventKey)&&(x.seriesKey===null||key(x.seriesKey))&&
  count(x.revision)&&count(x.seriesRevision)&&key(x.displayDigest);

function suggestion(x:unknown):x is CalendarSuggestion{
  return obj(x)&&exact(x,"eventKey,seriesKey,revision,seriesRevision,displayDigest,title,start,end,allDay,day,sourceLabel,reason")&&
    keys(x)&&text(x.title,400)&&x.title!==""&&instant(x.start)&&instant(x.end)&&typeof x.allDay==="boolean"&&
    validWhenDay(x.day)&&text(x.sourceLabel,1000)&&obj(x.reason)&&exact(x.reason,"kind,word")&&
    (x.reason.kind==="word"||x.reason.kind==="label")&&text(x.reason.word,400);
}
function eventTask(x:unknown):x is CalendarEventTask{
  return obj(x)&&exact(x,"eventId,eventKey,seriesKey,revision,seriesRevision,displayDigest,title,day,state,decisionKey,taskId,canCreate")&&
    text(x.eventId,4096)&&keys(x)&&text(x.title,400)&&(x.day===null||validWhenDay(x.day))&&
    (x.state==="none"||x.state==="task"||x.state==="not_task"||x.state==="undone")&&
    (x.decisionKey===null||key(x.decisionKey))&&(x.taskId===null||text(x.taskId,512))&&typeof x.canCreate==="boolean";
}
export function parseCalendarSuggestions(x:unknown):CalendarSuggestions|null{
  return obj(x)&&exact(x,"restoreGeneration,connected,stale,timeZone,suggestions")&&
    typeof x.restoreGeneration==="string"&&UUID.test(x.restoreGeneration)&&typeof x.connected==="boolean"&&
    typeof x.stale==="boolean"&&zone(x.timeZone)&&Array.isArray(x.suggestions)&&x.suggestions.length<=20&&
    x.suggestions.every(suggestion)?x as unknown as CalendarSuggestions:null;
}
export function parseCalendarEventTasks(x:unknown):CalendarEventTasks|null{
  return obj(x)&&exact(x,"restoreGeneration,timeZone,events")&&
    typeof x.restoreGeneration==="string"&&UUID.test(x.restoreGeneration)&&zone(x.timeZone)&&
    Array.isArray(x.events)&&x.events.length<=5000&&x.events.every(eventTask)?x as unknown as CalendarEventTasks:null;
}

type Read<T>={ok:true;reply:T}|{ok:false;reason:CalendarTaskReadFailure};
async function read<T>(url:string,parse:(x:unknown)=>T|null,signal:AbortSignal|undefined,fetchImpl:typeof fetch):Promise<Read<T>>{
  let response:Response;
  try{response=await fetchImpl(url,{method:"GET",credentials:"same-origin",cache:"no-store",redirect:"error",
    headers:{accept:"application/json"},signal});}
  catch{return {ok:false,reason:signal?.aborted?"aborted":"unavailable"};}
  if(signal?.aborted)return {ok:false,reason:"aborted"};
  if(response.status===401)return {ok:false,reason:"signed-out"};
  // Not the owner of the calendars, or switched off: there is simply nothing to offer.
  if(response.status===403||response.status===404)return {ok:false,reason:"hidden"};
  if(response.status!==200||!safe(response))return {ok:false,reason:"unavailable"};
  try{
    const reply=parse(await response.json());
    if(signal?.aborted)return {ok:false,reason:"aborted"};
    return reply?{ok:true,reply}:{ok:false,reason:"unavailable"};
  }catch{return {ok:false,reason:signal?.aborted?"aborted":"unavailable"};}
}
export const fetchCalendarSuggestions=(signal?:AbortSignal,fetchImpl:typeof fetch=targetAppFetch)=>
  read(base,parseCalendarSuggestions,signal,fetchImpl);
export const fetchCalendarEventTasks=(range:{from:number;to:number},signal?:AbortSignal,fetchImpl:typeof fetch=targetAppFetch)=>
  read(base+"?"+new URLSearchParams({from:new Date(range.from).toISOString(),to:new Date(range.to).toISOString()}),
    parseCalendarEventTasks,signal,fetchImpl);

export async function sendCalendarTask(command:CalendarTaskWrite,fetchImpl:typeof fetch=targetAppFetch):
  Promise<{ok:true;written:CalendarTaskWritten}|{ok:false;reason:CalendarTaskWriteFailure}>{
  let response:Response;
  try{response=await fetchImpl(base,{method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",
    headers:{accept:"application/json","content-type":"application/json","x-lumi-target-protocol":"1"},
    body:JSON.stringify(command),signal:AbortSignal.timeout(WRITE_TIMEOUT_MS)});}
  catch{return {ok:false,reason:"uncertain"};}
  if(response.status===401)return {ok:false,reason:"signed-out"};
  if(response.status===429)return {ok:false,reason:"busy"};
  let body:unknown;
  try{body=await response.json();}catch{body=null;}
  if(response.status===409)
    return {ok:false,reason:obj(body)&&body.error==="event_changed"?"event-changed":
      obj(body)&&body.error==="task_changed"?"task-changed":
      obj(body)&&body.code==="resync_required"?"refused":"conflict"};
  if(response.status>=400&&response.status<500)return {ok:false,reason:"refused"};
  if(response.status!==200||!safe(response)||!obj(body)||body.ok!==true)return {ok:false,reason:"uncertain"};
  const {eventKey,revision}=body,taskId=text(body.taskId,512)?body.taskId:null;
  return key(eventKey)&&count(revision)&&taskId===body.taskId
    ?{ok:true,written:{eventKey,revision,taskId}}:{ok:false,reason:"uncertain"};
}
