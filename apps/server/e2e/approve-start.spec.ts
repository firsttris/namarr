import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { expect, test } from "@playwright/test";
import { E2E_TOKEN } from "./auth";

const root = path.resolve("e2e/.tmp/review-c");
const media = path.join(root, "media");
const dl = path.join(root, "dl");
const base = "http://127.0.0.1:8454";
let proc: ChildProcess;
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  for (const d of [media, dl]) fs.mkdirSync(d, { recursive: true });
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8454",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_LOG_LEVEL: "warn",
      NAMARR_USER: "review",
      NAMARR_PASSWORD: "e2e-geheim",
      NAMARR_TOKEN: E2E_TOKEN,
      NAMARR_DEMO: "1",
      NAMARR_ROOTS: dl,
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
test.beforeEach(async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("review");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(
    page
      .getByRole("button", { name: /Suchen|Neuer|Ausblenden/ })
      .or(page.getByText("Heute umbenannt"))
      .first(),
  ).toBeVisible();
});

test("Erster Start: ein Ordner für Serien und Filme gilt für beides", async ({ page }) => {
  await page.goto("/");
  const steps = page.getByRole("region", { name: "In drei Schritten startklar" });
  await steps.getByRole("textbox", { name: "Ordner für Serien" }).fill(media);
  await steps.getByRole("textbox", { name: "Ordner für Filme" }).fill(media);
  await steps.getByRole("button", { name: "Speichern und weiter" }).click();
  await expect(steps.getByRole("textbox", { name: "Download-Ordner" })).toBeVisible();
  await page.goto("/settings?tab=folders");
  await expect(page.getByText(`Filme landen in ${media}`)).toBeVisible();
  await expect(page.getByText(`Serien landen in ${media}`)).toBeVisible();
});

test("Umbenennen: scheitert die Freigabe, steht der Grund da", async ({ page }) => {
  for (const n of [1, 2]) fs.writeFileSync(path.join(dl, `Dark.S02E0${n}.mkv`), `${n}`);
  const res = await fetch(`${base}/api/jobs`, {
    method: "POST",
    headers: { authorization: `Bearer ${E2E_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ path: dl, target: dl, review: true }),
  });
  expect(res.status).toBe(202);
  const body = (await res.json()) as { jobId?: number; id?: number };
  await page.goto(`/rename?job=${body.jobId ?? body.id}`);
  const approve = page.getByRole("button", { name: /freigeben/i }).first();
  await expect(approve).toBeEnabled();
  await page.waitForLoadState("networkidle");
  // From here on every change is refused, as when another tab started the job
  await page.route("**/_serverFn/**", (r) => (r.request().method() === "POST" ? r.abort() : r.continue()));
  await approve.click();
  await expect(page.getByRole("alert")).toBeVisible({ timeout: 5000 });
});
