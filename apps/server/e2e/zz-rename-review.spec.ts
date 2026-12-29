import * as fs from "node:fs";
import * as path from "node:path";
import { expect, type Page, test } from "@playwright/test";

/**
 * What an independent review of the rename page found. Files of its own; whatever formats and libraries the other
 * specs set up, what counts here is renamed in place and by a template of its own.
 */
const root = path.resolve("e2e/.tmp/data/review");

const files = (dir: string, names: string[], content = "x") => {
  fs.mkdirSync(path.join(root, dir), { recursive: true });
  for (const name of names) {
    fs.mkdirSync(path.dirname(path.join(root, dir, name)), { recursive: true });
    fs.writeFileSync(path.join(root, dir, name), content);
  }
};
const grid = (page: Page) => page.getByRole("grid");

async function preview(page: Page, dir: string, mode: "rules" | "media") {
  await page.goto(`/rename?mode=${mode}&path=${encodeURIComponent(path.join(root, dir))}`);
  await page.getByRole("button", { name: "Neue Namen ansehen" }).click();
  await expect(page).toHaveURL(/job=\d+/);
  await expect(grid(page).getByRole("row").nth(1)).toBeVisible();
}
const numbering = async (page: Page) => {
  await page
    .getByRole("list", { name: "Regeln" })
    .getByRole("button", { name: /^Durchnummerieren →/ })
    .click();
  await expect(
    grid(page)
      .getByText(/^01 - /)
      .first(),
  ).toBeVisible();
};
const bodyHasFocus = (page: Page) => page.evaluate(() => document.activeElement === document.body);

test("„Manuell suchen“ an einer Zeile ohne Treffer benennt nur diese Datei", async ({ page }) => {
  const names = ["aaa.one", "bbb.two", "ccc.three", "ddd.four", "eee.five", "fff.six"].map((n) => `${n}.xyz.S01E02.mkv`);
  files("one-row", names);
  await preview(page, "one-row", "media");
  const row = grid(page).getByRole("row").filter({ hasText: "eee.five" });
  await row.getByRole("button", { name: "Manuell suchen" }).click();
  await grid(page).getByRole("searchbox", { name: "Suchbegriff" }).fill("Severance");
  await grid(page)
    .getByRole("button", { name: /^Severance/ })
    .click();
  await expect(row.getByText(/S01E02\.mkv$/).last()).toBeVisible();
  await expect(row.getByText("Kein Treffer gefunden")).toHaveCount(0);
  await expect(grid(page).getByRole("heading", { name: "Severance (2022)" })).toBeVisible();
  for (const other of ["ddd.four", "fff.six"])
    await expect(grid(page).getByRole("row").filter({ hasText: other }).getByText("Kein Treffer gefunden")).toBeVisible();
});

test("„Nochmal versuchen“ fragt, bevor etwas ersetzt wird", async ({ page }) => {
  files("retry", ["a.txt"]);
  await preview(page, "retry", "rules");
  await numbering(page);
  await page.getByLabel("Konflikte").selectOption("overwrite");
  fs.rmSync(path.join(root, "retry/a.txt"));
  await page.getByRole("button", { name: "1 Datei umbenennen" }).click();
  const again = page.getByRole("button", { name: "Nochmal versuchen" });
  await expect(again).toBeVisible();
  // Nothing ran, so the list keeps its ticks: the one of the failed file does not look ticked and fine
  await expect(grid(page).getByRole("checkbox")).toHaveText("!");
  await expect(grid(page).getByRole("checkbox")).toHaveAttribute("title", "fehlgeschlagen");
  // It is back, and somebody else's file lies where it wants to go
  files("retry", ["a.txt"]);
  files("retry", ["01 - a.txt"], "somebody else's");
  await again.click();
  const dialog = page.getByRole("dialog", { name: "Umbenennen?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  expect(fs.readFileSync(path.join(root, "retry/01 - a.txt"), "utf8")).toBe("somebody else's");
});

test("ein liegen gebliebener Untertitel steht an der Datei, die Karte behauptet nichts anderes, und er ist zu finden", async ({ page }) => {
  const name = "Severance.S02E01.German.DL.1080p.WEB.h264-GRP";
  files("subtitle", [`${name}.mkv`, `${name}.de.srt`]);
  files("subtitle", ["Severance/S02E01.de.srt"], "there");
  await preview(page, "subtitle", "media");
  await page.getByLabel("Ziel", { exact: true }).selectOption("");
  await page.getByRole("button", { name: /^Format / }).click();
  await page.getByRole("textbox", { name: "Namensschema" }).fill("{n}/{s00e00}");
  await expect(grid(page).getByText("S02E01.mkv", { exact: false }).first()).toBeVisible();
  // Before the run the opened row says that the subtitle's name is taken, as long as such a file is skipped
  await grid(page)
    .getByRole("button", { name: new RegExp(name) })
    .click();
  const takenNote = grid(page).getByText(`${name}.de.srt: Liegt schon am Ziel.`, { exact: false });
  await expect(takenNote).toBeVisible();
  await page.getByLabel("Konflikte").selectOption("overwrite");
  await expect(takenNote).toHaveCount(0);
  await page.getByLabel("Konflikte").selectOption("skip");
  await expect(takenNote).toBeVisible();
  await page.getByRole("button", { name: "1 Datei verschieben" }).click();
  await expect(page.getByRole("button", { name: "Weitere umbenennen" })).toBeVisible();
  await expect(page.getByText("Alles liegt an seinem Platz.")).toHaveCount(0);
  await expect(grid(page).getByText(/Nicht mitgekommen:.*de\.srt/)).toBeVisible();
  await page.getByRole("button", { name: "1 nicht vollständig" }).click();
  await expect(grid(page).getByText(`${name}.mkv`)).toBeVisible();
});

test("fehlgeschlagene unter vielen Dateien lassen sich für sich zeigen", async ({ page }) => {
  files(
    "many",
    Array.from({ length: 30 }, (_, i) => `f_${i + 10}.txt`),
  );
  await preview(page, "many", "rules");
  await numbering(page);
  fs.rmSync(path.join(root, "many/f_25.txt"));
  await page.getByRole("button", { name: "30 Dateien umbenennen" }).click();
  await expect(page.getByRole("button", { name: "Nochmal versuchen" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Liegen geblieben/ })).toHaveCount(0);
  await page.getByRole("button", { name: "1 fehlgeschlagen" }).click();
  await expect(grid(page).getByRole("checkbox").or(grid(page).getByRole("img"))).toHaveCount(1);
  await expect(grid(page).getByText("f_25.txt", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Alle zeigen" }).click();
  await expect(grid(page).getByRole("checkbox").or(grid(page).getByRole("img"))).not.toHaveCount(1);
  await expect.poll(() => bodyHasFocus(page)).toBe(false);
});

test("ein Suchmuster, das hängt, friert die Seite nicht ein", async ({ page }) => {
  files("slow", [`${"a".repeat(60)}!.txt`]);
  await preview(page, "slow", "rules");
  await page.getByRole("button", { name: "+ Eigene Regel" }).click();
  await page.getByLabel("Mit Suchmuster (Regex)").check();
  const search = page.getByLabel("Suche", { exact: true });
  await search.fill("(\\w{1,3})+_");
  await expect(page.getByText("Dieses Suchmuster sucht zu lange.")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("button", { name: "Nur dieses Mal benutzen" })).toBeDisabled();
  // The page still answers
  await search.fill("a");
  await expect(page.getByRole("status").filter({ hasText: "Ändert 1 von 1 Datei" })).toBeVisible({ timeout: 10_000 });
});

test("nach dem Lauf wird kein anderer Treffer mehr angeboten, und der Fokus bleibt auf der Seite", async ({ page }) => {
  files("focus", ["Severance.S02E02.German.DL.1080p.WEB.h264-GRP.mkv", "zzz_clip.mp4"]);
  await preview(page, "focus", "media");
  await page.getByLabel("Ziel", { exact: true }).selectOption("");
  const card = page.getByRole("region", { name: /ist das\? zzz_clip\.mp4/ });
  await card.getByRole("button", { name: "Selbst suchen" }).click();
  await card.getByLabel("Art").selectOption("movie");
  await card.getByLabel("Suchbegriff").fill("Matrix");
  await card.getByRole("button", { name: /The Matrix/ }).focus();
  await page.keyboard.press("Enter");
  await expect(card).toHaveCount(0);
  await expect.poll(() => bodyHasFocus(page)).toBe(false);
  await page.getByRole("button", { name: "2 Dateien verschieben" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Weitere umbenennen" })).toBeVisible();
  await expect.poll(() => bodyHasFocus(page)).toBe(false);
  await expect(grid(page).getByRole("button", { name: "Anderer Treffer" })).toHaveCount(0);
});

test("„Alles liegt an seinem Platz“ steht nur, wenn nichts liegen geblieben ist; sonst, was blieb, zum Ansehen", async ({ page }) => {
  files("rest", ["Severance.S02E03.German.DL.1080p.WEB.h264-GRP.mkv", "Severance.S02E04.German.DL.1080p.WEB.h264-GRP.mkv"]);
  files("rest", ["yyy_unknown.mp4", "photo.jpg"]);
  await preview(page, "rest", "media");
  await page.getByLabel("Ziel", { exact: true }).selectOption("");
  await grid(page)
    .getByRole("checkbox", { name: /S02E04/ })
    .click();
  await page.getByRole("button", { name: "1 Datei verschieben" }).click();
  await expect(page.getByRole("button", { name: "Weitere umbenennen" })).toBeVisible();
  await expect(page.getByText("Alles liegt an seinem Platz.")).toHaveCount(0);
  const rows = grid(page).getByRole("checkbox").or(grid(page).getByRole("img"));
  await page.getByRole("button", { name: "1 übersprungen" }).click();
  await expect(rows).toHaveCount(1);
  await expect(grid(page).getByText("S02E04", { exact: false }).first()).toBeVisible();
  await page.getByRole("button", { name: "1 ohne Treffer" }).click();
  await expect(rows).toHaveCount(1);
  await expect(grid(page).getByText("yyy_unknown.mp4").first()).toBeVisible();
  await page.getByRole("button", { name: "1 andere nicht gesucht" }).click();
  await expect(rows).toHaveCount(0);
  await expect(grid(page).getByText("photo.jpg")).toBeVisible();
});

test("in den Details einer Datei gibt ein anderer Treffer nur dieser Datei einen anderen Titel", async ({ page }) => {
  files("one-file", ["Severance.S02E06.German.DL.1080p.WEB.h264-GRP.mkv", "Severance.S02E07.German.DL.1080p.WEB.h264-GRP.mkv"]);
  await preview(page, "one-file", "media");
  const row = grid(page).getByRole("row").filter({ hasText: "S02E07.German" });
  await row.getByRole("button", { name: /S02E07\.German/ }).click();
  await row.getByRole("button", { name: "Anderer Treffer nur diese Datei" }).click();
  await row.getByLabel("Art").selectOption("movie");
  await row.getByRole("searchbox", { name: "Suchbegriff" }).fill("Matrix");
  await grid(page)
    .getByRole("button", { name: /The Matrix/ })
    .click();
  await expect(grid(page).getByRole("heading", { name: "The Matrix (1999)" })).toBeVisible();
  await expect(grid(page).getByRole("heading", { name: "Severance (2022)" })).toBeVisible();
});

test("eine Regel, die der Server nicht annimmt, geht nicht ohne Nachfrage verloren", async ({ page }) => {
  files("lost", ["IMG_1.jpg", "IMG_2.jpg", "IMG_3.jpg"]);
  await preview(page, "lost", "rules");
  await page.getByRole("button", { name: "+ Eigene Regel" }).click();
  await page.getByLabel("Suche", { exact: true }).fill("IMG");
  const once = page.getByRole("button", { name: "Nur dieses Mal benutzen" });
  await expect(once).toBeEnabled();
  await page.route("**/_serverFn/**", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 500 }) : route.fallback()));
  await once.click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("link", { name: "Verlauf" }).first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page).toHaveURL(/formats\/rule/);
});

test("mit einem angeklickten Zähler steht da, dass der Knopf auch Dateien bewegt, die nicht zu sehen sind", async ({ page }) => {
  files("hidden", ["Severance.S02E08.German.DL.1080p.WEB.h264-GRP.mkv", "Severance.S02E09.German.DL.1080p.WEB.h264-GRP.mkv"]);
  files("hidden", ["xxx_clip.mp4"]);
  await preview(page, "hidden", "media");
  await page.getByLabel("Ziel", { exact: true }).selectOption("");
  await grid(page)
    .getByRole("checkbox", { name: /S02E09/ })
    .click();
  await page.getByRole("button", { name: "1 Datei verschieben" }).click();
  await expect(page.getByRole("button", { name: "Weitere umbenennen" })).toBeVisible();
  const card = page.getByRole("region", { name: /ist das\? xxx_clip\.mp4/ });
  await card.getByRole("button", { name: "Selbst suchen" }).click();
  await card.getByLabel("Art").selectOption("movie");
  await card.getByLabel("Suchbegriff").fill("Matrix");
  await card.getByRole("button", { name: /The Matrix/ }).click();
  await expect(page.getByRole("button", { name: "1 Datei verschieben" })).toBeVisible();
  await page.getByRole("button", { name: "1 übersprungen" }).click();
  await expect(page.getByText(/Auch mit Filter/)).toBeVisible();
});

test("während eines Laufs wird nicht bei jedem Schritt neu gesucht, was liegen bleibt", async ({ page }) => {
  files(
    "walks",
    Array.from({ length: 1500 }, (_, i) => `w_${i + 1000}.txt`),
  );
  await preview(page, "walks", "rules");
  await numbering(page);
  // Not part of the job: every answer about what stays behind names it
  files("walks", ["later.xyz"]);
  let asked = 0;
  page.on("response", async (response) => {
    if (!response.url().includes("/_serverFn/")) return;
    if ((await response.text().catch(() => "")).includes("later.xyz")) asked++;
  });
  await page.getByRole("button", { name: "1.500 Dateien umbenennen" }).click();
  await expect(page.getByRole("button", { name: "1 andere nicht gesucht" })).toBeVisible({ timeout: 120_000 });
  await page.waitForTimeout(1000);
  expect(asked).toBeGreaterThan(0);
  expect(asked).toBeLessThanOrEqual(2);
});

test("ausgelassene Dateien lassen sich vor dem Lauf filtern", async ({ page }) => {
  files(
    "left-out",
    Array.from({ length: 22 }, (_, i) => `f_${i + 10}.txt`),
  );
  await preview(page, "left-out", "rules");
  await numbering(page);
  const states = page.getByRole("group", { name: "Zustand" });
  const skipped = states.getByRole("button", { name: /^Übersprungen/ });
  await expect(states.getByRole("button", { name: /^Geändert/ })).toBeVisible();
  await expect(skipped).toHaveCount(0);
  await grid(page).getByRole("checkbox", { name: "f_11.txt einbeziehen" }).click();
  await skipped.click();
  await expect(grid(page).getByRole("checkbox")).toHaveCount(1);
  // Taken back: the filter is gone, the list whole again
  await grid(page).getByRole("checkbox", { name: "f_11.txt einbeziehen" }).click();
  await expect(skipped).toHaveCount(0);
  await expect(grid(page).getByRole("checkbox")).not.toHaveCount(1);
});

test("ein Verweis auf einen Musikordner sucht Alben, keine Filme", async ({ page }) => {
  files("linked-music", ["01 - Opening.flac", "02 - Middle.flac"]);
  await page.goto(`/rename?path=${encodeURIComponent(path.join(root, "linked-music"))}`);
  await expect(page.getByRole("status").filter({ hasText: "2 Dateien" })).toBeVisible();
  await page.getByRole("button", { name: "Neue Namen ansehen" }).click();
  await expect(page).toHaveURL(/job=\d+/);
  await expect(page.getByRole("button", { name: /MusicBrainz/ })).toBeVisible();
});
