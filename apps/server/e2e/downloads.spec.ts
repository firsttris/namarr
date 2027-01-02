import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { addToInbox, createJob, insertItems, openDatabase, setSettings, updateJob, upsertQuasarrDownload } from "@namarr/db";
import { expect, type Page, test } from "@playwright/test";

const root = path.resolve("e2e/.tmp/downloads");
const base = "http://127.0.0.1:8478";
let proc: ChildProcess;
let quasarr: http.Server;
/** Which searches the stand-in offers, as Quasarr does with Radarr and Sonarr connected. */
let available = { movies: true, tv: true };
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

const SEEDED = [
  { id: "captcha", title: "Kartograf.2016.German.1080p.BluRay-GRP", state: "awaiting_interaction", interaction: "http://127.0.0.1:8479/c" },
  { id: "broken", title: "Rabenfels.S01E04.German.1080p.WEB-GRP", state: "failed", error: "extract: Archiv ist beschädigt" },
  { id: "loading", title: "Wolkenbruch.2021.German.2160p.WEB-GRP", state: "downloading", percent: 62 },
  { id: "queued", title: "Stille.Post.S02E03.German.720p.WEB-GRP", state: "queued" },
  { id: "waits", title: "Nachtschicht.am.Kanal.1998.German.1080p-GRP", state: "completed" },
  { id: "renamed", title: "Sommer.im.Hafen.2008.German.1080p.BluRay-GRP", state: "completed" },
];

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(path.join(root, "movies"), { recursive: true });
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  quasarr = http
    .createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/v1") return res.end(JSON.stringify({ api_version: "1", server: { name: "Quasarr" } }));
      if (req.url === "/api/v1/categories") {
        const search = [
          { id: 2000, name: "Movies", search: { available: available.movies } },
          { id: 5000, name: "TV", search: { available: available.tv } },
        ];
        return res.end(JSON.stringify({ search }));
      }
      const items = SEEDED.map((d) => ({
        id: d.id,
        title: d.title,
        category: "movies",
        state: d.state,
        progress: d.percent ? { percent: d.percent } : null,
        interaction: d.interaction ? { url: d.interaction } : null,
        error: d.id === "broken" ? { code: "extract", message: "Archiv ist beschädigt" } : null,
      }));
      res.end(JSON.stringify({ items, missing_ids: [] }));
    })
    .listen(8479);

  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  setSettings(db, {
    folders: [{ path: path.join(root, "movies"), name: "movies", kind: "movies", default: true }],
    quasarr: { url: "http://127.0.0.1:8479", apiKey: "k" },
  } as never);
  const job = (name: string, state: "done" | "needs_review") => {
    const made = createJob(db, {
      kind: "quasarr",
      sourcePaths: [`/downloads/${name}`],
      config: { mode: "media", action: "move", conflictPolicy: "skip" },
    });
    updateJob(db, made.id, { status: state === "done" ? "done" : "ready" });
    const [item] = insertItems(db, [{ jobId: made.id, sourcePath: `/downloads/${name}/a.mkv`, targetPath: `/movies/${name}.mkv`, state }]);
    if (state === "needs_review") addToInbox(db, item!.id, "x");
    return made.id;
  };
  const jobs: Record<string, number> = { waits: job("waits", "needs_review"), renamed: job("renamed", "done") };
  for (const d of SEEDED)
    upsertQuasarrDownload(db, {
      id: d.id,
      releaseId: d.id,
      title: d.title,
      category: "movies",
      state: d.state,
      progressPercent: d.percent ?? null,
      interactionUrl: d.interaction ?? null,
      error: d.error ?? null,
      importedJobId: jobs[d.id] ?? null,
    });
  db.$client.close();

  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8478",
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

test("Downloads im Eingang: was dich braucht zuerst, fertige räumen, alte Links führen her", async ({ page }) => {
  await signIn(page);
  // 1 file to check, and a captcha and a failure: three things need the user
  await page.goto("/");
  await expect(page.getByText("1 zu prüfen · 2 Downloads")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Hauptnavigation" }).getByRole("link", { name: /Eingang/ })).toContainText("3");
  await expect(page.getByText("1 Datei wartet auf deine Freigabe")).toBeVisible();
  // A Quasarr job is a download here as in the list of jobs
  const recent = page.getByRole("table", { name: "Letzte Jobs" });
  await expect(recent.getByRole("cell", { name: /^Download/ })).toHaveCount(2);

  await page.goto("/library?tab=downloads");
  await expect(page).toHaveURL(/\/inbox\?tab=downloads/);
  await expect(page.getByRole("tab", { name: "Downloads 2" })).toHaveAttribute("aria-selected", "true");
  const rows = page.getByRole("tabpanel").getByRole("listitem");
  await expect(rows).toHaveCount(6);
  await expect(rows.nth(0)).toContainText(/Wartet auf ein Captcha|Fehlgeschlagen/);
  await expect(rows.nth(1)).toContainText(/Wartet auf ein Captcha|Fehlgeschlagen/);
  await expect(rows.nth(2)).toContainText("Lädt");
  await expect(rows.nth(2)).toContainText("62");
  await expect(rows.nth(3)).toContainText("In der Warteschlange");
  await expect(page.getByRole("listitem", { name: /Rabenfels/ })).toContainText("Archiv ist beschädigt");
  await expect(page.getByRole("listitem", { name: /Nachtschicht/ })).toContainText("wartet unter „Zu prüfen“");
  await expect(page.getByRole("listitem", { name: /Sommer/ })).toContainText("umbenannt");
  await expect(page.getByText("Quasarr lädt trotzdem weiter")).toHaveCount(2);

  await page.getByRole("button", { name: "1 fertigen entfernen" }).click();
  await expect(rows).toHaveCount(5);
  await expect(page.getByRole("listitem", { name: /Nachtschicht/ })).toBeVisible();

  await page.getByRole("tab", { name: "Zu prüfen 1" }).click();
  await expect(page).not.toHaveURL(/tab=/);
  await expect(page.getByRole("button", { name: "Freigeben" })).toBeVisible();

  // The library has no such tab any more
  await page.goto("/library");
  await expect(page.getByRole("tab", { name: "Downloads" })).toHaveCount(0);
});

test("Alle Jobs: von der Übersicht in die Liste, zum Job und zurück mit den Filtern", async ({ page }) => {
  await signIn(page);
  await page.goto("/");
  await page.getByRole("link", { name: "Alle Jobs" }).click();
  await expect(page).toHaveURL(/view=jobs/);
  await page.getByRole("button", { name: "Zu prüfen 1" }).click();
  await expect(page.getByText("1 Job", { exact: true })).toBeVisible();
  await page.getByRole("region", { name: "Jobs" }).getByRole("link").click();
  await expect(page.getByRole("navigation", { name: "Hauptnavigation" }).getByRole("link", { name: "Verlauf" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.getByRole("navigation", { name: "Filter" }).getByRole("link", { name: /^Alle/ }).click();
  await page.getByRole("link", { name: "Alle Jobs" }).click();
  await expect(page).toHaveURL(/view=jobs&state=review/);
  await expect(page.getByText("1 Job", { exact: true })).toBeVisible();
});

test("Einstellungen: Die Verbindungsprüfung sagt, wenn Quasarr ohne Radarr oder Sonarr nicht suchen kann", async ({ page }) => {
  await signIn(page);
  await page.goto("/settings?tab=quasarr");
  const check = page.getByRole("button", { name: "Verbindung prüfen" });
  const answer = page.getByRole("tabpanel").getByRole("status");
  const noFilms = "Filme kann Quasarr noch nicht suchen: Verbinde dort Radarr.";
  const noSeries = "Serien kann Quasarr noch nicht suchen: Verbinde dort Sonarr.";

  available = { movies: false, tv: true };
  await check.click();
  await expect(answer).toContainText("Verbunden mit Quasarr");
  await expect(answer).toContainText(noFilms);
  await expect(answer).not.toContainText(noSeries);

  available = { movies: true, tv: false };
  await check.click();
  await expect(answer).toContainText(noSeries);
  await expect(answer).not.toContainText(noFilms);

  available = { movies: true, tv: true };
  await check.click();
  await expect(answer).toHaveText("Verbunden mit Quasarr (DDL API 1).");
});
