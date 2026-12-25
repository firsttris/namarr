import * as fs from "node:fs";
import * as path from "node:path";
import { expect, test } from "@playwright/test";

// 7-Zip is a stand-in here (setup.ts); real archives are tested in packages/core
const data = path.resolve("e2e/.tmp/data");
const release = "Dark.S01E02.German.1080p.WEB.h264-GRP";

test("Überwachter Ordner: „Archive entpacken“ ist aus, lässt sich einschalten und bleibt gespeichert", async ({ page }) => {
  await page.goto("/watch");
  await page.getByRole("button", { name: "Ordner überwachen" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Gepackt");
  await page.getByRole("textbox", { name: "Überwachter Ordner" }).fill(path.join(data, "packed-watch"));
  const unpack = page.getByRole("checkbox", { name: "Archive entpacken" });
  await expect(unpack).toBeEnabled();
  await expect(unpack).not.toBeChecked();
  await expect(unpack).toHaveAccessibleDescription(/bleiben unverändert/);
  await unpack.check();
  await page.getByRole("button", { name: "Speichern" }).click();
  // The archive that was there already is offered like a file
  await expect(page.getByRole("status").filter({ hasText: "1 Datei" })).toBeVisible();

  await page.reload();
  const card = page.getByText("Gepackt", { exact: true });
  await expect(card).toBeVisible();
  await expect(page.getByText("Archive entpacken", { exact: true })).toBeVisible();
});

test("Werkbank: Video aus dem Archiv in der Vorschau, entpacken, rückgängig machen", async ({ page }) => {
  const dir = path.join(data, "packed", release);
  const videos = () => fs.readdirSync(data, { recursive: true }).filter((f) => /Dark \(2017\).*S01E02.*\.mkv$/.test(String(f)));
  await page.goto(`/rename?path=${encodeURIComponent(path.join(data, "packed"))}`);
  await page.getByRole("checkbox", { name: "Archive entpacken" }).check();
  await page.getByRole("button", { name: "Vorschau erstellen" }).click();
  await expect(page).toHaveURL(/job=\d+/);
  await expect(
    page
      .getByRole("grid")
      .getByText(/Dark \(2017\) - S01E02/)
      .first(),
  ).toBeVisible();
  expect(videos()).toEqual([]);

  await page.getByLabel("Aktion").selectOption("move");
  await page.getByRole("button", { name: "1 Datei verschieben" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "1 Datei verschieben" }).click();
  await expect.poll(() => videos().length).toBe(1);
  expect(fs.readdirSync(dir)).toContain("grp-dark102.rar");

  await page.goto("/history");
  await expect(page.getByText("Entpacken", { exact: true }).filter({ visible: true })).toBeVisible();
  await page.getByRole("button", { name: /S01E02.* rückgängig machen/ }).click();
  await expect.poll(() => videos().length).toBe(0);
  expect(fs.readdirSync(dir)).toEqual(["grp-dark102.rar"]);
});
