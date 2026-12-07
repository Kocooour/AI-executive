/** v28 planning reads for the When popover. Read-only, no persistence, one explicit GET each.
 * The server is the only authority for the actor, Area ACL and every privacy rule. */
import {targetAppFetch} from "./target-app-fetch";
import {validWhenDay} from "./target-when-grid";

export type PlanningFailure="signed-out"|"unavailable"|"invalid-response"|"offline"|"aborted"|"not-found";
export type DeferLoadReply={dueOn:string|null;evaluationDate:string;
  loads:{day:string;own:number;shared:number}[];restoreGeneration:string};
export type SomedayTaskRow={taskId:string;title:string;projectId:string|null;areaId:string;
  areaKind:"private"|"shared";dueOn:string|null};
export type SomedayReply={tasks:SomedayTaskRow[];hasMore:boolean;restoreGeneration:string};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const base="/api/target-staging/task-temporal/planning";
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const exact=(x:Record<string,unknown>,keys:string[])=>Object.keys(x).sort().join(",")===keys.slice().sort().join(",");
const safe=(r:Response)=>!r.redirected&&r.headers.get("cache-control")?.toLowerCase().includes("no-store")===true&&
  r.headers.get("content-type")?.toLowerCase().includes("application/json")===true;
const status=(s:number):PlanningFailure=>s===401||s===403?"signed-out":s===404?"not-found":"unavailable";
async function get(query:string,signal?:AbortSignal,fetchImpl:typeof fetch=targetAppFetch):
  Promise<{ok:true;body:unknown}|{ok:false;reason:PlanningFailure}>{
  if(signal?.aborted)return {ok:false,reason:"aborted"};
  let response:Response;
  try{response=await fetchImpl(base+"?"+query,{method:"GET",credentials:"same-origin",cache:"no-store",
    redirect:"error",headers:{accept:"application/json"},signal});}
  catch{return {ok:false,reason:signal?.aborted?"aborted":"offline"};}
  if(signal?.aborted)return {ok:false,reason:"aborted"};
  if(response.status!==200)return {ok:false,reason:status(response.status)};
  if(!safe(response))return {ok:false,reason:"invalid-response"};
  try{return {ok:true,body:await response.json()};}catch{return {ok:false,reason:"invalid-response"};}
}
export async function fetchDeferLoad(
  p:{taskId:string;date:string;signal?:AbortSignal},fetchImpl:typeof fetch=targetAppFetch,
):Promise<{ok:true;load:DeferLoadReply}|{ok:false;reason:PlanningFailure}>{
  if(!p.taskId||!validWhenDay(p.date))return {ok:false,reason:"invalid-response"};
  const r=await get(new URLSearchParams({kind:"defer-load",taskId:p.taskId,date:p.date}).toString(),p.signal,fetchImpl);
  if(r.ok===false)return {ok:false,reason:r.reason};
  const b=r.body;
  if(!obj(b)||!exact(b,["dueOn","evaluationDate","loads","restoreGeneration"])||
    !(b.dueOn===null||validWhenDay(b.dueOn))||b.evaluationDate!==p.date||
    typeof b.restoreGeneration!=="string"||!uuid.test(b.restoreGeneration)||!Array.isArray(b.loads)||
    b.loads.length>120)return {ok:false,reason:"invalid-response"};
  const loads:DeferLoadReply["loads"]=[];
  for(const raw of b.loads){
    if(!obj(raw)||!exact(raw,["day","own","shared"])||!validWhenDay(raw.day)||
      !Number.isSafeInteger(raw.own)||!Number.isSafeInteger(raw.shared)||
      (raw.own as number)<0||(raw.shared as number)<0)return {ok:false,reason:"invalid-response"};
    loads.push({day:raw.day,own:raw.own as number,shared:raw.shared as number});
  }
  return {ok:true,load:{dueOn:b.dueOn as string|null,evaluationDate:p.date,loads,restoreGeneration:b.restoreGeneration}};
}
export async function fetchSomedayTasks(
  signal?:AbortSignal,fetchImpl:typeof fetch=targetAppFetch,
):Promise<{ok:true;reply:SomedayReply}|{ok:false;reason:PlanningFailure}>{
  const r=await get("kind=someday",signal,fetchImpl);
  if(r.ok===false)return {ok:false,reason:r.reason};
  const b=r.body;
  if(!obj(b)||!exact(b,["tasks","hasMore","restoreGeneration"])||typeof b.hasMore!=="boolean"||
    typeof b.restoreGeneration!=="string"||!uuid.test(b.restoreGeneration)||
    !Array.isArray(b.tasks)||b.tasks.length>100)return {ok:false,reason:"invalid-response"};
  const tasks:SomedayTaskRow[]=[];
  for(const raw of b.tasks){
    if(!obj(raw)||!exact(raw,["taskId","title","projectId","areaId","areaKind","dueOn"])||
      typeof raw.taskId!=="string"||!raw.taskId||typeof raw.title!=="string"||!raw.title||
      typeof raw.areaId!=="string"||!raw.areaId||(raw.areaKind!=="private"&&raw.areaKind!=="shared")||
      !(raw.projectId===null||typeof raw.projectId==="string")||
      !(raw.dueOn===null||validWhenDay(raw.dueOn)))return {ok:false,reason:"invalid-response"};
    tasks.push(raw as unknown as SomedayTaskRow);
  }
  return {ok:true,reply:{tasks,hasMore:b.hasMore,restoreGeneration:b.restoreGeneration}};
}
