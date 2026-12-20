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
