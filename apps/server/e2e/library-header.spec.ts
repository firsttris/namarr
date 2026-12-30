/** The head of the library: one row, the filters in a panel behind it, and the other pages in the side menu. */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { expect, type Page, test } from "@playwright/test";

/** Its own process: a library with every kind, without reading anything first. */
const root = path.resolve("e2e/.tmp/header");
const base = "http://127.0.0.1:8495";
let proc: ChildProcess;
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  for (const d of ["movies", "tv", "music"]) fs.mkdirSync(path.join(root, d), { recursive: true });
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8495",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_LOG_LEVEL: "warn",
      NAMARR_USER: "mediathek",
      NAMARR_PASSWORD: "e2e-geheim",
      NAMARR_DEMO: "1",
      NAMARR_ROOTS: root,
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
  execFileSync("bun", ["run", "e2e/header-seed.ts", path.join(root, "config", "namarr.sqlite"), root]);
});
test.afterAll(() => {
  proc.kill("SIGTERM");
});
test.beforeEach(async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
});

const menu = (page: Page) => page.getByRole("navigation", { name: "Hauptnavigation" }).filter({ visible: true });
const PAGES = ["Demnächst", "Geht besser", "Speicher", "Aufräumen", "Papierkorb"];

test("Mediathek: die anderen Seiten stehen im Seitenmenü, solange man in der Mediathek ist", async ({ page }) => {
  await page.goto("/");
  await expect(menu(page).getByRole("link", { name: "Papierkorb" })).toHaveCount(0);
  await menu(page).getByRole("link", { name: "Mediathek" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Mediathek" })).toBeVisible();
  await expect(page.getByRole("tab")).toHaveCount(0);
  for (const name of PAGES) {
    await menu(page).getByRole("link", { name }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(menu(page).getByRole("link", { name })).toHaveAttribute("aria-current", "page");
    await expect(menu(page).locator("[aria-current=page]")).toHaveCount(1);
  }
  await menu(page).getByRole("link", { name: "Mediathek" }).click();
  await expect(menu(page).getByRole("link", { name: "Mediathek" })).toHaveAttribute("aria-current", "page");
  // An old address of a page that was renamed
  await page.goto("/library?tab=gone");
  await expect(menu(page).getByRole("link", { name: "Aufräumen" })).toHaveAttribute("aria-current", "page");
});

test("Mediathek: am Handy stehen die Seiten im Menü „Mehr“, und die Überschrift sagt, wo man ist", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/library");
  await menu(page).getByRole("button", { name: "Mehr" }).click();
  await page.getByRole("dialog", { name: "Mehr" }).getByRole("link", { name: "Papierkorb" }).click();
  await expect(page.getByRole("dialog", { name: "Mehr" })).toBeHidden();
  await expect(page.getByRole("heading", { level: 1, name: "Papierkorb" })).toBeVisible();
  await menu(page).getByRole("button", { name: "Mehr" }).click();
  await expect(page.getByRole("dialog", { name: "Mehr" }).getByRole("link", { name: "Papierkorb" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("Mediathek: der Kopf ist eine Zeile, in jeder Breite und Sprache", async ({ page, context }) => {
  for (const lang of ["de", "en"]) {
    await context.addCookies([{ name: "namarr_lang", value: lang, url: base }]);
    for (const width of [1600, 1360, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/library");
      const main = page.getByRole("main");
      await expect(main.getByRole("searchbox")).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const controls = [
        main.getByRole("heading", { level: 1 }),
        main.getByRole("group", { name: lang === "de" ? "Art" : "Kind" }),
        main.getByRole("searchbox"),
        main.getByRole("button", { name: /^Filter(?! entfernen)/ }),
        main.getByRole("group", { name: lang === "de" ? "Ansicht" : "View" }),
      ];
      const middles = await Promise.all(
        controls.map(async (c) => {
          const box = (await c.boundingBox())!;
          expect(box.x + box.width, `${lang} ${width}`).toBeLessThanOrEqual(width);
          return box.y + box.height / 2;
        }),
      );
      expect(Math.max(...middles) - Math.min(...middles), `${lang} ${width}`).toBeLessThan(6);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${lang} ${width}`).toBeLessThanOrEqual(width);
      // Every kind is there to be read, none hidden by scrolling
      const kinds = controls[1]!;
      expect(await kinds.evaluate((el) => el.scrollWidth - el.clientWidth), `${lang} ${width}`).toBeLessThanOrEqual(0);
    }
  }
});

test("Mediathek: Filter im Fenster – Fokus, Escape, Klick daneben, Chips und Adresse", async ({ page }) => {
  await page.goto("/library");
  const button = page.getByRole("button", { name: /^Filter(?! entfernen)/ });
  const panel = page.getByRole("dialog", { name: "Filter" });
  await button.press("Enter");
  await expect(panel).toBeVisible();
  expect(await panel.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(button).toBeFocused();
  await button.click();
  await page.mouse.click(5, 500);
  await expect(panel).toBeHidden();
  await expect(button).toBeFocused();

  await button.click();
  await panel
    .getByRole("group", { name: "Zeigen" })
    .getByRole("button", { name: /^Ignoriert/ })
    .click();
  await expect(page).toHaveURL(/filter=ignored/);
  await panel.getByRole("button", { name: "Fertig" }).click();
  await expect(button).toHaveAccessibleName(/^Filter\s*1/);
  await page.reload();
  const chip = page.getByRole("button", { name: "Filter entfernen: Ignoriert" });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(page).not.toHaveURL(/filter=/);
  await expect(button).toHaveAccessibleName("Filter");

  await button.click();
  await panel
    .getByRole("group", { name: "Zeigen" })
    .getByRole("button", { name: /^Ignoriert/ })
    .click();
  await panel.getByRole("button", { name: "Zurücksetzen" }).click();
  await expect(page).not.toHaveURL(/filter=/);
});

test("Mediathek: das Jahr sieht im Filter aus wie die Auswahlfelder daneben", async ({ page }) => {
  await page.goto("/library");
  await page.getByRole("button", { name: /^Filter(?! entfernen)/ }).click();
  const panel = page.getByRole("dialog", { name: "Filter" });
  const look = (el: Element) => {
    const s = getComputedStyle(el);
    return [s.backgroundImage, s.backgroundPosition, s.paddingLeft, s.borderColor, s.backgroundColor, s.borderRadius, s.height];
  };
  const year = panel.getByRole("button", { name: "Alle Jahre" });
  await expect(year).toHaveCSS("text-align", "left");
  await expect(year).toHaveText("Alle Jahre");
  expect(await year.evaluate(look)).toEqual(await panel.getByLabel("Genre").evaluate(look));
});

test("Mediathek: am Handy ist der Filter ein Blatt von unten, mit der Sortierung darin", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await page.goto("/library");
  await expect(page.getByLabel("Sortieren")).toBeHidden();
  await page.getByRole("button", { name: /^Filter(?! entfernen)/ }).click();
  const panel = page.getByRole("dialog", { name: "Filter" });
  await expect(panel.getByLabel("Sortieren")).toBeVisible();
  const box = (await panel.boundingBox())!;
  expect(box.y + box.height).toBeCloseTo(640, 0);
  for (const name of ["Zurücksetzen", "Fertig"]) {
    const b = panel.getByRole("button", { name });
    await expect(b).toBeInViewport({ ratio: 1 });
    // Not covered, by the bottom bar or anything else
    await b.click({ trial: true });
  }
});

test("Mediathek: Filmreihen beginnen bei den unvollständigen, und der Chip führt zu allen", async ({ page }) => {
  await page.goto("/library?show=collections");
  // The number of all of them, though only those with a gap are listed
  await expect(page.getByRole("group", { name: "Art" }).getByRole("button", { name: /^Filmreihen 1/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "Filter entfernen: Unvollständig" }).click();
  await expect(page).toHaveURL(/filter=all/);
  await expect(page.getByRole("button", { name: "Filter", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: /^Filter entfernen/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  const states = page.getByRole("dialog", { name: "Filter" }).getByRole("group", { name: "Zeigen" });
  await expect(states.getByRole("button", { name: /^Alles 1/ })).toHaveAttribute("aria-pressed", "true");
  await states.getByRole("button", { name: /^Unvollständig/ }).click();
  await expect(page).not.toHaveURL(/filter=/);
});

test("Mediathek: Aktualisieren ist ein Symbol, sein Fenster sagt den Stand und liest alle Ordner", async ({ page }) => {
  await page.goto("/library");
  const button = page.getByRole("button", { name: "Aktualisieren", exact: true });
  await expect(button).toHaveAttribute("title", /Stand:/);
  await button.click();
  const panel = page.getByRole("group", { name: "Mediathek aktualisieren" });
  await expect(panel).toContainText("Stand:");
  await panel.getByRole("button", { name: "Alle aktualisieren" }).click();
  await expect(page.getByRole("status").filter({ hasText: /aktuell/ })).toBeVisible();
});
