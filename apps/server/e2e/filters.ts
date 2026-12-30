import type { Page } from "@playwright/test";

/** Opens the filters of the library; `done` closes them again. */
export async function openFilters(page: Page) {
  await page.getByRole("button", { name: /^Filter(?! entfernen)/ }).click();
  const panel = page.getByRole("dialog", { name: "Filter" });
  return { panel, done: () => panel.getByRole("button", { name: "Fertig" }).click() };
}

/** An entry of the side menu, or of the menu "Mehr" on a phone. */
export const menuLink = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Hauptnavigation" }).getByRole("link", { name, exact: true });
