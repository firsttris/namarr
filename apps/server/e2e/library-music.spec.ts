import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { writeTags } from "../../../packages/core/src/tags/index.ts";
import { openFilters } from "./filters";

/** Its own process: a music folder in the shared one would change what the other specs see. */
const root = path.resolve("e2e/.tmp/library-music");
const movies = path.join(root, "movies");
const music = path.join(root, "music");
const album = path.join(music, "The Sample Band/First Light (2019)");
const base = "http://127.0.0.1:8491";
let proc: ChildProcess;
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(movies, { recursive: true });
  fs.writeFileSync(path.join(movies, "Dune.2021.German.720p.WEB.mkv"), "dune");
  fs.mkdirSync(album, { recursive: true });
  // Three of the four songs of the demo album, the last one without an artist, and no cover
  for (const [i, title] of ["Opening", "Morning Run", "Long Way Home"].entries()) {
    const file = path.join(album, `0${i + 1} - ${title}.flac`);
    fs.copyFileSync(path.resolve("../../packages/core/test/fixtures/tags/rich.flac"), file);
    await writeTags(file, {
      title,
      album: "First Light",
      artist: i === 2 ? null : ["The Sample Band"],
      albumArtist: i === 2 ? null : ["The Sample Band"],
      track: i + 1,
      date: "2019",
      // Without ffprobe only the ID says surely which album it is
      releaseId: "5f3a6d0c-1b52-4e0f-9a4e-0d6e8f4b1c01",
    });
  }
  for (const name of fs.readdirSync(album)) if (name.includes(".namarr-bak-")) fs.rmSync(path.join(album, name));
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8491",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_LOG_LEVEL: "warn",
      NAMARR_USER: "mediathek",
      NAMARR_PASSWORD: "e2e-geheim",
      NAMARR_DEMO: "1",
      NAMARR_ROOTS: [movies, music].join(","),
      NAMARR_FFPROBE: path.join(root, "no-ffprobe"),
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
});

/** Nothing of the album's card may stick out of it on a phone, in either language. */
async function fitsPhones(page: Page) {
  const size = page.viewportSize()!;
  for (const language of ["de", "en"]) {
    await page.context().addCookies([{ name: "namarr_lang", value: language, url: base }]);
    await page.reload();
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 800 });
      const outside = await page.getByRole("heading", { level: 1 }).evaluate((heading) => {
        const card = heading.closest(".grid")!;
        const { left, right } = card.getBoundingClientRect();
        return [...card.querySelectorAll("*")]
          .filter((e) => e.getBoundingClientRect().right > right + 0.5 || e.getBoundingClientRect().left < left - 0.5)
          .map((e) => e.textContent);
      });
      expect({ language, width, outside }).toEqual({ language, width, outside: [] });
    }
  }
  await page.context().addCookies([{ name: "namarr_lang", value: "de", url: base }]);
  await page.setViewportSize(size);
  await page.reload();
}

test("Musik in der Mediathek: einlesen, Liste, Albumseite, zum Umbenennen", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/settings?tab=folders");
  await page.getByLabel("Typ").nth(0).selectOption("movies");
  await page.getByLabel("Typ").nth(1).selectOption("music");
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Gespeichert")).toBeVisible();

  await page.goto("/library");
  // Before anything is read there is no such kind
  await expect(page.getByRole("button", { name: /^Musik/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Zum ersten Mal einlesen" }).click();
  const kind = page.getByRole("button", { name: /^Musik\s*1/ });
  await expect(kind).toBeVisible();
  // "All" stays films and series
  await expect(page.getByRole("button", { name: /^Alle\s*1/ })).toBeVisible();
  await kind.click();
  await expect(page).toHaveURL(/show=music/);
  await expect(page.getByRole("searchbox", { name: "Album, Künstler oder Lied suchen" })).toBeVisible();
  let filters = await openFilters(page);
  await expect(filters.panel.getByRole("combobox", { name: "Zustand der Dateien" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Genre" })).toHaveCount(0);
  await filters.done();
  const tile = page.getByRole("link", { name: /First Light/ });
  await expect(tile).toContainText("1 fehlt");
  await expect(tile).toContainText("The Sample Band");
  await expect(tile).toContainText("FLAC");
  // The mouse on the cover opens the large card with the songs; Escape closes it
  await tile.hover();
  const card = page.locator("[data-popup]");
  await page.mouse.move(...(await tile.boundingBox().then((b) => [b!.x + b!.width / 2, b!.y + b!.height / 2] as const)));
  await expect(card).toContainText("3/4 Lieder");
  await expect(card).toContainText("Morning Run");
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await page.getByRole("searchbox").fill("morning");
  await expect(tile).toBeVisible();
  await page.getByRole("searchbox").fill("nothing like it");
  await expect(tile).toHaveCount(0);
  await page.getByRole("searchbox").fill("");

  filters = await openFilters(page);
  await page.getByRole("combobox", { name: "Zustand der Dateien" }).selectOption("tags");
  await filters.done();
  await expect(page.getByText("In diesen Alben fehlen Tags wie Album, Künstler oder Nummer.")).toBeVisible();
  await page.getByRole("button", { name: "Tags ansehen und ergänzen" }).click();
  await expect(page).toHaveURL(/\/rename\?job=\d+/);
  await expect(page.getByRole("checkbox", { name: /^Tags schreiben/ })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Cover laden, wenn keins da ist" })).not.toBeChecked();

  await page.goto("/library?tab=overview&show=music");
  await page.getByRole("button", { name: "Liste" }).click();
  await page.getByRole("link", { name: /First Light/ }).click();
  await expect(page).toHaveURL(/\/library\/album\/\d+/);
  await expect(page.getByRole("heading", { name: "First Light (2019)" })).toBeVisible();
  await expect(page.getByText(/^3 von 4 Liedern, FLAC/)).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "Last Light" })).toContainText("keine Datei");
  await expect(page.getByRole("listitem").filter({ hasText: "Long Way Home" })).toContainText("Tags fehlen");
  await expect(page.getByRole("button", { name: "Falsches Album" })).toBeVisible();
  await fitsPhones(page);
  await page.getByRole("button", { name: "Ignorieren", exact: true }).click();
  await expect(page.getByRole("button", { name: "Nicht mehr ignorieren" })).toBeVisible();
  await page.getByRole("button", { name: "Nicht mehr ignorieren" }).click();
  await page.getByRole("button", { name: "Namen, Tags und Cover korrigieren" }).click();
  await expect(page).toHaveURL(/\/rename\?job=\d+/);
  await expect(page.getByRole("checkbox", { name: /^Tags schreiben/ })).toBeChecked();
  // The files hold a picture, which counts as a cover
  await expect(page.getByRole("checkbox", { name: "Cover laden, wenn keins da ist" })).not.toBeChecked();
  // Nothing was written by the library
  expect(fs.readdirSync(album)).toHaveLength(3);
});
