import { expect, type Page, test } from "@playwright/test";
import { E2E_USER } from "./auth";

// Runs last (playwright.config.ts): the password change signs out every other session.
test.describe.configure({ mode: "serial" });

async function signIn(page: Page, password: string) {
  await page.getByLabel("Benutzername").fill(E2E_USER.name);
  await page.getByLabel("Passwort", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Anmelden" }).click();
}

test("Anmelden mit Benutzer und Passwort, Abmelden beendet die Session auch auf dem Server", async ({ page, context }) => {
  await page.goto("/history");
  await expect(page).toHaveURL(/\/login\?next=%2Fhistory$/);
  await expect(page.getByRole("heading", { name: "Anmelden" })).toBeVisible();
  // No setup any more, no token field
  await expect(page.getByLabel("Zugangs-Token (NAMARR_TOKEN)")).toHaveCount(0);

  await signIn(page, "falsches-passwort");
  await expect(page.getByRole("alert")).toHaveText("Benutzername oder Passwort ist falsch");

  await signIn(page, E2E_USER.password);
  await expect(page).toHaveURL(/\/history$/);
  const session = (await context.cookies()).find((c) => c.name === "namarr_session")!;
  expect(session).toMatchObject({ httpOnly: true, sameSite: "Lax", secure: false });
  // 30 days
  expect(session.expires - Date.now() / 1000).toBeGreaterThan(29 * 24 * 3600);

  await page.getByRole("button", { name: "Abmelden" }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto("/");
  await expect(page).toHaveURL(/\/login/);
  // A copy of the old cookie does not sign in either
  await context.addCookies([session]);
  await page.goto("/");
  await expect(page).toHaveURL(/\/login/);
});

test("Passwort ändern unter Einstellungen → Konto", async ({ page }) => {
  await page.goto("/login");
  await signIn(page, E2E_USER.password);
  await expect(page.getByRole("link", { name: "Einstellungen" })).toBeVisible();
  await page.getByRole("link", { name: "Einstellungen" }).click();
  await page.getByRole("tab", { name: "Konto" }).click();
  await expect(page.getByText(`Angemeldet als ${E2E_USER.name}.`)).toBeVisible();

  await page.getByLabel("Aktuelles Passwort").fill("falsches-passwort");
  await page.getByLabel("Neues Passwort").fill("neues-geheim");
  await page.getByRole("button", { name: "Passwort ändern" }).click();
  await expect(page.getByRole("alert")).toHaveText("Das aktuelle Passwort ist falsch");

  await page.getByLabel("Aktuelles Passwort").fill(E2E_USER.password);
  await page.getByRole("button", { name: "Passwort ändern" }).click();
  await expect(page.getByText("Passwort geändert. Andere Browser sind abgemeldet.")).toBeVisible();

  await page.getByRole("button", { name: "Abmelden" }).click();
  await expect(page).toHaveURL(/\/login/);
  await signIn(page, E2E_USER.password);
  await expect(page.getByRole("alert")).toHaveText("Benutzername oder Passwort ist falsch");
  await signIn(page, "neues-geheim");
  await expect(page.getByRole("link", { name: "Einstellungen" })).toBeVisible();
});
