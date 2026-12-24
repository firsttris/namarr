import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { devices, expect, type Page, test } from "@playwright/test";
import { E2E_TOKEN } from "./auth";

const { defaultBrowserType: _, ...iphone } = devices["iPhone 14"];
/** Its own process: the files that stay in the inbox would change what the other specs see. */
const base = "http://127.0.0.1:8455";
let proc: ChildProcess;
test.use({ ...iphone, locale: "de-DE", baseURL: base, storageState: { cookies: [], origins: [] } });
test.describe.configure({ mode: "serial" });
const data = path.resolve("e2e/.tmp/inbox");

test.beforeAll(async ({ playwright }) => {
  fs.rmSync(data, { recursive: true, force: true });
  const dir = path.join(data, "media/downloads");
  fs.mkdirSync(dir, { recursive: true });
  const names = ["Sevrnc.S02E01", "Sevrnc.S02E02", "Severance.S02E04", "Severance.S02E05", "Severance.S02E06", "Dark.S01E01"];
  for (const n of names) fs.writeFileSync(path.join(dir, `${n}.German.DL.1080p.WEB.h264-GRP.mkv`), n);
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8455",
      NAMARR_CONFIG_DIR: path.join(data, "config"),
      NAMARR_LOG_LEVEL: "warn",
      NAMARR_USER: "eingang",
      NAMARR_PASSWORD: "e2e-geheim",
      NAMARR_TOKEN: E2E_TOKEN,
      NAMARR_DEMO: "1",
      NAMARR_ROOTS: path.join(data, "media"),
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
  const request = await playwright.request.newContext({ baseURL: base });
  const res = await request.post("/api/jobs", {
    data: { path: dir, target: path.join(data, "media/library"), review: true },
    headers: { authorization: `Bearer ${E2E_TOKEN}` },
  });
  expect(res.status()).toBe(202);
});

test.afterAll(() => {
  proc.kill("SIGTERM");
});

async function open(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("eingang");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto("/inbox");
  await expect(page.getByRole("region", { name: "Severance (2022)" })).toBeVisible({ timeout: 15_000 });
  await page.waitForLoadState("networkidle").catch(() => {});
}
const dark = (page: Page) => page.getByRole("button", { name: /^Dark.* ignorieren$/ });

test("Eingang: auf 320 bis 1024 px bleiben alle Knöpfe in der Liste", async ({ page }) => {
  await open(page);
  while (await page.getByRole("button", { name: "Dateien anzeigen" }).count())
    await page.getByRole("button", { name: "Dateien anzeigen" }).first().click();
  await expect(page.getByRole("button", { name: /^Severance.S02E06.* ignorieren$/ })).toBeVisible();
  for (const width of [320, 360, 390, 640, 700, 768, 1024]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForTimeout(200);
    const outside = await page.evaluate(() => {
      const right = document.querySelector("main section")!.parentElement!.getBoundingClientRect().right;
      return [...document.querySelectorAll("main section button, main section a")].filter(
        (b) => b.getBoundingClientRect().right > right - 1,
      ).length;
    });
    expect({ width, outside }).toEqual({ width, outside: 0 });
  }
});

test("Eingang: nach Rückgängig bleibt der Fokus auf der Seite", async ({ page }) => {
  await open(page);
  await dark(page).focus();
  await page.keyboard.press("Enter");
  const undo = page.getByRole("button", { name: "Rückgängig" });
  await expect(undo).toBeInViewport();
  await undo.focus();
  await page.keyboard.press("Enter");
  await expect(dark(page)).toBeEnabled();
  await expect(undo).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
});

test("Eingang: ein Fehler ist zu sehen, auch wenn unten in der Liste geklickt wurde", async ({ page }) => {
  await open(page);
  await page.setViewportSize({ width: 390, height: 500 });
  await page.route(/_serverFn/, (r) => (r.request().method() === "POST" ? r.abort() : r.continue()));
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await dark(page).click();
  const alert = page.locator("main").getByRole("alert").first();
  await expect(alert).toBeVisible();
  await expect(alert).toBeInViewport();
});
