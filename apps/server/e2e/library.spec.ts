import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { expect, test } from "@playwright/test";
import { menuLink, openFilters } from "./filters";

/** Its own process: another library folder in the shared one would change what the other specs see. */
const root = path.resolve("e2e/.tmp/library");
const tv = path.join(root, "tv");
const movies = path.join(root, "movies");
const base = "http://127.0.0.1:8453";
let proc: ChildProcess;
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(tv, { recursive: true });
  for (const f of ["Dark.S01E01.German.720p.WEB.mkv", "Dark.S01E01.German.1080p.WEB.mkv", "Dark.S01E03.German.1080p.WEB.mkv"])
    fs.writeFileSync(path.join(tv, f), f);
  fs.mkdirSync(movies, { recursive: true });
  fs.writeFileSync(path.join(movies, "Dune.2021.German.720p.WEB.mkv"), "dune");
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8453",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_LOG_LEVEL: "warn",
      NAMARR_USER: "mediathek",
      NAMARR_PASSWORD: "e2e-geheim",
      NAMARR_DEMO: "1",
      NAMARR_ROOTS: [tv, movies].join(","),
      // The files here are a few letters each: ffprobe would call them all damaged, and a damaged file replaces nothing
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

test("Mediathek: zum ersten Mal einlesen, Filter ansehen, zum Umbenennen wechseln", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/settings?tab=folders");
  await page.getByLabel("Typ").first().selectOption("series");
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText(`Serien landen in ${tv}`)).toBeVisible();
  await expect(page.getByText("Gespeichert")).toBeVisible();

  await page.goto("/library");
  const refresh = page.getByRole("button", { name: "Aktualisieren", exact: true });
  await expect(refresh).toHaveAttribute("title", /Stand: noch nie/);
  await page.getByRole("button", { name: "Zum ersten Mal einlesen" }).click();
  const line = page.getByRole("status").filter({ hasText: "Alles aktuell" });
  await expect(line).toContainText("3 neue Dateien");
  await expect(refresh).toHaveAttribute("title", /Stand: heute/);
  await line.locator("..").getByRole("button", { name: "Ausblenden" }).click();
  await expect(line).toHaveCount(0);
  // What the result page showed: missing episodes, duplicates and different names are filters of the overview
  const filters = await openFilters(page);
  await expect(filters.panel.getByRole("button", { name: /^Unvollständig\s*1/ })).toBeVisible();
  await expect(filters.panel.getByRole("button", { name: /^Doppelt\s*1/ })).toBeVisible();
  await filters.panel.getByRole("button", { name: /^Falscher Name/ }).click();
  await filters.done();
  await page.getByRole("link", { name: "Alle unter „Umbenennen“ korrigieren" }).click();
  await expect(page).toHaveURL(/\/rename\?job=\d+/);
  await expect(page.getByRole("grid")).toBeVisible();

  await page.goto("/library?tab=overview");
  await page.getByRole("link", { name: /Dark/ }).click();
  await expect(page).toHaveURL(/\/library\/\d+/);
  await expect(page.getByRole("heading", { name: "Dark" })).toBeVisible();
  // One line per episode, its files show on request
  const episode = page.getByRole("button", { name: /E01.*Geheimnisse/ });
  await expect(page.getByText("Dark.S01E01.German.720p.WEB.mkv")).toHaveCount(0);
  await episode.click();
  await expect(episode).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("Dark.S01E01.German.720p.WEB.mkv")).toBeVisible();
  await expect(page.getByText("Dark.S01E01.German.1080p.WEB.mkv")).toBeVisible();
  expect(fs.readdirSync(tv)).toHaveLength(3);
});

test("Mediathek: Filmreihe mit Lücke und Speicher", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/settings?tab=folders");
  await page.getByLabel("Typ").nth(1).selectOption("movies");
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Gespeichert")).toBeVisible();

  // An old link to the check: the overview with the folders opened
  await page.goto("/library?tab=check");
  await page.getByRole("button", { name: "movies aktualisieren" }).click();
  await expect(page.getByRole("status").filter({ hasText: /aktuell/ })).toBeVisible();
  // Looked up in the background after the check
  await expect
    .poll(async () => {
      await page.goto("/library?tab=series");
      return page.getByRole("heading", { name: "Dune Filmreihe" }).count();
    })
    .toBe(1);
  await expect(page.getByText("1 von 2 Filmen")).toBeVisible();
  // Its poster is grey; its name is there for who does not see it
  await expect(page.getByText("Dune: Part Two: Fehlt")).toHaveCount(1);
  await expect(page.getByText("Dune: Part Three")).toHaveCount(0);
  await page.getByRole("button", { name: "Reihe ignorieren: Dune Filmreihe" }).click();
  await expect(page.getByText("Ignoriert: Dune Filmreihe")).toBeVisible();
  const filters = await openFilters(page);
  await expect(filters.panel.getByRole("group", { name: "Zeigen" }).getByRole("button", { name: "Ignoriert 1" })).toBeVisible();
  await filters.done();

  await menuLink(page, "Speicher").click();
  await expect(page.getByRole("heading", { name: "Ganze Mediathek" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Das kannst du sparen" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Lohnt sich am meisten" })).toBeVisible();
  // The format switched to is kept, also over a new load
  await expect(page.getByRole("heading", { name: "Umwandeln in H.265" })).toBeVisible();
  await page.getByRole("button", { name: "AV1", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Umwandeln in AV1" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "AV1", exact: true })).toHaveAttribute("aria-pressed", "true");
  // Dark is there twice in one episode
  await expect(page.getByRole("main").getByRole("link", { name: /Duplikate/ })).toHaveAttribute("href", /filter=duplicates/);
  // Into the series of the chart's list and back by the browser
  const levels = page.getByRole("navigation", { name: "Ebenen" });
  // The entries of the chart's list; the switch further down has a "Filme" of its own
  const entries = page.getByRole("main").getByRole("list");
  await entries.getByRole("button", { name: "Serien", exact: true }).click();
  await expect(page).toHaveURL(/space=series/);
  await expect(levels.getByRole("heading", { name: "Serien" })).toBeFocused();
  await entries.getByRole("button", { name: "Dark", exact: true }).click();
  await expect(levels.getByRole("heading", { name: "Dark" })).toBeVisible();
  // What follows below is about the level chosen above
  await expect(page.getByRole("heading", { name: "Serien · Dark" })).toBeVisible();
  // No underline, but the whole row leads there
  const season = entries.getByRole("link", { name: "Staffel 1" });
  await expect(season).toHaveCSS("text-decoration-line", "none");
  await page.goBack();
  await expect(levels.getByRole("heading", { name: "Serien" })).toBeVisible();
  // A title opened from here leads back here
  await entries.getByRole("button", { name: "Dark", exact: true }).click();
  await page.getByRole("main").getByRole("link", { name: "Staffel 1" }).click();
  await expect(page).toHaveURL(/\/library\/\d+\?.*season=1/);
  await page.getByRole("link", { name: /Zurück zur Mediathek/ }).click();
  await expect(page).toHaveURL(/tab=storage.*space=\d+|space=\d+.*tab=storage/);
  await levels.getByRole("button", { name: "Mediathek", exact: true }).click();
  await entries.getByRole("button", { name: "Filme", exact: true }).click();
  await page.getByRole("main").getByRole("link", { name: "Dune" }).click();
  await expect(page.getByRole("heading", { name: "Dune", exact: true })).toBeVisible();
});

test("Mediathek: der Zustandsfilter bleibt nach einem Blick auf einen Titel stehen", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/library?tab=overview");
  const condition = page.getByLabel("Zustand der Dateien");
  let filters = await openFilters(page);
  await condition.selectOption("lowres");
  await expect(page).toHaveURL(/health=lowres/);
  await filters.done();
  await page.getByRole("link", { name: /Dune/ }).first().click();
  await page.getByRole("link", { name: /Zurück zur Mediathek/ }).click();
  await expect(page.getByRole("button", { name: "Filter entfernen: Unter 1080p" })).toBeVisible();
  filters = await openFilters(page);
  await expect(condition).toHaveValue("lowres");
});

test("Mediathek: auch der Filter für Duplikate bleibt nach einem Blick auf einen Titel stehen", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/library?tab=overview&filter=duplicates");
  await page.getByRole("link", { name: /Dark/ }).first().click();
  await page.getByRole("link", { name: /Zurück zur Mediathek/ }).click();
  await expect(page).toHaveURL(/tab=overview/);
  await expect(page).toHaveURL(/filter=duplicates/);
});

test("Mediathek: ohne Filter gilt auf der Seite des Titels wieder die Sprache der Titel", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/library?tab=overview&health=audio&language=fr");
  const filters = await openFilters(page);
  await page.getByLabel("Zustand der Dateien").selectOption("");
  await expect(page).not.toHaveURL(/health=/);
  await filters.done();
  await page.getByRole("link", { name: /Dark/ }).first().click();
  await expect(page).toHaveURL(/\/library\/\d+/);
  await expect(page).not.toHaveURL(/language=fr/);
});

test("Mediathek: die Leiste steht still, was man auch wählt", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  for (const width of [1920, 1360, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/library?tab=overview");
    const main = page.getByRole("main");
    const kinds = main.getByRole("group", { name: "Art" });
    const letters = main.getByRole("navigation", { name: "A–Z" }).filter({ visible: true });
    await expect(letters).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    // The kinds show the number of the chosen one only, so they move among themselves; the rest of the row stays
    const places = () =>
      main.evaluate((el) =>
        [...el.querySelectorAll("h1, h1 + div button, input, [aria-haspopup=dialog], [role=group] button[aria-label], select, nav")]
          .map((e) => ({ name: e.getAttribute("aria-label") ?? e.firstChild?.textContent, box: e.getBoundingClientRect() }))
          .filter(({ box }) => box.width > 0)
          // The bar of letters is as high as the page allows; its place counts
          .map(({ name, box }) => [name, box.left, box.top, box.width].map((v) => (typeof v === "number" ? Math.round(v) : v)).join(" ")),
      );
    const before = await places();
    expect(before.length).toBeGreaterThan(6);
    for (const button of [
      kinds.getByRole("button", { name: "Serien" }),
      kinds.getByRole("button", { name: "Filme" }),
      kinds.getByRole("button", { name: "Alle" }),
    ]) {
      await button.click();
      await expect(button).toHaveAttribute("aria-pressed", "true");
      expect(await places()).toEqual(before);
    }
    // On a phone the sorting is with the filters
    const sorts = page.getByLabel("Sortieren").filter({ visible: true });
    const sorting = async (act: () => Promise<void>) => {
      const filters = width < 660 ? await openFilters(page) : undefined;
      await act();
      await filters?.done();
    };
    for (const order of ["year", "added", "issues"]) {
      await sorting(async () => {
        await sorts.selectOption(order);
        await expect(page).toHaveURL(new RegExp(`rank=${order}`));
      });
      expect(await places()).toEqual(before);
    }
    // With the colours of the system (high contrast) the chosen one still differs
    await page.emulateMedia({ forcedColors: "active" });
    const ink = (name: string) => kinds.getByRole("button", { name }).evaluate((el) => getComputedStyle(el).color);
    expect(await ink("Alle")).not.toBe(await ink("Serien"));
    await page.emulateMedia({ forcedColors: "none" });
    // A letter leads back to the order it belongs to
    await letters.getByRole("button", { name: "D", exact: true }).click();
    await sorting(() => expect(sorts).toHaveValue("az"));
  }
});

test("Mediathek: Suche, Art, Jahre und Sortierung stehen in der Adresse und bleiben nach einem Blick auf einen Titel", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/library?tab=overview");
  const search = page.getByRole("searchbox", { name: "Film oder Serie suchen" });
  await search.fill("du");
  await page.getByRole("group", { name: "Art" }).getByRole("button", { name: "Filme" }).click();
  await page.getByLabel("Sortieren").selectOption("year");

  let filters = await openFilters(page);
  const years = page.getByRole("button", { name: /Alle Jahre/ });
  await years.click();
  const picker = page.getByRole("group", { name: "Erscheinungsjahr" });
  await expect(picker.getByRole("button", { name: "2020" })).toBeDisabled();
  await picker.getByRole("button", { name: "2021" }).click();
  await expect(page).toHaveURL(/since=2021/);
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  // The first Escape closes the years only
  await expect(filters.panel).toBeVisible();
  // Left with the keyboard, it closes too
  await page.getByRole("button", { name: /^2021/ }).click();
  await picker.getByRole("button", { name: "Alle Jahre" }).focus();
  await page.keyboard.press("Tab");
  await expect(picker).toHaveCount(0);
  await filters.done();

  await expect(page.getByRole("status").filter({ hasText: "1 Titel" })).toBeVisible();
  for (const name of ["„du“", "2021"]) await expect(page.getByRole("button", { name: `Filter entfernen: ${name}` })).toBeVisible();

  await page.getByRole("link", { name: /Dune/ }).first().click();
  await page.getByRole("link", { name: /Zurück zur Mediathek/ }).click();
  await expect(search).toHaveValue("du");
  await expect(page.getByLabel("Sortieren")).toHaveValue("year");
  await expect(page).toHaveURL(/show=movie/);
  await expect(page).toHaveURL(/since=2021/);

  // Kind and sorting stay
  filters = await openFilters(page);
  await filters.panel.getByRole("button", { name: "Zurücksetzen" }).click();
  await filters.done();
  await expect(search).toHaveValue("");
  await expect(page).not.toHaveURL(/since=|find=/);
  // Nor after a new load
  await page.reload();
  await expect(search).toHaveValue("");
  await expect(page).toHaveURL(/show=movie/);
  await expect(page).toHaveURL(/rank=year/);
});

test("Mediathek: Filmreihen in drei Ansichten, gefunden auch über einen fehlenden Film", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  // The old address of the tab; the first test has ignored the one series
  await page.goto("/library?tab=series");
  const panel = page.getByRole("main");
  await expect(panel.getByRole("group", { name: "Art" }).getByRole("button", { name: "Filmreihen" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const filters = await openFilters(page);
  await filters.panel.getByRole("group", { name: "Zeigen" }).getByRole("button", { name: "Ignoriert" }).click();
  await expect(filters.panel.getByLabel("Zustand der Dateien")).toHaveCount(0);
  await filters.done();
  await panel.getByRole("searchbox", { name: "Filmreihe oder Film suchen" }).fill("part two");
  for (const view of ["Poster", "Karten", "Liste"]) {
    await panel.getByRole("group", { name: "Ansicht" }).getByRole("button", { name: view }).click();
    await expect(panel.getByRole("heading", { name: "Dune Filmreihe" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Reihe wieder beachten: Dune Filmreihe" })).toBeVisible();
    // A poster with its name as tooltip, or in the list the name itself
    await expect(panel.getByTitle(/^Dune: Part Two \(/).or(panel.getByText(/^Dune: Part Two \(/))).toBeVisible();
  }
});

test("Mediathek: die Zahl an jeder Auswahl ist die Länge der Liste danach", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/library?tab=overview");
  await page.getByRole("searchbox", { name: "Film oder Serie suchen" }).fill("dune");
  const chip = page.getByRole("status").filter({ hasText: "Titel" });
  await expect(chip).toHaveText("1 Titel");
  // The series is filtered away by the search: neither its kind nor its files count
  const kinds = page.getByRole("group", { name: "Art" });
  await expect(kinds.getByRole("button", { name: "Alle" })).toHaveText("Alle 1");
  await expect(kinds.getByRole("button", { name: "Serien" })).toHaveText("Serien 0");
  await openFilters(page);
  await expect(page.getByLabel("Zustand der Dateien").locator("option[value=lowres]")).toHaveText("Unter 1080p (1)");
});

test("Mediathek: was gleich nach dem Tippen gewählt wird, geht nicht verloren", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/library?tab=overview");
  const search = page.getByRole("searchbox", { name: "Film oder Serie suchen" });
  // A kind chosen without the field losing the focus, before the address has followed the typing
  await search.focus();
  await page.keyboard.type("du");
  await page.getByRole("group", { name: "Art" }).getByRole("button", { name: "Filme" }).dispatchEvent("click");
  await expect(page).toHaveURL(/find=du/);
  await expect(page).toHaveURL(/show=movie/);
  // And with the filters opened right after typing, one of them too
  await search.fill("dun");
  const filters = await openFilters(page);
  await filters.panel.getByRole("group", { name: "Zeigen" }).getByRole("button", { name: "Doppelt" }).click();
  await expect(page).toHaveURL(/find=dun/);
  await expect(page).toHaveURL(/filter=duplicates/);
});

test("Mediathek: nach dem Entfernen eines Filters bleibt der Fokus in der Leiste", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/library?tab=overview");
  const search = page.getByRole("searchbox", { name: "Film oder Serie suchen" });
  await page.goto("/library?tab=overview&find=du&health=lowres");
  await page.getByRole("button", { name: "Filter entfernen: „du“" }).press("Enter");
  const next = page.getByRole("button", { name: "Filter entfernen: Unter 1080p" });
  await expect(next).toBeFocused();
  await next.press("Enter");
  await expect(search).toBeFocused();
});

test("Titelseite einer Serie: Auffälliges sammeln und die Staffel wechseln", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/library?tab=overview");
  await page.getByRole("link", { name: /Dark/ }).first().click();

  const seasons = page.getByRole("group", { name: "Staffeln" });
  await expect(seasons.getByRole("button", { name: /^Staffel 1/ })).toHaveAttribute("aria-pressed", "true");
  await seasons.getByRole("button", { name: /^Auffällig \(\d/ }).click();
  await expect(page).toHaveURL(/season=issues/);
  // S01E02 is missing
  await expect(page.getByText("Lügen")).toBeVisible();
  await expect(page.getByText("Fehlt", { exact: true }).first()).toBeVisible();
  await seasons.getByRole("button", { name: /^Staffel 1/ }).click();
  await expect(page).toHaveURL(/season=1/);
});

test("Demnächst als Kalender: Monat wechseln, Eintrag öffnen und zurück", async ({ page }) => {
  execFileSync("bun", ["run", "e2e/calendar-seed.ts", path.join(root, "config", "namarr.sqlite")]);
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/library?tab=upcoming");
  await page.getByRole("button", { name: "Kalender", exact: true }).click();
  await expect(page).toHaveURL(/view=calendar/);
  // Nothing this month: on to where the next episode is
  await page.getByRole("button", { name: "Weiter zu Mai 2090" }).click();
  await expect(page.getByRole("heading", { name: "Mai 2090" })).toBeVisible();
  await page.getByRole("button", { name: "Nächster Monat" }).click();
  await expect(page.getByRole("heading", { name: "Juni 2090" })).toBeVisible();
  await page.getByRole("button", { name: "Vorheriger Monat" }).click();
  await expect(page).toHaveURL(/month=2090-05/);
  await page
    .getByRole("table", { name: "Mai 2090" })
    .getByRole("link", { name: /Leuchtfeuer.*S01E01–02/ })
    .click();
  await expect(page).toHaveURL(/\/library\/\d+\?season=1/);
  await expect(page.getByRole("heading", { name: "Leuchtfeuer" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Mai 2090" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Mai 2090" })).toBeVisible();
});

test("Kalender: Fokus, Grenzen, Heute, schmale Ansicht und ein gescheitertes Laden", async ({ page }) => {
  await page.clock.setFixedTime(new Date(2090, 2, 15, 12));
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/library?tab=upcoming&view=calendar");
  await page.getByRole("button", { name: "Weiter zu Mai 2090" }).click();
  await expect(page.getByRole("heading", { name: "Mai 2090" })).toBeFocused();

  // The number is read once: the name starts with the day in words
  const third = page.getByRole("button", { name: /^Mittwoch, 3\. Mai: 1 Eintrag/ });
  await third.click();
  await expect(third).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("heading", { name: "Mittwoch, 3. Mai" })).toBeFocused();
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    document.addEventListener("focusin", (e) => (e.target as Element).tagName === "H3" && seen.push((e.target as Element).textContent!));
  });
  await page.getByRole("button", { name: /^Mittwoch, 10\. Mai/ }).click();
  await expect(page.getByRole("heading", { name: "Mittwoch, 10. Mai" })).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual(["Mittwoch, 10. Mai"]);
  await expect(third).toHaveAttribute("aria-expanded", "false");

  // The page stayed open into another month
  await page.clock.setFixedTime(new Date(2090, 6, 1, 12));
  await page.getByRole("button", { name: "Heute", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Juli 2090" })).toBeVisible();

  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/library?tab=upcoming&view=calendar&month=2090-05");
  await page.getByRole("button", { name: /^Mittwoch, 3\. Mai/ }).click();
  await expect(page.getByRole("heading", { name: "Mittwoch, 3. Mai" })).toBeInViewport();

  await page.goto("/library?tab=upcoming&view=calendar&month=2999-12");
  await expect(page.getByRole("button", { name: "Nächster Monat" })).toBeDisabled();

  await page.route("**/_serverFn/**", (r) => r.abort());
  await page.getByRole("button", { name: "Vorheriger Monat" }).click();
  await expect(page.getByRole("heading", { name: "November 2999" })).toBeVisible();
  await expect(page.getByText("An diesem Tag erscheint nichts.")).toHaveCount(0);
  await expect(page.getByRole("alert")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("An diesem Tag erscheint nichts.")).toHaveCount(0);
});

test("Speicher: viele Filme liegen nach Größe in Scheiben, ein Klick führt in der Liste zu ihnen", async ({ page }) => {
  execFileSync("bun", ["run", "e2e/films-seed.ts", path.join(root, "config", "namarr.sqlite")]);
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByRole("button", { name: "Anmelden" })).toBeHidden();

  await page.goto("/library?tab=storage");
  // From the overview a group leads into the films, there to its first one in the list. An arc has no name of its own:
  // the chart is a picture of the list
  const group = page.locator('[data-arc="/movie/~0"]');
  await expect(group).toBeVisible();
  await group.dispatchEvent("click");
  await expect(page).toHaveURL(/space=movie/);
  await expect(page.getByRole("navigation", { name: "Ebenen" }).getByRole("heading", { name: "Filme" })).toBeVisible();
  await page.locator('[data-arc="/movie/~0"]').dispatchEvent("click");
  const first = page.locator("[data-key]:focus");
  await expect(first).toHaveText(/Sammlung/);
  // Marked as keyboard focus is, also after a click, where the browser draws none of its own
  expect(await first.evaluate((e) => getComputedStyle(e, "::after").outlineStyle)).toBe("solid");
  await expect(page.getByRole("listitem").filter({ has: first })).toContainText("2,0 GB");
});

test("Mediathek: die Ordner unter „Stand“, mit der Tastatur auf und zu", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/library");
  const stand = page.getByRole("button", { name: "Aktualisieren", exact: true }).first();
  const panel = page.getByRole("group", { name: "Mediathek aktualisieren" });
  await stand.focus();
  await page.keyboard.press("Enter");
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("button", { name: "tv aktualisieren" })).toBeVisible();
  // What the last check of the folder found stays there until the next one
  await expect(panel.getByText(/neue Datei|nichts Neues|nicht mehr da/).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(stand).toBeFocused();
  await stand.click();
  await page.getByRole("heading", { name: "Mediathek", level: 1 }).click();
  await expect(panel).toHaveCount(0);
  // The focus leaves it
  await stand.click();
  await panel.getByRole("link", { name: "Ordner hinzufügen oder ändern" }).focus();
  await page.keyboard.press("Tab");
  await expect(panel).toHaveCount(0);
  // Saved at once, and the settings show the same
  await stand.click();
  await panel.getByLabel("Von selbst aktualisieren").selectOption("24");
  await expect(panel.getByLabel("Von selbst aktualisieren")).toHaveValue("24");
  await page.goto("/settings?tab=folders");
  await expect(page.getByLabel("Von selbst aktualisieren")).toHaveValue("24");
  // A narrow screen: the panel stays on it
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/library?tab=check");
  await expect(panel).toBeInViewport({ ratio: 0.5 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test("Papierkorb: ein Duplikat hineinlegen, zurückholen, endgültig löschen", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/library?tab=trash");
  await expect(page.getByRole("heading", { name: "Der Papierkorb ist leer" })).toBeVisible();

  const putAway = async () => {
    await page.goto("/library?tab=overview");
    await page.getByRole("link", { name: /Dark/ }).first().click();
    await page.getByRole("button", { name: /E01.*Geheimnisse/ }).click();
    await page.getByRole("button", { name: "In den Papierkorb: Dark.S01E01.German.720p.WEB.mkv" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "In den Papierkorb" }).click();
    await expect.poll(() => fs.readdirSync(tv).some((f) => f.includes(".namarr-bak-"))).toBe(true);
    await page.goto("/library?tab=trash");
  };
  await putAway();
  await expect(page.getByRole("heading", { name: /^1 Eintrag, / })).toBeVisible();
  const table = page.getByRole("table", { name: "Papierkorb" });
  await expect(table.getByRole("cell", { name: /Doppelt/ })).toBeVisible();
  await table.getByRole("button", { name: /Dateien zeigen/ }).click();
  await expect(table.getByText(/liegt als .*namarr-bak-/)).toBeVisible();
  await table.getByRole("button", { name: /zurückholen$/ }).click();
  await expect(page.getByText("Zurückgeholt: 1 von 1 Dateien.")).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).toContain("Zurückgeholt");
  await expect(page.getByRole("heading", { name: "Der Papierkorb ist leer" })).toBeVisible();
  expect(fs.readdirSync(tv)).toHaveLength(3);

  await putAway();
  // Sorting, told to screen readers
  const size = table.getByRole("columnheader", { name: "Größe" });
  await size.getByRole("button").click();
  await expect(size).toHaveAttribute("aria-sort", "descending");
  await table.getByRole("button", { name: /endgültig löschen$/ }).click();
  const ask = page.getByRole("dialog", { name: /Dark, S01E01 endgültig löschen\?/ });
  await expect(ask).toContainText("Das wird frei:");
  await ask.getByRole("button", { name: "Abbrechen" }).click();
  expect(fs.readdirSync(tv)).toHaveLength(3);
  await page.getByRole("button", { name: "Papierkorb leeren" }).click();
  await page.getByRole("dialog", { name: "Papierkorb leeren?" }).getByRole("button", { name: "Endgültig löschen" }).click();
  await expect(page.getByRole("heading", { name: "Der Papierkorb ist leer" })).toBeVisible();
  expect(fs.readdirSync(tv)).toHaveLength(2);
});

test("Der Link auf nicht sicher erkannte Dateien sagt, dass der Lauf auch die anderen nimmt", async ({ page }) => {
  const unknown = path.join(tv, "qqq.unknown.thing.mkv");
  fs.writeFileSync(unknown, "?");
  try {
    await page.goto("/login");
    await page.getByLabel("Benutzername").fill("mediathek");
    await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
    await page.getByRole("button", { name: "Anmelden" }).click();
    await expect(page.getByText("Heute umbenannt")).toBeVisible();
    await page.goto("/library");
    await page.getByRole("button", { name: "Aktualisieren", exact: true }).click();
    await page.getByRole("button", { name: "Alle aktualisieren" }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: /nicht sicher erkannt: ansehen/ }).click();
    await expect(page.getByText(/Nur nicht sicher erkannte Dateien: 1 von/)).toBeVisible();
    await expect(page.getByText(/läuft jede bereite Datei|laufen alle bereiten Dateien/)).toBeVisible();
    await page.getByRole("button", { name: "Alle Dateien zeigen" }).click();
    await expect(page.getByText(/läuft jede bereite Datei|laufen alle bereiten Dateien/)).toHaveCount(0);
  } finally {
    fs.rmSync(unknown, { force: true });
  }
});

test("Mediathek: die große Karte am Poster, die Vorschau neben der Liste, sortiert wird an den Spalten", async ({ page, browser }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/library?tab=overview");
  await page.getByRole("group", { name: "Ansicht" }).getByRole("button", { name: "Poster" }).click();
  const tile = page.getByRole("link", { name: /Dark/ });
  const card = page.locator("[data-popup]");
  const place = await tile.boundingBox();
  await expect(card).toHaveCount(0);

  // Keyboard focus opens it at once, without moving anything; Escape closes it
  await page.getByRole("searchbox").focus();
  for (let i = 0; i < 40 && !(await tile.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(card).toContainText("Dark");
  expect(await tile.boundingBox()).toEqual(place);
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await page.getByRole("searchbox").focus();

  // The mouse opens it after a moment, within the window; the whole card leads to the title
  await page.mouse.move(place!.x + 20, place!.y + 20);
  await page.mouse.move(place!.x + 40, place!.y + 40);
  await expect(card).toBeVisible();
  const box = await card.boundingBox();
  const { width, height } = page.viewportSize()!;
  expect(box!.x + box!.width).toBeLessThanOrEqual(width);
  expect(box!.y + box!.height).toBeLessThanOrEqual(height);
  // Leaving closes it
  await page.mouse.move(5, 5);
  await expect(card).toHaveCount(0);
  await page.mouse.move(place!.x + 20, place!.y + 20);
  await page.mouse.move(place!.x + 40, place!.y + 40);
  await card.click();
  await expect(page).toHaveURL(/\/library\/\d+/);
  await page.getByRole("link", { name: /Zurück zur Mediathek/ }).click();

  // The list: a preview of the row under the mouse, sorted by a click on a column
  await page.getByRole("group", { name: "Ansicht" }).getByRole("button", { name: "Liste" }).click();
  const preview = page.getByRole("tabpanel").getByRole("complementary");
  await page.getByRole("link", { name: /Dune/ }).hover();
  await page.mouse.move(
    ...(await page
      .getByRole("link", { name: /Dune/ })
      .boundingBox()
      .then((b) => [b!.x + 30, b!.y + 10] as const)),
  );
  await expect(preview.getByRole("heading", { name: "Dune" })).toBeVisible();
  await expect(preview.getByRole("link", { name: "Öffnen" })).toHaveAttribute("href", /\/library\/\d+/);
  await page.getByRole("button", { name: "Jahr", exact: true }).click();
  await expect(page).toHaveURL(/rank=year/);
  await expect(page.getByLabel("Sortieren")).toHaveValue("year");
  await page.setViewportSize({ width: 1024, height: 800 });
  await expect(preview).toHaveCount(0);

  // A touch screen never opens the card: a tap leads to the title
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: "de-DE" });
  await phone.addCookies(await page.context().cookies());
  const touch = await phone.newPage();
  await touch.goto(`${new URL(page.url()).origin}/library?tab=overview`);
  await touch.getByRole("link", { name: /Dark/ }).tap();
  await expect(touch).toHaveURL(/\/library\/\d+/);
  await phone.close();
});
