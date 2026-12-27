import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { expect, test } from "@playwright/test";

/** Its own process: another library folder in the shared one would change what the other specs see. */
const root = path.resolve("e2e/.tmp/library");
const tv = path.join(root, "tv");
const base = "http://127.0.0.1:8453";
let proc: ChildProcess;
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(tv, { recursive: true });
  for (const f of ["Dark.S01E01.German.720p.WEB.mkv", "Dark.S01E01.German.1080p.WEB.mkv", "Dark.S01E03.German.1080p.WEB.mkv"])
    fs.writeFileSync(path.join(tv, f), f);
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8453",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_LOG_LEVEL: "warn",
      NAMARR_USER: "mediathek",
      NAMARR_PASSWORD: "e2e-geheim",
      NAMARR_DEMO: "1",
      NAMARR_ROOTS: tv,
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

test("Mediathek: Ordner prüfen, Ergebnis ansehen, zur Werkbank wechseln", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/settings?tab=folders");
  await page.getByLabel("Typ").selectOption("series");
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText(`Serien landen in ${tv}`)).toBeVisible();
  await expect(page.getByText("Gespeichert")).toBeVisible();

  await page.goto("/library");
  const panel = page.getByRole("region", { name: "tv" });
  await panel.getByRole("button", { name: "tv prüfen" }).click();
  await expect(panel.getByText("Mehrfach vorhanden")).toBeVisible();
  await panel.getByText("Mehrfach vorhanden").click();
  await expect(panel.getByText("Dark (2017) · S01E01")).toBeVisible();
  await panel.getByText("Serien mit fehlenden Folgen").click();
  await expect(panel.getByText("Staffel 1: Folge 2, 4–6")).toBeVisible();
  await panel.getByText("Abweichende Namen").click();
  await panel.getByRole("link", { name: "In der Werkbank ansehen" }).click();
  await expect(page).toHaveURL(/\/rename\?job=\d+/);
  await expect(page.getByRole("grid")).toBeVisible();

  await page.goto("/library?tab=overview");
  await page.getByRole("link", { name: /Dark/ }).click();
  await expect(page).toHaveURL(/\/library\/\d+/);
  await expect(page.getByRole("heading", { name: "Dark" })).toBeVisible();
  await expect(page.getByText("Dark.S01E01.German.720p.WEB.mkv")).toBeVisible();
  await expect(page.getByText("Dark.S01E01.German.1080p.WEB.mkv")).toBeVisible();
  expect(fs.readdirSync(tv)).toHaveLength(3);
});
