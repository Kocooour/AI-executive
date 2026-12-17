import test from "node:test";
import assert from "node:assert/strict";
import {completeServerAI,localCalendarHint} from "../lib/server-ai-provider.ts";

const KEYS=["AI_PROVIDER","LOCAL_AI_BASE_URL","LOCAL_AI_MODEL","OPENAI_API_KEY","HERMES_AI_ENABLED","HERMES_BRIDGE_TOKEN"];
async function withEnv(env,handler){
  const old=Object.fromEntries(KEYS.map(k=>[k,process.env[k]]));
  const oldFetch=globalThis.fetch;
  try{
    for(const k of KEYS) delete process.env[k];
    Object.assign(process.env,env);
    return await handler();
  }finally{
    globalThis.fetch=oldFetch;
    for(const k of KEYS){ if(old[k]===undefined) delete process.env[k]; else process.env[k]=old[k]; }
  }
}
const chat=(content,status=200)=>new Response(JSON.stringify({choices:[{message:{role:"assistant",content}}]}),
  {status,headers:{"content-type":"application/json"}});

test("calendar hint lists 14 Czech weekdays from today in Prague",()=>{
  const hint=localCalendarHint(new Date("2026-12-17T23:30:00Z"));
  assert.match(hint,/^Dnes je pátek 2026-12-18\./,"23:30 UTC is already Friday in Prague");
  assert.match(hint,/úterý 2026-12-22/);
  assert.equal(hint.split(";").length,14);
});

test("AI_PROVIDER=local calls the local endpoint with default_model and strips think blocks",async()=>{
  await withEnv({AI_PROVIDER:"local",LOCAL_AI_BASE_URL:"http://local.test/v1/",OPENAI_API_KEY:"must-not-be-used"},async()=>{
    const calls=[];
    globalThis.fetch=async(url,options)=>{calls.push({url,options});return chat("<think>\n</think>\n\nAhoj");};
    const result=await completeServerAI("Ahoj?");
    assert.deepEqual(result,{message:"Ahoj",provider:"local"});
    assert.equal(calls.length,1);
    assert.equal(calls[0].url,"http://local.test/v1/chat/completions");
    const body=JSON.parse(calls[0].options.body);
    assert.equal(body.model,"default_model");
    assert.equal(body.messages[1].content,"Ahoj?");
    assert.match(body.messages[0].content,/Kalendář dalších dnů/);
    assert.deepEqual(body.chat_template_kwargs,{enable_thinking:false});
    assert.equal(calls[0].options.headers.authorization,undefined,"no cloud key leaks to the local server");
  });
});

test("AI_PROVIDER=local never falls back to OpenAI or Hermes",async()=>{
  await withEnv({AI_PROVIDER:"local",LOCAL_AI_BASE_URL:"http://local.test/v1",OPENAI_API_KEY:"k",
    HERMES_AI_ENABLED:"true",HERMES_BRIDGE_TOKEN:"t"},async()=>{
    const urls=[];
    globalThis.fetch=async(url)=>{urls.push(String(url));return chat("",503);};
    await assert.rejects(completeServerAI("x"),/Local model returned 503/);
    assert.deepEqual(urls,["http://local.test/v1/chat/completions"]);
  });
  await withEnv({AI_PROVIDER:"local",OPENAI_API_KEY:"k"},async()=>{
    globalThis.fetch=async()=>{throw new Error("no network expected");};
    assert.equal(await completeServerAI("x"),null,"unconfigured local model = no AI, not OpenAI");
  });
});

test("empty local answer is an error, not a silent success",async()=>{
  await withEnv({AI_PROVIDER:"local",LOCAL_AI_BASE_URL:"http://local.test/v1"},async()=>{
    globalThis.fetch=async()=>chat("<think>only thinking</think>");
    await assert.rejects(completeServerAI("x"),/empty response/);
  });
});
