import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { openDatabase, setFileMedia, setSettings, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { expect, type Page, test } from "@playwright/test";
import { menuItem } from "./menu";

/** "Untertitel prüfen": from the title page to the history, with a real small video. */

const root = path.resolve("e2e/.tmp/subsync");
const base = "http://127.0.0.1:8483";
const FFMPEG = process.env.NAMARR_FFMPEG ?? "ffmpeg";
const hasFfmpeg = (() => {
  try {
    execFileSync(FFMPEG, ["-version"], { stdio: "ignore" });
    execFileSync(process.env.NAMARR_FFPROBE ?? "ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const folder = path.join(root, "movies", "Der Leuchtturm (2021)");
const file = (suffix: string) => path.join(folder, `Der Leuchtturm (2021)${suffix}`);

const TEXTS = [
  "Siehst du das Licht da draußen?",
  "Seit gestern brennt es nicht mehr.",
  "Dann fahren wir eben hin.",
  "Bei dem Wetter? Nie im Leben.",
  "Du hast es ihm versprochen.",
  "Ich weiß, was ich versprochen habe.",
];
/** Irregular on purpose: evenly spaced lines would fit at many shifts. */
const lines = (() => {
  let at = 4000;
  return Array.from({ length: 80 }, (_, i) => {
    const start = at + 1500 + ((i * 7919) % 8000);
    at = start + 900 + ((i * 3571) % 2500);
    return { start, end: at, text: TEXTS[i % TEXTS.length]! };
  });
})();
const stamp = (ms: number) => new Date(ms).toISOString().slice(11, 23).replace(".", ",");
const srt = (offset: number) =>
  lines.map((c, i) => `${i + 1}\r\n${stamp(c.start + offset)} --> ${stamp(c.end + offset)}\r\n${c.text}\r\n`).join("\r\n");
const LATE = srt(2400);

let proc: ChildProcess | undefined;
let film: number;

test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });
test.skip(!hasFfmpeg, "ffmpeg and ffprobe are not installed");

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  const seconds = Math.ceil(lines.at(-1)!.end / 1000) + 10;
  const inside = path.join(root, "inside.srt");
  fs.writeFileSync(inside, srt(0));
  execFileSync(FFMPEG, [
    ...["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=s=160x120:r=2", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono"],
    ...["-i", inside, "-map", "0", "-map", "1", "-map", "2", "-t", `${seconds}`],
    ...["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "ac3", "-c:s", "srt", "-metadata:s:s:0", "language=eng", file(".mkv")],
  ]);
  fs.writeFileSync(file(".de.srt"), LATE);
  // Too few lines to tell anything
  fs.writeFileSync(file(".de.forced.srt"), LATE.split("\r\n\r\n").slice(0, 6).join("\r\n\r\n"));

  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  setSettings(db, { folders: [{ path: path.join(root, "movies"), name: "movies", kind: "movies" }] });
  film = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: "999001",
    kind: "movie",
    title: "Der Leuchtturm",
    year: 2021,
    rootFolder: folder,
  }).id;
  const { size, mtimeMs } = fs.statSync(file(".mkv"));
  const row = upsertLibraryFile(db, { titleId: film, path: file(".mkv"), size });
  const media = { size, mtime: Math.round(mtimeMs), duration: seconds, videoCodec: "H.264", audio: [{ codec: "ac3", channels: 1 }] };
  setFileMedia(db, row, { ...media, subtitles: [{ codec: "subrip", language: "en", forced: false }] }, []);
  db.$client.close();

  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8483",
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

test("Untertitel prüfen: was nicht passt, die Vorschau, anpassen, Verlauf und Rückgängig", async ({ page }) => {
  await login(page);
  await page.goto(`/library/${film}`);
  await (await menuItem(page, "Untertitel prüfen")).click();
  const panel = page.getByRole("region", { name: "Untertitel prüfen" });
  await expect(panel.getByText(/Läuft 2,4 s zu spät/)).toBeVisible();
  await expect(panel.getByText("Lässt sich nicht sagen")).toBeVisible();
  await expect(panel.getByText("Verglichen mit dem Untertitel im Video (Englisch)").first()).toBeVisible();
  // Only what is sure comes ticked, and looking changed nothing
  await expect(panel.getByRole("checkbox", { name: /Anpassen: 2,4 s früher/ })).toBeChecked();
  await expect(panel.getByRole("checkbox")).toHaveCount(1);
  expect(fs.readFileSync(file(".de.srt"), "utf8")).toBe(LATE);

  const late = panel.getByRole("listitem").filter({ hasText: "Der Leuchtturm (2021).de.srt" });
  await late.getByText("Zeilen vergleichen und von Hand verschieben").first().click();
  await late.getByRole("button", { name: /^0,1 s später/ }).click();
  await expect(late.getByRole("checkbox", { name: /Anpassen: 2,3 s früher/ })).toBeChecked();
  await late.getByRole("button", { name: "Zurücksetzen" }).click();

  const lines = page.waitForResponse((r) => r.url().includes("/api/subsync/"));
  await late.getByRole("button", { name: /Mit diesen Zeiten abspielen/ }).click();
  expect(await (await lines).text()).toMatch(/^WEBVTT/);
  await expect(page.getByRole("dialog").locator("track")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();

  await panel.getByRole("button", { name: "1 Datei anpassen" }).click();
  await expect(panel.getByText("1 Datei angepasst. Im Verlauf kannst du es rückgängig machen.")).toBeVisible();
  const fixed = fs.readFileSync(file(".de.srt"), "utf8");
  expect(fixed).not.toBe(LATE);
  expect(fixed).toContain("\r\n");

  await page.goto("/history");
  await expect(page.getByRole("cell", { name: /Zeiten angepasst/ })).toBeVisible();
  await page.getByRole("button", { name: "Der Leuchtturm (2021).de.srt rückgängig machen" }).click();
  await expect.poll(() => fs.readFileSync(file(".de.srt"), "utf8") === LATE).toBe(true);
});
