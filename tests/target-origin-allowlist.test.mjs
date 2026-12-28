import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { HttpInputError, requireTargetSameOrigin } from "../lib/http-security.ts";

const previous=process.env.AI_EXECUTIVE_ALLOWED_ORIGINS;
after(()=>{
  if(previous===undefined)delete process.env.AI_EXECUTIVE_ALLOWED_ORIGINS;
  else process.env.AI_EXECUTIVE_ALLOWED_ORIGINS=previous;
});

const internal="http://127.0.0.1:3000/api/target-staging/tasks";
const publicOrigin="https://lumi.example.ts.net";
const req=(origin,site)=>new Request(internal,{method:"POST",headers:{
  ...(origin===undefined?{}:{origin}),
  ...(site===undefined?{}:{"sec-fetch-site":site}),
}});
const allowed=(request)=>assert.doesNotThrow(()=>requireTargetSameOrigin(request));
const denied=(request)=>assert.throws(()=>requireTargetSameOrigin(request),
  error=>error instanceof HttpInputError&&error.status===403);

test("target writes allow exact internal and configured HTTPS origins",()=>{
  process.env.AI_EXECUTIVE_ALLOWED_ORIGINS="https://other.example, "+publicOrigin;
  allowed(req("http://127.0.0.1:3000","same-origin"));
  allowed(req(publicOrigin,"same-origin"));
  allowed(req(publicOrigin)); // non-browser clients may omit Sec-Fetch-Site
});

test("target writes reject missing, opaque, malformed and non-canonical origins",()=>{
  process.env.AI_EXECUTIVE_ALLOWED_ORIGINS=publicOrigin+",null,*";
  for(const origin of [undefined,"null","*","https://user@lumi.example.ts.net",
    publicOrigin+"/path",publicOrigin+"/","ftp://lumi.example.ts.net",
    "https://lumi.example.ts.net:443"]){
    denied(req(origin,"same-origin"));
  }
});

test("target writes require exact scheme, port, hostname and no prefix matches",()=>{
  process.env.AI_EXECUTIVE_ALLOWED_ORIGINS=publicOrigin;
  for(const origin of ["http://lumi.example.ts.net",
    "https://lumi.example.ts.net:8443",
    "https://lumi.example.ts.net.evil.invalid",
    "https://lumi.example.ts.ne",
    "https://unlisted.invalid"]){
    denied(req(origin,"same-origin"));
  }
});

test("target writes reject cross-site and same-site fetch metadata even if allowlisted",()=>{
  process.env.AI_EXECUTIVE_ALLOWED_ORIGINS=publicOrigin;
  for(const site of ["cross-site","same-site","none","", "SAME-ORIGIN"]){
    denied(req(publicOrigin,site));
  }
  allowed(req(publicOrigin,"same-origin"));
});

const root=path.dirname(fileURLToPath(import.meta.url));
const sourceRoot=path.resolve(root,"..");
const targetRoutes=path.join(sourceRoot,"app/api/target-staging");
const libs=path.join(sourceRoot,"lib");
function* files(dir){
  for(const entry of readdirSync(dir,{withFileTypes:true})){
    const full=path.join(dir,entry.name);
    if(entry.isDirectory())yield* files(full);
    else if(entry.isFile()&&full.endsWith(".ts"))yield full;
  }
}
test("all target write routes use the shared target Origin guard (direct or delegated)",()=>{
  let direct=0,delegated=0;
  const strict=/headers\.get\(["']origin["']\)\s*!==\s*new URL\(request\.url\)\.origin/;
  for(const file of [...files(targetRoutes),
    ...readdirSync(libs).filter(n=>n.endsWith("-http.ts")).map(n=>path.join(libs,n))]){
    const source=readFileSync(file,"utf8");
    assert.doesNotMatch(source,strict,"obsolete strict equality in "+file);
    if(!file.startsWith(targetRoutes+path.sep)||!file.endsWith("route.ts"))continue;
    if(!/export async function (?:POST|PATCH|PUT|DELETE)\b/.test(source))continue;
    if(source.includes("requireTargetSameOrigin(request)")){direct++;continue;}
    // C-3b's five write methods delegate to one audited HTTP shell with
    // mandatory requireTargetSameOrigin before parsing or child dispatch.
    if(source.includes('target-inbox-c3b-http')){
      assert.match(source,/return postC3b\(request,"(?:accept|undo|receipt|consent|cancel)"\);/,
        "unguarded C-3b write route "+file);
      delegated++;
      continue;
    }
    assert.match(source,/from ["'][^"']*target-private-(?:task|structure)-create-http["']/,
      "unguarded write route "+file);
    assert.match(source,/return postPrivate(?:Task|Project|ProjectTask)[A-Za-z]*\(request\);/,
      "unguarded write route "+file);
    delegated++;
  }
  // Keep the guard inventory explicit; a new writer must be classified and protected.
  // C-3a adds authenticated Inbox triage, receipt and irreversible
  // cancellation POST routes. The audit must classify each new writer.
  for(const route of ["inbox/triage/route.ts","inbox/receipt/route.ts",
    "inbox/cancel/route.ts"]){
    assert.match(readFileSync(path.join(targetRoutes,route),"utf8"),
      /requireTargetSameOrigin\(request\)/);
  }
  // E-2 adds the authenticated push test and read-only device-status POSTs.
  for(const route of ["notifications/test/route.ts","notifications/device-status/route.ts"])
    assert.match(readFileSync(path.join(targetRoutes,route),"utf8"),/requireTargetSameOrigin\(request\)/);
  // #529 adds the project-status command route (same-origin guard, direct).
  // #549 adds the read-only target assistant route (same-origin guard, direct).
  // #573 adds the calendar task command route (same-origin guard, direct).
  // #582 adds the owner memory command route (same-origin guard, direct).
  assert.equal(direct,35);
  assert.equal(delegated,17);
  assert.match(readFileSync(path.join(libs,"target-inbox-c3b-http.ts"),"utf8"),
    /requireTargetSameOrigin\(request\)/,
    "shared C-3b delegated shell must preserve strict Origin guard");
  for(const file of ["target-private-task-create-http.ts","target-private-structure-create-http.ts"]){
    assert.match(readFileSync(path.join(libs,file),"utf8"),/requireTargetSameOrigin\(request\)/);
  }
});
