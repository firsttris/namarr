import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { openDatabase, setFileMedia, setSettings, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { expect, type Page, test } from "@playwright/test";

const root = path.resolve("e2e/.tmp/upgrade");
const movies = path.join(root, "movies");
const tv = path.join(root, "tv");
const base = "http://127.0.0.1:8458";
const old = path.join(movies, "Dune (2021)", "Dune (2021).mkv");
const release = "Dune.2021.German.DL.1080p.BluRay.h264-GRP";
const hasFfmpeg = ["ffmpeg", "ffprobe"].every((tool) => {
  try {
    execFileSync(tool, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
});
let proc: ChildProcess;
let quasarr: http.Server;
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

test.skip(!hasFfmpeg, "ffmpeg and ffprobe are not installed");

/** Long enough that the padding of the sound does not count as another running time. */
const SECONDS = 10;
/** Picture and sound, with the languages in its tags. `-shortest` cuts differently from one ffmpeg to the next. */
function video(file: string, height: number, languages: string[]) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `color=c=black:s=${(height / 9) * 16}x${height}:d=${SECONDS}:r=5`,
    ...languages.flatMap(() => ["-f", "lavfi", "-i", `anullsrc=r=8000:cl=mono:d=${SECONDS}`]),
    "-map",
    "0",
    ...languages.flatMap((_, i) => ["-map", String(i + 1)]),
    ...languages.flatMap((l, i) => [`-metadata:s:a:${i}`, `language=${l}`]),
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-c:a",
    "aac",
    file,
  ]);
}

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  for (const dir of [movies, tv, path.join(root, "pack"), path.join(root, "config")]) fs.mkdirSync(dir, { recursive: true });
  video(old, 720, ["eng"]);
  const download = {
    id: "d1",
    title: release,
    category: "movies",
    state: "completed",
    import_ready: true,
    output_path: path.join(root, "pack"),
  };
  quasarr = http
    .createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.method === "POST") {
        video(path.join(root, "pack", `${release}.mkv`), 1080, ["ger", "eng"]);
        return res.end(JSON.stringify({ download: { ...download, state: "queued", import_ready: false } }));
      }
      if (req.url?.startsWith("/api/v1/releases"))
        return res.end(
          JSON.stringify({
            items: [
              { id: "r1", title: release, size_bytes: 9_000_000_000 },
              { id: "r2", title: "Dune.2021.720p.WEB.h264-GRP", size_bytes: 2_000_000_000 },
            ],
            complete: true,
          }),
        );
      res.end(JSON.stringify({ items: [download], missing_ids: [] }));
    })
    .listen(8459);

  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  setSettings(db, {
    folders: [
      { path: movies, name: "movies", kind: "movies", default: true },
      { path: tv, name: "tv", kind: "series", default: true },
      { path: path.join(root, "pack"), name: "pack", kind: "folder" },
    ],
    quasarr: { url: "http://127.0.0.1:8459", apiKey: "k" },
  } as never);
  const dune = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: "438631",
    kind: "movie",
    title: "Dune",
    year: 2021,
    imdbId: "tt1160419",
    rootFolder: movies,
  });
  // Read already: the server only looks into new files a minute after its start
  const stat = fs.statSync(old);
  const film = upsertLibraryFile(db, { titleId: dune.id, path: old, size: stat.size });
  setFileMedia(
    db,
    film,
    {
      size: stat.size,
      mtime: Math.round(stat.mtimeMs),
      resolution: "720p",
      duration: SECONDS,
      audio: [{ codec: "aac", channels: 1, language: "en" }],
      subtitles: [],
    },
    [],
  );
  const harbour = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: "91",
    kind: "movie",
    title: "Quiet Harbour",
    year: 2020,
    rootFolder: movies,
  });
  const quiet = upsertLibraryFile(db, { titleId: harbour.id, path: path.join(movies, "Quiet Harbour.mkv"), size: 9e8 });
  setFileMedia(
    db,
    quiet,
    { size: 9e8, mtime: 1, resolution: "480p", duration: 3000, audio: [{ codec: "ac3", channels: 2, language: "de" }], subtitles: [] },
    [],
  );
  const dark = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: "70523",
    kind: "series",
    title: "Dark",
    year: 2017,
    rootFolder: tv,
  });
  // Not on disk, so the inspection leaves them as they are
  for (const [season, episode] of [
    [1, 1],
    [1, 2],
    [2, 1],
  ] as const) {
    const file = upsertLibraryFile(db, { titleId: dark.id, path: path.join(tv, `${season}x${episode}.mkv`), size: 9e8, season, episode });
    const audio = [{ codec: "ac3", channels: 2, language: season === 1 ? "de" : "en" }];
    setFileMedia(db, file, { size: 9e8, mtime: 1, resolution: "480p", duration: 3000, audio, subtitles: [] }, []);
  }
  db.$client.close();

  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8458",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_LOG_LEVEL: "warn",
      NAMARR_USER: "mediathek",
      NAMARR_PASSWORD: "e2e-geheim",
      NAMARR_DEMO: "1",
      NAMARR_ROOTS: [movies, tv, path.join(root, "pack")].join(","),
    },
    stdio: "ignore",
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
  quasarr?.close();
});

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
}

/** The list as the next ones find it: two films, and the series with two seasons. */
async function openList(page: Page) {
  await signIn(page);
  await page.goto("/library?tab=upgrade");
  await expect(page.getByRole("heading", { name: "2 Filme" })).toBeVisible();
  await page.waitForLoadState("networkidle");
}

test("„So lassen“ mit der Tastatur: der Fokus bleibt in der Liste, und es geht zurück", async ({ page }) => {
  await openList(page);
  // Tall enough to hit with a finger or a shaky hand
  const box = await page.getByRole("button", { name: "So lassen: Quiet Harbour" }).boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(24);
  await page.getByRole("button", { name: "So lassen: Quiet Harbour" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "1 Film" })).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
  await expect(page.getByText("Quiet Harbour (2020) bleibt so und steht nicht mehr in der Liste.")).toBeVisible();
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(page.getByRole("heading", { name: "2 Filme" })).toBeVisible();
  await page.getByRole("button", { name: "So lassen: Quiet Harbour" }).click();
  await page.getByRole("button", { name: "1 so gelassen" }).click();
  await expect(page.getByRole("heading", { name: "So gelassen: 1 Film" })).toBeVisible();
  await page.getByRole("button", { name: "Zurück in die Liste: Quiet Harbour" }).click();
  await expect(page.getByRole("heading", { name: "So gelassen: 0 Filme" })).toBeVisible();
  await page.getByRole("button", { name: "‹ Zurück zur Liste" }).click();
  await expect(page.getByRole("heading", { name: "2 Filme" })).toBeVisible();
});

test("Titel suchen: nicht jeder Buchstabe liest die ganze Mediathek", async ({ page }) => {
  await openList(page);
  let asked = 0;
  page.on("request", (r) => {
    if (decodeURIComponent(r.url()).includes('"below"')) asked++;
  });
  await page.getByLabel("Titel suchen").pressSequentially("quiet ha", { delay: 60 });
  await expect(page.getByRole("heading", { name: "1 Film" })).toBeVisible();
  expect(asked).toBeLessThanOrEqual(3);
});

test("Sortieren über die Spaltenköpfe: aria-sort und die Reihenfolge in Worten; eine alte Adresse geht auf", async ({ page }) => {
  await signIn(page);
  await page.goto("/library?tab=upgrade&order=most");
  const titles = () => page.getByRole("row").getByRole("link");
  await expect(page.getByRole("heading", { name: "2 Filme" })).toBeVisible();
  await expect(page.getByText("Schlechteste Qualität zuerst")).toBeVisible();
  await expect(titles()).toHaveText(["Quiet Harbour", "Dune"]);
  await page.getByRole("button", { name: /^Qualität/ }).click();
  await expect(page.getByRole("columnheader", { name: /Qualität/ })).toHaveAttribute("aria-sort", "descending");
  await expect(titles()).toHaveText(["Dune", "Quiet Harbour"]);
  await page.getByRole("button", { name: "Film", exact: true }).click();
  await expect(page.getByText("A bis Z")).toBeVisible();
  await expect(page).toHaveURL(/by=name/);
  await expect(titles()).toHaveText(["Dune", "Quiet Harbour"]);
});

test("Geht besser: suchen, vergleichen, ersetzen, zurücknehmen und endgültig löschen", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.goto("/library?tab=upgrade");
  // The files are read in the background; the page asks again meanwhile
  const dune = page.getByRole("row").filter({ has: page.getByRole("link", { name: "Dune" }) });
  await expect(dune.getByText("Kein Ton auf Deutsch")).toBeVisible({ timeout: 30_000 });
  await expect(dune.getByText("Unter 1080p")).toBeVisible();

  await page.getByRole("button", { name: "Serien" }).click();
  await page.getByRole("button", { name: "Folgen zeigen: Dark · Staffel 2" }).click();
  await expect(page.getByRole("rowheader", { name: "Folge 1" })).toBeVisible();
  await page.getByRole("button", { name: "So lassen: Dark · Staffel 2" }).click();
  await expect(page.getByRole("button", { name: "So lassen: Dark · Staffel 2" })).toHaveCount(0);
  await page.getByRole("button", { name: "1 so gelassen" }).click();
  await page.getByRole("button", { name: "Zurück in die Liste: Dark · Staffel 2" }).click();
  await page.getByRole("button", { name: "‹ Zurück zur Liste" }).click();
  await page.getByRole("button", { name: "Filme", exact: true }).click();

  await page.getByRole("button", { name: "Bessere Version suchen: Dune" }).click();
  await expect(page.getByText("Was ein Name verspricht, ist nicht geprüft")).toBeVisible();
  const hit = page.getByRole("listitem").filter({ hasText: release }).last();
  await expect(hit.getByText("Besser: 1080p statt 720p")).toBeVisible();
  await hit.getByText("Vergleich").click();
  await expect(hit.getByText("besser").first()).toBeVisible();
  await hit.getByRole("button", { name: `Laden: ${release}` }).click();

  const arrived = page.getByRole("region", { name: "Angekommen: vergleichen" });
  // What ffmpeg made names no bit rate: better, but not all of it proven
  await expect(arrived.getByText("Besser, aber nicht alles ist sicher")).toBeVisible({ timeout: 30_000 });
  await expect(arrived.getByText("Nicht belegt, dass das Bild so viel hergibt")).toBeVisible();
  expect(fs.readdirSync(path.dirname(old))).toEqual(["Dune (2021).mkv"]);
  const backups = () => fs.readdirSync(path.dirname(old)).filter((n) => n.includes(".namarr-bak-"));

  const replace = async () => {
    await arrived.getByRole("button", { name: "Ersetzen" }).press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Nicht belegt, dass das Bild so viel hergibt")).toBeVisible();
    await dialog.getByRole("button", { name: "Ersetzen" }).press("Enter");
  };
  // The file changes while the question is open: the server refuses, and the question comes again
  await arrived.getByRole("button", { name: "Ersetzen" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const pack = path.join(root, "pack", `${release}.mkv`);
  fs.utimesSync(pack, new Date(), new Date(Date.now() - 3_600_000));
  await dialog.getByRole("button", { name: "Ersetzen" }).click();
  await expect(page.getByText("Seit dem Vergleich hat sich etwas geändert")).toBeVisible();
  await expect(dialog).toBeVisible();
  expect(fs.readdirSync(path.dirname(old))).toEqual(["Dune (2021).mkv"]);
  await dialog.getByRole("button", { name: "Abbrechen" }).click();

  // The question names why, and the focus does not get lost with the card
  await replace();
  const head = page.getByRole("heading", { name: /Filme?$/ });
  await expect(head).toBeFocused();
  await expect(page.getByText("Dune (2021) ist ersetzt")).toBeVisible({ timeout: 30_000 });
  expect(backups()).toHaveLength(1);
  await page.getByRole("button", { name: "Rückgängig" }).press("Enter");
  await expect(head).toBeFocused();
  await expect(page.getByText("Die Ersetzung ist zurückgenommen.")).toBeVisible({ timeout: 30_000 });
  expect(backups()).toHaveLength(0);

  await expect(arrived.getByText("Besser, aber nicht alles ist sicher")).toBeVisible({ timeout: 30_000 });
  await replace();
  await page.getByRole("button", { name: "Endgültig löschen" }).click({ timeout: 30_000 });
  await page.getByRole("dialog").getByRole("button", { name: "Endgültig löschen" }).press("Enter");
  await expect(head).toBeFocused();
  await expect(page.getByText("Die alte Datei ist endgültig gelöscht.")).toBeVisible();
  expect(fs.readdirSync(path.dirname(old))).toEqual(["Dune (2021).mkv"]);

  await expect(page.getByRole("link", { name: "Dune" })).toHaveCount(0, { timeout: 30_000 });
});

test("Leer wegen Suche: die Seite behauptet nicht, alles passe", async ({ page }) => {
  await signIn(page);
  await page.goto("/library?tab=upgrade&q=gibtesnicht");
  await expect(page.getByText("Nichts passt zur Suche oder zum gewählten Grund.")).toBeVisible();
});

test("Die gestapelte Tabelle sagt ihre Rollen selbst, damit kein Browser sie vergisst", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await signIn(page);
  await page.goto("/library?tab=upgrade&kept=false");
  const table = page.locator('table[role="table"]');
  await expect(table).toBeVisible();
  // Display rules take the built-in meaning of table elements away in some browsers
  const bare = await table.evaluate(
    (t) => [...t.querySelectorAll("thead, tbody, tr, th, td")].filter((e) => !e.hasAttribute("role")).length,
  );
  expect(bare).toBe(0);
});

test("„Geht besser“ behält seine Wahl in der Adresse, auch wenn man „Aufräumen“ ansieht, auch am Telefon", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await page.goto("/library?tab=upgrade&reason=language");
  await expect(page.getByLabel("Grund")).toHaveValue("language");
  const noScroll = () => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await noScroll();
  await page.getByRole("button", { name: "Mehr", exact: true }).click();
  await page.getByRole("dialog", { name: "Mehr" }).getByRole("link", { name: "Aufräumen" }).click();
  await expect(page).toHaveURL(/tab=cleanup/);
  await expect(page).toHaveURL(/reason=language/);
  await noScroll();
  await page.getByRole("button", { name: "Mehr", exact: true }).click();
  await page.getByRole("dialog", { name: "Mehr" }).getByRole("link", { name: "Geht besser" }).click();
  await expect(page.getByLabel("Grund")).toHaveValue("language");
  await noScroll();
});
