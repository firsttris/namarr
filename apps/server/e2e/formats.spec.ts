import * as fs from "node:fs";
import * as path from "node:path";
import { expect, type Page, test } from "@playwright/test";

const data = path.resolve("e2e/.tmp/data");

async function openFolder(page: Page, ...segments: string[]) {
  await page.getByRole("button", { name: data, exact: true }).click();
  for (const s of segments) await page.getByRole("button", { name: s, exact: true }).click();
}

const field = (page: Page) => page.getByRole("textbox", { name: "Namensschema" });
const newName = (page: Page) => page.getByTestId("new-name");

/** A copy of the Jellyfin format, ready to be changed. */
async function copyOfJellyfin(page: Page, kind = "series") {
  await page.goto(`/formats?kind=${kind}&id=jellyfin`);
  await page.getByRole("button", { name: "Kopieren und anpassen" }).click();
}

test("Formate: beim Öffnen steht der Standard da, mit Erklärung und Bausteinen", async ({ page }) => {
  await page.goto("/formats");
  await expect(page.getByRole("tab", { name: "Filme" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("form")).toBeVisible();
  await expect(newName(page)).not.toBeEmpty();
  const why = page.getByRole("region", { name: "Warum heißt sie so?" });
  await expect(why.getByRole("button", { name: /\{n\}.*Name/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Bausteine" }).getByRole("button", { name: /^Jahr/ })).toBeVisible();
});

test("Formate: ein Klick fügt ein, Strg+Z nimmt es zurück", async ({ page }) => {
  await copyOfJellyfin(page);
  await field(page).fill("{n}");
  await field(page).press("End");
  await page.getByRole("region", { name: "Bausteine" }).getByRole("button", { name: /^Jahr/ }).click();
  await expect(field(page)).toHaveValue("{n}{y}");
  await field(page).press("Control+z");
  await expect(field(page)).toHaveValue("{n}");
});

test("Formate: Vorschläge nach {, auch über den Klartext, und {? schließt sich selbst", async ({ page }) => {
  await copyOfJellyfin(page);
  await field(page).fill("");
  await field(page).pressSequentially("{Aufl");
  await expect(page.getByRole("option", { name: /^\{vf\} Auflösung/ })).toBeVisible();
  // Nothing turns red while the token is being typed, and the last result stays
  await expect(page.getByRole("alert")).toHaveCount(0);
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("{vf}");
  await field(page).pressSequentially("{?y");
  await expect(page.getByRole("option", { name: /Nur wenn Jahr bekannt ist/ })).toBeVisible();
  await field(page).press("Tab");
  await expect(field(page)).toHaveValue("{vf}{?y}{/}");
  await field(page).pressSequentially("x");
  await expect(field(page)).toHaveValue("{vf}{?y}x{/}");
});

// A slow machine runs callbacks late: what the page put off must not overrule what happened since.
test("Formate: nach einem Vorschlag bleibt der Cursor, wo weitergetippt wird, auch wenn das nächste Bild spät kommt", async ({ page }) => {
  await page.addInitScript(() => {
    window.requestAnimationFrame = (run) => window.setTimeout(() => run(performance.now()), 1000);
  });
  await copyOfJellyfin(page);
  await field(page).fill("");
  await field(page).pressSequentially("{vf");
  await field(page).press("Enter");
  await field(page).pressSequentially("{?y");
  await page.waitForTimeout(1500);
  await field(page).pressSequentially("}");
  await expect(field(page)).toHaveValue("{vf}{?y}");
});

test("Formate: das Verlassen des Felds schließt nicht die Vorschläge, die danach aufgehen", async ({ page }) => {
  await copyOfJellyfin(page);
  await page.clock.install();
  await field(page).fill("");
  await field(page).blur();
  await field(page).pressSequentially("{y");
  await page.clock.runFor(500);
  await expect(page.getByRole("option", { name: /^\{y\}/ })).toBeVisible();
});

test("Formate: ein verspätetes Ereignis des verlassenen Felds nimmt den Fehler nicht zurück", async ({ page }) => {
  await copyOfJellyfin(page);
  await field(page).fill("{n} {?t}");
  await field(page).blur();
  await expect(newName(page)).toHaveText("Erst den Fehler im Format beheben");
  await field(page).dispatchEvent("focusin");
  await expect(page.getByRole("alert")).toContainText("Nach {?t} fehlt das Ende {/}.");
  await expect(newName(page)).toHaveText("Erst den Fehler im Format beheben");
});

test("Formate: Fehler werden in Worten gesagt, ein unbekannter Baustein bleibt speicherbar", async ({ page }) => {
  await copyOfJellyfin(page);
  await field(page).fill("{n} {tt}");
  await field(page).blur();
  await expect(page.getByRole("alert")).toContainText("Den Baustein {tt} gibt es nicht. Meintest du {t}?");
  await expect(page.getByRole("button", { name: "Speichern" })).toBeEnabled();
  await field(page).fill("{n} {?t}");
  await field(page).blur();
  await expect(page.getByRole("alert")).toContainText("Nach {?t} fehlt das Ende {/}.");
  await expect(page.getByRole("button", { name: "Speichern" })).toBeDisabled();
  await expect(newName(page)).toHaveText("Erst den Fehler im Format beheben");
  // The file's values do not depend on the format
  await expect(page.getByRole("region", { name: "Bausteine" }).getByRole("button", { name: /^Jahr \d{4}/ })).toBeVisible();
});

test("Formate: eingebaute Formate zum Ansehen", async ({ page }) => {
  await page.goto("/formats?kind=series&id=plex");
  await expect(field(page)).toHaveAttribute("readonly", "");
  const before = await field(page).inputValue();
  await page.getByRole("region", { name: "Bausteine" }).getByRole("button", { name: /^Jahr/ }).click({ force: true });
  await expect(field(page)).toHaveValue(before);
  await expect(page.getByRole("button", { name: "Speichern" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Als Standard für Serien" })).toBeVisible();
});

test("Formate: eine eigene Datei wählen", async ({ page }) => {
  const folder = path.join(data, "media/own");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "Severance.S02E01.German.720p.mkv"), "x");
  await page.goto("/formats?kind=series");
  await page.getByRole("button", { name: "Eigene Datei wählen" }).click();
  await openFolder(page, "media", "own");
  await page.getByRole("button", { name: "Severance.S02E01.German.720p.mkv" }).click();
  await expect(page.getByRole("button", { name: /Severance\.S02E01\.German\.720p/, pressed: true })).toBeVisible();
  await expect(newName(page)).toContainText("S02E01");
  await expect(page.getByRole("region", { name: "Warum heißt sie so?" })).toContainText("Aus dem Dateinamen: „S02E01“");
});

test("Formate am Handy: eine Spalte, nichts läuft seitlich hinaus", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  for (const kind of ["movie", "series", "album", "rules"]) {
    await page.goto(`/formats?kind=${kind}`);
    await expect(page.getByRole("tabpanel")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), kind).toBeLessThanOrEqual(360);
  }
});
