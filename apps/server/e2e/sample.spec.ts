import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { openDatabase, setSettings, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { expect, type Page, test } from "@playwright/test";

/** Trying out a smaller version of a film, with a real small video. */

const root = path.resolve("e2e/.tmp/sample");
const base = "http://127.0.0.1:8478";
const FFMPEG = process.env.NAMARR_FFMPEG ?? "ffmpeg";
const hasFfmpeg = (() => {
  try {
    execFileSync(FFMPEG, ["-version"], { stdio: "ignore" });
    execFileSync(process.env.NAMARR_FFPROBE ?? "ffprobe", ["-version"], { stdio: "ignore" });
    return /\slibx265\s/.test(execFileSync(FFMPEG, ["-hide_banner", "-encoders"]).toString());
  } catch {
    return false;
  }
})();

let proc: ChildProcess | undefined;
let movie: number;
const film = path.join(root, "movies", "Arrival (2016)", "Arrival (2016).mkv");

test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });
test.skip(!hasFfmpeg, "ffmpeg with x265 is not installed");

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(film), { recursive: true });
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  // Twenty seconds with some noise, stored wastefully: converting it pays off
  execFileSync(FFMPEG, [
    ...["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=25:d=20,noise=alls=6:allf=t"],
    ...["-f", "lavfi", "-i", "sine=f=300:d=20"],
    ...["-c:v", "libx264", "-preset", "ultrafast", "-crf", "8", "-pix_fmt", "yuv420p", "-c:a", "ac3", film],
  ]);
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  setSettings(db, { folders: [{ path: path.join(root, "movies"), name: "movies", kind: "movies" }] });
  movie = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: "329865",
    kind: "movie",
    title: "Arrival",
    rootFolder: path.dirname(film),
  }).id;
  upsertLibraryFile(db, { titleId: movie, path: film, size: fs.statSync(film).size });
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8478",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_USER: "mediathek",
      NAMARR_PASSWORD: "e2e-geheim",
      NAMARR_DEMO: "1",
      NAMARR_ROOTS: path.join(root, "movies"),
    },
    stdio: "inherit",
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
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByRole("button", { name: "Anmelden" })).toBeHidden();
}

const temporary = () => {
  const dir = path.join(root, "config", "samples");
  return fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).length : 0;
};

test("Probe eines Films: umwandeln, vergleichen, laden und löschen, ohne die Datei anzurühren", async ({ page }) => {
  await login(page);
  const before = { bytes: fs.readFileSync(film), mtime: fs.statSync(film).mtimeMs };
  await page.goto(`/library/${movie}`);
  await page.getByRole("button", { name: "Verkleinern: Arrival (2016).mkv" }).click();
  const dialog = page.getByRole("dialog");
  // At once, for the preselected choice and for each quality
  await expect(dialog.getByRole("button", { name: /^H\.265/ })).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByRole("button", { name: /^Ausgewogen ca\. / })).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByRole("button", { name: /^Klein ca\. / })).toBeVisible();
  for (const figure of ["Danach", "Du sparst", "Dauer auf deinem Server"]) await expect(dialog.getByText(figure)).toBeVisible();
  await expect(dialog.getByText(/^Sofort geschätzt\./)).toBeVisible();
  await dialog.getByRole("button", { name: "Bild vorher ansehen" }).click();
  await expect(dialog.getByText(/^etwa .* statt /)).toBeVisible({ timeout: 45_000 });
  await expect(dialog.getByText(/Dauer für die ganze Datei auf diesem Rechner: etwa/)).toBeVisible();
  await expect(dialog.getByText(/^An ein paar Szenen gemessen\./)).toBeVisible();

  // Both pictures of the same frame load, and the divider moves with the keyboard
  const view = dialog.getByTestId("sample-view");
  for (const name of ["Vorher", "Nachher"]) {
    await expect
      .poll(() => view.getByRole("img", { name }).evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
      .toBe(320);
  }
  const divider = dialog.getByRole("slider", { name: "Trennlinie zwischen vorher und nachher" });
  await divider.press("Home");
  await expect(divider).toHaveValue("0");
  await divider.press("ArrowRight");
  await expect(divider).toHaveValue("1");
  // Pressing and dragging on the picture moves it too
  const box = (await view.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height / 2);
  await page.mouse.down();
  await expect(divider).toHaveValue("25");
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2);
  await page.mouse.up();
  await expect(divider).toHaveValue("75");

  await dialog.getByRole("button", { name: "Umschalten" }).click();
  await dialog.getByRole("group", { name: "Umschalten" }).getByRole("button", { name: "Vorher" }).click();
  await dialog.getByRole("button", { name: "4×" }).click();
  const image = view.getByRole("img", { name: "Vorher" });
  const left = () => image.evaluate((img) => img.style.left);
  const middle = await left();
  await view.press("ArrowRight");
  expect(await left()).not.toBe(middle);

  const download = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "Diese Szene laden" }).click();
  expect((await download).suggestedFilename()).toBe("Arrival (2016) - 1 H.265 balanced.mkv");

  // What was made needs a login
  const url = await view.getByRole("img", { name: "Vorher" }).getAttribute("src");
  expect((await fetch(`${base}${url}`)).status).toBe(401);

  // Closed and opened again, the result is still there
  await dialog.getByRole("button", { name: "Schließen" }).click();
  await page.getByRole("button", { name: "Verkleinern: Arrival (2016).mkv" }).click();
  await expect(dialog.getByText(/^etwa .* statt /)).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await dialog.evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  expect(temporary()).toBeGreaterThan(0);
  await dialog.getByRole("button", { name: "Probe löschen" }).click();
  await expect(dialog.getByRole("heading", { name: "Ergebnisse" })).toBeHidden();
  await expect.poll(temporary).toBe(0);

  expect(fs.readFileSync(film).equals(before.bytes)).toBe(true);
  expect(fs.statSync(film).mtimeMs).toBe(before.mtime);
});

test("Am Telefon: waagerecht wischen verschiebt die Trennlinie, senkrecht wischen blättert", async ({ browser }) => {
  const context = await browser.newContext({
    baseURL: base,
    viewport: { width: 390, height: 700 },
    hasTouch: true,
    isMobile: true,
    locale: "de-DE",
  });
  const page = await context.newPage();
  await login(page);
  await page.goto(`/library/${movie}`);
  await page.getByRole("button", { name: "Verkleinern: Arrival (2016).mkv" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Bild vorher ansehen" }).click();
  const view = dialog.getByTestId("sample-view");
  await expect(view).toBeVisible({ timeout: 45_000 });
  await view.scrollIntoViewIfNeeded();
  const divider = dialog.getByRole("slider", { name: "Trennlinie zwischen vorher und nachher" });
  const touch = await context.newCDPSession(page);
  const swipe = async (from: [number, number], to: [number, number]) => {
    const at = (p: number) => [{ x: from[0] + (to[0] - from[0]) * p, y: from[1] + (to[1] - from[1]) * p }];
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) });
    for (let i = 1; i <= 10; i++) await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(i / 10) });
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const body = dialog.locator("div.overflow-y-auto");
  const scrolled = () => body.evaluate((e) => e.scrollTop);
  let box = (await view.boundingBox())!;
  const before = await scrolled();
  // Down with the finger: back up the dialog, and the divider stays where it was
  await swipe([box.x + box.width * 0.8, box.y + 10], [box.x + box.width * 0.8, box.y + 250]);
  await expect.poll(scrolled).toBeLessThan(before);
  await expect(divider).toHaveValue("50");
  await view.scrollIntoViewIfNeeded();
  box = (await view.boundingBox())!;
  const y = box.y + box.height / 2;
  await swipe([box.x + box.width * 0.5, y], [box.x + box.width * 0.2, y]);
  await expect(divider).toHaveValue("20");
  await dialog.getByRole("button", { name: "Probe löschen" }).click();
  await context.close();
});

/** Last: it changes the file. */
test("Verkleinern: an der Datei verfolgen, zurückholen und das Original löschen", async ({ page }) => {
  await login(page);
  const before = fs.readFileSync(film);
  await page.goto(`/library/${movie}`);
  const button = page.getByRole("button", { name: "Verkleinern: Arrival (2016).mkv" });
  const box = page.getByRole("region", { name: "Verkleinern: Arrival (2016).mkv" });
  const dialog = page.getByRole("dialog");
  const card = page.locator("[data-file]");
  const convert = async () => {
    await button.click();
    // The choice and the start work with the keyboard
    await dialog.getByRole("button", { name: /^Klein/ }).press("Enter");
    await expect(dialog.getByText("Frei wird der Platz erst, wenn du das Original löschst.")).toBeVisible();
    await dialog.getByRole("button", { name: "Verkleinern", exact: true }).press("Enter");
    await expect(dialog).toBeHidden();
    // The button that had the focus is gone: it stays with the file
    await expect(card).toBeFocused();
    await expect(box.getByText(/^Fertig und geprüft: .* → /)).toBeVisible({ timeout: 45_000 });
  };

  await convert();
  await expect(box.getByText(/Erst wenn du es löschst, werden .* frei\./)).toBeVisible();
  // It stands in place of the file's buttons
  await expect(button).toBeHidden();
  expect(fs.statSync(film).size).toBeLessThan(before.length * 0.9);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await box.getByRole("button", { name: "Neue Datei abspielen" }).click();
  await expect(page.getByRole("dialog").getByRole("heading")).toContainText("Arrival (2016).mkv");
  await page.keyboard.press("Escape");

  await box.getByRole("button", { name: "Rückgängig" }).click();
  await expect(box).toBeHidden();
  await expect(button).toBeVisible();
  await expect(card).toBeFocused();
  expect(fs.readFileSync(film).equals(before)).toBe(true);
  await convert();
  // The history lists both conversions, the first one as taken back, and can show each kind on its own
  await page.goto("/history");
  const list = page.getByRole("table", { name: "Aktionen" });
  await page.getByRole("combobox", { name: "Aktion" }).selectOption({ label: "Umgewandelt" });
  await expect(page).toHaveURL(/action=convert/);
  await expect(list.getByRole("cell", { name: "Umgewandelt" })).toHaveCount(2);
  await page.getByRole("button", { name: "Rückgängig gemacht 1" }).click();
  await expect(list.getByRole("cell", { name: "Umgewandelt" })).toHaveCount(1);
  await expect(list.getByRole("cell", { name: "rückgängig", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Ausgeführt 1" }).click();
  await expect(list.getByRole("button", { name: /rückgängig machen/ })).toHaveCount(1);
  await page.goto(`/library/${movie}`);
  const remove = async () => {
    await box.getByRole("button", { name: "Original löschen" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Löschen" }).click();
  };
  // Without the new file the old one may be the last copy: it stays, and the page says so
  fs.renameSync(film, `${film}.away`);
  await remove();
  await expect(box.getByText(/^namarr hat das Original nicht gelöscht/)).toBeVisible();
  fs.renameSync(`${film}.away`, film);
  await remove();
  await expect(box).toBeHidden();
  await expect(card).toBeFocused();
  await expect(button).toBeVisible();
  expect(fs.readdirSync(path.dirname(film))).toEqual(["Arrival (2016).mkv"]);
});

test("Verkleinern: anhalten, abbrechen und ausblenden behalten den Fokus bei der Datei", async ({ page }) => {
  await login(page);
  const conversions = async () => {
    await page.goto("/history?action=convert");
    await expect(page.getByRole("table", { name: "Aktionen" })).toBeVisible();
    return page.getByRole("cell", { name: "Umgewandelt" }).count();
  };
  // A conversion called off changes no file: the history gets nothing
  const listed = await conversions();
  await page.goto(`/library/${movie}`);
  const box = page.getByRole("region", { name: "Verkleinern: Arrival (2016).mkv" });
  const card = page.locator("[data-file]");
  const dialog = page.getByRole("dialog");
  // Held before it starts, so that there is time to look at it
  await page.getByRole("button", { name: "Verkleinern: Arrival (2016).mkv" }).click();
  await dialog.getByRole("button", { name: "Verkleinern", exact: true }).click();
  await box.getByRole("button", { name: "Anhalten" }).click();
  // What is read out does not change with every percent
  await expect(box.getByRole("status")).not.toContainText("%");
  await box.getByRole("button", { name: "Abbrechen" }).press("Enter");
  await expect(box).toBeHidden();
  await expect(card).toBeFocused();
  expect(await conversions()).toBe(listed);
});

test("Verkleinern: scheitert die Prüfung der Datei, lässt sie sich im Dialog wiederholen", async ({ page }) => {
  await login(page);
  await page.goto(`/library/${movie}`);
  // The check is the only call the dialog makes with POST when it opens
  let broken = true;
  await page.route("**/_serverFn/**", (route) =>
    broken && route.request().method() === "POST" ? route.fulfill({ status: 500, body: "kaputt" }) : route.fallback(),
  );
  await page.getByRole("button", { name: "Verkleinern: Arrival (2016).mkv" }).click();
  const dialog = page.getByRole("dialog");
  const retry = dialog.getByRole("button", { name: "Erneut versuchen" });
  await expect(retry).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByRole("button", { name: "Verkleinern", exact: true })).toBeHidden();
  broken = false;
  await retry.click();
  await expect(dialog.getByRole("button", { name: "Verkleinern", exact: true })).toBeVisible();
  await expect(retry).toBeHidden();
});
