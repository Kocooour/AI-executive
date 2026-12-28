/** #582 part C: the owner's memory in Settings and its Markdown copy, over the real route and stores. */
import assert from "node:assert/strict";
import fs,{existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from "node:fs";
import {syncBuiltinESMExports} from "node:module";
import os from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {after,beforeEach,test} from "node:test";

const HTTP="AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED",MEMORY="AI_EXECUTIVE_TARGET_STAGING_HTTP_MEMORY_ENABLED",
  PROPOSALS="AI_EXECUTIVE_TARGET_STAGING_HTTP_MEMORY_PROPOSALS_ENABLED",EXPORT="AI_EXECUTIVE_TARGET_STAGING_HTTP_MEMORY_EXPORT_ENABLED",
  DIRECTORY="AI_EXECUTIVE_OWNER_MEMORY_EXPORT_DIR";
const vars=["NODE_ENV","AI_EXECUTIVE_DATA_DIR","AI_EXECUTIVE_AUTH_ENABLED","AI_EXECUTIVE_PASSWORD_HASH","AI_EXECUTIVE_SESSION_SECRET",
  HTTP,MEMORY,PROPOSALS,EXPORT,DIRECTORY,"AI_EXECUTIVE_TARGET_STAGING_DIRECTORY",
  "AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION","AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID"];
const previous=Object.fromEntries(vars.map(name=>[name,process.env[name]]));
const root=mkdtempSync(path.join(os.tmpdir(),"lumi-memory-page-")),legacy=path.join(root,"legacy"),out=path.join(root,"export");
mkdirSync(legacy);
Object.assign(process.env,{NODE_ENV:"production",AI_EXECUTIVE_DATA_DIR:legacy,AI_EXECUTIVE_AUTH_ENABLED:"true",
  AI_EXECUTIVE_PASSWORD_HASH:"scrypt:"+Buffer.alloc(16,1).toString("base64url")+":"+Buffer.alloc(64,2).toString("base64url"),
  AI_EXECUTIVE_SESSION_SECRET:"synthetic-memory-page-session-secret-longer-than-32"});
const {bootstrapIsolatedTargetStore}=await import("../lib/target-store-bootstrap.ts");
const durable=await import("../lib/target-staging-durable-session.ts");
const {createSessionToken,sessionCookieName}=await import("./support/owner-session-test-cookie.mjs");
const {getDatabase}=await import("../lib/server-store.ts");
const memory=await import("../lib/owner-memory.ts");
const viewer=await import("../lib/owner-memory-export.ts");
const {parseMemoryPage}=await import("../lib/target-memory-client.ts");
const route=await import("../app/api/target-staging/memory/route.ts");

const stage=bootstrapIsolatedTargetStore({stagingDirectory:path.join(root,"stage"),ownerUserId:"alice"});
const target=new DatabaseSync(stage.databasePath);
target.exec(`PRAGMA foreign_keys=ON;INSERT INTO identities(id) VALUES('bob');
  INSERT INTO workspaces(id,kind,owner_user_id) VALUES('bob-ws','personal','bob');
  INSERT INTO areas(id,title,kind,workspace_id,owner_user_id,system_key) VALUES('bob-area','B','private','bob-ws','bob','unassigned')`);
Object.assign(process.env,{AI_EXECUTIVE_TARGET_STAGING_DIRECTORY:stage.directory,
  AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION:stage.restoreGeneration,AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID:"alice"});
after(()=>{
  target.close();
  for(const [name,value] of Object.entries(previous)){if(value===undefined)delete process.env[name];else process.env[name]=value;}
  rmSync(root,{recursive:true,force:true});
});
beforeEach(()=>{
  memory.forgetEverything();
  getDatabase().prepare("DELETE FROM metadata WHERE key IN ('ownerMemoryProposalDay','ownerMemoryRejected','ownerMemoryProposalsOff')").run();
  for(const name of [HTTP,MEMORY,PROPOSALS,EXPORT])process.env[name]="true";
  process.env[DIRECTORY]=out;rmSync(out,{recursive:true,force:true});
});

const owner=()=>sessionCookieName+"="+createSessionToken();
const bob=()=>{const session=durable.issueDurableTargetStagingSession({stagingDirectory:stage.directory,
  expectedRestoreGeneration:stage.restoreGeneration},"bob",900);assert.equal(session.ok,true);
  return durable.TARGET_STAGING_SESSION_COOKIE+"="+session.sessionToken;};
const url="http://localhost:3001/api/target-staging/memory";
let ip=0;const from=()=>"10.8.0."+(++ip);
const get=(cookie=owner(),query="")=>route.GET(new Request(url+query,{headers:{cookie,"x-forwarded-for":from()}}));
const post=(body,{cookie=owner(),...extra}={})=>route.POST(new Request(url,{method:"POST",headers:{cookie,"content-type":"application/json",
  "x-forwarded-for":from(),origin:"http://localhost:3001","x-lumi-target-protocol":"1",...extra},body:JSON.stringify(body)}));
const send=async body=>{const response=await post(body),page=await response.json();
  assert.equal(response.headers.get("cache-control"),"no-store");assert.ok(parseMemoryPage(page));return {status:response.status,...page};};
const texts=page=>page.statements.map(({text})=>text);
const add=text=>memory.rememberStatement(text).statement;
const files=()=>readdirSync(path.join(out,"pamet"),{recursive:true}).filter(name=>/\./.test(name)).map(String).sort();
const everything=()=>files().map(name=>readFileSync(path.join(out,"pamet",name),"utf8")).join("\n");

test("the owner sees, corrects and forgets; the old text is gone from the database files and the viewer",async()=>{
  const {number,recordedAt}=add("KANAREKSTARY zpívá");add("ráno piju čaj");
  const epoch=memory.ownerMemoryEpoch();
  const first=await (await get()).json();
  assert.deepEqual(texts(first),["ráno piju čaj","KANAREKSTARY zpívá"]);assert.equal(first.proposing,true);assert.equal(first.exported,true);
  assert.match(everything(),/KANAREKSTARY/);
  const edited=await send({action:"edit",number,recordedAt,text:"  kanárek  už nezpívá "});
  assert.equal(edited.status,200);assert.deepEqual(texts(edited),["ráno piju čaj","kanárek už nezpívá"]);
  assert.equal(memory.ownerMemoryEpoch(),epoch+1,"conversations that saw the old wording end");
  for(const name of readdirSync(legacy).filter(file=>file.startsWith("store.sqlite")))
    assert.equal(readFileSync(path.join(legacy,name)).includes("KANAREKSTARY"),false,name);
  assert.doesNotMatch(everything(),/KANAREKSTARY/);assert.match(everything(),/kanárek už nezpívá/);
  // Another window still shows the first wording: neither its correction nor its Forget applies.
  for(const stale of [{action:"edit",number,recordedAt,text:"jinak"},{action:"forget",number,recordedAt}]){
    const refused=await send(stale);assert.equal(refused.status,409);assert.equal(refused.error,"changed");assert.equal(refused.statements.length,2);}
  const current=edited.statements.find(item=>item.number===number);
  assert.deepEqual(texts(await send({action:"forget",number,recordedAt:current.recordedAt})),["ráno piju čaj"]);
  assert.doesNotMatch(everything(),/nezpívá/);assert.equal(files().includes(`zaznamy/${number}.md`),false);
});

test("a correction obeys the same rules as a new statement",async()=>{
  const {number,recordedAt}=add("ráno piju čaj");add("kotel je v komoře");
  for(const [text,error] of [["Kotel je v komoře.","duplicate"],["heslo je tajné","secret"],["manželka pije kávu","other_person"],
    ["ž".repeat(301),"too_long"],["  ","invalid"],["a\u202Eb","invalid"],["a\ud800b","invalid"]]){
    const refused=await send({action:"edit",number,recordedAt,text});
    assert.equal(refused.status,409);assert.equal(refused.error,error);}
  for(let i=0;memory.rememberStatement(`položka ${i} `+"ž".repeat(200)).outcome!=="full";i++);
  assert.equal((await send({action:"edit",number,recordedAt,text:"č".repeat(300)})).error,"full");
  assert.equal(memory.listMemory().find(item=>item.number===number).text,"ráno piju čaj");
});

test("proposals are answered here too, can be switched off, and forgetting everything takes them along",async()=>{
  const plan=memory.proposeStatement("chodím v úterý plavat"),tea=memory.proposeStatement("ráno piju čaj");
  assert.deepEqual((await (await get()).json()).proposals.map(item=>item.number),[tea.number,plan.number]);
  assert.doesNotMatch(everything(),/plavat|čaj/,"the viewer shows confirmed statements only");
  assert.deepEqual(texts(await send({action:"confirm",number:plan.number,recordedAt:plan.recordedAt})),["chodím v úterý plavat"]);
  assert.equal((await send({action:"confirm",number:plan.number,recordedAt:plan.recordedAt})).error,"changed");
  assert.deepEqual((await send({action:"reject",number:tea.number,recordedAt:tea.recordedAt})).proposals,[]);
  assert.equal(memory.proposeStatement("ráno piju čaj"),null);
  assert.equal((await send({action:"proposals",on:false})).proposing,false);assert.equal(memory.ownerMemoryProposalsEnabled(),false);
  assert.equal((await send({action:"proposals",on:true})).proposing,true);
  // A correction to the words of a waiting proposal must not lead to two identical statements.
  const book=memory.proposeStatement("večer čtu knihy"),[swim]=memory.listMemory();
  await send({action:"edit",number:swim.number,recordedAt:swim.recordedAt,text:"Večer čtu knihy."});
  const merged=await send({action:"confirm",number:book.number,recordedAt:book.recordedAt});
  assert.deepEqual([texts(merged),merged.proposals],[["Večer čtu knihy."],[]]);
  const {number}=memory.listMemory()[0],empty=await send({action:"forget_all"});
  assert.deepEqual([empty.statements,empty.proposals],[[],[]]);assert.deepEqual(files(),["README.md","metadata.json"]);
  assert.ok(add("nová věta").number>number,"numbers are never used again");
  delete process.env[PROPOSALS];assert.equal((await (await get()).json()).proposing,null);
});

test("nobody else, no other site and no malformed request; everything is 404 while off",async()=>{
  const {number,recordedAt}=add("ráno piju čaj"),forget={action:"forget",number,recordedAt};
  for(const response of [await get(bob()),await post(forget,{cookie:bob()}),await post({action:"forget_all"},{cookie:bob()})]){
    assert.equal(response.status,403);assert.deepEqual(await response.json(),{error:"Forbidden"});}
  assert.equal((await get("")).status,401);assert.equal((await post(forget,{cookie:""})).status,401);
  assert.equal((await post(forget,{cookie:bob(),origin:"https://evil.example"})).status,403);
  assert.equal((await post(forget,{origin:"https://evil.example"})).status,403);
  assert.notEqual((await post(forget,{"x-lumi-target-protocol":"0"})).status,200);
  assert.equal((await get(owner(),"?q=1")).status,400);
  for(const body of [null,[],{},{action:"forget",number},{...forget,extra:1},{...forget,number:"1"},{...forget,number:0},
    {action:"forget_all",number},{action:"proposals",on:1},{action:"edit",number,recordedAt},{action:"add",text:"x"}])
    assert.equal((await post(body)).status,400,JSON.stringify(body));
  for(const name of [HTTP,MEMORY]){
    process.env[name]="false";assert.equal((await get()).status,404);assert.equal((await post(forget)).status,404);process.env[name]="true";}
  assert.equal(memory.listMemory().length,1);
});

test("the audit names what was done and never the text",async()=>{
  const {number,recordedAt}=add("KANAREKAUDIT zpívá");
  await send({action:"edit",number,recordedAt,text:"KANAREKNOVY zpívá"});await send({action:"forget_all"});
  const rows=JSON.stringify(getDatabase().prepare("SELECT action,details FROM security_events").all());
  assert.match(rows,/target\.assistant\.memory/);assert.match(rows,/edited/);assert.match(rows,/forgotten_all/);assert.doesNotMatch(rows,/KANAREK/);
});

test("the folder: topics, dates, links in both directions and only inert text",()=>{
  const at=Date.parse("2026-12-28T23:30:00Z");
  const hostile='<img src=x onerror=alert(1)> [[README]] ![a](http://evil.example) `x` #tag & "q" https://evil.example';
  const snapshot=viewer.memorySnapshot([{number:3,text:"ráno piju čaj",recordedAt:at},{number:7,text:"pracuji z kanceláře",recordedAt:at},
    {number:9,text:hostile,recordedAt:at},{number:10,text:"- 1. Datum: zítra",recordedAt:at}]);
  assert.deepEqual(Object.keys(snapshot).sort(),["README.md","metadata.json","temata/jidlo.md","temata/ostatni.md","temata/prace.md",
    "zaznamy/10.md","zaznamy/3.md","zaznamy/7.md","zaznamy/9.md"]);
  assert.equal(snapshot["zaznamy/3.md"],"# ráno piju čaj\n\nráno piju čaj\n\nDatum: 2026-12-29\n\n- [Jídlo a pití](../temata/jidlo.md)\n");
  assert.equal(snapshot["temata/jidlo.md"],"# Jídlo a pití\n\n- [ráno piju čaj](../zaznamy/3.md)\n");
  assert.doesNotMatch(snapshot["zaznamy/9.md"],/<|\[\[|!\[|`|:\/\/|"/);
  for(const [text,topic] of [["Během týdne vstávám v šest","ostatni"],["Pračka je v koupelně","domacnost"],["Pořádám večírky","ostatni"],["Kolegové jsou z Brna","prace"],["Jezdím vlakem","cesty"]])
    assert.ok(`temata/${topic}.md` in viewer.memorySnapshot([{number:1,text,recordedAt:at}]),text);
  // Characters that an older Unicode does not know would make the publisher refuse the whole folder.
  const recent=viewer.memorySnapshot([{number:1,text:"čaj 🫩 🫨 😀 ☕️ €",recordedAt:at}]);
  assert.match(recent["zaznamy/1.md"],/^čaj \uFFFD \uFFFD 😀 ☕️ €$/m);assert.doesNotMatch(recent["metadata.json"],/🫩|🫨/);
  const graph=JSON.parse(snapshot["metadata.json"]),known=new Set(graph.map(item=>item.relativePath));
  assert.equal(known.size,Object.keys(snapshot).length-1);
  for(const {links} of graph)for(const link of links)assert.ok(known.has(link.relativePath));
});

test("a failed write is reported and repaired; switching the export off empties an existing folder and never creates one",async t=>{
  add("ráno piju čaj");
  // A file in place of the directory: nothing can be written, whoever runs the test.
  writeFileSync(out,"");
  t.mock.method(console,"error",()=>{});
  assert.equal((await (await get()).json()).exported,false);
  assert.equal(viewer.refreshMemoryExport(),false);
  const logged=()=>console.error.mock.calls.map(call=>call.arguments);
  assert.equal(logged().length,1,"once, not every minute");assert.match(logged()[0].join(" "),/^Owner memory export failed E[A-Z]+$/);
  rmSync(out);assert.equal((await (await get()).json()).exported,true);assert.match(everything(),/čaj/);
  const digest=()=>readFileSync(path.join(out,"ready"),"utf8"),before=digest();
  assert.equal(viewer.refreshMemoryExport(),true);assert.equal(digest(),before);
  // An interrupted exchange: the marker is missing, so the publisher waits and the next pass finishes it.
  rmSync(path.join(out,"ready"));mkdirSync(path.join(out,"pamet.new"));
  assert.equal(viewer.refreshMemoryExport(),true);assert.equal(digest(),before);assert.equal(existsSync(path.join(out,"pamet.new")),false);
  // A start does not trust the marker, and a failure in the middle leaves no older text behind.
  writeFileSync(path.join(out,"pamet","README.md"),"poškozeno");viewer.refreshMemoryExport(true);assert.doesNotMatch(everything(),/poškozeno/);
  memory.forgetEverything();
  const diskFull=t.mock.method(fs,"writeFileSync",()=>{throw Object.assign(new Error(),{code:"ENOSPC"});});syncBuiltinESMExports();
  assert.equal(viewer.refreshMemoryExport(),false);diskFull.mock.restore();syncBuiltinESMExports();
  assert.deepEqual(readdirSync(out),[]);assert.match(logged()[1].join(" "),/ENOSPC$/);
  add("ráno piju čaj");viewer.refreshMemoryExport();
  const full=digest();
  for(const off of [EXPORT,MEMORY]){
    process.env[off]="false";assert.equal(viewer.refreshMemoryExport(),true);
    assert.deepEqual(files(),["README.md","metadata.json"]);assert.notEqual(digest(),full);
    process.env[off]="true";viewer.refreshMemoryExport();assert.equal(digest(),full);}
  process.env[EXPORT]="false";rmSync(out,{recursive:true});assert.equal(viewer.refreshMemoryExport(),true);assert.equal(existsSync(out),false);
  process.env[EXPORT]="true";process.env[DIRECTORY]="relative/path";assert.equal(viewer.refreshMemoryExport(),false);
  assert.match(logged().at(-1).join(" "),/directory_not_absolute$/);
});
