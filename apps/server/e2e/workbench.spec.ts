import * as fs from "node:fs";
import * as path from "node:path";
import { expect, type Page, test } from "@playwright/test";

const data = path.resolve("e2e/.tmp/data");
const media = path.join(data, "media/tv");
const movies = path.join(data, "media/movies");

/** The tick list of the rename page: open the folders on the way, tick the last one, ask for the names. */
async function pick(page: Page, ...segments: string[]) {
  for (const folder of segments.slice(0, -1)) await page.getByRole("button", { name: `${folder} öffnen`, exact: true }).click();
  await page.getByRole("checkbox", { name: segments.at(-1)!, exact: true }).click();
  await page.getByRole("button", { name: "Neue Namen ansehen" }).click();
}

async function openFolder(page: Page, ...segments: string[]) {
  await page.getByRole("button", { name: data, exact: true }).click();
  for (const s of segments) await page.getByRole("button", { name: s, exact: true }).click();
}

test.describe.configure({ mode: "serial" });

test("Einstellungen: Serien-Mediathek per Datei-Explorer anlegen", async ({ page }) => {
  await page.goto("/settings");
  // The settings are tabs; the folders are the second, and the URL remembers the tab.
  await page.getByRole("tab", { name: "Ordner" }).click();
  await expect(page).toHaveURL(/tab=folders/);
  // NAMARR_ROOTS became the first folder.
  await expect(page.getByRole("group", { name: "data" })).toBeVisible();
  await expect(page.getByText("Kein Standard-Ziel für Serien")).toBeVisible();

  await page.getByRole("button", { name: "+ Ordner hinzufügen" }).click();
  const row = page.getByRole("group").last();
  await row.getByRole("textbox", { name: /^Pfad/ }).fill(data);
  await row.getByRole("button", { name: /^Durchsuchen/ }).click();
  const dialog = page.getByRole("dialog", { name: "Ordner wählen" });
  await dialog.getByRole("button", { name: "media", exact: true }).click();
  await dialog.getByRole("button", { name: "tv", exact: true }).click();
  await dialog.getByRole("button", { name: "Diesen Ordner wählen" }).click();
  await expect(dialog).toBeHidden();

  const tv = page.getByRole("group", { name: "tv" });
  await expect(tv.getByRole("textbox", { name: /^Pfad/ })).toHaveValue(media);
  await tv.getByLabel("Typ").selectOption("series");
  await expect(page.getByText(`Serien landen in ${media}`)).toBeVisible();

  // A second library, typed instead of browsed: movies.
  await page.getByRole("button", { name: "+ Ordner hinzufügen" }).click();
  const moviesRow = page.getByRole("group").last();
  await moviesRow.getByRole("textbox", { name: /^Pfad/ }).fill(movies);
  await moviesRow.getByLabel("Typ").selectOption("movies");
  await expect(page.getByText(`Filme landen in ${movies}`)).toBeVisible();
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Gespeichert.")).toBeVisible();
});

test("Umbenennen: Serien ansehen, Treffer korrigieren, ausführen, rückgängig", async ({ page }) => {
  await page.goto("/rename");
  await pick(page, "downloads", "tv");

  // One group per title with its target folder once, a doubtful file waiting, the sample skipped
  const grid = page.getByRole("grid");
  await expect(grid.getByRole("heading", { name: "Severance (2022)" }).first()).toBeVisible();
  await expect(grid.getByText("Severance (2022)/Season 02/").first()).toBeVisible();
  await expect(grid.getByText("Hallo, Frau Cobel").first()).toBeVisible();
  // The double episode (compact numbering) waits for review; "Severance/Staffel 2/06.mkv" does
  // not: season folder and episode are confirmed by the source.
  await expect(grid.getByText(/% prüfen/)).toHaveCount(1);
  await expect(grid.getByText("Übersprungen: Sample-Datei")).toBeVisible();
  await expect(page.getByRole("button", { name: "4 Dateien verschieben" })).toBeVisible();
  await expect(page.getByText("2 Dateien warten noch auf dich und bleiben solange liegen.")).toBeVisible();

  // Where the parts of a new name come from, at a click on the file
  const first = grid.getByRole("row").filter({ hasText: "Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv" }).first();
  await first.getByRole("button", { expanded: false }).first().click();
  await expect(first.getByText("Kommt mit:")).toBeVisible();
  await first.getByRole("button", { expanded: true }).first().click();

  // Keyboard: arrow down moves to the next file, space leaves it out, space takes it back
  await grid.focus();
  await page.keyboard.press("ArrowDown");
  // The first one is the sample, which stays out either way
  await page.keyboard.press("ArrowDown");
  await expect(grid.locator('[role="row"][aria-selected="true"]')).toHaveCount(1);
  await page.keyboard.press("Space");
  await expect(grid.locator('[role="row"][aria-selected="true"]').getByRole("checkbox")).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Space");
  await expect(grid.locator('[role="row"][aria-selected="true"]').getByRole("checkbox")).not.toHaveAttribute("aria-checked", "false");

  // The unknown file asks: search for it by hand
  const card = page.getByRole("region", { name: /ist das\? video_2024_final_v2\.mp4/ });
  await card.getByRole("button", { name: "Selbst suchen" }).click();
  await card.getByLabel("Art").selectOption("movie");
  await card.getByLabel("Suchbegriff").fill("Matrix");
  await card.getByRole("button", { name: /The Matrix/ }).click();
  await expect(card).toBeHidden();
  await expect(grid.getByText("The Matrix (1999)/").first()).toBeVisible();

  // A test run changes nothing and says for every file what it found
  await page.getByLabel("Aktion").selectOption("test");
  await page.getByRole("button", { name: /Dateien testen/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "Testlauf fertig: nichts geändert." })).toBeVisible();
  await expect(grid.getByText("Test: OK").first()).toBeVisible();
  expect(fs.existsSync(path.join(media, "Severance (2022)"))).toBe(false);

  // Approve the review item in its row
  await grid.getByRole("button", { name: "severance.204-205.720p.mkv freigeben" }).click();
  await expect(grid.getByText(/% prüfen/)).toHaveCount(0);

  // Copy: the button names action and number; nothing is replaced, so it runs at once
  await page.getByLabel("Aktion").selectOption("copy");
  await page.getByRole("button", { name: "6 Dateien kopieren" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect
    .poll(() => fs.existsSync(path.join(media, "Severance (2022)/Season 02/Severance (2022) - S02E01 - Hallo, Frau Cobel.mkv")))
    .toBe(true);
  await expect
    .poll(() => fs.existsSync(path.join(media, "Severance (2022)/Season 02/Severance (2022) - S02E01 - Hallo, Frau Cobel.de.srt")))
    .toBe(true);
  await expect.poll(() => fs.existsSync(path.join(movies, "The Matrix (1999)/The Matrix (1999).mp4"))).toBe(true);
  // The note above the list says what became of the click.
  await expect(page.getByRole("status").filter({ hasText: "6 Dateien umbenannt" })).toBeVisible();
  // Copy: the download stays
  expect(fs.existsSync(path.join(data, "downloads/tv/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv"))).toBe(true);

  // History shows the operations; undo the whole job from the dashboard
  await page.goto("/");
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.getByRole("button", { name: "Rückgängig" }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Job rückgängig machen" }).click();
  await expect.poll(() => fs.existsSync(path.join(media, "Severance (2022)"))).toBe(false);
  await expect(page.getByRole("status").filter({ hasText: "rückgängig gemacht" })).toBeVisible();
});

test("Ersetzen fragt vorher, Abbrechen führt nichts aus", async ({ page }) => {
  const dir = path.join(data, "ersetzen");
  fs.mkdirSync(path.join(movies, "Dune (2021)"), { recursive: true });
  fs.writeFileSync(path.join(movies, "Dune (2021)/Dune (2021).mkv"), "old");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "Dune.2021.German.1080p.BluRay.mkv"), "new");
  await page.goto(`/rename?path=${encodeURIComponent(dir)}`);
  await page.getByRole("button", { name: "Neue Namen ansehen" }).click();
  const grid = page.getByRole("grid");
  await expect(grid.getByText("Liegt schon am Ziel. Bleibt hier liegen", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "0 Dateien verschieben" })).toBeDisabled();

  await page.getByLabel("Konflikte").selectOption("overwrite");
  await page.getByRole("button", { name: "1 Datei verschieben" }).click();
  const confirm = page.getByRole("dialog", { name: "Verschieben?" });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Abbrechen" }).click();
  expect(fs.readFileSync(path.join(movies, "Dune (2021)/Dune (2021).mkv"), "utf8")).toBe("old");
  fs.rmSync(path.join(movies, "Dune (2021)"), { recursive: true });
});

test("Regeln: eigene Regel mit zwei Schritten, Fotos nummerieren", async ({ page }) => {
  await page.goto("/rename?mode=rules");
  await pick(page, "photos");
  await expect(page.getByRole("radio", { name: "Regeln" })).toHaveAttribute("aria-checked", "true");

  await page.getByRole("button", { name: "+ Eigene Regel" }).click();
  await expect(page.getByRole("heading", { name: "Eigene Regel" })).toBeVisible();
  await page.getByLabel("Was soll passieren?").selectOption("numbering");
  await expect(page.getByRole("status").filter({ hasText: "Ändert 3 von 3 Dateien" })).toBeVisible();
  await page.getByRole("button", { name: "+ Weiterer Schritt" }).click();
  await page.getByLabel("Was soll passieren?").selectOption("extension");
  await expect(page.getByText("01 - IMG_0001.jpg").first()).toBeVisible();
  await page.getByRole("button", { name: "Nur dieses Mal benutzen" }).click();

  const grid = page.getByRole("grid");
  await expect(grid.getByText("01 - IMG_0001.jpg")).toBeVisible();
  await expect(grid.getByText("03 - IMG_0003.jpg")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Regel Eigene Regel, nur dieses Mal/ })).toBeVisible();
  // By rules there is nothing to look up
  await expect(page.getByRole("button", { name: /Neu zuordnen/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Abgleich/ })).toHaveCount(0);

  await page.getByRole("button", { name: "3 Dateien umbenennen" }).click();
  await expect
    .poll(() => fs.readdirSync(path.join(data, "photos")).sort())
    .toEqual(["01 - IMG_0001.jpg", "02 - IMG_0002.jpg", "03 - IMG_0003.jpg"]);
});

test("History: einzelne Operation rückgängig", async ({ page }) => {
  await page.goto("/history");
  await expect(page.getByText("01 - IMG_0001.jpg").first()).toBeVisible();
  await page.getByRole("button", { name: "03 - IMG_0003.jpg rückgängig machen" }).click();
  await expect(page.getByText(/1 rückgängig gemacht/)).toBeVisible();
  await expect
    .poll(() => fs.readdirSync(path.join(data, "photos")).sort())
    .toEqual(["01 - IMG_0001.jpg", "02 - IMG_0002.jpg", "IMG_0003.JPG"]);
});

test("Health und Events antworten, mit der Version", async ({ request, page }) => {
  const version = JSON.parse(fs.readFileSync(path.resolve("../../package.json"), "utf8")).version as string;
  const health = await request.get("/api/health");
  expect(health.ok()).toBe(true);
  expect(await health.json()).toMatchObject({ status: "ok", version });

  await page.goto("/");
  const link = page.getByRole("link", { name: `namarr v${version}` });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", `https://github.com/firsttris/namarr/releases/tag/v${version}`);
});

test("Formate: eigenes Serien-Format anlegen, als Standard setzen, im Watch-Folder wählen", async ({ page }) => {
  await page.goto("/formats");
  await page.getByRole("tab", { name: "Serien" }).click();
  const series = page.getByRole("group", { name: "Serien" });
  await expect(series.getByText("Jellyfin")).toBeVisible();
  await series.getByRole("button", { name: "+ Neu" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Kurz");
  await page.getByLabel("Namensschema").fill("{n}/{s00e00}");
  await expect(page.getByTestId("new-name")).toHaveText(/^[^/]+\/S\d\dE\d\d(-E\d\d)?\.\w+$/);
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(series.getByRole("link", { name: /Kurz/ })).toBeVisible();

  await page.getByRole("button", { name: "Als Standard für Serien" }).click();
  await expect(series.getByRole("link", { name: /Kurz/ }).getByText("Standard")).toBeVisible();
  // Built-in formats stay as they are: copy, not edit.
  await series.getByRole("link", { name: /Plex/ }).click();
  await expect(page.getByText("Eingebaut. Kopieren, um es zu ändern.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Speichern" })).toHaveCount(0);

  await page.goto("/watch");
  await page.getByRole("button", { name: "Ordner überwachen" }).click();
  await expect(page.getByLabel("Format für Serien")).toContainText("Wie in den Einstellungen (Kurz)");
  await expect(page.getByLabel("Aktion").locator("option")).toHaveText(["Verschieben", "Kopieren"]);
});

test("Formate: Filme einer Reihe in einem Ordner, mit einem Klick", async ({ page }) => {
  await page.goto("/formats?kind=movie&id=jellyfin");
  await page.getByRole("button", { name: "Kopieren" }).click();
  await page.getByRole("button", { name: "Filme einer Reihe in einem Ordner" }).click();
  await expect(page.getByLabel("Namensschema")).toHaveValue(/^\{\?collection\}\{collection\}\/\{\/\}\{n\} \(\{y\}\)/);
  await expect(page.getByText("Blade Runner Filmreihe/", { exact: false }).first()).toBeVisible();
  // Taken already: nothing to offer
  await expect(page.getByRole("button", { name: "Filme einer Reihe in einem Ordner" })).toHaveCount(0);
  // Typing offers it as well
  await page.getByLabel("Namensschema").fill("");
  await page.getByLabel("Namensschema").pressSequentially("{col");
  await expect(page.getByRole("option", { name: "{collection} Filmreihe" })).toBeVisible();
  // A movie has no station
  await page.getByLabel("Namensschema").fill("");
  await page.getByLabel("Namensschema").pressSequentially("{net");
  await expect(page.getByRole("option")).toHaveCount(0);
});

test("Umbenennen: {collection} im Namensschema holt die Filmreihe und legt den Ordner an", async ({ page }) => {
  fs.mkdirSync(path.join(data, "reihe"), { recursive: true });
  fs.writeFileSync(path.join(data, "reihe/Dune.2021.German.1080p.BluRay.mkv"), "x");
  await page.goto(`/rename?path=${encodeURIComponent(path.join(data, "reihe"))}`);
  await page.getByRole("button", { name: "Neue Namen ansehen" }).click();
  await page.getByRole("button", { name: /^Format / }).click();
  await page.getByRole("button", { name: "Filme einer Reihe in einem Ordner" }).click();
  await expect(page.getByRole("grid").getByText("Dune Filmreihe/", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "1 Datei verschieben" })).toBeEnabled();
});

test("Formate: Format einer bestehenden Mediathek erkennen und übernehmen", async ({ page }) => {
  await page.goto("/formats");
  await page.getByRole("button", { name: "Aus Mediathek erkennen" }).click();
  await openFolder(page, "media", "tv", "Dark", "Staffel 01");
  await page.getByRole("button", { name: "Dark - S01E01 - Geheimnisse.mkv" }).click();

  const result = page.getByRole("status", { name: "Erkanntes Format" });
  await expect(result.getByText("Erkanntes Format für Serien:")).toBeVisible();
  await expect(result.getByText("{n}/Staffel {s00}/{n} - {s00e00}{?t} - {t}{/}")).toBeVisible();
  await expect(result.getByText(/Passt auf 2 von 2 Dateien/)).toBeVisible();

  await result.getByRole("button", { name: "Als Format übernehmen" }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Wie tv");
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByRole("group", { name: "Serien" }).getByRole("link", { name: /Wie tv/ })).toBeVisible();
});

test("Musik: Album über Vorschau, Umbenennen und Rückgängig", async ({ page }) => {
  const music = path.join(data, "media/music");
  const album = path.join(music, "The Sample Band/First Light (2019)");
  fs.mkdirSync(music, { recursive: true });

  // The music folder is a library of its own kind.
  await page.goto("/settings?tab=folders");
  await page.getByRole("button", { name: "+ Ordner hinzufügen" }).click();
  const row = page.getByRole("group").last();
  await row.getByRole("textbox", { name: /^Pfad/ }).fill(music);
  await row.getByLabel("Typ").selectOption("music");
  await expect(page.getByText(`Musik kommt nach ${music}`)).toBeVisible();
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Gespeichert.")).toBeVisible();

  // The album has no cover yet, and a booklet of its own
  const source = path.join(data, "downloads/music/The Sample Band - First Light (2019) [mbid-5f3a6d0c-1b52-4e0f-9a4e-0d6e8f4b1c01]");
  fs.rmSync(path.join(source, "cover.jpg"));
  fs.writeFileSync(path.join(source, "booklet.pdf"), "booklet");
  const before = fs.readFileSync(path.join(source, "01 - Opening.flac"));

  // The album folder is one unit: sure match through the ID in the folder name.
  await page.goto("/rename");
  // Audio files alone: the lookup, as music
  await pick(page, "downloads", "music");
  const grid = page.getByRole("grid");
  await expect(grid.getByText("The Sample Band/First Light (2019)/")).toBeVisible();
  await expect(grid.getByText("01 - Opening.flac").last()).toBeVisible();
  await expect(grid.getByText("04 - Last Light.flac").last()).toBeVisible();
  await expect(grid.getByText(/% prüfen/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "4 Dateien verschieben" })).toBeVisible();
  expect(fs.existsSync(album)).toBe(false);
  // The files of the album have their rows at its end; nothing is said of a cover before it is asked for
  await expect(grid.getByText("kommt mit").first()).toBeVisible();
  await expect(grid.getByText("wird geladen, vom Cover Art Archive")).toHaveCount(0);

  // Both boxes are off until ticked
  const writeTags = page.getByRole("checkbox", { name: "Tags schreiben, 4 Lieder" });
  const loadCover = page.getByRole("checkbox", { name: "Cover laden, wenn keins da ist" });
  await expect(writeTags).not.toBeChecked();
  await expect(loadCover).not.toBeChecked();
  await writeTags.check();
  await loadCover.check();
  await expect(grid.getByText("noch kein Cover im Ordner")).toBeVisible();
  // The choice stays, as the others of the bar
  await page.reload();
  await expect(writeTags).toBeChecked();
  await expect(loadCover).toBeChecked();

  // An opened track says old and new of each tag, only what changes
  await grid.getByText("01 - Opening.flac").first().click();
  const tags = page.getByRole("region", { name: "Tags in der Datei" });
  await expect(tags.getByRole("row", { name: /Titel opening Opening/ })).toBeVisible();
  await expect(tags.getByRole("row", { name: /Künstler Sample Band The Sample Band/ })).toBeVisible();
  await expect(tags.getByRole("row", { name: /Albumkünstler leer The Sample Band/ })).toBeVisible();
  await expect(tags.getByRole("row", { name: /Nummer 1 1 von 4/ })).toBeVisible();
  await expect(tags.getByRole("row", { name: /^Album / })).toHaveCount(0);
  await expect(tags.getByText("Genre, Kommentare, Lautstärke und Bild in der Datei bleiben, wie sie sind.")).toBeVisible();
  await expect(grid.getByText("Kommt mit: booklet.pdf")).toHaveCount(0);

  await page.getByRole("button", { name: "4 Dateien verschieben" }).click();
  const done = page.getByRole("status").filter({ hasText: "4 Lieder verschoben" });
  await expect(done).toBeVisible();
  await expect(done.getByText("Tags in 4 Liedern geschrieben, Cover geladen, booklet.pdf mitgenommen")).toBeVisible();
  for (const file of ["01 - Opening.flac", "04 - Last Light.flac", "cover.jpg", "booklet.pdf"])
    expect(fs.existsSync(path.join(album, file)), file).toBe(true);
  expect(fs.readFileSync(path.join(album, "01 - Opening.flac")).includes("TITLE=Opening")).toBe(true);
  expect(fs.existsSync(path.join(source, "01 - Opening.flac"))).toBe(false);

  // Undo takes the tags, the cover and the moves back
  await done.getByRole("button", { name: "Rückgängig, auch die Tags" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Job rückgängig machen" }).click();
  await expect.poll(() => fs.existsSync(path.join(source, "01 - Opening.flac"))).toBe(true);
  await expect.poll(() => fs.existsSync(path.join(source, "booklet.pdf"))).toBe(true);
  // The folder goes after the last file is back
  await expect.poll(() => fs.existsSync(path.join(music, "The Sample Band"))).toBe(false);
  expect(fs.readFileSync(path.join(source, "01 - Opening.flac")).equals(before)).toBe(true);
});

test("Musik: ein Album, das schon richtig liegt, bekommt Tags und Cover, ohne verschoben zu werden", async ({ page }) => {
  const music = path.join(data, "media/music");
  const album = path.join(music, "The Sample Band/First Light (2019)");
  const source = path.join(data, "downloads/music/The Sample Band - First Light (2019) [mbid-5f3a6d0c-1b52-4e0f-9a4e-0d6e8f4b1c01]");
  fs.mkdirSync(album, { recursive: true });
  for (const file of fs.readdirSync(source).filter((f) => f.endsWith(".flac")))
    fs.copyFileSync(path.join(source, file), path.join(album, file));

  const open = async () => {
    await page.goto("/rename");
    await pick(page, "media", "music");
    await expect(page.getByRole("grid").getByText("04 - Last Light.flac").last()).toBeVisible();
    // Without an ID in the folder name the album waits for a look, and then runs like any other
    await page.getByRole("button", { name: /wartenden Dateien von First Light freigeben/ }).click();
    // The choice of the run before is that of its own job, not of this one
    await expect(page.getByRole("checkbox", { name: "Tags schreiben, 4 Lieder" })).not.toBeChecked();
  };

  await open();
  await page.getByRole("checkbox", { name: "Tags schreiben, 4 Lieder" }).check();
  // Nothing moves here: the button says what the run does instead
  await page.getByRole("button", { name: "Tags in 4 Liedern schreiben" }).click();
  const tagged = page.getByRole("status").filter({ hasText: "Tags in 4 Liedern geschrieben" });
  await expect(tagged).toBeVisible();
  await expect(tagged.getByText("verschoben")).toHaveCount(0);
  expect(fs.readFileSync(path.join(album, "01 - Opening.flac")).includes("TITLE=Opening")).toBe(true);

  await open();
  await page.getByRole("checkbox", { name: "Cover laden, wenn keins da ist" }).check();
  await page.getByRole("button", { name: "Cover laden", exact: true }).click();
  const covered = page.getByRole("status").filter({ hasText: "Cover geladen" });
  await expect(covered).toBeVisible();
  await expect(covered.getByText("verschoben")).toHaveCount(0);
  expect(fs.existsSync(path.join(album, "cover.jpg"))).toBe(true);
});

test("Regeln: fertige Regel öffnen, als eigene speichern, wieder wählen, unter Formate finden", async ({ page }) => {
  await page.goto("/rename?mode=rules");
  await pick(page, "photos");
  await page.getByRole("button", { name: "Webtauglich öffnen" }).click();
  await page.getByLabel("Name der Regel").fill("Web");
  await page.getByRole("button", { name: "Speichern und benutzen" }).click();
  // Back to the same files, with the rule on
  const grid = page.getByRole("grid");
  await expect(grid.getByText("img-0002.jpg")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Regel Web$/ })).toBeVisible();

  // A new job starts without a rule; one click takes the saved one, a second one lets it go
  await page.goto("/rename?mode=rules");
  await pick(page, "photos");
  await page.getByRole("button", { name: /^Web eigene/ }).click();
  await expect(grid.getByText("img-0002.jpg")).toBeVisible();
  await page.getByRole("button", { name: /^Web eigene/ }).click();
  await expect(grid.getByText("img-0002.jpg")).toHaveCount(0);

  // Opened again with nothing changed there is nothing to use "only this time", and cancelling changes nothing
  await page.getByRole("button", { name: "Web öffnen", exact: true }).click();
  await expect(page.getByRole("button", { name: "Nur dieses Mal benutzen" })).toHaveCount(0);
  await page.getByLabel("Name der Regel").fill("Web 2");
  await page.getByRole("button", { name: "Abbrechen" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Abbrechen" }).click();
  await expect(page.getByLabel("Name der Regel")).toHaveValue("Web 2");
  await page.getByRole("button", { name: "Abbrechen" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Verlassen" }).click();
  await expect(grid).toBeVisible();

  await page.goto("/formats?kind=rules");
  await expect(page.getByRole("list", { name: "Regeln" }).getByRole("button", { name: /^Web eigene/ })).toBeVisible();
});

test("Regeln: Zahlen auffüllen, speichern, exportieren, löschen und wieder importieren", async ({ page }) => {
  await page.goto("/formats?kind=rules");
  await page.getByRole("button", { name: "+ Eigene Regel" }).click();
  await page.getByLabel("Was soll passieren?").selectOption("pad");
  await page.getByLabel("Stellen").fill("3");
  await page.getByLabel("Name der Regel").fill("Stellen");
  // A second step, removed by mistake and brought back
  await page.getByRole("button", { name: "+ Weiterer Schritt" }).click();
  await page.getByRole("button", { name: "Schritt 2 löschen" }).click();
  await page.getByRole("status").filter({ hasText: "Schritt entfernt" }).getByRole("button", { name: "Rückgängig" }).click();
  await page.getByRole("button", { name: "Schritt 2 löschen" }).click();
  await page.getByRole("button", { name: "Speichern" }).click();

  await page.getByRole("button", { name: /^Stellen eigene/ }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Exportieren" }).click()]);
  expect(download.suggestedFilename()).toBe("namarr-rules.yaml");
  const yaml = fs.readFileSync(await download.path(), "utf8");
  expect(yaml).toContain("namarr: rules/1");
  expect(yaml).toContain("type: pad");
  expect(yaml).toContain("digits: 3");

  await page.getByRole("button", { name: "Löschen", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Löschen" }).click();
  await expect(page.getByRole("button", { name: /^Stellen eigene/ })).toHaveCount(0);

  await page
    .getByLabel("Importieren")
    .setInputFiles({ name: "Meine Stellen.yaml", mimeType: "application/yaml", buffer: Buffer.from(yaml) });
  await expect(page.getByLabel("Name der Regel")).toHaveValue("Meine Stellen");
  await expect(page.getByLabel("Stellen")).toHaveValue("3");
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByRole("button", { name: /^Meine Stellen eigene/ })).toBeVisible();

  await page
    .getByLabel("Importieren")
    .setInputFiles({ name: "bad.yaml", mimeType: "application/yaml", buffer: Buffer.from("rules: [{type: nope}]") });
  await expect(page.getByRole("alert")).toContainText("Import fehlgeschlagen");
});

test("Regeln: ein kaputtes Suchmuster wird erklärt", async ({ page }) => {
  await page.goto("/formats?kind=rules");
  await page.getByRole("button", { name: "+ Eigene Regel" }).click();
  await page.getByLabel("Mit Suchmuster (Regex)").check();
  await page.getByRole("button", { name: "Ziffern" }).click();
  await expect(page.getByRole("list", { name: "Was das Muster sucht" })).toContainText("eine Ziffer, einmal oder öfter");
  await page.getByLabel("Suche", { exact: true }).fill("(");
  await expect(page.getByText("Das Suchmuster ist noch nicht vollständig.")).toBeVisible();
  await page.getByLabel("Suche", { exact: true }).fill("(a+)+$");
  await expect(page.getByRole("alert")).toContainText("zu lange suchen");
  await expect(page.getByRole("button", { name: "Speichern" })).toBeDisabled();
});

test("Nach dem Lauf bleiben offene Fragen beantwortbar, und die Antwort lässt sich ausführen", async ({ page }) => {
  const dir = path.join(data, "offen");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "Severance.S02E05.German.DL.1080p.WEB.h264-GRP.mkv"), "five");
  fs.writeFileSync(path.join(dir, "zzz_clip_final.mp4"), "unknown");
  await page.goto(`/rename?path=${encodeURIComponent(dir)}`);
  await page.getByRole("button", { name: "Neue Namen ansehen" }).click();
  await page.getByRole("button", { name: "1 Datei verschieben" }).click();
  const done = page.getByRole("status").filter({ hasText: "1 Datei umbenannt" });
  await expect(done.getByRole("button", { name: "1 ohne Treffer" })).toBeVisible();

  const card = page.getByRole("region", { name: /ist das\? zzz_clip_final\.mp4/ });
  await card.getByRole("button", { name: "Selbst suchen" }).click();
  await card.getByLabel("Art").selectOption("movie");
  await card.getByLabel("Suchbegriff").fill("Matrix");
  await card.getByRole("button", { name: /The Matrix/ }).click();
  await page.getByRole("button", { name: "1 Datei verschieben" }).click();
  await expect.poll(() => fs.existsSync(path.join(movies, "The Matrix (1999)/The Matrix (1999).mp4"))).toBe(true);
});

test("Regeln: eine späte Antwort holt niemanden zurück, und was gespeichert wird, ändert sich nicht mehr", async ({ page }) => {
  await page.goto("/rename?mode=rules");
  await pick(page, "photos");
  await page.getByRole("button", { name: "+ Eigene Regel" }).click();
  await page.getByLabel("Suche", { exact: true }).fill("0");
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The new names take a while (a big job)
  await page.route("**/_serverFn/**", async (r) => {
    if ((r.request().postData() ?? "").includes("rules")) await held;
    await r.continue();
  });
  await page.getByRole("button", { name: "Nur dieses Mal benutzen" }).click();
  // What is on its way cannot be edited any more: it would be lost without a word
  await expect(page.getByLabel("Suche", { exact: true })).toBeDisabled();
  // Meanwhile the user goes elsewhere
  await page.getByRole("navigation", { name: "Hauptnavigation" }).getByRole("link", { name: "Verlauf" }).click();
  const leave = page.getByRole("dialog").getByRole("button", { name: "Verlassen" });
  if (await leave.isVisible().catch(() => false)) await leave.click();
  await expect(page).toHaveURL(/\/history/);
  release();
  await page.waitForTimeout(1500);
  await expect(page).toHaveURL(/\/history/);
});

test("Anderer Treffer: eine späte Antwort schließt nicht die Suche, die inzwischen offen ist", async ({ page }) => {
  const dir = path.join(data, "zwei-gruppen");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "Severance.S02E06.German.DL.1080p.WEB.h264-GRP.mkv"), "six");
  fs.writeFileSync(path.join(dir, "Dune.2021.German.1080p.BluRay.mkv"), "dune");
  await page.goto(`/rename?path=${encodeURIComponent(dir)}`);
  await page.getByRole("button", { name: "Neue Namen ansehen" }).click();
  const others = page.getByRole("grid").getByRole("button", { name: "Anderer Treffer" });
  await expect(others).toHaveCount(2);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/_serverFn/**", async (r) => {
    if ((r.request().postData() ?? "").includes("itemIds")) await held;
    await r.continue();
  });
  await others.first().click();
  const query = page.getByRole("grid").getByRole("searchbox", { name: "Suchbegriff" });
  await page
    .getByRole("grid")
    .getByRole("button", { name: /jetzt gewählt/ })
    .click();
  // The other group's search, while the first choice is still on its way
  await others.last().click();
  await expect(query).toHaveCount(1);
  const asked = await query.inputValue();
  const answered = page.waitForResponse((r) => (r.request().postData() ?? "").includes("itemIds"));
  release();
  await answered;
  await page.waitForTimeout(1000);
  await expect(query).toHaveValue(asked);
});
