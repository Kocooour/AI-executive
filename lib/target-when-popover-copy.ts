/** Czech and English copy of the When popover, project completion and Someday group. */
import type {DeferSuggestion} from "./target-defer-suggestion";

export type WhenPopoverLanguage="cs"|"en";
const MONTHS_CS=["ledna","února","března","dubna","května","června","července","srpna","září","října","listopadu","prosince"];
const MONTH_NAMES_CS=["Leden","Únor","Březen","Duben","Květen","Červen","Červenec","Srpen","Září","Říjen","Listopad","Prosinec"];
const WD_CS=["po","út","st","čt","pá","so","ne"];
const WD_CS_LONG=["pondělí","úterý","středa","čtvrtek","pátek","sobota","neděle"];
const WD_EN=["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
/** Ends a clause with exactly one terminal punctuation mark (a short date already ends with ".", a title may end with "?"). */
export function sentence(text:string):string{const t=text.trimEnd();return /[.!?…]$/.test(t)?t:t+".";}
function csTasksDone(n:number):string{return n===1?"Dokončen i 1 úkol.":n>=2&&n<=4?`Dokončeny i ${n} úkoly.`:`Dokončeno i ${n} úkolů.`;}
const parts=(day:string)=>{const d=new Date(day+"T12:00:00.000Z");
  return {y:d.getUTCFullYear(),m:d.getUTCMonth(),d:d.getUTCDate(),wd:(d.getUTCDay()+6)%7};};
export const whenWeekdays=(l:WhenPopoverLanguage)=>l==="cs"?WD_CS:WD_EN;
/** "čt 10. 12." / "Thu 10 Dec" */
export function shortDay(day:string,l:WhenPopoverLanguage):string{
  const p=parts(day);
  return l==="cs"?`${WD_CS[p.wd]} ${p.d}. ${p.m+1}.`
    :`${WD_EN[p.wd]} ${p.d} ${["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][p.m]}`;
}
export function longDay(day:string,l:WhenPopoverLanguage):string{
  const p=parts(day);
  return l==="cs"?`${WD_CS_LONG[p.wd]} ${p.d}. ${MONTHS_CS[p.m]} ${p.y}`
    :new Intl.DateTimeFormat("en-GB",{weekday:"long",day:"numeric",month:"long",year:"numeric",timeZone:"UTC"})
      .format(new Date(day+"T12:00:00.000Z"));
}
export function monthLabel(day:string,l:WhenPopoverLanguage):string{
  const p=parts(day);
  return l==="cs"?`${MONTH_NAMES_CS[p.m]} ${p.y}`:new Intl.DateTimeFormat("en-GB",{month:"long",year:"numeric",timeZone:"UTC"}).format(new Date(day+"T12:00:00.000Z"));
}

export type WhenCopy={
  trigger:(title:string)=>string;dialog:(title:string)=>string;gridLabel:string;
  next:string;back:string;someday:string;somedayNow:string;remove:string;close:string;
  today:string;tomorrow:string;current:string;due:string;afterDue:string;
  markToday:string;markTomorrow:string;markCurrent:string;markDue:string;markAfterDue:string;markLumi:string;
  lumi:string;lumiLoading:string;lumiNone:string;lumiApply:string;
  lumiReason:(s:DeferSuggestion)=>string;lumiNoCalendar:string;
  overdueTitle:(due:string)=>string;overdueConfirm:string;overdueCancel:string;
  deadlineStays:(due:string)=>string;
  saved:(day:string)=>string;savedSomeday:string;savedNone:string;savedLumi:(day:string)=>string;
  undo:string;failed:string;stale:string;
  /** project write whose outcome is unknown (503/429/offline after the request left) */
  projectUncertain:string;projectRetry:string;projectUndoFailed:string;projectUndoUncertain:string;undoRetry:string;
  /** project completion */
  completeProject:(title:string)=>string;reopenProject:(title:string)=>string;
  /** Circle label while an unconfirmed command is held: the click re-sends exactly that command. */
  retryProjectAction:(kind:"complete"|"reopen"|"undo",title:string)=>string;
  /** Accessible name of the row's retry button: its visible text plus the project title. */
  retryButtonName:(label:string,title:string)=>string;
  projectOpenTasks:(n:number)=>string;completeWithTasks:string;cancel:string;
  projectTooMany:(n:number)=>string;projectTooManyNow:string;projectCompleted:(title:string)=>string;projectCompletedMessage:(title:string,tasks:number)=>string;projectTasksCompleted:(n:number)=>string;
  projectReopened:string;projectAutoReopened:string;
  /** Someday group */
  somedayGroup:string;somedayEmpty:string;somedayLoading:string;somedayExpand:string;somedayCollapse:string;somedayUnavailable:string;
  scheduleAction:(title:string)=>string;
};
const cs:WhenCopy={
  trigger:t=>"Naplánovat: "+t,dialog:t=>"Kdy: "+t,gridLabel:"Dny měsíce",
  next:"Další měsíc",back:"Předchozí měsíc",someday:"Někdy",somedayNow:"Někdy (nastaveno)",remove:"Odebrat Kdy",close:"Zavřít",
  today:"dnes",tomorrow:"zítra",current:"nyní naplánováno",due:"termín",afterDue:"po termínu",
  markToday:"Dnes",markTomorrow:"Zítra",markCurrent:"Naplánováno",markDue:"Termín",markAfterDue:"Po termínu",markLumi:"Návrh Lumi",
  lumi:"✦ Nejbližší vhodný termín",lumiLoading:"Lumi hledá vhodný den…",lumiNone:"Lumi teď žádný vhodný den nenašla.",lumiApply:"Použít",
  lumiReason:s=>{
    const day=shortDay(s.params.day,"cs");
    const basis=s.basis==="load+calendar"?"volno podle čerstvého kalendáře":"bez kalendáře, jen podle zátěže úkolů";
    if(s.reason==="beforeDue")return `${day} – první den s volnou kapacitou před termínem (${basis}).`;
    if(s.reason==="noDue")return `${day} – nejbližší den s volnou kapacitou (${basis}).`;
    return `${day} – před termínem se nic nevejde, nejbližší volný den po termínu (${basis}).`;
  },
  lumiNoCalendar:"bez kalendáře",
  overdueTitle:d=>`Po termínu (${d})`,overdueConfirm:"Přesto naplánovat",overdueCancel:"Zrušit",
  deadlineStays:d=>`Termín zůstává ${sentence(d)} Odložení mění jen Kdy.`,
  saved:d=>sentence(`Naplánováno na ${d}`),savedSomeday:"Přesunuto do Někdy.",savedNone:"Kdy odebráno.",savedLumi:d=>`Naplánováno na ${d} podle návrhu Lumi.`,
  undo:"Zpět",failed:"Změnu se nepodařilo uložit.",stale:"Údaje se mezitím změnily, zkuste to znovu.",
  projectUncertain:"Výsledek ukládání není jistý. Zopakujte přesně stejný příkaz.",projectRetry:"Ověřit uložením znovu",
  projectUndoFailed:"Vrácení se teď nepodařilo, zkuste to znovu.",projectUndoUncertain:"Výsledek vrácení není jistý. Zopakujte stejné vrácení.",undoRetry:"Zkusit vrátit znovu",
  completeProject:t=>"Dokončit projekt: "+t,reopenProject:t=>"Znovu otevřít projekt: "+t,
  retryProjectAction:(k,t)=>(k==="complete"?"Zopakovat dokončení projektu: ":k==="reopen"?"Zopakovat znovuotevření projektu: ":"Zopakovat vrácení dokončení projektu: ")+t,
  retryButtonName:(l,t)=>`${l}: ${t}`,
  projectOpenTasks:n=>n===1?"Projekt má 1 otevřený úkol.":n>=2&&n<=4?`Projekt má ${n} otevřené úkoly.`:`Projekt má ${n} otevřených úkolů.`,
  completeWithTasks:"Dokončit i úkoly",cancel:"Zrušit",
  projectTooMany:n=>`Projekt má ${n} otevřených úkolů. Najednou lze dokončit nejvýše 200, dokončete část úkolů ručně.`,
  projectTooManyNow:"Projekt má víc než 200 otevřených úkolů. Najednou lze dokončit nejvýše 200, dokončete část úkolů ručně.",
  projectCompleted:t=>"Projekt dokončen: "+t,projectCompletedMessage:(t,n)=>sentence("Projekt dokončen: "+t)+(n>0?" "+csTasksDone(n):""),projectTasksCompleted:csTasksDone,
  projectReopened:"Projekt znovu otevřen.",projectAutoReopened:"Projekt byl znovu otevřen, protože do něj přibyl úkol.",
  somedayGroup:"Někdy",somedayEmpty:"Nic v Někdy.",somedayLoading:"Načítám Někdy…",somedayExpand:"Zobrazit Někdy",somedayCollapse:"Skrýt Někdy",somedayUnavailable:"Někdy se teď nepodařilo načíst.",
  scheduleAction:t=>"Naplánovat: "+t,
};
const en:WhenCopy={
  trigger:t=>"Schedule: "+t,dialog:t=>"When: "+t,gridLabel:"Days of the month",
  next:"Next month",back:"Previous month",someday:"Someday",somedayNow:"Someday (selected)",remove:"Remove When",close:"Close",
  today:"today",tomorrow:"tomorrow",current:"currently planned",due:"deadline",afterDue:"after the deadline",
  markToday:"Today",markTomorrow:"Tomorrow",markCurrent:"Planned",markDue:"Deadline",markAfterDue:"After deadline",markLumi:"Lumi suggestion",
  lumi:"✦ Nearest suitable day",lumiLoading:"Lumi is looking for a suitable day…",lumiNone:"Lumi found no suitable day right now.",lumiApply:"Use",
  lumiReason:s=>{
    const day=shortDay(s.params.day,"en");
    const basis=s.basis==="load+calendar"?"free time per the fresh calendar":"no calendar, task load only";
    if(s.reason==="beforeDue")return `${day} – the first day with free capacity before the deadline (${basis}).`;
    if(s.reason==="noDue")return `${day} – the nearest day with free capacity (${basis}).`;
    return `${day} – nothing fits before the deadline, the nearest free day after it (${basis}).`;
  },
  lumiNoCalendar:"no calendar",
  overdueTitle:d=>`After the deadline (${d})`,overdueConfirm:"Schedule anyway",overdueCancel:"Cancel",
  deadlineStays:d=>`The deadline stays ${sentence(d)} Postponing only changes When.`,
  saved:d=>sentence(`Scheduled for ${d}`),savedSomeday:"Moved to Someday.",savedNone:"When removed.",savedLumi:d=>`Scheduled for ${d} as suggested by Lumi.`,
  undo:"Undo",failed:"The change could not be saved.",stale:"The data changed meanwhile, try again.",
  projectUncertain:"The save outcome is uncertain. Retry the exact same command.",projectRetry:"Retry the same command",
  projectUndoFailed:"Undo did not go through right now, try again.",projectUndoUncertain:"The Undo outcome is uncertain. Retry the same Undo.",undoRetry:"Retry Undo",
  completeProject:t=>"Complete project: "+t,reopenProject:t=>"Reopen project: "+t,
  retryProjectAction:(k,t)=>(k==="complete"?"Retry completing project: ":k==="reopen"?"Retry reopening project: ":"Retry undoing the completion of project: ")+t,
  retryButtonName:(l,t)=>`${l}: ${t}`,
  projectOpenTasks:n=>n===1?"The project has 1 open task.":`The project has ${n} open tasks.`,
  completeWithTasks:"Complete tasks too",cancel:"Cancel",
  projectTooMany:n=>`The project has ${n} open tasks. At most 200 can be completed at once, complete some manually.`,
  projectTooManyNow:"The project has more than 200 open tasks. At most 200 can be completed at once, complete some manually.",
  projectCompleted:t=>"Project completed: "+t,projectCompletedMessage:(t,n)=>sentence("Project completed: "+t)+(n>0?" "+(n===1?"1 task completed too.":`${n} tasks completed too.`):""),projectTasksCompleted:n=>n===1?"1 task completed too.":`${n} tasks completed too.`,
  projectReopened:"Project reopened.",projectAutoReopened:"The project was reopened because a task was added.",
  somedayGroup:"Someday",somedayEmpty:"Nothing in Someday.",somedayLoading:"Loading Someday…",somedayExpand:"Show Someday",somedayCollapse:"Hide Someday",somedayUnavailable:"Someday could not be loaded right now.",
  scheduleAction:t=>"Schedule: "+t,
};
export const whenCopy=(l:WhenPopoverLanguage):WhenCopy=>l==="cs"?cs:en;
