import * as fs from "node:fs";
import * as path from "node:path";
import { expect, test } from "@playwright/test";
import { E2E_TOKEN } from "./auth";

const data = path.resolve("e2e/.tmp/data");

test("Eingang: eine Gruppe pro Staffel, zuordnen, ignorieren mit Rückgängig, gesammelt freigeben", async ({ page, request }) => {
  const dir = path.join(data, "hook/inbox");
  fs.mkdirSync(dir, { recursive: true });
  for (const e of ["01", "02", "03"]) fs.writeFileSync(path.join(dir, `Sevrnc.S02E${e}.German.DL.1080p.WEB.h264-GRP.mkv`), e);
  const res = await request.post("/api/jobs", {
    data: { path: dir, target: path.join(data, "media/inbox"), review: true },
    headers: { authorization: `Bearer ${E2E_TOKEN}` },
  });
  expect(res.status()).toBe(202);

  await page.goto("/inbox");
  const unknown = page.getByRole("region", { name: "Sevrnc" });
  await expect(unknown.getByText("3 Dateien ohne Treffer")).toBeVisible({ timeout: 15_000 });
  await expect(unknown.getByRole("button", { name: "Alle Dateien von Sevrnc freigeben" })).toHaveCount(0);

  await unknown.getByRole("button", { name: "Sevrnc zuordnen" }).click();
  const picker = page.getByRole("dialog");
  await expect(picker.getByText("Gilt für alle 3 Dateien der Gruppe.")).toBeVisible();
  await picker.getByRole("searchbox").fill("Severance");
  await picker.getByRole("button", { name: "Suchen" }).click();
  await picker
    .getByRole("button", { name: /Severance/ })
    .first()
    .click();

  const group = page.getByRole("region", { name: "Severance (2022)" });
  await expect(group.getByText("· Staffel 2")).toBeVisible();
  await group.getByRole("button", { name: "Dateien anzeigen" }).click();
  await group.getByRole("button", { name: /^Sevrnc\.S02E03.* ignorieren$/ }).click();
  await expect(page.getByText("1 Datei ignoriert.")).toBeVisible();
  await expect(page.locator(":focus").getByRole("button", { name: "Rückgängig" })).toBeInViewport();
  await expect(group.getByText("2 Dateien", { exact: true })).toBeVisible();
  await page.getByRole("status").getByRole("button", { name: "Rückgängig" }).click();
  await expect(group.getByText("3 Dateien", { exact: true })).toBeVisible();

  await group.getByRole("button", { name: "Alle Dateien von Severance (2022) freigeben" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Freigeben" }).click();
  await expect(page.getByText("3 von 3 ausgeführt.")).toBeVisible();
  expect(fs.readdirSync(path.join(data, "media/inbox/Severance (2022)/Season 02"))).toHaveLength(3);
});
