/** #532: pure helpers and copy of the task quick actions (one-tap completion square, When popover and
 * guarded Undo) on Home, Today/Upcoming and the tasks of a project detail. No DOM, clock or network:
 * the authorized writes stay in the My Plan status/When clients, the server stays the only authority. */
import {sentence,type WhenPopoverLanguage} from "./target-when-popover-copy";

/** D1: how long a completed row stays visible (as a non-actionable check) beside its Undo toast. */
export const QUICK_LINGER_MS=8000;

/** A completed row that briefly stays in its list group after the re-read dropped it. */
export type QuickLinger<T>={task:T;group:string;until:number};

/** Rows of one list group plus the lingering completed rows of THAT group that the fresh list no longer
 * contains (appended at the end, as in My Plan). Expired lingers are ignored. Order of `tasks` is kept. */
export function mergeLingering<T extends {taskId:string}>(tasks:readonly T[],lingering:readonly QuickLinger<T>[],
  group:string,now:number):T[]{
  const shown=new Set(tasks.map(task=>task.taskId));
  const extra=lingering.filter(l=>l.group===group&&l.until>now&&!shown.has(l.task.taskId)).map(l=>l.task);
  return extra.length?[...tasks,...extra]:[...tasks];
}

/** What a tap on the square of a task does. A held (unconfirmed) command is re-sent unchanged; a row
 * that is lingering as completed is inert; otherwise a fresh completion is prepared. Never an opposite
 * command derived from a possibly stale row. */
export type QuickSquareIntent="complete"|"retry"|"retry-undo"|"inert";
export function quickSquareIntent(input:{heldComplete:boolean;heldUndo:boolean;lingering:boolean;busy:boolean}):QuickSquareIntent{
  if(input.busy)return "inert";
  if(input.heldComplete)return "retry";
  if(input.heldUndo)return "retry-undo";
  if(input.lingering)return "inert";
  return "complete";
}

/** Writable signal for rows whose DTO carries no role: private Area tasks belong to the actor, and a
 * shared task can only be assigned to an editor/admin (store trigger), so `assignedToMe` implies write.
 * Unassigned shared tasks stay read-only here (the viewer case); the server re-checks every write. */
export function quickRowWritable(task:{areaKind:"private"|"shared";assignedToMe?:boolean}):boolean{
  return task.areaKind==="private"||task.assignedToMe===true;
}

export type QuickCopy={
  completeTask:(title:string)=>string;retryComplete:(title:string)=>string;retryUndo:(title:string)=>string;
  completedRow:string;completed:(title:string)=>string;reopened:(title:string)=>string;undo:string;undoRetry:string;
  close:string;uncertain:(title:string)=>string;undoUncertain:(title:string)=>string;
  waiting:string;
  whenUncertain:(title:string)=>string;whenRetry:string;stale:string;failed:string;signedOut:string;
  whenSaved:(title:string,what:string)=>string;
};
const cs:QuickCopy={
  completeTask:t=>"Dokončit úkol: "+t,
  retryComplete:t=>"Zopakovat dokončení úkolu: "+t,
  retryUndo:t=>"Zopakovat vrácení dokončení úkolu: "+t,
  completedRow:"Dokončeno",
  completed:t=>sentence("Úkol dokončen: "+t),
  reopened:t=>sentence("Úkol znovu otevřen: "+t),
  undo:"Zpět",undoRetry:"Zkusit vrátit znovu",close:"Zavřít",
  waiting:"Akce čeká na dokončení právě probíhající změny.",
  uncertain:t=>sentence("Výsledek dokončení úkolu „"+t+"“ není jistý")+" Zopakujte přesně stejný příkaz.",
  undoUncertain:t=>sentence("Výsledek vrácení úkolu „"+t+"“ není jistý")+" Zopakujte stejné vrácení.",
  whenUncertain:t=>sentence("Výsledek plánování úkolu „"+t+"“ není jistý")+" Zopakujte přesně stejný příkaz.",
  whenRetry:"Ověřit uložením znovu",
  stale:"Údaje se mezitím změnily, zkuste to znovu.",
  failed:"Změnu se nepodařilo uložit.",
  signedOut:"Přístup se změnil. Změna nebyla provedena.",
  whenSaved:(t,what)=>sentence(t)+" "+what,
};
const en:QuickCopy={
  completeTask:t=>"Complete task: "+t,
  retryComplete:t=>"Retry completing task: "+t,
  retryUndo:t=>"Retry undoing the completion of task: "+t,
  completedRow:"Completed",
  completed:t=>sentence("Task completed: "+t),
  reopened:t=>sentence("Task reopened: "+t),
  undo:"Undo",undoRetry:"Retry Undo",close:"Close",
  waiting:"This action is queued until the current change finishes.",
  uncertain:t=>sentence("Completing “"+t+"” has an uncertain outcome")+" Retry the exact same command.",
  undoUncertain:t=>sentence("Undoing “"+t+"” has an uncertain outcome")+" Retry the same Undo.",
  whenUncertain:t=>sentence("Scheduling “"+t+"” has an uncertain outcome")+" Retry the exact same command.",
  whenRetry:"Retry the same command",
  stale:"The data changed meanwhile, try again.",
  failed:"The change could not be saved.",
  signedOut:"Access changed. Nothing was changed.",
  whenSaved:(t,what)=>sentence(t)+" "+what,
};
export const quickCopy=(language:WhenPopoverLanguage):QuickCopy=>language==="cs"?cs:en;
/** Whether a read/privacy failure actually removed a still-reachable Undo. An uncertain original
 * command is a retry, not an Undo; an unconfirmed reverse command is still an Undo. */
export function undoAvailable(copy:QuickCopy,toastLabels:readonly string[],heldStatusUndo:boolean,heldWhenUndo:boolean):boolean{
  return heldStatusUndo||heldWhenUndo||toastLabels.some(label=>label===copy.undo||label===copy.undoRetry);
}
