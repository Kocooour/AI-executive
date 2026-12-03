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
