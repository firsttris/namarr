import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { openDatabase, setFileMedia, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { devices, expect, type Page, request, test } from "@playwright/test";

const root = path.resolve("e2e/.tmp/external");
const base = "http://127.0.0.1:8470";
const NAME = "Der große Film #1 (2020).mkv";
const file = path.join(root, "movies", NAME);
const FFMPEG = process.env.NAMARR_FFMPEG ?? "ffmpeg";
const FFPROBE = process.env.NAMARR_FFPROBE ?? "ffprobe";
let proc: ChildProcess;
let id = 0;
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

const hasFfmpeg = (() => {
  try {
    execFileSync(FFMPEG, ["-version"], { stdio: "ignore" });
    execFileSync(FFPROBE, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(path.join(root, "movies"), { recursive: true });
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  // A minute of film with a keyframe every second; without ffmpeg only the bytes are checked
  if (hasFfmpeg) {
    execFileSync(FFMPEG, [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=320x180:rate=10",
      "-t",
      "60",
      "-c:v",
      "mpeg4",
      "-g",
      "10",
      file,
    ]);
  } else fs.copyFileSync("e2e/fixtures/converted.mp4", file);
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  const title = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: "1",
    kind: "movie",
    title: "Der große Film",
    rootFolder: path.join(root, "movies"),
  });
  const stat = fs.statSync(file);
  const row = upsertLibraryFile(db, { titleId: title.id, path: file, size: stat.size });
  id = title.id;
  const media = { size: stat.size, mtime: Math.round(stat.mtimeMs), videoCodec: "MPEG-4", duration: 60, audio: [], subtitles: [] };
  setFileMedia(db, row, media, []);
  db.$client.close();
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8470",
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
  proc.kill("SIGTERM");
});

async function open(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto(`/library/${id}`);
  await page
    .getByRole("button", { name: /^Externer Player/ })
    .first()
    .click();
  return page.getByRole("dialog", { name: "In externem Player öffnen" });
}

const linkIn = async (page: Page) => (await open(page)).getByRole("textbox", { name: "Link zum Video" }).inputValue();

test("Externer Player: die Playlist nennt einen Link, der ohne Cookie abspielt und springen lässt", async ({ page }) => {
  const dialog = await open(page);
  const link = await dialog.getByRole("textbox", { name: "Link zum Video" }).inputValue();
  expect(link).toMatch(new RegExp(`^${base}/play/[\\w-]{43}/Der%20gro%C3%9Fe%20Film%20%231%20\\(2020\\)\\.mkv$`));

  const playlistLink = dialog.getByRole("link", { name: "Playlist herunterladen (.m3u)" });
  // The attribute, not the suggested name: Chromium drops umlauts from it under the C locale
  await expect(playlistLink).toHaveAttribute("download", "Der große Film #1 (2020).m3u");
  const downloading = page.waitForEvent("download");
  await playlistLink.click();
  const download = await downloading;
  expect(fs.readFileSync((await download.path())!, "utf8")).toBe(`#EXTM3U\n#EXTINF:60,Der große Film\n${link}\n`);

  const player = await request.newContext();
  const size = fs.statSync(file).size;
  const part = await player.get(link, { headers: { range: "bytes=100-199" } });
  expect(part.status()).toBe(206);
  expect(part.headers()["content-range"]).toBe(`bytes 100-199/${size}`);
  expect(await part.body()).toEqual(fs.readFileSync(file).subarray(100, 200));
  expect((await player.head(link)).headers()["content-length"]).toBe(String(size));
  // Nothing else opens with it, and a wrong one says nothing
  expect((await player.post(link)).status()).toBe(405);
  const wrong = await player.get(
    link.replace(/\/play\/./, (s) => `${s.slice(0, -1)}${s.endsWith("x") ? "y" : "x"}`),
    { maxRedirects: 0 },
  );
  expect(wrong.status()).toBe(404);
  expect((await player.get(`${base}/api/library/files/1/stream`)).status()).toBe(401);
  await player.dispose();

  if (hasFfmpeg) {
    const probe = (...args: string[]) => execFileSync(FFPROBE, ["-v", "error", "-of", "csv=p=0", ...args, link], { encoding: "utf8" });
    expect(Number(probe("-show_entries", "format=duration"))).toBeCloseTo(60, 0);
    // A jump to second 40, as a player does it
    const packets = probe("-read_intervals", "40%+#3", "-show_entries", "packet=pts_time");
    expect(Number.parseFloat(packets)).toBeGreaterThanOrEqual(39);
  }
});

test("Externer Player: nach dem Abmelden gilt der Link nicht mehr", async ({ page }) => {
  const link = await linkIn(page);
  const player = await request.newContext();
  expect((await player.head(link)).status()).toBe(200);
  await page.getByRole("dialog").getByRole("button", { name: "Schließen" }).click();
  await page.getByRole("button", { name: "Abmelden" }).click();
  await expect.poll(async () => (await player.head(link)).status()).toBe(404);
  await player.dispose();
});

test("Externer Player: auch aus der Vorschau heraus", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
  await page.goto(`/library/${id}`);
  await page
    .getByRole("button", { name: /Abspielen/ })
    .first()
    .click();
  await page.getByRole("dialog").getByRole("button", { name: "In externem Player öffnen" }).click();
  await expect(page.getByRole("dialog", { name: "In externem Player öffnen" })).toBeVisible();
  await expect(page.locator("dialog[open]")).toHaveCount(1);
});

for (const [device, userAgent, name, href] of [
  [
    "Android",
    devices["Pixel 7"].userAgent,
    "Player wählen",
    /^intent:\/\/127\.0\.0\.1:8470\/play\/.*#Intent;scheme=http;.*type=video\/\*;/,
  ],
  ["iPhone", devices["iPhone 14"].userAgent, "In VLC öffnen", /^vlc-x-callback:\/\/x-callback-url\/stream\?url=http%3A%2F%2F127/],
] as const) {
  test.describe(device, () => {
    test.use({ userAgent, viewport: { width: 390, height: 800 }, hasTouch: true });
    test(`Externer Player auf ${device}: die passende App, und nichts ragt hinaus`, async ({ page }) => {
      const dialog = await open(page);
      await expect(dialog.getByRole("link", { name })).toHaveAttribute("href", href);
      await expect(dialog.getByRole("link", { name: "VLC installieren" })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      expect(await dialog.evaluate((d) => d.scrollWidth - d.clientWidth)).toBe(0);
    });
  });
}
