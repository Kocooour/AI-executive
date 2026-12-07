// "✦ Nejbližší vhodný termín": Lumi's single, explainable day suggestion for the When popover.
// Pure and deterministic: no clock, React, storage or network. `today` is an input (local
// YYYY-MM-DD). Semantics are taken from lib/defer-suggestion.ts (busy day = 4 tasks, scan from
// tomorrow, never beyond the deadline when avoidable) but computed ONLY from the authorized target
// day loads (own work by the actor's own When; other members' and unassigned shared tasks by their
// shared deadline only, G-A2). No legacy entities, no fallback.
export const BUSY_DAY_TASKS=4;
export const DEFER_HORIZON_DAYS=35;
/** A free calendar window counts only from 30 minutes (same as the Calendar capacity helper). */
export const MIN_FREE_MINUTES=30;

export type DeferDayLoad={day:string;own:number;shared:number};
export type DeferCalendar=
  | {state:"fresh";freeMinutesByDay:Readonly<Record<string,number>>}
  | {state:"stale"|"disconnected"|"unknown"};
export type DeferSuggestionInput={
  today:string;dueOn:string|null;loads:readonly DeferDayLoad[];calendar:DeferCalendar;
  horizonDays?:number;
  /** The task's current When day: never suggested (applying it would be a silent no-op). */
  currentWhenOn?:string|null;
};
export type DeferSuggestion={
  day:string;
  /** "load" never claims free time; "load+calendar" only with a fresh calendar covering that day. */
  basis:"load"|"load+calendar";
  /** True when no suitable day exists on or before the deadline (or it already passed). */
  afterDueOn:boolean;
  reason:"beforeDue"|"noDue"|"afterDue";
  params:{day:string;dueOn:string|null;count:number};
};

const DAY=/^\d{4}-\d{2}-\d{2}$/;
const valid=(day:unknown):day is string=>{
  if(typeof day!=="string"||!DAY.test(day))return false;
  const d=new Date(day+"T12:00:00.000Z");
  return !Number.isNaN(d.getTime())&&d.toISOString().slice(0,10)===day;
};
export const addDays=(day:string,n:number):string=>{
  const d=new Date(day+"T12:00:00.000Z");d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);
};

export function suggestNearestDay(input:DeferSuggestionInput):DeferSuggestion|null{
  if(!input||!valid(input.today)||!(input.dueOn===null||valid(input.dueOn)))return null;
  const horizon=Math.min(Math.max(Math.trunc(input.horizonDays??DEFER_HORIZON_DAYS),1),90);
  const load=new Map<string,number>();
  for(const l of Array.isArray(input.loads)?input.loads:[]){
    if(!l||!valid(l.day)||!Number.isSafeInteger(l.own)||!Number.isSafeInteger(l.shared)||l.own<0||l.shared<0)return null;
    load.set(l.day,(load.get(l.day)??0)+l.own+l.shared);
  }
  const fresh=input.calendar?.state==="fresh"?input.calendar.freeMinutesByDay:null;
  const eligible=(day:string):{ok:boolean;calendar:boolean}=>{
    if(input.currentWhenOn&&day===input.currentWhenOn)return {ok:false,calendar:false};
    if((load.get(day)??0)>=BUSY_DAY_TASKS)return {ok:false,calendar:false};
    if(fresh&&Object.prototype.hasOwnProperty.call(fresh,day)){
      const minutes=fresh[day];
      return {ok:Number.isFinite(minutes)&&minutes>=MIN_FREE_MINUTES,calendar:true};
    }
    return {ok:true,calendar:false};
  };
  const pick=(from:string,through:string|null):{day:string;calendar:boolean}|null=>{
    for(let i=0;i<horizon;i++){
      const day=addDays(input.today,1+i);
      if(day<from)continue;
      if(through!==null&&day>through)break;
      const e=eligible(day);
      if(e.ok)return {day,calendar:e.calendar};
    }
    return null;
  };
  const tomorrow=addDays(input.today,1);
  const due=input.dueOn;
  const build=(hit:{day:string;calendar:boolean},afterDueOn:boolean,reason:DeferSuggestion["reason"]):DeferSuggestion=>({
    day:hit.day,basis:hit.calendar?"load+calendar":"load",afterDueOn,reason,
    params:{day:hit.day,dueOn:due,count:load.get(hit.day)??0},
  });
  if(due!==null&&due>=tomorrow){
    const before=pick(tomorrow,due);
    if(before)return build(before,false,"beforeDue");
  }
  const free=pick(tomorrow,null);
  if(!free)return null;
  if(due===null)return build(free,false,"noDue");
  // Nothing fits on or before the deadline (or it already passed): the nearest later day,
  // which always needs the explicit overdue confirmation.
  return build(free,free.day>due,free.day>due?"afterDue":"beforeDue");
}
