import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { partialOf, replaceFile } from "@namarr/core";
import {
  createJob,
  type Db,
  getLibraryFileById,
  getSettings,
  insertItems,
  insertOperation,
  listOperations,
  openDatabase,
  setSettings,
  setTrackStep,
  trackSteps,
  updateJob,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listBackups } from "~/server/backups.server";
import { EventBus, type NamarrEvent } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { TracksService } from "~/server/tracks.server";
import { FFPROBE, hasFfmpeg, makeVideo } from "../../../packages/core/test/tracks-helpers.ts";

let tmp: string;
let db: Db;
let jobs: JobService;
let tracks: TracksService;
let events: NamarrEvent[];
const changed = vi.fn<(titleIds: number[]) => void>();
const refresh = vi.fn(async () => {});
const restored = vi.fn<(files: string[]) => void>();
const undone = vi.fn();
const log = { info: () => {}, error: () => {} };

beforeEach(async () => {
  vi.clearAllMocks();
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-remove-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: path.join(tmp, "movies"), name: "movies", kind: "movies" }] });
  await fs.mkdir(path.join(tmp, "movies/Film (2020)"), { recursive: true });
  const bus = new EventBus();
  events = [];
  bus.subscribe((e) => events.push(e));
  jobs = new JobService({ db, bus, provider: () => new DemoProvider(), log, onVersionsRestored: restored, onUndone: undone });
  tracks = new TracksService({
    db,
    bus,
    log,
    ffprobe: FFPROBE,
    inFileQueue: (work) => jobs.inFileQueue(work),
    changed,
    refresh,
  });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

const film = (name = "Film (2020).mkv") => path.join(tmp, "movies/Film (2020)", name);
const listing = async () => (await fs.readdir(path.dirname(film()))).sort();

function inLibrary(file: string, size: number) {
  const title = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: "1",
    kind: "movie",
    title: "Film",
    year: 2020,
    rootFolder: path.join(tmp, "movies"),
  });
  return upsertLibraryFile(db, { titleId: title.id, path: file, size });
}

describe("Reste nach einem Abbruch des Servers", () => {
  const prepare = async () => {
    await fs.writeFile(film(), "the old version");
    await fs.writeFile(partialOf(film()), "new");
    return inLibrary(film(), 15);
  };

  it("eine halbe Datei verschwindet beim Start", async () => {
    await prepare();
    setTrackStep(db, film(), { file: film(), part: partialOf(film()) });
    await tracks.recover();
    expect(await listing()).toEqual(["Film (2020).mkv"]);
    expect(trackSteps(db)).toEqual([]);
  });

  it("ein fertiger Tausch kommt in den Verlauf, mit der Größe in die Mediathek", async () => {
    const row = await prepare();
    await replaceFile(film(), partialOf(film()), { onStep: (step) => setTrackStep(db, film(), step) });
    await tracks.recover();
    expect(listOperations(db)).toMatchObject([{ action: "tracks", toPath: film(), jobId: null }]);
    expect(getLibraryFileById(db, row.id)!.size).toBe(3);
    expect(trackSteps(db)).toEqual([]);
    await tracks.recover();
    expect(listOperations(db)).toHaveLength(1);
  });

  it("ein Laufwerk, das fehlt: der Merker wartet", async () => {
    const gone = path.join(tmp, "unmounted/a.mkv");
    setTrackStep(db, gone, { file: gone, part: partialOf(gone) });
    await tracks.recover();
    expect(trackSteps(db)).toHaveLength(1);
  });

  it("die Merker stehen nicht in den Einstellungen", () => {
    setTrackStep(db, film(), { file: film(), part: partialOf(film()) });
    expect(Object.keys(getSettings(db))).not.toContain("trackSteps");
  });
});

describe("Nur Dateien der Mediathek", () => {
  const preview = async (fileId: number) => (await tracks.preview([fileId]))[0];

  it("unbekannte Nummer", async () => {
    expect(await preview(7)).toMatchObject({ refused: expect.stringContaining("tracks_refused_gone") });
  });

  it("außerhalb der Ordner der Einstellungen, auch beim Entfernen", async () => {
    const outside = path.join(tmp, "elsewhere.mkv");
    await fs.writeFile(outside, "x");
    const row = inLibrary(outside, 1);
    expect(await preview(row.id)).toHaveProperty("refused");
    tracks.start([{ fileId: row.id, remove: [1], seen: "0".repeat(64) }]);
    await jobs.idle();
    expect(tracks.list()).toMatchObject([{ state: "failed" }]);
    expect(await fs.readFile(outside, "utf8")).toBe("x");
  });

  it("eine Datei, an der gerade ein Auftrag arbeitet, bleibt ihm", async () => {
    await fs.writeFile(film(), "x");
    const row = inLibrary(film(), 1);
    const job = createJob(db, { sourcePaths: [film()], config: { mode: "media", action: "move", conflictPolicy: "skip" }, kind: "watch" });
    insertItems(db, [{ jobId: job.id, sourcePath: film(), state: "ready" }]);
    updateJob(db, job.id, { status: "executing" });
    expect(await preview(row.id)).toMatchObject({ refused: expect.stringContaining("tracks_refused_busy") });
  });
});

describe.skipIf(!hasFfmpeg)("Spuren in der Mediathek entfernen", () => {
  async function ready() {
    setSettings(db, { keepLanguages: ["de"] });
    const file = await makeVideo(path.dirname(film()), "Film (2020).mkv");
    const row = inLibrary(file, (await fs.stat(file)).size);
    const [preview] = await tracks.preview([row.id]);
    if (!preview || "refused" in preview) throw new Error("refused");
    return { file, row, choice: { fileId: row.id, remove: preview.suggested, seen: preview.seen } };
  }

  it("Vorschau, Entfernen, Verlauf, Sicherung und Rückgängig", async () => {
    const { file, row, choice } = await ready();
    // German stays, the English commentary is special, French goes
    expect(choice.remove).toEqual([3]);
    const before = await fs.readFile(file);

    tracks.start([choice]);
    tracks.start([choice]);
    expect(tracks.list()).toHaveLength(1);
    await jobs.idle();

    const size = (await fs.stat(file)).size;
    expect(tracks.list()).toMatchObject([{ state: "done", progress: 1, saved: before.length - size }]);
    expect(getLibraryFileById(db, row.id)!.size).toBe(size);
    expect(changed).toHaveBeenCalledWith([row.titleId]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.type === "tracks.progress")).toBe(true);
    expect(trackSteps(db)).toEqual([]);
    const [op] = listOperations(db);
    expect(op).toMatchObject({ action: "tracks", fromPath: file, toPath: file, jobId: null });
    expect(await listBackups(db)).toMatchObject([{ path: op!.backupPath, replaced: true, size: before.length }]);

    // Subtitles fetched afterwards belong to the video in either version
    const subtitle = film("Film (2020).en.srt");
    await fs.writeFile(subtitle, "sub");
    const st = await fs.stat(subtitle);
    const download = { action: "download", fromPath: "opensubtitles:1", toPath: subtitle, size: st.size, inode: st.ino, createdDirs: [] };
    insertOperation(db, download);

    expect(await jobs.undo({ operationIds: [op!.id] })).toMatchObject({ undone: 1, failed: [] });
    expect((await fs.readFile(file)).equals(before)).toBe(true);
    expect(restored).toHaveBeenCalledWith([file]);
    expect(undone).toHaveBeenCalledWith([]);
    expect(await listing()).toEqual(["Film (2020).en.srt", "Film (2020).mkv"]);

    await tracks.reread([file]);
    expect(getLibraryFileById(db, row.id)!.size).toBe(before.length);
  });

  it("scheitert es, steht der Grund an der Datei und nichts bleibt liegen", async () => {
    const { file, choice } = await ready();
    const before = await fs.readFile(file);
    tracks.start([{ ...choice, remove: [1, 2, 3] }]);
    await jobs.idle();
    expect(tracks.list()).toMatchObject([{ state: "failed", reason: expect.stringContaining("tracks_refused_lastAudio") }]);
    expect((await fs.readFile(file)).equals(before)).toBe(true);
    expect(await listing()).toEqual(["Film (2020).mkv"]);
    expect(trackSteps(db)).toEqual([]);
    expect(listOperations(db)).toEqual([]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("Abbrechen, auch während eine Datei noch wartet", async () => {
    const { choice } = await ready();
    let go = () => {};
    void jobs.inFileQueue(() => new Promise<void>((resolve) => (go = resolve)));
    tracks.start([choice]);
    tracks.cancel();
    await new Promise((resolve) => setImmediate(resolve));
    go();
    await jobs.idle();
    expect(tracks.list()).toMatchObject([{ state: "cancelled" }]);
    expect(await listing()).toEqual(["Film (2020).mkv"]);
  });
});
