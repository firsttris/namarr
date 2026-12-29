import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { MediaCandidate, MusicProvider, ProbeInfo } from "@namarr/core";
import { readTags, restoreTags, writeTags } from "@namarr/core/tags";
import {
  allItems,
  createWatchFolder,
  type Db,
  failInterruptedJobs,
  type JobConfig,
  knownSourcePaths,
  listJobs,
  listOperations,
  openDatabase,
  placedByNamarr,
  restoredByUndo,
  setSettings,
  type WatchOptions,
} from "@namarr/db";
import { CoverArtError, DemoMusicProvider, MusicOnlyProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteBackups, listBackups } from "~/server/backups.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { WatchService } from "~/server/watch.server";

/** `other`: files of this name lie on another drive; `full`: the partial file of a tag write finds no room. */
const disk = vi.hoisted(() => ({
  full: false,
  other: undefined as string | undefined,
  /** Once a partial file was made: what happens then. */
  written: undefined as ((part: string) => unknown) | undefined,
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const mocked = {
    ...real,
    open: async (file: string, flags?: string, mode?: number) => {
      const handle = await real.open(file, flags, mode);
      if (flags !== "wx" || !String(file).endsWith(".part")) return handle;
      const write = handle.writeFile.bind(handle);
      handle.writeFile = async (data: unknown) => {
        if (disk.full) throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
        await write(data as Uint8Array);
        await disk.written?.(String(file));
      };
      return handle;
    },
    rename: async (from: string, to: string) => {
      if (disk.other === path.basename(from)) throw Object.assign(new Error("EXDEV"), { code: "EXDEV" });
      await real.rename(from, to);
    },
  };
  return { ...mocked, default: mocked };
});

const RELEASE = "7a1b2c3d-1111-2222-3333-444455556666";
const GROUP = "7a1b2c3d-1111-2222-3333-000000000001";
const ARTIST = "7a1b2c3d-1111-2222-3333-000000000002";
const uuid = (n: number) => `7a1b2c3d-1111-2222-3333-10000000000${n}`;
const TITLES = ["Opening", "Morning Run", "Long Way Home", "Last Light"];
const NAMES = TITLES.map((t, i) => `0${i + 1} - ${t}`);
const ALBUM: MediaCandidate = {
  provider: "musicbrainz",
  id: RELEASE,
  kind: "album",
  title: "First Light",
  artist: "The Sample Band",
  year: 2019,
  date: "2019-05-03",
  releaseGroupId: GROUP,
  artistIds: [ARTIST],
  trackCount: 4,
  discCount: 1,
  ids: { musicbrainz: RELEASE },
  tracks: TITLES.map((title, i) => ({
    disc: 1,
    position: i + 1,
    title,
    lengthMs: 1000 * (i + 100),
    recordingId: uuid(i),
    trackId: uuid(i + 4),
  })),
};

class Music extends DemoMusicProvider implements MusicProvider {
  override async searchAlbum() {
    return [ALBUM];
  }
  override async album() {
    return ALBUM;
  }
}

const FIXTURE = path.join(import.meta.dirname, "../../../packages/core/test/fixtures/tags/rich.flac");
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);

let tmp: string;
let db: Db;
let jobs: JobService;
let covers: ReturnType<typeof vi.fn<NonNullable<ConstructorParameters<typeof JobService>[0]["coverArt"]>["front"]>>;
const p = (rel: string) => path.join(tmp, rel);
const SOURCE = "downloads/music/The Sample Band - First Light";
const TARGET = "media/music/The Sample Band/First Light (2019)";
const source = (n: number) => `${SOURCE}/${NAMES[n]}.flac`;
const target = (n: number) => `${TARGET}/${NAMES[n]}.flac`;
const bytes = (rel: string) => fs.readFile(p(rel));
const exists = (rel: string) =>
  fs.access(p(rel)).then(
    () => true,
    () => false,
  );
const titleOf = async (rel: string) => (await readTags(p(rel))).tags.title;

const probe = async (file: string): Promise<ProbeInfo | undefined> => {
  const n = NAMES.indexOf(path.basename(file, ".flac"));
  if (n < 0) return undefined;
  return {
    audio: [{ codec: "flac" }],
    duration: 100 + n,
    tags: { album: "First Light", artist: "The Sample Band", title: TITLES[n]!, track: `${n + 1}/4` },
  };
};

const config = (extra: Partial<JobConfig> = {}): JobConfig => ({
  mode: "media",
  media: "music",
  preset: "jellyfin",
  action: "move",
  conflictPolicy: "skip",
  targets: { music: p("media/music") },
  ...extra,
});

async function album(dir = SOURCE, extras: string[] = []) {
  await fs.mkdir(p(dir), { recursive: true });
  for (const name of NAMES) await fs.copyFile(FIXTURE, p(`${dir}/${name}.flac`));
  for (const extra of extras) await fs.writeFile(p(`${dir}/${extra}`), extra);
}

function service(
  write?: ConstructorParameters<typeof JobService>[0]["writeTags"],
  restore?: ConstructorParameters<typeof JobService>[0]["restoreTags"],
) {
  return new JobService({
    writeTags: write,
    restoreTags: restore,
    db,
    bus: new EventBus(),
    provider: () => new MusicOnlyProvider(new Music()),
    log: { info: () => {}, error: () => {} },
    notify: vi.fn(async () => {}),
    probe,
    coverArt: { front: covers },
  });
}

async function analyse(paths = ["downloads/music"], extra: Partial<JobConfig> = {}) {
  const job = await jobs.create({ paths: paths.map(p), config: config(extra) });
  await jobs.idle();
  return job.id;
}
const run = (job: number, options: Parameters<JobService["executeNow"]>[1] = {}) => jobs.executeNow(job, { tags: true, ...options });
const actions = (job: number) =>
  listOperations(db, { jobId: job })
    .map((o) => o.action)
    .reverse();
const errors = (job: number) => allItems(db, job).map((i) => i.error);

beforeEach(async () => {
  disk.full = false;
  disk.other = disk.written = undefined;
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-tags-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  covers = vi.fn(async () => ({ bytes: JPEG, type: "image/jpeg" as const }));
  jobs = service();
  await fs.mkdir(p("media/music"), { recursive: true });
  await fs.mkdir(p("downloads/music"), { recursive: true });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

const WRITTEN = {
  artist: ["The Sample Band"],
  albumArtist: ["The Sample Band"],
  album: "First Light",
  title: "Morning Run",
  track: 2,
  trackTotal: 4,
  date: "2019-05-03",
  recordingId: uuid(1),
  releaseTrackId: uuid(5),
  releaseId: RELEASE,
  releaseGroupId: GROUP,
  artistIds: [ARTIST],
  albumArtistIds: [ARTIST],
};

describe("Tags beim Umbenennen", () => {
  it("schreibt nichts, wenn niemand darum bittet", async () => {
    await album();
    const job = await analyse();
    await jobs.executeNow(job);
    expect(await bytes(target(0))).toEqual(await fs.readFile(FIXTURE));
    expect(actions(job)).toEqual(["move", "move", "move", "move"]);
    expect(covers).not.toHaveBeenCalled();
  });

  it("schreibt nach dem Verschieben am Ziel und nimmt es in die Historie", async () => {
    await album();
    const job = await analyse();
    await run(job);
    expect((await readTags(p(target(1)))).tags).toMatchObject(WRITTEN);
    // The disc is only written where there are several
    expect((await readTags(p(target(1)))).tags.discTotal).toBe(2);
    expect(errors(job)).toEqual([null, null, null, null]);
    expect(actions(job)).toEqual(["move", "tags", "move", "tags", "move", "tags", "move", "tags"]);
    const tags = listOperations(db, { jobId: job }).find((o) => o.action === "tags")!;
    expect(tags.fromPath).toBe(tags.toPath);
    expect(await exists(path.relative(tmp, tags.backupPath!))).toBe(true);
  });

  it("macht mit Rückgängig erst die Tags und dann das Verschieben rückgängig, Bit für Bit", async () => {
    await album();
    const job = await analyse();
    await run(job);
    expect((await jobs.undo({ jobId: job })).failed).toEqual([]);
    for (let n = 0; n < 4; n++) expect(await bytes(source(n))).toEqual(await fs.readFile(FIXTURE));
    expect(await exists(TARGET)).toBe(false);
    expect((await fs.readdir(p(SOURCE))).length).toBe(4);
  });

  it("nimmt einzeln nur die Tags zurück, oder mit dem Verschieben auch die Tags", async () => {
    await album();
    const job = await analyse();
    await run(job);
    const of = (action: string, n: number) =>
      listOperations(db, { jobId: job }).find((o) => o.action === action && o.toPath === p(target(n)))!;
    expect((await jobs.undo({ operationIds: [of("tags", 0).id] })).failed).toEqual([]);
    expect(await bytes(target(0))).toEqual(await fs.readFile(FIXTURE));
    expect(await titleOf(target(1))).toBe("Morning Run");
    expect((await jobs.undo({ operationIds: [of("move", 1).id] })).failed).toEqual([]);
    expect(await bytes(source(1))).toEqual(await fs.readFile(FIXTURE));
  });

  it("stellt die alten Tags auch her, wenn der Papierkorb geleert wurde", async () => {
    await album();
    const job = await analyse();
    await run(job);
    const trash = await listBackups(db);
    expect(trash.map((b) => [b.replaced, b.why])).toEqual(Array(4).fill([true, undefined]));
    expect((await deleteBackups(db, { operationIds: trash.map((b) => b.operationId) })).deleted).toBe(4);
    expect((await jobs.undo({ jobId: job })).failed).toEqual([]);
    for (let n = 0; n < 4; n++) expect(await bytes(source(n))).toEqual(await fs.readFile(FIXTURE));
    expect((await fs.readdir(p(SOURCE))).length).toBe(4);
  });

  it("überschreibt nichts, was danach geändert wurde", async () => {
    await album();
    const job = await analyse();
    await run(job);
    await writeTags(p(target(0)), { title: "Von Hand" });
    const before = await bytes(target(0));
    const result = await jobs.undo({ jobId: job });
    expect(result.failed.length).toBeGreaterThan(0);
    expect(await bytes(target(0))).toEqual(before);
    expect(await bytes(source(1))).toEqual(await fs.readFile(FIXTURE));
  });

  it("lässt den alten Stand im Papierkorb erst gehen, wenn die neue Datei noch da ist", async () => {
    await album();
    const job = await analyse();
    await run(job);
    await fs.rm(p(target(2)));
    const trash = await listBackups(db);
    expect(trash.filter((b) => b.why === "lastCopy")).toHaveLength(1);
    expect((await deleteBackups(db, { operationIds: trash.map((b) => b.operationId) })).deleted).toBe(3);
  });

  it("nennt einen Fehler beim Titel und lässt das Umbenennen stehen, wenn die Platte voll ist", async () => {
    await album();
    const job = await analyse();
    disk.full = true;
    await run(job);
    expect(allItems(db, job).map((i) => i.state)).toEqual(Array(4).fill("done"));
    for (const error of errors(job)) expect(error).toContain("tags_error_failed");
    expect(await bytes(target(0))).toEqual(await fs.readFile(FIXTURE));
    expect((await fs.readdir(p(TARGET))).length).toBe(4);
    expect(actions(job)).toEqual(Array(4).fill("move"));
  });

  it("überspringt eine Datei, die es nicht schreibt, mitten im Album und sagt warum", async () => {
    await album();
    // An ID3 tag in front that is no FLAC any more: namarr does not know the format
    await fs.writeFile(p(source(1)), "not audio at all".repeat(50));
    const job = await analyse();
    await run(job);
    expect(errors(job)[1]).toContain("tags_error_unsupported");
    expect(errors(job).filter(Boolean)).toHaveLength(1);
    expect(await titleOf(target(2))).toBe("Long Way Home");
    expect((await jobs.undo({ jobId: job })).failed).toEqual([]);
    expect((await fs.readdir(p(SOURCE))).length).toBe(4);
  });

  it("schreibt bei einem Stopp zwischen zwei Titeln den Rest beim nächsten Lauf", async () => {
    await album();
    const job = await analyse();
    let count = 0;
    disk.written = () => {
      if (++count === 2) void jobs.cancel(job);
    };
    await run(job);
    expect(allItems(db, job).filter((i) => i.state === "done")).toHaveLength(2);
    disk.written = undefined;
    await run(job);
    for (let n = 0; n < 4; n++) expect(await titleOf(target(n))).toBe(TITLES[n]);
    expect(actions(job).filter((a) => a === "tags")).toHaveLength(4);
  });

  it("trägt nach einem Absturz zwischen Tausch und Historie den Tausch nach", async () => {
    await album();
    const job = await analyse();
    // The process dies right after the new file took the old one's place: nothing after that happens
    let died!: () => void;
    const gone = new Promise<void>((resolve) => {
      died = resolve;
    });
    jobs = service(async (file, change, options) => {
      await writeTags(file, change, options);
      died();
      return new Promise(() => {});
    });
    await jobs.create({ paths: [p("downloads/none")], config: config() }).catch(() => {});
    void run(job);
    await gone;
    expect(actions(job)).toEqual(["move"]);
    jobs = service();
    await jobs.settleFirst();
    expect(actions(job)).toEqual(["move", "tags"]);
    expect((await jobs.undo({ jobId: job })).failed).toEqual([]);
    expect(await bytes(source(0))).toEqual(await fs.readFile(FIXTURE));
  });

  it("holt nach einem Absturz zwischen Verschieben und Tags die Tags beim nächsten Lauf nach", async () => {
    await album();
    const job = await analyse();
    let died!: () => void;
    const gone = new Promise<void>((resolve) => {
      died = resolve;
    });
    jobs = service(() => {
      died();
      return new Promise(() => {});
    });
    void run(job);
    await gone;
    // As at the start of the server
    jobs = service();
    await jobs.resume(failInterruptedJobs(db));
    await jobs.idle();
    await run(job);
    for (let n = 0; n < 4; n++) expect(await titleOf(target(n))).toBe(TITLES[n]);
    expect(actions(job).filter((a) => a === "move")).toHaveLength(4);
    expect((await jobs.undo({ jobId: job })).failed).toEqual([]);
    for (let n = 0; n < 4; n++) expect(await bytes(source(n))).toEqual(await fs.readFile(FIXTURE));
  });

  it("schreibt auch auf einem anderen Laufwerk", async () => {
    await album();
    const job = await analyse();
    disk.other = `${NAMES[0]}.flac`;
    await run(job);
    expect(await titleOf(target(0))).toBe("Opening");
    expect((await jobs.undo({ jobId: job })).failed).toEqual([]);
    expect(await bytes(source(0))).toEqual(await fs.readFile(FIXTURE));
  });

  it("lässt andere Namen der Datei, wie sie waren (Hardlink eines Seeds)", async () => {
    await album();
    await fs.mkdir(p("seed"));
    await fs.link(p(source(0)), p("seed/a.flac"));
    const job = await analyse();
    await run(job);
    expect(await bytes("seed/a.flac")).toEqual(await fs.readFile(FIXTURE));
    expect(await titleOf(target(0))).toBe("Opening");
  });

  it("schreibt Tags auch in Dateien, die schon am Platz liegen", async () => {
    await album(TARGET);
    const job = await analyse(["media/music"]);
    await run(job);
    for (let n = 0; n < 4; n++) expect(await titleOf(target(n))).toBe(TITLES[n]);
    expect(actions(job)).toEqual(Array(4).fill("tags"));
    const stat = await fs.stat(p(target(0)));
    expect(placedByNamarr(db, p(target(0)), stat)).toBe(true);
    expect((await jobs.undo({ jobId: job })).failed).toEqual([]);
    expect(await bytes(target(0))).toEqual(await fs.readFile(FIXTURE));
    expect(restoredByUndo(db, p(target(0)), await fs.stat(p(target(0))))).toBe(true);
  });

  it("schreibt und lädt beim Testlauf nichts", async () => {
    await album();
    const job = await analyse();
    await run(job, { action: "test", cover: true });
    expect(await bytes(source(0))).toEqual(await fs.readFile(FIXTURE));
    expect(covers).not.toHaveBeenCalled();
    expect(listOperations(db, { jobId: job })).toEqual([]);
  });

  it("hält die geschriebene Datei im Watch-Ordner nicht für einen neuen Download", async () => {
    await album(TARGET);
    const folder = createWatchFolder(db, { name: "Musik", path: p("media/music"), options: { media: "music" } });
    const job = await analyse(["media/music"]);
    await run(job);
    for (let n = 0; n < 4; n++) {
      const stat = await fs.stat(p(target(n)));
      expect(placedByNamarr(db, p(target(n)), stat, folder.id), String(n)).toBe(true);
    }
    expect(knownSourcePaths(db, p("media/music")).size).toBe(4);
    expect((await fs.readdir(p(TARGET))).filter((f) => !f.includes(".namarr-bak-"))).toHaveLength(4);
  });
});

describe("Tags aus einem zweiten Job", () => {
  /** Job 1 moves the album, job 2 finds it in place and writes the tags; then the trash is emptied. */
  async function twoJobs() {
    await album();
    const first = await analyse();
    await jobs.executeNow(first);
    const second = await analyse(["media/music"]);
    await run(second);
    expect(actions(second)).toEqual(Array(4).fill("tags"));
    await deleteBackups(db, { operationIds: (await listBackups(db)).map((b) => b.operationId) });
    return { first, second };
  }
  const allBack = async () => {
    for (let n = 0; n < 4; n++) expect(await bytes(source(n))).toEqual(await fs.readFile(FIXTURE));
    expect(await exists(TARGET)).toBe(false);
  };

  it("lässt nach Rückgängig des zweiten Jobs auch den ersten rückgängig machen", async () => {
    const { first, second } = await twoJobs();
    expect((await jobs.undo({ jobId: second })).failed).toEqual([]);
    expect((await jobs.undo({ jobId: first })).failed).toEqual([]);
    await allBack();
  });

  it("nimmt beim Rückgängig des ersten Jobs die Tags des zweiten mit", async () => {
    const { first } = await twoJobs();
    expect((await jobs.undo({ jobId: first })).failed).toEqual([]);
    await allBack();
  });

  it("findet auch die ältere Fassung eines dritten Schreibens wieder", async () => {
    const { first, second } = await twoJobs();
    await writeTags(p(target(0)), { title: "Dazwischen" }).then(async (r) => {
      if (r.status === "written") await fs.rm(r.record.backup!);
    });
    // Changed by hand since: nothing is overwritten, and the others are still taken back
    const result = await jobs.undo({ jobId: second });
    expect(result.failed).toHaveLength(1);
    expect((await jobs.undo({ jobId: first })).failed.length).toBeGreaterThan(0);
    expect(await titleOf(target(0))).toBe("Dazwischen");
    expect(await bytes(source(1))).toEqual(await fs.readFile(FIXTURE));
  });
});

it("trägt nach einem Absturz beim Zurückholen der alten Tags das Rückgängig nach", async () => {
  await album();
  const job = await analyse();
  await run(job, { itemIds: [allItems(db, job)[0]!.id] });
  await deleteBackups(db, { operationIds: (await listBackups(db)).map((b) => b.operationId) });
  let died!: () => void;
  const gone = new Promise<void>((resolve) => {
    died = resolve;
  });
  jobs = service(undefined, async (file, undo, options) => {
    await restoreTags(file, undo, options);
    died();
    return new Promise(() => {});
  });
  void jobs.undo({ jobId: job });
  await gone;
  jobs = service();
  await jobs.settleFirst();
  expect((await jobs.undo({ jobId: job })).failed).toEqual([]);
  expect(await bytes(source(0))).toEqual(await fs.readFile(FIXTURE));
  expect((await fs.readdir(p(SOURCE))).filter((f) => f.includes(".namarr-bak-"))).toEqual([]);
  expect(await exists(TARGET)).toBe(false);
});

describe("Ein Album, das schon richtig liegt", () => {
  it.each([
    ["nur Cover", { tags: false, cover: true }],
    ["Tags, die schon stimmen, und Cover", { tags: true, cover: true }],
  ])("lädt das Cover, obwohl keine Datei umzieht (%s)", async (_, options) => {
    await album(TARGET);
    if (options.tags)
      for (let n = 0; n < 4; n++)
        await writeTags(p(target(n)), {
          ...WRITTEN,
          title: TITLES[n]!,
          track: n + 1,
          disc: 1,
          discTotal: 2,
          releaseTrackId: uuid(n + 4),
          recordingId: uuid(n),
        });
    for (const name of await fs.readdir(p(TARGET))) if (name.includes(".namarr-bak-")) await fs.rm(p(`${TARGET}/${name}`));
    const job = await analyse(["media/music"]);
    await jobs.executeNow(job, options);
    expect(covers).toHaveBeenCalledOnce();
    expect(await exists(`${TARGET}/cover.jpg`)).toBe(true);
    expect(allItems(db, job).map((i) => i.state)).toEqual(Array(4).fill("done"));
    expect(actions(job)).toEqual(["cover"]);
  });
});

describe("Was ein Lauf neben den Liedern getan hat", () => {
  it("zählt, wie viele Lieder wirklich umgezogen sind", async () => {
    const { runExtras } = await import("~/server/job-tags.server");
    await album(TARGET);
    const job = await analyse(["media/music"]);
    await run(job);
    expect(runExtras(db, job)).toMatchObject({ moved: 0, tagged: 4, cover: false, along: [] });
    await album(SOURCE);
    await fs.rm(p(TARGET), { recursive: true });
    const moved = await analyse();
    await run(moved);
    expect(runExtras(db, moved)).toMatchObject({ moved: 4, tagged: 4 });
  });
});

describe("Überwachter Ordner für Musik", () => {
  let watch: WatchService | undefined;
  afterEach(async () => {
    await watch?.stop();
    watch = undefined;
    await jobs.idle();
  });
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const watched = () => listJobs(db, 50).filter((j) => j.kind === "watch");

  /** The library folder is watched too: every write lands where the watcher looks. */
  async function watching(autoThreshold: number, options: WatchOptions = { media: "music", tags: true, cover: true }) {
    createWatchFolder(db, {
      name: "Musik",
      path: p("media/music"),
      options,
      autoThreshold,
      stableSeconds: 1,
      targets: { music: p("media/music") },
    });
    watch = new WatchService({ db, bus: new EventBus(), jobs, log: { info: () => {}, error: () => {} } }, 50, 200, async () => false);
    await watch.reload();
    await pause(300);
    await album("media/music/incoming");
  }

  it("schreibt bei sicher erkannten Alben und nimmt das Geschriebene nicht wieder als neu", { timeout: 40_000 }, async () => {
    await watching(0.5);
    await expect.poll(() => exists(`${TARGET}/cover.jpg`), { timeout: 20_000 }).toBe(true);
    await jobs.idle();
    for (let n = 0; n < 4; n++) expect(await titleOf(target(n))).toBe(TITLES[n]);
    // Several rounds of the watcher and its looks for missed files
    await pause(5000);
    await jobs.idle();
    expect(watched()).toHaveLength(1);
    expect(listOperations(db, { jobId: watched()[0]!.id }).filter((o) => o.action === "tags")).toHaveLength(4);
    expect(covers).toHaveBeenCalledTimes(1);
  });

  it("ändert bei einem unsicheren Album nichts, bis es freigegeben ist", { timeout: 40_000 }, async () => {
    await watching(1.01);
    await expect.poll(() => watched().flatMap((j) => allItems(db, j.id)).length, { timeout: 20_000 }).toBe(4);
    await jobs.idle();
    await pause(1000);
    for (const name of NAMES) expect(await bytes(`media/music/incoming/${name}.flac`)).toEqual(await fs.readFile(FIXTURE));
    expect(covers).not.toHaveBeenCalled();
    // As the inbox does it: approve, then run
    const approved = await jobs.approve(
      watched()
        .flatMap((job) => allItems(db, job.id))
        .map((item) => item.id),
    );
    for (const [jobId, itemIds] of approved) await jobs.executeNow(jobId, { itemIds });
    await jobs.idle();
    await expect.poll(() => exists(`${TARGET}/cover.jpg`), { timeout: 10_000 }).toBe(true);
    await jobs.idle();
    expect(await titleOf(target(0))).toBe("Opening");
  });

  it("schreibt ohne die Schalter nichts", { timeout: 40_000 }, async () => {
    await watching(0.5, { media: "music" });
    await expect.poll(() => exists(target(3)), { timeout: 20_000 }).toBe(true);
    await jobs.idle();
    expect(await bytes(target(0))).toEqual(await fs.readFile(FIXTURE));
    expect(covers).not.toHaveBeenCalled();
  });
});

describe("Vorschau der Tags", () => {
  it("nennt die Änderungen und was die Datei jetzt hat, damit eine Nummer nie als leer erscheint", async () => {
    const { tagPreview } = await import("~/server/job-tags.server");
    await album();
    const job = await analyse();
    const preview = await tagPreview(db, job, allItems(db, job)[2]!.id);
    expect(preview.problem).toBeUndefined();
    expect(preview.current).toMatchObject({ track: 3, trackTotal: 9 });
    expect(preview.diff.map((d) => d.field)).toContain("trackTotal");
    expect(await bytes(source(2))).toEqual(await fs.readFile(FIXTURE));
  });

  it("sagt, warum eine Datei nicht geschrieben würde", async () => {
    const { tagPreview } = await import("~/server/job-tags.server");
    await album();
    await fs.writeFile(p(source(0)), "not audio at all".repeat(50));
    const job = await analyse();
    expect((await tagPreview(db, job, allItems(db, job)[0]!.id)).problem).toContain("tags_error_unsupported");
  });
});

describe("Cover beim Umbenennen", () => {
  const COVER = `${TARGET}/cover.jpg`;

  it("lädt ein Cover je Veröffentlichung, wenn keins da ist, und nimmt es mit Rückgängig wieder weg", async () => {
    await album();
    const job = await analyse();
    await run(job, { cover: true, tags: false });
    expect(covers).toHaveBeenCalledExactlyOnceWith(RELEASE);
    expect(await bytes(COVER)).toEqual(Buffer.from(JPEG));
    expect(actions(job)).toEqual(["move", "move", "move", "move", "cover"]);
    expect((await jobs.undo({ jobId: job })).failed).toEqual([]);
    expect(await exists(TARGET)).toBe(false);
  });

  it.each(["cover.jpg", "folder.png", "Front.JPG"])("fragt nicht, wenn %s schon da ist", async (name) => {
    await album(SOURCE, [name]);
    const job = await analyse();
    await run(job, { cover: true });
    expect(covers).not.toHaveBeenCalled();
  });

  it("fragt nicht, wenn im Ziel schon ein Bild so heißt", async () => {
    await album();
    await fs.mkdir(p(TARGET), { recursive: true });
    await fs.writeFile(p(COVER), "mine");
    const job = await analyse();
    await run(job, { cover: true });
    expect(covers).not.toHaveBeenCalled();
    expect(await bytes(COVER)).toEqual(Buffer.from("mine"));
  });

  it("fragt nicht für einen Teil eines Albums", async () => {
    await album();
    const job = await analyse();
    await run(job, { cover: true, itemIds: [allItems(db, job)[0]!.id] });
    expect(covers).not.toHaveBeenCalled();
  });

  it.each([
    ["kein Cover", async () => undefined, "jobs_reason_noCover"],
    [
      "keine Antwort",
      async () => {
        throw new CoverArtError("timeout", "no answer");
      },
      "jobs_reason_coverFailed",
    ],
  ])("vermerkt %s, ohne dass etwas fehlschlägt", async (_, answer, note) => {
    covers.mockImplementation(answer);
    await album();
    const job = await analyse();
    await run(job, { cover: true });
    expect(errors(job)).toEqual([null, null, null, null]);
    expect(
      allItems(db, job)
        .flatMap((i) => i.reasons)
        .join(),
    ).toContain(note);
    expect(await exists(COVER)).toBe(false);
  });

  it("lässt ein geändertes Cover beim Rückgängigmachen stehen", async () => {
    await album();
    const job = await analyse();
    await run(job, { cover: true });
    await fs.writeFile(p(COVER), "changed by hand");
    expect((await jobs.undo({ jobId: job })).failed).toHaveLength(1);
    expect(await bytes(COVER)).toEqual(Buffer.from("changed by hand"));
  });
});
