import test from "node:test";
import assert from "node:assert/strict";
import {czechDates,resolveRelativeDates,relativeDatesHint,resolvePeriods,periodsHint,conversationPeriods} from "../lib/relative-dates.ts";
import {targetAssistantSystemPrompt} from "../lib/target-assistant-prompt.ts";
import {localSystemPrompt} from "../lib/server-ai-provider.ts";

const SAT=new Date("2026-12-19T12:00:00Z"); // Saturday in Prague
const dates=(text,now=SAT)=>resolveRelativeDates(text,now).map(r=>`${r.phrase}=${r.date}`);

test("příští úterý on Saturday is the nearest Tuesday (issue #553)",()=>{
  assert.deepEqual(dates("Jaké datum bude příští úterý?"),["příští úterý=2026-12-22"]);
});

test("every weekday from every day of the week is 1–7 days ahead",()=>{
  const forms=[["pondělí",1],["úterý",2],["středu",3],["čtvrtek",4],["pátek",5],["sobotu",6],["neděli",0]];
  for(let i=0;i<7;i++){
    const now=new Date(Date.UTC(2026,11,14+i,12)); // Mon 14. 12. … Sun 20. 12.
    const dow=now.getUTCDay();
    for(const [form,target] of forms){
      const [r]=resolveRelativeDates(`příští ${form}`,now);
      const ahead=(Date.UTC(...r.date.split("-").map((v,k)=>k===1?v-1:+v))-Date.UTC(2026,11,14+i))/86400000;
      assert.equal(ahead,((target-dow+6)%7)+1,`${form} from ${now.toISOString().slice(0,10)}`);
    }
  }
});

test("v/ve + weekday, dnes, zítra, pozítří, včera, za týden, za N dní",()=>{
  assert.deepEqual(dates("V sobotu v 10 jdeme bruslit"),["V sobotu=2026-12-26"]);
  assert.deepEqual(dates("ve středu ráno"),["ve středu=2026-12-23"]);
  assert.deepEqual(dates("dnes, zítra a pozítří"),["dnes=2026-12-19","zítra=2026-12-20","pozítří=2026-12-21"]);
  assert.deepEqual(dates("včera jsem byl u lékaře"),["včera=2026-12-18"]);
  assert.deepEqual(dates("za týden a za 3 dny"),["za týden=2026-12-26","za 3 dny=2026-12-22"]);
  assert.deepEqual(dates("za dva týdny"),["za dva týdny=2027-01-02"]);
});

test("year boundary and Prague date",()=>{
  assert.deepEqual(dates("příští pátek",new Date("2026-12-30T12:00:00Z")),["příští pátek=2027-01-01"]);
  // 23:30 UTC on 31 Dec is already 1 Jan in Prague
  assert.deepEqual(dates("zítra",new Date("2026-12-31T23:30:00Z")),["zítra=2027-01-02"]);
});

test("no false matches inside words or absolute dates",()=>{
  assert.deepEqual(dates("Dnešní nákup, středověk, sobotní trh, 2. ledna, 1. 3. 2027"),[]);
  assert.deepEqual(dates("v pátku"),[],"locative is not handled, stays with the calendar");
  assert.equal(relativeDatesHint("Kdy bude schůzka 1. 3. 2027?",SAT),"");
});

test("duplicates are reported once and the hint names weekday and date",()=>{
  assert.equal(relativeDatesHint("zítra, opravdu zítra",SAT),"Relativní data z dotazu jsou už přepočtená: „zítra“ = neděle 2026-12-20. Použij přesně tato data, nepočítej je znovu.");
});

test("local system prompt resolves only the user's request, not context",()=>{
  const prompt="Úkoly: Zítra koupit mléko (2026-12-01)\nUser request: Co mám příští úterý?";
  const sys=localSystemPrompt(prompt,SAT);
  assert.match(sys,/„příští úterý“ = úterý 2026-12-22/);
  assert.doesNotMatch(sys,/„Zítra“/);
  assert.match(sys,/^Jsi Lumi, osobní asistent\. Odpovídej česky\. Dnes je sobota 2026-12-19\./);
  assert.doesNotMatch(localSystemPrompt("Ahoj?",SAT),/přepočtená/);
});

test("next-week weekday, explicit dates win, weeks in all forms (tester findings)",()=>{
  const MON=new Date("2026-12-14T12:00:00Z");
  assert.deepEqual(dates("příští týden v úterý",MON),["příští týden v úterý=2026-12-22"]);
  assert.deepEqual(dates("za týden v úterý",MON),["za týden v úterý=2026-12-22"],"no contradicting 'za týden' entry");
  assert.deepEqual(dates("příští týden ve středu",SAT),["příští týden ve středu=2026-12-23"]);
  const SUN=new Date("2026-12-20T12:00:00Z");
  assert.deepEqual(dates("ve čtvrtek 25. 12. v 10:00",SUN),[],"explicit date is left to the model");
  assert.deepEqual(dates("v pátek, 1. 1.",SUN),[]);
  assert.deepEqual(dates("za 1 týden, za jeden týden, za 5 týdnů"),["za 1 týden=2026-12-26","za jeden týden=2026-12-26","za 5 týdnů=2027-01-23"]);
});

test("whitespace inside a phrase is collapsed before it reaches the prompt",()=>{
  const hint=relativeDatesHint("za"+"\n".repeat(20000)+"týden",SAT);
  assert.ok(hint.length<200,`hint length ${hint.length}`);
  assert.match(hint,/„za týden“ = sobota 2026-12-26/);
});

test("review: explicit date after a next-week weekday, past-tense weekday",()=>{
  const MON=new Date("2026-12-14T12:00:00Z");
  assert.deepEqual(dates("za týden v úterý 22. 12.",MON),[],"no partial 'za týden' hint");
  assert.deepEqual(dates("příští týden v úterý 22. 12.",MON),[]);
  assert.deepEqual(dates("za týden",MON),["za týden=2026-12-21"]);
  assert.deepEqual(dates("V úterý jsem byl u lékaře"),[]);
  assert.deepEqual(dates("Ve středu byla porada. Zítra ji shrň."),["Zítra=2026-12-20"]);
  assert.deepEqual(dates("V úterý jsme měli schůzku, příští úterý další"),["příští úterý=2026-12-22"],"příští stays future");
  assert.deepEqual(dates("V úterý jdu k lékaři"),["V úterý=2026-12-22"]);
});

test("chat answers show ISO dates in the Czech form",()=>{
  assert.equal(czechDates("Příští úterý je 2026-12-29."),"Příští úterý je 29. 12. 2026.");
  assert.equal(czechDates("2027-01-03 a 2026-12-30"),"3. 1. 2027 a 30. 12. 2026");
  // Invalid dates, timestamps, longer numbers and hyphenated ranges stay unchanged.
  assert.equal(czechDates("Termín (2026-12-29), pak 2026-12-30!"),"Termín (29. 12. 2026), pak 30. 12. 2026!");
  // A date in prose parentheses is converted; a URL next to it is copied unchanged.
  assert.equal(czechDates("Porada (2026-12-29). Odkaz: https://calendar.example/?range=(2026-12-29) a pak 2026-12-30."),
    "Porada (29. 12. 2026). Odkaz: https://calendar.example/?range=(2026-12-29) a pak 30. 12. 2026.");
  for(const text of ["2026-02-30","2026-13-01","2026-12-29T10:00","12026-12-29","2026-12-29-2026-12-30","id-2026-12-29",
    "https://cal.example/2026-12-29/event","?d=2026-12-29&e=1","report_2026-12-29.pdf","v1.2026-12-29","e\u03012026-12-29",
    "https://calendar.example/?range=(2026-12-29)","report (2026-12-29).pdf","www.example.cz/(2026-12-29)"])
    assert.equal(czechDates(text),text);
});

test("chat date formatting: prose contract and one linear pass",()=>{
  // Words between the date and the extension make it prose by contract (documented in czechDates).
  assert.equal(czechDates("report (2026-12-29) FINAL.pdf"),"report (29. 12. 2026) FINAL.pdf");
  assert.equal(czechDates("(https://x.example/2026-12-29) a 2026-12-30"),"(https://x.example/2026-12-29) a 30. 12. 2026");
  // Long text without URLs: a generous bound that a superlinear URL search on 64 KiB would exceed.
  const text="ab1:".repeat(16384)+" 2026-12-29";
  const start=performance.now();
  assert.ok(czechDates(text).endsWith(" 29. 12. 2026"));
  assert.ok(performance.now()-start<500);
});

test("periods of a question resolve to finished ISO dates",()=>{
  const now=new Date("2026-12-24T12:00:00Z");
  const periods=(text)=>resolvePeriods(text,now).map((i)=>`${i.phrase}=${i.from}..${i.to}`);
  for(const [text,...expected] of [
    ["Kolik to stálo od 1. do 30. listopadu 2025?","od 1. do 30. listopadu 2025=2025-11-01..2025-11-30"],
    ["mezi 4. a 7. listopadem 2025 včetně","mezi 4. a 7. listopadem 2025=2025-11-04..2025-11-07"],
    ["od 28. 12. do 3. 1. 2026","od 28. 12. do 3. 1. 2026=2025-12-28..2026-01-03"],
    ["4.–7. 11. 2025","4.–7. 11. 2025=2025-11-04..2025-11-07"],
    ["za  červen 2026 a v červenci 2026","červen 2026=2026-06-01..2026-06-30","červenci 2026=2026-07-01..2026-07-31"],
    ["tento měsíc a minulý měsíc","tento měsíc=2026-12-01..2026-12-31","minulý měsíc=2026-11-01..2026-11-30"],
    ["v minulém týdnu","minulém týdnu=2026-12-14..2026-12-20"],
    ["letos i loni","letos=2026-01-01..2026-12-31","loni=2025-01-01..2025-12-31"],
    ["za posledních 30 dní","posledních 30 dní=2026-11-25..2026-12-24"],
    // Without a year: the last occurrence, and only in a past-tense sentence.
    ["Co jsem četl v listopadu?","listopadu=2026-11-01..2026-11-30"],
    ["Co jsem četl 28. prosince?","28. prosince=2025-12-28..2025-12-28"],
    ["Co mám v lednu?"],["Schůzka 5. ledna"],
    // Invalid dates, inflected adjectives and version numbers are not periods.
    ["31. listopadu 2025"],["od 7. do 4. listopadu 2025"],["květnová zpráva, dubový stůl"],["verze 1.2.3"],
    // A year named next to the month, or given once for both ends of a range.
    ["Kolik to stálo loni v listopadu?","listopadu=2025-11-01..2025-11-30"],
    ["v listopadu loňského roku","listopadu loňského roku=2025-11-01..2025-11-30"],
    ["Co jsem četl minulý rok v listopadu?","listopadu=2025-11-01..2025-11-30"],
    ["od října do prosince 2025","od října do prosince 2025=2025-10-01..2025-12-31"],
    ["Co jsem četl od prosince do ledna?","od prosince do ledna=2025-12-01..2026-01-31"],
    ["od 5. ledna 2025 do 7. února","od 5. ledna 2025 do 7. února=2025-01-05..2025-02-07"],
    ["1-5. listopadu 2025","1-5. listopadu 2025=2025-11-01..2025-11-05"],
    ["Co jsem četl od 1. listopadu do dneška?","od 1. listopadu=2026-11-01..2026-12-24"],
    // Unclear: no period at all rather than a wrong one.
    ["Četl jsem v listopadu víc než loni?"],["Co jsem četl v říjnu a listopadu 2025?"],
    ["Co jsem četl 4. 11. 25?"],["Co jsem četl v listopadu 1999?"],["Co jsem četl předloni v listopadu?"],
    ["Co jsem četl 1. listopadu a 2. prosince?"],["Porovnej 1. 11. 2024 a 1. 11. 2025"],
    ["Co jsem četl koncem listopadu?"],["Co jsem četl od listopadu do 5. prosince?"],
    ["Co jsem si naplánoval na 5. ledna?"],
  ]) assert.deepEqual(periods(text),expected,text);
  assert.deepEqual(resolvePeriods("minulý měsíc",new Date("2027-01-05T12:00:00Z")).map((i)=>i.from),["2026-12-01"]);
  assert.equal(periodsHint("minulý měsíc",now),
    "Období z dotazu jsou už přepočtená: „minulý měsíc“ = od 2026-11-01 do 2026-11-30. Použij přesně tato data, nepočítej je znovu.");
  assert.equal(periodsHint("Co mám dnes?",now),"");
});

test("target chat prompt: tool rules and periods only with tools",()=>{
  const now=new Date("2026-12-24T12:00:00Z"),context='{"tasks":[{"title":"minulý měsíc"}]}';
  const plain=targetAssistantSystemPrompt("Kolik to bylo minulý měsíc?",context,now,false);
  const tools=targetAssistantSystemPrompt("Kolik to bylo minulý měsíc?",context,now,true);
  assert.doesNotMatch(plain,/nástroj|Období z dotazu/);
  assert.match(tools,/hned zavolej nejvhodnější nástroj/);
  assert.match(tools,/„minulý měsíc“ = od 2026-11-01 do 2026-11-30/);
  assert.doesNotMatch(targetAssistantSystemPrompt("Co mám?",context,now,true),/Období z dotazu/,"data never resolve periods");
  for(const prompt of [plain,tools])assert.ok(prompt.endsWith("\nBEGIN DATA JSON\n"+context+"\nEND DATA JSON"));
});

test("a follow-up question keeps, replaces or moves the period it refers to",()=>{
  const now=new Date("2026-12-24T12:00:00Z");
  const range=(...questions)=>{
    const last=questions.pop();
    const {hint,inherited}=conversationPeriods(questions.map(question=>({question,at:now})),last,now);
    return (inherited?"~":"")+(hint.match(/od (\S+) do (\d{4}-\d{2}-\d{2})/)?.slice(1).join("..")??"");
  };
  const november="Co jsem četl v listopadu?";
  assert.equal(range(november),"2026-11-01..2026-11-30");
  assert.equal(range(november,"A o dopravě?"),"~2026-11-01..2026-11-30");
  assert.equal(range(november,"A v říjnu?"),"2026-10-01..2026-10-31","no past-tense verb needed any more");
  assert.equal(range(november,"A v říjnu?","A o dopravě?"),"~2026-10-01..2026-10-31");
  assert.equal(range(november,"A loni?"),"2025-11-01..2025-11-30");
  assert.equal(range(november,"Co jsem četl loni celkem?"),"2025-01-01..2025-12-31");
  assert.equal(range("Co jsem četl v únoru 2024?","A loni?"),"2025-02-01..2025-02-28");
  for(const [expected,...turns] of [
    // A new question, a plan or a time we cannot resolve never gets an older or a past period.
    ["","Co mám dnes?","A v lednu?"],["",november,"Co mám v lednu?"],["",november,"Kdy mám 5. ledna schůzku?"],
    ["",november,"Mám něco 28. prosince?"],["",november,"A co mám v lednu?"],["",november,"Co mám zítra?","A v lednu?"],
    ["","Co mám v lednu 2027?","A v únoru?"],["","Kolik mám úkolů tento měsíc?","A v lednu?"],
    ["",november,"Jaké mám projekty?"],["",november,"A kolik mi zbývá na knihy?"],["",november,"Kolik mi zbývá?","A na knihy?"],
    ["",november,"A předloni?"],["",november,"A v roce 2024?"],["",november,"A včera?"],["",november,"A koncem října?"],
    ["",november,"A druhý týden v říjnu?"],["",november,"A celkem za rok?"],["",november,"A v říjnu víc než loni?"],
    ["",november,"A koncem října?","A o dopravě?"],["",november,"A předloni?","A o dopravě?"],["",november,"A loni v létě?"],
    // The year of the conversation and several periods at once.
    ["2024-10-01..2024-10-31","Co jsem četl v listopadu 2024?","A v říjnu?"],
    ["2025-12-01..2025-12-31","Co jsem četl v listopadu 2025?","A v prosinci?"],
    ["2025-10-01..2025-10-31",november,"A loni?","A v říjnu?"],
    ["2025-11-01..2025-11-30",november,"A loni o dopravě?"],["2025-01-01..2025-12-31",november,"A celkem loni?"],
    ["2025-10-01..2025-10-31","Co jsem četl v říjnu a v listopadu?","A loni?"],
    ["2026-12-14..2026-12-20",november,"A minulý týden?"],["~2026-11-01..2026-11-30",november,"Zkontroluj to znovu."],
    ["2025-10-01..2025-10-31",november,"A v říjnu loni?"],["2025-10-05..2025-10-05",november,"A 5. října loni?"],
    ["~2024-11-01..2024-11-30","Co jsem četl v listopadu 2024?","A kolik jsem toho četl o dopravě?"],
    ["2024-10-01..2024-10-31","Co jsem četl v listopadu 2024?","A co jsem četl v říjnu?"],
    // Not sure means no hint: other verbs, missing diacritics, vague times, the turn of the year.
    ...["A kolik přečtu v lednu?","A kdy půjdu v lednu k lékaři?","A nemám něco 5. ledna?","A připomeň mi to 5. ledna",
      "A co plánuju?","a v rijnu?","a za zari?","a vcera?","a zitra?","a tento tyden?","A naposledy?","A kdy jsem poprvé četl noviny?",
      "A předtím?","A za říjnové knihy?","A za dnešek?","A o prázdninách?","A za celou dobu?","A kolik toho letos přečtu?",
      "Kdy znovu pojedu do Prahy?"].map(turn=>["",november,turn]),
    // The same after a round of attempts to break it.
    ...["A v lednu pojedeme do Itálie?","A 5. ledna letíme v kolik?","A 28. prosince přijede babička?","A co v lednu plánuju?",
      "A na čem pracuju?","A s kým obědvám?","A za kolik pojedu?","A za další?","A v desátém?","A za půlrok?","A za advent?",
      "A kolik jsem toho četl doteď?","Kolik to bylo loni?"].map(turn=>["",november,turn]),
    ["","Co jsem si naplánoval na tento týden?","A v lednu?"],["","Jsem tento týden v Praze?","A 5. ledna?"],
    ["2026-01-01..2026-01-31","Co jsem četl letos?","A v lednu?"],["2026-11-01..2026-11-30",november,"Kolik mě to stálo minulý měsíc?"],
    ["2025-10-01..2025-10-31",november,"Kolik to bylo v říjnu 2025?"],["",november,"Kolik to bylo v říjnu?"],
    ["","Co mám tento týden?","A minulý týden?","A v lednu?"],["","Co jsem četl o Vánocích?","A o dopravě?","A loni?"],
    ["",november,"Děkuju.","A loni?"],["","Co jsem četl loni v létě?","A letos?"],["","Co jsem četl loni?","A od října?"],
    ["","Co jsem četl tento měsíc?","A 27. prosince?"],["","Co jsem četl v listopadu 2025?","Díky.","A co jsem četl v říjnu?"],
    ["2026-10-01..2026-10-31",november,"A v říjnu o dopravě?"],["2026-10-01..2026-10-15",november,"A od 1. do 15. října?"],
    ["2026-10-01..2026-10-31",november,"A říjen?"],
    ["","Co jsem dělal 28. prosince?","A 5. ledna?"],["","Co jsem četl od prosince 2024 do ledna 2025?","A v prosinci?"],
    ["","Co jsem četl koncem října?","A loni?"],["2025-01-01..2025-12-31","Co jsem četl?","A loni?"],
  ])assert.equal(range(...turns),expected,turns.join(" → "));
  // Resolved against the day it was asked.
  assert.match(conversationPeriods([{question:"Co jsem četl tento měsíc?",at:new Date("2026-11-30T22:30:00Z")}],"A o dopravě?",
    new Date("2026-11-30T23:10:00Z")).hint,/od 2026-11-01 do 2026-11-30/);
  // Without history the prompt is exactly the single-question one.
  assert.equal(conversationPeriods([],november,now).hint,periodsHint(november,now));
  const prompt=targetAssistantSystemPrompt("A o dopravě?","{}",now,true,[{question:november,at:now}]);
  assert.match(prompt,/Starší zprávy slouží jen k pochopení.*Pokud poslední dotaz navazuje.*„listopadu“ = od 2026-11-01/);
  assert.doesNotMatch(targetAssistantSystemPrompt("A o dopravě?","{}",now,true),/Starší zprávy|Období z dotazu/);
});

test("a question over 500 characters neither gives nor takes a period, and six long ones stay fast", async () => {
  const { conversationPeriods, periodsHint } = await import("../lib/relative-dates.ts");
  const now = new Date("2026-12-24T12:00:00Z");
  const asked = "Kolik jsem utratil v listopadu?", long = asked + " " + "x".repeat(500);
  const hint = (earlier, question) => conversationPeriods(earlier.map((text) => ({ question: text, at: now })), question, now);
  assert.equal(hint([asked], "A za dopravu?").inherited, true);
  assert.deepEqual(hint([long], "A za dopravu?"), { hint: "", inherited: false });
  assert.deepEqual(hint([asked, long], "A za dopravu?"), { hint: "", inherited: false });
  assert.deepEqual(hint([asked], long), { hint: periodsHint(long, now), inherited: false });
  assert.equal(hint([], long).hint, periodsHint(long, now), "the first question is not limited");
  for (const part of ["od 1. do ", "listopadu ", "1. 1. ", "za ", "a "]) {
    const full = part.repeat(2000).slice(0, 2000), started = performance.now();
    hint(Array(5).fill(full), full);
    const many = performance.now() - started;
    assert.ok(many < 500, `${part}: ${many} ms`);
  }
});
