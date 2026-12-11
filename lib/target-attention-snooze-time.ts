/** The timed-snooze fallback uses the device's local calendar, not UTC. */
export const SNOOZE_MAX_MS=30*86_400_000;
export function tomorrowMorning(now:number):number{
  const date=new Date(now);
  date.setDate(date.getDate()+1);
  date.setHours(8,0,0,0);
  return date.getTime();
}
export function validSnoozeTime(until:number|null,now:number):boolean{
  return until!==null&&Number.isFinite(until)&&until>now&&until<=now+SNOOZE_MAX_MS;
}
