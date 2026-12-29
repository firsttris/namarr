import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { expect, test } from "@playwright/test";
import { E2E_TOKEN } from "./auth";

// A server of its own: the demo OpenSubtitles gives two subtitles, then its daily limit is reached
const root = path.resolve("e2e/.tmp/subtitles");
const season = path.join(root, "media/Dark (2017)/Season 01");
const base = "http://127.0.0.1:8471";
let proc: ChildProcess;
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(path.join(root, "media"), { recursive: true });
  const pack = path.join(root, "dl/Dark.S01.1080p.WEB-GRP");
  fs.mkdirSync(pack, { recursive: true });
  for (const n of [1, 2, 3]) fs.writeFileSync(path.join(pack, `Dark.S01E0${n}.1080p.WEB.h264-GRP.mkv`), `dark ${n}`);
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8471",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_LOG_LEVEL: "warn",
      NAMARR_USER: "review",
      NAMARR_PASSWORD: "e2e-geheim",
      NAMARR_TOKEN: E2E_TOKEN,
      NAMARR_DEMO: "1",
      NAMARR_ROOTS: `${path.join(root, "dl")},${path.join(root, "media")}`,
    },
    stdio: "ignore",
  });
  const health = () =>
    fetch(`${base}/api/health`).then(
      (r) => r.ok,
      () => false,
    );
  await expect.poll(health, { timeout: 30_000 }).toBe(true);
});
test.afterAll(() => {
  proc.kill("SIGTERM");
});

test("Untertitel: Zugang prüfen und speichern, nach dem Umbenennen liegen sie daneben, der Rest sagt, warum er wartet", async ({
  page,
}) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("review");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page).toHaveURL(`${base}/`);

  await page.goto("/settings?tab=subtitles");
  const password = page.getByLabel("OpenSubtitles-Passwort");
  await expect(page.getByLabel("Fehlende Untertitel holen")).not.toBeChecked();
  await page.getByLabel("Fehlende Untertitel holen").check();
  // The language of the titles is suggested
  await expect(page.getByRole("checkbox", { name: "Deutsch" })).toBeChecked();
  await page.getByLabel("OpenSubtitles API-Key").fill("mein-schluessel");
  await page.getByLabel("OpenSubtitles-Benutzername").fill("ich");
  await password.fill("wrong");
  const check = page.getByRole("button", { name: "Zugang zu OpenSubtitles testen" });
  await check.click();
  await expect(page.getByText("OpenSubtitles: Benutzername oder Passwort falsch")).toBeVisible();
  await password.fill("mein-geheimnis");
  await check.click();
  await expect(page.getByText("OpenSubtitles nimmt den Zugang an: 2 Downloads am Tag.")).toBeVisible();
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Gespeichert.")).toBeVisible();

  // Another use of the key, turned on by itself
  const identify = page.getByLabel("Videos bei OpenSubtitles nachschlagen");
  await expect(identify).not.toBeChecked();
  await identify.check();
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Gespeichert.")).toBeVisible();
  await page.reload();
  await expect(identify).toBeChecked();

  // Neither the page nor its data holds the secrets, and the stored ones still work
  const html = await (await page.request.get("/settings?tab=subtitles")).text();
  expect(html).not.toMatch(/mein-schluessel|mein-geheimnis/);
  await page.reload();
  await expect(password).toHaveValue("••••••••");
  await check.click();
  await expect(page.getByText("OpenSubtitles nimmt den Zugang an: 2 Downloads am Tag.")).toBeVisible();

  const res = await page.request.post("/api/jobs", {
    data: { path: path.join(root, "dl/Dark.S01.1080p.WEB-GRP"), target: path.join(root, "media") },
    headers: { authorization: `Bearer ${E2E_TOKEN}` },
  });
  const { jobId } = await res.json();
  await page.goto(`/jobs/${jobId}`);
  const open = page.getByRole("region", { name: "Untertitel" });
  await expect(open.getByText("Das Tageslimit bei OpenSubtitles ist erreicht")).toBeVisible({ timeout: 20_000 });
  await expect(open.getByRole("listitem")).toHaveText([/S01E03.*· de/]);
  await expect(open.getByText(/weiter ab \d/)).toBeVisible();
  expect(
    fs
      .readdirSync(season)
      .filter((f) => f.endsWith(".de.srt"))
      .sort(),
  ).toEqual(["Dark (2017) - S01E01 - Geheimnisse.de.srt", "Dark (2017) - S01E02 - Lügen.de.srt"]);

  // The user asks again: the limit still counts
  await open.getByRole("button", { name: "Fehlende Untertitel suchen" }).click();
  await expect(open.getByText("Das Tageslimit bei OpenSubtitles ist erreicht")).toBeVisible();

  await page.goto("/history");
  const table = page.getByRole("table");
  await expect(table.getByText("Geladen", { exact: true })).toHaveCount(2);
  await page.getByRole("button", { name: /S01E02.*\.de\.srt.*rückgängig/i }).click();
  // Undone ones stay in the list, marked
  await expect(table.getByText("rückgängig", { exact: true })).toHaveCount(1);
  expect(fs.readdirSync(season).filter((f) => f.endsWith(".srt"))).toEqual(["Dark (2017) - S01E01 - Geheimnisse.de.srt"]);
});
