import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { msg } from "@namarr/core";
import {
  type Db,
  getHeardSegments,
  listOperations,
  openDatabase,
  replaceIntroDbSegments,
  setFileMedia,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IntroService, seasonsWithoutIntro } from "~/server/intro.server";
import { join, music, talk, toFile } from "../../../packages/core/test/intro-sound.ts";
import { FFMPEG, FFPROBE, hasFfmpeg } from "../../../packages/core/test/tracks-helpers.ts";

let tmp: string;
let db: Db;
let intro: IntroService;
const log = { info: () => {}, error: () => {} };
const service = () =>
  new IntroService({
    db,
    log,
    ffmpeg: FFMPEG,
    ffprobe: FFPROBE,
    tracks: () => {
      throw new Error("nothing is written");
    },
  });

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-intro-all-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: path.join(tmp, "tv"), name: "tv", kind: "series" }] });
  intro = service();
});
afterEach(async () => {
  intro.stop();
  await fs.rm(tmp, { recursive: true, force: true });
});

const series = (name: string) =>
  upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: name,
    kind: "series",
    title: name,
    year: 2020,
    imdbId: name,
    rootFolder: path.join(tmp, "tv"),
  }).id;

/** What a scan and a look into the file leave in the library. */
async function add(titleId: number, season: number, episode: number, file: string, media = {}) {
  const st = await fs.stat(file).catch(() => ({ size: 1000 + episode, mtimeMs: 1000 }));
  const row = upsertLibraryFile(db, { titleId, season, episode, path: file, size: st.size });
  const looked = { size: st.size, mtime: Math.round(st.mtimeMs), duration: 160, audio: [], subtitles: [], ...media };
  setFileMedia(db, row, looked, null);
  return row;
}

const chapter = { segmentChapters: [{ kind: "intro" as const, start: 10, end: 40 }] };

describe("Staffeln ohne Vorspann-Zeit", () => {
  const file = (name: string, episode: number, ext = "mkv") => path.join(tmp, "tv", name, `E0${episode}.${ext}`);

  it("nimmt nur die mit zwei MKV-Folgen, von denen einer die Zeit fehlt", async () => {
    const open = series("tt1");
    await add(open, 1, 1, file("a", 1), chapter);
    await add(open, 1, 2, file("a", 2));
    // Only one MKV
    await add(open, 2, 1, file("b", 1));
    await add(open, 2, 2, file("b", 2, "mp4"));
    // All have chapters
    await add(open, 3, 1, file("c", 1), chapter);
    await add(open, 3, 2, file("c", 2), chapter);
    // All known to IntroDB
    const known = series("tt2");
    await add(known, 1, 1, file("d", 1));
    await add(known, 1, 2, file("d", 2));
    replaceIntroDbSegments(
      db,
      [1, 2].map((episode) => ({ imdbId: "tt2", season: 1, episode, segment: "intro", startMs: 10_000, endMs: 40_000 })),
    );
    expect(seasonsWithoutIntro(db)).toEqual([{ titleId: open, season: 1 }]);
  });

  it("zählt eine Staffel mit fehlendem Laufwerk und merkt sie sich nicht", async () => {
    const id = series("tt1");
    await add(id, 1, 1, file("a", 1));
    await add(id, 1, 2, file("a", 2));
    await add(id, 2, 1, file("b", 1));
    await add(id, 2, 2, file("b", 2));
    await intro.startAll();
    await vi.waitFor(() => expect(intro.allStatus()).toMatchObject({ running: false }));
    // ffmpeg is not needed to get this far, only to be there
    expect(intro.allStatus()).toEqual({ running: false, cancelled: false, season: 2, total: 2, failed: 2 });
    expect(seasonsWithoutIntro(db)).toHaveLength(2);
  });
});

describe.skipIf(!hasFfmpeg)("Fehlende Vorspanne suchen", { timeout: 60_000 }, () => {
  const folder = (season: number) => path.join(tmp, `tv/Show/Season 0${season}`);

  /** Two episodes that share 30 s of music. */
  async function season(titleId: number, n: number) {
    await fs.mkdir(folder(n), { recursive: true });
    const theme = music(n, 30);
    for (const episode of [1, 2]) {
      const file = path.join(folder(n), `E0${episode}.mkv`);
      await toFile(file, join(talk(n * 10 + episode, 8 * episode), theme, talk(n * 20 + episode, 110 - 8 * episode)));
      await add(titleId, n, episode, file);
    }
  }

  const done = () => vi.waitFor(() => expect(intro.allStatus()).toMatchObject({ running: false }), { timeout: 40_000, interval: 100 });
  const bytes = async (n: number) =>
    Promise.all(
      (await fs.readdir(folder(n))).sort().map(async (f) => [f, (await fs.readFile(path.join(folder(n), f))).toString("base64")]),
    );
  const heard = async (n: number, episode: number) => {
    const st = await fs.stat(path.join(folder(n), `E0${episode}.mkv`));
    return getHeardSegments(db, st.size, Math.round(st.mtimeMs));
  };

  it("geht trotz einer kaputten Staffel alle durch, ändert nichts und sucht Gehörtes nicht noch einmal", async () => {
    const id = series("tt1");
    await fs.mkdir(folder(1), { recursive: true });
    for (const episode of [1, 2]) {
      const file = path.join(folder(1), `E0${episode}.mkv`);
      await fs.writeFile(file, `broken ${episode}`);
      await add(id, 1, episode, file);
    }
    await season(id, 2);
    const before = await bytes(2);
    await intro.startAll();
    await expect(intro.startAll()).rejects.toThrow(msg("intro_error_busy"));
    await expect(intro.start(id, 2)).rejects.toThrow(msg("intro_error_busy"));
    await done();
    expect(intro.allStatus()).toEqual({ running: false, cancelled: false, season: 2, total: 2, failed: 1 });
    expect((await heard(2, 1))?.intro).toMatchObject({ sure: expect.any(Boolean) });
    // No list to look at, nothing written
    expect(intro.get(id)).toBeUndefined();
    expect(await bytes(2)).toEqual(before);
    expect(listOperations(db)).toEqual([]);

    // Also after a restart
    intro = service();
    expect(seasonsWithoutIntro(db)).toEqual([{ titleId: id, season: 1 }]);
  });

  it("merkt sich auch, wenn nichts gefunden wurde, und sucht eine ersetzte Datei wieder", async () => {
    const id = series("tt1");
    await fs.mkdir(folder(1), { recursive: true });
    for (const episode of [1, 2]) {
      const file = path.join(folder(1), `E0${episode}.mkv`);
      await toFile(file, talk(episode, 100));
      await add(id, 1, episode, file);
    }
    await intro.startAll();
    await done();
    expect(await heard(1, 1)).toMatchObject({ intro: null });
    expect(seasonsWithoutIntro(db)).toEqual([]);
    await intro.startAll();
    expect(intro.allStatus()).toMatchObject({ running: false, total: 0 });

    const file = path.join(folder(1), "E02.mkv");
    await toFile(file, talk(9, 90));
    await add(id, 1, 2, file);
    expect(seasonsWithoutIntro(db)).toHaveLength(1);
  });

  it("lässt sich abbrechen und macht beim nächsten Mal weiter", async () => {
    const id = series("tt1");
    await season(id, 1);
    await season(id, 2);
    await intro.startAll();
    intro.cancelAll();
    expect(intro.allStatus()).toMatchObject({ running: false, cancelled: true });
    expect(seasonsWithoutIntro(db)).toHaveLength(2);
    await intro.startAll();
    await done();
    expect(intro.allStatus()).toMatchObject({ cancelled: false, season: 2, total: 2, failed: 0 });
    expect(seasonsWithoutIntro(db)).toEqual([]);
  });
});
