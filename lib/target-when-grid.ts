// Pure date-grid and gesture helpers of the When popover (no DOM, clock or React).
import {addDays} from "./target-defer-suggestion";

export const WHEN_GRID_DAYS=35;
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
/** `page` 0 is the 5 weeks from the CURRENT week; Dál = +1 page, Zpět never goes below 0. */
export function whenGridDays(today:string,page:number):string[]{
  const first=addDays(weekStart(today),Math.max(0,Math.trunc(page))*WHEN_GRID_DAYS);
  return Array.from({length:WHEN_GRID_DAYS},(_,i)=>addDays(first,i));
}
/** Keyboard move inside the grid; crossing the page edge changes the page. */
export function moveWhenFocus(today:string,page:number,day:string,key:string):{day:string;page:number}|null{
  const delta:Record<string,number>={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7};
  let next:string;
  if(key in delta)next=addDays(day,delta[key]);
  else if(key==="Home")next=weekStart(day);
  else if(key==="End")next=addDays(weekStart(day),6);
  else return null;
  const firstOfGrid=weekStart(today);
  if(next<firstOfGrid)return {day,page};
  const index=Math.floor(((new Date(next+"T12:00:00.000Z").getTime()-
    new Date(firstOfGrid+"T12:00:00.000Z").getTime())/86400000)/WHEN_GRID_DAYS);
  return {day:next,page:Math.max(0,index)};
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
