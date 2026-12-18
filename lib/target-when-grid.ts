// Pure date-grid and gesture helpers of the When popover (no DOM, clock or React).
import {addDays} from "./target-defer-suggestion";

export const SWIPE_MIN_DX=56;
export const SWIPE_EDGE_GUARD=24;
const DAY=/^\d{4}-\d{2}-\d{2}$/;
export const validWhenDay=(day:unknown):day is string=>{
  if(typeof day!=="string"||!DAY.test(day))return false;
  const d=new Date(day+"T12:00:00.000Z");
  return !Number.isNaN(d.getTime())&&d.toISOString().slice(0,10)===day;
};
/** Monday of the week containing `day` (the grid is Monday first). */
export function weekStart(day:string):string{
  const wd=new Date(day+"T12:00:00.000Z").getUTCDay(); // 0 = Sunday
  return addDays(day,-((wd+6)%7));
}
/** Calendar-month offset from the browser's current month. Page zero cannot be crossed backwards. */
export function whenMonthPage(today:string,day:string):number{
  return Math.max(0,(Number(day.slice(0,4))-Number(today.slice(0,4)))*12+Number(day.slice(5,7))-Number(today.slice(5,7)));
}
export function whenMonthStart(today:string,page:number):string{
  const d=new Date(today.slice(0,7)+"-01T12:00:00.000Z");
  d.setUTCMonth(d.getUTCMonth()+Math.max(0,Math.trunc(page)));
  return d.toISOString().slice(0,10);
}
function lastOfMonth(today:string,page:number):string{
  return addDays(whenMonthStart(today,page+1),-1);
}
/** Monday-first full calendar month, padded to five or six complete weeks. */
export function whenGridDays(today:string,page:number):string[]{
  const safePage=Math.max(0,Math.trunc(page));
  const first=weekStart(whenMonthStart(today,safePage));
  const last=lastOfMonth(today,safePage);
  const end=addDays(weekStart(last),6);
  const count=Math.max(35,Math.round((Date.parse(end+"T12:00:00Z")-Date.parse(first+"T12:00:00Z"))/86400000)+1);
  return Array.from({length:count},(_,i)=>addDays(first,i));
}
/** Preserve day-of-month where possible; clamp short months and the current-day boundary. */
export function whenPageFocus(today:string,page:number,day:string):string{
  const month=whenMonthStart(today,page),last=lastOfMonth(today,page);
  const candidate=month.slice(0,7)+"-"+String(Math.min(Number(day.slice(8)),Number(last.slice(8)))).padStart(2,"0");
  return candidate<today?today:candidate;
}
export function initialWhenFocus(today:string,whenOn:string|null):{day:string;page:number}{
  if(validWhenDay(whenOn)&&whenOn>=today)return {day:whenOn,page:whenMonthPage(today,whenOn)};
  const tomorrow=addDays(today,1);
  // At month end tomorrow is a disabled adjacent-month cell: keep the current month
  // open and focus today, the remaining selectable day.
  return {day:tomorrow.slice(0,7)===today.slice(0,7)?tomorrow:today,page:0};
}
/** Keyboard moves in calendar days; crossing a month changes the displayed page. */
export function moveWhenFocus(today:string,page:number,day:string,key:string):{day:string;page:number}|null{
  const delta:Record<string,number>={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7};
  let next:string;
  if(Object.hasOwn(delta,key))next=addDays(day,delta[key]);
  else if(key==="Home")next=weekStart(day);
  else if(key==="End")next=addDays(weekStart(day),6);
  else if(key==="PageUp"||key==="PageDown"){
    const nextPage=Math.max(0,page+(key==="PageUp"?-1:1));
    return {day:whenPageFocus(today,nextPage,day),page:nextPage};
  }else return null;
  if(next<today)next=today;
  return {day:next,page:whenMonthPage(today,next)};
}
export type SwipeSample={startX:number;startY:number;x:number;y:number;viewportWidth:number};
/** "open" = a deliberate rightward swipe; "scroll" = vertical intent (never open);
 * "ignore" = started at the screen edge (system gestures); "pending" = undecided. */
export function classifySwipe(s:SwipeSample):"open"|"scroll"|"ignore"|"pending"{
  if(![s.startX,s.startY,s.x,s.y,s.viewportWidth].every(Number.isFinite))return "ignore";
  if(s.startX<SWIPE_EDGE_GUARD||s.startX>s.viewportWidth-SWIPE_EDGE_GUARD)return "ignore";
  const dx=s.x-s.startX,dy=Math.abs(s.y-s.startY);
  if(dy>12&&dy>Math.abs(dx)*0.6)return "scroll";
  if(dx>=SWIPE_MIN_DX&&dy<=dx*0.5)return "open";
  return "pending";
}
