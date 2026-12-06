/** Helpers for the #529 When popover. No mocking: they drive the real UI. */
import {expect} from "@playwright/test";
import type {Locator,Page} from "@playwright/test";

/** Date text the My Plan row prints for a personal day ("Naplánováno: 7. prosince 2026"). */
export const plannedDayText=(day:string)=>new Intl.DateTimeFormat("cs-CZ",{
  day:"numeric",month:"long",year:"numeric"}).format(new Date(day+"T12:00:00"));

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

/** The browser's local calendar day (same machine and zone as the test process), offset in days. */
export function localDay(offset=0):string{
  const d=new Date();d.setDate(d.getDate()+offset);
  return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
}
