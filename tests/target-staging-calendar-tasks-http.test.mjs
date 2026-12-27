import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdirSync,mkdtempSync,readFileSync,rmSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {after,test} from "node:test";

const FLAG="AI_EXECUTIVE_TARGET_STAGING_HTTP_CALENDAR_TASKS_ENABLED";
const flags=["AI_EXECUTIVE_TARGET_STAGING_HTTP_ENABLED","AI_EXECUTIVE_TARGET_STAGING_HTTP_WRITE_ENABLED",FLAG];
const vars=["NODE_ENV","AI_EXECUTIVE_DATA_DIR","AI_EXECUTIVE_AUTH_ENABLED","AI_EXECUTIVE_PASSWORD_HASH",
  "AI_EXECUTIVE_SESSION_SECRET",...flags,"AI_EXECUTIVE_TARGET_STAGING_DIRECTORY",
  "AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION","AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID"];
const previous=Object.fromEntries(vars.map(k=>[k,process.env[k]]));
const root=mkdtempSync(path.join(os.tmpdir(),"lumi-calendar-tasks-"));
const legacy=path.join(root,"legacy");mkdirSync(legacy);
Object.assign(process.env,{
  NODE_ENV:"production",AI_EXECUTIVE_DATA_DIR:legacy,AI_EXECUTIVE_AUTH_ENABLED:"true",
  AI_EXECUTIVE_PASSWORD_HASH:"scrypt:"+Buffer.alloc(16,1).toString("base64url")+":"+Buffer.alloc(64,2).toString("base64url"),
  AI_EXECUTIVE_SESSION_SECRET:"synthetic-calendar-tasks-session-secret-longer-than-32",
});
for(const flag of flags)process.env[flag]="true";
const {bootstrapIsolatedTargetStore}=await import("../lib/target-store-bootstrap.ts");
const {inspectIsolatedTargetStore}=await import("../lib/target-store-preflight.ts");
const {TargetStagingSessionAuthority}=await import("../lib/target-staging-session-authority.ts");
const {CALENDAR_TASK_MAX_ROWS,CALENDAR_TASK_PREFIX,calendarTaskRowKey}=await import("../lib/target-calendar-task-metadata.ts");
const durable=await import("../lib/target-staging-durable-session.ts");
const {createSessionToken,sessionCookieName}=await import("./support/owner-session-test-cookie.mjs");
const {getDatabase}=await import("../lib/server-store.ts");
const {eventDays}=await import("../lib/calendar-task-suggestions.ts");
const route=await import("../app/api/target-staging/calendar-tasks/route.ts");

const fixtures=[];let n=0;
after(()=>{for(const f of fixtures){f.authority.close();f.db.close();}
  for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  rmSync(root,{recursive:true,force:true});});
const cache=getDatabase();
function source(id,label="Osobní",age=60_000){
  cache.prepare(`INSERT INTO calendar_sources(id,workspace_id,provider,label,encrypted_url,status,created_at,updated_at,last_success_at)
    VALUES(?,?,'ics',?,'x','ready',?,?,?)`).run(id,"legacy-"+id,label,++n,n,Date.now()-age);
}
const HOUR=3_600_000,DAY=24*HOUR;
const tomorrow=Math.floor(Date.now()/DAY)*DAY+DAY+10*HOUR;
function put(title,{uid=title,sourceId="cal",start=tomorrow,end=start+HOUR,...extra}={}){
  const iso=ms=>new Date(ms).toISOString(),occurrenceKey=uid+":"+iso(start);
  const event={id:sourceId+":"+occurrenceKey,sourceId,workspaceId:"legacy-"+sourceId,uid,occurrenceKey,slotKey:occurrenceKey,
    title,start:iso(start),end:iso(end),allDay:false,timezone:"UTC",status:"CONFIRMED",transparency:"OPAQUE",
    busy:true,private:false,recurring:false,...extra};
  cache.prepare("INSERT OR REPLACE INTO calendar_events VALUES(?,?,?,?,?,?,?,?)")
    .run(event.id,sourceId,event.workspaceId,occurrenceKey,JSON.stringify(event),start,end,Date.now());
  return event;
}
function fixture(){
  cache.exec("DELETE FROM calendar_events;DELETE FROM calendar_sources");source("cal");
  const stage=bootstrapIsolatedTargetStore({stagingDirectory:path.join(root,"s"+(++n)),ownerUserId:"alice"});
  const db=new DatabaseSync(stage.databasePath);db.exec("PRAGMA foreign_keys=ON");
  db.prepare("INSERT INTO identities(id) VALUES('bob')").run();
  db.prepare("INSERT INTO workspaces(id,kind,owner_user_id) VALUES('bob-ws','personal','bob')").run();
  db.prepare("INSERT INTO areas(id,title,kind,workspace_id,owner_user_id,system_key) VALUES('bob-area','B','private','bob-ws','bob','unassigned')").run();
  Object.assign(process.env,{AI_EXECUTIVE_TARGET_STAGING_DIRECTORY:stage.directory,
    AI_EXECUTIVE_TARGET_STAGING_RESTORE_GENERATION:stage.restoreGeneration,
    AI_EXECUTIVE_TARGET_STAGING_OWNER_USER_ID:"alice"});
  const store={stagingDirectory:stage.directory,expectedRestoreGeneration:stage.restoreGeneration};
  const f={stage,db,store,authority:new TargetStagingSessionAuthority(store)};fixtures.push(f);return f;
}
const owner=()=>sessionCookieName+"="+createSessionToken();
const login=(f,who)=>{const x=durable.issueDurableTargetStagingSession(f.store,who,900);assert.equal(x.ok,true);
  return {cookie:durable.TARGET_STAGING_SESSION_COOKIE+"="+x.sessionToken,hash:durable.hashTargetStagingSessionToken(x.sessionToken)};};
const url="http://localhost:3001/api/target-staging/calendar-tasks";
let ip=0;const from=()=>"10.9."+(++ip>>8)+"."+(ip&255);
const get=(query="",cookie=owner())=>route.GET(new Request(url+query,{headers:{cookie,"x-forwarded-for":from()}}));
const post=(body,cookie=owner(),extra={})=>route.POST(new Request(url,{method:"POST",headers:{cookie,
  "content-type":"application/json","x-forwarded-for":from(),origin:"http://localhost:3001","x-lumi-target-protocol":"1",...extra},
  body:JSON.stringify(body)}));
const page=async(query="",cookie)=>{const r=await get(query,cookie);assert.equal(r.status,200);
  assert.equal(r.headers.get("cache-control"),"no-store");return r.json();};
const command=(f,item,action,extra={})=>({action,commandId:randomUUID(),restoreGeneration:f.stage.restoreGeneration,
  eventKey:item.eventKey,expectedRevision:item.revision,
  ...(action==="undo"?{}:{displayDigest:item.displayDigest}),...(action==="dismiss"?{scope:"event"}:{}),
  ...(action==="accept"?{day:item.day}:{}),...extra});
const send=async(body,cookie)=>{const r=await post(body,cookie);return {status:r.status,...await r.json()};};
const tasks=f=>f.db.prepare("SELECT * FROM tasks").all();
const rows=f=>f.db.prepare("SELECT key,value FROM metadata WHERE key LIKE ?").all(CALENDAR_TASK_PREFIX+"%");
const inspect=f=>inspectIsolatedTargetStore({...f.store,mode:"r2-model"});
const healthy=f=>assert.deepEqual(inspect(f).issues,[]);

test("suggest, accept once, replay, Undo: one private processed task on the day of the event",async()=>{
  const f=fixture();put("Zaplatit pojištění");put("Porada týmu");
  const first=await page();
  assert.equal(first.connected,true);assert.equal(first.stale,false);
  assert.equal(first.suggestions.length,1);
  const [item]=first.suggestions;
  assert.equal(item.title,"Zaplatit pojištění");assert.equal(item.sourceLabel,"Osobní");
  assert.deepEqual(item.reason,{kind:"word",word:"Zaplatit"});
  const accept=command(f,item,"accept"),done=await send(accept);
  assert.equal(done.status,200);assert.equal(done.revision,1);
  const [task,...more]=tasks(f);assert.equal(more.length,0);
  assert.equal(task.id,done.taskId);assert.equal(task.title,"Zaplatit pojištění");
  assert.equal(task.area_id,f.stage.unassignedAreaId);assert.equal(task.project_id,null);
  assert.equal(task.due_on??null,null);assert.equal(task.triage_state,"processed");
  assert.deepEqual({...f.db.prepare("SELECT user_id,when_on FROM personal_task_plans").get()},
    {user_id:"alice",when_on:new Date(tomorrow).toISOString().slice(0,10)});
  assert.equal((await page()).suggestions.length,0);healthy(f);
  const again=await send(accept);
  assert.equal(again.replayed,true);assert.equal(again.taskId,done.taskId);assert.equal(tasks(f).length,1);
  // another device which still shows the suggestion
  assert.equal((await send(command(f,item,"accept"))).status,409);
  assert.equal((await send(command(f,item,"dismiss"))).status,409);
  const undo=command(f,{eventKey:item.eventKey,revision:1},"undo"),undone=await send(undo);
  assert.equal(undone.status,200);assert.equal(undone.revision,2);assert.equal(tasks(f).length,0);
  assert.equal((await send(undo)).replayed,true);healthy(f);
  // the first command arriving again after Undo does not bring the task back
  assert.equal((await send(accept)).status,409);assert.equal(tasks(f).length,0);
  const [back]=(await page()).suggestions;assert.equal(back.revision,2);
  assert.equal((await send(command(f,back,"accept"))).revision,3);assert.equal(tasks(f).length,1);healthy(f);
});
test("not a task: hidden after a reload and a reconnected calendar, Undo brings it back",async()=>{
  const f=fixture();put("Koupit dárek",{uid:"gift"});
  const [item]=(await page()).suggestions;
  assert.equal((await send(command(f,item,"dismiss"))).status,200);
  assert.equal(tasks(f).length,0);
  cache.exec("DELETE FROM calendar_events;DELETE FROM calendar_sources");source("new");put("Koupit dárek",{uid:"gift",sourceId:"new"});
  assert.equal((await page()).suggestions.length,0);healthy(f);
  assert.equal((await send(command(f,{eventKey:item.eventKey,revision:1},"undo"))).status,200);
  assert.equal((await page()).suggestions.length,1);
});
test("a whole series can be dismissed; one repeat can still become a task by hand",async()=>{
  const f=fixture();
  const repeat=day=>put("Zaplatit nájem",{uid:"rent",start:tomorrow+day*DAY,recurring:true});
  repeat(0);const second=repeat(1);
  const [item,...rest]=(await page()).suggestions;assert.equal(rest.length,0);
  const done=await send(command(f,item,"dismiss",{scope:"series",expectedRevision:item.seriesRevision}));
  assert.equal(done.status,200);assert.equal(done.eventKey,item.seriesKey);
  assert.equal((await page()).suggestions.length,0);
  const range="?from="+new Date(tomorrow-DAY).toISOString()+"&to="+new Date(tomorrow+5*DAY).toISOString();
  const listed=(await page(range)).events;
  assert.deepEqual(listed.map(e=>[e.state,e.canCreate,e.decisionKey]),[["not_task",true,item.seriesKey],["not_task",true,item.seriesKey]]);
  assert.equal(listed[1].day,second.start.slice(0,10));assert.equal(listed[1].title,"Zaplatit nájem");
  const own=listed.find(e=>e.eventId===second.id);
  const made=await send(command(f,own,"accept"));assert.equal(made.status,200);
  const after=(await page(range)).events.find(e=>e.eventId===second.id);
  assert.equal(after.state,"task");assert.equal(after.taskId,made.taskId);assert.equal(after.canCreate,false);
  assert.equal((await send(command(f,{eventKey:done.eventKey,revision:1},"undo"))).status,200);
  assert.equal((await page()).suggestions.length,1);healthy(f);
});
test("an event changed, removed or ended after it was displayed is never written",async()=>{
  const f=fixture();put("Odevzdat zprávu",{uid:"report"});
  const [item]=(await page()).suggestions;
  cache.exec("DELETE FROM calendar_events");put("Odevzdat zprávu",{uid:"report",start:tomorrow+HOUR});
  for(const action of ["accept","dismiss"])
    assert.deepEqual(await send(command(f,item,action)),{status:409,error:"event_changed"});
  cache.exec("DELETE FROM calendar_events");
  assert.equal((await send(command(f,item,"accept"))).error,"event_changed");
  const past=put("Odevzdat včera",{start:Date.now()-2*HOUR});
  const range="?from="+new Date(Date.now()-DAY).toISOString()+"&to="+new Date().toISOString();
  const [ended]=(await page(range)).events;assert.equal(ended.eventId,past.id);assert.equal(ended.canCreate,false);
  assert.equal((await send(command(f,ended,"accept"))).error,"event_changed");
  assert.equal(tasks(f).length,0);assert.equal(rows(f).length,0);
});
test("Undo never deletes a task which was edited, completed or replanned; a deleted task stays decided",async()=>{
  const edits=[
    f=>f.db.prepare("UPDATE tasks SET title='Jinak'").run(),
    f=>f.db.prepare("UPDATE tasks SET status='completed',completed_at_ms=1").run(),
    f=>f.db.prepare("UPDATE personal_task_plans SET when_on='2031-01-01'").run(),
    f=>f.db.prepare("DELETE FROM personal_task_plans").run()];
  const f=fixture();
  for(const [index,edit] of edits.entries()){
    cache.exec("DELETE FROM calendar_events");put("Zavolat číslo "+index);
    const [item]=(await page()).suggestions,done=await send(command(f,item,"accept"));
    assert.equal(done.status,200);edit(f);
    assert.deepEqual(await send(command(f,{eventKey:item.eventKey,revision:1},"undo")),{status:409,error:"task_changed"});
    assert.ok(tasks(f).some(t=>t.id===done.taskId));
  }
  cache.exec("DELETE FROM calendar_events");put("Zavolat domů");
  const [item]=(await page()).suggestions,done=await send(command(f,item,"accept"));
  const issued=f.authority.issueWritable("alice"),{targetTaskWriteRevision}=await import("../lib/target-task-write-preflight.ts");
  const removed=f.authority.deleteTask(issued.sessionToken,{commandId:randomUUID(),taskId:done.taskId,
    expectedRevision:targetTaskWriteRevision(f.db,done.taskId),writeAreaId:f.stage.unassignedAreaId,
    restoreGeneration:f.stage.restoreGeneration});
  assert.equal(removed.ok,true,JSON.stringify(removed));
  assert.equal((await page()).suggestions.length,0);healthy(f);
  // only the decision is left to take back
  assert.equal((await send(command(f,{eventKey:item.eventKey,revision:1},"undo"))).status,200);
  assert.equal((await page()).suggestions.length,1);healthy(f);
});
test("a retry after a lost response reports the first result even when the event has changed since",async()=>{
  const f=fixture();put("Zaplatit fakturu",{uid:"bill"});put("Zaplatit nájem",{uid:"rent",recurring:true});
  const list=(await page()).suggestions,of=title=>list.find(item=>item.title===title);
  const accept=command(f,of("Zaplatit fakturu"),"accept"),series=command(f,of("Zaplatit nájem"),"dismiss",{scope:"series"});
  const done=await send(accept),dismissed=await send(series);
  cache.exec("DELETE FROM calendar_events");put("Zaplatit fakturu jinak",{uid:"bill"});
  assert.deepEqual(await send(accept),{...done,replayed:true});
  assert.deepEqual(await send(series),{...dismissed,replayed:true});
  assert.equal((await send({...accept,commandId:randomUUID()})).error,"event_changed");
  assert.equal(tasks(f).length,1);
});
test("a task the owner can no longer open still blocks a second one",async()=>{
  const f=fixture();put("Zaplatit kroužek");
  const [item]=(await page()).suggestions,done=await send(command(f,item,"accept"));
  f.db.exec(`INSERT INTO workspaces(id,kind,owner_user_id) VALUES('w','shared','bob');
    INSERT INTO areas(id,title,kind,workspace_id,owner_user_id) VALUES('w-area','W','shared','w','bob');
    INSERT INTO area_members(area_id,user_id,role) VALUES('w-area','bob','admin'),('w-area','alice','viewer')`);
  f.db.prepare("UPDATE tasks SET area_id='w-area' WHERE id=?").run(done.taskId);
  const range="?from="+new Date(tomorrow-DAY).toISOString()+"&to="+new Date(tomorrow+DAY).toISOString();
  const [event]=(await page(range)).events;
  assert.equal(event.state,"task");assert.equal(event.taskId,null);assert.equal(event.canCreate,false);
  assert.equal((await send(command(f,{...item,revision:1},"accept"))).status,409);assert.equal(tasks(f).length,1);
});
test("one event in two calendars is one suggestion; stale calendars suggest nothing and say so",async()=>{
  const f=fixture();source("second","Práce");put("Vyzvednout balík",{uid:"box"});put("Vyzvednout balík",{uid:"box",sourceId:"second"});
  const {suggestions}=await page();assert.equal(suggestions.length,1);
  assert.equal((await send(command(f,suggestions[0],"accept"))).status,200);
  assert.equal((await page()).suggestions.length,0);
  put("Vyzvednout klíče",{sourceId:"second"});
  cache.prepare("UPDATE calendar_sources SET last_success_at=? WHERE id='second'").run(Date.now()-61*60_000);
  const stale=await page();assert.equal(stale.stale,true);assert.equal(stale.suggestions.length,0);
  cache.exec("DELETE FROM calendar_events;DELETE FROM calendar_sources");
  assert.equal((await page()).connected,false);
});
test("the day follows the owner's time zone",async()=>{
  const f=fixture();
  f.db.prepare("UPDATE personal_notification_settings SET time_zone='Pacific/Kiritimati' WHERE user_id='alice'").run();
  const event=put("Poslat dopis",{start:tomorrow+4*HOUR});
  const {suggestions:[item]}=await page();
  const day=eventDays({startMs:Date.parse(event.start),endMs:Date.parse(event.end),allDay:false},"Pacific/Kiritimati").first;
  assert.notEqual(day,event.start.slice(0,10));assert.equal(item.day,day);
  // the zone changed after the suggestion was shown: the other day is not written silently
  f.db.prepare("UPDATE personal_notification_settings SET time_zone='UTC' WHERE user_id='alice'").run();
  assert.equal((await send(command(f,item,"accept"))).error,"event_changed");assert.equal(tasks(f).length,0);
  f.db.prepare("UPDATE personal_notification_settings SET time_zone='Pacific/Kiritimati' WHERE user_id='alice'").run();
  assert.equal((await send(command(f,item,"accept"))).status,200);
  assert.equal(f.db.prepare("SELECT when_on FROM personal_task_plans").get().when_on,day);
});
test("access: default off, owner only, same origin, strict input, current restore generation",async()=>{
  const f=fixture();put("Zaplatit tajemství");const [item]=(await page()).suggestions;
  delete process.env[FLAG];
  assert.equal((await get()).status,404);assert.equal((await post({})).status,404);process.env[FLAG]="true";
  assert.equal((await get("","")).status,401);
  const bob=login(f,"bob"),alice=login(f,"alice");
  for(const response of [await get("",bob.cookie),await get("?from=bad",bob.cookie),await post(command(f,item,"accept"),bob.cookie)]){
    assert.equal(response.status,403);assert.deepEqual(await response.json(),{error:"Forbidden"});
  }
  assert.equal((await page("",alice.cookie)).suggestions.length,1);
  assert.equal((await post(command(f,item,"accept"),owner(),{origin:"https://evil.example"})).status,403);
  for(const extra of [{title:"Jiný název"},{day:"tomorrow"},{scope:"series"},{displayDigest:"x"},{expectedRevision:-1},{commandId:"x"}])
    assert.equal((await send(command(f,item,"accept",extra))).status,400,JSON.stringify(extra));
  assert.equal((await get("?from=2026-01-01T00:00:00Z&to=2026-12-01T00:00:00Z")).status,400);
  assert.equal((await get("?other=1")).status,400);
  assert.ok((await send(command(f,item,"accept",{restoreGeneration:randomUUID()}))).status>=400);
  assert.equal(tasks(f).length,0);
});
const direct=(f,extra={})=>({action:"accept",commandId:randomUUID(),restoreGeneration:f.stage.restoreGeneration,
  eventKey:"a".repeat(64),expectedRevision:0,title:"Zaplatit",day:new Date(tomorrow).toISOString().slice(0,10),startMs:tomorrow,endMs:tomorrow+HOUR,allDay:false,...extra});
test("writer: revoked session, failure inside the transaction and concurrent devices",async()=>{
  const f=fixture(),token=f.authority.issueWritable("alice").sessionToken;
  const session=login(f,"alice");
  const bob=login(f,"bob");
  assert.equal(f.authority.writeCalendarTask(token,direct(f),bob.hash).reason,"session_revoked");
  assert.equal(f.authority.writeCalendarTask("bad",direct(f)).reason,"unauthorized");
  assert.equal(f.authority.writeCalendarTask(token,direct(f,{restoreGeneration:randomUUID()})).reason,"resync_required");
  // the decision does not fit any more: the task inserted before it must not survive
  const insert=f.db.prepare("INSERT INTO metadata(key,value) VALUES(?,?)");
  f.db.exec("BEGIN");
  for(let i=0;i<CALENDAR_TASK_MAX_ROWS;i++){
    const eventKey=i.toString(16).padStart(64,"0");
    insert.run(calendarTaskRowKey("alice",eventKey),JSON.stringify({v:1,actor:"alice",eventKey,scope:"series",state:"not_task",
      taskId:null,commandId:randomUUID(),revision:1,endsOn:null,updatedAtMs:1,after:null}));
  }
  f.db.exec("COMMIT");healthy(f);
  assert.equal(f.authority.writeCalendarTask(token,direct(f),session.hash).reason,"write_failed");
  assert.equal(tasks(f).length,0);assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM personal_task_plans").get().n,0);
  // the largest possible reply of the read child still fits
  assert.equal((await page()).connected,true);
  f.db.prepare("DELETE FROM metadata WHERE key LIKE ?").run(CALENDAR_TASK_PREFIX+"%");
  put("Zaplatit souběh");const [item]=(await page()).suggestions;
  const both=await Promise.all([send(command(f,item,"accept")),send(command(f,item,"accept"))]);
  assert.equal(both.filter(r=>r.status===200).length,1,JSON.stringify(both));
  assert.equal(tasks(f).length,1);healthy(f);
});
test("storage is content-free, bounded by age and refused when forged",async()=>{
  const f=fixture(),token=f.authority.issueWritable("alice").sessionToken;
  put("Zaplatit velmi soukromá věc",{uid:"private-uid"});
  const [item]=(await page()).suggestions;
  assert.equal((await send(command(f,item,"accept"))).status,200);
  const everything=JSON.stringify(f.db.prepare("SELECT * FROM metadata").all())+
    readFileSync(path.join(f.stage.directory,"lumi-target.journal"),"utf8")+
    JSON.stringify(f.db.prepare("SELECT * FROM change_log").all());
  assert.doesNotMatch(everything,/soukrom|private-uid|Osobní/);
  // old decisions go, an open task and a series decision stay
  const age=(patch,where)=>{const row=rows(f).map(r=>[r.key,JSON.parse(r.value)]).find(([,v])=>v.eventKey===where);
    f.db.prepare("UPDATE metadata SET value=? WHERE key=?").run(JSON.stringify({...row[1],...patch}),row[0]);};
  const key=c=>c.repeat(64),dismiss=(c,scope="event")=>assert.equal(f.authority.writeCalendarTask(token,
    {action:"dismiss",scope,commandId:randomUUID(),restoreGeneration:f.stage.restoreGeneration,eventKey:key(c),
      expectedRevision:0,startMs:tomorrow,endMs:tomorrow+HOUR,allDay:false}).ok,true);
  dismiss("b");dismiss("c","series");
  age({endsOn:"2020-01-01"},key("b"));age({endsOn:"2020-01-01"},item.eventKey);
  dismiss("d");
  assert.deepEqual(rows(f).map(r=>JSON.parse(r.value).eventKey).sort(),[key("c"),key("d"),item.eventKey].sort());
  healthy(f);
  const good=rows(f).find(r=>JSON.parse(r.value).eventKey===key("d")),value=JSON.parse(good.value);
  for(const forged of [{...value,title:"x"},{...value,actor:"nobody"},{...value,eventKey:key("e")},{...value,state:"task"},
    {...value,revision:0},{...value,endsOn:"2026-02-30"},{...value,scope:"series"}]){
    f.db.prepare("UPDATE metadata SET value=? WHERE key=?").run(JSON.stringify(forged),good.key);
    assert.equal(inspect(f).ok,false,JSON.stringify(forged));
  }
  f.db.prepare("UPDATE metadata SET value=? WHERE key=?").run(good.value,good.key);healthy(f);
  assert.equal(good.key,calendarTaskRowKey("alice",key("d")));
});
