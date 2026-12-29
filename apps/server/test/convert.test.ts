import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { conversionPartOf, replaceFile, scan } from "@namarr/core";
import {
  createJob,
  type Db,
  getLibraryFileById,
  insertItems,
  listConversions,
  listEncodeSpeeds,
  listOperations,
  openDatabase,
  setConversion,
  setFileMedia,
  setSettings,
  updateJob,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { estimatedSize } from "~/lib/library-savings";
import { listBackups } from "~/server/backups.server";
import { type ConvertDeps, ConvertService } from "~/server/convert.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { LibraryService } from "~/server/library.server";
import { TracksService } from "~/server/tracks.server";
import { canEncode, FFPROBE, makeFfmpeg, makeLarge } from "../../../packages/core/test/convert-helpers.ts";

let tmp: string;
let db: Db;
let jobs: JobService;
let services: ConvertService[];
let service: ConvertService;
let stub: Awaited<ReturnType<typeof makeFfmpeg>>;
const changed = vi.fn<(titleIds: number[]) => void>();
const refresh = vi.fn(async () => {});
const log = { info: () => {}, warn: () => {}, error: () => {} };
const choice = { format: "h265", quality: "balanced" } as const;

const movies = () => path.join(tmp, "movies");
const film = (name = "Film.mkv") => path.join(movies(), name);
const listing = async () => (await fs.readdir(movies())).sort();

function make(deps: Partial<ConvertDeps> = {}) {
  const made = new ConvertService({
    db,
    bus: new EventBus(),
    log,
    ffmpeg: stub.ffmpeg,
    ffprobe: FFPROBE,
    inFileQueue: (work) => jobs.inFileQueue(work),
    settleFirst: () => jobs.settleFirst(),
    changed,
    refresh,
    pollMs: 50,
    ...deps,
  });
  services.push(made);
  return made;
}

const media = (more = {}) => ({
  size: 0,
  mtime: 0,
  // Estimates go by this; what is converted is read from the file
  duration: 0.1,
  resolution: "1080p",
  videoCodec: "H.264",
  width: 320,
  height: 180,
  frameRate: 25,
  audio: [],
  subtitles: [],
  ...more,
});

async function add(name = "Film.mkv", more = {}) {
  const file = film(name);
  await makeLarge(file);
  const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: name, kind: "movie", title: name, rootFolder: movies() });
  const row = upsertLibraryFile(db, { titleId: title.id, path: file, size: (await fs.stat(file)).size });
  setFileMedia(db, row, media(more), []);
  return row.id;
}
const states = () => listConversions(db).map((c) => c.state);
const settled = (expected: string[]) => expect.poll(states, { timeout: 30_000, interval: 50 }).toEqual(expected);
const pid = () =>
  expect
    .poll(
      () =>
        fs.stat(path.join(tmp, "pid")).then(
          () => true,
          () => false,
        ),
      { timeout: 20_000 },
    )
    .toBe(true);

beforeEach(async () => {
  vi.clearAllMocks();
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-queue-")));
  await fs.mkdir(movies(), { recursive: true });
  stub = await makeFfmpeg(tmp);
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: movies(), name: "movies", kind: "movies" }] });
  jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => new DemoProvider(),
    log,
    // As the server wires it
    onUndone: (ops) => library.syncUndoneOperations(ops),
    onVersionsRestored: (files) => void tracks.reread(files),
  });
  const library = new LibraryService({ db, bus: new EventBus(), jobs, provider: () => new DemoProvider(), log, changed: () => {} });
  const tracks = new TracksService({
    db,
    bus: new EventBus(),
    log,
    ffprobe: FFPROBE,
    inFileQueue: (work) => jobs.inFileQueue(work),
    changed,
    refresh,
  });
  services = [];
  service = make();
});

afterEach(async () => {
  for (const s of services) await s.stop();
  await fs.rm(tmp, { recursive: true, force: true });
});

describe.skipIf(!canEncode || process.platform === "win32")("Warteschlange zum Umwandeln", () => {
  it("wandelt eine Datei nach der anderen um, mit Verlauf, Sicherung und neuer Größe", async () => {
    const [first, second] = [await add(), await add("Zweiter.mkv")];
    const size = getLibraryFileById(db, first)!.size;
    expect(await service.add([first, second], choice)).toMatchObject({ queued: 2, skipped: [] });
    await settled(["done", "done"]);
    const now = (await fs.stat(film())).size;
    expect(now).toBeLessThan(size * 0.9);
    expect(getLibraryFileById(db, first)!.size).toBe(now);
    expect(listConversions(db)[0]).toMatchObject({ newSize: now, progress: 1, step: null });
    expect(listOperations(db).map((o) => o.action)).toEqual(["convert", "convert"]);
    expect(await listBackups(db)).toMatchObject([{ replaced: true }, { replaced: true }]);
    expect((await listing()).filter((f) => f.startsWith("."))).toEqual([]);
    expect(changed).toHaveBeenCalled();
    expect(refresh).toHaveBeenCalled();
    // What this machine took is kept for the next estimate
    expect(listEncodeSpeeds(db)).toMatchObject([{ format: "h265", quality: "balanced", source: "conversion" }]);
    expect((await service.estimates(second)).choices["h265-balanced"]!.seconds).toBeDefined();
  }, 90_000);

  it("Rückgängig bringt das Original zurück, bei MP4 auch unter seinem Namen in der Mediathek", async () => {
    const id = await add("Film.mp4");
    const before = await fs.readFile(film("Film.mp4"));
    await service.add([id], choice);
    await settled(["done"]);
    expect(getLibraryFileById(db, id)!.path).toBe(film());
    expect(await jobs.undo({ operationIds: [listOperations(db)[0]!.id] })).toMatchObject({ undone: 1 });
    await expect.poll(() => getLibraryFileById(db, id)).toMatchObject({ path: film("Film.mp4"), size: before.length });
    expect(await listing()).toEqual(["Film.mp4"]);
    expect((await fs.readFile(film("Film.mp4"))).equals(before)).toBe(true);
  }, 90_000);

  it("sagt nach dem Umwandeln, ob das Original noch da ist, ob sein Löschen Platz bringt und ob es zurück ist", async () => {
    const [plain, shared] = [await add(), await add("Zweiter.mkv")];
    await fs.link(film("Zweiter.mkv"), path.join(tmp, "seeding.mkv"));
    await service.add([plain, shared], choice);
    await settled(["done", "done"]);
    const operations = listOperations(db);
    const of = async () => (await service.list()).items.map((i) => i.original);
    const id = (name: string) => operations.find((o) => o.toPath === film(name))!.id;
    expect(await of()).toEqual([
      { operationId: id("Film.mkv"), shared: false },
      { operationId: id("Zweiter.mkv"), shared: true },
    ]);
    await jobs.deleteBackups({ operationIds: [id("Film.mkv")] });
    await jobs.undo({ operationIds: [id("Zweiter.mkv")] });
    expect(await of()).toEqual([undefined, undefined]);
    expect((await service.list()).items.map((i) => i.undone)).toEqual([false, true]);
  }, 90_000);

  it("listet die Dateien sofort aus der Mediathek, ohne eine zu lesen, und reiht ohne ffprobe ein", async () => {
    const [dv, gone, unread] = [await add("DV.mkv", { hdr: "DV" }), await add("Weg.mkv"), await add("Neu.mkv")];
    setFileMedia(db, getLibraryFileById(db, unread)!, null, []);
    await fs.rm(film("Weg.mkv"));
    // Any call of ffprobe would fail
    service = make({ ffprobe: path.join(tmp, "no-ffprobe") });
    service.pause();
    const { files } = service.listed([dv, gone, unread, 999], choice);
    expect(files.map((f) => [f.file, f.blocked ?? false, f.estimate !== undefined])).toEqual([
      ["DV.mkv", true, false],
      ["Weg.mkv", false, true],
      ["Neu.mkv", false, false],
      ["", true, false],
    ]);
    expect(await service.add([unread], choice)).toMatchObject({ queued: 1 });
    // Once queued, it says so
    expect(service.listed([unread], choice).files[0]).toMatchObject({ queued: true });
  }, 90_000);

  it("die Liste kennt, was die Prüfung aus einer noch nicht gelesenen Datei erfahren hat", async () => {
    const id = await add("Neu.mkv");
    setFileMedia(db, getLibraryFileById(db, id)!, null, []);
    service.pause();
    expect(service.listed([id], choice).files[0]!.estimate).toBeUndefined();
    const [looked] = (await service.preview([id], choice)).files;
    expect(looked!.estimate).toBeDefined();
    expect(service.listed([id], choice).files[0]!.estimate).toBe(looked!.estimate);
  }, 90_000);

  it("lässt aus, was nicht geht oder sich nicht lohnt, und sagt warum", async () => {
    const dv = await add("DV.mkv", { hdr: "DV" });
    const good = await add();
    // Its estimate is what it has
    const tiny = await add("Klein.mkv", { resolution: "2160p", duration: 2 });
    const preview = await service.preview([dv, good, tiny, 999], choice);
    expect(preview.files.map((f) => f.skip)).toEqual([
      expect.stringContaining("sample_refused_dolbyVision"),
      undefined,
      expect.stringContaining("convert_skip_small"),
      expect.stringContaining("common_notFound"),
    ]);
    await stub.mode("hang");
    await service.add([good], choice);
    expect(await service.add([good, dv], choice)).toMatchObject({
      queued: 0,
      skipped: [
        { fileId: good, reason: expect.stringContaining("convert_skip_queued") },
        { fileId: dv, reason: expect.stringContaining("dolbyVision") },
      ],
    });
    await service.cancel();
  }, 90_000);

  it("eine Datei, die sich geändert hat, verschwunden ist oder deren Ordner fehlt, hält die anderen nicht auf", async () => {
    const [changedId, gone, fine] = [await add("A.mkv"), await add("B.mkv"), await add("C.mkv")];
    service.pause();
    await service.add([changedId, gone, fine], choice);
    await fs.appendFile(film("A.mkv"), "more");
    await fs.rm(film("B.mkv"));
    const before = await fs.readFile(film("A.mkv"));
    service.resume();
    await settled(["failed", "failed", "done"]);
    expect(listConversions(db).map((c) => c.reason)).toEqual([
      expect.stringContaining("tracks_refused_changed"),
      expect.stringContaining("sample_refused_missing"),
      null,
    ]);
    expect((await fs.readFile(film("A.mkv"))).equals(before)).toBe(true);
  }, 90_000);

  it("eine verschwundene Mediathek: wartet, nichts angefasst, und macht weiter, wenn sie wieder da ist", async () => {
    const id = await add();
    service.pause();
    await service.add([id], choice);
    await fs.rename(movies(), `${movies()}-away`);
    // As an unmounted drive leaves it: the folder, empty
    await fs.mkdir(movies());
    service.resume();
    await service.tick();
    expect(states()).toEqual(["queued"]);
    expect(await listing()).toEqual([]);
    await fs.rmdir(movies());
    await fs.rename(`${movies()}-away`, movies());
    await service.tick();
    await settled(["done"]);
  }, 90_000);

  it("ein gelöschter Film, dessen Ordner nun leer ist, wartet nicht ewig: er ist nicht mehr da", async () => {
    await fs.mkdir(film("Film (2020)"));
    const id = await add("Film (2020)/Film.mkv");
    await fs.writeFile(film("Anderes.txt"), "x");
    service.pause();
    await service.add([id], choice);
    await fs.rm(film("Film (2020)/Film.mkv"));
    service.resume();
    await settled(["failed"]);
    expect(listConversions(db)[0]!.reason).toContain("sample_refused_missing");
  }, 90_000);

  it("im Zweifel wartet er: eine leere oder fehlende Mediathek ist nicht eingehängt, und ein fehlender Ordner auch nicht gelöscht", async () => {
    await fs.mkdir(film("Film (2020)"));
    const id = await add("Film (2020)/Film.mkv");
    service.pause();
    await service.add([id], choice);
    await fs.rm(film("Film (2020)/Film.mkv"));
    // Nothing else in the library: it could be the empty folder of an unmounted drive
    await fs.rmdir(film("Film (2020)"));
    service.resume();
    await service.tick();
    expect(states()).toEqual(["queued"]);
    await fs.rmdir(movies());
    await service.tick();
    expect(states()).toEqual(["queued"]);
    // Filled, but without the film's folder
    await fs.mkdir(movies());
    await fs.writeFile(film("Anderes.txt"), "x");
    await service.tick();
    expect(states()).toEqual(["queued"]);
  }, 90_000);

  it("ein getötetes ffmpeg und eine volle Platte lassen das Original und nichts Halbes", async () => {
    const id = await add();
    const before = await fs.readFile(film());
    await stub.mode("killed");
    await service.add([id], choice);
    await settled(["failed"]);
    service = make({ freeSpace: async () => 1024 ** 2 });
    await service.add([id], choice);
    await settled(["failed", "failed"]);
    expect(listConversions(db)[1]!.reason).toContain("tracks_error_noSpace");
    expect(await listing()).toEqual(["Film.mkv"]);
    expect((await fs.readFile(film())).equals(before)).toBe(true);
  }, 90_000);

  it("Abbrechen hält die laufende an, räumt auf und geht zur nächsten", async () => {
    const [first, second] = [await add(), await add("Zweiter.mkv")];
    await stub.mode("hang");
    await service.add([first, second], choice);
    await pid();
    await stub.mode("");
    await service.cancel([listConversions(db)[0]!.id]);
    await settled(["cancelled", "done"]);
    expect((await listing()).filter((f) => f.startsWith("."))).toEqual([]);
  }, 90_000);

  it("Abbrechen antwortet sofort, auch wenn der Tausch hinter einer langen Kopie wartet", async () => {
    const id = await add();
    const before = await fs.readFile(film());
    let release = () => {};
    const copying = jobs.inFileQueue(() => new Promise<void>((resolve) => (release = resolve)));
    let waits = false;
    service = make({
      inFileQueue: (work) => {
        waits = true;
        return jobs.inFileQueue(work);
      },
    });
    await service.add([id], choice);
    await expect.poll(() => waits, { timeout: 30_000 }).toBe(true);
    await expect(Promise.race([service.cancel().then(() => "answered"), new Promise((r) => setTimeout(r, 2000, "waits"))])).resolves.toBe(
      "answered",
    );
    expect(states()).toEqual(["cancelled"]);
    release();
    await copying;
    await service.stop();
    expect(states()).toEqual(["cancelled"]);
    expect(await listing()).toEqual(["Film.mkv"]);
    expect((await fs.readFile(film())).equals(before)).toBe(true);
  }, 90_000);

  it("hat beim Tausch gerade ein Auftrag die Datei in Arbeit, wartet es und tauscht danach", async () => {
    const id = await add();
    const job = createJob(db, {
      kind: "watch",
      sourcePaths: ["/elsewhere"],
      config: { mode: "media", action: "test", conflictPolicy: "skip" },
    });
    let asked = 0;
    service = make({
      busyMs: 50,
      inFileQueue: (work) => {
        // A job takes the file up while it is being converted, and lets it go after the third try
        if (++asked === 1) {
          insertItems(db, [{ jobId: job.id, sourcePath: film(), state: "ready" }]);
          updateJob(db, job.id, { status: "executing" });
        }
        if (asked === 3) updateJob(db, job.id, { status: "done" });
        return jobs.inFileQueue(work);
      },
      settleFirst: undefined,
    });
    await service.add([id], choice);
    await expect.poll(() => states()[0], { timeout: 30_000 }).not.toMatch(/queued|running/);
    expect(listConversions(db)[0]).toMatchObject({ state: "done", reason: null });
    expect(asked).toBe(3);
    expect(listOperations(db)).toHaveLength(1);
  }, 90_000);

  it("Pause hält an, Weiter macht fertig", async () => {
    const id = await add();
    service.pause();
    await service.add([id], choice);
    await service.tick();
    expect(states()).toEqual(["queued"]);
    expect(await service.list()).toMatchObject({ waiting: "paused" });
    service.resume();
    await settled(["done"]);
  }, 90_000);

  it("nach einem Neustart: die halbe Datei verschwindet und die Umwandlung beginnt von vorn", async () => {
    const id = await add();
    service.pause();
    await service.add([id], choice);
    const [row] = listConversions(db);
    setConversion(db, row!.id, { state: "running", progress: 0.4 });
    await fs.writeFile(conversionPartOf(film()), "half");
    service = make();
    await service.start();
    expect(await listing()).toEqual(["Film.mkv"]);
    expect(states()).toEqual(["queued"]);
    service.resume();
    await settled(["done"]);
  }, 90_000);

  it("nach einem Neustart: ein fertiger Tausch kommt in Verlauf und Mediathek", async () => {
    const id = await add("Film.mp4");
    service.pause();
    await service.add([id], choice);
    const [row] = listConversions(db);
    await fs.writeFile(conversionPartOf(film("Film.mp4")), "new");
    await replaceFile(film("Film.mp4"), conversionPartOf(film("Film.mp4")), {
      to: film(),
      onStep: (step) => setConversion(db, row!.id, { state: "running", step }),
    });
    service = make();
    await service.start();
    expect(states()).toEqual(["done"]);
    expect(getLibraryFileById(db, id)).toMatchObject({ path: film(), size: 3 });
    expect(listOperations(db)).toMatchObject([{ action: "convert", fromPath: film("Film.mp4"), toPath: film() }]);
  }, 90_000);

  it("nach einem Neustart ohne jede der Dateien: ein Fehler, der sich wegräumen lässt", async () => {
    const id = await add();
    service.pause();
    await service.add([id], choice);
    const [row] = listConversions(db);
    const step = { file: film(), part: conversionPartOf(film()), backup: `${film()}.namarr-bak-1`, size: 3 };
    setConversion(db, row!.id, { state: "running", step });
    // Something else in the folder: an empty one could be a drive that is not mounted
    await fs.writeFile(film("Anderes.txt"), "x");
    await fs.rm(film());
    service = make();
    await service.start();
    expect(states()).toEqual(["failed"]);
    await service.hide([row!.id]);
    expect(states()).toEqual([]);
  }, 90_000);

  it("beim Beenden bleibt die laufende für den nächsten Start in der Warteschlange", async () => {
    const id = await add();
    await stub.mode("hang");
    await service.add([id], choice);
    await pid();
    await service.stop();
    expect(await listing()).toEqual(["Film.mkv"]);
    await stub.mode("");
    service = make();
    await service.start();
    await settled(["done"]);
  }, 90_000);

  it("die Datei in Arbeit zählt beim Einlesen der Mediathek nicht mit", async () => {
    await add();
    await fs.writeFile(conversionPartOf(film()), "x".repeat(1000));
    const found = await scan(movies());
    expect(found.files.map((f) => path.basename(f.path))).toEqual(["Film.mkv"]);
  });

  it("misst nicht, während etwas spielt, und sonst einmal", async () => {
    await add();
    let busy = true;
    service = make({ busy: () => busy });
    await service.benchmark();
    expect(listEncodeSpeeds(db)).toEqual([]);
    busy = false;
    await service.benchmark();
    expect(listEncodeSpeeds(db).map((s) => `${s.format} ${s.source}`)).toEqual(["h265 benchmark", "av1 benchmark"]);
  }, 90_000);

  it("die Lager-Seite und der Dialog schätzen gleich", async () => {
    const id = await add("Gross.mkv");
    const row = { ...getLibraryFileById(db, id)!, size: 20e9, media: media({ duration: 5400 }) };
    upsertLibraryFile(db, { titleId: row.titleId, path: row.path, size: row.size });
    setFileMedia(db, row, row.media, []);
    expect((await service.estimates(id)).choices["h265-balanced"]!.size).toBe(estimatedSize(row));
  });
});
