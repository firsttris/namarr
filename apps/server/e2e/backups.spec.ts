import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { insertOperation, openDatabase, setSettings } from "@namarr/db";
import { expect, test } from "@playwright/test";
import { menuLink } from "./filters";

const root = path.resolve("e2e/.tmp/review2-d");
const tv = path.join(root, "tv");
const base = "http://127.0.0.1:8456";
let proc: ChildProcess;
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(tv, { recursive: true });
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8456",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_LOG_LEVEL: "warn",
      NAMARR_USER: "review",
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

/** What a job leaves behind that replaced a file. */
function replaced(name: string) {
  const to = path.join(tv, name);
  fs.writeFileSync(to, "neu");
  fs.writeFileSync(`${to}.namarr-bak-1`, "alt");
  const st = fs.lstatSync(to);
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  insertOperation(db, {
    jobId: null,
    jobItemId: null,
    action: "move",
    fromPath: path.join(root, name),
    toPath: to,
    size: st.size,
    inode: st.ino,
    backupPath: `${to}.namarr-bak-1`,
    createdDirs: [],
    executedAt: new Date(),
  });
  db.$client.close();
  return `${to}.namarr-bak-1`;
}

test("„Papierkorb leeren“ löscht so viele, wie die Rückfrage nennt, nicht was inzwischen dazukam", async ({ page }) => {
  const shown = replaced("a.mkv");
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("review");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page).toHaveURL(`${base}/`);
  await page.goto("/library?tab=trash");
  await page.getByRole("button", { name: "Papierkorb leeren" }).click();
  await expect(page.getByRole("dialog")).toContainText("1 Eintrag, ");
  // A watch folder replaces another file while the question is open
  const later = replaced("b.mkv");
  await page.getByRole("dialog").getByRole("button", { name: "Endgültig löschen" }).click();
  await expect(page.getByText(/gelöscht, /)).toBeVisible();
  expect([fs.existsSync(shown), fs.existsSync(later)]).toEqual([false, true]);
});

test("„Papierkorb leeren“ löscht nur, was die Seite als löschbar gezählt hat, auch wenn inzwischen mehr frei wäre", async ({ page }) => {
  // The new file of this one is away while the page loads: namarr says it stays
  const protectedOne = replaced("c.mkv");
  const newFile = protectedOne.replace(/\.namarr-bak-1$/, "");
  fs.rmSync(newFile);
  const goes = replaced("d.mkv");
  // A subtitle somebody removed, and a time after which the trash empties itself
  const subtitle = path.join(tv, "e.de.srt");
  fs.writeFileSync(`${subtitle}.namarr-bak-3`, "1");
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  const st = fs.lstatSync(`${subtitle}.namarr-bak-3`);
  insertOperation(db, {
    jobId: null,
    jobItemId: null,
    action: "move",
    fromPath: subtitle,
    toPath: `${subtitle}.namarr-bak-3`,
    size: st.size,
    inode: st.ino,
    backupPath: null,
    createdDirs: [],
    executedAt: new Date(),
  });
  setSettings(db, { backupDays: 30 });
  db.$client.close();
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("review");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page).toHaveURL(`${base}/`);
  // An old link to the list of the backups
  await page.goto("/library?tab=check#backups");
  await expect(menuLink(page, "Papierkorb")).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("Doppelte und entfernte Untertitel leert namarr nicht von selbst.")).toBeVisible();
  await expect(page.getByRole("cell", { name: "Untertitel entfernt" })).toBeVisible();
  await page.getByRole("button", { name: "Papierkorb leeren" }).click();
  // It is back while the question is open
  fs.writeFileSync(newFile, "neu");
  await page.getByRole("dialog").getByRole("button", { name: "Endgültig löschen" }).click();
  await expect(page.getByText(/gelöscht, /)).toBeVisible();
  // The button that had the focus is gone or was disabled: it is on what came of it
  await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).toContain("gelöscht, ");
  expect([fs.existsSync(protectedOne), fs.existsSync(goes)]).toEqual([true, false]);
});
