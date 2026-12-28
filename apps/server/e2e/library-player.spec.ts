import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { openDatabase, setFileMedia, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { expect, type Locator, type Page, test } from "@playwright/test";

const root = path.resolve("e2e/.tmp/player");
const base = "http://127.0.0.1:8469";
let proc: ChildProcess;
const ids: Record<string, number> = {};
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(path.join(root, "movies"), { recursive: true });
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  // The first three seconds of the long film, and the rest
  const long = fs.readFileSync("e2e/fixtures/converted-long.mp4");
  let cut = 0;
  for (let n = 0; n < 4; n++) cut = long.indexOf("moof", cut) + 4;
  const [begin, rest] = [path.join(root, "begin.bin"), path.join(root, "rest.bin")];
  // An empty box of 256 KB after each: a browser reads in large blocks
  const padding = Buffer.concat([Buffer.from([0, 4, 0, 0]), Buffer.from("free"), Buffer.alloc(262_136)]);
  fs.writeFileSync(begin, Buffer.concat([long.subarray(0, cut - 8), padding]));
  fs.writeFileSync(rest, Buffer.concat([long.subarray(cut - 8), padding]));
  // Stands in for ffmpeg: keyframes on full seconds, and for every conversion the same tiny film, then nothing
  const ffmpeg = path.join(root, "fake-ffmpeg");
  fs.writeFileSync(
    ffmpeg,
    `#!/bin/sh
case "$*" in
  -version) exit 0 ;;
  *framecrc*)
    case "$*" in *truehd*) sleep 1 ;; esac
    while [ "$1" != -ss ]; do shift; done
    printf '#tb 0: 1/1\\n0, 0, %s, 1, 1, 0x0\\n' "$(echo "$2" | cut -d. -f1)" ;;
  # Only the start of this film is broken
  *"-ss 0.000 "*truehd*) echo "codec not currently supported in container" >&2; exit 1 ;;
  *mlp*) cat '${begin}' '${rest}' ;;
  # Breaks off in the middle
  *"-ss 0.000 "*tta*) cat '${begin}'; sleep 2; exit 1 ;;
  *tta*) cat '${begin}'; exec sleep 60 ;;
  # Stalls in the middle
  *wma*) cat '${begin}'; sleep 6; cat '${rest}'; exec sleep 60 ;;
  *eac3*) cat '${path.resolve("e2e/fixtures/converted-hevc.mp4")}' ;;
  *ac3*) cat '${path.resolve("e2e/fixtures/converted.mp4")}' ;;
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
  // Stands in for ffprobe: has an answer for **Tracks** only, not for the look into all files in the background (-i)
  const ffprobe = path.join(root, "fake-ffprobe");
  const streams = [
    { codec_type: "video", codec_name: "vp9", width: 64, height: 36 },
    { codec_type: "audio", codec_name: "mp2", channels: 2, tags: { language: "ger" } },
  ];
  fs.writeFileSync(ffprobe, `#!/bin/sh\ncase "$*" in *" -i "*) ;; *) echo '${JSON.stringify({ streams })}' ;; esac\n`, { mode: 0o755 });
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  for (const [codec, externalId] of [
    ["dts", "1"],
    ["aac", "2"],
    ["truehd", "3"],
    // HEVC, which the test browser does not decode
    ["eac3", "4"],
    // The conversion ends with the tiny film
    ["ac3", "5"],
    ["mlp", "6"],
    ["tta", "7"],
    ["wma", "8"],
  ] as const) {
    const file = path.join(root, "movies", `${codec}.mkv`);
    fs.copyFileSync(codec === "eac3" ? "e2e/fixtures/converted-hevc.mp4" : "e2e/fixtures/converted.mp4", file);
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
      NAMARR_FFPROBE: ffprobe,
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

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();
}

async function open(page: Page, codec: string) {
  await login(page);
  await page.goto(`/library/${ids[codec]}`);
  await page
    .getByRole("button", { name: /Abspielen/ })
    .first()
    .click();
  return page.getByRole("dialog");
}

/** Holds back the next answer of a server function, here where a jump will land. */
async function hold(page: Page) {
  const held = Promise.withResolvers<void>();
  const answered = Promise.withResolvers<void>();
  await page.route(
    "**/_serverFn/**",
    async (route) => {
      const response = await route.fetch();
      answered.resolve();
      await held.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  return { answered: answered.promise, release: held.resolve };
}

const state = (video: Locator) =>
  video.evaluate((v: HTMLVideoElement) => ({ ready: v.readyState, paused: v.paused, ended: v.ended, src: v.src }));
const loaded = (video: Locator) => expect.poll(async () => (await state(video)).ready).toBeGreaterThan(1);

test("Vorschau: eine DTS-Spur wird umgewandelt, mit eigener Zeitleiste und Tastaturbedienung", async ({ page }) => {
  await login(page);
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
  await login(page);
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
  await login(page);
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

test("Vorschau: nach einem Fehler spielt ein Sprung an eine heile Stelle weiter", async ({ page }) => {
  const dialog = await open(page, "truehd");
  await expect(dialog.getByRole("alert")).toContainText("Wiedergabe nicht möglich");
  const streams: string[] = [];
  page.on("request", (r) => r.url().includes("/stream") && streams.push(new URL(r.url()).search));
  await dialog.getByRole("slider", { name: "Abspielposition" }).press("ArrowRight");
  // Only the new place is asked for, not the broken one again
  await expect.poll(() => streams).toEqual([expect.stringMatching(/start=1\d(\.\d+)?&/)]);
  await expect(dialog.getByRole("button", { name: /Pause/ })).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.locator("video")).toBeVisible();
});

test("Vorschau: Erneut versuchen verliert den Fokus nicht", async ({ page }) => {
  const dialog = await open(page, "truehd");
  await dialog.getByRole("button", { name: "Erneut versuchen" }).press("Enter");
  await expect(dialog.getByRole("slider", { name: "Abspielposition" })).toBeFocused();
});

test("Vorschau: eine neue Zielstelle bleibt stehen, wenn der vorige Sprung fertig wird", async ({ page }) => {
  const dialog = await open(page, "dts");
  await expect.poll(() => dialog.locator("video").evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1);
  const streams: string[] = [];
  page.on("request", (r) => r.url().includes("/stream") && streams.push(new URL(r.url()).search));
  const first = await hold(page);
  const line = dialog.getByRole("slider", { name: "Abspielposition" });
  await line.press("ArrowRight");
  await first.answered;
  await line.press("End");
  first.release();
  await expect.poll(() => streams.length).toBe(1);
  // From the end (1:29) ten seconds back
  await line.press("ArrowLeft");
  await expect.poll(() => streams.length).toBe(2);
  expect(streams[1]).toMatch(/start=(79|80)(\.\d+)?&/);
});

test("Vorschau: beim Laden steht es da, Pause gilt schon, und der Dialog behält seine Höhe", async ({ page }) => {
  const dialog = await open(page, "dts");
  const video = dialog.locator("video");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth)).toBeGreaterThan(0);
  await expect(dialog.getByRole("status")).toBeEmpty();
  const height = async () => (await dialog.boundingBox())?.height;
  const before = await height();

  const held = Promise.withResolvers<void>();
  await page.route("**/stream?**", async (route) => {
    await held.promise;
    await route.continue();
  });
  await dialog.getByRole("slider", { name: "Abspielposition" }).press("End");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBe(0);
  await expect(dialog.getByRole("status")).toHaveText("Lädt …");
  expect(await height()).toBe(before);
  await dialog.getByRole("button", { name: /Pause/ }).click();
  held.resolve();
  await expect(dialog.getByRole("status")).toBeEmpty();
  await expect(dialog.getByRole("button", { name: /Abspielen/ })).toBeVisible();
  expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
});

test("Vorschau: ein Bild, das der Browser nicht kennt, wird gemeldet statt schwarz zu bleiben", async ({ page }) => {
  const dialog = await open(page, "eac3");
  await expect(dialog.getByRole("alert")).toContainText("Dieser Browser kennt das Bildformat dieser Datei nicht");
  await expect(dialog.locator("video")).toHaveCount(0);
  await expect(dialog.getByText("umgewandelt, das Bild bleibt unverändert")).toHaveCount(0);
});

test("Vorschau: nach dem Ende beginnt Abspielen von vorn", async ({ page }) => {
  const dialog = await open(page, "ac3");
  const streams: string[] = [];
  await expect(dialog.getByRole("button", { name: /Abspielen/ })).toBeVisible({ timeout: 15_000 });
  await dialog.getByRole("slider", { name: "Abspielposition" }).press("End");
  page.on("request", (r) => r.url().includes("/stream") && streams.push(new URL(r.url()).search));
  await expect.poll(() => streams.at(-1)).toMatch(/start=89&/);
  await expect(dialog.getByRole("button", { name: /Abspielen/ })).toBeVisible({ timeout: 15_000 });
  await dialog.getByRole("button", { name: /Abspielen/ }).click();
  await expect.poll(() => streams.at(-1)).toMatch(/start=0&/);
});

test("Vorschau: auf schmalen Bildschirmen passt die Fehlermeldung in ihren Kasten", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const dialog = await open(page, "truehd");
  const alert = dialog.getByRole("alert");
  await expect(alert).toBeVisible();
  const [box, text, button] = await Promise.all(
    [alert, alert.locator("p"), alert.getByRole("button").last()].map(async (l) => (await l.boundingBox())!),
  );
  expect(text!.y).toBeGreaterThanOrEqual(box!.y);
  expect(text!.x).toBeGreaterThanOrEqual(box!.x);
  expect(text!.x + text!.width).toBeLessThanOrEqual(box!.x + box!.width);
  expect(button!.y + button!.height).toBeLessThanOrEqual(box!.y + box!.height);
});

test("Vorschau: endet der alte Stream während eines Sprungs, spielt der neue trotzdem richtig", async ({ page }) => {
  const dialog = await open(page, "ac3");
  const video = dialog.locator("video");
  await loaded(video);
  const jump = await hold(page);
  await dialog.getByRole("slider", { name: "Abspielposition" }).press("ArrowRight");
  await jump.answered;
  await expect.poll(async () => (await state(video)).ended, { timeout: 10_000 }).toBe(true);
  jump.release();
  await expect.poll(() => state(video)).toMatchObject({ paused: false, src: expect.stringMatching(/start=1\d/) });
  await expect(dialog.getByRole("button", { name: /Pause/ })).toBeVisible({ timeout: 1000 });
});

test("Vorschau: scheitert der alte Stream während eines Sprungs, bleibt seine Meldung nicht stehen", async ({ page }) => {
  const dialog = await open(page, "tta");
  await loaded(dialog.locator("video"));
  const jump = await hold(page);
  await dialog.getByRole("slider", { name: "Abspielposition" }).press("ArrowRight");
  await jump.answered;
  await expect(dialog.getByRole("alert")).toBeVisible({ timeout: 15_000 });
  jump.release();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.locator("video")).toBeVisible();
});

test("Vorschau: bricht die Umwandlung mitten im Film ab, wird das gemeldet, und die Stelle bleibt", async ({ page }) => {
  const dialog = await open(page, "tta");
  await loaded(dialog.locator("video"));
  await expect(dialog.getByRole("alert")).toContainText("Wiedergabe nicht möglich", { timeout: 15_000 });
  await page.waitForTimeout(300);
  expect(Number(await dialog.getByRole("slider", { name: "Abspielposition" }).inputValue())).toBeGreaterThan(1);
});

test("Vorschau: sind alle Plätze belegt, bleibt die Stelle im Film", async ({ page }) => {
  const dialog = await open(page, "mlp");
  const line = dialog.getByRole("slider", { name: "Abspielposition" });
  await expect.poll(async () => Number(await line.inputValue()), { timeout: 10_000 }).toBeGreaterThan(1);
  // Three other viewers
  await page.evaluate(async () => {
    const others = [0, 1, 2].map((i) => fetch(`/api/library/files/1/stream?audio=aac&start=0&viewer=other${i}`));
    (window as { others?: Response[] }).others = await Promise.all(others);
  });
  await dialog.getByRole("button", { name: /Pause/ }).click();
  const before = Number(await line.inputValue());
  await line.press("PageUp");
  await expect(dialog.getByRole("alert")).toContainText("zu viele");
  await page.waitForTimeout(300);
  expect(Number(await line.inputValue())).toBeGreaterThanOrEqual(before);
});

test("Vorschau: Pause beim Nachladen lässt „Lädt“ nicht stehen", async ({ page }) => {
  const dialog = await open(page, "wma");
  const video = dialog.locator("video");
  await loaded(video);
  await expect(dialog.getByRole("status")).toHaveText("Lädt …", { timeout: 10_000 });
  await dialog.getByRole("button", { name: /Pause/ }).click();
  await expect.poll(async () => (await state(video)).ready, { timeout: 15_000 }).toBeGreaterThan(2);
  await expect(dialog.getByRole("status")).toBeEmpty();
});

test("Vorschau: verweigert der Browser den Start, steht „Abspielen“ auf dem Knopf", async ({ page }) => {
  await page.addInitScript(() => {
    HTMLMediaElement.prototype.play = () => Promise.reject(new DOMException("no", "NotAllowedError"));
    Object.defineProperty(HTMLMediaElement.prototype, "autoplay", { set() {}, get: () => false });
    const set = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name, value) {
      if (name.toLowerCase() !== "autoplay") set.call(this, name, value);
    };
  });
  const dialog = await open(page, "dts");
  const video = dialog.locator("video");
  await loaded(video);
  expect((await state(video)).paused).toBe(true);
  await expect(dialog.getByRole("button", { name: /Abspielen/ })).toBeVisible();
});

test("Spuren: gelesen wird mit dem ffprobe aus NAMARR_FFPROBE", async ({ page }) => {
  await login(page);
  await page.goto(`/library/${ids.dts}`);
  await page.getByRole("button", { name: /^Spuren ansehen/ }).click();
  await expect(page.getByText(/MP2/i)).toBeVisible();
});
