// Turns the Calendar source (already loaded by the app) into the pure suggestion input.
// A calendar that is not fresh, not connected, or unknown NEVER yields capacity: it is reported as such
// and the suggestion then says "bez kalendáře". Working window 08:00-20:00 device time (a first-version
// assumption, documented in UX-UI.md); days are computed for the next 35 days only.
import {calendarSourceCapacity} from "./calendar-source-capacity";
import {addDays,type DeferCalendar} from "./target-defer-suggestion";

export type DeferCalendarFeed={
  fresh:boolean;sourceCount:number;
  events:readonly {start:string;end:string;busy:boolean}[];
};
const at=(day:string,hour:number)=>{
  const [y,m,d]=day.split("-").map(Number);return new Date(y,m-1,d,hour,0,0,0).getTime();
};
export function deferCalendarFromFeed(feed:DeferCalendarFeed|null|undefined,today:string,days=35):DeferCalendar{
  if(!feed||!Number.isSafeInteger(feed.sourceCount))return {state:"unknown"};
  if(feed.sourceCount<=0)return {state:"disconnected"};
  if(!feed.fresh)return {state:"stale"};
  const freeMinutesByDay:Record<string,number>={};
  for(let i=1;i<=days;i++){
    const day=addDays(today,i);
    freeMinutesByDay[day]=Math.round(calendarSourceCapacity(feed.events,at(day,8),at(day,20)).freeHours*60);
  }
  return {state:"fresh",freeMinutesByDay};
}
