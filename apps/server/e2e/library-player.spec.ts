import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { openDatabase, setFileMedia, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { expect, test } from "@playwright/test";

const root = path.resolve("e2e/.tmp/player");
const base = "http://127.0.0.1:8469";
let proc: ChildProcess;
const ids: Record<string, number> = {};
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(path.join(root, "movies"), { recursive: true });
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  // Stands in for ffmpeg: keyframes on full seconds, and for every conversion the same tiny film, then nothing
  const ffmpeg = path.join(root, "fake-ffmpeg");
  fs.writeFileSync(
    ffmpeg,
    `#!/bin/sh
case "$*" in
  -version) exit 0 ;;
  *framecrc*)
    while [ "$1" != -ss ]; do shift; done
    printf '#tb 0: 1/1\\n0, 0, %s, 1, 1, 0x0\\n' "$(echo "$2" | cut -d. -f1)" ;;
  *truehd*) echo "codec not currently supported in container" >&2; exit 1 ;;
  *)
    echo $$ >> '${root}/pids'
    cat '${path.resolve("e2e/fixtures/converted.mp4")}'
    # An empty box of 256 KB: a browser reads in large blocks, and this film is tiny
    printf '\\000\\004\\000\\000free'; head -c 262136 /dev/zero
    exec sleep 60 ;;
esac
`,
    { mode: 0o755 },
  );
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  for (const [codec, externalId] of [
    ["dts", "1"],
    ["aac", "2"],
    ["truehd", "3"],
  ] as const) {
    const file = path.join(root, "movies", `${codec}.mp4`);
    fs.copyFileSync("e2e/fixtures/converted.mp4", file);
    const stat = fs.statSync(file);
    const title = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId,
      kind: "movie",
      title: `Film ${codec}`,
      rootFolder: path.join(root, "movies"),
    });
    const row = upsertLibraryFile(db, { titleId: title.id, path: file, size: stat.size });
    ids[codec] = title.id;
    // What the look into the file would have found
    const media = { size: stat.size, mtime: Math.round(stat.mtimeMs), videoCodec: "VP9", duration: 90, audio: [{ codec }], subtitles: [] };
    setFileMedia(db, row, media, []);
  }
  db.$client.close();
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8469",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_USER: "mediathek",
      NAMARR_PASSWORD: "e2e-geheim",
      NAMARR_DEMO: "1",
      NAMARR_ROOTS: path.join(root, "movies"),
      NAMARR_FFMPEG: ffmpeg,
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

const running = () =>
  (fs.existsSync(path.join(root, "pids")) ? fs.readFileSync(path.join(root, "pids"), "utf8").split("\n").filter(Boolean) : []).filter(
    (pid) => {
      try {
        process.kill(Number(pid), 0);
        return true;
      } catch {
        return false;
      }
    },
  ).length;

test("Vorschau: eine DTS-Spur wird umgewandelt, mit eigener Zeitleiste und Tastaturbedienung", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();

  await page.goto(`/library/${ids.dts}`);
  const streams: string[] = [];
  page.on("request", (r) => r.url().includes("/stream") && streams.push(new URL(r.url()).search));
  await page
    .getByRole("button", { name: /Abspielen/ })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Die Tonspur (DTS) wird beim Abspielen nach AAC")).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Pause/ })).toBeVisible();
  await expect(dialog.getByRole("slider", { name: "Lautstärke" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Vollbild" })).toBeVisible();
  await expect(dialog.locator("video")).not.toHaveAttribute("controls");
  expect(streams[0]).toMatch(/audio=aac&start=0&viewer=/);
  await expect.poll(running).toBe(1);

  const mute = dialog.getByRole("button", { name: "Stumm" });
  await mute.press("Enter");
  await expect(mute).toHaveAttribute("aria-pressed", "true");

  // Ten seconds on by keyboard: a new stream from there, the old conversion gone
  const line = dialog.getByRole("slider", { name: "Abspielposition" });
  await line.focus();
  await line.press("ArrowRight");
  await expect(line).toHaveAttribute("aria-valuetext", /^0:1\d von 1:30$/);
  await expect.poll(() => streams.at(-1)).toMatch(/start=1\d(\.\d+)?&/);
  await expect.poll(running).toBe(1);
  await line.press("End");
  await expect(line).toHaveAttribute("aria-valuetext", /^1:(29|30) von 1:30$/);
  await expect.poll(() => streams.at(-1)).toMatch(/start=89&/);

  await dialog.getByRole("button", { name: "Schließen" }).click();
  await expect.poll(running).toBe(0);
});

test("Vorschau: eine AAC-Spur läuft direkt mit den Bedienelementen des Browsers", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();

  await page.goto(`/library/${ids.aac}`);
  await page
    .getByRole("button", { name: /Abspielen/ })
    .first()
    .click();
  const video = page.getByRole("dialog").locator("video");
  await expect(video).toHaveAttribute("controls");
  await expect(video).toHaveAttribute("src", /\/stream$/);
});

test("Vorschau: scheitert die Umwandlung, lässt sich die Originaldatei abspielen", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();

  await page.goto(`/library/${ids.truehd}`);
  await page
    .getByRole("button", { name: /Abspielen/ })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toContainText("Wiedergabe nicht möglich");
  await dialog.getByRole("button", { name: "Original abspielen" }).click();
  const video = dialog.locator("video");
  await expect(video).toHaveAttribute("controls");
  await expect(video).toHaveAttribute("src", /\/stream$/);
  await expect(video).toBeFocused();
  await expect(dialog.getByText("Die Originaldatei läuft unverändert; ihre Tonspur (TRUEHD)")).toBeVisible();
});
