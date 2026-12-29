import assert from "node:assert/strict";
import {test} from "node:test";
import {describeEvent,pragueInstant,readEventCommand} from "../lib/service-event-command.ts";

const TODAY="2026-12-29",NOW=Date.parse("2026-12-29T12:00:00Z"); // Tuesday 13:00 in Prague
const read=message=>readEventCommand(message,TODAY,NOW);

test("the owner's words become an event",()=>{
  for(const [message,shown] of [
    ["Přidej do kalendáře zubaře v úterý ve 14:00","„Zubaře“ na úterý 5. 1. 2027, 14:00–15:00"],
    ["Přidej do kalendáře zubaře v úterý od 14 do 15:30","„Zubaře“ na úterý 5. 1. 2027, 14:00–15:30"],
    ["Přidej do kalendáře zubaře 5.1. v 14.30","„Zubaře“ na úterý 5. 1. 2027, 14:30–15:30"],
    ["Přidej do kalendáře zubaře v úterý ve 14:00 na 30 minut","„Zubaře“ na úterý 5. 1. 2027, 14:00–14:30"],
    ["Přidej do kalendáře výlet v sobotu","„Výlet“ na sobotu 2. 1. 2027, celý den"],
    ["Přidej událost oslava 5. 1. ve 3 odpoledne","„Oslava“ na úterý 5. 1. 2027, 15:00–16:00"],
    ["Přidej do kalendáře zápis do školy v úterý v 8","„Zápis do školy“ na úterý 5. 1. 2027, 8:00–9:00"],
    ["Přidej schůzku s Petrem zítra v 8","„Schůzka s Petrem“ na středu 30. 12. 2026, 8:00–9:00"],
    ["Přidej zubaře do kalendáře na zítra ve 14","„Zubaře“ na středu 30. 12. 2026, 14:00–15:00"],
    ["Přidej do kalendáře od 2 do 4 odpoledne zítra trénink","„Trénink“ na středu 30. 12. 2026, 14:00–16:00"],
    ["Přidej do kalendáře večírek zítra od 22 do 1","„Večírek“ na středu 30. 12. 2026, 22:00–čtvrtek 31. 12. 2026, 1:00"],
    ["Zapiš do kalendáře v pátek v 9 servis auta, prosím","„Servis auta“ na pátek 1. 1. 2027, 9:00–10:00"],
  ]){
    const command=read(message);
    assert.ok(command&&"event" in command,message+" "+command?.say);
    assert.equal(describeEvent(command.event),shown,message);
  }
});

test("what is not certain is asked about, above all a time that was not read",()=>{
  for(const [message,reply] of [["Přidej do kalendáře",/^Co mám/],["Přidej do kalendáře zubaře",/přesný den/],["Přidej do kalendáře zubaře ve 3 v úterý",/^Ráno, nebo/],
    ["Přidej do kalendáře zubaře v úterý v půl osmé",/nepřečetla/],["Přidej do kalendáře oběd zítra v poledne",/nepřečetla/],["Přidej do kalendáře zubaře zítra večer",/nepřečetla/],
    ["Přidej do kalendáře zubaře zítra ve 26",/nepřečetla/],["Přidej do kalendáře zubaře dnes v 8",/už byl/],["Přidej do kalendáře poradu každé pondělí v 9",/^Opakované/],
    ["Přidej do kalendáře dovolenou od 3. 7. do 10. 7.",/jen na jeden den/]])
    assert.match(read(message)?.say??"",reply,message);
});

test("a range is read whole or asked about",()=>{
  for(const [range,shown] of [["od 7 do 10 večer","19:00–22:00"],["od 7 do 9:30 večer","19:00–21:30"],["od 9 do 5:30","9:00–17:30"],["od 11 do 1:30","11:00–13:30"],
    ["od 2 odpoledne do 4:30","14:00–16:30"],["od 7 večer do 9:30","19:00–21:30"],["od 9 do 5 odpoledne","9:00–17:00"],["od 11 do 1 odpoledne","11:00–13:00"],["od 9 do 10","9:00–10:00"],
    ["ve 14 na hodinu a půl","14:00–15:30"],["ve 14 na 2 hodiny","14:00–16:00"]])
    assert.equal(describeEvent(read(`Přidej do kalendáře akci zítra ${range}`).event),`„Akci“ na středu 30. 12. 2026, ${shown}`,range);
  for(const range of ["od 14 do 13","od 14 do 14","od 6 do 12 večer","od 22 do 9:30","ve 12 večer"])assert.match(read(`Přidej do kalendáře akci zítra ${range}`)?.say??"",/nepřečetla/,range);
});

test("an hour, a length or a second day never ends up in the name",()=>{
  for(const words of ["zubaře na 2 hodiny v úterý ve 14","v úterý ve 14 zubaře na 30 minut","zubaře na hodinu a půl v úterý ve 14","v úterý od 14 na dvě hodiny zubaře","masáž 60 min v úterý ve 14",
    "v úterý ve 14 zubaře do 16","zubaře na 9 zítra","zubaře na devátou zítra","zubaře na půl desátou zítra","zítra na 14 zubaře","zítra 14 hodin zubaře","zubaře 14h zítra","zubaře ve čtrnáct hodin v úterý",
    "v úterý od deseti do dvanácti zubaře","poradu 9-10 v kanceláři v úterý","zubaře zítra o deváté","zítra odpoledne zubaře","zubaře mezi 14 a 15 v úterý","zítra oslavu, začátek 18, konec 22",
    "v úterý ve 14,30 zubaře","v úterý v 9 30 zubaře","v úterý v deset třicet zubaře","v úterý v 9 a 15 léky","v úterý ve 14 nebo 15 zubaře","čtení kapitol 7-9 v úterý","asi ve 14 v úterý zubaře"])
    assert.match(read("Přidej do kalendáře "+words)?.say??"",/nepřečetla|na jeden den/,words);
  for(const words of ["výlet 5. - 7. 1.","výlet 5. až 7. ledna","v pátek až neděli hory","v úterý a středu zubaře","hory na 3 dny 5. 1.","hory na týden 5. 1.","dovolenou od zítra","5. 1. - 7. hory"])
    assert.ok(read("Přidej do kalendáře "+words)?.say,words);
  assert.equal(read("Přidej do kalendáře „Zápas 14 minut“ v úterý v 15:00").event.title,"Zápas 14 minut");
  assert.equal(read("Přidej do kalendáře let OK 123 v úterý v 15:00").event.title,"Let OK 123");
  assert.equal(read("Přidej do kalendáře schůzku pro 15 lidí v úterý v 15:00").event.title,"Schůzka pro 15 lidí");
});

test("what Lumi cannot do with an event is said",()=>{
  for(const [message,reply] of [["Přidej do kalendáře zubaře zítra v 9, upozorni mě hodinu předem",/^Upozornění/],["Přidej poradu do pracovního kalendáře v úterý ve 14",/^Přidávám jen/],
    ["Přidej do kalendáře zubaře a přidej úkol koupit filtr v úterý",/po jednom/],["Přidej do kalendáře trénink obden v úterý ve 14",/^Opakované/],["Přidej do kalendáře kino zítra v osm",/^Ráno, nebo/],
    ["Přidej do kalendáře zubaře 28. 3. 2027 ve 2:30",/změně času/]])
    assert.match(read(message)?.say??"",reply,message);
});

test("other messages are left to the assistant",()=>{
  for(const message of ["Co mám v kalendáři zítra?","Přidej úkol koupit filtr","Přidej světlo","Zruš schůzku zítra","Dej mi vědět o schůzce","Dej mi vědět, co mám v kalendáři zítra","Dej mi seznam událostí v kalendáři zítra","Dej mi pořadí zápasů v úterý",
    "Vytvoř poradní otázky na zítra","Přidej Petra do schůzky v kalendáři v úterý ve 14","Zapiš si, že mám v kalendáři chaos","Přidej úkol zapsat do kalendáře zubaře v úterý"])assert.equal(read(message),null,message);
});

test("Prague time is right around both clock changes",()=>{
  for(const [day,minutes,at] of [["2027-03-27",600,"2027-03-27T09:00:00Z"],["2027-03-28",600,"2027-03-28T08:00:00Z"],["2027-03-28",150,"2027-03-28T01:30:00Z"],
    ["2027-10-31",150,"2027-10-31T00:30:00Z"],["2027-10-31",600,"2027-10-31T09:00:00Z"],["2027-07-01",1440,"2027-07-01T22:00:00Z"]])
    assert.equal(pragueInstant(day,minutes),Date.parse(at),day+" "+minutes);
});
