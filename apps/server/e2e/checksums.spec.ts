import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { expect, test } from "@playwright/test";
import { menuItem } from "./menu";

/** Its own process and library: the check reads every file of it. */
const root = path.resolve("e2e/.tmp/checksums");
const movies = path.join(root, "movies");
const file = path.join(movies, "Dune.2021.German.1080p.WEB.mkv");
const base = "http://127.0.0.1:8481";
let proc: ChildProcess;
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(movies, { recursive: true });
  fs.writeFileSync(file, "dune ".repeat(1000));
  fs.utimesSync(file, 1_600_000_000, 1_600_000_000);
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8481",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_LOG_LEVEL: "error",
      NAMARR_USER: "pruefung",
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
});

test("Dateiprüfung: einschalten, ein gekipptes Bit bemerken, übernehmen", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("pruefung");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/settings?tab=folders");
  await page.getByLabel("Typ").first().selectOption("movies");
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Gespeichert")).toBeVisible();

  // Off until somebody turns it on
  await page.getByRole("tab", { name: "Dateiprüfung" }).click();
  const enable = page.getByRole("checkbox", { name: "Jede Nacht einen Teil der Bibliothek lesen" });
  await expect(enable).not.toBeChecked();
  await enable.check();
  // A window that is surely closed: this spec checks by hand
  const hour = new Date().getHours();
  const time = (h: number) => `${String(h % 24).padStart(2, "0")}:00`;
  await page.getByLabel("Ab", { exact: true }).fill(time(hour + 12));
  await page.getByLabel("Bis", { exact: true }).fill(time(hour + 13));
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Gespeichert")).toBeVisible();

  await page.goto("/library?tab=check");
  await page.getByRole("button", { name: "movies aktualisieren" }).click();
  await expect(page.getByRole("status").filter({ hasText: /aktuell/ })).toBeVisible();
  await page.goto("/library?tab=overview");
  await page.getByRole("link", { name: /Dune/ }).first().click();
  // By keyboard: the focus stays on the button
  const more = page.getByRole("button", { name: "Mehr", exact: true });
  await more.focus();
  await page.keyboard.press("Enter");
  const check = page.getByRole("menuitem", { name: "Auf Schäden prüfen" });
  await expect(page.getByRole("menuitem").first()).toBeFocused();
  await check.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText(/Prüfsumme gemerkt am/)).toBeVisible();
  await expect(more).toBeFocused();

  // Bit rot: one byte, same size and time
  const handle = fs.openSync(file, "r+");
  fs.writeSync(handle, "D", 0);
  fs.closeSync(handle);
  fs.utimesSync(file, 1_600_000_000, 1_600_000_000);
  await (await menuItem(page, "Auf Schäden prüfen")).click();
  await expect(page.getByText(/Vermutlich beschädigt/)).toBeVisible();

  await page.goto("/library?tab=overview&health=damaged");
  await expect(page.getByRole("link", { name: /Dune/ })).toBeVisible();
  await page.getByRole("link", { name: /Dune/ }).first().click();
  await page.getByRole("button", { name: /^Ist in Ordnung/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Ist in Ordnung" }).click();
  await expect(page.getByText(/Vermutlich beschädigt/)).toHaveCount(0);
  await expect(page.getByText(/Prüfsumme gemerkt am/)).toBeVisible();
  // Nothing was repaired or moved
  expect(fs.readdirSync(movies)).toEqual([path.basename(file)]);
  expect(fs.readFileSync(file, "utf8").startsWith("Dune ")).toBe(true);
});
