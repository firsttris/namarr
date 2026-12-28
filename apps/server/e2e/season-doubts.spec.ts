import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { expect, test } from "@playwright/test";

const root = path.resolve("e2e/.tmp/doubts");
const base = "http://127.0.0.1:8481";
const download = path.join(root, "data/Severance.S02.German.1080p.WEB-GRP");
let proc: ChildProcess;
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(download, { recursive: true });
  // Five files that each hold two of the ten episodes of 50 minutes
  for (let e = 1; e <= 5; e++) fs.writeFileSync(path.join(download, `Severance.S02E0${e}.German.1080p.WEB.h264-GRP.mkv`), `disc ${e}`);
  // Stands in for ffprobe: these are no videos
  const ffprobe = path.join(root, "ffprobe");
  const answer = JSON.stringify({
    streams: [{ codec_type: "video", codec_name: "h264", width: 1920, height: 1080 }],
    format: { duration: "6000" },
  });
  fs.writeFileSync(ffprobe, `#!/bin/sh\necho '${answer}'\n`, { mode: 0o755 });
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8481",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_USER: "mediathek",
      NAMARR_PASSWORD: "e2e-geheim",
      NAMARR_DEMO: "1",
      NAMARR_ROOTS: path.join(root, "data"),
      NAMARR_FFPROBE: ffprobe,
      NAMARR_LOG_LEVEL: "warn",
    },
    stdio: "inherit",
  });
  const healthy = () =>
    fetch(`${base}/api/health`).then(
      (r) => r.ok,
      () => false,
    );
  await expect.poll(healthy, { timeout: 30_000 }).toBe(true);
});
test.afterAll(() => {
  proc.kill("SIGTERM");
});

test("Zweifelhafte Staffel: ein Grund an der Gruppe, der Reihe nach nummerieren, bestätigen", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/rename");
  // The one allowed folder, then the release folder in it
  await page.getByRole("button", { name: path.join(root, "data"), exact: true }).click();
  await page.getByRole("button", { name: path.basename(download), exact: true }).click();
  await page.getByRole("button", { name: "Vorschau erstellen" }).click();
  await expect(page).toHaveURL(/\/rename\?job=\d+/);
  const reason = page.getByRole("grid").getByText("Bitte Staffel prüfen: 5 von 5 Dateien");
  await expect(reason).toHaveCount(1);
  await expect(page.getByRole("button", { name: /Dateien testen/ })).toBeDisabled();
  await page.getByRole("button", { name: "Der Reihe nach nummerieren" }).click();
  await expect(page.getByText("S02E09-E10").first()).toBeVisible();
  await expect(reason).toHaveCount(0);
  await page.getByRole("button", { name: "Alle 5 wartenden Dateien von Severance freigeben" }).click();
  await expect(page.getByRole("button", { name: "5 Dateien testen" })).toBeEnabled();
});
