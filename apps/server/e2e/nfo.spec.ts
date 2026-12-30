import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { openDatabase, setSettings, syncLibraryEpisodes, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { expect, type Page, test } from "@playwright/test";
import { menuItem } from "./menu";

/** Info files for the episodes of a series, from the title page to the history and back. */

const root = path.resolve("e2e/.tmp/nfo");
const base = "http://127.0.0.1:8479";
let proc: ChildProcess | undefined;
let series: number;
const season = path.join(root, "tv", "Severance (2022)", "Season 01");
const episode = (n: number, ext = "mkv") => path.join(season, `Severance - S01E0${n}.${ext}`);
const TITLES = ["Gute Neuigkeiten über die Hölle", "Halb-Lokal", "In Perpetuity"];

test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(season, { recursive: true });
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  setSettings(db, { folders: [{ path: path.join(root, "tv"), name: "tv", kind: "series" }] });
  series = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: "95396",
    kind: "series",
    title: "Severance",
    year: 2022,
    rootFolder: path.join(root, "tv"),
  }).id;
  syncLibraryEpisodes(
    db,
    series,
    TITLES.map((title, i) => ({ season: 1, episode: i + 1, title, airDate: "2022-02-18" })),
  );
  for (const n of [1, 2, 3]) {
    fs.writeFileSync(episode(n), "video");
    upsertLibraryFile(db, { titleId: series, path: episode(n), size: 5, season: 1, episode: n });
  }
  fs.writeFileSync(episode(3, "nfo"), "von Hand");
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8479",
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
  proc?.kill("SIGTERM");
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByRole("button", { name: "Anmelden" })).toBeHidden();
}

const shots = process.env.NAMARR_SHOTS;
async function shot(page: Page, name: string) {
  if (!shots) return;
  for (const [size, width] of [
    ["desktop", 1440],
    ["phone", 390],
  ] as const)
    for (const theme of ["dark", "light"] as const) {
      await page.setViewportSize({ width, height: 1000 });
      await page.emulateMedia({ colorScheme: theme });
      // The colours change over a moment
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${shots}-${name}-${size}-${theme}.png`, fullPage: true });
    }
  await page.setViewportSize({ width: 1440, height: 1000 });
}

test("Infodateien ansehen, schreiben und im Verlauf zurücknehmen", async ({ page }) => {
  await login(page);
  await page.goto(`/library/${series}`);
  await (await menuItem(page, "Infodateien für Jellyfin schreiben")).click();
  const panel = page.getByRole("region", { name: "Infodateien für Jellyfin" });
  await expect(panel.getByRole("checkbox", { name: "Severance - S01E01.nfo" })).toBeChecked();
  await expect(panel.getByRole("checkbox", { name: "Severance - S01E03.nfo" })).toBeDisabled();
  await expect(panel.getByText("Die Infodatei stammt nicht von namarr. Sie bleibt, wie sie ist")).toBeVisible();
  await panel.getByText("Inhalt ansehen").first().click();
  await expect(panel.locator("pre").first()).toContainText(`<title>${TITLES[0]}</title>`);
  expect(fs.existsSync(episode(1, "nfo"))).toBe(false);
  await shot(page, "preview");
  // Nothing wider than the phone
  await page.setViewportSize({ width: 390, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1440, height: 1000 });

  await panel.getByRole("button", { name: "2 Infodateien schreiben" }).click();
  await expect(panel.getByText(/Geschrieben: 2\./)).toBeVisible();
  await expect(panel.getByText("Hier ist nichts zu schreiben.")).toBeVisible();
  expect(fs.readFileSync(episode(2, "nfo"), "utf8")).toContain(`<title>${TITLES[1]}</title>`);
  expect(fs.readFileSync(episode(3, "nfo"), "utf8")).toBe("von Hand");
  await shot(page, "written");
  await panel.getByRole("button", { name: "Schließen" }).click();
  // Seldom needed: once on the page, not on every season
  // The focus goes back to the menu it was started from
  await expect(page.getByRole("button", { name: "Mehr", exact: true })).toBeFocused();
  await menuItem(page, /Infodateien/);
  await expect(page.getByRole("menuitem", { name: /Infodateien/ })).toHaveCount(1);
  await expect(page.getByRole("button", { name: /Mehr: / }).first()).toBeAttached();
  await page.keyboard.press("Escape");

  await page.goto("/history");
  await expect(page.getByRole("cell", { name: "Infodatei", exact: true })).toHaveCount(2);
  await page.getByRole("button", { name: "Severance - S01E01.nfo rückgängig machen" }).click();
  await expect.poll(() => fs.existsSync(episode(1, "nfo"))).toBe(false);
  expect(fs.readFileSync(episode(3, "nfo"), "utf8")).toBe("von Hand");

  // One of the files is gone now: the page says so, and leads to exactly that one
  // The check reads every info file: the page is there while it still runs
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  // Every request of the page waits: in the build a function has a hash in its address, not its name
  let waiting = 0;
  await page.route("**/_serverFn/**", async (route) => {
    waiting++;
    await held;
    await route.continue();
  });
  await page.goto(`/library/${series}`);
  await expect(page.getByRole("button", { name: "Mehr", exact: true })).toBeVisible();
  await expect.poll(() => waiting).toBeGreaterThan(0);
  await expect(page.getByText("Folgen ohne Infodatei: 1.")).toHaveCount(0);
  release();
  await expect(page.getByText("Folgen ohne Infodatei: 1.")).toBeVisible();
  await shot(page, "line");
  await page.getByRole("button", { name: "Ansehen: Infodateien für Jellyfin" }).click();
  await expect(panel.getByRole("checkbox")).toHaveCount(1);
  await expect(panel.getByRole("checkbox", { name: "Severance - S01E01.nfo" })).toBeChecked();
  await panel.getByRole("button", { name: "1 Infodatei schreiben" }).click();
  await expect(panel.getByText(/Geschrieben: 1\./)).toBeVisible();
  await expect(page.getByText(/Folgen ohne Infodatei/)).toHaveCount(0);
});

test("wer nur Plex hat, bekommt den Knopf nicht angeboten", async ({ page }) => {
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  setSettings(db, { libraryRefresh: [{ kind: "plex", url: "http://127.0.0.1:1", token: "t" }] });
  await login(page);
  await page.goto(`/library/${series}`);
  await expect(await menuItem(page, "Neu zuordnen")).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /Infodateien/ })).toHaveCount(0);
  setSettings(db, { libraryRefresh: [] });
});
