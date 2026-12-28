import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type FileIdentity, type ProbeInfo, partialOf, replaceFile } from "@namarr/core";
import {
  allItems,
  createJob,
  type Db,
  getJob,
  insertItems,
  insertOperation,
  listLibraryFiles,
  listOperations,
  openDatabase,
  setSettings,
  updateJob,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider, movieHash, SubtitleError } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContentCheckService, type ContentRow } from "~/server/content-check.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { LibraryService } from "~/server/library.server";
import { recordNewVersion } from "~/server/tracks.server";

/** Moving exactly this file fails, as on a drive that hiccups. */
const broken = vi.hoisted(() => ({
  from: undefined as string | undefined,
  /** Fails the so-many-th move from here on, once; counts down. */
  nth: 0,
  after: undefined as ((from: string, to: string) => unknown) | undefined,
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const rename: typeof real.rename = async (from, to) => {
    if (from === broken.from || (broken.nth > 0 && --broken.nth === 0)) throw new Error("EIO");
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
  broken.nth = 0;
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

describe("Umbenennen aus dem Ergebnis", () => {
  it("zwei vertauschte Namen: in einem Lauf, ohne zu überschreiben, mit Untertiteln, und rückgängig", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "one", sure(1, 1));
    await fs.writeFile(at(rel(1, 1).replace(".mkv", ".de.srt")), "sub of two");
    const before = await onDisk();
    const rows = await check(1);
    expect(rows.S01E01).toMatchObject({
      verdict: "other",
      ticked: true,
      probably: { title: "Severance (2022)", code: "S01E02", episodeTitle: "Halb-Lokal" },
    });
    expect(await onDisk()).toEqual(before);

    const { jobId, items } = await preview(rows);
    expect(items.map((i) => [i.state, i.conflict])).toEqual([
      ["ready", null],
      ["ready", null],
    ]);
    await run(jobId);
    const swapped = { [rel(1, 1)]: "one", [rel(1, 2)]: "two", [rel(1, 2).replace(".mkv", ".de.srt")]: "sub of two" };
    expect(await onDisk()).toEqual(swapped);
    const rowsOf = () => listLibraryFiles(db, titleId).map((f) => [f.path, f.episode]);
    expect(rowsOf()).toEqual([
      [at(rel(1, 1)), 1],
      [at(rel(1, 2)), 2],
    ]);

    await jobs.undo({ jobId });
    expect(await onDisk()).toEqual(before);
    expect(rowsOf()).toHaveLength(2);
    expect(listOperations(db, { jobId }).every((o) => o.undoneAt)).toBe(true);
  });

  it("Untertitel nach dem Tausch angepasst: der Tausch lässt sich trotzdem im Ganzen zurücknehmen", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "one", sure(1, 1));
    await fs.writeFile(at(rel(1, 1).replace(".mkv", ".de.srt")), "sub of two");
    await fs.writeFile(at(rel(1, 2).replace(".mkv", ".de.srt")), "sub of one");
    const before = await onDisk();
    const { jobId } = await preview(await check(1));
    await run(jobId);
    // As `SubsyncService.write` does it
    const file = at(rel(1, 2).replace(".mkv", ".de.srt"));
    const next = "sub of two, later";
    await fs.writeFile(partialOf(file), next);
    const digest = createHash("sha256").update(next).digest("hex");
    recordNewVersion(db, await replaceFile(file, partialOf(file), { retimed: { digest, shift: { offsetMs: 1000, scale: 1 } } }));

    expect((await jobs.undo({ jobId })).failed).toEqual([]);
    expect(await onDisk()).toEqual(before);
  });

  const retimeOf = async (file: string, next: string) => {
    await fs.writeFile(partialOf(file), next);
    const digest = createHash("sha256").update(next).digest("hex");
    recordNewVersion(db, await replaceFile(file, partialOf(file), { retimed: { digest, shift: { offsetMs: 1000, scale: 1 } } }));
  };
  const srt = (season: number, episode: number) => at(rel(season, episode).replace(".mkv", ".de.srt"));
  it("kann der Tausch nicht zurück, behält der Untertitel seine angepassten Zeiten", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "one", sure(1, 1));
    await fs.writeFile(srt(1, 1), "sub of two");
    await fs.writeFile(srt(1, 2), "sub of one");
    const { jobId } = await preview(await check(1));
    await run(jobId);
    await retimeOf(srt(1, 2), "sub of two, later");
    // Replaced by hand since: the circle cannot go back
    await fs.rm(at(rel(1, 1)));
    await fs.writeFile(at(rel(1, 1)), "new one");
    expect((await jobs.undo({ jobId })).failed.length).toBeGreaterThan(0);
    expect(await fs.readFile(srt(1, 2), "utf8")).toBe("sub of two, later");
  });
  it("Tausch mit zwei angepassten Untertiteln, eine Sicherung gelöscht: es bleibt alles, wie es ist", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "one", sure(1, 1));
    await fs.writeFile(srt(1, 1), "sub of two");
    await fs.writeFile(srt(1, 2), "sub of one");
    const { jobId } = await preview(await check(1));
    await run(jobId);
    await retimeOf(srt(1, 1), "sub of one, later");
    await retimeOf(srt(1, 2), "sub of two, later");
    const dir = path.dirname(srt(1, 1));
    for (const n of await fs.readdir(dir))
      if (n.startsWith(path.basename(srt(1, 1))) && n.includes("namarr-bak")) await fs.rm(path.join(dir, n));
    await jobs.undo({ jobId });
    expect(await fs.readFile(srt(1, 1), "utf8")).toBe("sub of one, later");
    expect(await fs.readFile(srt(1, 2), "utf8")).toBe("sub of two, later");
  });

  it("nur eine Datei eines Tausches rückgängig nimmt beide zurück", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "one", sure(1, 1));
    const before = await onDisk();
    const { jobId, items } = await preview(await check(1));
    await run(jobId);
    await jobs.undo({ itemIds: [items[1]!.id] });
    expect(await onDisk()).toEqual(before);
  });

  it("nur eine Seite eines Tausches ausführen lässt beide liegen", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "one", sure(1, 1));
    const before = await onDisk();
    const { jobId, items } = await preview(await check(1));
    await run(jobId, [items[0]!.id]);
    expect(await onDisk()).toEqual(before);
  });

  it("drei im Kreis, und rückgängig", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "three", sure(1, 3));
    await put(1, 3, "one", sure(1, 1));
    const before = await onDisk();
    const { jobId } = await preview(await check(1));
    await run(jobId);
    expect(await onDisk()).toEqual({ [rel(1, 1)]: "one", [rel(1, 2)]: "two", [rel(1, 3)]: "three" });
    await jobs.undo({ jobId });
    expect(await onDisk()).toEqual(before);
  });

  it.each([
    ["eine Folge später, über die Staffelgrenze", 1],
    ["eine Folge früher", -1],
  ])("eine Kette (%s) läuft in einem Zug und zurück", async (_, shift) => {
    const order: [number, number][] = [...Array(9).keys()]
      .map((i): [number, number] => [1, i + 1])
      .concat([
        [2, 1],
        [2, 2],
      ]);
    const from = shift > 0 ? 6 : 7;
    for (let i = from; i < from + 3; i++) {
      const [season, episode] = order[i]!;
      await put(season, episode, `#${i + shift}`, sure(...order[i + shift]!));
    }
    const before = await onDisk();
    const rows = await check();
    expect(Object.values(rows).map((r) => [r.verdict, r.level, r.ticked])).toEqual(Array(3).fill(["other", "sure", true]));
    const { jobId } = await preview(rows);
    await run(jobId);
    const wanted = Object.fromEntries([0, 1, 2].map((k) => [rel(...order[from + k + shift]!), `#${from + k + shift}`]));
    expect(await onDisk()).toEqual(wanted);
    await jobs.undo({ jobId });
    expect(await onDisk()).toEqual(before);
  });

  it("scheitert eine Datei des Kreises, steht danach jede wieder unter ihrem Namen", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "three", sure(1, 3));
    await put(1, 3, "one", sure(1, 1));
    const before = await onDisk();
    const { jobId } = await preview(await check(1));
    broken.from = at(rel(1, 2));
    await run(jobId);
    broken.from = undefined;
    expect(await onDisk()).toEqual(before);
    expect(allItems(db, jobId).every((i) => i.state !== "done")).toBe(true);
  });

  it("nach einem Abbruch mitten im Tausch führt der nächste Lauf ihn zu Ende", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "one", sure(1, 1));
    const { jobId, items } = await preview(await check(1));
    const [first] = items;
    const parked = at(`Severance/Season 01/namarr-swap-${first!.id}-0.tmp`);
    await fs.rename(first!.sourcePath, parked);
    const { size, ino } = await fs.stat(parked);
    insertOperation(db, { jobId, jobItemId: first!.id, action: "move", fromPath: first!.sourcePath, toPath: parked, size, inode: ino });
    await run(jobId);
    expect(await onDisk()).toEqual({ [rel(1, 1)]: "one", [rel(1, 2)]: "two" });
  });

  // Three videos with a subtitle each: the first of the circle waits aside, so eight moves
  it.each([1, 2, 3, 4, 5, 6, 7, 8])("scheitert der %i. Schritt im Kreis, steht alles wie vorher da", async (step) => {
    for (const [e, what] of [
      [1, "two"],
      [2, "three"],
      [3, "one"],
    ] as const) {
      await put(1, e, what, sure(1, e === 3 ? 1 : e + 1));
      await fs.writeFile(at(rel(1, e).replace(".mkv", ".de.srt")), `srt ${what}`);
    }
    const before = await onDisk();
    const { jobId } = await preview(await check(1));
    broken.nth = step;
    await run(jobId);
    expect(broken.nth).toBe(0);
    expect(await onDisk()).toEqual(before);
    expect(allItems(db, jobId).every((i) => i.state === "failed" && i.error)).toBe(true);
  });

  it("ist der alte Name inzwischen belegt, bekommt die geparkte Datei einen sichtbaren, und jeder erfährt ihn", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "one", sure(1, 1));
    const { jobId } = await preview(await check(1));
    let taken: string | undefined;
    broken.after = async (from, to) => {
      if (taken || !to.includes("namarr-swap")) return;
      taken = from;
      await fs.writeFile(from, "somebody else's".padEnd(300));
    };
    await run(jobId);
    const visible = taken!.replace(".mkv", " (1).mkv");
    const disk = await onDisk();
    expect(Object.keys(disk).sort()).toHaveLength(3);
    expect(disk[path.relative(root, taken!)]).toBe("somebody else's");
    expect(disk[path.relative(root, visible)]).toMatch(/^(one|two)$/);
    expect(allItems(db, jobId).map((i) => i.error)).toContainEqual(expect.stringContaining(path.basename(visible)));
    expect(listLibraryFiles(db, titleId).map((f) => f.path)).toContain(visible);
    expect(listOperations(db, { jobId }).map((o) => o.toPath)).toContain(visible);
  });

  it("löscht jemand nach einem Absturz den Ordner der Serie, wartet der Auftrag nicht ewig auf ein Laufwerk", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "one", sure(1, 1));
    // The library folder is there and holds other things
    await fs.mkdir(path.join(root, "Other"));
    await fs.writeFile(path.join(root, "Other/other.mkv"), "other");
    const { jobId } = await preview(await check(1));
    await run(jobId);
    // Stopped after the last move, before the job was closed
    updateJob(db, jobId, { config: { ...getJob(db, jobId)!.config, unsettled: "run" } });
    await fs.rm(path.join(root, "Severance"), { recursive: true });
    await jobs.resume([]);
    expect(getJob(db, jobId)!.config.unsettled).toBeUndefined();
    expect(listLibraryFiles(db, titleId)).toEqual([]);
  });

  it("kommt das Laufwerk wieder, legt namarr die geparkte Datei zurück", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "one", sure(1, 1));
    const before = await onDisk();
    const { jobId } = await preview(await check(1));
    broken.after = async (_, to) => {
      if (!to.includes("namarr-swap")) return;
      broken.after = undefined;
      await fs.rename(root, `${root}-away`);
    };
    await run(jobId);
    // Not there: nothing to do yet, and nothing is forgotten
    await jobs.resume([]);
    await fs.rename(`${root}-away`, root);
    await jobs.resume([]);
    expect(await onDisk()).toEqual(before);
    expect(listOperations(db, { jobId })).toEqual([]);
  });

  it("Namen, die sich nur in der Schreibweise unterscheiden: beide kommen an, keine geht verloren", async () => {
    await put(1, 1, "two", sure(1, 2));
    await put(1, 2, "one", sure(1, 1));
    const lower = at(rel(1, 2)).replace("Severance - S01E02", "severance - s01e02");
    await fs.rename(at(rel(1, 2)), lower);
    db.$client.query("UPDATE library_files SET path = ? WHERE path = ?").run(lower, at(rel(1, 2)));
    const { jobId } = await preview(await check(1));
    await run(jobId);
    expect(await onDisk()).toEqual({ [rel(1, 1)]: "one", [rel(1, 2)]: "two" });
    await jobs.undo({ jobId });
    expect(await onDisk()).toEqual({ [rel(1, 1)]: "two", [path.relative(root, lower)]: "one" });
  });

  it("was sich seit der Prüfung geändert hat, wird nicht übergeben", async () => {
    await put(1, 1, "two", sure(1, 2));
    const rows = await check(1);
    await expect(content.fix(titleId, [rows.S01E01!.id + 99])).rejects.toThrow("content_error_outdated");
    upsertLibraryFile(db, { titleId, path: at(rel(1, 1)), size: 1, season: 1, episode: 1 });
    content.close(titleId);
    await expect(content.fix(titleId, [rows.S01E01!.id])).rejects.toThrow("content_error_outdated");
  });
});

/** namarr renamed `original` to S01E`episode`, as its history keeps it. */
async function renamed(original: string, episode: number, item: { reasons?: string[]; approved?: boolean } = {}) {
  const file = at(rel(1, episode));
  const from = path.join(tmp, "dl", original);
  const { size, ino } = await fs.stat(file);
  const job = createJob(db, { sourcePaths: [path.dirname(from)], config: { mode: "media", action: "move", conflictPolicy: "skip" } });
  const [row] = insertItems(db, [{ jobId: job.id, sourcePath: from, state: "done", targetPath: file, ...item }]);
  insertOperation(db, { jobId: job.id, jobItemId: row!.id, action: "move", fromPath: from, toPath: file, size, inode: ino });
}

describe("namarrs Verlauf", () => {
  it("ein klarer Name, den namarr in eine andere Folge umbenannt hat, reicht allein", async () => {
    await put(1, 4, "two");
    await renamed("Severance.S01E02.German.1080p.WEB-GRP.mkv", 4);
    const rows = await check(1);
    expect(rows.S01E04).toMatchObject({ verdict: "other", why: "history", ticked: true, probably: { code: "S01E02" } });
    expect(rows.S01E04!.traces).toMatchObject([{ kind: "history", text: "Severance.S01E02.German.1080p.WEB-GRP.mkv" }]);
  });

  it("hat die Person den Namen selbst gewählt, spricht der alte nicht dagegen", async () => {
    await put(1, 4, "two");
    await renamed("Severance.S01E02.German.1080p.WEB-GRP.mkv", 4, { approved: true });
    expect((await check(1)).S01E04).toMatchObject({ verdict: "unknown", why: "silent" });
  });

  it("der Name, aus dem namarr diesen gemacht hat, ist keine zweite Meinung", async () => {
    await put(1, 2, "two");
    await renamed("Severance.S01E02.German.1080p.WEB-GRP.mkv", 2);
    expect((await check(1)).S01E02).toMatchObject({ verdict: "unknown", why: "echo" });
  });

  it("eine andere Datei, die später unter demselben Pfad liegt, erbt den Verlauf nicht", async () => {
    await put(1, 4, "two");
    await renamed("Severance.S01E02.German.1080p.WEB-GRP.mkv", 4);
    await put(1, 4, "something longer than before");
    await fs.appendFile(at(rel(1, 4)), "!");
    expect((await check(1)).S01E04).toMatchObject({ verdict: "unknown", why: "silent" });
  });
});

describe("Spuren und Grenzen", () => {
  it("ein Titel in der Datei, der nur den jetzigen Namen wiederholt, ist keine Spur", async () => {
    await put(1, 1, "one", { says: "Severance - S01E01" });
    expect((await check(1)).S01E01).toMatchObject({ verdict: "unknown", why: "silent", traces: [], hash: "unknown" });
  });

  it("eine Staffel: eine Datei, die bleibt, wird nie überschrieben, auch aus einer ungeprüften Staffel", async () => {
    await put(1, 1, "x", sure(2, 1));
    await put(2, 1, "y");
    const rows = await check(1);
    expect(rows.S01E01).toMatchObject({ verdict: "other", fixable: false, occupiedBy: ["Severance - S02E01.mkv"] });
  });

  it("eine andere Serie wird mit Titel, Staffel und Folge genannt", async () => {
    await put(1, 1, "dark");
    hashes.set((await movieHash(at(rel(1, 1))))!, { kind: "series", ids: { tmdb: "70523" }, season: 1, episode: 2 });
    expect((await check(1)).S01E01).toMatchObject({
      verdict: "other",
      ticked: false,
      probably: { title: "Dark (2017)", code: "S01E02", episodeTitle: "Lügen" },
    });
  });

  it.each([
    ["limit", "limit"],
    ["access", "access"],
    ["service", "service"],
  ] as const)("OpenSubtitles antwortet nicht (%s): gezeigt, kein Urteil, nicht weiter gefragt", async (scope, state) => {
    await put(1, 1, "a");
    await put(1, 2, "b");
    identify.mockRejectedValue(new SubtitleError("x", scope));
    const rows = await check(1);
    expect(identify).toHaveBeenCalledTimes(1);
    expect(content.get(titleId)!.lookups).toBe(state);
    expect(Object.values(rows).map((r) => [r.verdict, r.hash])).toEqual(Array(2).fill(["unknown", "skipped"]));
  });

  it.each([
    ["nokey", { ...access, apiKey: "" }],
    ["off", { ...access, identify: false }],
  ] as const)("ohne Einrichtung (%s) erfährt OpenSubtitles nichts, der Rest zählt", async (state, subtitles) => {
    setSettings(db, { subtitles });
    await put(1, 1, "a", { says: "Severance.S01E03.German.WEB-GRP" });
    const rows = await check(1);
    expect(identify).not.toHaveBeenCalled();
    expect(content.get(titleId)!.lookups).toBe(state);
    expect(rows.S01E01).toMatchObject({ verdict: "unknown", why: "hint", probably: { code: "S01E03" } });
  });

  it("zehn verschobene, drei belegt: die übrigen sind abgeleitet und nicht angehakt", async () => {
    for (let e = 1; e <= 10; e++) await put(2, e, `#${e}`, [2, 5, 8].includes(e) ? { is: [2, e - 1] } : {});
    const rows = Object.values(await check(2));
    expect(rows.map((r) => (r.verdict === "other" ? r.level : r.why))).toEqual([
      "border",
      "one",
      "pattern",
      "pattern",
      "one",
      "pattern",
      "pattern",
      "one",
      "pattern",
      "pattern",
    ]);
  });

  it("läuft nur eine zur Zeit und lässt sich abbrechen", async () => {
    await put(1, 1, "a");
    await put(1, 2, "b");
    let release!: () => void;
    identify.mockImplementation(() => new Promise((resolve) => (release = () => resolve(undefined))));
    const running = content.start(titleId);
    expect(() => content.start(titleId)).toThrow("content_error_busy");
    await vi.waitFor(() => expect(identify).toHaveBeenCalled());
    expect(content.get(titleId)).toMatchObject({ state: "running", done: 0, total: 2 });
    content.close(titleId);
    release();
    await running;
    expect(content.get(titleId)).toMatchObject({ state: "cancelled", rows: [] });
    expect(identify).toHaveBeenCalledTimes(1);
  });
});
