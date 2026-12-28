import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type FileIdentity, type ProbeInfo, partialOf, replaceFile } from "@namarr/core";
import {
  allItems,
  createJob,
  type Db,
  failInterruptedJobs,
  getJob,
  insertItems,
  insertOperation,
  listLibraryFiles,
  listOperations,
  openDatabase,
  setFileSize,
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
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const rename: typeof real.rename = async (from, to) => {
    if (from === broken.from) throw new Error("EIO");
    await real.rename(from, to);
    await broken.after?.(String(from), String(to));
  };
  return { ...real, rename, default: { ...real, rename } };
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

const log = { info: () => {}, warn: () => {}, error: () => {} };
const probe = async (file: string): Promise<ProbeInfo> => {
  const title = inner.get((await fs.readFile(file, "latin1")).slice(0, 20));
  return { audio: [], tags: title ? { title } : {} };
};
const service = () =>
  new JobService({
    db,
    bus: new EventBus(),
    provider: () => source,
    log,
    probe,
    renamed: (ids) => void library.syncRenamedItems(ids),
    onUndone: (ops) => library.syncUndoneOperations(ops),
  });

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
  identify = vi.fn(async (hash) => hashes.get(hash));
  jobs = service();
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
async function renamed(original: string, episode: number, item: { reasons?: string[]; approved?: boolean } = {}) {
  const file = at(rel(1, episode));
  const from = path.join(tmp, "dl", original);
  const { size, ino } = await fs.stat(file);
  const job = createJob(db, { sourcePaths: [path.dirname(from)], config: { mode: "media", action: "move", conflictPolicy: "skip" } });
  const [row] = insertItems(db, [{ jobId: job.id, sourcePath: from, state: "done", targetPath: file, ...item }]);
  insertOperation(db, { jobId: job.id, jobItemId: row!.id, action: "move", fromPath: from, toPath: file, size, inode: ino });
}

const swap = async () => {
  await put(1, 1, "two", sure(1, 2));
  await put(1, 2, "one", sure(1, 1));
  return preview(await check(1));
};
/** What "Remove tracks" does to a file: a new, smaller one in its place, the old one as a backup, a row in the history. */
async function removeTracksOf(file: string, noteSize = false) {
  const old = await fs.readFile(file);
  await fs.writeFile(partialOf(file), old.subarray(0, old.length - 1000));
  const r = await replaceFile(file, partialOf(file));
  setFileSize(db, file, r.size);
  return insertOperation(db, {
    action: "tracks",
    fromPath: r.from,
    toPath: r.to,
    size: r.size,
    inode: r.inode,
    mtime: Math.floor(r.mtime!),
    backupPath: r.backup,
    ...(noteSize ? { removed: { audio: 1, subtitles: 0, size: old.length } } : {}),
    createdDirs: [],
  });
}
const names = () =>
  listLibraryFiles(db, titleId)
    .map((f) => path.basename(f.path))
    .sort();
const E = (n: number, ext = "mkv") => `Severance - S01E0${n}.${ext}`;
const disk = async () =>
  Object.fromEntries(
    Object.entries(await onDisk())
      .filter(([f]) => !f.includes("namarr-bak"))
      .map(([f, c]) => [path.basename(f), c]),
  );

describe("Spuren entfernen und Inhalt prüfen zusammen", () => {
  it("nach dem Entfernen von Spuren zählt die Herkunft aus dem Verlauf noch", async () => {
    await put(1, 1, "two");
    await renamed("Severance.S01E02.1080p.WEB-GRP.mkv", 1);
    expect((await check(1)).S01E01).toMatchObject({ verdict: "other", why: "history" });
    await removeTracksOf(at(rel(1, 1)));
    expect((await check(1)).S01E01).toMatchObject({ verdict: "other", why: "history" });
  });

  it("die Herkunft zählt auch, wenn die Sicherung gelöscht ist", async () => {
    await put(1, 1, "two");
    await renamed("Severance.S01E02.1080p.WEB-GRP.mkv", 1);
    const op = await removeTracksOf(at(rel(1, 1)), true);
    await fs.rm(op.backupPath!);
    expect((await check(1)).S01E01).toMatchObject({ verdict: "other", why: "history" });
  });

  it("vor dem Entfernen von Spuren wird geklärt, was ein Umbenennen offen ließ", async () => {
    const { jobId } = await swap();
    broken.after = async () => {
      broken.after = undefined;
      await fs.rename(root, `${root}-away`);
    };
    await run(jobId);
    await fs.rename(`${root}-away`, root);
    const open = () => db.$client.query("SELECT count(*) AS n FROM operations WHERE undone_at = 0").get() as { n: number };
    expect(open().n).toBeGreaterThan(0);
    await jobs.inFileQueue(() => jobs.settleFirst());
    expect(open().n).toBe(0);
  });

  it("nach dem Entfernen von Spuren gilt noch, was die Person gewählt hat", async () => {
    await put(1, 1, "two", { is: [1, 1] });
    await renamed("Severance.S01E02.1080p.WEB-GRP.mkv", 1, { approved: true });
    const before = (await check(1)).S01E01!;
    await removeTracksOf(at(rel(1, 1)));
    hashes.set((await movieHash(at(rel(1, 1))))!, identity(1, 1));
    const after = (await check(1)).S01E01!;
    expect({ v: after.verdict, w: after.why }).toEqual({ v: before.verdict, w: before.why });
  });

  it("Tausch, Spuren aus einer der beiden entfernt, Rückgängig abgelehnt: die Mediathek kennt weiter beide", async () => {
    const { jobId } = await swap();
    await run(jobId);
    expect(names()).toEqual([E(1), E(2)]);
    for (const n of [1, 2]) {
      const op = await removeTracksOf(at(rel(1, n)));
      const result = await jobs.undo({ jobId });
      expect(result.undone).toBe(0);
      expect(names()).toEqual([E(1), E(2)]);
      expect(await jobs.undo({ operationIds: [op.id] })).toMatchObject({ undone: 1, failed: [] });
    }
    expect(await jobs.undo({ jobId })).toMatchObject({ failed: [] });
    expect(await disk()).toEqual({ [E(1)]: "two", [E(2)]: "one" });
  });

  const chain = async (subs = false) => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "three", sure(1, 3));
    if (subs)
      for (const [n, c] of [
        [1, "sub two"],
        [2, "sub three"],
      ] as const)
        await fs.writeFile(at(rel(1, n).replace(".mkv", ".de.srt")), c);
    const { jobId } = await preview(await check(1));
    await run(jobId);
    expect(names()).toEqual([E(2), E(3)]);
    return jobId;
  };

  it("Verschiebung, Spuren aus einer entfernt, Rückgängig abgelehnt: die Mediathek kennt weiter beide", async () => {
    const jobId = await chain();
    await removeTracksOf(at(rel(1, 2)));
    expect((await jobs.undo({ jobId })).undone).toBe(0);
    expect(await disk()).toEqual({ [E(2)]: "two", [E(3)]: "three" });
    expect(names()).toEqual([E(2), E(3)]);
  });

  it("dasselbe mit Untertiteln: sie bleiben bei ihrem Video", async () => {
    const jobId = await chain(true);
    await removeTracksOf(at(rel(1, 2)));
    await jobs.undo({ jobId });
    expect(await disk()).toEqual({ [E(2)]: "two", [E(3)]: "three", [E(2, "de.srt")]: "sub two", [E(3, "de.srt")]: "sub three" });
  });

  it.each(["Spuren entfernt", "von Sonarr ersetzt"])(
    "%s, Rückgängig abgelehnt: Verlauf, Eintrag und Auftrag bleiben, wie sie sind",
    async (how) => {
      const jobId = await chain();
      const file = at(rel(1, 2));
      if (how === "Spuren entfernt") await removeTracksOf(file);
      else {
        await fs.writeFile(`${file}.new`, "a better one");
        await fs.rename(`${file}.new`, file);
      }
      const before = listOperations(db, { jobId }).map((o) => o.id);
      expect((await jobs.undo({ jobId })).undone).toBe(0);
      expect(listOperations(db, { jobId }).map((o) => o.id)).toEqual(before);
      expect(allItems(db, jobId).map((i) => [i.state, i.error])).toEqual([
        ["done", null],
        ["done", null],
      ]);
      expect(getJob(db, jobId)!.config.unsettled).toBeUndefined();
    },
  );

  it("erst Spuren, dann Tausch: Rückgängig der Spuren zuerst wird abgelehnt, in der richtigen Reihenfolge geht beides", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "one", sure(1, 1));
    const op = await removeTracksOf(at(rel(1, 1)));
    hashes.set((await movieHash(at(rel(1, 1))))!, identity(1, 2));
    const { jobId } = await preview(await check(1));
    await run(jobId);
    const swapped = { [E(1)]: "one", [E(2)]: "two" };
    expect(await disk()).toEqual(swapped);
    expect(await jobs.undo({ operationIds: [op.id] })).toMatchObject({ undone: 0, failed: [{ id: op.id }] });
    expect(await disk()).toEqual(swapped);
    expect(await jobs.undo({ jobId })).toMatchObject({ failed: [] });
    expect(await jobs.undo({ operationIds: [op.id] })).toMatchObject({ undone: 1, failed: [] });
    expect(await disk()).toEqual({ [E(1)]: "two", [E(2)]: "one" });
    expect(names()).toEqual([E(1), E(2)]);
    expect((await fs.stat(at(rel(1, 1)))).size).toBe(200_020);
  });

  it("alles seit einem Zeitpunkt zurück: Spuren, Tausch, Spuren", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "one", sure(1, 1));
    const since = new Date(Date.now() - 1000);
    await removeTracksOf(at(rel(1, 1)));
    hashes.set((await movieHash(at(rel(1, 1))))!, identity(1, 2));
    const { jobId } = await preview(await check(1));
    await run(jobId);
    await removeTracksOf(at(rel(1, 1)));
    expect(await jobs.undo({ since })).toMatchObject({ failed: [] });
    expect(await disk()).toEqual({ [E(1)]: "two", [E(2)]: "one" });
    expect(names()).toEqual([E(1), E(2)]);
    expect((await fs.readdir(path.dirname(at(rel(1, 1))))).filter((f) => f.includes("namarr"))).toEqual([]);
  });

  it("Absturz, dann Spuren entfernt, bevor die Mediathek es weiß: die neue Fassung bleibt in ihr", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "three", sure(1, 3));
    const { jobId } = await preview(await check(1));
    // The server dies right after the last rename
    let moves = 0;
    await new Promise<void>((died) => {
      broken.after = () => {
        if (++moves < 2) return;
        broken.after = undefined;
        died();
        return new Promise(() => {});
      };
      void jobs.executeNow(jobId, { action: "move" });
    });
    const interrupted = failInterruptedJobs(db);
    jobs = service();
    // What "Remove tracks" does before it replaces a file
    await jobs.inFileQueue(() => jobs.settleFirst());
    await removeTracksOf(at(rel(1, 2)));
    await jobs.resume(interrupted);
    await jobs.idle();
    expect(await disk()).toEqual({ [E(2)]: "two", [E(3)]: "three" });
    expect(names()).toEqual([E(2), E(3)]);
    const file = listLibraryFiles(db, titleId).find((f) => path.basename(f.path) === E(2))!;
    expect(file.size).toBe((await fs.stat(file.path)).size);
  });

  it("Absturz mitten im Tausch, dann Spuren entfernt: alles seit davor zurück, ohne eine Ablehnung", async () => {
    const { jobId } = await swap();
    const since = new Date(Date.now() - 1000);
    let moves = 0;
    await new Promise<void>((died) => {
      broken.after = () => {
        if (++moves < 2) return;
        broken.after = undefined;
        died();
        return new Promise(() => {});
      };
      void jobs.executeNow(jobId, { action: "move" });
    });
    const interrupted = failInterruptedJobs(db);
    jobs = service();
    await jobs.inFileQueue(() => jobs.settleFirst());
    await removeTracksOf(at(rel(1, 1)));
    await jobs.resume(interrupted);
    await jobs.idle();
    expect(await jobs.undo({ since })).toMatchObject({ failed: [] });
    expect(await disk()).toEqual({ [E(1)]: "two", [E(2)]: "one" });
    expect(names()).toEqual([E(1), E(2)]);
  });

  it("Spuren entfernt zwischen Vorschau und Lauf: beide bleiben, wo sie sind", async () => {
    const { jobId, items } = await swap();
    await removeTracksOf(at(rel(1, 1)));
    await run(jobId);
    expect(await disk()).toEqual({ [E(1)]: "two", [E(2)]: "one" });
    expect(names()).toEqual([E(1), E(2)]);
    expect(allItems(db, jobId).map((i) => i.state)).not.toContain("done");
    expect(items).toHaveLength(2);
  });
});
