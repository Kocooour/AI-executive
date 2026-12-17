/** Helpers for the #529 When popover. No mocking: they drive the real UI. */
import {expect} from "@playwright/test";
import type {Locator,Page} from "@playwright/test";

/** Date text the My Plan row prints for a personal day ("Naplánováno: 7. prosince 2026"). */
export const plannedDayText=(day:string)=>new Intl.DateTimeFormat("cs-CZ",{timeZone:"UTC",
  day:"numeric",month:"long",year:"numeric"}).format(new Date(day+"T12:00:00Z"));

export async function openWhen(page:Page,scope:Locator,title:string){
  await scope.getByRole("button",{name:"Naplánovat: "+title,exact:true}).click();
  const popover=page.getByTestId("target-when-popover");
  await expect(popover).toBeVisible();
  return popover;
}
/** Walk the 5-week pages with Dál until `day` is in the grid, then click it. */
export async function clickWhenDay(popover:Locator,day:string){
  const cell=popover.locator('[data-day="'+day+'"]');
  for(let i=0;i<6&&(await cell.count())===0;i++)await popover.getByTestId("target-when-next").click();
  await expect(cell).toBeVisible();
  await cell.click();
}
/** Open the popover of a row and pick a day; `confirmOverdue` also confirms the after-deadline step. */
export async function pickWhenDay(page:Page,scope:Locator,title:string,day:string,confirmOverdue:"auto"|boolean="auto"){
  const popover=await openWhen(page,scope,title);
  await clickWhenDay(popover,day);
  const overdue=page.getByTestId("target-when-overdue");
  if(confirmOverdue===true||(confirmOverdue==="auto"&&await overdue.isVisible().catch(()=>false)))
    await page.getByTestId("target-when-overdue-confirm").click();
}
export async function removeWhen(page:Page,scope:Locator,title:string){
  const popover=await openWhen(page,scope,title);
  await popover.getByTestId("target-when-remove").click();
}

/** #534: the browser runs in Europe/Prague (playwright.config.ts timezoneId), while the test process
 * may run in UTC (CI). Every expected calendar day is therefore computed in Europe/Prague, never in the
 * process zone: between 22:00/23:00 and 24:00 UTC the two days differ. */
export const BROWSER_TIME_ZONE="Europe/Prague";
let referenceNow=():number=>Date.now();
/** The Europe/Prague calendar day of the instant `ms`, moved by `offset` calendar days (DST-safe). */
export function browserDay(ms:number,offset=0):string{
  const parts=new Intl.DateTimeFormat("en-GB",{timeZone:BROWSER_TIME_ZONE,
    year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(ms));
  const field=(name:string)=>Number(parts.find(part=>part.type===name)?.value);
  return new Date(Date.UTC(field("year"),field("month")-1,field("day")+offset)).toISOString().slice(0,10);
}
/** The browser's calendar day (Europe/Prague) of now - or of the frozen browser clock - offset in days. */
export function localDay(offset=0):string{
  return browserDay(referenceNow(),offset);
}
/** Freeze the browser's Date at `iso` (timers keep running) and make localDay() follow that clock.
 * Call resetBrowserClock() when the test ends. */
export async function freezeBrowserClock(page:Page,iso:string):Promise<number>{
  const ms=Date.parse(iso);
  if(!Number.isFinite(ms))throw Error("invalid frozen time "+iso);
  await page.clock.setFixedTime(ms);
  referenceNow=()=>ms;
  return ms;
}
export function resetBrowserClock():void{referenceNow=()=>Date.now();}
/** Calendar arithmetic on YYYY-MM-DD days, independent of the process zone. */
const utcNoon=(day:string)=>Date.parse(day+"T12:00:00Z");
export const daysBetween=(from:string,to:string)=>Math.round((utcNoon(to)-utcNoon(from))/86_400_000);
/** The Monday that starts the week of `day` (the When grid starts on a Monday). */
export function mondayOf(day:string):string{
  const d=new Date(utcNoon(day));
  d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7));
  return d.toISOString().slice(0,10);
}
