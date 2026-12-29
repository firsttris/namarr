import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { type Browser, expect, type Page, type Response, test } from "@playwright/test";
import { E2E_TOKEN } from "./auth";

/** A server of its own: many jobs and an inbox that no other spec has to count around. */
const root = path.resolve("e2e/.tmp/ui");
const data = path.join(root, "data");
const base = "http://127.0.0.1:8456";
const state = path.join(root, "auth.json");
let proc: ChildProcess;
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

function files(dir: string, names: string[]) {
  fs.mkdirSync(path.join(data, dir), { recursive: true });
  for (const n of names) fs.writeFileSync(path.join(data, dir, n), n);
}
const episodes = (show: string, n: number) =>
  Array.from({ length: n }, (_, i) => `${show}.S02E${String(i + 1).padStart(2, "0")}.German.DL.1080p.WEB.h264-GRP.mkv`);

async function signIn(browser: Browser) {
  const context = await browser.newContext({ baseURL: base, locale: "de-DE", storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("ui");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await context.storageState({ path: state });
  await context.close();
}

test.beforeAll(async ({ browser }) => {
  fs.rmSync(root, { recursive: true, force: true });
  for (const d of ["nest/alpha/one", "nest/beta", "lib"]) fs.mkdirSync(path.join(data, d), { recursive: true });
  files("photos", ["IMG_0001.JPG", "IMG_0002.JPG", "IMG_0003.JPG"]);
  files(
    "many",
    Array.from({ length: 300 }, (_, i) => `scan_${String(i + 1).padStart(4, "0")}.pdf`),
  );
  files("show", [...episodes("Severance", 3), "severance.204-205.720p.mkv", "video_2024_final_v2.mp4"]);
  files("inbox", ["zzz_unknown_clip.mkv"]);
  files("waiting", episodes("Severance", 4));
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8456",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_LOG_LEVEL: "warn",
      NAMARR_USER: "ui",
      NAMARR_PASSWORD: "e2e-geheim",
      NAMARR_TOKEN: E2E_TOKEN,
      NAMARR_DEMO: "1",
      NAMARR_ROOTS: data,
    },
    stdio: "ignore",
  });
  const up = () =>
    fetch(`${base}/api/health`).then(
      (r) => r.ok,
      () => false,
    );
  await expect.poll(up, { timeout: 30_000 }).toBe(true);
  await signIn(browser);
});
test.afterAll(() => {
  proc.kill("SIGTERM");
});
test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(fs.readFileSync(state, "utf8")).cookies);
});

const grid = (page: Page) => page.getByRole("grid");
const jobOf = (page: Page) => Number(/job=(\d+)/.exec(page.url())![1]);

/** Keeps the page's event stream at hand, to send events through it. */
const capture = (page: Page) =>
  page.addInitScript(() => {
    const Original = window.EventSource;
    window.EventSource = class extends Original {
      constructor(url: string | URL) {
        super(url);
        (window as unknown as { stream: EventSource }).stream = this;
      }
    };
  });

/** A new preview of `dir`, opened in the workbench. */
async function preview(page: Page, dir: string, mode: "rules" | "media") {
  await page.goto(`/rename?mode=${mode}&path=${encodeURIComponent(path.join(data, dir))}`);
  await page.getByRole("button", { name: "Neue Namen ansehen" }).click();
  await expect(page).toHaveURL(/job=\d+/);
  await expect(grid(page).getByRole("row").nth(1)).toBeVisible();
}
/** Takes a built-in rule in the fold-out "Regel". */
async function chooseRule(page: Page, name = "Durchnummerieren") {
  const field = page.getByRole("button", { name: /^Regel / });
  if ((await field.getAttribute("aria-expanded")) === "false") await field.click();
  await page
    .getByRole("list", { name: "Regeln" })
    .getByRole("button", { name: new RegExp(`^${name}`) })
    .first()
    .click();
}

test("Ordner-Browser: ein Doppelklick öffnet den angeklickten Ordner und wählt keinen darunter", async ({ page }) => {
  await page.goto(`/rename?mode=rules&path=${encodeURIComponent(path.join(data, "nest"))}`);
  const box = (await page.getByRole("button", { name: "alpha öffnen" }).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.click(x, y);
  // At a person's pace: by the second click the list below shows the folder's own folders
  await expect(page.getByRole("checkbox", { name: "one", exact: true })).toBeVisible();
  await page.mouse.move(x, y);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await expect(page.locator("[aria-current=location]")).toHaveText(path.join(data, "nest/alpha"));
  await expect(page.getByRole("checkbox", { name: "one", exact: true })).toBeVisible();
  expect(page.url()).not.toContain("job=");
});

test("Vorschau: Leertaste und Eingabe gelten dem Element mit dem Fokus, nicht der gewählten Zeile", async ({ page }) => {
  await preview(page, "photos", "rules");
  const box = (n: number) => grid(page).getByRole("checkbox", { name: `IMG_000${n}.JPG` });
  await grid(page).getByText("IMG_0001.JPG").first().click();
  await box(3).focus();
  await page.keyboard.press("Space");
  await expect(box(3)).not.toBeChecked();
  await expect(box(1)).toBeChecked();

  await preview(page, "show", "media");
  await grid(page).getByRole("button", { name: "severance.204-205.720p.mkv freigeben" }).focus();
  await page.keyboard.press("Enter");
  await expect(grid(page).getByText(/% prüfen/)).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("Regel-Modus: wird etwas ersetzt, nennt die Rückfrage, dass die Dateien an ihrem Ort bleiben", async ({ page }) => {
  files("ask", ["a.txt", "01 - a.txt"]);
  await preview(page, "ask/a.txt", "rules");
  await chooseRule(page);
  await expect(grid(page).getByText("01 - a.txt")).toBeVisible();
  await page.getByLabel("Konflikte").selectOption("overwrite");
  await page.getByRole("button", { name: "1 Datei umbenennen" }).click();
  await expect(page.getByRole("dialog").getByText("Ziel: Am Ort (neben der Quelle)")).toBeVisible();
});

test("Regel-Modus: die Vorschau einer Regel geht vom alten Namen aus", async ({ page }) => {
  await preview(page, "photos", "rules");
  await chooseRule(page);
  await expect(grid(page).getByText("01 - IMG_0001.JPG")).toBeVisible();
  await expect(page.getByText("→ 01 - IMG_0001.JPG", { exact: true })).toBeVisible();
});

test("Regeln danach (Überwachter Ordner): der Job öffnet sich und wendet die Regel nach dem Format an", async ({ page }) => {
  files("both", ["Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv"]);
  await page.goto("/formats/rule");
  await page.getByLabel("Was soll passieren?").selectOption("numbering");
  await page.getByLabel("Name der Regel").fill("Nummeriert");
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByRole("button", { name: /^Nummeriert eigene/ })).toBeVisible();

  await page.goto("/watch");
  await page.getByRole("button", { name: "Ordner überwachen" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Danach");
  await page.getByRole("textbox", { name: "Überwachter Ordner" }).fill(path.join(data, "both"));
  await page.getByLabel("Regeln danach").selectOption({ label: "Nummeriert" });
  await page.getByRole("button", { name: "Speichern" }).click();
  const note = page.getByRole("status").filter({ hasText: "1 Datei liegt schon" });
  await note.getByRole("button", { name: "Vorschau erstellen" }).click();
  await expect(grid(page).getByText("01 - Severance (2022) - S02E01", { exact: false })).toBeVisible();
  await expect(page.getByText("Danach wirken die Regeln, die der Job mitbringt.", { exact: false })).toBeVisible();
  // A change of the format keeps the rule after it
  await page.getByRole("button", { name: /^Format / }).click();
  await page.getByRole("textbox", { name: "Namensschema" }).fill("{n}/{s00e00}");
  await expect(grid(page).getByText("01 - S02E01.mkv", { exact: false })).toBeVisible();
});

test("Ausführen ist gesperrt, solange die Vorschau nicht zu den Regeln passt", async ({ page }) => {
  await preview(page, "photos", "rules");
  await page.getByLabel("Aktion").selectOption("rename");
  await chooseRule(page);
  await expect(page.getByRole("button", { name: /Dateien? umbenennen$/ })).toBeDisabled({ timeout: 300 });
  const run = page.getByRole("button", { name: "3 Dateien umbenennen" });
  await expect(run).toBeEnabled();
  // A broken expression cannot get to the files: neither saved nor used once
  // The fold-out is still open from choosing the rule
  await page.getByRole("button", { name: "+ Eigene Regel" }).click();
  await page.getByLabel("Mit Suchmuster (Regex)").check();
  await page.getByLabel("Suche", { exact: true }).fill("(");
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByLabel("Name der Regel").fill("Kaputt");
  await expect(page.getByRole("button", { name: "Speichern und benutzen" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Nur dieses Mal benutzen" })).toBeDisabled();
  await page.getByRole("button", { name: "Abbrechen" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Verlassen" }).click();
  // Back with the rule from before
  await expect(grid(page).getByText("01 - IMG_0001.JPG")).toBeVisible();
  await expect(run).toBeEnabled();
});

test("Neu zuordnen fragt, bevor von Hand gewählte Treffer verloren gehen", async ({ page }) => {
  await preview(page, "show", "media");
  const search = page.getByRole("button", { name: "Selbst suchen" });
  // While the source is still being asked, every file is without a match
  await expect(search).toHaveCount(1);
  await search.click();
  const card = page.getByRole("region", { name: /ist das\?/ });
  await card.getByLabel("Art").selectOption("movie");
  await card.getByLabel("Suchbegriff").fill("Matrix");
  await card.getByRole("button", { name: /The Matrix/ }).click();
  await expect(grid(page).getByText("The Matrix (1999)/").first()).toBeVisible();
  const before = page.url();
  await page.getByRole("button", { name: /^Abgleich / }).click();
  await page.getByRole("button", { name: "Neu zuordnen" }).click();
  const dialog = page.getByRole("dialog", { name: "Neu zuordnen?" });
  await expect(dialog.getByText(/1 Datei/)).toBeVisible();
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  expect(page.url()).toBe(before);
  await page.getByRole("button", { name: "Neu zuordnen" }).click();
  await dialog.getByRole("button", { name: "Neu zuordnen" }).click();
  await expect(page).not.toHaveURL(before);
});

test("Ziel-Auswahl: ein langer Ordner bleibt in einer Zeile", async ({ page }) => {
  await preview(page, "photos", "rules");
  const target = page.getByLabel("Ziel", { exact: true });
  await target.selectOption(data);
  await expect(target).toHaveValue(data);
  const box = await target.evaluate((el) => ({ content: el.scrollHeight, height: el.clientHeight }));
  expect(box.content).toBeLessThanOrEqual(box.height);
});

test("Link auf eine Datei: sie ist in einem großen Job gewählt und zu sehen", async ({ page }) => {
  await preview(page, "many", "rules");
  await grid(page).focus();
  await page.keyboard.press("End");
  const last = await grid(page).getAttribute("aria-activedescendant");
  // An answer to the page being left has no body any more
  const body = (r: Response) => r.text().catch(() => "");
  const list = page.waitForResponse(async (r) => r.url().includes("/_serverFn/") && (await body(r)).includes("scan_0300"));
  await page.goto(`/rename?job=${jobOf(page)}&item=${last!.replace("row-", "")}`);
  expect((await (await list).allHeaders())["content-encoding"]).toBe("gzip");
  await expect(page.locator(`#${last}`)).toBeInViewport();
});

test("Formate: ein ungespeicherter Entwurf geht nicht ohne Rückfrage verloren", async ({ page }) => {
  await page.goto("/formats?kind=movie&id=plex");
  await expect(page.getByRole("form", { name: "Plex" })).toBeVisible();
  const movies = page.getByRole("group", { name: "Filme" });
  await movies.getByRole("button", { name: "+ Neu" }).click();
  // The format opened last is one click away again
  await movies.getByRole("link", { name: "Plex" }).click();
  await expect(page.getByRole("form", { name: "Plex" })).toBeVisible();

  await movies.getByRole("button", { name: "+ Neu" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Meins");
  await movies.getByRole("link", { name: "Emby" }).click();
  const dialog = page.getByRole("dialog", { name: "Ungespeicherte Änderungen verwerfen?" });
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Meins");
  await page.getByRole("link", { name: "Verlauf" }).first().click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Verwerfen und verlassen" }).click();
  await expect(page).toHaveURL(/\/history/);
});

test("Verlauf: das Suchfeld folgt der Adresse", async ({ page }) => {
  await page.goto("/history");
  const field = page.getByRole("searchbox", { name: "Operationen durchsuchen" });
  await field.fill("matrix");
  await field.press("Enter");
  await expect(page).toHaveURL(/q=matrix/);
  await page.goBack();
  await expect(field).toHaveValue("");
});

test("Verlauf: Zurück leert das Suchfeld auch, während die Suche noch läuft", async ({ page }) => {
  await page.goto("/history");
  await page.waitForLoadState("networkidle");
  await page.route(/_serverFn.*matrix/, async (r) => {
    await new Promise((done) => setTimeout(done, 1500));
    await r.continue().catch(() => {});
  });
  const field = page.getByRole("searchbox", { name: "Operationen durchsuchen" });
  await field.fill("matrix");
  await field.press("Enter");
  await expect(page).toHaveURL(/q=matrix/);
  await page.goBack();
  await expect(page).not.toHaveURL(/q=matrix/);
  await expect(field).toHaveValue("");
});

test("Seitentitel: jede Seite hat ihren eigenen", async ({ page }) => {
  for (const [url, title] of [
    ["/", "Übersicht · namarr"],
    ["/rename", "Umbenennen · namarr"],
    ["/history", "Verlauf · namarr"],
    ["/settings", "Einstellungen · namarr"],
  ] as const) {
    await page.goto(url);
    await expect(page).toHaveTitle(title);
  }
});

test("Übersicht: die Suche nach #Nummer öffnet den Job, ein unbekannter Job wird benannt", async ({ page }) => {
  await preview(page, "photos", "rules");
  const id = jobOf(page);
  await page.goto("/");
  await page.getByRole("searchbox", { name: "Suchen" }).fill(`#${id}`);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: `Job #${id}` })).toBeVisible();
  await page.goto("/jobs/abc");
  await expect(page.getByRole("alert")).toHaveText("Job nicht gefunden");
});

test("Abgelaufene Sitzung: der Hinweis führt zur Anmeldung", async ({ page, context }) => {
  await page.goto("/rename");
  await expect(page.getByRole("heading", { name: "Umbenennen" })).toBeVisible();
  await expect(page.getByRole("button", { name: "many öffnen" })).toBeVisible();
  await context.clearCookies();
  await page.getByRole("button", { name: "many öffnen" }).click();
  const link = page.getByRole("alert").getByRole("link", { name: "Neu anmelden" });
  await expect(link).toHaveAttribute("href", /^\/login\?next=%2Frename/);
});

test("Ausführen ist ohne Scrollen erreichbar", async ({ page }) => {
  await preview(page, "photos", "rules");
  await chooseRule(page);
  await expect(grid(page).getByText("01 - IMG_0001.JPG")).toBeVisible();
  const url = page.url();
  for (const [width, height] of [
    [1280, 720],
    [1366, 768],
    [820, 1100],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(url);
    const run = page.getByRole("button", { name: "3 Dateien umbenennen" });
    await expect(run).toBeVisible();
    // Really there, not below the phone's navigation
    await expect
      .poll(() =>
        run.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.bottom - 2));
        }),
      )
      .toBe(true);
  }
});

test.describe("mit Touch", () => {
  // Fields are larger here, so what fits with a mouse may not fit
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test("Umbenennen am Handy: nichts läuft seitlich heraus", async ({ page }) => {
    for (const [dir, mode] of [
      ["many", "rules"],
      ["show", "media"],
    ] as const) {
      await preview(page, dir, mode);
      const tooWide = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await expect.poll(tooWide).toBe(0);
    }
  });
});

test("Ein großer Job: tausende Ereignisse halten die Seite nicht an", async ({ page }) => {
  await capture(page);
  await preview(page, "many", "rules");
  const ms = await page.evaluate(async (jobId) => {
    const { stream } = window as unknown as { stream: EventSource };
    const start = performance.now();
    const { port1, port2 } = new MessageChannel();
    for (let done = 1; done <= 3000; done++) {
      const data = JSON.stringify({ type: "job.progress", jobId, status: "executing", done, total: 3000 });
      stream.dispatchEvent(new MessageEvent("job.progress", { data }));
      // Each one in a task of its own, as they come from the server
      await new Promise((r) => {
        port1.onmessage = r;
        port2.postMessage(0);
      });
    }
    return performance.now() - start;
  }, jobOf(page));
  expect(ms).toBeLessThan(3000);
});

test("Vorschau: nach Namen und Zustand filtern", async ({ page }) => {
  await preview(page, "many", "rules");
  await chooseRule(page);
  await expect(page.getByRole("button", { name: "300 Dateien umbenennen" })).toBeEnabled();
  await page.getByRole("searchbox", { name: "Dateien filtern" }).fill("scan_029");
  await expect(page.getByText("10 von 300 Dateien")).toBeVisible();
  await expect(grid(page).getByRole("checkbox")).toHaveCount(10);
  await grid(page).getByRole("checkbox").first().click();
  await page
    .getByRole("group", { name: "Zustand" })
    .getByRole("button", { name: /^Unverändert/ })
    .click();
  await expect(page.getByText("1 von 300 Dateien")).toBeVisible();
  // The filter only shows: all other files still run
  await expect(page.getByRole("button", { name: "299 Dateien umbenennen" })).toBeEnabled();
});

test("Fertig: der Hinweis macht den Job rückgängig", async ({ page }) => {
  files("undo", ["a.txt", "b.txt"]);
  await preview(page, "undo", "rules");
  await chooseRule(page);
  await page.getByRole("button", { name: "2 Dateien umbenennen" }).click();
  const done = page.getByRole("status").filter({ hasText: "2 Dateien umbenannt" });
  await done.getByRole("button", { name: "Rückgängig" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Job rückgängig machen" }).click();
  await expect(page.getByText("Rückgängig gemacht: 2 Dateien sind wieder an ihrem alten Platz.")).toBeVisible();
  expect(fs.readdirSync(path.join(data, "undo")).sort()).toEqual(["a.txt", "b.txt"]);
});

test("Eingang: eine einzelne Datei ohne Treffer hat „Zuordnen“, aber weder Freigabe noch 0-%-Balken", async ({ page, request }) => {
  const res = await request.post("/api/jobs", {
    data: { path: path.join(data, "inbox"), target: path.join(data, "lib"), review: true },
    headers: { authorization: `Bearer ${E2E_TOKEN}` },
  });
  expect(res.status()).toBe(202);
  await page.goto("/inbox");
  await expect(page.getByText("zzz_unknown_clip.mkv")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: /freigeben/ })).toHaveCount(0);
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await page.goto("/");
  await expect(page.getByText("zzz_unknown_clip.mkv")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Alle ab/ })).toHaveCount(0);

  await page.goto("/inbox");
  await page.getByRole("button", { name: "zzz_unknown_clip.mkv zuordnen" }).click();
  const picker = page.getByRole("dialog");
  await picker.getByLabel("Suchbegriff").fill("Matrix");
  await picker.getByLabel("Art").selectOption("movie");
  await picker.getByRole("button", { name: "Suchen" }).click();
  await picker.getByRole("button", { name: /The Matrix/ }).click();
  await expect(page.getByText("The Matrix (1999).mkv")).toBeVisible();
  await expect(page.getByRole("button", { name: "zzz_unknown_clip.mkv freigeben" })).toBeEnabled();
});

test("Überwachter Ordner: Dateien, die schon da sind, werden zum Umbenennen angeboten", async ({ page }) => {
  await page.goto("/watch");
  await page.getByRole("button", { name: "Ordner überwachen" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Wartend");
  await page.getByRole("textbox", { name: "Überwachter Ordner" }).fill(path.join(data, "waiting"));
  await expect(page.getByLabel(/Sekunden/)).toHaveAttribute("max", "3600");
  await page.getByRole("button", { name: "Speichern" }).click();
  const note = page.getByRole("status").filter({ hasText: "4 Dateien liegen schon" });
  await note.getByRole("button", { name: "Vorschau erstellen" }).click();
  await expect(page).toHaveURL(/\/rename\?job=\d+/);
  await expect(grid(page).getByText("Severance.S02E04", { exact: false }).first()).toBeVisible();
});

test("Formate am Handy: das gewählte Format kommt ins Bild", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/formats");
  await page.getByRole("group", { name: "Filme" }).getByRole("link", { name: "Plex" }).click();
  await expect(page.getByRole("form", { name: "Plex" })).toBeInViewport();
});

test("Getrennte Verbindung: danach zählt der Stand vom Server, nicht der letzte vor der Trennung", async ({ page }) => {
  await capture(page);
  await preview(page, "photos", "rules");
  await chooseRule(page);
  const run = page.getByRole("button", { name: "3 Dateien umbenennen" });
  await expect(run).toBeEnabled();
  // The job ran elsewhere; its end was sent while this tab had no connection
  await page.evaluate((jobId) => {
    const { stream } = window as unknown as { stream: EventSource };
    const data = JSON.stringify({ type: "job.progress", jobId, status: "executing", done: 1, total: 3 });
    stream.dispatchEvent(new MessageEvent("job.progress", { data }));
  }, jobOf(page));
  // While it runs there is no button to press, only the way to cancel
  await expect(run).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { stream: EventSource }).stream.dispatchEvent(new Event("open")));
  await expect(run).toBeEnabled();
});

test("Regeln zu Medien: der neue Job ordnet zu", async ({ page }) => {
  await preview(page, "show", "rules");
  const before = page.url();
  await page.getByRole("radio", { name: "Filme, Serien, Musik" }).click();
  await expect(page).not.toHaveURL(before);
  await expect(grid(page).getByText("Severance (2022)/Season 02/").first()).toBeVisible();
});

/** The request for a job's whole list. */
const isList = (url: string) => url.includes("/_serverFn/") && decodeURIComponent(url).includes("limit");

test("Kommt die neue Vorschau nicht an, bleibt Ausführen gesperrt", async ({ page }) => {
  files("stale", ["a.txt", "b.txt"]);
  await preview(page, "stale", "rules");
  await page.waitForTimeout(1500);
  let failed = 0;
  await page.route("**/_serverFn/**", (r) => {
    // The list and the single rows fail (a proxy that restarts), the recompute gets through
    const body = r.request().postData() ?? "";
    if (isList(r.request().url()) || body.includes("itemIds")) {
      failed++;
      return r.fulfill({ status: 502, body: "Bad gateway" });
    }
    return r.continue();
  });
  await page.getByLabel("Aktion").selectOption("rename");
  await chooseRule(page);
  await expect.poll(() => failed).toBeGreaterThan(1);
  await page.waitForTimeout(3000);
  // Still the old names on screen
  await expect(grid(page).getByText("01 - a.txt")).toHaveCount(0);
  const run = page.getByRole("button", { name: /Dateien umbenennen$/ });
  if (await run.isEnabled()) {
    await run.click();
    await page.waitForTimeout(2000);
  }
  // Nothing may get a name the page never showed
  expect(fs.readdirSync(path.join(data, "stale")).sort()).toEqual(["a.txt", "b.txt"]);
});

test("Während das Ziel wechselt, ist Ausführen gesperrt: nichts läuft zum alten", async ({ page }) => {
  files("retarget", ["a.txt", "b.txt"]);
  files("retarget-to", []);
  await preview(page, "retarget", "rules");
  await chooseRule(page);
  await expect(grid(page).getByText("01 - a.txt")).toBeVisible();
  await page.getByLabel("Aktion").selectOption("move");
  const run = page.getByRole("button", { name: "2 Dateien verschieben" });
  await expect(run).toBeEnabled();
  await page.route("**/_serverFn/**", async (r) => {
    if ((r.request().postData() ?? "").includes("targetRoot")) {
      // A big job: the new preview takes a while
      await new Promise((d) => setTimeout(d, 3000));
      return r.continue();
    }
    return r.continue();
  });
  await page.getByLabel("Ziel", { exact: true }).selectOption(data);
  await page.waitForTimeout(1000);
  await expect(run).toBeDisabled();
  await expect(run).toBeEnabled({ timeout: 10_000 });
  expect(fs.existsSync(path.join(data, "retarget/01 - a.txt"))).toBe(false);
});

test("Ein getippter Zielpfad gilt nur der Datei, für die er getippt wurde", async ({ page }) => {
  files(
    "typed",
    Array.from({ length: 25 }, (_, i) => `f_${String(i + 1).padStart(2, "0")}.txt`),
  );
  await preview(page, "typed", "rules");
  const field = page.getByRole("textbox", { name: "Eigenes Ziel für diese Datei" });
  await grid(page).getByText("f_01.txt").first().click();
  await page.getByRole("button", { name: "Anderer Zielordner" }).click();
  await field.fill(path.join(data, "typed/nur-fuer-01.txt"));
  await page.getByRole("searchbox", { name: "Dateien filtern" }).fill("f_02");
  await grid(page).getByText("f_02.txt").first().click();
  await page.getByRole("button", { name: "Anderer Zielordner" }).click();
  await expect(field).toHaveValue("");
  await expect(page.getByRole("button", { name: "Setzen", exact: true })).toBeDisabled();
  await expect(grid(page).getByText("nur-fuer-01.txt")).toHaveCount(0);
});

test("Formate: verwerfen und zum offenen Format zurück klappt mit einer Rückfrage", async ({ page }) => {
  await page.goto("/formats?kind=movie&id=plex");
  const movies = page.getByRole("group", { name: "Filme" });
  await movies.getByRole("button", { name: "+ Neu" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Meins");
  await movies.getByRole("link", { name: "Plex" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Verwerfen", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("form", { name: "Plex" })).toBeVisible();
});

test("Tastatur: Filter zurücknehmen verliert den Fokus nicht", async ({ page }) => {
  files(
    "reset",
    Array.from({ length: 25 }, (_, i) => `g_${i + 10}.txt`),
  );
  await preview(page, "reset", "rules");
  const chips = page.getByRole("group", { name: "Zustand" });
  await chips.getByRole("button", { name: /^Geändert/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("0 von 25 Dateien")).toBeVisible();
  await chips.getByRole("button", { name: /^Alle/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("0 von 25 Dateien")).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
});

test("Kommt die Dateiliste nicht an, sagt die Seite das", async ({ page }) => {
  files("nolist", ["a.txt"]);
  await preview(page, "nolist", "rules");
  const url = page.url();
  await page.route("**/_serverFn/**", (r) => (isList(r.request().url()) ? r.fulfill({ status: 502, body: "Bad gateway" }) : r.continue()));
  await page.goto(url);
  await expect(page.getByRole("alert")).toBeVisible({ timeout: 8000 });
});

test("Nach einem kurzen Ausfall beim Neuberechnen geht es ohne neue Änderung weiter", async ({ page }) => {
  files("outage", ["a.txt", "b.txt"]);
  await preview(page, "outage", "rules");
  await page.getByLabel("Aktion").selectOption("rename");
  let down = true;
  let n = 0;
  await page.route("**/_serverFn/**", (r) => {
    if (down && (r.request().postData() ?? "").includes("rules")) {
      n++;
      return r.fulfill({ status: 502, body: "Bad gateway" });
    }
    return r.continue();
  });
  await chooseRule(page);
  await expect.poll(() => n).toBeGreaterThan(0);
  await page.waitForTimeout(1000);
  down = false;
  // By itself, or with a button to try again
  const again = page.getByRole("button", { name: /erneut|nochmal/i });
  await page.waitForTimeout(6000);
  if (await again.count()) await again.first().click();
  await expect(page.getByRole("button", { name: "2 Dateien umbenennen" })).toBeEnabled({ timeout: 3000 });
});

test("Tastatur: Freigeben verliert den Fokus nicht", async ({ page }) => {
  files("approve", ["severance.204-205.720p.mkv", "Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv"]);
  await preview(page, "approve", "media");
  const approve = grid(page).getByRole("button", { name: "severance.204-205.720p.mkv freigeben" });
  await approve.focus();
  await page.keyboard.press("Enter");
  await expect(approve).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
});

test("Tastatur: Rückgängig im Hinweis verliert den Fokus nicht", async ({ page }) => {
  files("undo-focus", ["a.txt", "b.txt"]);
  await preview(page, "undo-focus", "rules");
  await page.getByLabel("Aktion").selectOption("rename");
  await chooseRule(page);
  await page.getByRole("button", { name: "2 Dateien umbenennen" }).click();
  await page.getByRole("button", { name: "Rückgängig", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").getByRole("button", { name: "Job rückgängig machen" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("2 Dateien sind wieder an ihrem alten Platz")).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
  // Nothing is left to run: no button for no file
  await expect(page.getByRole("button", { name: /^0 Dateien/ })).toHaveCount(0);
});

test("Kaputte Vorlage: Ausführen ist gesperrt und sagt warum, auch nach dem Neuladen", async ({ page }) => {
  await preview(page, "show", "media");
  const template = page.getByRole("textbox", { name: "Namensschema" });
  const format = page.getByRole("button", { name: /^Format / });
  const run = page.getByRole("button", { name: /Dateien verschieben/ });
  await expect(run).toBeEnabled();
  await format.click();
  await template.fill("{n}/{foo");
  await expect(page.getByRole("alert")).toContainText("Fehlende");
  await expect(run).toBeDisabled();
  await page.reload();
  await expect(run).toBeEnabled();
  // What runs now is what the page shows
  await format.click();
  await expect(template).not.toHaveValue("{n}/{foo");
});

test("Filter: sagt, dass trotzdem alle laufen, und fängt oben an", async ({ page }) => {
  await preview(page, "many", "rules");
  await chooseRule(page);
  await expect(page.getByRole("button", { name: "300 Dateien umbenennen" })).toBeEnabled();
  await page.getByRole("button", { name: /^Regel / }).click();
  await page.evaluate(() => window.scrollTo(0, 4000));
  await page.getByRole("searchbox", { name: "Dateien filtern" }).fill("scan_01");
  await expect(page.getByText("Auch mit Filter laufen alle bereiten Dateien: 300").filter({ visible: true })).toBeVisible();
  await expect.poll(() => grid(page).evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(0);
  await page.getByRole("searchbox", { name: "Dateien filtern" }).fill("scan");
  await expect(page.getByText("300 von 300 Dateien")).toBeVisible();
});

test("1280×720: Ziel lesbar, Ende der Liste und Ausführen im Bild", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await preview(page, "show", "media");
  const target = page.getByLabel("Ziel", { exact: true });
  expect((await target.boundingBox())!.width).toBeGreaterThan(240);
  const run = page.getByRole("button", { name: /Dateien verschieben/ });
  await expect(run).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => window.scrollTo(0, 100_000));
  await expect(grid(page).getByRole("row").last()).toBeInViewport();
  // At the end of the page the bar lies below the list, not over it
  const last = (await grid(page).getByRole("row").last().boundingBox())!;
  const bar = (await target.boundingBox())!;
  expect(last.y + last.height).toBeLessThanOrEqual(bar.y);
  await expect(run).toBeInViewport({ ratio: 1 });
});

test.describe("Berührbildschirm", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("Übersicht mit Dateien im Eingang läuft nicht seitlich heraus; zuordnen geht gleich dort", async ({ page, request }) => {
    files("inbox2", ["yyy_unknown_clip.mkv"]);
    await request.post("/api/jobs", {
      data: { path: path.join(data, "inbox2"), target: path.join(data, "lib"), review: true },
      headers: { authorization: `Bearer ${E2E_TOKEN}` },
    });
    await page.goto("/");
    const row = page.getByRole("region", { name: "Wartet auf Freigabe" });
    await expect(row.getByRole("link", { name: "Zum Umbenennen" }).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await row.getByRole("button", { name: "yyy_unknown_clip.mkv zuordnen" }).click();
    await expect(page.getByRole("dialog", { name: "Treffer zuordnen" })).toBeVisible();
  });

  test("Einstellungen: der Reiter aus dem Link ist im Bild", async ({ page }) => {
    await page.goto("/settings?tab=api");
    await expect(page.getByRole("tab", { name: "API-Zugriff" })).toBeInViewport({ ratio: 1 });
  });

  test("Umbenennen: Kästchen und Bausteine sind groß genug, neben Ausführen steht, warum es wartet", async ({ page }) => {
    await preview(page, "show", "media");
    const boxes = grid(page).getByRole("checkbox");
    const { width, height } = (await boxes.first().boundingBox())!;
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
    await page.getByRole("button", { name: /^Format / }).click();
    expect((await page.getByRole("button", { name: "{n} Name" }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.route("**/_serverFn/**", async (r) => {
      if ((r.request().postData() ?? "").includes("template")) await new Promise((d) => setTimeout(d, 2000));
      await r.continue();
    });
    await page.getByRole("textbox", { name: "Namensschema" }).fill("{n}/{s00e00}");
    await expect(page.getByText("Vorschau wird berechnet …").filter({ visible: true })).toBeInViewport();
  });
});

test("zwei Tabs: das Ziel ändert sich, während die Rückfrage offen ist", async ({ page, context }) => {
  files("zwei-tabs", ["a.txt", "01 - a.txt"]);
  await preview(page, "zwei-tabs/a.txt", "rules");
  await chooseRule(page);
  await expect(grid(page).getByText("01 - a.txt")).toBeVisible();
  await page.getByLabel("Aktion").selectOption("move");
  await page.getByLabel("Konflikte").selectOption("overwrite");
  await page.getByRole("button", { name: "1 Datei verschieben" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Ziel: Am Ort (neben der Quelle)")).toBeVisible();
  const other = await context.newPage();
  await other.goto(page.url());
  const target = other.getByLabel("Ziel", { exact: true });
  await target.selectOption(data);
  await expect(target).toHaveValue(data);
  await expect(page.getByLabel("Ziel", { exact: true })).toHaveValue(data);
  await dialog.getByRole("button", { name: "1 Datei verschieben" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Es wurde nichts ausgeführt" })).toBeVisible();
  expect(fs.existsSync(path.join(data, "01 - a.txt"))).toBe(false);
});

test("zwei Tabs: ohne Rückfrage lehnt der Server veraltete Namen ab", async ({ page, context }) => {
  files("stale-tab", ["a.txt"]);
  // This tab hears nothing of what happens elsewhere
  await page.route("**/api/events**", (r) => r.abort());
  await preview(page, "stale-tab", "rules");
  await chooseRule(page);
  await expect(grid(page).getByText("01 - a.txt")).toBeVisible();
  const other = await context.newPage();
  await other.goto(page.url());
  await chooseRule(other, "Webtauglich");
  await expect(other.getByRole("grid").getByText("01 - a.txt")).toHaveCount(0);
  await page.getByRole("button", { name: "1 Datei umbenennen" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Es wurde nichts ausgeführt" })).toBeVisible();
  expect(fs.readdirSync(path.join(data, "stale-tab"))).toEqual(["a.txt"]);
});
