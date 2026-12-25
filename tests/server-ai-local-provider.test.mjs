import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {completeLocalOnly,completeServerAI,localCalendarHint,LOCAL_AI_UNAVAILABLE} from "../lib/server-ai-provider.ts";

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
const chat=(content,status=200,finish_reason="stop")=>new Response(JSON.stringify({choices:[{finish_reason,message:{role:"assistant",content}}]}),
  {status,headers:{"content-type":"application/json"}});

test("calendar hint lists 14 Czech weekdays from today in Prague",()=>{
  const hint=localCalendarHint(new Date("2026-12-17T23:30:00Z"));
  assert.match(hint,/^Dnes je pátek 2026-12-18\./,"23:30 UTC is already Friday in Prague");
  assert.match(hint,/úterý 2026-12-22/);
  assert.equal(hint.split(";").length,14);
});

test("calendar hint gives explicit year ranges for day-and-month dates",()=>{
  const hint=localCalendarHint(new Date("2026-12-17T12:00:00Z"));
  assert.match(hint,/Dny v týdnu a relativní data .* najdi v tomto kalendáři a datum z něj zkopíruj i s rokem\./);
  assert.doesNotMatch(hint,/Data počítej jen podle|už letos byl/);
  assert.match(hint,/zadaný jen dnem a měsícem: od 17\. 12\. do 31\. 12\. je v roce 2026, od 1\. 1\. do 16\. 12\. v roce 2027\. Datum s uvedeným rokem ponech\.$/);
  assert.match(localCalendarHint(new Date("2026-03-01T12:00:00Z")),/od 1\. 3\. do 31\. 12\. je v roce 2026, od 1\. 1\. do 28\. 2\. v roce 2027\./,"previous day across month end");
  assert.match(localCalendarHint(new Date("2027-03-01T12:00:00Z")),/od 1\. 3\. do 31\. 12\. je v roce 2027, od 1\. 1\. do 29\. 2\. v roce 2028\./,"next year is a leap year");
  assert.match(localCalendarHint(new Date("2028-03-01T12:00:00Z")),/od 1\. 1\. do 28\. 2\. v roce 2029\./,"no 29 February in a common year");
  assert.match(localCalendarHint(new Date("2028-02-29T12:00:00Z")),/od 29\. 2\. do 31\. 12\. je v roce 2028, od 1\. 1\. do 28\. 2\. v roce 2029\./,"today is 29 February");
  assert.match(localCalendarHint(new Date("2026-12-31T23:30:00Z")),/^Dnes je pátek 2027-01-01\..*zadaný jen dnem a měsícem: je v roce 2027\. Datum/,"Prague date, 1 January has a single range");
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
    assert.equal(body.temperature,0,"same greedy profile as the accepted eval");
    assert.equal(calls[0].options.headers.authorization,undefined,"no cloud key leaks to the local server");
  });
});

test("legacy local dispatch keeps #554 deterministic user-request date hint",async()=>{
  await withEnv({AI_PROVIDER:"local",LOCAL_AI_BASE_URL:"http://local.test/v1"},async()=>{
    let sent;
    globalThis.fetch=async(_,init)=>{sent=JSON.parse(init.body);return chat("Ahoj");};
    const prompt="Úkoly: Pozítří koupit mléko\nUser request: Co mám dnes?";
    assert.equal((await completeServerAI(prompt)).message,"Ahoj");
    assert.equal(sent.messages[1].content,prompt);
    const system=sent.messages[0].content;
    const today=system.match(/Dnes je (\S+ \d{4}-\d{2}-\d{2})\./)?.[1];
    assert.ok(today);
    assert.ok(system.includes("„dnes“ = "+today));
    assert.doesNotMatch(system,/„pozítří“\s*=/i);
  });
});

test("AI_PROVIDER=local never falls back to OpenAI or Hermes",async()=>{
  await withEnv({AI_PROVIDER:"local",LOCAL_AI_BASE_URL:"http://local.test/v1",OPENAI_API_KEY:"k",
    HERMES_AI_ENABLED:"true",HERMES_BRIDGE_TOKEN:"t"},async()=>{
    const urls=[];
    globalThis.fetch=async(url)=>{urls.push(String(url));return chat("",503);};
    assert.deepEqual(await completeServerAI("x"),{message:LOCAL_AI_UNAVAILABLE,provider:"local"});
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
    assert.equal((await completeServerAI("x")).message,LOCAL_AI_UNAVAILABLE);
  });
});

test("truncated or unfinished thinking is never shown as the answer",async()=>{
  await withEnv({AI_PROVIDER:"local",LOCAL_AI_BASE_URL:"http://local.test/v1"},async()=>{
    globalThis.fetch=async()=>chat("Odpověď začíná a",200,"length");
    assert.equal((await completeServerAI("x")).message,LOCAL_AI_UNAVAILABLE);
    globalThis.fetch=async()=>chat("<think>\nrozpracovaná úvaha bez konce");
    assert.equal((await completeServerAI("x")).message,LOCAL_AI_UNAVAILABLE);
    globalThis.fetch=async()=>chat("text</think>zbytek");
    assert.equal((await completeServerAI("x")).message,LOCAL_AI_UNAVAILABLE);
    globalThis.fetch=async()=>chat("<think>úvaha</think>\n\nFinální odpověď.");
    assert.equal((await completeServerAI("x")).message,"Finální odpověď.");
  });
});

test("provider value is trimmed; unknown values fail closed before any request",async()=>{
  await withEnv({AI_PROVIDER:" Local ",LOCAL_AI_BASE_URL:"http://local.test/v1",OPENAI_API_KEY:"k",
    HERMES_AI_ENABLED:"true",HERMES_BRIDGE_TOKEN:"t"},async()=>{
    const urls=[];
    globalThis.fetch=async(url)=>{urls.push(String(url));return chat("Ahoj");};
    assert.equal((await completeServerAI("x")).message,"Ahoj");
    assert.deepEqual(urls,["http://local.test/v1/chat/completions"]);
  });
  for(const value of ["lokal","local-model","openai,local"]){
    await withEnv({AI_PROVIDER:value,LOCAL_AI_BASE_URL:"http://local.test/v1",OPENAI_API_KEY:"k",
      HERMES_AI_ENABLED:"true",HERMES_BRIDGE_TOKEN:"t"},async()=>{
      let calls=0;
      globalThis.fetch=async()=>{calls++;return chat("x");};
      await assert.rejects(completeServerAI("x"),/AI provider configuration is invalid/);
      assert.equal(calls,0,value);
    });
  }
});

function listen(handler){
  return new Promise((resolve)=>{const srv=http.createServer(handler);srv.listen(0,"127.0.0.1",()=>resolve(srv));});
}

test("a redirect from the local endpoint is not followed (real HTTP)",async()=>{
  let elsewhere=0;
  const other=await listen((req,res)=>{elsewhere++;res.end("{}");});
  const local=await listen((req,res)=>{
    res.writeHead(307,{location:`http://127.0.0.1:${other.address().port}/v1/chat/completions`});res.end();
  });
  try{
    await withEnv({AI_PROVIDER:"local",LOCAL_AI_BASE_URL:`http://127.0.0.1:${local.address().port}/v1`},async()=>{
      assert.equal((await completeServerAI("soukromý kontext")).message,LOCAL_AI_UNAVAILABLE);
    });
    assert.equal(elsewhere,0,"the private prompt must not reach the redirect target");
  }finally{local.close();other.close();}
});

test("local failures log only a fixed code, never response text or the URL",async()=>{
  const CANARY="CANARY-7f3a";
  const cases=[
    {name:"invalid JSON",env:{LOCAL_AI_BASE_URL:"http://local.test/v1"},
      fetch:async()=>new Response(`Private prompt: ${CANARY}`,{status:200}),code:"invalid_json"},
    {name:"invalid URL",env:{LOCAL_AI_BASE_URL:`not-a-url-with-${CANARY}`},fetch:null,code:"request_failed"},
    {name:"HTTP status",env:{LOCAL_AI_BASE_URL:"http://local.test/v1"},
      fetch:async()=>new Response(CANARY,{status:503}),code:"http_503"},
  ];
  for(const c of cases){
    await withEnv({AI_PROVIDER:"local",OPENAI_API_KEY:"k",HERMES_AI_ENABLED:"true",HERMES_BRIDGE_TOKEN:"t",...c.env},async()=>{
      const urls=[];
      const realFetch=globalThis.fetch;
      globalThis.fetch=async(url,options)=>{urls.push(String(url));return c.fetch?c.fetch(url,options):realFetch(url,options);};
      const logged=[];
      const oldError=console.error;
      console.error=(...args)=>logged.push(args);
      let result;
      try{ result=await completeServerAI(`secret ${CANARY}`); }finally{ console.error=oldError; }
      assert.deepEqual(result,{message:LOCAL_AI_UNAVAILABLE,provider:"local"},c.name);
      assert.deepEqual(logged,[["Local AI request failed",c.code]],c.name);
      assert.ok(!JSON.stringify(logged).includes(CANARY),c.name);
      assert.ok(urls.every(u=>!/openai|hermes/i.test(u)),`${c.name}: no cloud request`);
      assert.ok(urls.length<=1,c.name);
    });
  }
});

test("target chat requires explicit local configuration and never makes a cloud request",async()=>{
  for(const env of [{},{AI_PROVIDER:"hermes"},{AI_PROVIDER:"openai"},{AI_PROVIDER:""},{AI_PROVIDER:"typo"},{AI_PROVIDER:"local",LOCAL_AI_BASE_URL:""}]){
    await withEnv({OPENAI_API_KEY:"key",HERMES_AI_ENABLED:"true",HERMES_BRIDGE_TOKEN:"token",
      LOCAL_AI_BASE_URL:"http://local.test/v1",...env},async()=>{
      let calls=0;
      globalThis.fetch=async()=>{calls++;return chat("unexpected");};
      assert.deepEqual(await completeLocalOnly([{role:"user",content:"private"}]),{ok:false,code:"private_model_unavailable"});
      assert.equal(calls,0);
    });
  }
});
test("target chat sends only to local endpoint, strips thinking and bounds UTF-8 output",async()=>{
  await withEnv({AI_PROVIDER:"local",LOCAL_AI_BASE_URL:"http://local.test/v1",OPENAI_API_KEY:"never"},async()=>{
    const messages=[{role:"system",content:"private data"},{role:"user",content:"Co mám dnes?"}];
    let calls=0;
    globalThis.fetch=async(url,options)=>{
      calls++;
      assert.equal(url,"http://local.test/v1/chat/completions");
      assert.equal(options.redirect,"error");
      assert.equal(options.headers.authorization,undefined);
      assert.deepEqual(JSON.parse(options.body).messages,messages);
      return chat("<think>private reasoning</think>"+"🙂".repeat(3000));
    };
    const result=await completeLocalOnly(messages);
    assert.equal(result.ok,true);
    assert.ok(Buffer.byteLength(result.message)<=8192);
    assert.ok(result.message.endsWith("[…]"));
    assert.ok(!result.message.includes("private reasoning"));
    assert.equal(calls,1);
  });
});
test("target chat writes spending without the minus of the data",async()=>{
  await withEnv({AI_PROVIDER:"local",LOCAL_AI_BASE_URL:"http://local.test/v1"},async()=>{
    globalThis.fetch=async()=>chat("Utratil jsi -1 500 Kč. Zůstatek je -200 Kč.");
    assert.deepEqual(await completeLocalOnly([{role:"user",content:"Kolik jsem utratil?"}]),
      {ok:true,message:"Utratil jsi 1 500 Kč. Zůstatek je -200 Kč."});
  });
});
test("target local failure exposes and logs only fixed codes",async()=>{
  await withEnv({AI_PROVIDER:"local",LOCAL_AI_BASE_URL:"http://local.test/v1"},async()=>{
    const logged=[],oldError=console.error;
    console.error=(...args)=>logged.push(args);
    try{
      globalThis.fetch=async()=>new Response("SECRET-CANARY",{status:200});
      assert.deepEqual(await completeLocalOnly([{role:"user",content:"SECRET-CANARY"}]),{ok:false,code:"model_unavailable"});
      assert.deepEqual(logged,[["Target local AI request failed","invalid_json"]]);
    }finally{console.error=oldError;}
  });
});
test("target local chat answer shows dates in the Czech form",async()=>{
  await withEnv({AI_PROVIDER:"local",LOCAL_AI_BASE_URL:"http://local.test/v1"},async()=>{
    globalThis.fetch=async()=>chat("Za týden ve středu bude datum 2026-12-30.");
    assert.deepEqual(await completeLocalOnly([{role:"user",content:"Jaké datum bude za týden ve středu?"}]),
      {ok:true,message:"Za týden ve středu bude datum 30. 12. 2026."});
  });
});
