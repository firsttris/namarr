import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import {
  addToInbox,
  createJob,
  insertItems,
  insertOperation,
  openDatabase,
  setSettings,
  updateJob,
  upsertQuasarrDownload,
} from "@namarr/db";
import { expect, type Page, test } from "@playwright/test";

const root = path.resolve("e2e/.tmp/job-states");
const base = "http://127.0.0.1:8488";
let proc: ChildProcess;
let quasarr: http.Server;
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

/** Finished jobs whose status column says something else than what became of them. */
const JOBS = [
  { status: "done", items: ["done", "done", "failed"], shown: "Fehlgeschlagen" },
  { status: "done", items: ["done", "needs_review", "needs_review"], shown: "Zu prüfen" },
  { status: "ready", items: ["needs_review"], shown: "Zu prüfen" },
  { status: "ready", items: ["ready"], shown: "Nicht ausgeführt" },
] as const;
const ids: number[] = [];

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  for (const dir of ["movies", "config", "else", "allowed"]) fs.mkdirSync(path.join(root, dir), { recursive: true });
  const loaded = { id: "lost", title: "Sturm.ueber.Kandar.1986.German-GRP", category: "movies", state: "completed" };
  quasarr = http
    .createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      const items = [
        { ...loaded, import_ready: true, output_path: path.join(root, "else") },
        { id: "loading", title: "Wolkenbruch.2021.German-GRP", category: "movies", state: "downloading", progress: { percent: 62 } },
      ];
      res.end(JSON.stringify({ items, missing_ids: [] }));
    })
    .listen(8489);

  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  setSettings(db, {
    folders: [{ path: path.join(root, "movies"), name: "movies", kind: "movies", default: true }],
    quasarr: { url: "http://127.0.0.1:8489", apiKey: "k" },
  } as never);
  const config = { mode: "media", action: "move", conflictPolicy: "skip" } as const;
  // Numbers of two digits, as after a few days
  db.$client.run("insert into sqlite_sequence (name, seq) values ('jobs', 40)");
  for (const j of JOBS) {
    const job = createJob(db, { kind: "watch", sourcePaths: [`/downloads/${j.shown}`], config });
    updateJob(db, job.id, { status: j.status });
    const items = insertItems(
      db,
      j.items.map((state, n) => ({ jobId: job.id, sourcePath: `/downloads/${job.id}/${n}.mkv`, targetPath: `/movies/${n}.mkv`, state })),
    );
    for (const item of items) if (item.state === "needs_review") addToInbox(db, item.id, "x");
    ids.push(job.id);
  }
  // Every kind of action the list can name
  for (const [n, action] of ["move", "copy", "rename", "download", "unpack", "tracks", "retime", "delete", "nfo", "nfo-renew"].entries())
    insertOperation(db, { jobId: ids[0]!, action, fromPath: `/a/${n}.mkv`, toPath: `/b/${n}.mkv`, size: 1, inode: n });
  for (const id of ["lost", "loading"])
    upsertQuasarrDownload(db, {
      id,
      releaseId: id,
      title: id === "lost" ? loaded.title : "Wolkenbruch",
      category: "movies",
      state: "queued",
    });
  db.$client.close();

  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8488",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_LOG_LEVEL: "warn",
      NAMARR_USER: "mediathek",
      NAMARR_PASSWORD: "e2e-geheim",
      NAMARR_DEMO: "1",
      NAMARR_ROOTS: path.join(root, "movies"),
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
  proc?.kill("SIGTERM");
  quasarr?.close();
});

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("Anmelden");
}

test("Ein Job heißt überall gleich: Liste, Jobseite, Übersicht", async ({ page }) => {
  await signIn(page);
  for (const [i, j] of JOBS.entries()) {
    await page.goto(`/history?view=jobs&q=%23${ids[i]}`);
    await expect(page.getByRole("region", { name: "Jobs" }).getByRole("link")).toContainText(j.shown);
    await page.goto(`/jobs/${ids[i]}`);
    await expect(page.getByText(`${j.shown} · Verschieben`)).toBeVisible();
  }
  await page.goto("/");
  const recent = page.getByRole("table", { name: "Letzte Jobs" });
  for (const [i, j] of JOBS.entries()) await expect(recent.getByRole("row").filter({ hasText: `#${ids[i]}` })).toContainText(j.shown);
});

for (const width of [360, 375, 390])
  test(`Aktionen bei ${width} px: Aktion, Jobnummer und Knopf liegen nicht übereinander`, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    await signIn(page);
    await page.goto("/history");
    const rows = page
      .getByRole("table", { name: "Aktionen" })
      .getByRole("row")
      .filter({ has: page.getByRole("link") });
    await expect(rows).toHaveCount(10);
    for (const row of await rows.all()) {
      const boxes = await row.evaluate((el) => {
        const [, action, , job, undo] = [...el.children] as HTMLElement[];
        const range = document.createRange();
        range.selectNodeContents(action!);
        return [range, job!.querySelector("a")!, undo!.querySelector("button")!].map((x) => {
          const { left, right, top, bottom } = x.getBoundingClientRect();
          return { left, right, top, bottom };
        });
      });
      const [action, job, undo] = boxes;
      expect(action!.right).toBeLessThanOrEqual(job!.left);
      expect(job!.right).toBeLessThanOrEqual(undo!.left);
    }
  });

test("Downloads: eine Spalte für den Zustand, nicht Übernommenes heißt so, der Balken ist zu sehen", async ({ page }) => {
  await signIn(page);
  await page.goto("/inbox?tab=downloads");
  const lost = page.getByRole("listitem", { name: /Sturm/ });
  await expect(lost).toContainText("Nicht übernommen");
  await expect(lost).not.toContainText("Geladen");
  const rows = page.getByRole("tabpanel").getByRole("listitem");
  const lefts = await rows.evaluateAll((all) => all.map((li) => li.children[1]!.getBoundingClientRect().left));
  expect(new Set(lefts).size).toBe(1);
  await page.setViewportSize({ width: 360, height: 780 });
  const bar = await page.getByRole("progressbar").boundingBox();
  expect(bar!.width).toBeGreaterThan(250);
});

test("Kalender: verlässt die Tastatur das Fenster, geht es zu; quer am Handy passt es auf den Schirm", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await signIn(page);
  await page.goto("/history?from=2026-12-01");
  const button = page.getByRole("button", { name: /Seit 01\.12\./ });
  const panel = page.getByRole("dialog", { name: "Zeitraum wählen" });
  await button.click();
  await panel.getByRole("button", { name: "Fertig" }).focus();
  await page.keyboard.press("Tab");
  await expect(panel).toHaveCount(0);

  await page.setViewportSize({ width: 740, height: 360 });
  await button.click();
  const box = await panel.boundingBox();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(360);
});

test("Filter zurücksetzen: der Fokus bleibt bei den Filtern", async ({ page }) => {
  await signIn(page);
  for (const url of ["/history?q=mkv", "/history?view=jobs&state=review"]) {
    await page.goto(url);
    await page.getByRole("button", { name: "Filter zurücksetzen" }).press("Enter");
    await expect(page.getByRole("button", { name: "Alle", exact: true })).toBeFocused();
  }
});
