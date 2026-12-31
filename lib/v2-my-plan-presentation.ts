import type {MyPlanSliceFilter,MyPlanSlicePage} from "./target-staging-my-plan-client";

/** Presentation only: an exact count of the already-authorized current
 * Today-and-earlier bucket. Never treat a partial page as a total. */
export function myPlanTitleCount(page:MyPlanSlicePage,date:string|null,today:string,filter:MyPlanSliceFilter):number|null {
  if(date===null||date!==today||page.evaluationDate!==date||page.areaFilter!==filter||page.today.hasMore)return null;
  return page.today.tasks.length>0?page.today.tasks.length:null;
}

/** The legacy deadline semantics: overdue is danger, due through tomorrow
 * is warning. Personal planning dates alone never change the contour. */
export function myPlanDeadlineTone(dueOn:string|null,today:string):"plain"|"warning"|"danger" {
  if(dueOn===null)return "plain";
  if(dueOn<today)return "danger";
  const tomorrow=new Date(today+"T12:00:00.000Z");
  tomorrow.setUTCDate(tomorrow.getUTCDate()+1);
  return dueOn<=tomorrow.toISOString().slice(0,10)?"warning":"plain";
}

/** Short day of a row: no weekday, the year only when the day is far enough to be ambiguous. */
export function myPlanRowDay(day:string,today:string,locale:string):string {
  const far=Math.abs(Date.parse(day+"T12:00:00Z")-Date.parse(today+"T12:00:00Z"))>180*86_400_000;
  return new Intl.DateTimeFormat(locale,{timeZone:"UTC",day:"numeric",month:locale.startsWith("cs")?"numeric":"short",
    ...(far?{year:"numeric" as const}:{})}).format(new Date(day+"T12:00:00Z"));
}

export type MyPlanRowMeta={kind:"overdue"|"today"|"tomorrow"|"due"|"planned";day:string};
/** The single fact shown at the end of a row. A deadline always wins over the personal day; the
 * personal day appears only when the section heading does not already say it (moved from earlier). */
export function myPlanRowMeta(task:{dueOn:string|null;whenOn:string|null},shownDay:string,today:string):MyPlanRowMeta|null {
  if(task.dueOn!==null){
    if(task.dueOn<today)return {kind:"overdue",day:task.dueOn};
    if(task.dueOn===today)return {kind:"today",day:task.dueOn};
    const tomorrow=new Date(today+"T12:00:00.000Z");
    tomorrow.setUTCDate(tomorrow.getUTCDate()+1);
    return {kind:task.dueOn===tomorrow.toISOString().slice(0,10)?"tomorrow":"due",day:task.dueOn};
  }
  return task.whenOn!==null&&task.whenOn<shownDay?{kind:"planned",day:task.whenOn}:null;
}

/** Tasks of the title count whose square carries an attention contour. */
export const myPlanWatchedCount=(tasks:readonly {dueOn:string|null}[],today:string):number=>
  tasks.filter(task=>myPlanDeadlineTone(task.dueOn,today)!=="plain").length;
