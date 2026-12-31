import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { msg, partialOf, replaceFile } from "@namarr/core";
import {
  type Db,
  getChecksum,
  getHeardSegments,
  getLibraryFileById,
  listOperations,
  openDatabase,
  saveChecksum,
  setSettings,
  setTrackStep,
  trackSteps,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listBackups } from "~/server/backups.server";
import { EventBus } from "~/server/events.server";
import { IntroService, type IntroState } from "~/server/intro.server";
import { JobService } from "~/server/jobs.server";
import { recordNewVersion, TracksService } from "~/server/tracks.server";
import { join, music, talk, toFile } from "../../../packages/core/test/intro-sound.ts";
import { FFMPEG, FFPROBE, hasFfmpeg, probeAll } from "../../../packages/core/test/tracks-helpers.ts";

let tmp: string;
let db: Db;
let jobs: JobService;
let tracks: TracksService;
let intro: IntroService;
const log = { info: () => {}, error: () => {} };
const restored = vi.fn<(files: string[]) => void>();
const renamedBack = vi.fn<(ops: unknown[]) => void>();

function service(ffmpeg = FFMPEG) {
  return new IntroService({ db, log, ffmpeg, ffprobe: FFPROBE, tracks: () => tracks });
}

beforeEach(async () => {
  vi.clearAllMocks();
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-intro-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: path.join(tmp, "tv"), name: "tv", kind: "series" }] });
  await fs.mkdir(season(), { recursive: true });
  const bus = new EventBus();
  jobs = new JobService({
    db,
    bus,
    provider: () => new DemoProvider(),
    log,
    onUndone: renamedBack,
    onVersionsRestored: (files) => {
      restored(files);
      void tracks.reread(files);
    },
  });
  tracks = new TracksService({
    db,
    bus,
    log,
    ffprobe: FFPROBE,
    inFileQueue: (work) => jobs.inFileQueue(work),
    changed: () => {},
    refresh: async () => {},
    chaptersChanged: (ids) => intro.reread(ids),
  });
  intro = service();
});
afterEach(async () => {
  intro.stop();
  await fs.rm(tmp, { recursive: true, force: true });
});

const season = () => path.join(tmp, "tv/Show/Season 01");
const listing = async () => (await fs.readdir(season())).sort();

let titleId: number;
/** A season of three: something else at the start, the same 30 s of music, then talk. */
async function episodes(names = ["mkv", "mkv", "mkv"]) {
  titleId = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: "1",
    kind: "series",
    title: "Show",
    year: 2020,
    rootFolder: path.join(tmp, "tv"),
  }).id;
  const theme = music(1, 30);
  const ids: number[] = [];
  for (const [i, ext] of names.entries()) {
    const file = path.join(season(), `Show S01E0${i + 1}.${ext}`);
    await toFile(file, join(talk(100 + i, 8 + 11 * i), theme, talk(200 + i, 120 - 11 * i)));
    const row = upsertLibraryFile(db, { titleId, season: 1, episode: i + 1, path: file, size: (await fs.stat(file)).size });
    ids.push(row.id);
  }
  return ids;
}

async function searched(): Promise<IntroState> {
  await intro.start(titleId, 1);
  await vi.waitFor(() => expect(intro.get(titleId)!.state).not.toBe("running"), { timeout: 30_000, interval: 100 });
  return intro.get(titleId)!;
}

describe.skipIf(!hasFfmpeg)("Vorspann finden", { timeout: 60_000 }, () => {
  it("findet ihn je Folge, schreibt die angehakten und macht es rückgängig", async () => {
    const ids = await episodes();
    const state = await searched();
    expect(state.state).toBe("done");
    for (const [i, row] of state.rows.entries()) {
      expect(row.intro?.sure).toBe(true);
      expect(Math.abs(row.intro!.start - (8 + 11 * i))).toBeLessThan(2);
      expect(Math.abs(row.intro!.end - (38 + 11 * i))).toBeLessThan(2);
      expect(row.scan).toMatchObject({ keptIntro: false });
    }
    // Kept for players, also after a restart
    const first = await fs.stat(getLibraryFileById(db, ids[0]!)!.path);
    const kept = getHeardSegments(db, first.size, Math.round(first.mtimeMs));
    expect(kept?.intro).toEqual({ start: state.rows[0]!.intro!.start, end: state.rows[0]!.intro!.end, sure: true });
    // Searching changes nothing
    expect(await listing()).toEqual(["Show S01E01.mkv", "Show S01E02.mkv", "Show S01E03.mkv"]);
    expect(listOperations(db)).toEqual([]);

    const file = getLibraryFileById(db, ids[0]!)!.path;
    const before = await fs.readFile(file);
    intro.write(titleId, [{ fileId: ids[0]!, intro: { start: 8, end: 38 } }]);
    await jobs.idle();
    expect(tracks.list()).toMatchObject([{ kind: "chapters", state: "done" }]);
    const chapters = (await probeAll(file)).chapters.map((c) => c.tags?.title);
    expect(chapters).toEqual(["Cold Open", "Opening", "Episode"]);
    expect(listOperations(db)).toMatchObject([{ action: "chapters", toPath: file }]);
    expect(getLibraryFileById(db, ids[0]!)!.size).toBe((await fs.stat(file)).size);
    expect(await listBackups(db)).toHaveLength(1);
    expect(intro.get(titleId)!.rows[0]!.scan).toMatchObject({ keptIntro: true });

    await jobs.undo({ operationIds: [listOperations(db)[0]!.id] });
    expect((await fs.readFile(file)).equals(before)).toBe(true);
    // Read again in the background
    await vi.waitFor(() => expect(intro.get(titleId)!.rows[0]!.scan).toMatchObject({ keptIntro: false }));
    expect(await listing()).toHaveLength(3);
  });

  it("nimmt nach dem Schreiben eine neue Prüfsumme und nach dem Rückgängigmachen wieder die alte", async () => {
    const ids = await episodes();
    await searched();
    const file = getLibraryFileById(db, ids[0]!)!.path;
    const st = await fs.stat(file);
    const known = { algorithm: "sha256", value: "old", size: st.size, mtime: Math.floor(st.mtimeMs), inode: st.ino };
    saveChecksum(db, file, known);
    intro.write(titleId, [{ fileId: ids[0]!, intro: { start: 8, end: 38 } }]);
    await jobs.idle();
    // None until the file is read again; what was known goes with the backup
    expect(getChecksum(db, file)).toBeUndefined();
    const [op] = listOperations(db);
    expect(getChecksum(db, op!.backupPath!)).toMatchObject({ value: "old" });
    await jobs.undo({ operationIds: [op!.id] });
    expect(getChecksum(db, file)).toMatchObject(known);
  });

  it("schreibt Vorspann und Abspann, auch wenn der Abspann erst angehakt wird, während der Vorspann noch wartet", async () => {
    const ids = await episodes();
    await searched();
    let go = () => {};
    void jobs.inFileQueue(() => new Promise<void>((resolve) => (go = resolve)));
    await new Promise((r) => setTimeout(r, 50));
    intro.write(titleId, [{ fileId: ids[0]!, intro: { start: 8, end: 38 } }]);
    intro.write(titleId, [{ fileId: ids[0]!, credits: { start: 100, end: 120 } }]);
    go();
    await jobs.idle();
    const names = (await probeAll(getLibraryFileById(db, ids[0]!)!.path)).chapters.map((c) => c.tags?.title);
    expect(names).toContain("Opening");
    expect(names).toContain("Ending");
    expect(listOperations(db)).toHaveLength(1);
  });

  it("nimmt Vorspann und Abspann, nacheinander geschrieben, nur in der richtigen Folge zurück", async () => {
    const ids = await episodes();
    await searched();
    const file = getLibraryFileById(db, ids[0]!)!.path;
    const before = await fs.readFile(file);
    intro.write(titleId, [{ fileId: ids[0]!, intro: { start: 8, end: 38 } }]);
    await jobs.idle();
    intro.write(titleId, [{ fileId: ids[0]!, credits: { start: 100, end: 120 } }]);
    await jobs.idle();
    const [second, first] = listOperations(db).sort((a, b) => b.id - a.id);
    expect((await jobs.undo({ operationIds: [first!.id] })).failed).toHaveLength(1);
    await jobs.undo({ operationIds: [second!.id] });
    await jobs.undo({ operationIds: [first!.id] });
    expect((await fs.readFile(file)).equals(before)).toBe(true);
  });

  it.each(["vorwärts", "rückwärts"])("nimmt Kapitel und entfernte Spur auf einmal zurück (%s)", async (order) => {
    const ids = await episodes();
    await searched();
    const file = getLibraryFileById(db, ids[0]!)!.path;
    execFileSync(FFMPEG, ["-v", "error", "-y", "-i", file, "-map", "0:a", "-map", "0:a", "-c", "copy", `${file}.two.mkv`]);
    await fs.rename(`${file}.two.mkv`, file);
    const before = await fs.readFile(file);
    await intro.reread([ids[0]!]);
    intro.write(titleId, [{ fileId: ids[0]!, intro: { start: 8, end: 38 } }]);
    await jobs.idle();
    const [look] = await tracks.preview([ids[0]!]);
    tracks.start([{ fileId: ids[0]!, remove: [1], seen: (look as { seen: string }).seen }]);
    await jobs.idle();
    const operationIds = listOperations(db)
      .map((o) => o.id)
      .sort((a, b) => (order === "vorwärts" ? a - b : b - a));
    expect(operationIds).toHaveLength(2);
    expect((await jobs.undo({ operationIds })).failed).toEqual([]);
    expect((await fs.readFile(file)).equals(before)).toBe(true);
    expect(await listing()).toHaveLength(3);
  });

  it("nimmt Kapitel und neue Untertitel-Zeiten zusammen zurück, ohne dass es als Umbenennen zählt", async () => {
    const ids = await episodes();
    await searched();
    const file = getLibraryFileById(db, ids[0]!)!.path;
    const before = await fs.readFile(file);
    const srt = file.replace(/mkv$/, "de.srt");
    await fs.writeFile(srt, "alt");
    await fs.writeFile(partialOf(srt), "neu");
    const retimed = await replaceFile(srt, partialOf(srt), { retimed: { digest: createHash("sha256").update("neu").digest("hex") } });
    recordNewVersion(db, retimed);
    intro.write(titleId, [{ fileId: ids[0]!, intro: { start: 8, end: 38 } }]);
    await jobs.idle();
    const operationIds = listOperations(db).map((o) => o.id);
    expect(operationIds).toHaveLength(2);
    expect((await jobs.undo({ operationIds })).failed).toEqual([]);
    expect((await fs.readFile(file)).equals(before)).toBe(true);
    expect(await fs.readFile(srt, "utf8")).toBe("alt");
    expect(renamedBack).toHaveBeenCalledWith([]);
    expect(restored).toHaveBeenCalledWith([file]);
  });

  it("nennt bei einer Doppelfolge beide Nummern", async () => {
    await episodes(["mkv", "mkv"]);
    const path = `${season()}/Show S01E01.mkv`;
    upsertLibraryFile(db, { titleId, season: 1, episode: 1, episodeEnd: 2, path, size: (await fs.stat(path)).size });
    const state = await searched();
    expect(state.rows[0]).toMatchObject({ episode: 1, episodeEnd: 2 });
  });

  it("schreibt eine seither geänderte Datei nicht", async () => {
    const ids = await episodes();
    await searched();
    const file = getLibraryFileById(db, ids[1]!)!.path;
    await fs.utimes(file, new Date(), new Date(Date.now() - 100_000));
    intro.write(titleId, [{ fileId: ids[1]!, intro: { start: 19, end: 49 } }]);
    await jobs.idle();
    expect(tracks.list()).toMatchObject([{ state: "failed", reason: msg("tracks_refused_changed") }]);
    expect(listOperations(db)).toEqual([]);
  });

  it("sagt, dass andere Container nicht gehen, und hört sie nicht an", async () => {
    await episodes(["mkv", "mkv", "mp4"]);
    const state = await searched();
    expect(state.rows[2]).toMatchObject({ refused: msg("intro_refused_container") });
    expect(state.rows[2]!.intro).toBeUndefined();
  });

  it("braucht zwei MKV-Folgen", async () => {
    await episodes(["mkv", "mp4"]);
    await expect(intro.start(titleId, 1)).rejects.toThrow(msg("intro_error_few"));
  });

  it("sagt, wenn ffmpeg fehlt", async () => {
    await episodes();
    intro = service(path.join(tmp, "no-ffmpeg"));
    await expect(intro.start(titleId, 1)).rejects.toThrow(msg("intro_error_noFfmpeg"));
  });

  it("lässt sich abbrechen und sucht nur eine Staffel auf einmal", async () => {
    await episodes();
    await intro.start(titleId, 1);
    await expect(intro.start(titleId, 1)).rejects.toThrow(msg("intro_error_busy"));
    intro.close(titleId);
    expect(intro.get(titleId)!.state).toBe("cancelled");
    expect(() => intro.write(titleId, [{ fileId: 1, intro: { start: 1, end: 20 } }])).toThrow(msg("intro_error_gone"));
    intro.close(titleId);
    expect(intro.get(titleId)).toBeUndefined();
  });

  it("räumt nach einem Absturz beim Schreiben auf und trägt Kapitel in den Verlauf ein", async () => {
    await episodes(["mkv", "mkv"]);
    const file = path.join(season(), "Show S01E01.mkv");
    await fs.copyFile(file, partialOf(file));
    await replaceFile(file, partialOf(file), { onStep: (step) => setTrackStep(db, file, { ...step, chapters: true }) });
    await tracks.recover();
    expect(listOperations(db)).toMatchObject([{ action: "chapters" }]);
    expect(trackSteps(db)).toEqual([]);
  });
});
