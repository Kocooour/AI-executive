/** #582: browser client of the owner's memory. Strict parsing; nothing is kept in browser storage. */
import {targetAppFetch} from "./target-app-fetch";

export type MemoryItem={number:number;text:string;recordedAt:number};
/** `proposing`: null = this server offers no proposals. `exported`: false = the separate viewer is behind. */
export type MemoryPage={statements:MemoryItem[];proposals:MemoryItem[];proposing:boolean|null;exported:boolean};
export type MemoryCommand=
  {action:"confirm"|"reject"|"forget";number:number;recordedAt:number}|
  {action:"edit";number:number;recordedAt:number;text:string}|{action:"forget_all"}|{action:"proposals";on:boolean};
const REFUSALS=["changed","full","duplicate","secret","other_person","too_long","invalid"] as const;
export type MemoryRefusal=typeof REFUSALS[number];
export type MemoryFailure="disabled"|"unauthorized"|"limited"|"unavailable";
export type MemoryResult={ok:true;page:MemoryPage;refused?:MemoryRefusal}|{ok:false;reason:MemoryFailure};

const URL="/api/target-staging/memory";
export const TARGET_MEMORY_TIMEOUT_MS=20_000;
const record=(v:unknown):Record<string,unknown>|null=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;
function items(v:unknown):MemoryItem[]|null{
  if(!Array.isArray(v)||v.length>1000)return null;
  const good=v.every(entry=>{
    const x=record(entry);
    return x&&Number.isSafeInteger(x.number)&&Number(x.number)>0&&Number.isSafeInteger(x.recordedAt)&&typeof x.text==="string";
  });
  return good?v as MemoryItem[]:null;
}
export function parseMemoryPage(v:unknown):MemoryPage|null{
  const x=record(v);
  if(!x)return null;
  const {proposing,exported}=x,statements=items(x.statements),proposals=items(x.proposals);
  if(!statements||!proposals||typeof exported!=="boolean"||(proposing!==null&&typeof proposing!=="boolean"))return null;
  return {statements,proposals,proposing:proposing as boolean|null,exported};
}

async function call(init:RequestInit,signal?:AbortSignal):Promise<MemoryResult>{
  try{
    const timeout=AbortSignal.timeout(TARGET_MEMORY_TIMEOUT_MS);
    const response=await targetAppFetch(URL,{...init,cache:"no-store",credentials:"same-origin",redirect:"error",
      signal:signal?AbortSignal.any([signal,timeout]):timeout});
    if(response.status===404)return {ok:false,reason:"disabled"};
    if(response.status===401||response.status===403)return {ok:false,reason:"unauthorized"};
    if(response.status===429)return {ok:false,reason:"limited"};
    if(response.status!==200&&response.status!==409)return {ok:false,reason:"unavailable"};
    const body:unknown=await response.json(),page=parseMemoryPage(body);
    if(!page)return {ok:false,reason:"unavailable"};
    if(response.status===200)return {ok:true,page};
    const refused=REFUSALS.find(code=>code===record(body)?.error);
    return refused?{ok:true,page,refused}:{ok:false,reason:"unavailable"};
  }catch{return {ok:false,reason:"unavailable"};}
}
export const readMemory=(signal?:AbortSignal)=>call({method:"GET",headers:{accept:"application/json"}},signal);
export const changeMemory=(command:MemoryCommand)=>call({method:"POST",
  headers:{"content-type":"application/json",accept:"application/json","x-lumi-target-protocol":"1"},body:JSON.stringify(command)});
