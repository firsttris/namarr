import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { conversionPartOf, replaceFile } from "@namarr/core";
import {
  createJob,
  type Db,
  getLibraryFileById,
  insertItems,
  insertOperation,
  listConversions,
  listOperations,
  openDatabase,
  setConversion,
  setFileMedia,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

const dots = async () => (await listing()).filter((f) => f.startsWith("."));
const half = async (name = "Film.mkv") => {
  const id = await add(name);
  service.pause();
  await service.add([id], choice);
  return { id, row: listConversions(db).at(-1)! };
};

describe.skipIf(!canEncode || process.platform === "win32")("Befunde der Prüfung: Warteschlange", () => {
  it("ein veralteter Eintrag unter dem neuen Namen verhindert weder Verlauf noch Ergebnis", async () => {
    const id = await add("Film.mp4");
    upsertLibraryFile(db, { titleId: getLibraryFileById(db, id)!.titleId, path: film("Film.mkv"), size: 5 });
    await service.add([id], choice);
    await expect.poll(() => states()[0], { timeout: 30_000 }).not.toMatch(/queued|running/);
    await service.tick();
    expect(listOperations(db)).toHaveLength(1);
    expect(states()).toEqual(["done"]);
  }, 60_000);

  it("zweimal gleichzeitig aufgeräumt steht der Tausch einmal im Verlauf", async () => {
    const { row } = await half();
    await fs.writeFile(conversionPartOf(film()), "new");
    await replaceFile(film(), conversionPartOf(film()), { onStep: (step) => setConversion(db, row.id, { state: "running", step }) });
    service = make();
    await Promise.all([service.start(), service.tick()]);
    expect(listOperations(db)).toHaveLength(1);
  }, 60_000);

  it("ein Eintrag mit offenem Tausch lässt sich nicht wegräumen, bevor das Laufwerk wieder da ist", async () => {
    const { row } = await half();
    const before = await fs.readFile(film());
    const step = { file: film(), part: conversionPartOf(film()), backup: `${film()}.namarr-bak-1`, size: 3 };
    await fs.writeFile(step.part, "new");
    await fs.rename(film(), step.backup);
    setConversion(db, row.id, { state: "running", step });
    await fs.rename(movies(), `${movies()}-away`);
    service = make();
    await service.start();
    service.hide([row.id]);
    await fs.rename(`${movies()}-away`, movies());
    service = make();
    await service.start();
    expect(await listing()).toEqual(["Film.mkv"]);
    expect((await fs.readFile(film())).equals(before)).toBe(true);
  }, 60_000);

  it("nach Abbrechen ohne Laufwerk verschwindet die halbe Datei, sobald es wieder da ist", async () => {
    const id = await add();
    await stub.mode("hang");
    await service.add([id], choice);
    await pid();
    await fs.rename(movies(), `${movies()}-away`);
    await service.cancel();
    await fs.rename(`${movies()}-away`, movies());
    await service.tick();
    service = make();
    await service.start();
    expect(await dots()).toEqual([]);
  }, 60_000);

  it("nach einem Absturz ohne Laufwerk ebenso", async () => {
    const { row } = await half();
    setConversion(db, row.id, { state: "running" });
    await fs.writeFile(conversionPartOf(film()), "half");
    await fs.rename(movies(), `${movies()}-away`);
    service = make();
    await service.start();
    await fs.rename(`${movies()}-away`, movies());
    await service.tick();
    service = make();
    await service.start();
    expect(await dots()).toEqual([]);
  }, 60_000);

  it("eine ältere Sicherung bleibt nach dem Wechsel zu MKV keine letzte Kopie", async () => {
    const id = await add("Film.mp4");
    const [mp4, backupPath] = [film("Film.mp4"), `${film("Film.mp4")}.namarr-bak-1`];
    const st = await fs.stat(mp4);
    await fs.writeFile(backupPath, "an older version");
    insertOperation(db, {
      action: "tracks",
      fromPath: mp4,
      toPath: mp4,
      size: st.size,
      inode: st.ino,
      mtime: Math.floor(st.mtimeMs),
      backupPath,
      createdDirs: [],
      executedAt: new Date(),
    });
    await service.add([id], choice);
    await settled(["done"]);
    expect((await listBackups(db)).map((b) => b.replaced)).toEqual([true, true]);
  }, 60_000);

  it("Rückgängig kommt auch zu Ende, wenn es zwischen den beiden Schritten stehen blieb", async () => {
    const id = await add("Film.mp4");
    await service.add([id], choice);
    await settled(["done"]);
    const op = listOperations(db)[0]!;
    await fs.rename(op.backupPath!, film("Film.mp4"));
    expect(await jobs.undo({ operationIds: [op.id] })).toMatchObject({ undone: 1 });
    expect(await listing()).toEqual(["Film.mp4"]);
  }, 60_000);

  it("nach Rückgängig heißt die MP4 nicht falsch", async () => {
    const id = await add("Film.mp4");
    await service.add([id], choice);
    await settled(["done"]);
    await jobs.undo({ operationIds: listOperations(db).map((o) => o.id) });
    await expect.poll(() => getLibraryFileById(db, id)!.path).toBe(film("Film.mp4"));
    expect(getLibraryFileById(db, id)!.wrongTarget).toBeNull();
  }, 60_000);

  it("ein falscher Name bleibt nach dem Umwandeln bekannt", async () => {
    const id = await add("Film.mp4");
    const row = getLibraryFileById(db, id)!;
    upsertLibraryFile(db, { titleId: row.titleId, path: row.path, size: row.size, wrongTarget: film("Film (2020).mp4") });
    setFileMedia(db, row, media(), []);
    await service.add([id], choice);
    await settled(["done"]);
    expect(getLibraryFileById(db, id)!.wrongTarget).toBe(film("Film (2020).mkv"));
  }, 60_000);

  it("ein leerer Einhängepunkt verwirft keinen offenen Tausch", async () => {
    const { row } = await half();
    const before = await fs.readFile(film());
    const step = { file: film(), part: conversionPartOf(film()), backup: `${film()}.namarr-bak-1`, size: 3 };
    await fs.writeFile(step.part, "new");
    await fs.rename(film(), step.backup);
    setConversion(db, row.id, { state: "running", step });
    await fs.rename(movies(), `${movies()}-away`);
    await fs.mkdir(movies());
    service = make();
    await service.start();
    await fs.rmdir(movies());
    await fs.rename(`${movies()}-away`, movies());
    await service.tick();
    service = make();
    await service.start();
    expect(await listing()).toEqual(["Film.mkv"]);
    expect((await fs.readFile(film())).equals(before)).toBe(true);
  }, 60_000);

  for (const name of ["Film.mp4", "Film.mkv"]) {
    it(`die letzte Kopie eines anderen Films bleibt eine, auch nach dem Umwandeln (${name})`, async () => {
      const id = await add(name);
      const job = createJob(db, { sourcePaths: ["/dl"], config: { mode: "media", action: "move", conflictPolicy: "overwrite" } });
      const match = (film: string) => ({ best: { provider: "tmdb", kind: "movie", id: film, title: film }, episodes: [], candidates: [] });
      const [wrong, right] = insertItems(db, [
        { jobId: job.id, sourcePath: "/dl/a", state: "done", matchJson: match("1") },
        { jobId: job.id, sourcePath: "/dl/b", state: "done", matchJson: match("2") },
      ] as never);
      const other = film(`Eins${path.extname(name)}`);
      await fs.writeFile(`${other}.namarr-bak-1`, "the only copy of film 1");
      const st = await fs.stat(film(name));
      const common = {
        size: st.size,
        inode: st.ino,
        mtime: Math.floor(st.mtimeMs),
        jobId: job.id,
        createdDirs: [],
        executedAt: new Date(0),
      };
      insertOperation(db, {
        ...common,
        action: "move",
        fromPath: "/dl/a",
        toPath: other,
        backupPath: `${other}.namarr-bak-1`,
        jobItemId: wrong!.id,
      });
      insertOperation(db, { ...common, action: "rename", fromPath: other, toPath: film(name), backupPath: null, jobItemId: right!.id });
      const old = async () => (await listBackups(db)).find((b) => b.path === `${other}.namarr-bak-1`)!.replaced;
      expect(await old()).toBe(false);
      await service.add([id], choice);
      await settled(["done"]);
      expect(await old()).toBe(false);
    }, 60_000);
  }

  it("beim Start endet ein ffmpeg, das einen Absturz überlebt hat", async () => {
    const { row } = await half();
    setConversion(db, row.id, { state: "running" });
    const orphan = spawn("sh", ["-c", "sleep 60", "ffmpeg", "-f", "matroska", `file:${conversionPartOf(film())}`], {
      detached: true,
      stdio: "ignore",
    });
    const ended = new Promise((resolve) => orphan.once("exit", resolve));
    try {
      service = make();
      await service.start();
      await expect(Promise.race([ended.then(() => "ended"), new Promise((r) => setTimeout(r, 3000, "runs"))])).resolves.toBe("ended");
    } finally {
      orphan.kill("SIGKILL");
    }
  }, 60_000);
});
