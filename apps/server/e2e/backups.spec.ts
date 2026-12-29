import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { insertOperation, openDatabase } from "@namarr/db";
import { expect, test } from "@playwright/test";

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
