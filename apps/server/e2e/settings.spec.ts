import { expect, test } from "@playwright/test";

test("Einstellungen: ein ungültiges Feld in einem anderen Tab hält das Speichern nicht stumm auf", async ({ page }) => {
  await page.goto("/settings?tab=notifications");
  await page.getByLabel("Öffentliche Adresse von namarr").fill("namarr.local");
  await page.getByRole("tab", { name: "Metadaten" }).click();
  await page.getByRole("button", { name: "Speichern" }).click();
  // The browser refuses the address; the tab that holds it opens so the field and its message can be seen.
  await expect(page.getByRole("tab", { name: "Benachrichtigungen" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByLabel("Öffentliche Adresse von namarr")).toBeVisible();
  await expect(page.getByText("Gespeichert.")).toHaveCount(0);
});

test("Einstellungen: die Schlüssel für AcoustID prüfen, speichern und entfernen; keiner geht zurück an die Seite", async ({ page }) => {
  await page.goto("/settings");
  const app = page.getByLabel("AcoustID-Anwendungsschlüssel");
  const user = page.getByLabel("AcoustID-Benutzerschlüssel");
  const check = page.getByRole("button", { name: "Zugang zu AcoustID testen" });
  // The e2e server has no fpcalc
  await expect(page.getByText(/fpcalc wurde nicht gefunden/)).toBeVisible();
  await expect(check).toBeDisabled();
  await app.fill("wrong");
  await expect(page.getByText(/AcoustID braucht beide Schlüssel/)).toBeVisible();
  await user.fill("e2e-user-key");
  await check.click();
  await expect(page.getByText(/AcoustID nimmt den Anwendungsschlüssel nicht an/)).toBeVisible();
  await app.fill("e2e-app-key");
  await check.click();
  await expect(page.getByText("AcoustID antwortet, der Zugang passt.")).toBeVisible();
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(app).toHaveValue("");
  await page.reload();
  await expect(check).toBeEnabled();
  expect(await page.content()).not.toMatch(/e2e-(app|user)-key/);
  await app.fill("-");
  await expect(check).toBeDisabled();
  await user.fill("-");
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(app).toHaveValue("");
  await page.reload();
  await expect(check).toBeDisabled();
});
