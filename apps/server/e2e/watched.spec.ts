import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import {
  openDatabase,
  replaceImdbRatings,
  saveOmdbRating,
  setFilmInfo,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { expect, type Page, test } from "@playwright/test";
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
/** How often the media server was asked for its items. */
let reads = 0;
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

function seed() {
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  setSettings(db, {
    folders: [
      { path: movies, name: "Filme", kind: "movies" },
      { path: tv, name: "Serien", kind: "series" },
    ],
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
    upsertLibraryFile(db, { titleId: title.id, path: video, size });
    setFilmInfo(db, title, {
      genres: [n === 1 ? "Komödie" : "Drama"],
      overview: "Eine Familie erbt ein Haus am Meer und merkt zu spät, dass niemand darin wohnen will, der schlafen möchte.",
    });
    // The critics' ratings the media server has stored; shown only once they are turned on
    jellyfin.items.push({ id: `m${n}`, type: "Movie", path: video, ids: { Tmdb: String(n + 1) }, watch, critic: [30, 12][n] });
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
  db.$client.close();
}

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(movies, { recursive: true });
  fs.mkdirSync(tv, { recursive: true });
  server = http.createServer(async (req, res) => {
    if (req.url?.startsWith("/Items")) reads++;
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

const shots = process.env.SHOTS;
async function shot(page: Page, name: string, fullPage = true) {
  if (!shots) return;
  // A picture taken right after the theme changed would show the colours half way
  await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important }" });
  await page.screenshot({ path: path.join(shots, `sortout-${name}.png`), fullPage });
}
const fits = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
const go = (page: Page, name: RegExp) => page.getByRole("checkbox", { name });

test("ohne Medienserver sagt „Aussortieren“, was unbekannt bleibt", async ({ page }) => {
  await signIn(page);
  await page.goto("/library?tab=gone");
  await expect(page.getByText(/Ohne Medienserver weiß namarr nicht/)).toBeVisible();
  await expect(page.getByRole("button", { name: "IMDb-Wertungen einschalten" })).toBeVisible();
});

test("„Aussortieren“ zeigt Gründe, löscht nach Übersicht, Vorschau und Rückfrage und holt es zurück", async ({ page }) => {
  seed();
  await signIn(page);
  await page.goto("/library?tab=gone");
  // Who counts is asked first: everybody is preselected, nothing is listed yet
  await expect(page.getByText(/bestätige die Auswahl/).first()).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Anna/ })).toBeChecked();
  await expect(page.getByText("Der lange Weg nach Norden")).toBeHidden();
  await page.getByRole("button", { name: "Auswahl bestätigen" }).click();
  await expect(page.getByRole("heading", { name: /4 Einträge/ })).toBeVisible();
  await expect(page.getByText(/IMDb 4,3 bei 21\.000 Stimmen · einmal gesehen, zuletzt/)).toBeVisible();
  await expect(page.getByText(/nie gesehen, da seit 01\.01\.20(15|20), gerechnet ab/)).toBeVisible();
  const tick = go(page, /Der lange Weg/);
  await expect(tick).not.toBeChecked();
  await tick.check();
  await go(page, /Hafenwache/).check();
  await shot(page, "desktop-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot(page, "desktop-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByText("Wer zählt, IMDb und Gründe").click();
  await page.getByText("Gründe und Schwellen").click();
  await shot(page, "phone-dark");
  await fits(page);
  await page.emulateMedia({ colorScheme: "light" });
  await shot(page, "phone-light");
  await page.getByRole("button", { name: "Auswahl ansehen" }).click();
  const overview = page.getByRole("dialog", { name: "Das kann weg" });
  await expect(overview.getByRole("button", { name: /herausnehmen/ })).toHaveCount(2);
  await shot(page, "overview-phone", false);
  await overview.getByRole("button", { name: "Dateien ansehen" }).click();
  const dialog = page.getByRole("dialog", { name: "Diese Dateien in die Sicherung verschieben" });
  await expect(dialog).toContainText("bis du die Sicherung löschst");
  await expect(dialog.getByText("Der lange Weg nach Norden (2014).de.srt")).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1000 });
  const move = "In die Sicherung verschieben";
  await dialog.getByRole("button", { name: move, exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "2 Einträge in die Sicherung verschieben?" });
  await confirm.getByRole("button", { name: move, exact: true }).click();
  await expect(page.getByText("2 Einträge in die Sicherung verschoben.")).toBeVisible();
  const film = path.join(movies, "Der lange Weg nach Norden (2014)");
  expect(fs.readdirSync(film).every((f) => f.includes(".namarr-bak-"))).toBe(true);
  await shot(page, "deleted");

  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(page.getByText("Zurückgeholt.")).toBeVisible();
  expect(fs.readdirSync(film).sort()).toHaveLength(3);
  await expect(page.getByRole("heading", { name: /4 Einträge/ })).toBeVisible();
  await expect(go(page, /Der lange Weg/)).not.toBeChecked();
  await page.goto("/library?tab=check#backups");
  await expect(page.getByRole("heading", { name: "Sicherungen ersetzter und gelöschter Dateien" })).toBeVisible();
});

test("der Durchgang geht mit Tasten, Knöpfen und Wischen, merkt sich alles und nimmt den letzten Schritt zurück", async ({
  page,
  browser,
}) => {
  await signIn(page);
  await page.goto("/library?tab=gone");
  await page.getByRole("button", { name: /Einzeln durchgehen \(3 offen\)/ }).click();
  const pass = page.getByRole("dialog", { name: "Einzeln durchgehen" });
  const title = pass.getByRole("heading", { level: 3 });
  const progress = pass.getByText(/von 3 ·/);
  await expect(progress).toHaveText(/0 von 3 · 0 B würden frei/);
  const first = (await title.textContent())!;
  await expect(pass).toContainText("Eine Familie erbt");
  await shot(page, "pass-desktop-light", false);
  await page.keyboard.press("ArrowLeft");
  await expect(progress).toHaveText(/1 von 3/);
  await expect(title).not.toHaveText(first);
  const second = (await title.textContent())!;
  await page.waitForTimeout(350);
  await page.keyboard.press("ArrowDown");
  await expect(title).not.toHaveText(second);
  const third = (await title.textContent())!;
  await page.waitForTimeout(350);
  await pass.getByRole("button", { name: "Behalten" }).click();
  await expect(title).toHaveText(second);
  await expect(progress).toHaveText(/2 von 3/);
  await page.keyboard.press("Backspace");
  await expect(title).toHaveText(third);
  await pass.getByRole("button", { name: "Anhalten" }).click();

  // Taken up again, here on a phone: the choice and what was put off are still there
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: "dark" });
  const small = await phone.newPage();
  await signIn(small);
  await small.goto("/library?tab=gone");
  await small.getByRole("button", { name: /Einzeln durchgehen \(2 offen\)/ }).click();
  const card = small.getByRole("dialog", { name: "Einzeln durchgehen" });
  await expect(card.getByRole("heading", { level: 3 })).toHaveText(third);
  await shot(small, "pass-phone-dark", false);
  await fits(small);
  const box = (await card.getByRole("article").boundingBox())!;
  const cdp = await phone.newCDPSession(small);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", x?: number) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: x === undefined ? [] : [{ x, y: box.y + 100 }] });
  await touch("touchStart", 100);
  for (let x = 120; x <= 320; x += 40) await touch("touchMove", x);
  await touch("touchEnd");
  await expect(card.getByRole("heading", { level: 3 })).toHaveText(second);
  await phone.close();
});

test("vor dem Verschieben steht da, nach wie vielen Tagen die Sicherungen endgültig weg sind", async ({ page }) => {
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  setSettings(db, { backupDays: 30 });
  db.$client.close();
  await signIn(page);
  await page.goto("/library?tab=gone");
  await page.getByRole("button", { name: "Auswahl ansehen" }).click();
  await page.getByRole("dialog", { name: "Das kann weg" }).getByRole("button", { name: "Dateien ansehen" }).click();
  const preview = page.getByRole("dialog", { name: "Diese Dateien in die Sicherung verschieben" });
  await expect(preview).toContainText("30 Tage lang im Verlauf zurückholen");
  await preview.getByRole("button", { name: "In die Sicherung verschieben", exact: true }).click();
  await expect(page.getByRole("dialog", { name: /in die Sicherung verschieben\?/ })).toContainText("30 Tage");
});

test("die Vorschau kennt eine Aufbewahrung, die eben erst unter „Prüfung“ eingestellt wurde", async ({ page }) => {
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  setSettings(db, { backupDays: undefined });
  db.$client.close();
  await signIn(page);
  await page.goto("/library?tab=gone");
  await expect(page.getByRole("heading", { name: /Einträge/ })).toBeVisible();
  // Off to the backups: from now on they are deleted for good after 30 days
  await page.getByRole("tab", { name: "Prüfung" }).click();
  const keep = page.locator("#backups").getByRole("combobox");
  await keep.selectOption("30");
  await page.getByRole("dialog").getByRole("button", { name: "Löschen" }).click();
  await expect(keep).toHaveValue("30");
  await expect(keep).toBeEnabled();
  await page.getByRole("tab", { name: "Aussortieren" }).click();
  await go(page, /Der lange Weg/).check();
  await page.getByRole("button", { name: "Auswahl ansehen" }).click();
  await page.getByRole("dialog", { name: "Das kann weg" }).getByRole("button", { name: "Dateien ansehen" }).click();
  const preview = page.getByRole("dialog", { name: "Diese Dateien in die Sicherung verschieben" });
  await expect(preview.getByText("Der lange Weg nach Norden (2014).de.srt")).toBeVisible();
  await expect(preview).toContainText("30 Tage lang im Verlauf zurückholen", { timeout: 3000 });
});

test("„Neu abfragen“ fragt einmal neu, danach fragt „Behalten“ den Medienserver nicht jedes Mal", async ({ page }) => {
  await signIn(page);
  await page.goto("/library?tab=gone");
  await expect(page.getByRole("heading", { name: /Einträge|Eintrag/ })).toBeVisible();
  await page.getByRole("button", { name: "Neu abfragen" }).click();
  await expect(page.getByRole("button", { name: "Neu abfragen" })).toBeEnabled();
  await page.waitForTimeout(500);
  const before = reads;
  await page.getByRole("button", { name: /Hafenwache · Staffel 1 behalten/ }).click();
  await expect(page.getByText(/Behalten \(\d\)/)).toBeVisible();
  await page.waitForTimeout(500);
  expect(reads).toBe(before);
});

test("Kritikerwertungen kommen erst nach dem Einschalten dazu, mit Quelle, und der Schlüssel kommt nie zurück", async ({ page }) => {
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  db.$client.exec("DELETE FROM library_choices; DELETE FROM library_keeps;");
  // Answers for every film: with them, a key asks OMDb for nothing
  for (const [n, metascore] of [null, 31, 40].entries())
    saveOmdbRating(db, { imdbId: `tt${n + 1}`, tomatoes: null, metascore, fetchedAt: Date.now() });
  db.$client.close();
  await signIn(page);
  await page.goto("/library?tab=gone");
  await expect(page.getByRole("heading", { name: /Einträge/ })).toBeVisible();
  await expect(page.getByText(/Kritik: /)).toHaveCount(0);
  const setup = page.getByText("Wer zählt, IMDb und Gründe");
  await setup.click();
  await page.getByRole("button", { name: "Kritikerwertungen einschalten" }).click();
  await expect(page.getByText("Kritik: 12 % positiv (Jellyfin), Metascore 31 (OMDb)", { exact: false })).toBeVisible();
  await expect(page.getByText("Publikum und Kritik finden ihn schwach", { exact: false })).toBeVisible();
  await expect(page.getByText("Die Meinungen gehen auseinander").last()).toBeVisible();

  await page.getByRole("link", { name: "Schlüssel eintragen" }).click();
  await page.getByLabel("OMDb-Schlüssel (Kritikerwertungen)").fill("e2esecret");
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText(/Gespeichert. Leer lassen zum Behalten/)).toBeVisible();
  await expect(page.getByLabel("OMDb-Schlüssel (Kritikerwertungen)")).toHaveValue("");
  await shot(page, "critics-key", false);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel("OMDb-Schlüssel (Kritikerwertungen)").scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "critics-key-phone-dark", false);
  await page.emulateMedia({ colorScheme: "light" });
  await shot(page, "critics-key-phone-light", false);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.reload();
  expect(await page.content()).not.toContain("e2esecret");

  await page.goto("/library?tab=gone");
  await setup.click();
  await expect(page.getByText(/OMDb: (\d+) von \1 Filmen geladen\./)).toBeVisible();
  await page.getByText("Gründe und Schwellen").click();
  await shot(page, "critics-desktop-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot(page, "critics-desktop-dark");
  await page.getByRole("button", { name: /Die Meinungen gehen auseinander/ }).click();
  await expect(page.getByRole("heading", { name: /1 Eintrag/ })).toBeVisible();
  await page.getByRole("button", { name: /^Alle \d/ }).click();
  await page.getByRole("button", { name: /Einzeln durchgehen/ }).click();
  const pass = page.getByRole("dialog", { name: "Einzeln durchgehen" });
  await expect(pass).toContainText("Kritik: ");
  await shot(page, "critics-pass-desktop-dark", false);
  await page.emulateMedia({ colorScheme: "light" });
  await shot(page, "critics-pass-desktop-light", false);
  await page.setViewportSize({ width: 390, height: 844 });
  await fits(page);
  await shot(page, "critics-pass-phone-light", false);
  await page.emulateMedia({ colorScheme: "dark" });
  await shot(page, "critics-pass-phone-dark", false);
  await pass.getByRole("button", { name: "Anhalten" }).click();
  await shot(page, "critics-phone-dark");
  await fits(page);
  await page.emulateMedia({ colorScheme: "light" });
  await shot(page, "critics-phone-light");
  // Off again: no trace but the offer
  await page.getByRole("button", { name: "Ausschalten" }).last().click();
  await expect(page.getByRole("button", { name: "Kritikerwertungen einschalten" })).toBeVisible();
  await expect(page.getByText(/Kritik: |Metascore \d|Meinungen/)).toHaveCount(0);
});

test.describe("Review", () => {
  /** Nothing chosen, three films open, nothing kept. */
  function fresh() {
    const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
    db.$client.exec("DELETE FROM library_choices; DELETE FROM library_keeps");
    db.$client.close();
  }
  async function openPass(page: Page) {
    fresh();
    await signIn(page);
    await page.goto("/library?tab=gone");
    await page.getByRole("button", { name: /Einzeln durchgehen \(3 offen\)/ }).click();
    return page.getByRole("dialog", { name: "Einzeln durchgehen" });
  }
  const BUSY = /("enabled","at","error","busy"\],"v":\[(?:\{[^}]*\},){3}\{"t":2,"s":)3/;

  test("ein Doppelklick wählt nur den gezeigten Film", async ({ page }) => {
    const pass = await openPass(page);
    await pass.getByRole("button", { name: "Kann weg" }).click();
    // The second click of a double click, 150 ms later
    await page.waitForTimeout(150);
    await pass.getByRole("button", { name: "Kann weg" }).click();
    await page.waitForTimeout(500);
    await expect(pass.getByText(/von 3 ·/)).toHaveText(/1 von 3/);
  });

  test("eine gehaltene Eingabetaste auf dem Knopf wählt nur den gezeigten Film", async ({ page }) => {
    const pass = await openPass(page);
    await pass.getByRole("button", { name: "Kann weg" }).focus();
    // Down again without up: a held key
    for (let i = 0; i < 4; i++) {
      await page.keyboard.down("Enter");
      await page.waitForTimeout(60);
    }
    await page.keyboard.up("Enter");
    await page.waitForTimeout(500);
    await expect(pass.getByText(/von 3 ·/)).toHaveText(/1 von 3/);
  });

  test("der gezeigte Film bleibt stehen, wenn im Hintergrund Wertungen dazukommen", async ({ page }) => {
    const rate = (last: string) => {
      const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
      replaceImdbRatings(
        db,
        ["tt1", "tt2", "tt3"].map((imdbId) => ({ imdbId, rating: imdbId === last ? 2 : 7, votes: 50_000 })),
      );
      db.$client.close();
    };
    rate("tt1");
    // As while the ratings load: the page asks again every 10 seconds
    let answered = 0;
    await page.route(/_serverFn/, async (route) => {
      const res = await route.fetch();
      const body = await res.text();
      if (BUSY.test(body)) answered++;
      await route.fulfill({ response: res, body: body.replace(BUSY, "$12") });
    });
    const pass = await openPass(page);
    const title = pass.getByRole("heading", { level: 3 });
    await expect(title).toHaveText(/Der lange Weg/);
    // The file of the day arrives while the user reads about the film
    rate("tt3");
    await page.waitForTimeout(12_000);
    expect(answered).toBeGreaterThan(1);
    await expect(title).toHaveText(/Der lange Weg/);
  });

  test("eine Antwort, die vor der Wahl losging, holt den Film nicht zurück", async ({ page }) => {
    let lists = 0;
    let arrived = () => {};
    let release = () => {};
    const waiting = new Promise<void>((r) => (arrived = r));
    const held = new Promise<void>((r) => (release = r));
    await page.route(/_serverFn/, async (route) => {
      const res = await route.fetch();
      const body = await res.text();
      if (BUSY.test(body) && ++lists === 2) {
        arrived();
        await held;
      }
      await route.fulfill({ response: res, body: body.replace(BUSY, "$12") });
    });
    const pass = await openPass(page);
    await waiting;
    await page.keyboard.press("ArrowLeft");
    const progress = pass.getByText(/von 3 ·/);
    await expect(progress).toHaveText(/1 von 3/);
    release();
    await page.waitForTimeout(1000);
    await expect(progress).toHaveText(/1 von 3/);
  });

  test("„da seit“ nennt nicht das Datum des ersten Gesehenen auf dem Server", async ({ page }) => {
    fresh();
    await signIn(page);
    await page.goto("/library?tab=gone");
    const row = page.getByRole("listitem").filter({ hasText: "Die Uhrmacherin" });
    await expect(row).toContainText("nie gesehen");
    // On the server since 2015, the file is of 2020; on 14.03.2023 somebody watched another film
    await expect(row).not.toContainText("da seit 14.03.2023");
  });

  test("eine Liste, die beim Speichern einer Wahl gelesen wurde, holt den Film nicht zurück", async ({ page }) => {
    let lists = 0;
    let listed = () => {};
    const read = new Promise<void>((r) => (listed = r));
    let hold = false;
    await page.route(/_serverFn/, async (route) => {
      // Saving takes a while, and meanwhile the page asks for the list as it does every 10 seconds
      if (hold && route.request().method() === "POST") await read;
      const res = await route.fetch();
      const body = await res.text();
      const busy = /("enabled","at","error","busy"\],"v":\[(?:\{[^}]*\},){3}\{"t":2,"s":)3/;
      const list = busy.test(body);
      // Ratings are loading for the first list only, so no later one hides it
      await route.fulfill({ response: res, body: ++lists && list && !hold ? body.replace(busy, "$12") : body });
      if (hold && list) listed();
    });
    const pass = await openPass(page);
    await page.waitForTimeout(500);
    hold = true;
    await page.keyboard.press("ArrowLeft");
    const progress = pass.getByText(/von 3 ·/);
    await expect(progress).toHaveText(/1 von 3/);
    await read;
    await page.waitForTimeout(1500);
    await expect(progress).toHaveText(/1 von 3/);
  });
});
