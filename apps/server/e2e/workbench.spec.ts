import * as fs from "node:fs";
import * as path from "node:path";
import { expect, type Page, test } from "@playwright/test";

const data = path.resolve("e2e/.tmp/data");
const media = path.join(data, "media/tv");
const movies = path.join(data, "media/movies");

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

test("Werkbank: Modus Medien, Vorschau, Treffer korrigieren, ausführen, rückgängig", async ({ page }) => {
  await page.goto("/rename");
  await openFolder(page, "downloads", "tv");
  await page.getByRole("button", { name: "Vorschau erstellen" }).click();

  // Preview like in the design: series header, matched files, review badge, sample skipped
  await expect(page.getByText("Serie erkannt · 6 Dateien")).toBeVisible();
  const grid = page.getByRole("grid");
  await expect(grid.getByText("Severance (2022)/Season 02/").first()).toBeVisible();
  await expect(grid.getByText("Hallo, Frau Cobel").first()).toBeVisible();
  // The double episode (compact numbering) waits for review; "Severance/Staffel 2/06.mkv" does
  // not: season folder and episode are confirmed by the source.
  await expect(grid.getByText(/% prüfen/)).toHaveCount(1);
  await expect(grid.getByText("Übersprungen: Sample-Datei")).toBeVisible();
  await expect(grid.getByText("Kein Treffer gefunden")).toBeVisible();
  await expect(page.getByRole("button", { name: /4 Dateien testen/ })).toBeVisible();
  // One file waits for approval, one for a match: each counted once, two in all that will not run
  await expect(page.getByText("1 prüfen", { exact: true })).toBeVisible();
  await expect(page.getByText("1 ohne Treffer", { exact: true })).toBeVisible();
  await expect(page.getByText("2 weitere warten auf Freigabe oder einen Treffer und werden nicht ausgeführt")).toBeVisible();

  // Template editor: live example at the selected file
  await expect(page.getByText("Severance (2022)/Season 02/Severance (2022) - S02E01 - Hallo, Frau Cobel.mkv").first()).toBeVisible();

  // Keyboard: the first matched file is selected, arrow down moves to the next one
  await expect(page.getByRole("heading", { name: /S02E06/ })).toBeVisible();
  await grid.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("heading", { name: /S02E04/ })).toBeVisible();

  // Manual search for the unknown file: pick a movie in the MatchPicker
  await grid.getByRole("button", { name: "Manuell suchen" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Suchbegriff").fill("Matrix");
  await dialog.getByLabel("Art").selectOption("movie");
  await dialog.getByRole("button", { name: "Suchen" }).click();
  await dialog.getByRole("button", { name: /The Matrix/ }).click();
  await expect(dialog).toBeHidden();
  await expect(grid.getByText("The Matrix (1999)/").first()).toBeVisible();

  // Approve the review item in its row, next to its "% prüfen"
  await grid.getByRole("button", { name: "severance.204-205.720p.mkv freigeben" }).click();
  await expect(grid.getByText(/% prüfen/)).toHaveCount(0);

  // Execute as copy: the button names the action, a summary asks first
  await page.getByLabel("Aktion").selectOption("copy");
  await page.getByRole("button", { name: "6 Dateien kopieren" }).click();
  const confirm = page.getByRole("dialog", { name: "Kopieren?" });
  await expect(confirm.getByText("6 Dateien werden umbenannt kopiert, die Originale bleiben")).toBeVisible();
  await confirm.getByRole("button", { name: "6 Dateien kopieren" }).click();
  await expect(confirm).toBeHidden();
  await expect(grid.getByText("erledigt").first()).toBeVisible();
  await expect
    .poll(() => fs.existsSync(path.join(media, "Severance (2022)/Season 02/Severance (2022) - S02E01 - Hallo, Frau Cobel.mkv")))
    .toBe(true);
  await expect
    .poll(() => fs.existsSync(path.join(media, "Severance (2022)/Season 02/Severance (2022) - S02E01 - Hallo, Frau Cobel.de.srt")))
    .toBe(true);
  await expect.poll(() => fs.existsSync(path.join(movies, "The Matrix (1999)/The Matrix (1999).mp4"))).toBe(true);
  await expect(page.getByText("6 erledigt", { exact: true })).toBeVisible();
  // The note above the preview says what became of the click.
  await expect(page.getByRole("status").filter({ hasText: "Fertig: 6 erledigt." })).toBeVisible();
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

test("Regel-Modus: Fotos nummerieren", async ({ page }) => {
  await page.goto("/rename?mode=rules");
  await openFolder(page, "photos");
  await page.getByRole("button", { name: "Vorschau erstellen" }).click();
  await expect(page.getByText("ORIGINAL · 3 DATEIEN")).toBeVisible();

  await page.getByRole("button", { name: "Regel hinzufügen" }).click();
  await page.getByRole("button", { name: "Nummerierung" }).click();
  await page.getByRole("button", { name: "Regel hinzufügen" }).click();
  await page.getByRole("button", { name: "Erweiterung" }).click();
  const grid = page.getByRole("grid");
  await expect(grid.getByText("01 - IMG_0001.jpg")).toBeVisible();
  await expect(grid.getByText("03 - IMG_0003.jpg")).toBeVisible();

  // Rule mode shows no matching: what the rules change instead of "matched"
  await expect(page.getByRole("button", { name: /Neu zuordnen/ })).toHaveCount(0);
  await expect(page.getByText("geändert", { exact: true })).toBeVisible();

  await page.getByLabel("Aktion").selectOption("rename");
  await page.getByRole("button", { name: "3 Dateien umbenennen" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "3 Dateien umbenennen" }).click();
  await expect
    .poll(() => fs.readdirSync(path.join(data, "photos")).sort())
    .toEqual(["01 - IMG_0001.jpg", "02 - IMG_0002.jpg", "03 - IMG_0003.jpg"]);
});

test("Beliebige Dateien: Vorlage übernehmen, als Regelsatz speichern und wieder laden", async ({ page }) => {
  await page.goto("/rename");
  await page.getByRole("radio", { name: /^Beliebige Dateien/ }).click();
  await openFolder(page, "photos");
  await page.getByRole("button", { name: "Vorschau erstellen" }).click();
  await expect(page.getByText("ORIGINAL · 3 DATEIEN")).toBeVisible();
  // In rule mode the bar of sources is gone; adding files moves up next to the mode
  await expect(page.getByRole("button", { name: /Neu zuordnen/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Dateien hinzufügen" })).toBeVisible();

  await page.getByRole("button", { name: /^Webtauglich/ }).click();
  const grid = page.getByRole("grid");
  await expect(grid.getByText("img-0001.jpg")).toBeVisible();
  await expect(page.getByText("Schreibweise: klein")).toBeVisible();

  await page.getByRole("button", { name: "Als Regelsatz speichern …" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("Web");
  await page.getByRole("dialog").getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByLabel("Regelsatz laden …")).toHaveValue(/^r-/);

  // A new job starts empty; the saved set brings the rules back
  await page.goto("/rename?mode=rules");
  await openFolder(page, "photos");
  await page.getByRole("button", { name: "Vorschau erstellen" }).click();
  await expect(grid.getByText("IMG_0001.jpg").first()).toBeVisible();
  await page.getByLabel("Regelsatz laden …").selectOption({ label: "Web" });
  await expect(grid.getByText("img-0001.jpg")).toBeVisible();

  // The formats page lists it with what it does
  await page.goto("/formats?kind=rules");
  await expect(page.getByRole("group", { name: "Regelsätze" }).getByText("Web", { exact: true })).toBeVisible();
});

test("Regelsatz: direkt nach dem Speichern gibt es nichts mehr zu speichern", async ({ page }) => {
  await page.goto("/rename?mode=rules");
  await openFolder(page, "photos");
  await page.getByRole("button", { name: "Vorschau erstellen" }).click();
  await page.getByRole("button", { name: /^Webtauglich/ }).click();
  await expect(page.getByText("Schreibweise: klein")).toBeVisible();
  // Eine Regel abschalten, dann den Stapel als Regelsatz speichern
  await page.getByLabel("Regel 2 aktiv").uncheck();

  await page.getByRole("button", { name: "Als Regelsatz speichern …" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("Web ohne klein");
  await page.getByRole("dialog").getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByLabel("Regelsatz laden …")).toHaveValue(/^r-/);
  await expect(page.getByLabel("Regelsatz laden …").locator("option:checked")).toHaveText("Web ohne klein");
  // Der geladene Satz ist genau der Stapel: „Speichern“ bleibt aus
  await expect(page.getByRole("button", { name: "Speichern", exact: true })).toBeDisabled();
});

test("Regel-Modus: Zahlen auffüllen, Regeln exportieren und wieder importieren", async ({ page }) => {
  await page.goto("/rename?mode=rules");
  await openFolder(page, "photos");
  await page.getByRole("button", { name: "Vorschau erstellen" }).click();
  await expect(page.getByText("ORIGINAL · 3 DATEIEN")).toBeVisible();

  await page.getByRole("button", { name: "Regel hinzufügen" }).click();
  await page.getByRole("button", { name: "Zahlen auffüllen" }).click();
  await page.getByLabel("Stellen").fill("3");
  const grid = page.getByRole("grid");
  await expect(grid.getByText("001 - IMG_0001.jpg")).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Exportieren" }).click()]);
  expect(download.suggestedFilename()).toBe("namarr-rules.yaml");
  const yaml = fs.readFileSync(await download.path(), "utf8");
  expect(yaml).toContain("namarr: rules/1");
  expect(yaml).toContain("type: pad");
  expect(yaml).toContain("digits: 3");

  await page.getByRole("button", { name: "Regel 1 entfernen" }).click();
  await expect(grid.getByText("001 - IMG_0001.jpg")).toHaveCount(0);
  // Removed by mistake: one click brings it back
  await page.getByRole("status").filter({ hasText: "Regel entfernt" }).getByRole("button", { name: "Rückgängig" }).click();
  await expect(grid.getByText("001 - IMG_0001.jpg")).toBeVisible();
  await page.getByRole("button", { name: "Regel 1 entfernen" }).click();
  await expect(grid.getByText("001 - IMG_0001.jpg")).toHaveCount(0);
  await page.getByLabel("Importieren").setInputFiles({ name: "rules.yaml", mimeType: "application/yaml", buffer: Buffer.from(yaml) });
  await expect(grid.getByText("001 - IMG_0001.jpg")).toBeVisible();

  await page
    .getByLabel("Importieren")
    .setInputFiles({ name: "bad.yaml", mimeType: "application/yaml", buffer: Buffer.from("rules: [{type: nope}]") });
  await expect(page.getByRole("alert")).toContainText("Import fehlgeschlagen");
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

test("Werkbank: {collection} im Namensschema holt die Filmreihe und legt den Ordner an", async ({ page }) => {
  fs.mkdirSync(path.join(data, "reihe"), { recursive: true });
  fs.writeFileSync(path.join(data, "reihe/Dune.2021.German.1080p.BluRay.mkv"), "x");
  await page.goto(`/rename?path=${encodeURIComponent(path.join(data, "reihe"))}`);
  await page.getByRole("button", { name: "Vorschau erstellen" }).click();
  await page.getByRole("button", { name: "Filme einer Reihe in einem Ordner" }).click();
  await expect(page.getByRole("grid").getByText("Dune Filmreihe/", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "1 Datei testen" })).toBeEnabled();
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

  // The album folder is one unit: sure match through the ID in the folder name.
  await page.goto("/rename");
  await page.getByRole("radio", { name: /^Musik/ }).click();
  await openFolder(page, "downloads", "music");
  await page.getByRole("button", { name: "Vorschau erstellen" }).click();
  const grid = page.getByRole("grid");
  await expect(grid.getByText("The Sample Band/First Light (2019)/01 - Opening.flac")).toBeVisible();
  await expect(grid.getByText("The Sample Band/First Light (2019)/04 - Last Light.flac")).toBeVisible();
  await expect(grid.getByText(/% prüfen/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /4 Dateien testen/ })).toBeVisible();
  expect(fs.existsSync(album)).toBe(false);

  await page.getByLabel("Aktion").selectOption("move");
  await page.getByRole("button", { name: "4 Dateien verschieben" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "4 Dateien verschieben" }).click();
  await expect.poll(() => fs.existsSync(path.join(album, "01 - Opening.flac"))).toBe(true);
  await expect.poll(() => fs.existsSync(path.join(album, "04 - Last Light.flac"))).toBe(true);
  expect(
    fs.existsSync(
      path.join(data, "downloads/music/The Sample Band - First Light (2019) [mbid-5f3a6d0c-1b52-4e0f-9a4e-0d6e8f4b1c01]/01 - Opening.flac"),
    ),
  ).toBe(false);

  // Undo from the dashboard puts the tracks back.
  await page.goto("/");
  await page.getByRole("button", { name: "Rückgängig" }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Job rückgängig machen" }).click();
  await expect
    .poll(() =>
      fs.existsSync(
        path.join(
          data,
          "downloads/music/The Sample Band - First Light (2019) [mbid-5f3a6d0c-1b52-4e0f-9a4e-0d6e8f4b1c01]/01 - Opening.flac",
        ),
      ),
    )
    .toBe(true);
  // The folder goes after the last file is back
  await expect.poll(() => fs.existsSync(path.join(music, "The Sample Band"))).toBe(false);
});
