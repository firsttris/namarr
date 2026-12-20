import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { expect, test } from "@playwright/test";

/**
 * Desktop mode (AppImage, `--desktop`) from the sources: its own process next to the e2e server,
 * with a home folder of its own, started hidden (no window: Playwright plays the window).
 */
const root = path.resolve("e2e/.tmp/desktop");
const home = path.join(root, "home");
const data = path.join(home, ".local/share/namarr");
const autostart = path.join(home, ".config/autostart/namarr.desktop");
type Instance = { pid: number; port: number };

let proc: ChildProcess;
let instance: Instance;

const start = (...args: string[]) =>
  spawn("bun", ["run", "server.ts", "--desktop", "--hidden", "--port", "8450", ...args], {
    env: { ...process.env, HOME: home, XDG_DATA_HOME: "", XDG_CONFIG_HOME: "", NAMARR_DEMO: "1", NAMARR_LOG_LEVEL: "warn", APPIMAGE: "" },
    stdio: "ignore",
  });
const exited = (p: ChildProcess) => new Promise<number | null>((r) => (p.exitCode !== null ? r(p.exitCode) : p.once("exit", r)));

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(path.join(home, "Videos"), { recursive: true });
  proc = start();
  await expect
    .poll(
      () =>
        fs.existsSync(path.join(data, "instance.json")) ? JSON.parse(fs.readFileSync(path.join(data, "instance.json"), "utf8")) : null,
      {
        timeout: 30_000,
      },
    )
    .not.toBeNull();
  instance = JSON.parse(fs.readFileSync(path.join(data, "instance.json"), "utf8"));
});

test.afterAll(async () => {
  if (proc.exitCode === null) proc.kill("SIGTERM");
});

test("Desktop: das Fenster öffnet namarr ohne Anmeldung", async ({ page }) => {
  expect(instance.pid).toBe(proc.pid);
  // 8450 is free here; taken, it would be the next free one
  expect(instance.port).toBe(8450);
  expect(fs.statSync(path.join(data, "instance.json")).mode & 0o777).toBe(0o600);
  expect(fs.statSync(data).mode & 0o777).toBe(0o700);

  const base = `http://127.0.0.1:${instance.port}`;
  await page.goto(`${base}/`);
  await expect(page).toHaveURL(`${base}/`);
  await expect(page.getByRole("link", { name: "Einstellungen" })).toBeVisible();
});

test("Desktop: fremde Seiten und fremde Hostnamen kommen nicht an die API", async ({ request }) => {
  const base = `http://127.0.0.1:${instance.port}`;
  expect((await request.get(`${base}/api/health`)).status()).toBe(200);
  expect((await request.post(`${base}/api/jobs`, { headers: { origin: "https://evil.example" }, data: {} })).status()).toBe(403);
  expect((await request.post(`${base}/api/jobs`, { headers: { "sec-fetch-site": "cross-site" }, data: {} })).status()).toBe(403);
  expect((await request.get(`${base}/api/health`, { headers: { host: `evil.example:${instance.port}` } })).status()).toBe(421);
  // A program without Origin gets through: the empty hook is refused for its content, not for its origin
  expect((await request.post(`${base}/api/jobs`, { data: {} })).status()).toBe(400);
});

test("Desktop: ein zweiter Start öffnet nur das Fenster des laufenden", async () => {
  const second = start();
  expect(await exited(second)).toBe(0);
  expect(JSON.parse(fs.readFileSync(path.join(data, "instance.json"), "utf8")).pid).toBe(proc.pid);
  expect(proc.exitCode).toBeNull();
});

test("Desktop: Ordnerauswahl beginnt im Home-Ordner, Autostart und Beenden unter Einstellungen", async ({ page }) => {
  const base = `http://127.0.0.1:${instance.port}`;
  await page.goto(`${base}/`);
  await page.getByRole("link", { name: "Einstellungen" }).click();
  // Choosing a folder starts at the user's home, not at /
  await page.getByRole("button", { name: "+ Ordner hinzufügen" }).click();
  await page.getByRole("button", { name: "Ordner wählen: Neuer Ordner" }).click();
  const picker = page.getByRole("dialog");
  await expect(picker.getByTitle(home, { exact: true })).toBeVisible();
  await expect(picker.getByRole("button", { name: "Videos" })).toBeVisible();
  await page.keyboard.press("Escape");

  const panel = page.getByTestId("desktop-settings");
  await expect(panel.getByRole("heading", { name: "Desktop" })).toBeVisible();
  await expect(panel.getByText(data)).toBeVisible();

  const box = panel.getByRole("checkbox", { name: "Bei der Anmeldung starten (ohne Fenster)" });
  await expect(box).not.toBeChecked();
  await box.check();
  // The checkbox shows the tick before the server has answered: wait for the file itself
  await expect.poll(() => (fs.existsSync(autostart) ? fs.readFileSync(autostart, "utf8") : "")).toContain("--desktop --hidden");
  await expect(box).toBeChecked();
  await box.uncheck();
  await expect.poll(() => fs.existsSync(autostart)).toBe(false);
  await expect(box).not.toBeChecked();

  await panel.getByRole("button", { name: "namarr beenden" }).click();
  await expect(panel.getByText("namarr ist beendet")).toBeVisible();
  expect(await exited(proc)).toBe(0);
  expect(fs.existsSync(path.join(data, "instance.json"))).toBe(false);
  expect(fs.existsSync(path.join(data, "namarr.lock"))).toBe(false);
});
