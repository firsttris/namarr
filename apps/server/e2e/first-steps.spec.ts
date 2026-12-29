import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { expect, test } from "@playwright/test";
import { E2E_TOKEN } from "./auth";

/** A fresh installation without demo mode and folders: its own process next to the e2e server. */
const root = path.resolve("e2e/.tmp/first");
const base = "http://127.0.0.1:8452";
let proc: ChildProcess;
test.use({ storageState: { cookies: [], origins: [] } });

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  for (const d of ["media/tv", "media/movies", "downloads"]) fs.mkdirSync(path.join(root, d), { recursive: true });
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8452",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_LOG_LEVEL: "warn",
      NAMARR_TOKEN: E2E_TOKEN,
      NAMARR_DEMO: "",
      NAMARR_ROOTS: "",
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

test("Erster Start: Quelle, Mediathek und Download-Ordner in drei Schritten", async ({ page }) => {
  await page.goto(base);
  await page.getByLabel("Benutzername").fill("erste");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByLabel("Zugangs-Token (NAMARR_TOKEN)").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Konto anlegen" }).click();

  const steps = page.getByRole("region", { name: "In drei Schritten startklar" });
  const next = steps.getByRole("button", { name: "Speichern und weiter" });
  await expect(next).toBeDisabled();
  await steps.getByLabel("TMDB-API-Schlüssel").fill("ein-schluessel");
  await next.click();

  await steps.getByRole("textbox", { name: "Ordner für Serien" }).fill(path.join(root, "gibt-es-nicht"));
  await next.click();
  await expect(steps.getByRole("alert")).toBeVisible();
  await steps.getByRole("textbox", { name: "Ordner für Serien" }).fill(path.join(root, "media/tv"));
  await steps.getByRole("textbox", { name: "Ordner für Filme" }).fill(path.join(root, "media/movies"));
  await next.click();

  await steps.getByRole("textbox", { name: "Download-Ordner" }).fill(path.join(root, "downloads"));
  fs.writeFileSync(path.join(root, "downloads/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv"), "x");
  await next.click();
  await expect(page.getByRole("heading", { name: "Fertig eingerichtet" })).toBeVisible();
  // The file that is there already is the next step; without one it is the workbench
  await expect(page.getByText("1 Datei liegt schon in")).toBeVisible();
  await expect(page.getByRole("button", { name: "Vorschau erstellen" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Zum Umbenennen" })).toHaveCount(0);
  await page.getByRole("status").getByRole("button", { name: "Schließen" }).click();
  await expect(page.getByRole("link", { name: "Zum Umbenennen" })).toBeVisible();

  await page.goto(`${base}/settings?tab=folders`);
  await expect(page.getByText(`Serien landen in ${path.join(root, "media/tv")}`)).toBeVisible();
  await page.goto(`${base}/watch`);
  await expect(page.getByText("Immer prüfen")).toBeVisible();
  // Set up: the start page is the usual one again
  await page.goto(base);
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Fertig eingerichtet" })).toHaveCount(0);
});

test("Einstellungen: nur die Felder der gewählten Quelle, die anderen auf Wunsch", async ({ page }) => {
  await page.goto(`${base}/login`);
  await page.getByLabel("Benutzername").fill("erste");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto(`${base}/settings`);
  await expect(page.getByLabel("TMDB-API-Schlüssel")).toBeVisible();
  await expect(page.getByLabel("TheTVDB-API-Schlüssel")).toBeHidden();
  await page.getByLabel("Serien von").selectOption("tvdb");
  await expect(page.getByLabel("TheTVDB-API-Schlüssel")).toBeVisible();
  await expect(page.getByRole("button", { name: "Zugang zu TheTVDB testen" })).toBeDisabled();
  await page.getByText("Zugänge für andere Quellen").click();
  await expect(page.getByLabel(/AniDB/).first()).toBeVisible();
});
