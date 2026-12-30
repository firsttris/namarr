import type { Page } from "@playwright/test";

/** An action of the "Mehr" menu of a title, or with `menu` of one of its seasons. */
export async function menuItem(page: Page, name: string | RegExp, menu = "Mehr") {
  await page.getByRole("button", { name: menu, exact: true }).click();
  return page.getByRole("menuitem", { name, exact: typeof name === "string" });
}
