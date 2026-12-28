/**
 * #582 part C, default-off: the owner's memory in Settings.
 *   GET    statements, waiting proposals and whether proposals are on
 *   POST   confirm / reject a proposal, edit / forget a statement, forget everything, switch proposals
 * The owner only. A write answers with a fresh list. Statements never reach a log or the audit.
 */
import {HttpInputError,enforceRateLimit,readJsonBody,requireTargetSameOrigin}
  from "../../../../lib/http-security";
import {recordSecurityEvent} from "../../../../lib/security-audit";
import {logStagingFailure} from "../../../../lib/target-staging-failure-log";
import {
  resolveStagingHttpIdentity,stagingAnchorRefusal,stagingUnauthenticatedRefusal,
  admitStagingIdentity,stagingIdentityRefusal,verifyStagingIdentityBeforeRelease,
} from "../../../../lib/target-staging-http-identity";
import {calendarTasksHttpConfig,calendarTasksNotOwner} from "../../../../lib/target-staging-calendar-tasks-http";
import {targetProtocolRefusal} from "../../../../lib/target-staging-write-contract";
import {refusal} from "../../../../lib/owner-memory-commands";
import {refreshMemoryExport} from "../../../../lib/owner-memory-export";
import {
  confirmProposal,dropExpiredProposals,editStatement,forgetEverything,forgetStatement,listMemory,listProposals,
  ownerMemoryEnabled,ownerMemoryProposalsAllowed,ownerMemoryProposalsEnabled,rejectProposal,switchProposals,
} from "../../../../lib/owner-memory";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"cache-control":"no-store"};
const refuse=(status:number,error:string)=>Response.json({error},{status,headers});
const enabled=()=>ownerMemoryEnabled()&&process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED==="true";
const page=(exported:boolean)=>({
  statements:listMemory().reverse(),proposals:listProposals().reverse(),
  proposing:ownerMemoryProposalsAllowed()?ownerMemoryProposalsEnabled():null,
  // false = the separate viewer still shows the earlier state.
  exported,
});

// `recordedAt` is what the owner was looking at: after a restore the same number may be another statement.
type Command={action:"confirm"|"reject"|"forget";number:number;recordedAt:number}|{action:"edit";number:number;recordedAt:number;text:string}|
  {action:"forget_all"}|{action:"proposals";on:boolean};
const integer=(value:unknown):value is number=>typeof value==="number"&&Number.isSafeInteger(value)&&value>0;
function parse(body:unknown):Command|null{
  if(!body||typeof body!=="object"||Array.isArray(body))return null;
  const {action,number,recordedAt,text,on}=body as Record<string,unknown>;
  const keys=Object.keys(body).sort().join(",");
  if((action==="confirm"||action==="reject"||action==="forget")&&keys==="action,number,recordedAt"&&integer(number)&&integer(recordedAt))
    return {action,number,recordedAt};
  if(action==="edit"&&keys==="action,number,recordedAt,text"&&integer(number)&&integer(recordedAt)&&typeof text==="string")
    return {action,number,recordedAt,text:text.normalize("NFC").replace(/\s+/g," ").trim()};
  if(action==="forget_all"&&keys==="action")return {action};
  if(action==="proposals"&&keys==="action,on"&&typeof on==="boolean")return {action,on};
  return null;
}
/** The audit code, or a refusal the owner can read. */
function run(command:Command):{code:string}|{refused:string}{
  if("number" in command){
    const shown=command.action==="confirm"||command.action==="reject"?listProposals():listMemory();
    if(!shown.some(({number,recordedAt})=>number===command.number&&recordedAt===command.recordedAt))return {refused:"changed"};
  }
  switch(command.action){
    case "confirm":{
      const {outcome}=confirmProposal(command.number);
      return outcome==="full"?{refused:"full"}:outcome==="not_found"?{refused:"changed"}:{code:outcome};
    }
    case "reject":return rejectProposal(command.number)?{code:"rejected"}:{refused:"changed"};
    case "forget":return forgetStatement(command.number)?{code:"forgotten"}:{refused:"changed"};
    case "edit":{
      const refused=refusal(command.text);
      if(refused)return {refused:refused.code};
      const {outcome}=editStatement(command.number,command.recordedAt,command.text);
      return outcome==="changed"?{code:"edited"}:{refused:outcome==="stale"?"changed":outcome};
    }
    case "forget_all":forgetEverything();return {code:"forgotten_all"};
    case "proposals":switchProposals(command.on);return {code:command.on?"proposals_on":"proposals_off"};
  }
}

async function handle(request:Request,write:boolean):Promise<Response>{
  if(!enabled())return refuse(404,"Not found");
  const anchor=stagingAnchorRefusal(request,true);
  if(anchor)return anchor;
  const identity=resolveStagingHttpIdentity(request);
  if(!identity)return stagingUnauthenticatedRefusal(request);
  const store=calendarTasksHttpConfig();
  if(!store)return refuse(503,"Staging unavailable");
  try{
    if(write)requireTargetSameOrigin(request);
    const refused=admitStagingIdentity(request,identity,store)??calendarTasksNotOwner(identity,store);
    if(refused)return refused;
    if(new URL(request.url).search!=="")return refuse(400,"Invalid request");
    const protocol=write?targetProtocolRefusal(request):null;
    if(protocol)return protocol;
    const limited=enforceRateLimit(request,"target-staging-memory-"+(write?"write":"read"),write?60:120,600000);
    if(limited)return Response.json({error:"Too many requests"},{
      status:429,headers:{...headers,"retry-after":String(limited.retryAfter)}});
    const command=write?parse(await readJsonBody<unknown>(request,4*1024,{strictUtf8:true})):null;
    if(write&&!command)return refuse(400,"Invalid request");
    // Everything below is synchronous: access cannot change between this check and the answer.
    const live=verifyStagingIdentityBeforeRelease(request,identity,store);
    if(live!=="ok")return stagingIdentityRefusal(live);
    if(!enabled())return refuse(404,"Not found");
    dropExpiredProposals();
    if(command){
      const result=run(command);
      if("refused" in result)return Response.json({error:result.refused,...page(refreshMemoryExport())},{status:409,headers});
      recordSecurityEvent(request,"target.assistant.memory","allowed",{code:result.code});
    }
    return Response.json(page(refreshMemoryExport()),{headers});
  }catch(error){
    if(error instanceof HttpInputError)return refuse(error.status,"Invalid request");
    logStagingFailure("target-staging/memory","route_exception",error);
    return refuse(503,"Staging unavailable");
  }
}
export async function GET(request:Request):Promise<Response>{return handle(request,false);}
export async function POST(request:Request):Promise<Response>{return handle(request,true);}
