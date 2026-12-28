import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { openDatabase, setFileMedia, setSettings, syncLibraryEpisodes, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { expect, type Page, test } from "@playwright/test";

/** Removing tracks, from the season to the history, with real small files. */

const root = path.resolve("e2e/.tmp/tracks");
const base = "http://127.0.0.1:8477";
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
const episode = (n: number) => path.join(root, "tv", "Dark", `Dark S01E0${n}.mkv`);

/** Two seconds of picture with German, English and French sound; German is the default, English also a commentary. */
function video(file: string) {
  const sound = (hz: number) => ["-f", "lavfi", "-i", `sine=f=${hz}:d=2:r=48000`];
  execFileSync(FFMPEG, [
    ...["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=d=2:s=160x120:r=25"],
    ...[sound(300), sound(400), sound(500), sound(600)].flat(),
    ...[0, 1, 2, 3, 4].flatMap((i) => ["-map", `${i}`]),
    ...["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "ac3", "-b:a", "192k"],
    ...["ger", "eng", "fre", "eng"].flatMap((l, i) => [`-metadata:s:a:${i}`, `language=${l}`]),
    ...["-metadata:s:a:3", "title=Director's commentary", "-disposition:a:0", "default", "-disposition:a:3", "comment"],
    file,
  ]);
}

const audio = ["de", "en", "fr", "en"].map((language, i) => ({
  codec: "ac3",
  channels: 2,
  language,
  bitRate: 192_000,
  ...(i === 3 ? { commentary: true, title: "Director's commentary" } : {}),
}));

test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });
test.skip(!hasFfmpeg, "ffmpeg and ffprobe are not installed");

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(episode(1)), { recursive: true });
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  setSettings(db, { folders: [{ path: path.join(root, "tv"), name: "tv", kind: "series" }], keepLanguages: ["de", "en"] });
  series = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: "70523",
    kind: "series",
    title: "Dark",
    rootFolder: path.join(root, "tv", "Dark"),
  }).id;
  syncLibraryEpisodes(
    db,
    series,
    [1, 2, 3].map((n) => ({ season: 1, episode: n, title: `Folge ${n}`, airDate: "2020-01-01" })),
  );
  video(episode(1));
  fs.copyFileSync(episode(1), episode(2));
  // Another container: listed with the reason
  const other = episode(3).replace(/mkv$/, "mp4");
  fs.writeFileSync(other, "not a matroska file");
  for (const [n, file] of [episode(1), episode(2), other].entries()) {
    const { size, mtimeMs } = fs.statSync(file);
    const row = upsertLibraryFile(db, { titleId: series, path: file, size, season: 1, episode: n + 1 });
    setFileMedia(db, row, { size, mtime: Math.round(mtimeMs), duration: 2, videoCodec: "H.264", audio, subtitles: [] }, []);
  }
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8477",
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

test("Spuren einer Staffel entfernen: Vorschlag, Grund der Ablehnung, Fortschritt, Verlauf und Rückgängig", async ({ page }) => {
  await login(page);
  const original = fs.readFileSync(episode(1));

  await page.goto("/library?tab=storage");
  await expect(page.getByRole("heading", { name: "Nicht benötigte Tonspuren" }).first()).toBeVisible();

  await page.goto(`/library/${series}`);
  await page.getByRole("button", { name: "Spuren entfernen: Staffel 1" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "2 Dateien" })).toBeVisible();
  await expect(dialog.getByText("Angekreuzte Spuren werden entfernt.")).toBeVisible();
  await expect(dialog.getByRole("checkbox", { name: /Französisch/ })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: /Deutsch/ })).not.toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: /Kommentar/ })).not.toBeChecked();
  await expect(dialog.getByText("Spuren lassen sich nur aus MKV-Dateien entfernen")).toBeVisible();
  await expect(dialog.getByText(/bleiben als Sicherung/)).toBeVisible();
  await dialog.getByRole("button", { name: "2 Spuren entfernen" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(/2 Dateien neu geschrieben/)).toBeVisible();
  expect(fs.statSync(episode(1)).size).toBeLessThan(original.length);
  // Put away, it stays away
  await page.getByRole("button", { name: "Ausblenden" }).click();
  await expect(page.getByText(/neu geschrieben/)).toBeHidden();
  await expect(page.locator("main")).toBeFocused();
  // A reload in the middle would stop the request
  await expect(page.getByText("Gespeichert.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Dark", level: 1 })).toBeVisible();
  await expect(page.getByText(/neu geschrieben/)).toBeHidden();

  await page.goto("/history");
  await expect(page.getByRole("cell", { name: "1 Tonspur entfernt" })).toHaveCount(2);
  await page.getByRole("button", { name: "Dark S01E01.mkv rückgängig machen" }).click();
  await expect.poll(() => fs.readFileSync(episode(1)).equals(original)).toBe(true);
});

test("Die Sprachen, die bleiben sollen, stehen in den Einstellungen und werden gespeichert", async ({ page }) => {
  await login(page);
  await page.goto("/settings?tab=tracks");
  await expect(page.getByRole("checkbox", { name: "Deutsch" })).toBeChecked();
  await page.getByRole("checkbox", { name: "Japanisch" }).check();
  await page.getByRole("button", { name: "Speichern" }).click();
  // A reload in the middle would stop the request
  await expect(page.getByText("Gespeichert.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Japanisch" })).toBeChecked();
});
