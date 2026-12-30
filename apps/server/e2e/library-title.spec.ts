import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { openDatabase, setFileMedia, setSettings, syncLibraryEpisodes, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { expect, test } from "@playwright/test";
import { menuItem } from "./menu";

const root = path.resolve("e2e/.tmp/title-review");
const base = "http://127.0.0.1:8467";
let proc: ChildProcess, q: http.Server, id: number, film: number;
/** How long the search takes to answer. */
let delay = 0;
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });
test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(path.join(root, "tv"), { recursive: true });
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  q = http
    .createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      const answer =
        req.method === "POST"
          ? { download: { id: "d1", title: "Dark.S01E01", category: "tv", state: "queued" } }
          : { items: [{ id: "r1", title: "Dark.S01E01.German.1080p.WEB.h264-GRP" }], complete: true };
      setTimeout(() => res.end(JSON.stringify(answer)), delay);
    })
    .listen(8468);
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  setSettings(db, {
    quasarr: { url: "http://127.0.0.1:8468", apiKey: "k", afterImport: "keep" },
    folders: [{ path: path.join(root, "tv"), name: "tv", kind: "series", default: true }],
  } as never);
  id = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: "70523",
    kind: "series",
    title: "Dark",
    imdbId: "tt5753856",
    rootFolder: path.join(root, "tv"),
  }).id;
  syncLibraryEpisodes(
    db,
    id,
    [1, 2].map((season) => ({ season, episode: 1, title: `Folge ${season}`, airDate: "2020-01-01" })),
  );
  film = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: "438631",
    kind: "movie",
    title: "Dune",
    rootFolder: path.join(root, "tv"),
  }).id;
  // Not on disk, so the inspection leaves it as it is
  const file = upsertLibraryFile(db, { titleId: film, path: path.join(root, "tv", "Dune.mkv"), size: 4e10 });
  const audio = Array.from({ length: 12 }, () => ({
    codec: "eac3",
    profile: "Dolby Digital Plus + Dolby Atmos",
    channels: 8,
    language: "en",
  }));
  setFileMedia(db, file, { size: 4e10, mtime: 1, width: 3840, height: 1600, hdr: "DV", duration: 9300, audio, subtitles: [] }, []);
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8467",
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
  proc.kill("SIGTERM");
  q.close();
});
test("Suchtreffer: nach einem Staffelwechsel bleibt geladen geladen und der Fokus auf der Staffel", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto(`/library/${id}`);
  await page
    .getByRole("button", { name: /: S01E01$/ })
    .first()
    .click();
  const result = page.getByRole("listitem").filter({ hasText: "Dark.S01E01.German.1080p" }).last().getByRole("button");
  await result.click();
  await expect(result).toBeDisabled();
  const seasons = page.getByRole("group", { name: "Staffeln" });
  await seasons.getByRole("button", { name: /^Staffel 2/ }).click();
  await expect(page.getByTitle("Folge 2")).toBeVisible();
  await seasons.getByRole("button", { name: /^Staffel 1/ }).click();
  await expect(page.getByTitle("Folge 1")).toBeVisible();
  await expect.soft(seasons.getByRole("button", { name: /^Staffel 1/ })).toBeFocused({ timeout: 3000 });
  if (await result.count()) await expect.soft(result).toBeDisabled({ timeout: 3000 });
});

test("Suche: nach einem Staffelwechsel sucht der nächste Klick, auch wenn die erste Suche noch läuft", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  delay = 3000;
  await page.goto(`/library/${id}?season=1`);
  await page.getByRole("button", { name: "Suchen: S01E01" }).click();
  await expect(page.getByRole("heading", { name: "Quasarr: Dark S01E01" })).toBeVisible();
  await page
    .getByRole("group", { name: "Staffeln" })
    .getByRole("button", { name: /^Staffel 2/ })
    .click();
  await page.getByRole("button", { name: "Suchen: S02E01" }).click();
  await expect(page.getByRole("heading", { name: "Quasarr: Dark S02E01" })).toBeVisible();
  await expect(page.getByText("1 Treffer")).toBeVisible();
  delay = 0;
});

test("Tonspuren: bei zwölf ist der Rest eingeklappt, auch auf 320 px läuft nichts über", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto(`/library/${film}`);
  await expect(page.getByText("3840×1600 · Dolby Vision")).toBeVisible();
  const tracks = page.getByText("Dolby Digital Plus Atmos 7.1");
  await expect(tracks).toHaveCount(4);
  await page.getByRole("button", { name: "8 weitere Tonspuren" }).click();
  await expect(tracks).toHaveCount(12);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test("Folgenliste neu laden und Aktualisieren sagen, was herauskam", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto(`${base}/library/${id}`);
  const outcome = (text: RegExp) => expect(page.getByRole("status").filter({ hasText: text })).toBeVisible();
  const reload = async () => (await menuItem(page, "Folgenliste neu laden")).click();
  await reload();
  await outcome(/neue Folgen/);
  await reload();
  await outcome(/^Keine Änderungen$/);
  // Nothing of it is on the disk, and the library folder is empty: as if the drive were gone
  await page.goto(`${base}/library/${film}`);
  await (await menuItem(page, "Aktualisieren")).click();
  await outcome(/nicht erreichbar/);

  await page.goto("/library?tab=overview");
  await page.getByRole("button", { name: "Aktualisieren", exact: true }).click();
  await page.getByRole("link", { name: "Ordner hinzufügen oder ändern" }).click();
  await expect(page.getByLabel("Von selbst aktualisieren")).toBeVisible();
});
test("eine Serie aus „Aufräumen“ führt zu den Serien zurück, nicht zu den Filmen", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto(`/library/${id}?from=cleanup&kind=series`);
  await page.getByRole("link", { name: /Zurück zur Mediathek/ }).click();
  await expect(page).toHaveURL(/tab=cleanup/);
  await expect(page).toHaveURL(/kind=series/);
});

test("„Mehr“ geht mit der Tastatur auf, mit den Pfeilen durch und gibt den Fokus zurück", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto(`/library/${film}`);
  // Not the "Mehr" of the phone's navigation
  const more = page.locator("#main").getByRole("button", { name: "Mehr", exact: true });
  await more.focus();
  await page.keyboard.press("Enter");
  const items = page.getByRole("menuitem");
  await expect(items.first()).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(items.last()).toBeFocused();
  // Nothing of it over an edge
  const box = (await page.getByRole("menu").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.y + box.height).toBeLessThanOrEqual(700);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(more).toBeFocused();
});

test("Ohne IMDb und Kritiken führt ein Link zu ihrem Platz in den Einstellungen", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto(`/library/${id}`);
  await page.getByRole("link", { name: "IMDb und Kritiken einschalten" }).click();
  await expect(page).toHaveURL(/\/settings#ratings/);
  await expect(page.getByRole("button", { name: "Kritikerwertungen einschalten" })).toBeInViewport();
});
