import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { openDatabase, setFileMedia, setSettings, syncLibraryEpisodes, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { expect, type Page, test } from "@playwright/test";
import { RATE } from "../../../packages/core/src/intro/fingerprint.ts";
import { join, music, pcm, talk } from "../../../packages/core/test/intro-sound.ts";
import { menuItem } from "./menu";

/** Finding the intro of a season, from the title page to the history, with real small files. */

const root = path.resolve("e2e/.tmp/intro");
const base = "http://127.0.0.1:8478";
const FFMPEG = process.env.NAMARR_FFMPEG ?? "ffmpeg";
const hasFfmpeg = (() => {
  try {
    execFileSync(FFMPEG, ["-version"], { stdio: "ignore" });
    execFileSync(process.env.NAMARR_FFPROBE ?? "ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

let proc: ChildProcess | undefined;
let series: number;
const episode = (n: number) => path.join(root, "tv", "Harbor Lights", `Harbor Lights S01E0${n}.mkv`);
const LENGTH = 150;
/** Where the opening begins in each episode; the third one has none. */
const COLD = [12, 31, undefined, 22];

function video(file: string, n: number, cold: number | undefined) {
  const parts = cold === undefined ? [talk(300 + n, LENGTH)] : [talk(100 + n, cold), music(1, 30), talk(200 + n, LENGTH - cold - 30)];
  const raw = `${file}.raw`;
  fs.writeFileSync(raw, Buffer.from(pcm(join(...parts)).buffer));
  execFileSync(FFMPEG, [
    ...["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=d=${LENGTH}:s=320x180:r=10`],
    ...["-f", "s16le", "-ar", String(RATE), "-ac", "1", "-i", raw],
    ...["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000", "-metadata:s:a:0", "language=ger", file],
  ]);
  fs.rmSync(raw);
}

test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });
test.skip(!hasFfmpeg, "ffmpeg and ffprobe are not installed");

test.beforeAll(async () => {
  test.setTimeout(120_000);
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(episode(1)), { recursive: true });
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  setSettings(db, { folders: [{ path: path.join(root, "tv"), name: "tv", kind: "series" }] });
  series = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: "999001",
    kind: "series",
    title: "Harbor Lights",
    year: 2024,
    rootFolder: path.join(root, "tv", "Harbor Lights"),
  }).id;
  syncLibraryEpisodes(
    db,
    series,
    COLD.map((_, i) => ({ season: 1, episode: i + 1, title: `Folge ${i + 1}`, airDate: "2024-01-01" })),
  );
  for (const [i, cold] of COLD.entries()) {
    video(episode(i + 1), i, cold);
    const { size, mtimeMs } = fs.statSync(episode(i + 1));
    const row = upsertLibraryFile(db, { titleId: series, path: episode(i + 1), size, season: 1, episode: i + 1 });
    const audio = [{ codec: "aac", channels: 1, language: "de", bitRate: 96_000 }];
    setFileMedia(db, row, { size, mtime: Math.round(mtimeMs), duration: LENGTH, videoCodec: "H.264", audio, subtitles: [] }, []);
  }
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8478",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_USER: "mediathek",
      NAMARR_PASSWORD: "e2e-geheim",
      NAMARR_DEMO: "1",
      NAMARR_ROOTS: path.join(root, "tv"),
    },
    stdio: "inherit",
  });
  await expect
    .poll(
      () =>
        fetch(`${base}/api/health`).then(
          (r) => r.ok,
          () => false,
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
});
test.afterAll(() => {
  proc?.kill("SIGTERM");
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByRole("button", { name: "Anmelden" })).toBeHidden();
}

const shots = process.env.NAMARR_SHOTS;
async function shot(page: Page, name: string) {
  if (!shots) return;
  for (const [size, width] of [
    ["desktop", 1440],
    ["phone", 390],
  ] as const)
    for (const theme of ["dark", "light"] as const) {
      await page.setViewportSize({ width, height: 1000 });
      await page.emulateMedia({ colorScheme: theme });
      // The colours change over a moment
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${shots}-${name}-${size}-${theme}.png`, fullPage: true });
    }
  await page.setViewportSize({ width: 1440, height: 1000 });
}

test("fehlende Vorspanne aus den Einstellungen suchen", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  const original = fs.readFileSync(episode(1));
  await page.goto("/settings");
  const find = page.getByRole("button", { name: "Fehlende Vorspanne suchen" });
  await find.click();
  await expect(page.getByText("Durchsuchte Staffeln: 1.")).toBeVisible({ timeout: 60_000 });
  await shot(page, "missing");
  await find.click();
  await expect(page.getByText("Keine Staffel mehr zu durchsuchen.")).toBeVisible();
  expect(fs.readFileSync(episode(1)).equals(original)).toBe(true);
});

test("Vorspann einer Staffel finden, anhören, schreiben und rückgängig machen", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  const original = fs.readFileSync(episode(1));

  await page.goto(`/library/${series}`);
  await (await menuItem(page, "Vorspann finden", "Mehr: Staffel 1")).click();
  const panel = page.getByRole("region", { name: "Vorspann und Abspann · Staffel 1" });
  await expect(panel.getByRole("checkbox", { name: "Vorspann von S01E01 schreiben" })).toBeChecked({ timeout: 60_000 });
  await expect(panel.getByRole("checkbox", { name: "Vorspann von S01E02 schreiben" })).toBeChecked();
  await expect(panel.getByRole("checkbox", { name: "Vorspann von S01E03 schreiben" })).toBeDisabled();
  await expect(panel.getByText(/wird einmal ganz neu geschrieben/)).toBeVisible();
  await panel.getByText("Was Player mit den Kapiteln machen").click();
  await shot(page, "result");

  // Listening to a boundary opens the player there
  await panel.getByRole("button", { name: "Anfang abspielen: Vorspann von S01E01" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: /Vorspann, Anfang bei 0:1/ })).toBeVisible();
  await expect.poll(() => dialog.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(5);
  await dialog.getByRole("button", { name: "Schließen" }).click();

  // Corrected by hand, and what does not work is not written
  const from = panel.getByRole("textbox", { name: "Vorspann von, S01E02 (m:ss)" });
  const found = await from.inputValue();
  await from.fill("9:99");
  await expect(panel.getByRole("checkbox", { name: "Vorspann von S01E02 schreiben" })).toBeDisabled();
  await from.fill(found);
  await expect(panel.getByRole("button", { name: "Kapitel in 3 Dateien schreiben" })).toBeEnabled();
  await panel.getByRole("checkbox", { name: "Vorspann von S01E04 schreiben" }).uncheck();

  await panel.getByRole("button", { name: "Kapitel in 2 Dateien schreiben" }).click();
  await expect(page.getByText(/2 Dateien neu geschrieben/)).toBeVisible({ timeout: 60_000 });
  await expect(panel.getByText("Die Datei hat dieses Kapitel schon, es bleibt")).toHaveCount(2);
  expect(fs.statSync(episode(1)).size).toBeGreaterThan(original.length);
  expect(fs.readFileSync(episode(4)).length).toBeGreaterThan(0);
  await expect(panel.getByRole("button", { name: "Kapitel in 0 Dateien schreiben" })).toBeDisabled();
  // Nothing wider than the phone
  await page.setViewportSize({ width: 390, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await shot(page, "written");

  await page.goto("/history");
  await expect(page.getByRole("cell", { name: "Kapitel ergänzt" })).toHaveCount(2);
  await page.getByRole("button", { name: "Harbor Lights S01E01.mkv rückgängig machen" }).click();
  await expect.poll(() => fs.readFileSync(episode(1)).equals(original)).toBe(true);
});
