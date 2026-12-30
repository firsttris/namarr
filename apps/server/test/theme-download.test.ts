import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  type Db,
  getLibraryTitle,
  listOperations,
  openDatabase,
  setSettings,
  setThemeState,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { THEMES_PER_DAY, ThemeDownloads } from "~/server/theme-download.server";
import { type Fetched, fetchSound, missingTool, type Tools, whyNot } from "~/server/ytdlp.server";

const NOW = Date.parse("2026-12-30T12:00:00Z");
const DAY = 24 * 3600_000;
const ID = "abcdefghijk";

let tmp: string;
let db: Db;
let now: number;

const p = (...parts: string[]) => path.join(tmp, ...parts);
async function write(file: string, content = "x", mode?: number) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content, { mode });
  return file;
}
const read = (file: string) => fs.readFile(file, "utf8").catch(() => undefined);

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-themes-")));
  await fs.mkdir(p("movies"));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: p("movies"), name: "Movies", kind: "movies" }], themeDownload: true });
  now = NOW;
  next = 0;
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

let next = 0;
async function film({ tmdbId = true, folder = true } = {}) {
  const n = ++next;
  const title = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: String(n),
    tmdbId: tmdbId ? String(n) : null,
    kind: "movie",
    title: `Film ${n}`,
    rootFolder: p("movies"),
  });
  const file = await write(folder ? p("movies", `Film ${n}`, `Film ${n}.mkv`) : p("movies", `Film ${n}.mkv`));
  upsertLibraryFile(db, { titleId: title.id, path: file, size: 1 });
  return { id: title.id, song: path.join(path.dirname(file), "theme.mp3") };
}

const log = { info: () => {}, warn: () => {}, error: () => {} };

function downloads(answers: (videoId: string) => Fetched = () => ({ ok: true, data: Buffer.from("song") }), link?: () => unknown) {
  const jobs = new JobService({ db, bus: new EventBus(), provider: () => undefined, log, notify: async () => {} });
  const fetched: string[] = [];
  const looked: string[] = [];
  const pauses: number[] = [];
  const service = new ThemeDownloads({
    db,
    log,
    tools: { ytdlp: "yt-dlp", ffmpeg: "ffmpeg", qjs: "qjs" },
    work: p("work"),
    inFileQueue: (work) => jobs.inFileQueue(work),
    theme: async (_kind, id) => {
      looked.push(id);
      return link ? (link() as string | undefined) : `https://www.youtube.com/watch?v=${ID}`;
    },
    fetch: async (videoId) => {
      fetched.push(videoId);
      return answers(videoId);
    },
    missing: async () => undefined,
    pause: async (ms) => {
      pauses.push(ms);
    },
    now: () => now,
  });
  return { service, jobs, fetched, looked, pauses };
}

describe("Titelmusik laden", () => {
  it("legt theme.mp3 neben den Titel, einen nach dem anderen mit Pause, und steht im Verlauf zum Rückgängigmachen", async () => {
    const [a, b] = [await film(), await film()];
    const { service, jobs, fetched, pauses } = downloads();
    await service.run();
    expect(fetched).toEqual([ID, ID]);
    expect(pauses).toEqual([60_000]);
    expect([await read(a.song), await read(b.song)]).toEqual(["song", "song"]);
    const [op] = listOperations(db);
    expect(op).toMatchObject({ action: "download", fromPath: `youtube.com/watch?v=${ID}` });
    expect(getLibraryTitle(db, a.id)!.themeState).toBe("done");
    expect(await service.status()).toMatchObject({ have: 2, missing: 0, failed: 0 });

    // Taken back, it is not fetched again
    expect((await jobs.undo({ operationIds: listOperations(db).map((o) => o.id) })).failed).toEqual([]);
    expect(await read(a.song)).toBeUndefined();
    now += 1000 * DAY;
    await service.run();
    expect(fetched).toHaveLength(2);
  });

  it("nur wenn eingeschaltet, mit TMDB-ID, in einen eigenen Ordner und nie über eine vorhandene", async () => {
    const own = await film();
    const loose = await film({ folder: false });
    await film({ tmdbId: false });
    const has = await film();
    await write(path.join(path.dirname(has.song), "theme.flac"), "mine");
    const there = await film();
    await write(there.song, "mine");

    setSettings(db, { themeDownload: false });
    const { service, fetched, looked } = downloads();
    await service.run();
    expect(looked).toEqual([]);

    setSettings(db, { themeDownload: true });
    await service.run();
    expect(looked).toEqual(["1"]);
    expect(fetched).toEqual([ID]);
    expect(await read(own.song)).toBe("song");
    expect(await read(loose.song)).toBeUndefined();
    expect(await read(there.song)).toBe("mine");
    expect(await read(has.song)).toBeUndefined();
  });

  it("fragt ohne Eintrag, bei verschwundenem Video und nach einem Fehler erst nach langer Zeit wieder", async () => {
    const a = await film();
    let link: string | undefined;
    const none = downloads(undefined, () => link);
    await none.service.run();
    expect(none.fetched).toEqual([]);
    expect(getLibraryTitle(db, a.id)!.themeState).toBe("none");
    now += 59 * DAY;
    await none.service.run();
    expect(none.looked).toHaveLength(1);
    now += 2 * DAY;
    link = `https://www.youtube.com/watch?v=${ID}`;
    const gone = downloads(
      () => ({ ok: false, why: "gone", message: "Video unavailable" }),
      () => link,
    );
    await gone.service.run();
    expect(getLibraryTitle(db, a.id)!.themeState).toBe("gone");
    expect(await gone.service.status()).toMatchObject({ have: 0, missing: 0, failed: 1 });
    now += 89 * DAY;
    await gone.service.run();
    expect(gone.fetched).toHaveLength(1);
  });

  it("hört eine Weile auf, wenn YouTube ablehnt, ohne den Titel als erledigt zu merken", async () => {
    const a = await film();
    await film();
    const { service, fetched } = downloads(() => ({ ok: false, why: "refused", message: "Sign in to confirm you're not a bot" }));
    await service.run();
    await service.run();
    expect(fetched).toHaveLength(1);
    expect(getLibraryTitle(db, a.id)!.themeState).toBeNull();
    expect((await service.status()).pausedUntil).toBe(NOW + 12 * 3600_000);
  });

  it("hört nach mehreren Fehlern hintereinander auf", async () => {
    for (let n = 0; n < 5; n++) await film();
    const { service, fetched } = downloads(() => ({ ok: false, why: "failed", message: "boom" }));
    await service.run();
    expect(fetched).toHaveLength(3);
  });

  it("lädt nichts für einen Ordner, der aus der Bibliothek hinausführt, und macht mit dem nächsten weiter", async () => {
    await fs.mkdir(p("elsewhere"));
    await fs.symlink(p("elsewhere"), p("movies", "Film 1"));
    await film();
    const second = await film();
    const { service, fetched } = downloads();
    await service.run();
    await service.run();
    expect(fetched).toEqual([ID]);
    expect(await read(second.song)).toBe("song");
  });

  it("merkt einen unerwarteten Fehler beim Titel und macht mit dem nächsten weiter", async () => {
    const [a, b] = [await film(), await film()];
    let calls = 0;
    const { service } = downloads(() => {
      if (++calls === 1) throw new Error("EACCES");
      return { ok: true, data: Buffer.from("song") };
    });
    await service.run();
    expect(getLibraryTitle(db, a.id)!.themeState).toBe("failed");
    expect(await read(b.song)).toBe("song");
  });

  it("wartet nicht wegen eines unlesbaren Eintrags von ThemerrDB mit allen anderen", async () => {
    const [a, b] = [await film(), await film()];
    let calls = 0;
    const { service } = downloads(undefined, () => {
      if (++calls === 1) return JSON.parse("<html>");
      return `https://www.youtube.com/watch?v=${ID}`;
    });
    await service.run();
    expect(getLibraryTitle(db, a.id)!.themeState).toBe("failed");
    expect(await read(b.song)).toBe("song");
  });

  it("ist über tausende schon gefragte Titel gleich hinweg", async () => {
    for (let n = 1; n <= 1500; n++) {
      const title = upsertLibraryTitle(db, {
        provider: "tmdb",
        externalId: String(n),
        tmdbId: String(n),
        kind: "movie",
        title: `Film ${n}`,
        rootFolder: p("movies"),
      });
      upsertLibraryFile(db, { titleId: title.id, path: p("movies", `Film ${n}`, "f.mkv"), size: 1 });
      setThemeState(db, title.id, "none", new Date(NOW));
    }
    const { service, looked } = downloads();
    const start = performance.now();
    await service.run();
    expect(performance.now() - start).toBeLessThan(1000);
    expect(looked).toEqual([]);
  }, 60_000);

  it("zählt für die Einstellungen nicht bei jedem Aufruf neu durch die Ordner", async () => {
    const a = await film();
    const { service } = downloads();
    expect(await service.status()).toMatchObject({ have: 0, missing: 1 });
    await write(a.song);
    expect(await service.status()).toMatchObject({ have: 0, missing: 1 });
    now += 6 * 60_000;
    expect(await service.status()).toMatchObject({ have: 1, missing: 0 });
  });

  it("lädt am Tag nur eine begrenzte Zahl", async () => {
    for (let n = 0; n < 3; n++) await film();
    const { service, fetched } = downloads();
    for (let n = 0; n < THEMES_PER_DAY - 1; n++) {
      const old = await film({ folder: false });
      setThemeState(db, old.id, "done", new Date(NOW - 3600_000));
    }
    await service.run();
    expect(fetched).toHaveLength(1);
    expect((await service.status()).waiting).toBe(true);
  });
});

/** A stand-in for yt-dlp: notes how it was called and does what `body` says. */
const stub = async (body: string): Promise<Tools> => ({
  ytdlp: await write(
    p("bin/yt-dlp"),
    `#!/bin/sh\nif [ "$2" = "--version" ]; then echo 2026.12.12; exit 0; fi\nprintf '%s\\n' "$@" > "${p("args")}"\necho "$HOME" > "${p("home")}"\n${body}\n`,
    0o755,
  ),
  ffmpeg: "true",
  qjs: "true",
});

describe("yt-dlp aufrufen", () => {
  it("ohne Konfiguration des Rechners, nur mit der ID hinter `--`, in einem eigenen Ordner, der wieder geht", async () => {
    const tools = await stub("printf song > theme.mp3");
    const got = await fetchSound(tools, ID, p("work"));
    expect(got).toEqual({ ok: true, data: Buffer.from("song") });
    const args = (await read(p("args")))!.trim().split("\n");
    expect(args[0]).toBe("--ignore-config");
    expect(args).toContain("--no-plugin-dirs");
    expect(args.slice(-2)).toEqual(["--", `https://www.youtube.com/watch?v=${ID}`]);
    expect((await read(p("home")))!.startsWith(p("work", "fetch-"))).toBe(true);
    expect(await fs.readdir(p("work"))).toEqual([]);
  });

  it("gibt nichts weiter, was keine Video-ID ist", async () => {
    const tools = await stub("printf song > theme.mp3");
    for (const bad of ["--exec=rm", "abc", "https://x", `${ID}x`]) expect((await fetchSound(tools, bad, p("work"))).ok).toBe(false);
    expect(await read(p("args"))).toBeUndefined();
  });

  it("bricht nach der Zeit ab, auch was es gestartet hat, und meldet, wenn nichts herauskam", async () => {
    const slow = await stub(`sleep 30 & echo $! > "${p("child")}"; wait`);
    expect(await fetchSound(slow, ID, p("work"), 300)).toMatchObject({ ok: false, why: "failed", message: "Took too long" });
    const child = Number(await read(p("child")));
    await expect.poll(() => read(`/proc/${child}/stat`).then((s) => !s || s.includes(") Z "))).toBe(true);
    expect(await fetchSound(await stub("exit 0"), ID, p("work"))).toMatchObject({ ok: false, why: "failed" });
  });

  it("unterscheidet Ablehnung, verschwundenes Video und Fehler", async () => {
    const tools = await stub('echo "ERROR: [youtube] x: Sign in to confirm you’re not a bot" >&2; exit 1');
    expect(await fetchSound(tools, ID, p("work"))).toMatchObject({ ok: false, why: "refused" });
    expect(whyNot("ERROR: HTTP Error 429: Too Many Requests")).toBe("refused");
    expect(whyNot("ERROR: [youtube] x: Video unavailable")).toBe("gone");
    expect(whyNot("ERROR: [youtube] x: Private video. Sign in")).toBe("gone");
    expect(whyNot("ERROR: Sign in to confirm your age")).toBe("gone");
    expect(whyNot("ERROR: unable to download: timed out")).toBe("failed");
  });

  it("sagt, was fehlt", async () => {
    const tools = await stub("");
    expect(await missingTool(tools, p("work"))).toBeUndefined();
    expect(await missingTool({ ...tools, ytdlp: p("nothing") }, p("work"))).toBe("ytdlp");
    expect(await missingTool({ ...tools, ffmpeg: p("nothing") }, p("work"))).toBe("ffmpeg");
    const old = await write(p("bin/old"), "#!/bin/sh\necho 2025.04.30\n", 0o755);
    expect(await missingTool({ ...tools, ytdlp: old }, p("work"))).toBe("ytdlp-old");
  });
});
