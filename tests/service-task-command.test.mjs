import assert from "node:assert/strict";
import {test} from "node:test";
import {describeTask,readTaskCommand} from "../lib/service-task-command.ts";
import {whereToFind} from "../lib/service-tasks.ts";

const TODAY="2026-12-29"; // Tuesday

test("the owner's words become a task with a day or a deadline",()=>{
  for(const [message,shown] of [
    ["Přidej úkol koupit filtr na pátek","úkol „Koupit filtr“ na pátek 1. 1. 2027"],
    ["přidej úkol koupit filtr do pátku, prosím","úkol „Koupit filtr“ s termínem na pátek 1. 1. 2027"],
    ["Pridej ukol koupit filtr do patku","úkol „Koupit filtr“ s termínem na pátek 1. 1. 2027"],
    ["Přidej úkol na zítra: zavolat mámě","úkol „Zavolat mámě“ na středu 30. 12. 2026"],
    ["Lumi, zapiš mi úkol zaplatit fakturu do 15. 1.","úkol „Zaplatit fakturu“ s termínem na pátek 15. 1. 2027"],
    ["Přidej úkol podat přiznání do 1. dubna 2027","úkol „Podat přiznání“ s termínem na čtvrtek 1. 4. 2027"],
    ["Přidej do úkolů koupit mléko zítra","úkol „Koupit mléko“ na středu 30. 12. 2026"],
    ["Nový úkol: vyměnit pneumatiky za 2 týdny","úkol „Vyměnit pneumatiky“ na úterý 12. 1. 2027"],
    ["Přidej úkol poslat přání v úterý","úkol „Poslat přání“ na úterý 5. 1. 2027"],
    ["Přidej úkol na pátek dokončit zprávu do neděle","úkol „Dokončit zprávu“ na pátek 1. 1. 2027 s termínem na neděli 3. 1. 2027"],
    ["Můžeš mi přidat úkol zavolat do školky?","úkol „Zavolat do školky“ bez dne"],
    ["Přidej úkol přečíst kapitolu 5","úkol „Přečíst kapitolu 5“ bez dne"],
    ["Přidej úkol „zkontrolovat fakturu z 1. 12.“ do pátku","úkol „zkontrolovat fakturu z 1. 12.“ s termínem na pátek 1. 1. 2027"],
    ["Přidej úkol zaplatit nájem s termínem 15. 1.","úkol „Zaplatit nájem“ s termínem na pátek 15. 1. 2027"],
    ["Přidej úkol koupit filtr v pátek 1. 1., děkuji moc","úkol „Koupit filtr“ na pátek 1. 1. 2027"],
    ["Mohla bys mi prosím přidat úkol připravit večer?","úkol „Připravit večer“ bez dne"],
    ["Přidej úkol koupit lístky do 5","úkol „Koupit lístky do 5“ bez dne"],
    ["Přidej úkol prosím tě koupit dárek pro každého","úkol „Koupit dárek pro každého“ bez dne"],
    ["Přidej úkol jít do 3. patra","úkol „Jít do 3. patra“ bez dne"],
  ]){
    const command=readTaskCommand(message,TODAY);
    assert.ok(command&&"task" in command,message);
    assert.equal(describeTask(command.task),shown,message);assert.equal(command.note,"",message);
  }
});

test("an hour is left out and said so",()=>{
  for(const message of ["Přidej úkol zavolat Petrovi zítra v 8","Přidej úkol zavolat Petrovi zítra v 8:30 ráno","Přidej úkol zavolat Petrovi zítra večer","Přidej úkol zítra ráno zavolat Petrovi"]){
    const command=readTaskCommand(message,TODAY);
    assert.equal(describeTask(command.task),"úkol „Zavolat Petrovi“ na středu 30. 12. 2026",message);
    assert.match(command.note,/připomeň mi/);
  }
});

test("what is not certain is asked about",()=>{
  for(const [message,reply] of [["Přidej úkol",/^Jaký úkol/],["Přidej úkol na zítra",/^Jaký úkol/],["Přidej úkol koupit filtr příští týden",/přesný den/],
    ["Přidej úkol koupit filtr do konce týdne",/přesný den/],["Přidej úkol koupit filtr na 31. 2.",/přesný den/],["Přidej úkol koupit filtr zítra na pátek",/přesný den/],
    ["Přidej úkol koupit filtr na 1. 1. 2026",/už byl/],["Přidej úkol každý pátek vynést koš",/^Opakované/],["Přidej úkol do projektu Dům koupit barvu",/Nezařazeno/],
    ["Přidej úkol "+"a".repeat(201),/moc dlouhý/],["Přidej úkol ß"+"a".repeat(199),/moc dlouhý/],
    ...["ve středu 31. 12.","v pátek nebo v sobotu","od 3. 1. do 5. 1.","od pondělí do středy","v pondělí a ve středu","tento pátek","do 14 dnů","k pátku","do 15.","koncem ledna","na pátek, je to důležité","zítra v půl osmé","během týdne"]
      .map(day=>["Přidej úkol vynést koš "+day,/přesný den/]),
    ["Přidej úkol zaplatit nájem v pondělí 28. 12.",/už byl/],["Přidej úkol nainstalovat verzi 2.10",/uvozovek/],["Přidej úkol koupit zítra filtr do auta",/přesný den/],
    ...["jednou za týden","vždy v pátek","každé 2 týdny","každý druhý pátek","každého 15.","ob den","ročně"].map(often=>["Přidej úkol vynést koš "+often,/^Opakované/]),
    ["Přidej úkol napsat Petrovi, že přijdu v 8",/bez hodiny/],["Přidej úkol koupit barvu do projektu Dům",/Nezařazeno/]])
    assert.match(readTaskCommand(message,TODAY)?.say??"",reply,message);
});

test("other messages are left to the assistant",()=>{
  for(const message of ["Jaké mám úkoly na pátek?","Přidala jsi úkol?","Přidej rodinný úkol vynést koš","Dokonči úkol koupit filtr","Zapamatuj si, že mám úkol","Co je nový úkol?","Nový úkol se mi nezobrazuje","Nový úkol koupit filtr už je hotový?",
    "Chci přidat úkol, jak na to?","Vytvořit úkol nejde","Zapiš do úkolu koupit filtr, že stojí 500 Kč"])
    assert.equal(readTaskCommand(message,TODAY),null,message);
});

test("the answer names the view where the saved task appears",()=>{
  // Half past midnight in Prague is still the day before in UTC.
  const now=new Date("2026-12-31T23:30:00Z"),find=(whenOn,dueOn=null)=>whereToFind({whenOn,dueOn},now);
  assert.match(find(null),/v Doručených/);
  for(const day of ["2027-01-01","2027-01-02"])assert.match(find(day),/v Mém plánu/,day);
  for(const day of ["2027-01-03","2027-01-08"])assert.match(find(day),/Najdeš ho v Nadcházejících/,day);
  assert.match(find("2027-01-09"),/týden předem/);
  assert.match(find("2027-02-09","2027-01-04"),/Najdeš ho v Nadcházejících/);
});
