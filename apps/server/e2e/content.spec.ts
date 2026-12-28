import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  createJob,
  insertItems,
  insertOperation,
  openDatabase,
  syncLibraryEpisodes,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { expect, test } from "@playwright/test";

const root = path.resolve("e2e/.tmp/content");
const base = "http://127.0.0.1:8479";
const season = path.join(root, "tv/Dark (2017)/Season 01");
const file = (e: number) => path.join(season, `Dark (2017) S01E0${e}.mkv`);
let proc: ChildProcess, id: number;
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(season, { recursive: true });
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  id = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: "70523",
    kind: "series",
    title: "Dark",
    year: 2017,
    rootFolder: path.join(root, "tv"),
  }).id;
  const episodes = ["Geheimnisse", "Lügen"].map((title, i) => ({ season: 1, episode: i + 1, title, airDate: "2017-12-01" }));
  syncLibraryEpisodes(db, id, episodes);
  // namarr once gave two clearly named files each other's names
  for (const [is, named] of [
    [1, 2],
    [2, 1],
  ] as const) {
    fs.writeFileSync(file(named), `episode ${is}`);
    const { size, ino } = fs.statSync(file(named));
    const from = path.join(root, "dl", `Dark.S01E0${is}.German.1080p.WEB-GRP.mkv`);
    const job = createJob(db, { sourcePaths: [path.dirname(from)], config: { mode: "media", action: "move", conflictPolicy: "skip" } });
    const [item] = insertItems(db, [{ jobId: job.id, sourcePath: from, state: "done", targetPath: file(named) }]);
    insertOperation(db, { jobId: job.id, jobItemId: item!.id, action: "move", fromPath: from, toPath: file(named), size, inode: ino });
    upsertLibraryFile(db, { titleId: id, path: file(named), size, season: 1, episode: named });
  }
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8479",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_USER: "mediathek",
      NAMARR_PASSWORD: "e2e-geheim",
      NAMARR_DEMO: "1",
      NAMARR_ROOTS: path.join(root, "tv"),
      NAMARR_LOG_LEVEL: "warn",
    },
    stdio: "inherit",
  });
  const healthy = () =>
    fetch(`${base}/api/health`).then(
      (r) => r.ok,
      () => false,
    );
  await expect.poll(healthy, { timeout: 30_000 }).toBe(true);
});
test.afterAll(() => {
  proc.kill("SIGTERM");
});

test("Inhalt prüfen: zwei vertauschte Folgen über die Vorschau zurücktauschen", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto(`/library/${id}`);
  await page.getByRole("button", { name: "Inhalt prüfen: Staffel 1" }).click();
  const check = page.getByRole("region", { name: /Inhaltsprüfung/ });
  await expect(check.getByText("2 Dateien sind wahrscheinlich etwas anderes.")).toBeVisible();
  await expect(check.getByRole("checkbox", { name: "Staffel 1: E01 und E02 sind vertauscht" })).toBeChecked();
  await expect(check.getByRole("checkbox")).toHaveCount(1);
  await check.getByRole("button", { name: "Vorschau für 2 Dateien" }).click();
  await expect(page).toHaveURL(/\/rename\?job=\d+/);
  // Only once the preview is there: it brings the action of the job with it
  await expect(page.getByRole("button", { name: "2 Dateien testen" })).toBeVisible();
  await page.getByLabel("Aktion").selectOption("move");
  await page.getByRole("button", { name: "2 Dateien verschieben" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "2 Dateien verschieben" }).click();
  const content = () =>
    fs
      .readdirSync(season)
      .sort()
      .map((n) => fs.readFileSync(path.join(season, n), "utf8"));
  await expect.poll(content).toEqual(["episode 1", "episode 2"]);
});
