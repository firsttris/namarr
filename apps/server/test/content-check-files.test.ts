import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { FileIdentity, ProbeInfo } from "@namarr/core";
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
  setSettings,
  setStep,
  updateItem,
  updateJob,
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
async function renamed(original: string, episode: number, item: { reasons?: string[]; approved?: boolean } = {}) {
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

describe("Dateien", () => {
  it("Abbrechen mitten im Tausch lässt keine Datei als .tmp liegen", async () => {
    const { jobId } = await swap();
    let first = true;
    broken.after = (_, to) => {
      if (!to.includes("namarr-swap") && first) {
        first = false;
        jobs.cancel(jobId);
      }
    };
    await run(jobId);
    expect(await hidden()).toEqual([]);
  });

  it.each([1, 2, 3])("drei im Kreis, Folge %i lässt sich nicht bewegen: keine bleibt als .tmp liegen", async (e) => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "three", sure(1, 3));
    await put(1, 3, "one", sure(1, 1));
    const { jobId } = await preview(await check(1));
    broken.from = at(rel(1, e));
    await run(jobId);
    expect(await hidden()).toEqual([]);
  });

  it.each([1, 2, 3])("drei im Kreis, Rückgängig scheitert an Folge %i: alle bleiben getauscht", async (e) => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "three", sure(1, 3));
    await put(1, 3, "one", sure(1, 1));
    const { jobId } = await preview(await check(1));
    await run(jobId);
    const swapped = await onDisk();
    broken.from = at(rel(1, e));
    expect((await jobs.undo({ jobId })).failed).not.toEqual([]);
    expect(await onDisk()).toEqual(swapped);
    expect(allItems(db, jobId).map((i) => i.state)).toEqual(["done", "done", "done"]);
  });

  it("Rückgängig, nachdem Sonarr eine der beiden ersetzt hat: die andere verschwindet nicht als .tmp", async () => {
    const { jobId } = await swap();
    await run(jobId);
    await fs.rm(at(rel(1, 1)));
    await fs.writeFile(at(rel(1, 1)), "better release".padEnd(300));
    const result = await jobs.undo({ jobId });
    expect({ hidden: await hidden(), library: paths().filter((p) => p.includes("swap")), result }).toMatchObject({
      hidden: [],
      library: [],
    });
  });
  it("dasselbe mit der anderen", async () => {
    const { jobId } = await swap();
    await run(jobId);
    await fs.rm(at(rel(1, 2)));
    await fs.writeFile(at(rel(1, 2)), "better release".padEnd(300));
    await jobs.undo({ jobId });
    expect(await hidden()).toEqual([]);
  });

  async function crashed() {
    const { jobId, items } = await swap();
    const [a, b] = items as [(typeof items)[0], (typeof items)[0]];
    const parked = at(`Severance/Season 01/namarr-swap-${a.id}-0.tmp`);
    const move = async (item: typeof a, from: string, to: string) => {
      await fs.rename(from, to);
      const { size, ino } = await fs.stat(to);
      return insertOperation(db, { jobId, jobItemId: item.id, action: "move", fromPath: from, toPath: to, size, inode: ino });
    };
    await move(a, a.sourcePath, parked);
    return { jobId, a, b, parked, move };
  }

  it("Neustart mitten im Tausch: die geparkte Datei kommt zurück, oder jemand erfährt davon", async () => {
    const { jobId, a } = await crashed();
    updateJob(db, jobId, { status: "executing", config: { ...getJob(db, jobId)!.config, action: "move", running: [a.id] } });
    await jobs.resume(failInterruptedJobs(db));
    await jobs.idle();
    const told = JSON.stringify([getJob(db, jobId)!.error, allItems(db, jobId).map((i) => i.error)]).includes("namarr-swap");
    expect({ hidden: await hidden(), told }).toEqual(told ? { hidden: expect.anything(), told } : { hidden: [], told });
  });

  it("Neustart nach der ersten der beiden: danach stehen beide in der Bibliothek", async () => {
    const { jobId, a, b, move } = await crashed();
    await move(b, b.sourcePath, a.sourcePath);
    updateItem(db, b.id, { state: "done" });
    await run(jobId);
    expect(await onDisk()).toEqual({ [rel(1, 1)]: "one", [rel(1, 2)]: "two" });
    expect(paths()).toEqual([`${rel(1, 1)}|1`, `${rel(1, 2)}|2`]);
  });

  it("Neustart beim Zurücklegen, vor dem Vermerk: der nächste Lauf tauscht", async () => {
    const { jobId, a, parked } = await crashed();
    await fs.rename(parked, a.sourcePath);
    await run(jobId);
    expect(await onDisk()).toEqual({ [rel(1, 1)]: "one", [rel(1, 2)]: "two" });
  });

  // Green on the branch; red without `!isParked` in tidyUp and without `onStep` in parkCircles
  it("Absturz direkt nach dem Parken, vor dem Verlauf: der nächste Lauf tauscht", async () => {
    const { jobId } = await swap();
    // What the run had noted when the file had just been parked
    let noted: string | undefined;
    broken.after = (_, to) => {
      if (to.includes("namarr-swap"))
        noted ??= (db.$client.query("SELECT value_json FROM settings WHERE key = 'step'").get() as { value_json: string } | null)
          ?.value_json;
    };
    await run(jobId);
    broken.after = undefined;
    await jobs.undo({ jobId });
    expect(noted).toBeTruthy();
    // Back to that moment: parked on the disk, nothing in the history
    const step = JSON.parse(noted!);
    db.$client.query("DELETE FROM operations").run();
    for (const i of allItems(db, jobId)) updateItem(db, i.id, { state: "ready", error: null, targetPath: i.targetPath });
    await fs.rename(step.from, step.to);
    setStep(db, step);
    updateJob(db, jobId, { status: "executing" });
    await jobs.resume(failInterruptedJobs(db));
    await run(jobId);
    expect(await onDisk()).toEqual({ [rel(1, 1)]: "one", [rel(1, 2)]: "two" });
  });

  it("Laufwerk weg nach dem Parken: der Lauf nennt die geparkte Datei", async () => {
    const { jobId } = await swap();
    broken.after = async (_, to) => {
      if (!to.includes("namarr-swap")) return;
      broken.after = undefined;
      await fs.rename(root, `${root}-away`);
    };
    await run(jobId);
    await fs.rename(`${root}-away`, root);
    expect(await hidden()).toHaveLength(1);
    expect(
      allItems(db, jobId)
        .map((i) => [i.state, i.error])
        .join(),
    ).toContain("namarr-swap");
  });

  it("Untertitel auf beiden Seiten und nur auf einer, zwei Kreise und eine Kette, bis zu einem Zeitpunkt zurück", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "one", sure(1, 1));
    await put(1, 3, "five", sure(1, 5));
    await put(1, 5, "four", sure(1, 4));
    await put(1, 4, "three", sure(1, 3));
    await put(1, 8, "nine", sure(1, 9));
    await put(1, 7, "eight", sure(1, 8));
    for (const [e, w] of [
      [1, "s2"],
      [2, "s1"],
      [3, "s5"],
      [7, "s8"],
    ] as const)
      await fs.writeFile(at(rel(1, e).replace(".mkv", ".de.srt")), w);
    const before = await onDisk();
    const since = new Date(Date.now() - 1000);
    const { jobId } = await preview(await check(1));
    await run(jobId);
    const after = await onDisk();
    const srt = (e: number) => rel(1, e).replace(".mkv", ".de.srt");
    expect(after).toEqual({
      [rel(1, 1)]: "one",
      [rel(1, 2)]: "two",
      [rel(1, 3)]: "three",
      [rel(1, 4)]: "four",
      [rel(1, 5)]: "five",
      [rel(1, 8)]: "eight",
      [rel(1, 9)]: "nine",
      [srt(1)]: "s1",
      [srt(2)]: "s2",
      [srt(5)]: "s5",
      [srt(8)]: "s8",
    });
    await jobs.undo({ since });
    expect(await onDisk()).toEqual(before);
  });

  it("nach dem Tausch gibt dasselbe Ergebnis ihn nicht noch einmal her", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "one", sure(1, 1));
    const rows = await check(1);
    const { jobId } = await preview(rows);
    await run(jobId);
    await expect(content.fix(titleId, ids(rows))).rejects.toThrow("content_error_outdated");
  });

  it("nach dem Rückgängig sagt eine neue Prüfung wieder, was falsch heißt", async () => {
    const { jobId } = await swap();
    await run(jobId);
    await jobs.undo({ jobId });
    await content.start(titleId, 1);
    const rows = content.get(titleId)!.rows;
    expect(rows.find((r) => r.name === "Severance - S01E01.mkv")).toMatchObject({ verdict: "other", probably: { code: "S01E02" } });
  });

  it("ein Bibliotheksordner hinter einem Symlink: die Vorschau ist nicht leer", async () => {
    const link = path.join(tmp, "link");
    await fs.symlink(root, link);
    setSettings(db, { folders: [{ path: link, name: "tv", kind: "series" }] });
    await put(1, 1, "two", sure(1, 2));
    db.$client.query("UPDATE library_titles SET root_folder = ?").run(link);
    expect((await preview(await check(1))).items).toHaveLength(1);
  });

  it("ein Film im Serienordner wird nicht in den Serienordner einsortiert, wenn es einen für Filme gibt", async () => {
    const movies = path.join(tmp, "movies");
    await fs.mkdir(movies);
    setSettings(db, {
      folders: [
        { path: root, name: "tv", kind: "series" },
        { path: movies, name: "m", kind: "movies" },
      ],
    });
    await put(1, 1, "matrix", { says: "The.Matrix.1999.German.1080p.BluRay-GRP" });
    hashes.set((await movieHash(at(rel(1, 1))))!, { kind: "movie", ids: { tmdb: "603" } });
    const { items } = await preview(await check(1));
    expect(items[0]!.targetPath).toContain(movies);
  });
});

describe("Aussagen", () => {
  it("bestätigt heißt nicht belegt: der eigene alte Name bleibt keine zweite Meinung", async () => {
    await put(1, 2, "two");
    await renamed("Severance.S01E02.German.1080p.WEB-GRP.mkv", 2, { approved: true });
    expect((await check(1)).S01E02).toMatchObject({ verdict: "unknown", why: "echo" });
  });

  it("AniDB, zweite Staffel als eigener Eintrag: ein richtiger Name bleibt richtig", async () => {
    const real = { ...(await source.details("series", SEVERANCE)), seasonsAsEntries: true };
    const anidb = Object.create(source, {
      details: { value: async () => real },
      episodes: { value: async () => [...Array(9).keys()].map((i) => ({ season: 1, episode: i + 1, title: `T${i + 1}` })) },
    });
    content = new ContentCheckService({
      db,
      log: { info() {}, warn() {}, error() {} } as never,
      probe: undefined,
      identify: undefined,
      jobs,
      provider: () => anidb,
    });
    db.$client.query("UPDATE library_titles SET seasons_as_entries = 1").run();
    await put(2, 5, "five");
    const file = at(rel(2, 5));
    const { size, ino } = await fs.stat(file);
    const job = createJob(db, { sourcePaths: ["/dl"], config: { mode: "media", action: "move", conflictPolicy: "skip" } });
    const [row] = insertItems(db, [{ jobId: job.id, sourcePath: "/dl/a", state: "done", targetPath: file }]);
    insertOperation(db, {
      jobId: job.id,
      jobItemId: row!.id,
      action: "move",
      fromPath: "/dl/Severance.S02E05.German.WEB-GRP.mkv",
      toPath: file,
      size,
      inode: ino,
    });
    const [r] = Object.values(await check(2));
    expect(r).not.toMatchObject({ verdict: "other" });
  });

  it("nur OpenSubtitles zählt anders (Pilotfolge doppelt): eine richtige Staffel wird nicht vorab angehakt", async () => {
    for (let e = 2; e <= 8; e++) await put(1, e, `#${e}`, { is: [1, e - 1] });
    expect(Object.values(await check(1)).filter((r) => r.ticked)).toEqual([]);
  });

  it("die Verschiebung einer Staffel sagt nichts über die nächste", async () => {
    for (const e of [2, 3]) await put(1, e, `#${e}`, sure(1, e + 1));
    for (const e of [1, 2, 3]) await put(2, e, `x${e}`);
    const rows = await check();
    expect(["S02E01", "S02E02", "S02E03"].map((c) => rows[c]!.verdict)).toEqual(["unknown", "unknown", "unknown"]);
  });

  /** E01 and E02 hold the episode after their own: a chain, no circle. */
  const shifted = async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "three", sure(1, 3));
    return preview(await check(1));
  };
  const before = { [rel(1, 1)]: "two", [rel(1, 2)]: "three" };

  it("Laufwerk weg direkt nach dem Umbenennen in einer Kette: Verlauf, Einträge und Bibliothek stimmen danach", async () => {
    const { jobId } = await shifted();
    broken.after = async () => {
      broken.after = undefined;
      await fs.rename(root, `${root}-away`);
    };
    await run(jobId);
    // The rename itself succeeded: that is known at once
    expect(listOperations(db, { jobId }).map((o) => o.toPath)).toEqual([at(rel(1, 3))]);
    await fs.rename(`${root}-away`, root);
    // What the server does when it starts, and again and again while a drive is away
    await jobs.resume(failInterruptedJobs(db));
    // The one that was moved is told; the other one never got its turn
    expect(await onDisk()).toEqual({ [rel(1, 1)]: "two", [rel(1, 3)]: "three" });
    expect(listOperations(db, { jobId }).map((o) => o.toPath)).toEqual([at(rel(1, 3))]);
    expect(paths()).toEqual([`${rel(1, 1)}|1`, `${rel(1, 3)}|3`]);
    expect(
      allItems(db, jobId)
        .map((i) => i.state)
        .sort(),
    ).toEqual(["done", "failed"]);
    await jobs.undo({ jobId });
    expect(await onDisk()).toEqual(before);
  });

  it("Laufwerk weg direkt nach einem Schritt zurück: nochmal Rückgängig bringt alles an seinen Platz", async () => {
    const { jobId } = await shifted();
    await run(jobId);
    broken.after = async () => {
      broken.after = undefined;
      await fs.rename(root, `${root}-away`);
    };
    await jobs.undo({ jobId });
    await fs.rename(`${root}-away`, root);
    await jobs.undo({ jobId });
    expect(await onDisk()).toEqual(before);
    expect(paths()).toEqual([`${rel(1, 1)}|1`, `${rel(1, 2)}|2`]);
    expect(allItems(db, jobId).map((i) => i.state)).toEqual(["undone", "undone"]);
  });

  it("Seit der Prüfung liegt eine andere Datei unter dem Namen: sie bleibt, wie sie ist", async () => {
    const { jobId } = await shifted();
    await fs.writeFile(at(`${rel(1, 2)}.new`), "better release".padEnd(300));
    await fs.rename(at(`${rel(1, 2)}.new`), at(rel(1, 2)));
    await run(jobId);
    expect((await onDisk())[rel(1, 2)]).toBe("better release");
    expect(
      allItems(db, jobId)
        .map((i) => i.error)
        .join(),
    ).toContain("jobs_error_changed");
  });
});
