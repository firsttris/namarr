import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { openDatabase, setSettings, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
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
  });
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
      rootFolder: movies,
    });
    upsertLibraryFile(db, { titleId: title.id, path: video, size });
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

test("ohne Medienserver sagt „Kann weg“, was einzurichten ist", async ({ page }) => {
  await signIn(page);
  await page.goto("/library?tab=gone");
  await expect(page.getByText(/Richte in den Einstellungen/)).toBeVisible();
});

test("„Kann weg“ zeigt Gesehenes, löscht nach Vorschau und Rückfrage und holt es zurück", async ({ page }) => {
  seed();
  const shots = process.env.SHOTS;
  const shot = async (name: string) => {
    if (!shots) return;
    // A picture taken right after the theme changed would show the colours half way
    await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important }" });
    await page.screenshot({ path: path.join(shots, `watched-${name}.png`), fullPage: true });
  };
  await signIn(page);
  await page.goto("/library?tab=gone");
  // Who counts is asked first: everybody is preselected, nothing is listed yet
  await expect(page.getByText(/bestätige die Auswahl/)).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Anna/ })).toBeChecked();
  await expect(page.getByText("Der lange Weg nach Norden")).toBeHidden();
  await shot("first");
  await page.getByRole("button", { name: "Auswahl bestätigen" }).click();
  await expect(page.getByRole("heading", { name: /3 Einträge/ })).toBeVisible();
  await expect(page.getByText("Die Uhrmacherin")).toBeHidden();
  const tick = page.getByRole("checkbox", { name: /Der lange Weg/ });
  await expect(tick).not.toBeChecked();
  await tick.check();
  await page.getByRole("checkbox", { name: /Hafenwache/ }).check();
  await shot("desktop-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot("desktop-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot("phone-dark");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.emulateMedia({ colorScheme: "light" });
  await shot("phone-light");
  await page.getByRole("button", { name: "Dateien ansehen" }).click();
  const dialog = page.getByRole("dialog", { name: "Diese Dateien in die Sicherung verschieben" });
  await expect(page.getByRole("dialog")).toContainText("bis du die Sicherung löschst");
  await expect(dialog.getByText("Der lange Weg nach Norden (2014).de.srt")).toBeVisible();
  await shot("preview-phone");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ colorScheme: "dark" });
  await shot("preview-desktop");
  const move = "In die Sicherung verschieben";
  await dialog.getByRole("button", { name: move, exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "2 Einträge in die Sicherung verschieben?" });
  await shot("confirm");
  await confirm.getByRole("button", { name: move, exact: true }).click();
  await expect(page.getByText("2 Einträge in die Sicherung verschoben.")).toBeVisible();
  const film = path.join(movies, "Der lange Weg nach Norden (2014)");
  expect(fs.readdirSync(film).every((f) => f.includes(".namarr-bak-"))).toBe(true);
  await shot("deleted");

  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(page.getByText("Zurückgeholt.")).toBeVisible();
  expect(fs.readdirSync(film).sort()).toHaveLength(3);
  await expect(page.getByRole("heading", { name: /3 Einträge/ })).toBeVisible();

  await page.getByRole("button", { name: /Sommer in Grünberg \(2019\) behalten/ }).click();
  await expect(page.getByRole("heading", { name: /2 Einträge/ })).toBeVisible();
  await page.getByText("Behalten (1)").click();
  await page.getByRole("button", { name: /wieder vorschlagen/ }).click();
  await expect(page.getByRole("heading", { name: /3 Einträge/ })).toBeVisible();
  await page.getByRole("button", { name: "Nie gesehen" }).click();
  await expect(page.getByText("Die Uhrmacherin (2021)")).toBeVisible();
  await shot("never");
  await page.goto("/library?tab=check#backups");
  await expect(page.getByRole("heading", { name: "Sicherungen ersetzter und gelöschter Dateien" })).toBeVisible();
});

test("vor dem Verschieben steht da, nach wie vielen Tagen die Sicherungen endgültig weg sind", async ({ page }) => {
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  setSettings(db, { backupDays: 30 });
  db.$client.close();
  await signIn(page);
  await page.goto("/library?tab=gone");
  await page.getByRole("checkbox", { name: /Der lange Weg/ }).check();
  await page.getByRole("button", { name: "Dateien ansehen" }).click();
  const preview = page.getByRole("dialog", { name: "Diese Dateien in die Sicherung verschieben" });
  await expect(preview).toContainText("30 Tage lang im Verlauf zurückholen");
  await preview.getByRole("button", { name: "In die Sicherung verschieben", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "1 Eintrag in die Sicherung verschieben?" })).toContainText("30 Tage");
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "watched-confirm-days.png") });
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
  await page.getByRole("tab", { name: "Kann weg" }).click();
  await page.getByRole("checkbox", { name: /Der lange Weg/ }).check();
  await page.getByRole("button", { name: "Dateien ansehen" }).click();
  const preview = page.getByRole("dialog", { name: "Diese Dateien in die Sicherung verschieben" });
  await expect(preview.getByText("Der lange Weg nach Norden (2014).de.srt")).toBeVisible();
  await expect(preview).toContainText("30 Tage lang im Verlauf zurückholen", { timeout: 3000 });
});

test("„Neu abfragen“ fragt einmal neu, danach fragt „Behalten“ den Medienserver nicht jedes Mal", async ({ page }) => {
  await signIn(page);
  await page.goto("/library?tab=gone");
  await expect(page.getByRole("heading", { name: /Einträge/ })).toBeVisible();
  await page.getByRole("button", { name: "Neu abfragen" }).click();
  await expect(page.getByRole("button", { name: "Neu abfragen" })).toBeEnabled();
  await page.waitForTimeout(500);
  const before = reads;
  await page.getByRole("button", { name: /Sommer in Grünberg \(2019\) behalten/ }).click();
  await expect(page.getByText("Behalten (1)")).toBeVisible();
  await page.waitForTimeout(500);
  expect(reads).toBe(before);
});
