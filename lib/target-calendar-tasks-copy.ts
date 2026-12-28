/** #573: texts of task suggestions from the calendar and of the manual "Create task" in the Calendar. */
import type {CalendarSuggestion,CalendarTaskWriteFailure} from "./target-calendar-tasks-client";

export type CalendarTasksLanguage="cs"|"en";
export type CalendarTasksCopy={
  badge:string;heading:string;target:string;accept:string;acceptLabel:(title:string)=>string;
  dismiss:string;dismissLabel:(title:string)=>string;why:string;whyLabel:(title:string)=>string;
  repeats:string;onlyThis:string;allRepeats:string;cancel:string;more:(n:number)=>string;
  saving:string;uncertain:string;retry:string;undo:string;close:string;
  accepted:(title:string,day:string)=>string;dismissed:(title:string)=>string;dismissedAll:(title:string)=>string;
  undone:(title:string)=>string;failures:Record<Exclude<CalendarTaskWriteFailure,"uncertain">,string>;
  create:string;createLabel:(title:string)=>string;willCreate:(title:string,day:string)=>string;
  open:string;openLabel:(title:string)=>string;already:string;
};
export const calendarTasksCopy:Record<CalendarTasksLanguage,CalendarTasksCopy>={
  cs:{
    badge:"Návrh Lumi",heading:"Návrhy z kalendáře",target:"Nezařazeno · soukromé",
    accept:"Přidat úkol",acceptLabel:title=>`Přidat úkol: ${title}`,
    dismiss:"Není úkol",dismissLabel:title=>`Není úkol: ${title}`,
    why:"Proč?",whyLabel:title=>`Proč Lumi navrhuje: ${title}`,
    repeats:"Událost se opakuje. Přestat navrhovat:",onlyThis:"Jen tuto",allRepeats:"Všechna opakování",cancel:"Zrušit",
    more:n=>`Zobrazit další (${n})`,
    saving:"Ukládám…",uncertain:"Nevím jistě, jestli se změna uložila.",retry:"Ověřit znovu",undo:"Zpět",close:"Zavřít",
    accepted:(title,day)=>`Úkol „${title}“ je naplánovaný na ${day}.`,
    dismissed:title=>`„${title}“ už nebudu navrhovat.`,
    dismissedAll:title=>`„${title}“ už nebudu navrhovat, ani další opakování.`,
    undone:title=>`Vráceno: „${title}“.`,
    failures:{
      "signed-out":"Přihlášení skončilo. Po přihlášení uvidíte, jestli se změna uložila.",
      "event-changed":"Událost se mezitím změnila. Nic se neuložilo, zobrazuji aktuální podobu.",
      "task-changed":"Úkol se mezitím změnil, proto zůstal zachovaný.",
      conflict:"O události už bylo rozhodnuto jinde. Zobrazuji aktuální stav.",
      busy:"Příliš mnoho změn najednou, nic se neuložilo. Zkuste to za chvíli.",
      refused:"Změnu se nepodařilo potvrdit. Zobrazuji aktuální stav.",
    },
    create:"Vytvořit úkol",createLabel:title=>`Vytvořit úkol: ${title}`,
    willCreate:(title,day)=>`Vznikne soukromý úkol „${title}“ v Nezařazeno na ${day}.`,
    open:"Otevřít úkol",openLabel:title=>`Otevřít úkol: ${title}`,already:"Z této události už je úkol.",
  },
  en:{
    badge:"Lumi suggestion",heading:"Suggestions from the calendar",target:"Unassigned · private",
    accept:"Add task",acceptLabel:title=>`Add task: ${title}`,
    dismiss:"Not a task",dismissLabel:title=>`Not a task: ${title}`,
    why:"Why?",whyLabel:title=>`Why Lumi suggests: ${title}`,
    repeats:"This event repeats. Stop suggesting:",onlyThis:"Only this one",allRepeats:"All repeats",cancel:"Cancel",
    more:n=>`Show more (${n})`,
    saving:"Saving…",uncertain:"It is not certain that the change was saved.",retry:"Check again",undo:"Undo",close:"Close",
    accepted:(title,day)=>`The task “${title}” is planned for ${day}.`,
    dismissed:title=>`“${title}” will not be suggested again.`,
    dismissedAll:title=>`“${title}” and its repeats will not be suggested again.`,
    undone:title=>`Undone: “${title}”.`,
    failures:{
      "signed-out":"You were signed out. After signing in you will see whether the change was saved.",
      "event-changed":"The event has changed meanwhile. Nothing was saved, this is its current form.",
      "task-changed":"The task has changed meanwhile, so it was kept.",
      conflict:"This event was already decided elsewhere. This is the current state.",
      busy:"Too many changes at once, nothing was saved. Try again in a moment.",
      refused:"The change could not be confirmed. This is the current state.",
    },
    create:"Create task",createLabel:title=>`Create task: ${title}`,
    willCreate:(title,day)=>`Creates the private task “${title}” in Unassigned for ${day}.`,
    open:"Open task",openLabel:title=>`Open task: ${title}`,already:"This event is already a task.",
  },
};

const nextDay=(day:string)=>new Date(Date.parse(day+"T12:00:00Z")+86_400_000).toISOString().slice(0,10);
/** "dnes", "zítra" or "pátek 2. ledna"; `today` is the day in the owner's time zone. */
export function calendarTaskDay(day:string,today:string,language:CalendarTasksLanguage):string{
  if(day===today)return language==="cs"?"dnes":"today";
  if(day===nextDay(today))return language==="cs"?"zítra":"tomorrow";
  return new Intl.DateTimeFormat(language==="cs"?"cs-CZ":"en-GB",
    {timeZone:"UTC",weekday:"long",day:"numeric",month:"long"}).format(new Date(day+"T12:00:00Z"));
}
/** The same day after "na": Czech needs the accusative there ("na středu 30. prosince"). */
const ACCUSATIVE:Record<string,string>={"středa":"středu","sobota":"sobotu","neděle":"neděli"};
export const calendarTaskOnDay=(day:string,today:string,language:CalendarTasksLanguage):string=>{
  const text=calendarTaskDay(day,today,language);
  return language==="cs"?text.replace(/^\p{L}+/u,word=>ACCUSATIVE[word]??word):text;
};
export const calendarTaskToday=(now:number,timeZone:string):string=>
  new Intl.DateTimeFormat("sv-SE",{timeZone,year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(now));

/** One sentence why, one where from and when. */
export function calendarSuggestionReason(item:CalendarSuggestion,today:string,timeZone:string,language:CalendarTasksLanguage):string{
  const cs=language==="cs",word=item.reason.word;
  const why=item.reason.kind==="label"
    ?cs?`Název je označený „${word}:“.`:`The title is labelled “${word}:”.`
    :cs?`Název začíná slovem „${word}“.`:`The title starts with “${word}”.`;
  // The time belongs to the event's own day; for an event already under way the day is today.
  const time=item.allDay||calendarTaskToday(Date.parse(item.start),timeZone)!==item.day?""
    :", "+new Intl.DateTimeFormat(cs?"cs-CZ":"en-GB",{timeZone,hour:"2-digit",minute:"2-digit"}).format(new Date(item.start));
  const when=calendarTaskDay(item.day,today,language)+time;
  return why+" "+(item.sourceLabel
    ?cs?`Z kalendáře ${item.sourceLabel}, ${when}.`:`From the calendar ${item.sourceLabel}, ${when}.`
    :cs?`Z kalendáře, ${when}.`:`From the calendar, ${when}.`);
}
