import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import {
  addConversion,
  getLibraryFileByPath,
  openDatabase,
  replaceImdbRatings,
  saveOmdbRating,
  setFileMedia,
  setFilmInfo,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { expect, type Page, test } from "@playwright/test";
import { MEDIA_VERSION } from "../../../packages/core/src/types.ts";
import { FakeJellyfin, type Watch } from "../test/fake-media";

const root = path.resolve("e2e/.tmp/watched");
const movies = path.join(root, "movies");
const tv = path.join(root, "tv");
const base = "http://127.0.0.1:8461";
const jellyfinPort = 8462;
let proc: ChildProcess;
let server: http.Server;
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });
test.describe.configure({ mode: "serial" });

const jellyfin = new FakeJellyfin();
const old: Watch = { seen: true, at: "2023-03-14T20:00:00.0000000Z" };
const both = { anna: old, ben: old };

function file(name: string, size: number) {
  fs.mkdirSync(path.dirname(name), { recursive: true });
  fs.writeFileSync(name, "");
  fs.truncateSync(name, size);
  // A file made just now would count as new and be protected
  fs.utimesSync(name, new Date("2020-01-01"), new Date("2020-01-01"));
  return name;
}

type Looks = { resolution: string; codec: string; audio: string[] };

function seed() {
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  setSettings(db, {
    folders: [
      { path: movies, name: "Filme", kind: "movies" },
      { path: tv, name: "Serien", kind: "series" },
    ],
    keepLanguages: ["de"],
    libraryRefresh: [{ kind: "jellyfin", url: `http://127.0.0.1:${jellyfinPort}`, token: "e2e" }],
    // Checked just now: the test downloads nothing
    imdb: { enabled: true, at: Date.now(), checkedAt: Date.now() },
  });
  replaceImdbRatings(db, [
    { imdbId: "tt1", rating: 7.9, votes: 120_000 },
    { imdbId: "tt2", rating: 4.3, votes: 21_000 },
    { imdbId: "tt3", rating: 6.1, votes: 40 },
  ]);
  const films: [string, number, number, typeof both | undefined][] = [
    ["Der lange Weg nach Norden", 2014, 38e9, both],
    ["Sommer in Grünberg", 2019, 8e9, both],
    ["Die Uhrmacherin", 2021, 21e9, undefined],
  ];
  const media = (video: string, row: ReturnType<typeof upsertLibraryFile>, looks: Looks) => {
    const st = fs.statSync(video);
    const info = {
      version: MEDIA_VERSION,
      size: st.size,
      mtime: Math.round(st.mtimeMs),
      resolution: looks.resolution,
      videoCodec: looks.codec,
      duration: 6600,
      audio: looks.audio.map((language) => ({ codec: "ac3", channels: 6, language })),
      subtitles: [],
    };
    setFileMedia(db, row, info as never, []);
  };
  const looks: Looks[] = [
    { resolution: "1080p", codec: "H.264", audio: ["de", "en"] },
    { resolution: "1080p", codec: "H.265", audio: ["de"] },
    { resolution: "2160p", codec: "H.265", audio: ["fr"] },
  ];
  films.forEach(([name, year, size, watch], n) => {
    const folder = path.join(movies, `${name} (${year})`);
    const video = file(path.join(folder, `${name} (${year}).mkv`), size);
    file(path.join(folder, `${name} (${year}).de.srt`), 90_000);
    file(path.join(folder, "poster.jpg"), 200_000);
    const title = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: String(n + 1),
      kind: "movie",
      title: name,
      year,
      imdbId: `tt${n + 1}`,
      rootFolder: movies,
    });
    media(video, upsertLibraryFile(db, { titleId: title.id, path: video, size }), looks[n]!);
    // A second, small copy of one film
    if (n === 1) {
      const copy = file(path.join(folder, `${name} (${year}) - 480p.mkv`), 1.4e9);
      media(copy, upsertLibraryFile(db, { titleId: title.id, path: copy, size: 1.4e9 }), {
        resolution: "480p",
        codec: "MPEG2VIDEO",
        audio: ["de"],
      });
      jellyfin.items.push({ id: `m${n}b`, type: "Movie", path: copy, ids: { Tmdb: String(n + 1) }, watch });
    }
    setFilmInfo(db, title, {
      genres: [n === 1 ? "Komödie" : "Drama"],
      overview: "Eine Familie erbt ein Haus am Meer und merkt zu spät, dass niemand darin wohnen will, der schlafen möchte.",
    });
    jellyfin.items.push({ id: `m${n}`, type: "Movie", path: video, ids: { Tmdb: String(n + 1) }, watch });
  });
  const series = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: "9",
    kind: "series",
    title: "Hafenwache",
    year: 2016,
    rootFolder: tv,
  });
  jellyfin.items.push({ id: "s", type: "Series", ids: { Tmdb: "9" }, status: "Ended" });
  for (let e = 1; e <= 3; e++) {
    const video = file(path.join(tv, "Hafenwache", "Staffel 1", `Hafenwache - S01E0${e}.mkv`), 3e9);
    upsertLibraryFile(db, { titleId: series.id, path: video, size: 3e9, season: 1, episode: e });
    jellyfin.items.push({ id: `e${e}`, type: "Episode", path: video, seriesId: "s", season: 1, episode: e, watch: both });
  }
  // A second season nobody played
  for (let e = 1; e <= 2; e++) {
    const video = file(path.join(tv, "Hafenwache", "Staffel 2", `Hafenwache - S02E0${e}.mkv`), 2e9);
    upsertLibraryFile(db, { titleId: series.id, path: video, size: 2e9, season: 2, episode: e });
    jellyfin.items.push({ id: `f${e}`, type: "Episode", path: video, seriesId: "s", season: 2, episode: e });
  }
  db.$client.close();
}

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(movies, { recursive: true });
  fs.mkdirSync(tv, { recursive: true });
  server = http.createServer(async (req, res) => {
    const answer = await jellyfin.fetch(`http://127.0.0.1:${jellyfinPort}${req.url}`, {
      method: req.method,
      headers: req.headers as Record<string, string>,
    });
    res.writeHead(answer.status, { "content-type": "application/json" }).end(await answer.text());
  });
  await new Promise<void>((resolve) => server.listen(jellyfinPort, "127.0.0.1", resolve));
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8461",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_LOG_LEVEL: "warn",
      NAMARR_USER: "review",
      NAMARR_PASSWORD: "e2e-geheim",
      NAMARR_DEMO: "1",
      NAMARR_ROOTS: movies,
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
  proc.kill("SIGTERM");
  server.close();
});

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("review");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page).toHaveURL(`${base}/`);
}

async function shot(page: Page, name: string, fullPage = true) {
  if (!process.env.SHOTS) return;
  // A picture taken right after the theme changed would show the colours half way
  await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important }" });
  await page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`), fullPage });
}
/** Nothing of the page lies beyond the edge of the window. */
const fits = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
    .toBeLessThanOrEqual(0);
const tick = (page: Page, name: RegExp) => page.getByRole("checkbox", { name });
const header = (page: Page, name: RegExp) => page.getByRole("columnheader", { name });
/** The titles of the films in the table, from the top. */
const films = (page: Page) => page.getByRole("table").getByRole("rowheader").getByRole("link");
const bar = (page: Page) => page.getByRole("region", { name: "Auswahl" });
const move = "In die Sicherung verschieben";
const db = () => openDatabase(path.join(root, "config", "namarr.sqlite"));

async function open(page: Page, query = "?tab=cleanup") {
  await signIn(page);
  await page.goto(`/library${query}`);
}

/** Who counts is asked in the settings; until then nothing is deleted. */
async function confirmPeople(page: Page) {
  await page.goto("/settings?tab=refresh");
  await expect(page.getByRole("checkbox", { name: /Anna/ })).toBeChecked();
  await page.getByRole("button", { name: "Auswahl bestätigen" }).click();
  await expect(page.getByRole("button", { name: "Auswahl bestätigen" })).toHaveCount(0);
}

test("ohne IMDb-Wertungen sagt die Seite das in einer Zeile, eingeschaltet wird in den Einstellungen", async ({ page }) => {
  await open(page);
  await expect(page.getByText("IMDb-Wertungen sind nicht eingeschaltet.")).toBeVisible();
  await page.getByRole("link", { name: "Einstellungen öffnen" }).click();
  await expect(page.getByRole("button", { name: "IMDb-Wertungen einschalten" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Kritikerwertungen einschalten" })).toBeVisible();
});

test("zwei Spalten sortieren gemeinsam, Klick um Klick, und der alte Link führt hierher", async ({ page }) => {
  seed();
  await open(page, "?tab=gone&gone=rating");
  await expect(page.getByRole("tab", { name: "Aufräumen" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { name: /3 Filme/ })).toBeVisible();
  await expect(page.getByText("Oben: schlecht bei IMDb + groß")).toBeVisible();
  await expect(header(page, /IMDb/)).toHaveAttribute("aria-sort", "ascending");
  await expect(header(page, /Größe/)).toHaveAttribute("aria-sort", "descending");
  await expect(header(page, /Metacritic/)).toHaveAttribute("aria-sort", "none");
  // Only two films have a rating with enough votes: the third one is last
  await expect(films(page).last()).toContainText("Die Uhrmacherin");
  // With 40 votes: the number in plain grey, and why it counts for nothing
  await expect(page.getByTitle("nur 40 Stimmen")).toHaveText("6,1, nur 40 Stimmen");
  await header(page, /IMDb/).getByRole("button").click();
  await expect(header(page, /IMDb/)).toHaveAttribute("aria-sort", "descending");
  await header(page, /IMDb/).getByRole("button").click();
  await expect(header(page, /IMDb/)).toHaveAttribute("aria-sort", "none");
  await expect(films(page).first()).toContainText("Der lange Weg");
  await header(page, /^Film/).getByRole("button").click();
  await expect(header(page, /Größe/)).toHaveAttribute("aria-sort", "none");
  await expect(films(page)).toHaveText([/Der lange Weg/, /Die Uhrmacherin/, /Sommer in Grünberg/]);
  await expect(page.getByText("von A bis Z", { exact: true })).toBeVisible();
});

test("die Jahresauswahl zeigt einzelne Jahre, sperrt leere und verbindet sich mit dem Genre", async ({ page }) => {
  await open(page);
  const button = page.getByRole("button", { name: /Alle Jahre/ });
  await button.click();
  const years = page.getByRole("group", { name: "Erscheinungsjahr" });
  await expect(years.getByRole("button", { name: "2015" })).toBeDisabled();
  await expect(years.getByRole("button", { name: "Frühere Jahre" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(years).toBeHidden();
  await button.click();
  await page.getByRole("heading", { level: 1 }).click();
  await expect(years).toBeHidden();
  await button.click();
  await years.getByRole("button", { name: "2019" }).click();
  const opener = page.getByRole("button", { expanded: true });
  await expect(opener).toHaveText("2019 ▾");
  // A second year makes a period
  await years.getByRole("button", { name: "2021" }).click();
  await expect(opener).toHaveText("2019 bis 2021 ▾");
  await expect(films(page)).toHaveCount(2);
  await years.getByRole("button", { name: "2019" }).click();
  await page.keyboard.press("Escape");
  await expect(films(page)).toHaveText([/Sommer in Grünberg/]);
  await page.getByRole("combobox", { name: "Genre" }).selectOption("Drama");
  await expect(page.getByText("Kein Film passt dazu.")).toBeVisible();
  await page.getByRole("button", { name: "2019", exact: true }).click();
  await years.getByRole("button", { name: "Alle Jahre" }).click();
  await expect(page).not.toHaveURL(/year=/);
  await expect(page.getByRole("heading", { name: /2 Filme/ })).toBeVisible();
});

test("vor der Bestätigung, wessen Stand zählt, löscht die Vorschau nichts", async ({ page }) => {
  await open(page);
  await tick(page, /Der lange Weg/).check();
  await bar(page)
    .getByRole("button", { name: /Weg damit/ })
    .click();
  const preview = page.getByRole("dialog", { name: "Diese Dateien in die Sicherung verschieben" });
  await expect(preview).toContainText("Die gewählten Personen passen nicht mehr zum Server");
  await expect(preview.getByRole("button", { name: move })).toBeDisabled();
});

test("„Doppelt“ zeigt die Fassungen, löscht nur die angekreuzte nach Vorschau und holt sie zurück", async ({ page }) => {
  await open(page);
  await confirmPeople(page);
  await page.goto("/library?tab=cleanup");
  await expect(page.getByText("Doppelt: 2 Fassungen")).toBeVisible();
  await expect(page.getByText("Nur Französisch")).toBeVisible();
  await page.getByRole("combobox", { name: "Hinweis" }).selectOption("duplicate");
  await expect(page.getByRole("heading", { name: /1 Film ·/ })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Alle auswählen" })).toHaveCount(0);
  await expect(bar(page).getByRole("button", { name: "Behalten" })).toHaveCount(0);
  await tick(page, /Fassung 1$/).check();
  await tick(page, /Fassung 2$/).check();
  await expect(bar(page)).toContainText("Achtung: Von Sommer in Grünberg bleibt keine Fassung übrig");
  await tick(page, /Fassung 1$/).uncheck();
  await expect(bar(page)).toContainText("1 Fassung ausgewählt, die andere bleibt");
  await shot(page, "duplicates-desktop", false);
  await bar(page)
    .getByRole("button", { name: /Weg damit/ })
    .click();
  const preview = page.getByRole("dialog", { name: "Diese Dateien in die Sicherung verschieben" });
  await expect(preview).toContainText("1 andere Fassung bleibt");
  await expect(preview.getByText("Sommer in Grünberg (2019) - 480p.mkv")).toBeVisible();
  await expect(preview.getByText("Sommer in Grünberg (2019).mkv")).toHaveCount(0);
  await shot(page, "preview", false);
  await preview.getByRole("button", { name: move, exact: true }).click();
  await page
    .getByRole("dialog", { name: /in die Sicherung verschieben\?/ })
    .getByRole("button", { name: move, exact: true })
    .click();
  await expect(page.getByText("1 Eintrag in die Sicherung verschoben.")).toBeVisible();
  const folder = path.join(movies, "Sommer in Grünberg (2019)");
  expect(fs.existsSync(path.join(folder, "Sommer in Grünberg (2019).mkv"))).toBe(true);
  expect(fs.existsSync(path.join(folder, "Sommer in Grünberg (2019) - 480p.mkv"))).toBe(false);
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(page.getByText("Zurückgeholt.")).toBeVisible();
  expect(fs.existsSync(path.join(folder, "Sommer in Grünberg (2019) - 480p.mkv"))).toBe(true);
});

test("„Behalten“ nimmt Filme aus der Liste und lässt sich zurücknehmen", async ({ page }) => {
  await open(page);
  await tick(page, /Der lange Weg/).check();
  await bar(page).getByRole("button", { name: "Behalten" }).click();
  await expect(page.getByRole("heading", { name: /2 Filme/ })).toBeVisible();
  await page.getByRole("combobox", { name: "Hinweis" }).selectOption("kept");
  await expect(films(page)).toHaveText([/Der lange Weg/]);
  await tick(page, /Der lange Weg/).check();
  await bar(page).getByRole("button", { name: "Nicht mehr behalten" }).click();
  await expect(page.getByRole("heading", { name: /3 Filme/ })).toBeVisible();
});

test("am Telefon bleibt die Seite in der Breite, Ankreuzen und Leiste gehen", async ({ browser }) => {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: "dark" });
  const page = await phone.newPage();
  await open(page);
  await expect(page.getByRole("heading", { name: /3 Filme/ })).toBeVisible();
  // With nothing ticked the list is not covered
  await expect(bar(page)).toBeHidden();
  await tick(page, /Der lange Weg/).check();
  await expect(bar(page)).toContainText("1 ausgewählt");
  await expect(bar(page).getByRole("button", { name: /Weg damit −/ })).toBeInViewport();
  await fits(page);
  await shot(page, "phone", false);
  await phone.close();
});

test("„Alle auswählen“ lässt Favoriten weg, einzeln gehen sie; „Verkleinern“ öffnet den Dialog", async ({ page }) => {
  jellyfin.items.find((i) => i.id === "m0")!.watch = { anna: { favorite: true } };
  // Asked anew once the choice of people changes
  const store = db();
  setSettings(store, { watched: { users: [`jellyfin:127.0.0.1:${jellyfinPort}:anna`], mode: "all" } });
  store.$client.close();
  await open(page);
  await expect(page.getByText("Favorit", { exact: false }).first()).toBeVisible();
  await tick(page, /^Alle auswählen/).check();
  await expect(bar(page)).toContainText("2 ausgewählt");
  await expect(bar(page)).toContainText("„Alle“ lässt aus: 1 Favorit");
  await tick(page, /Der lange Weg/).check();
  await expect(bar(page)).toContainText("3 ausgewählt");
  await shot(page, "desktop", false);
  await bar(page)
    .getByRole("button", { name: /Verkleinern/ })
    .click();
  await expect(page.getByRole("dialog", { name: "Verkleinern" })).toContainText("3 Filme");
});

test("vor dem Verschieben steht da, nach wie vielen Tagen die Sicherungen endgültig weg sind", async ({ page }) => {
  const store = db();
  setSettings(store, { backupDays: 30 });
  store.$client.close();
  await open(page);
  await tick(page, /Die Uhrmacherin/).check();
  await bar(page)
    .getByRole("button", { name: /Weg damit/ })
    .click();
  const preview = page.getByRole("dialog", { name: "Diese Dateien in die Sicherung verschieben" });
  await expect(preview).toContainText("30 Tage lang im Verlauf zurückholen");
});

test("Metacritic kommt erst nach dem Einschalten dazu, und der Schlüssel kommt nie zurück", async ({ page }) => {
  const store = db();
  // Answers for every film: with them, a key asks OMDb for nothing
  for (const [n, metascore] of [null, 31, 70].entries())
    saveOmdbRating(store, { imdbId: `tt${n + 1}`, tomatoes: null, metascore, fetchedAt: Date.now() });
  store.$client.close();
  await open(page);
  await expect(page.getByRole("heading", { name: /3 Filme/ })).toBeVisible();
  await expect(page.getByRole("cell", { name: "31", exact: true })).toHaveCount(0);
  await page.goto("/settings");
  await page.getByRole("button", { name: "Kritikerwertungen einschalten" }).click();
  await page.getByLabel("OMDb-Schlüssel (Kritikerwertungen)").fill("e2esecret");
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText(/OMDb: (\d+) von \1 Filmen geladen\./)).toBeVisible();
  await page.reload();
  expect(await page.content()).not.toContain("e2esecret");
  await page.goto("/library?tab=cleanup");
  await expect(page.getByRole("cell", { name: "31", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "70", exact: true })).toBeVisible();
});

test("vom Titel zurück steht alles wie vorher: Filter, Sortierung, Kreuze; später ist nichts mehr angekreuzt", async ({ page }) => {
  await open(page);
  await page.getByRole("combobox", { name: "Genre" }).selectOption("Drama");
  await header(page, /Größe/).getByRole("button").click();
  await tick(page, /Der lange Weg/).check();
  await expect(page).toHaveURL(/genre=Drama/);
  await expect(page).toHaveURL(/sort=/);
  const sorted = page.url();
  await page.getByRole("link", { name: /Der lange Weg/ }).click();
  await page.getByRole("link", { name: /Zurück zur Mediathek/ }).click();
  await expect(page).toHaveURL(sorted);
  await expect(tick(page, /Der lange Weg/)).toBeChecked();
  await expect(page.getByRole("combobox", { name: "Genre" })).toHaveValue("Drama");
  await page.getByRole("link", { name: /Der lange Weg/ }).click();
  await page.goBack();
  await expect(tick(page, /Der lange Weg/)).toBeChecked();
  // By way of another page the ticks are gone
  await page.getByRole("tab", { name: "Prüfung" }).click();
  await page.getByRole("tab", { name: "Aufräumen" }).click();
  await expect(tick(page, /Der lange Weg/)).not.toBeChecked();
});

test("Kreuze bleiben unter anderen Filtern, die Leiste zählt sie, die Vorschau nennt jede Datei und sagt, wann Platz wird", async ({
  page,
}) => {
  const store = db();
  setSettings(store, { backupDays: 30, watched: { users: [`jellyfin:127.0.0.1:${jellyfinPort}:anna`], mode: "all" } });
  store.$client.close();
  await open(page);
  await tick(page, /Der lange Weg/).check();
  await tick(page, /Die Uhrmacherin/).check();
  await page.getByRole("combobox", { name: "Genre" }).selectOption("Komödie");
  await expect(bar(page)).toContainText("2 davon gerade nicht zu sehen");
  await tick(page, /^Alle auswählen/).check();
  await expect(bar(page)).toContainText("3 ausgewählt");
  await tick(page, /^Alle auswählen/).uncheck();
  await expect(bar(page)).toContainText("2 ausgewählt");
  await bar(page)
    .getByRole("button", { name: /Weg damit/ })
    .click();
  const preview = page.getByRole("dialog", { name: "Diese Dateien in die Sicherung verschieben" });
  await expect(preview.getByRole("heading", { level: 3 })).toHaveCount(2);
  await expect(preview).toContainText(
    "30 Tage lang im Verlauf zurückholen. Danach löscht namarr sie von selbst endgültig; erst dann ist der Platz frei.",
  );
  await expect(preview).toContainText("Frei, sobald endgültig gelöscht");
});

test("die Jahresauswahl passt auch auf ein schmales Telefon", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await open(page);
  await expect(page.getByRole("heading", { name: /3 Filme/ })).toBeVisible();
  // Nothing of the table sticks out of its box, also not what only screen readers get
  await fits(page);
  await page.getByRole("button", { name: /Alle Jahre/ }).click();
  const years = page.getByRole("group", { name: "Erscheinungsjahr" });
  for (const control of [years, years.getByRole("button", { name: "Spätere Jahre" })]) await expect(control).toBeInViewport({ ratio: 1 });
  await fits(page);
});

test("eine Zeile sagt, warum nichts gelöscht wird, und führt in die Einstellungen", async ({ page }) => {
  const store = db();
  setSettings(store, { watched: undefined });
  store.$client.close();
  await open(page);
  await expect(page.getByText("Noch nicht bestätigt, wessen Stand zählt.", { exact: false })).toBeVisible();
  await page.getByRole("link", { name: "Einstellungen öffnen" }).click();
  await expect(page.getByRole("button", { name: "Auswahl bestätigen" })).toBeVisible();
});

test("ein von Hand angekreuzter Favorit: die Vorschau sagt es oben und in der letzten Frage", async ({ page }) => {
  jellyfin.items.find((i) => i.id === "m0")!.watch = { anna: { favorite: true } };
  const store = db();
  setSettings(store, {
    watched: { users: [`jellyfin:127.0.0.1:${jellyfinPort}:ben`, `jellyfin:127.0.0.1:${jellyfinPort}:anna`], mode: "all" },
  });
  store.$client.close();
  await open(page);
  await tick(page, /Der lange Weg/).check();
  await bar(page)
    .getByRole("button", { name: /Weg damit/ })
    .click();
  const preview = page.getByRole("dialog", { name: "Diese Dateien in die Sicherung verschieben" });
  await expect(preview).toContainText("Dabei ist 1 Favorit.");
  await preview.getByRole("button", { name: move, exact: true }).click();
  await expect(page.getByRole("dialog", { name: /in die Sicherung verschieben\?/ })).toContainText("Dabei ist 1 Favorit.");
});

test("„Serien“ klappt Staffeln auf, filtert sie und löscht die angekreuzte nach Vorschau, mit Rückgängig", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: /^Serien 1$/ }).click();
  await expect(page).toHaveURL(/kind=series/);
  await expect(page.getByRole("heading", { name: /^1 Serie ·/ })).toBeVisible();
  await page.getByRole("button", { name: "Staffeln von Hafenwache (2016)" }).click();
  const table = page.getByRole("table", { name: "Serien und Staffeln" });
  await expect(table.getByRole("row", { name: /Staffel 1/ })).toContainText("2023");
  await expect(table.getByRole("row", { name: /Staffel 2/ })).toContainText("Nie");
  await shot(page, "series-desktop", false);
  await page.getByRole("combobox", { name: "Hinweis" }).selectOption("never");
  await expect(table).toContainText("1 Staffel von 2");
  await expect(table.getByRole("row", { name: /Staffel 1/ })).toHaveCount(0);
  await page.getByRole("combobox", { name: "Hinweis" }).selectOption("");
  await page.getByRole("button", { name: "Staffeln von Hafenwache (2016)" }).click();

  const all = tick(page, /alle Staffeln/);
  await all.check();
  await expect(bar(page)).toContainText("2 Staffeln ausgewählt");
  await tick(page, /Staffel 2$/).uncheck();
  expect(await all.evaluate((box: HTMLInputElement) => box.indeterminate)).toBe(true);
  await bar(page)
    .getByRole("button", { name: /Weg damit/ })
    .click();
  const preview = page.getByRole("dialog", { name: "Diese Dateien in die Sicherung verschieben" });
  await expect(preview).toContainText("Hafenwache (2016), Staffel 1");
  await expect(preview).toContainText("3 Folgen · zuletzt angesehen 2023");
  await expect(preview).toContainText("zählen danach nicht als fehlend");
  await shot(page, "series-preview", false);
  await preview.getByRole("button", { name: move, exact: true }).click();
  await page
    .getByRole("dialog", { name: /1 Staffel löschen\?/ })
    .getByRole("button", { name: move, exact: true })
    .click();
  await expect(page.getByText("1 Eintrag in die Sicherung verschoben.")).toBeVisible();
  const first = path.join(tv, "Hafenwache", "Staffel 1", "Hafenwache - S01E01.mkv");
  expect(fs.existsSync(first)).toBe(false);
  expect(fs.existsSync(path.join(tv, "Hafenwache", "Staffel 2", "Hafenwache - S02E01.mkv"))).toBe(true);
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(page.getByText("Zurückgeholt.")).toBeVisible();
  expect(fs.existsSync(first)).toBe(true);
});

test("am Telefon und hell passt auch die Serienansicht", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 360, height: 800 }, baseURL: base, colorScheme: "light" });
  const page = await context.newPage();
  await open(page, "?tab=cleanup&kind=series");
  await page.getByRole("button", { name: "Staffeln von Hafenwache (2016)" }).click();
  await expect(bar(page)).toBeHidden();
  await tick(page, /alle Staffeln/).check();
  await expect(bar(page)).toBeVisible();
  await fits(page);
  await shot(page, "series-phone", false);
  await context.close();
});

test("über der Liste steht, wie weit „Verkleinern“ ist und was nicht ging, bis man es ausblendet", async ({ page }) => {
  const store = db();
  for (const [name, state, reason] of [
    ["Der lange Weg nach Norden (2014)", "done", null],
    ["Die Uhrmacherin (2021)", "failed", "Kein Platz mehr auf der Platte"],
  ] as const) {
    const row = getLibraryFileByPath(store, path.join(movies, name, `${name}.mkv`))!;
    const file = { fileId: row.id, path: row.path, size: row.size, mtime: 0 };
    addConversion(store, { ...file, format: "h265", quality: "balanced", state, reason });
  }
  store.$client.close();
  await open(page);
  await expect(page.getByText("Verkleinern: 1 von 2 fertig")).toBeVisible();
  await page.getByText("1 ging nicht").click();
  await expect(page.getByText(/Kein Platz mehr auf der Platte/)).toBeVisible();
  await expect(page.locator("details").getByRole("link", { name: "Die Uhrmacherin (2021)" })).toBeVisible();
  await shot(page, "conversions-desktop", false);
  await page.setViewportSize({ width: 360, height: 800 });
  await fits(page);
  await page.getByRole("button", { name: "Ausblenden" }).click();
  await page.reload();
  await expect(page.getByRole("heading", { name: /Filme? ·/ })).toBeVisible();
  await expect(page.getByText("Verkleinern: 1 von 2 fertig")).toHaveCount(0);
});
