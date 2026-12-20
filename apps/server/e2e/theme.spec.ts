import { expect, type Page, test } from "@playwright/test";

// --color-bg of each theme (styles.css)
const LIGHT_BG = "rgb(244, 245, 247)";
const DARK_BG = "rgb(13, 15, 19)";

const background = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const colorScheme = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
const themeSwitch = (page: Page) => page.getByRole("group", { name: "Darstellung" });

test("Auto folgt dem System, auch live", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "auto");
  await expect(themeSwitch(page).getByRole("button", { name: /^Auto/ })).toHaveAttribute("aria-pressed", "true");
  expect(await background(page)).toBe(LIGHT_BG);
  await expect(themeSwitch(page).getByRole("button", { name: "Auto (folgt dem System, gerade hell)" })).toBeVisible();

  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => background(page)).toBe(DARK_BG);
  await expect(themeSwitch(page).getByRole("button", { name: "Auto (folgt dem System, gerade dunkel)" })).toBeVisible();
});

test("Hell gewinnt gegen ein dunkles System und bleibt nach dem Neuladen, schon im Server-Rendering", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/history");
  expect(await background(page)).toBe(DARK_BG);

  await themeSwitch(page).getByRole("button", { name: "Hell" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(themeSwitch(page).getByRole("button", { name: "Hell" })).toHaveAttribute("aria-pressed", "true");
  expect(await background(page)).toBe(LIGHT_BG);
  // Scrollbars, form controls and dialogs follow the theme, not the system
  expect(await colorScheme(page)).toBe("light");

  // The server renders the saved choice right away: no dark page flashes before hydration
  const html = await (await page.request.get("/history")).text();
  expect(html).toMatch(/<html[^>]*data-theme="light"/);

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(themeSwitch(page).getByRole("button", { name: "Hell" })).toHaveAttribute("aria-pressed", "true");
  expect(await background(page)).toBe(LIGHT_BG);
});

test("Dunkel gewinnt gegen ein helles System; zurück auf Auto folgt wieder dem System", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/settings");
  await themeSwitch(page).getByRole("button", { name: "Dunkel" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await background(page)).toBe(DARK_BG);
  expect(await colorScheme(page)).toBe("dark");

  // Navigating inside the app keeps the choice
  await page.getByRole("link", { name: "Verlauf" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  await themeSwitch(page).getByRole("button", { name: /^Auto/ }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "auto");
  expect(await background(page)).toBe(LIGHT_BG);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "auto");
  expect(await background(page)).toBe(LIGHT_BG);
});

test("die Login-Seite hat den Schalter auch", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/login");
  await themeSwitch(page).getByRole("button", { name: "Hell" }).click();
  expect(await background(page)).toBe(LIGHT_BG);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});
