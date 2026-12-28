import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { FileIdentity, ProbeInfo } from "@namarr/core";
import { saveDownload } from "@namarr/core";
import {
  allItems,
  createJob,
  type Db,
  failInterruptedJobs,
  insertItems,
  insertOperation,
  listLibraryFiles,
  openDatabase,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider, movieHash } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContentCheckService, type ContentRow } from "~/server/content-check.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { LibraryService } from "~/server/library.server";

/** Moving exactly this file fails, as on a drive that hiccups. */
const broken = vi.hoisted(() => ({
  from: undefined as string | undefined,
  /** What happens right after a file moved. */
  after: undefined as ((from: string, to: string) => unknown) | undefined,
  lstat: undefined as ((file: string) => void) | undefined,
  before: undefined as ((from: string, to: string) => unknown) | undefined,
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const rename: typeof real.rename = async (from, to) => {
    if (from === broken.from) throw new Error("EIO");
    await broken.before?.(String(from), String(to));
    await real.rename(from, to);
    await broken.after?.(String(from), String(to));
  };
  const lstat = ((file: string, ...rest: []) => {
    broken.lstat?.(String(file));
    return real.lstat(file, ...rest);
  }) as typeof real.lstat;
  return { ...real, rename, lstat, default: { ...real, rename, lstat } };
});

const SEVERANCE = "95396";
let tmp: string;
let root: string;
let db: Db;
let jobs: JobService;
let library: LibraryService;
let content: ContentCheckService;
let titleId: number;
/** What OpenSubtitles knows, by hash; what a file says inside, by its content. */
let hashes: Map<string, FileIdentity>;
let inner: Map<string, string>;
let identify: ReturnType<typeof vi.fn<(hash: string) => Promise<FileIdentity | undefined>>>;

const source = new DemoProvider();
const access = { enabled: false, languages: [], apiKey: "k", user: "", password: "", identify: true };
const two = (n: number) => String(n).padStart(2, "0");
const rel = (season: number, episode: number) => `Severance/Season ${two(season)}/Severance - S${two(season)}E${two(episode)}.mkv`;
const at = (relative: string) => path.join(root, relative);

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-content-")));
  root = path.join(tmp, "tv");
  await fs.mkdir(root);
  db = openDatabase(":memory:");
  setSettings(db, {
    folders: [{ path: root, name: "tv", kind: "series" }],
    formats: [{ id: "f-t", name: "t", kind: "series", template: "{n}/Season {s00}/{n} - {s00e00}" }],
    defaultFormats: { series: "f-t" },
    subtitles: access,
  });
  hashes = new Map();
  inner = new Map();
  broken.from = undefined;
  broken.after = undefined;
  broken.before = undefined;
  identify = vi.fn(async (hash) => hashes.get(hash));
  const log = { info: () => {}, warn: () => {}, error: () => {} };
  const probe = async (file: string): Promise<ProbeInfo> => {
    const title = inner.get((await fs.readFile(file, "latin1")).slice(0, 20));
    return { audio: [], tags: title ? { title } : {} };
  };
  jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => source,
    log,
    probe,
    renamed: (ids) => void library.syncRenamedItems(ids),
    onUndone: (ops) => library.syncUndoneOperations(ops),
  });
  library = new LibraryService({ db, bus: new EventBus(), jobs, provider: () => source, log });
  content = new ContentCheckService({ db, log, probe, identify: () => ({ identify }), jobs, provider: () => source });
  titleId = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: SEVERANCE,
    kind: "series",
    title: "Severance",
    year: 2022,
    imdbId: "tt11280740",
    rootFolder: root,
  }).id;
});
afterEach(async () => {
  await jobs.idle();
  await fs.rm(tmp, { recursive: true, force: true });
});

/** The content tells which file it is, wherever it ends up. */
const tag = (real: string) => real.padEnd(20, " ");
const identity = (season: number, episode: number): FileIdentity => ({ kind: "series", ids: { tmdb: SEVERANCE }, season, episode });

/** A library file named S/E whose content is `what`; `is`: what OpenSubtitles knows it as, `says`: the title inside. */
async function put(season: number, episode: number, what: string, known: { is?: [number, number]; says?: string } = {}) {
  const file = at(rel(season, episode));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, Buffer.concat([Buffer.from(tag(what)), Buffer.alloc(200_000, what.length)]));
  if (known.is) hashes.set((await movieHash(file))!, identity(...known.is));
  if (known.says) inner.set(tag(what), known.says);
  return upsertLibraryFile(db, { titleId, path: file, size: (await fs.stat(file)).size, season, episode }).id;
}
/** Two traces: the hash and the release name inside. */
const sure = (season: number, episode: number) => ({
  is: [season, episode] as [number, number],
  says: `Severance.S${two(season)}E${two(episode)}.German.1080p.WEB-GRP`,
});

async function check(season?: number) {
  await content.start(titleId, season);
  const state = content.get(titleId)!;
  expect(state.state).toBe("done");
  return Object.fromEntries(state.rows.map((r) => [r.now.code!, r]));
}
const ids = (rows: Record<string, ContentRow>) => Object.values(rows).flatMap((r) => (r.fixable ? [r.id] : []));

/** Which file lies where, by content; also proves that nothing was lost or overwritten. */
async function onDisk() {
  const found: Record<string, string> = {};
  for (const name of await fs.readdir(root, { recursive: true })) {
    if ((await fs.stat(at(name))).isFile()) found[name] = (await fs.readFile(at(name), "latin1")).slice(0, 20).trim();
  }
  return found;
}

async function preview(rows: Record<string, ContentRow>) {
  const { jobId } = await content.fix(titleId, ids(rows));
  await jobs.idle();
  return { jobId, items: allItems(db, jobId) };
}
const run = async (jobId: number, itemIds?: number[]) => {
  await jobs.executeNow(jobId, { action: "move", itemIds });
  await jobs.idle();
};

/** namarr renamed `original` to S01E`episode`, as its history keeps it. */
async function _renamed(original: string, episode: number, item: { reasons?: string[]; approved?: boolean } = {}) {
  const file = at(rel(1, episode));
  const from = path.join(tmp, "dl", original);
  const { size, ino } = await fs.stat(file);
  const job = createJob(db, { sourcePaths: [path.dirname(from)], config: { mode: "media", action: "move", conflictPolicy: "skip" } });
  const [row] = insertItems(db, [{ jobId: job.id, sourcePath: from, state: "done", targetPath: file, ...item }]);
  insertOperation(db, { jobId: job.id, jobItemId: row!.id, action: "move", fromPath: from, toPath: file, size, inode: ino });
}

const hidden = async () => Object.keys(await onDisk()).filter((f) => f.includes("namarr-swap"));
const swap = async () => {
  await put(1, 1, "two", sure(1, 2));
  await put(1, 2, "one", sure(1, 1));
  return preview(await check(1));
};
const paths = () =>
  listLibraryFiles(db, titleId)
    .map((f) => `${path.relative(root, f.path)}|${f.episode}`)
    .sort();

const HANG = new Promise<never>(() => {});
function fresh() {
  const log = { info: () => {}, warn: () => {}, error: () => {} };
  jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => source,
    log,
    probe: async (file: string) => {
      const title = inner.get((await fs.readFile(file, "latin1")).slice(0, 20));
      return { audio: [], tags: title ? { title } : {} } as ProbeInfo;
    },
    renamed: (i) => void library.syncRenamedItems(i),
    onUndone: (ops) => library.syncUndoneOperations(ops),
  });
  library = new LibraryService({ db, bus: new EventBus(), jobs, provider: () => source, log });
  content = new ContentCheckService({ db, log, probe: undefined, identify: () => ({ identify }), jobs, provider: () => source });
}

const two2 = () => swap();
const lib = () => paths().map((p) => path.basename(p.split("|")[0]!));
const three = async () => {
  await put(1, 1, "two", sure(1, 2));
  await put(1, 2, "three", sure(1, 3));
  await put(1, 3, "one", sure(1, 1));
  return preview(await check(1));
};
const all3 = [1, 2, 3].map((e) => path.basename(rel(1, e)));
const settle = async () => {
  broken.before = broken.after = undefined;
  await jobs.resume([]);
  await jobs.idle();
  await new Promise((r) => setTimeout(r, 20));
};
const errors = (jobId: number) => allItems(db, jobId).map((i) => `${i.state} ${i.error}`);

describe("zweite Durchsicht", () => {
  it("Laufwerk wird mitten im Kreis schreibgeschützt und erholt sich: die Bibliothek kennt danach alle drei Dateien", async () => {
    const { jobId } = await three();
    const before = await onDisk();
    let n = 0;
    broken.before = () => {
      if (++n >= 3) throw new Error("EROFS");
    };
    await run(jobId);
    await settle();
    expect(await onDisk()).toEqual(before);
    expect(lib()).toEqual(all3);
  });

  it("Laufwerk weg, direkt nachdem die zweite Datei den Platz der ersten hat: danach ist alles wie vorher", async () => {
    const { jobId } = await two2();
    const before = await onDisk();
    let n = 0;
    broken.after = async () => {
      if (++n !== 2) return;
      broken.after = undefined;
      await fs.rename(root, `${root}-away`);
    };
    await run(jobId);
    await fs.rename(`${root}-away`, root);
    await settle();
    expect(await onDisk()).toEqual(before);
  });

  it("Absturz beim Rückgängigmachen nach dem zweiten Schritt: danach ist alles zurück und nichts steht mehr als erledigt da", async () => {
    const { jobId } = await three();
    const before = await onDisk();
    await run(jobId);
    let n = 0;
    const crash = new Promise<void>((r) => {
      broken.after = async () => {
        if (++n === 2) {
          r();
          await HANG;
        }
      };
    });
    void jobs.undo({ jobId });
    await crash;
    fresh();
    broken.after = undefined;
    await jobs.resume(failInterruptedJobs(db));
    await settle();
    expect(await onDisk()).toEqual(before);
    const again = await jobs.undo({ jobId });
    expect({ failed: again.failed, lib: lib() }).toEqual({ failed: [], lib: all3 });
  });

  it("dasselbe ohne Absturz: das Laufwerk wird beim Rückgängigmachen schreibgeschützt", async () => {
    const { jobId } = await three();
    const before = await onDisk();
    await run(jobId);
    let n = 0;
    broken.before = () => {
      if (++n >= 3) throw new Error("EROFS");
    };
    await jobs.undo({ jobId });
    await settle();
    expect(await onDisk()).toEqual(before);
    const again = await jobs.undo({ jobId });
    expect({ failed: again.failed, lib: lib() }).toEqual({ failed: [], lib: all3 });
  });

  it("Rückgängig mit einem inzwischen bearbeiteten geladenen Untertitel: keine Datei bleibt als .tmp liegen", async () => {
    const { jobId } = await two2();
    await run(jobId);
    const srt = at(rel(1, 2).replace(".mkv", ".de.srt"));
    const r = await saveDownload("opensubtitles:1", srt, Buffer.from("text"));
    if (r.status !== "done") throw new Error("setup");
    const item = allItems(db, jobId).find((i) => i.targetPath === at(rel(1, 2)))!;
    insertOperation(db, {
      jobId,
      jobItemId: item.id,
      action: "download",
      fromPath: r.record.from,
      toPath: r.record.to,
      size: r.record.size,
      inode: r.record.inode,
      digest: r.record.digest,
    });
    await fs.writeFile(srt, "edited");
    const u = await jobs.undo({ jobId });
    expect({ hidden: await hidden(), u, disk: await onDisk() }).toMatchObject({ hidden: [] });
  });
  it("dasselbe mit dem Untertitel der anderen Folge", async () => {
    const { jobId } = await two2();
    await run(jobId);
    const srt = at(rel(1, 1).replace(".mkv", ".de.srt"));
    const r = await saveDownload("opensubtitles:1", srt, Buffer.from("text"));
    if (r.status !== "done") throw new Error("setup");
    const item = allItems(db, jobId).find((i) => i.targetPath === at(rel(1, 1)))!;
    insertOperation(db, {
      jobId,
      jobItemId: item.id,
      action: "download",
      fromPath: r.record.from,
      toPath: r.record.to,
      size: r.record.size,
      inode: r.record.inode,
      digest: r.record.digest,
    });
    await fs.writeFile(srt, "edited");
    await jobs.undo({ jobId });
    expect(await hidden()).toEqual([]);
  });

  it("Dateien direkt im Bibliotheksordner, dessen Laufwerk fehlt (leerer Einhängepunkt): die geparkte Datei wird nicht vergessen", async () => {
    setSettings(db, { formats: [{ id: "f-t", name: "t", kind: "series", template: "{n} - {s00e00}" }] });
    const flat = (e: number) => at(`Severance - S01E0${e}.mkv`);
    for (const [e, what, real] of [
      [1, "two", 2],
      [2, "one", 1],
    ] as const) {
      await fs.writeFile(flat(e), Buffer.concat([Buffer.from(tag(what)), Buffer.alloc(200_000, what.length)]));
      hashes.set((await movieHash(flat(e)))!, identity(1, real));
      inner.set(tag(what), sure(1, real).says);
      upsertLibraryFile(db, { titleId, path: flat(e), size: 200_020, season: 1, episode: e });
    }
    const before = await onDisk();
    const { jobId, items } = await preview(await check(1));
    expect(items).toHaveLength(2);
    let n = 0;
    broken.before = async () => {
      if (++n !== 2) return;
      broken.before = undefined;
      await fs.rename(root, `${root}-away`);
      await fs.mkdir(root);
    };
    await run(jobId);
    await settle();
    await fs.rmdir(root);
    await fs.rename(`${root}-away`, root);
    await settle();
    expect(await onDisk()).toEqual(before);
  });

  it("eine Datei des Kreises hat ein anderer Auftrag schon weggenommen: die Bibliothek erfährt von der anderen", async () => {
    const { jobId, items } = await two2();
    const [a] = items as [(typeof items)[0]];
    const gone = at("Severance/Season 01/moved.mkv");
    await fs.rename(a.sourcePath, gone);
    const { size, ino } = await fs.stat(gone);
    const other = createJob(db, { sourcePaths: [root], config: { mode: "media", action: "move", conflictPolicy: "skip" } });
    const [row] = insertItems(db, [{ jobId: other.id, sourcePath: a.sourcePath, state: "done", targetPath: gone }]);
    insertOperation(db, { jobId: other.id, jobItemId: row!.id, action: "move", fromPath: a.sourcePath, toPath: gone, size, inode: ino });
    await run(jobId);
    await settle();
    const disk = Object.keys(await onDisk())
      .map((f) => path.basename(f))
      .filter((f) => f !== "moved.mkv")
      .sort();
    expect({ disk, lib: lib(), e: errors(jobId) }).toMatchObject({ disk: lib() });
  });

  it("Absturz zwischen letztem Video und seinem Untertitel, dann noch einmal: beide sind am Ziel", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "one", sure(1, 1));
    const srt = (e: number) => at(rel(1, e).replace(".mkv", ".de.srt"));
    await fs.writeFile(srt(1), "s2");
    await fs.writeFile(srt(2), "s1");
    const { jobId } = await preview(await check(1));
    let n = 0;
    const crash = new Promise<void>((r) => {
      broken.before = async () => {
        if (++n === 6) {
          r();
          await HANG;
        }
      };
    });
    void run(jobId);
    await crash;
    fresh();
    broken.before = undefined;
    const i = failInterruptedJobs(db);
    await jobs.resume(i);
    const mid = await onDisk();
    await run(jobId);
    await settle();
    expect({ disk: await onDisk(), mid, e: errors(jobId), lib: lib() }).toMatchObject({
      disk: { [rel(1, 1)]: "one", [rel(1, 2)]: "two", [path.relative(root, srt(1))]: "s1", [path.relative(root, srt(2))]: "s2" },
      e: [expect.stringContaining("done"), expect.stringContaining("done")],
    });
  });

  it("zwei geparkte Dateien, das Laufwerk ist weg: der Fehler nennt das Video, nicht nur den Untertitel", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "one", sure(1, 1));
    await fs.writeFile(at(rel(1, 1).replace(".mkv", ".de.srt")), "s2");
    const { jobId } = await preview(await check(1));
    let n = 0;
    broken.before = () => {
      if (++n >= 3) throw new Error("EROFS");
    };
    await run(jobId);
    const names = (await hidden()).map((f) => path.basename(f));
    const told = errors(jobId).join();
    expect(names.filter((f) => !told.includes(f))).toEqual([]);
  });
});

describe("Schleife alle 30 Sekunden", () => {
  it("fertige Kreise kosten keinen Zugriff auf die Platte", async () => {
    const { jobId } = await swap();
    await run(jobId);
    const asked: string[] = [];
    broken.lstat = (f) => void (f.includes("namarr-swap") && asked.push(f));
    for (let i = 0; i < 3; i++) await jobs.resume([]);
    broken.lstat = undefined;
    expect(asked).toEqual([]);
  });
});
