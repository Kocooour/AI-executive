/** R3-slice UI-04a: isolated, INACTIVE actor-private whenOn CAS transport.
 * No component imports this transport yet. Server is the only authority for
 * actor, assignment, Area ACL, private epoch, restore and atomic writes. */
import {targetAppFetch} from "./target-app-fetch";
import {validStatusTaskId} from "./target-staging-my-plan-status-client";

export type MyPlanWhenFailure="signed-out"|"stale"|"unavailable"|
  "invalid-response"|"invalid-request"|"offline"|"aborted"|"unchanged";
export type MyPlanWhenCommand={
  commandId:string;taskId:string;whenOn:string|null;
  expectedRevision:string;expectedPrivateEpoch:number;
  expectedPlanRevision:number|null;writeAreaId:string;
  restoreGeneration:string;
  /** v28 Someday: only with whenOn=null. Absent for a day or "no When". */
  someday?:true;
};
export type MyPlanWhenPreparation=
  |{ok:true;command:MyPlanWhenCommand;previousWhenOn:string|null;previousSomeday:boolean}
  |{ok:false;reason:MyPlanWhenFailure};
export type MyPlanWhenReceipt=
  |{kind:"committed"|"not-recorded"}
  |{kind:"unknown";reason:MyPlanWhenFailure};
export type MyPlanWhenDispatch=
  |{kind:"committed";command:MyPlanWhenCommand}
  |{kind:"uncertain";command:MyPlanWhenCommand}
  |{kind:"rejected";reason:MyPlanWhenFailure};

const url="/api/target-staging/task-temporal/personal-when/command";
const receiptUrl=url+"/receipt";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const revision=/^[a-f0-9]{64}$/;
const area=/^[A-Za-z0-9_.:@-]{1,120}$/;
const fields=["commandId","taskId","whenOn","expectedRevision",
  "expectedPrivateEpoch","expectedPlanRevision","writeAreaId","restoreGeneration"];
const previewFields=fields.filter(key=>key!=="commandId"&&key!=="taskId");
const object=(x:unknown):x is Record<string,unknown>=>
  x!==null&&typeof x==="object"&&!Array.isArray(x);
const exact=(x:Record<string,unknown>,keys:readonly string[]):boolean=>
  Object.keys(x).sort().join("|")===keys.slice().sort().join("|");
const epoch=(x:unknown):x is number=>
  typeof x==="number"&&Number.isSafeInteger(x)&&x>=0;
const optionalEpoch=(x:unknown):x is number|null=>
  x===null||epoch(x);

/** Same Gregorian date-only domain as the staging personal-when writer. */
export function validMyPlanWhenDate(x:unknown):x is string|null{
  if(x===null)return true;
  if(typeof x!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(x))return false;
  const y=Number(x.slice(0,4)),m=Number(x.slice(5,7)),d=Number(x.slice(8));
  if(y<1||m<1||m>12||d<1)return false;
  const leap=y%4===0&&(y%100!==0||y%400===0);
  return d<=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31][m-1];
}

/** A locally chosen calendar date, NOT 24h added to a timestamp.
 * The caller passes the page's already authorized local evaluation date. */
export function myPlanWhenTarget(
  evaluationDate:string,choice:"today"|"tomorrow",
):string|null{
  if(!validMyPlanWhenDate(evaluationDate)||evaluationDate===null||
    !["today","tomorrow"].includes(choice))return null;
  if(choice==="today")return evaluationDate;
  const day=new Date(evaluationDate+"T12:00:00.000Z");
  day.setUTCDate(day.getUTCDate()+1);
  const next=day.toISOString().slice(0,10);
  return validMyPlanWhenDate(next)?next:null;
}

export function validMyPlanWhenCommand(x:unknown):x is MyPlanWhenCommand{
  if(!object(x)||!(exact(x,fields)||
    (exact(x,[...fields,"someday"])&&x.someday===true&&x.whenOn===null)))return false;
  return typeof x.commandId==="string"&&uuid.test(x.commandId)&&
    validStatusTaskId(x.taskId)&&validMyPlanWhenDate(x.whenOn)&&
    typeof x.expectedRevision==="string"&&revision.test(x.expectedRevision)&&
    epoch(x.expectedPrivateEpoch)&&
    optionalEpoch(x.expectedPlanRevision)&&
    typeof x.writeAreaId==="string"&&area.test(x.writeAreaId)&&
    typeof x.restoreGeneration==="string"&&uuid.test(x.restoreGeneration);
}

const safeResponse=(r:Response):boolean=>
  !r.redirected&&
  r.headers.get("cache-control")?.toLowerCase().includes("no-store")===true&&
  r.headers.get("content-type")?.toLowerCase().includes("application/json")===true;
const failure=(status:number):MyPlanWhenFailure=>
  status===401||status===403?"signed-out":
  status===409?"stale":status===400?"invalid-request":"unavailable";
const readOptions=(signal?:AbortSignal):RequestInit=>({
  method:"GET",credentials:"same-origin",cache:"no-store",
  redirect:"error",headers:{accept:"application/json"},signal,
});
const writeOptions=(command:MyPlanWhenCommand,method:"PATCH"|"POST",
  signal?:AbortSignal):RequestInit=>({
  method,credentials:"same-origin",cache:"no-store",redirect:"error",
  headers:{accept:"application/json","content-type":"application/json",
    "x-lumi-target-protocol":"1"},
  body:JSON.stringify(command),signal,
});

/** A NEW actor-authorized, same-snapshot preview for each intentional change.
 * This is a stale-page safeguard, not an authorization token. */
export async function prepareMyPlanWhen(params:{
  taskId:string;areaId:string;whenOn:string|null;
  /** v28: set Someday (requires whenOn=null). */
  someday?:boolean;
  commandId?:string;signal?:AbortSignal;
  /** Explicit date UI only: deadline the user saw when selecting/confirming. */
  expectedDueOn?:string|null;
},fetchImpl:typeof fetch=targetAppFetch):Promise<MyPlanWhenPreparation>{
  if(!validStatusTaskId(params.taskId)||typeof params.areaId!=="string"||
    !area.test(params.areaId)||!validMyPlanWhenDate(params.whenOn)||
    (params.expectedDueOn!==undefined&&!validMyPlanWhenDate(params.expectedDueOn))||
    (params.commandId!==undefined&&!uuid.test(params.commandId)))
    return {ok:false,reason:"invalid-request"};
  if(params.signal?.aborted)return {ok:false,reason:"aborted"};
  let response:Response;
  try{
    response=await fetchImpl(url+"?"+new URLSearchParams({
      taskId:params.taskId,
    }),readOptions(params.signal));
  }catch{return {ok:false,reason:params.signal?.aborted?"aborted":"offline"};}
  if(params.signal?.aborted)return {ok:false,reason:"aborted"};
  if(response.status!==200)return {ok:false,reason:failure(response.status)};
  if(!safeResponse(response))return {ok:false,reason:"invalid-response"};
  try{
    const data:unknown=await response.json();
    if(params.signal?.aborted)return {ok:false,reason:"aborted"};
    // `someday` is absent from a pre-v28 server: that means "not Someday".
    if(!object(data)||!(exact(data,previewFields)||exact(data,[...previewFields,"someday"]))||
      typeof data.expectedRevision!=="string"||
      !revision.test(data.expectedRevision)||
      !epoch(data.expectedPrivateEpoch)||
      !optionalEpoch(data.expectedPlanRevision)||
      !validMyPlanWhenDate(data.whenOn)||
      (data.someday!==undefined&&typeof data.someday!=="boolean")||(data.someday===true&&data.whenOn!==null)||
      typeof data.writeAreaId!=="string"||
      !area.test(data.writeAreaId)||
      data.writeAreaId!==params.areaId||
      typeof data.restoreGeneration!=="string"||
      !uuid.test(data.restoreGeneration))
      return {ok:false,reason:"invalid-response"};
    const wantSomeday=params.someday===true;
    if(wantSomeday&&params.whenOn!==null)return {ok:false,reason:"invalid-request"};
    const currentSomeday=data.someday===true;
    if(wantSomeday?currentSomeday:data.whenOn===params.whenOn&&!currentSomeday)
      return {ok:false,reason:"unchanged"};
    if(params.expectedDueOn!==undefined&&params.whenOn!==null){
      // The authorized When preflight returns the deadline with the SAME CAS.
      // No deadline-write flag, second read or new mutation field is required.
      // Fail closed on missing/malformed witness; CAS catches later changes.
      const observed=response.headers.get("x-lumi-task-due-on");
      const due=observed==="none"?null:observed;
      if(observed===null||!validMyPlanWhenDate(due))
        return {ok:false,reason:"invalid-response"};
      if(due!==params.expectedDueOn)return {ok:false,reason:"stale"};
    }
    const command:MyPlanWhenCommand={
      commandId:params.commandId??crypto.randomUUID(),
      taskId:params.taskId,whenOn:params.whenOn,
      expectedRevision:data.expectedRevision,
      expectedPrivateEpoch:data.expectedPrivateEpoch,
      expectedPlanRevision:data.expectedPlanRevision,
      writeAreaId:data.writeAreaId,
      restoreGeneration:data.restoreGeneration,
      ...(wantSomeday?{someday:true as const}:{}),
    };
    return validMyPlanWhenCommand(command)
      ?{ok:true,command,previousWhenOn:data.whenOn,previousSomeday:currentSomeday}
      :{ok:false,reason:"invalid-response"};
  }catch{return {ok:false,reason:params.signal?.aborted?"aborted":"invalid-response"};}
}

export type MyPlanWhenState={whenOn:string|null;someday:boolean;dueOn:string|null};
/** #532: read-only, actor-authorized current personal When state of ONE task (same preflight GET as
 * `prepareMyPlanWhen`, no new route): its own When day, Someday and the deadline witness header. Used
 * where a list DTO carries no When/deadline (project detail tasks) before the When popover opens or a
 * completion records `previousWhenOn`. Rendering it is never an ACL grant; every write re-checks. */
export async function readMyPlanWhenState(params:{taskId:string;areaId:string;signal?:AbortSignal},
  fetchImpl:typeof fetch=targetAppFetch):Promise<{ok:true;state:MyPlanWhenState}|{ok:false;reason:MyPlanWhenFailure}>{
  if(!validStatusTaskId(params.taskId)||typeof params.areaId!=="string"||!area.test(params.areaId))
    return {ok:false,reason:"invalid-request"};
  if(params.signal?.aborted)return {ok:false,reason:"aborted"};
  let response:Response;
  try{
    response=await fetchImpl(url+"?"+new URLSearchParams({taskId:params.taskId}),readOptions(params.signal));
  }catch{return {ok:false,reason:params.signal?.aborted?"aborted":"offline"};}
  if(params.signal?.aborted)return {ok:false,reason:"aborted"};
  if(response.status!==200)return {ok:false,reason:failure(response.status)};
  if(!safeResponse(response))return {ok:false,reason:"invalid-response"};
  try{
    const data:unknown=await response.json();
    if(params.signal?.aborted)return {ok:false,reason:"aborted"};
    const observed=response.headers.get("x-lumi-task-due-on");
    const due=observed==="none"?null:observed;
    if(!object(data)||!(exact(data,previewFields)||exact(data,[...previewFields,"someday"]))||
      !validMyPlanWhenDate(data.whenOn)||
      (data.someday!==undefined&&typeof data.someday!=="boolean")||(data.someday===true&&data.whenOn!==null)||
      data.writeAreaId!==params.areaId||observed===null||!validMyPlanWhenDate(due))
      return {ok:false,reason:"invalid-response"};
    return {ok:true,state:{whenOn:data.whenOn,someday:data.someday===true,dueOn:due}};
  }catch{return {ok:false,reason:params.signal?.aborted?"aborted":"invalid-response"};}
}

/** The POST is read-only. The *same original eight-field command* is necessary
 * to check a possibly committed PATCH. 'not_recorded' is NEVER a rollback proof. */
export async function checkMyPlanWhenReceipt(
  command:MyPlanWhenCommand,fetchImpl:typeof fetch=targetAppFetch,
  signal?:AbortSignal,
):Promise<MyPlanWhenReceipt>{
  if(!validMyPlanWhenCommand(command))
    return {kind:"unknown",reason:"invalid-request"};
  if(signal?.aborted)return {kind:"unknown",reason:"aborted"};
  let response:Response;
  try{response=await fetchImpl(receiptUrl,writeOptions(command,"POST",signal));}
  catch{return {kind:"unknown",reason:signal?.aborted?"aborted":"offline"};}
  if(signal?.aborted)return {kind:"unknown",reason:"aborted"};
  if(response.status!==200)return {kind:"unknown",reason:failure(response.status)};
  if(!safeResponse(response))return {kind:"unknown",reason:"invalid-response"};
  try{
    const body:unknown=await response.json();
    if(signal?.aborted)return {kind:"unknown",reason:"aborted"};
    if(!object(body)||!exact(body,["status"]))
      return {kind:"unknown",reason:"invalid-response"};
    if(body.status==="committed")return {kind:"committed"};
    if(body.status==="not_recorded")return {kind:"not-recorded"};
    return {kind:"unknown",reason:"invalid-response"};
  }catch{return {kind:"unknown",reason:signal?.aborted?"aborted":"invalid-response"};}
}

/** Exactly ONE PATCH attempt. Ambiguous post-write results (including late
 * auth denial) may have committed, so only an original receipt can confirm. */
export async function dispatchMyPlanWhen(
  command:MyPlanWhenCommand,fetchImpl:typeof fetch=targetAppFetch,
  signal?:AbortSignal,
):Promise<MyPlanWhenDispatch>{
  if(!validMyPlanWhenCommand(command))
    return {kind:"rejected",reason:"invalid-request"};
  if(signal?.aborted)return {kind:"rejected",reason:"aborted"};
  let response:Response|undefined;
  try{response=await fetchImpl(url,writeOptions(command,"PATCH",signal));}
  catch{/* Outcome unknown even if the network dropped after COMMIT. */}
  if(signal?.aborted)return {kind:"uncertain",command};
  if(response){
    // Server's 400/409 are definitive pre-commit refusals; unlike a late 401.
    if(response.status===400||response.status===409)
      return {kind:"rejected",reason:failure(response.status)};
    if(response.status===200&&safeResponse(response)){
      try{
        const body:unknown=await response.json();
        if(signal?.aborted)return {kind:"uncertain",command};
        if(object(body)&&(exact(body,["ok"])||
          exact(body,["ok","replayed"]))&&body.ok===true&&
          (!("replayed" in body)||body.replayed===true))
          return {kind:"committed",command};
      }catch{/* A malformed success can still follow an actual commit. */}
    }
  }
  const receipt=await checkMyPlanWhenReceipt(command,fetchImpl,signal);
  return receipt.kind==="committed"
    ?{kind:"committed",command}:{kind:"uncertain",command};
}

/** No retry loop. UI must hold ambiguous command volatile and show an
 * explicit receipt-only recovery action before any further mutation/Undo. */
export async function changeMyPlanWhen(
  params:{taskId:string;areaId:string;whenOn:string|null;
    commandId?:string;signal?:AbortSignal},
  fetchImpl:typeof fetch=targetAppFetch,
):Promise<MyPlanWhenDispatch>{
  const prepared=await prepareMyPlanWhen(params,fetchImpl);
  if(prepared.ok===false)return {kind:"rejected",reason:prepared.reason};
  return dispatchMyPlanWhen(prepared.command,fetchImpl,params.signal);
}
