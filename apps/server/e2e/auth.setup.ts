import { expect, test as setup } from "@playwright/test";
import { E2E_TOKEN, E2E_USER, STORAGE_STATE } from "./auth";

/**
 * The first start of a server with NAMARR_TOKEN (an installation from before the account): the
 * login page shows the setup, which asks for the token. The session is kept for the other specs.
 */
setup("Einrichtung: erstes Konto mit dem Token anlegen", async ({ page, browser, baseURL }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login\?next=%2F$/);
  await expect(page.getByRole("heading", { name: "namarr einrichten" })).toBeVisible();
  await page.getByLabel("Benutzername").fill(E2E_USER.name);
  await page.getByLabel("Passwort", { exact: true }).fill(E2E_USER.password);
  await page.getByLabel("Zugangs-Token (NAMARR_TOKEN)").fill("falsch");
  await page.getByRole("button", { name: "Konto anlegen" }).click();
  await expect(page.getByRole("alert")).toHaveText("Token ist falsch");

  await page.getByLabel("Zugangs-Token (NAMARR_TOKEN)").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Konto anlegen" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("link", { name: "Einstellungen" })).toBeVisible();
  await page.context().storageState({ path: STORAGE_STATE });

  // Once there is an account, the setup is gone for good
  const other = await browser.newContext({ baseURL, locale: "de-DE" });
  const stranger = await other.newPage();
  await stranger.goto("/login");
  await expect(stranger.getByRole("heading", { name: "Anmelden" })).toBeVisible();
  await expect(stranger.getByLabel("Zugangs-Token (NAMARR_TOKEN)")).toHaveCount(0);
  await other.close();
});
