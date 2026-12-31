/** Reading-scope switcher helpers. No mocking: they drive the real UI. Below 1000px the options sit
 * under one compact button, on a wide window they are always visible. */
import {expect} from "@playwright/test";
import type {Locator,Page} from "@playwright/test";

export type ReadScope="all"|"personal"|"shared";
/** Makes the options visible and returns the requested one. */
export async function revealScope(page:Page,scope:ReadScope):Promise<Locator>{
  const switcher=page.getByTestId("target-scope-switcher");
  await expect(switcher).toBeVisible();
  const trigger=switcher.getByTestId("target-scope-trigger");
  if(await trigger.isVisible()&&await trigger.getAttribute("aria-expanded")!=="true")await trigger.click();
  const option=switcher.locator('[data-scope-option="'+scope+'"]');
  await expect(option).toBeVisible();
  return option;
}
export async function pickScope(page:Page,scope:ReadScope):Promise<Locator>{
  const option=await revealScope(page,scope);
  await option.click();
  return option;
}
