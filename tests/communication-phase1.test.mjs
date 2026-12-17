import test from "node:test";
import assert from "node:assert/strict";
import { BridgeInbox, Rejected, validateInbound } from "../communication/contract.mjs";
import { notifyLumi } from "../communication/notify.mjs";

const now = 1800000000;
const row = {id:"msg1",conversation:"conv1",actor:"actor1",group:true,text:"Lumi, ahoj!",audio:null,created:now};
const reply = {id:"msg1",conversation:"conv1",text:"Ahoj!",audio:null};
function fixture() {
  const claims=new Set(), calls=[];
  const inbox = new BridgeInbox({
    now:()=>now,
    claim:(peer,id)=>{const k=peer+":"+id;if(claims.has(k))return false;claims.add(k);return true;},
    authorizeInbound:(peer,conv,actor,group)=>peer==="bridge"&&conv==="conv1"&&actor==="actor1"&&group===true?{actor:"trusted"}:null,
    authorizeReply:(context,group,p)=>context.actor==="trusted"&&group===true&&p.text==="Ahoj!",
    dispatch:async p=>{calls.push(p);}
  });
  return {inbox,calls};
}
test("K01 K03: verified context and same-conversation reply once",async()=>{
  const {inbox,calls}=fixture();
  assert.deepEqual(await inbox.submit("bridge",row),{accepted:true});
  assert.equal(calls[0].context.actor,"trusted");
  await inbox.publish("bridge",reply);
  assert.equal(inbox.poll("other",{id:row.id}),null);
  assert.deepEqual(inbox.poll("bridge",{id:row.id}),reply);
  assert.equal(inbox.poll("bridge",{id:row.id}),null);
});
test("K03 K11: absent mention, spoofed actor, foreign peer, replay",async()=>{
  const {inbox,calls}=fixture();
  for(const p of [{...row,text:"Lumička"}, {...row,actor:"foreign"}, {...row,shell:"x"}, {...row,audio:{mime:"audio/mp4",base64:"abcd"}}, {...row,created:now-121}])
    await assert.rejects(inbox.submit("bridge",p),Rejected);
  await assert.rejects(inbox.submit("other",row),Rejected);
  assert.equal(calls.length,0);
  await inbox.submit("bridge",row);
  await assert.rejects(inbox.submit("bridge",row),Rejected);
});
test("K11: reply ACL, shell and path fields denied",async()=>{
  const {inbox}=fixture();
  await inbox.submit("bridge",row);
  for(const p of [{...reply,conversation:"foreign"},{...reply,text:"Private data"},{...reply,shell:"x"},{...reply,path:"x"}])
    await assert.rejects(inbox.publish("bridge",p),Rejected);
  assert.throws(()=>inbox.poll("bridge",{id:row.id,path:"x"}),Rejected);
});
test("K02: only bounded canonical audio attachments",()=>{
  const audio={mime:"audio/x-caf",base64:Buffer.from("caff123").toString("base64")};
  assert.equal(validateInbound({...row,audio},now).audio,audio);
  assert.throws(()=>validateInbound({...row,audio:{...audio,base64:audio.base64+" "}},now),Rejected);
});
test("K05 K11: notification level fixed, escalation and unapproved calls denied",async()=>{
  const posted=[];
  const opts={authorize:()=>true,allocateSequence:()=>1,config:{},now:()=>now,post:async(c,p)=>{posted.push(p);return {httpAccepted:true,delivery:"unverified"};}};
  for(const p of [{type:"security_alarm"},{type:"service_attention",level:"critical"},{type:"service_attention",recipient:"other"}])
    await assert.rejects(notifyLumi(p,opts),Rejected);
  await assert.rejects(notifyLumi({type:"service_attention"},{...opts,authorize:()=>false}),Rejected);
  assert.equal(posted.length,0);
  const status=await notifyLumi({type:"service_attention"},opts);
  assert.deepEqual(posted,[{type:"service_attention",level:"time-sensitive",sequence:1,created:now}]);
  assert.equal(status.delivery,"unverified");
});
