/** #549: read-only target chat. The client never chooses an actor or a data scope. */
import path from "node:path";
import {createHmac} from "node:crypto";
import {enforceRateLimit,HttpInputError,readJsonBody,requireTargetSameOrigin} from "../../../../lib/http-security";
import {recordSecurityEvent} from "../../../../lib/security-audit";
import {
  resolveStagingHttpIdentity,stagingAnchorRefusal,stagingUnauthenticatedRefusal,
  stagingChildSessionConfig,admitStagingIdentity,stagingIdentityRefusal,
  verifyStagingIdentityBeforeRelease,type StagingHttpIdentity,
} from "../../../../lib/target-staging-http-identity";
import {
  readStagingMyPlanTwoDayInChild,readStagingMyPlanDayInChild,
  readStagingAttentionInChild,readStagingGlobalProjectPageInChild,
} from "../../../../lib/target-staging-read-process";
import {buildTargetAssistantContext,assistantAreaKey,assistantSnapshotMatches} from "../../../../lib/target-assistant-context";
import {completeLocalOnly,completeLocalOnlyWithTools,privateLocalModelConfigured,type LocalAIMessage} from "../../../../lib/server-ai-provider";
import {targetAssistantSystemPrompt} from "../../../../lib/target-assistant-prompt";
import {dropExpiredProposals,listMemory,MEMORY_RULE,ownerMemoryEnabled,ownerMemoryEpoch,withMemory as addMemory} from "../../../../lib/owner-memory";
import {changesMemory,handleMemoryCommand,withoutStoredClaim} from "../../../../lib/owner-memory-commands";
import {EXPORT_DELAYED,refreshMemoryExport} from "../../../../lib/owner-memory-export";
import {findStatement,offerStatement} from "../../../../lib/owner-memory-proposals";
import {readTargetAssistantWitnessLive,type TargetAssistantLiveWitness} from "../../../../lib/target-staging-durable-session";
import {targetAuthGeneration} from "../../../../lib/target-staging-session-generation";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"cache-control":"no-store"};
const enabled=()=>[
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED",
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_ASSISTANT_ENABLED",
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_MY_PLAN_DAY_ENABLED",
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_MY_PLAN_SLICE_ENABLED",
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_ATTENTION_ENABLED",
  "AI_EXECUTIVE_TARGET_STAGING_HTTP_GLOBAL_PROJECTS_ENABLED",
].every(flag=>process.env[flag]==="true");
const answer=(status:number,error:string)=>Response.json({error},{status,headers});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const actor=/^[A-Za-z0-9_.:@-]{1,120}$/;

function parseMessages(body:unknown):LocalAIMessage[]{
  if(!body||typeof body!=="object"||Array.isArray(body)||
    Object.keys(body).join(",")!=="messages")throw new HttpInputError("Invalid request");
  const messages=(body as {messages:unknown}).messages;
  if(!Array.isArray(messages)||messages.length<1||messages.length>10)
    throw new HttpInputError("Invalid request");
  const validated:LocalAIMessage[]=messages.map((m:unknown)=>{
    if(!m||typeof m!=="object"||Array.isArray(m)||Object.keys(m).sort().join(",")!=="content,role")
      throw new HttpInputError("Invalid request");
    const {role,content}=m as {role:unknown;content:unknown};
    if((role!=="user"&&role!=="assistant")||typeof content!=="string"||
      !content.trim()||content.length>2000)throw new HttpInputError("Invalid request");
    return {role,content};
  });
  if(validated[validated.length-1].role!=="user")throw new HttpInputError("Invalid request");
  return validated;
}
const addDays=(date:string,n:number)=>new Date(Date.parse(date+"T00:00:00Z")+n*86400000).toISOString().slice(0,10);

type Live=Extract<TargetAssistantLiveWitness,{ok:true}>;
type Store={stagingDirectory:string;expectedRestoreGeneration:string};
const witnessShape=/^[A-Za-z0-9_-]{43}$/;
const generationHeader="x-lumi-assistant-generation";
const contextHeader="x-lumi-assistant-context";
/** The transcript up to this reply must not be sent back: it may hold a forgotten statement. */
const restartHeader="x-lumi-assistant-restart";
const localDate=(now:Date)=>new Intl.DateTimeFormat("en-CA",{
  timeZone:"Europe/Prague",year:"numeric",month:"2-digit",day:"2-digit",
}).format(now);
function readLive(request:Request,identity:StagingHttpIdentity,store:Store,ownerUserId:string):Live|Response{
  // Recheck owner-cookie expiry/configuration too, not just the DB subject.
  const resolved=resolveStagingHttpIdentity(request);
  if(!resolved||resolved.kind!==identity.kind||
    (resolved.kind==="session"&&identity.kind==="session"&&resolved.tokenHash!==identity.tokenHash))
    return answer(401,"Authentication required");
  const result=readTargetAssistantWitnessLive(store,identity.kind==="owner"
    ?{ownerUserId}:{tokenHash:identity.tokenHash});
  if(result.ok===false)return stagingIdentityRefusal(result.reason==="invalid"?result.code:"unavailable");
  const expected=request.headers.get(generationHeader);
  if(!expected||!witnessShape.test(expected)||expected!==targetAuthGeneration(request,identity,result.authEpoch))
    return answer(401,"Authentication required");
  return result;
}
function contextWitness(request:Request,store:Store,live:Live,date:string):string{
  // Only an opaque MAC leaves the server. It cannot grant access or select data.
  return createHmac("sha256",process.env.AI_EXECUTIVE_SESSION_SECRET||"")
    .update(JSON.stringify(["lumi:assistant-context:v1",request.headers.get(generationHeader),
      store.expectedRestoreGeneration,date,live.actorUserId,live.authEpoch,
      assistantAreaKey(live.myPlanAreas),assistantAreaKey(live.globalAreas),
      live.privateEpoch,live.attentionEpoch,live.notificationEpoch,
      ...(ownerMemoryEnabled()?[ownerMemoryEpoch()]:[])])).digest("base64url");
}

// Content-free verification for a retained transcript, after a runtime ACL
// tick and before showing a completed answer under the browser's current cookie.
export async function GET(request:Request):Promise<Response>{
  if(!enabled())return answer(404,"Not found");
  const anchor=stagingAnchorRefusal(request,true);if(anchor)return anchor;
  const identity=resolveStagingHttpIdentity(request);
  if(!identity)return stagingUnauthenticatedRefusal(request);
  const stagingDirectory=process.env.AI_EXECUTIVE_TARGET_STAGING_DIRECTORY;
  const expectedRestoreGeneration=process.env.AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION;
  const ownerUserId=process.env.AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID;
  if(!stagingDirectory||!path.isAbsolute(stagingDirectory)||!expectedRestoreGeneration||
    !uuid.test(expectedRestoreGeneration)||!ownerUserId||!actor.test(ownerUserId))
    return answer(503,"Staging unavailable");
  const store={stagingDirectory,expectedRestoreGeneration};
  const admitted=admitStagingIdentity(request,identity,store);if(admitted)return admitted;
  try{
    if(request.url.includes("?")||
      (request.headers.has("sec-fetch-site")&&request.headers.get("sec-fetch-site")!=="same-origin"))
      return answer(403,"Invalid request");
    if(request.headers.has("origin"))requireTargetSameOrigin(request);
    const limited=enforceRateLimit(request,"target-staging-assistant-witness",120,3600000);
    if(limited)return answer(429,"Too many requests");
    const live=readLive(request,identity,store,ownerUserId);
    if(live instanceof Response)return live;
    const token=request.headers.get(contextHeader);
    if(!token||!witnessShape.test(token)||token!==contextWitness(request,store,live,localDate(new Date())))
      return answer(409,"read_stale_reload");
    if(!enabled()||process.env.AI_EXECUTIVE_TARGET_STAGING_DIRECTORY!==stagingDirectory||
      process.env.AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION!==expectedRestoreGeneration||
      process.env.AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID!==ownerUserId)return answer(503,"Staging unavailable");
    return new Response(null,{status:204,headers});
  }catch(error){return error instanceof HttpInputError?answer(error.status,"Invalid request"):
    answer(503,"Staging unavailable");}
}

export async function POST(request:Request):Promise<Response>{
  if(!enabled())return answer(404,"Not found");
  const anchor=stagingAnchorRefusal(request,true);
  if(anchor)return anchor;
  const identity=resolveStagingHttpIdentity(request);
  if(!identity)return stagingUnauthenticatedRefusal(request);
  const stagingDirectory=process.env.AI_EXECUTIVE_TARGET_STAGING_DIRECTORY;
  const expectedRestoreGeneration=process.env.AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION;
  const ownerUserId=process.env.AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID;
  if(!stagingDirectory||!path.isAbsolute(stagingDirectory)||!expectedRestoreGeneration||
    !uuid.test(expectedRestoreGeneration)||!ownerUserId||!actor.test(ownerUserId))
    return answer(503,"Staging unavailable");
  const store={stagingDirectory,expectedRestoreGeneration};
  const admitted=admitStagingIdentity(request,identity,store);
  if(admitted)return admitted;
  const audit=(outcome:"allowed"|"rejected"|"failed",code:string)=>
    recordSecurityEvent(request,"target.assistant.request",outcome,{code});
  const unchanged=()=>enabled()&&
    process.env.AI_EXECUTIVE_TARGET_STAGING_DIRECTORY===stagingDirectory&&
    process.env.AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION===expectedRestoreGeneration&&
    process.env.AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID===ownerUserId;
  try{
    requireTargetSameOrigin(request);
    if(request.url.includes("?"))throw new HttpInputError("Invalid request");
    const limited=enforceRateLimit(request,"target-staging-assistant",30,3600000);
    if(limited){audit("rejected","rate_limit");return Response.json({error:"Too many requests"},{
      status:429,headers:{...headers,"retry-after":String(limited.retryAfter)}});}
    const messages=parseMessages(await readJsonBody(request,16*1024,{strictUtf8:true}));
    const live=readLive(request,identity,store,ownerUserId);
    if(live instanceof Response)return live;
    if(!unchanged())return answer(503,"Staging unavailable");
    const now=new Date(),today=localDate(now);
    const witness=contextWitness(request,store,live,today);
    const previous=request.headers.get(contextHeader);
    // Without a server-issued, still-current context witness only one fresh
    // user question is permitted, never replay of assistant history.
    if(previous!==null?(!witnessShape.test(previous)||previous!==witness):messages.length!==1){
      audit("rejected","context_stale");return answer(409,"read_stale_reload");
    }
    if(!privateLocalModelConfigured()){
      audit("rejected","private_model_unavailable");
      return answer(503,"private_model_unavailable");
    }
    // The memory belongs to the instance owner. No other member may read or change it.
    const withMemory=ownerMemoryEnabled()&&live.actorUserId===ownerUserId;
    if(withMemory&&unchanged()){
      dropExpiredProposals();
      const command=handleMemoryCommand(messages[messages.length-1].content);
      if(command){
        recordSecurityEvent(request,"target.assistant.memory","allowed",{code:command.code});
        const shown=refreshMemoryExport()||!changesMemory(command.code);
        return Response.json({message:shown?command.message:command.message+"\n"+EXPORT_DELAYED},{headers:{...headers,[restartHeader]:"1",
          [contextHeader]:contextWitness(request,store,live,today)}});
      }
    }
    const config={...store,ownerUserId,...stagingChildSessionConfig(identity)};
    // The shared read runner has only two slots. Admit one assistant read
    // at a time so interactive views can take the other slot and existing
    // FIFO waiters are not crowded out by this single background context.
    // Stop on refusal/abort; no remaining work is enqueued. The combined
    // snapshot release barrier below still fences every independently read DTO.
    const signal=request.signal;
    const mayRead=()=>!signal.aborted&&unchanged();
    const slice=mayRead()?await readStagingMyPlanTwoDayInChild(
      config,"all",today,addDays(today,1),60,{today:0,tomorrow:0,undated:0},signal):null;
    const upcoming=slice&&mayRead()?await readStagingMyPlanDayInChild(
      config,"all","upcoming",today,addDays(today,14),60,0,signal):null;
    const attention=upcoming&&mayRead()?await readStagingAttentionInChild(
      config,"all","active",now.getTime(),5,0,signal):null;
    const projects=attention&&mayRead()?await readStagingGlobalProjectPageInChild(
      config,"all",30,0,signal):null;
    if(!slice||!upcoming||!attention||!projects){
      const live=verifyStagingIdentityBeforeRelease(request,identity,store);
      if(live!=="ok")return stagingIdentityRefusal(live);
      audit("failed","context_unavailable");
      return answer(503,"Staging unavailable");
    }
    // Each child supplies its full actor/Area/epoch witness. Compare ALL of
    // them against one pinned live snapshot, not four separate transactions.
    // The initial witness also fences the entire read phase against changes.
    const planPages=[slice.today,slice.tomorrow,slice.undated,upcoming];
    function release():Response|null{
      if(!unchanged())return answer(503,"Staging unavailable");
      const current=readLive(request,identity,store,ownerUserId);
      if(current instanceof Response)return current;
      if(contextWitness(request,store,current,localDate(new Date()))!==witness||
        !assistantSnapshotMatches(current,planPages,attention!,projects!))
        return answer(409,"read_stale_reload");
      return null;
    }
    const context=buildTargetAssistantContext({
      today:slice.today.tasks,tomorrow:slice.tomorrow.tasks,undated:slice.undated.tasks,
      upcoming:upcoming.tasks,attention:attention.items,projects:projects.projects,
      truncated:[slice.today,slice.tomorrow,slice.undated,upcoming,attention,projects].some(p=>p.hasMore),
    });
    // Connectors read the instance owner's external accounts. No other member may reach them.
    const withTools=process.env.AI_EXECUTIVE_TOOL_GATEWAY==="1"&&live.actorUserId===ownerUserId;
    // Only the validated final user question resolves dates, never context data or replayed history.
    const system:LocalAIMessage={role:"system",
      content:targetAssistantSystemPrompt(messages[messages.length-1].content,context,now,withTools)};
    if(request.signal.aborted)return answer(503,"model_unavailable");
    const before=release();
    if(before){audit("rejected","context_stale");return before;}
    const known=withMemory?listMemory():[];
    // The same question without tools, and with the owner's memory while it is on.
    const plainMessages=():LocalAIMessage[]=>addMemory<LocalAIMessage>([{role:"system",
      content:targetAssistantSystemPrompt(messages[messages.length-1].content,context,now,false)+(withMemory?MEMORY_RULE:"")},...messages],known);
    const result=withTools
      ?await completeLocalOnlyWithTools([system,...messages],request,{personal:known.length?plainMessages():undefined})
      :await completeLocalOnly(plainMessages(),request.signal);
    // A question answered from a connector is not something the owner says about themselves.
    const found=withMemory&&result.ok&&!result.toolCalls?.length?
      await findStatement(messages[messages.length-1].content,request.signal):null;
    const after=release();
    // The receipt of a finished action is never withheld: a 409 would make the caller ask, and so act, again.
    if(after&&!(result.ok&&result.acted)){audit("rejected","context_stale");return after;}
    if(result.ok===false){audit("failed",result.code);return answer(503,result.code);}
    const offer=request.signal.aborted?null:offerStatement(found);
    if(offer)recordSecurityEvent(request,"target.assistant.memory","allowed",{code:"proposed"});
    audit("allowed","completed");
    // Apart from the message: the browser shows it but never sends it back to the model.
    return Response.json({message:withMemory&&!result.acted&&!result.toolCalls?.length?withoutStoredClaim(result.message):result.message,...(offer?{notice:offer}:{})},{headers:{...headers,[contextHeader]:witness}});
  }catch(error){
    const status=error instanceof HttpInputError?error.status:503;
    audit(status<500?"rejected":"failed",status<500?"invalid_request":"internal_error");
    return answer(status,status<500?"Invalid request":"Staging unavailable");
  }
}
