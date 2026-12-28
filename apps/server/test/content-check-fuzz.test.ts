import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type FileIdentity, type ProbeInfo, partialOf, replaceFile } from "@namarr/core";
import {
  allItems,
  createJob,
  type Db,
  failInterruptedJobs,
  insertItems,
  insertOperation,
  listLibraryFiles,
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
/** Every fourth seed: the files lie directly in the library root, where an empty mount point takes their folder along. */
let flat = false;
const rel = (season: number, episode: number) =>
  `${flat ? "" : `Severance/Season ${two(season)}/`}Severance - S${two(season)}E${two(episode)}.mkv`;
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
    // Old versions that "Remove tracks" keeps are no file of the library
    if (name.includes("namarr-bak")) continue;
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
const _swap = async () => {
  await put(1, 1, "two", sure(1, 2));
  await put(1, 2, "one", sure(1, 1));
  return preview(await check(1));
};
const _paths = () =>
  listLibraryFiles(db, titleId)
    .map((f) => `${path.relative(root, f.path)}|${f.episode}`)
    .sort();

type Kind = "eio" | "dead" | "cancel" | "away" | "empty" | "crash" | "taken" | "replaced" | "gone";
const KINDS: Kind[] = ["eio", "dead", "cancel", "away", "empty", "crash", "taken", "replaced", "gone"];

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const HANG = new Promise<never>(() => {});
let foreign = 0;
let away = false;
let lost: Set<string>;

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

/** Between the steps of a job: another one takes tracks out of a video, or Sonarr puts another file in its place. */
async function meddle(how: "tracks" | "replaced", pick: number): Promise<number | undefined> {
  const videos = Object.entries(await onDisk())
    .filter(([f, c]) => c.startsWith("real") && f.endsWith(".mkv"))
    .sort();
  const [name, what] = videos[Math.floor(pick * videos.length)] ?? [];
  if (!name) return undefined;
  const file = at(name);
  // What the server does before it replaces a file
  await jobs.inFileQueue(() => jobs.settleFirst());
  if ((await onDisk())[name] !== what) return undefined;
  if (how === "replaced") {
    lost.add(what!);
    await fs.writeFile(`${file}.new`, tag(`foreign${++foreign}`));
    await fs.rename(`${file}.new`, file);
    return undefined;
  }
  const old = await fs.readFile(file);
  await fs.writeFile(partialOf(file), old.subarray(0, old.length - 1000));
  const done = await replaceFile(file, partialOf(file));
  setFileSize(db, file, done.size);
  return insertOperation(db, {
    action: "tracks",
    fromPath: done.from,
    toPath: done.to,
    size: done.size,
    inode: done.inode,
    mtime: Math.floor(done.mtime!),
    backupPath: done.backup,
    removed: { audio: 1, subtitles: 0, size: old.length },
    createdDirs: [],
  }).id;
}

/** Injects `kind` at the n-th rename below the library; resolves `hit` when it happened. */
function inject(n: number, kind: Kind, jobId: number) {
  let count = 0;
  let crashed!: () => void;
  const crash = new Promise<"crash">((r) => {
    crashed = () => r("crash");
  });
  const state = {
    hit: false,
    crash,
    get count() {
      return count;
    },
  };
  broken.before = async (from) => {
    if (from.startsWith(`${root}-`) || from === root) return;
    count++;
    if (kind === "gone" && count === n) {
      state.hit = away = true;
      broken.before = broken.after = undefined;
      await fs.rename(root, `${root}-away`);
      if (n % 2) await fs.mkdir(root);
      return;
    }
    if ((kind === "eio" && count === n) || (kind === "dead" && count >= n)) {
      state.hit = true;
      throw new Error("EIO injected");
    }
  };
  broken.after = async (from, to) => {
    if (count !== n || state.hit || from === root) return;
    if (kind === "eio" || kind === "dead") return;
    state.hit = true;
    if (kind === "cancel") jobs.cancel(jobId);
    if (kind === "crash") {
      crashed();
      await HANG;
    }
    if (kind === "away" || kind === "empty") {
      away = true;
      const b = [broken.before, broken.after];
      broken.before = broken.after = undefined;
      await fs.rename(root, `${root}-away`);
      if (kind === "empty") await fs.mkdir(root);
      [broken.before, broken.after] = b as [typeof broken.before, typeof broken.after];
    }
    if (kind === "taken" && !from.includes("namarr-swap"))
      await fs.writeFile(from, tag(`foreign${++foreign}`), { flag: "wx" }).catch(() => {});
    if (kind === "replaced") {
      lost.add((await fs.readFile(to, "latin1")).slice(0, 20).trim());
      await fs.writeFile(`${to}.new`, tag(`foreign${++foreign}`));
      const b = broken.before;
      broken.before = undefined;
      broken.after = undefined;
      await fs.rename(`${to}.new`, to);
      broken.before = b;
    }
  };
  return state;
}
async function heal() {
  broken.before = broken.after = undefined;
  broken.from = undefined;
  if (away) {
    await fs.rmdir(root).catch(() => {});
    await fs.rename(`${root}-away`, root);
    away = false;
  }
}

type Only = { phase?: string; kind?: Kind; n?: number; calm?: boolean; rerun?: boolean };

async function scenario(seed: number, only?: Only): Promise<string[]> {
  const r = rng(seed);
  const pick = <T>(a: T[]) => a[Math.floor(r() * a.length)]!;
  foreign = 0;
  lost = new Set();
  away = false;
  flat = seed % 4 === 0;
  if (flat) setSettings(db, { formats: [{ id: "f-t", name: "t", kind: "series", template: "{n} - {s00e00}" }] });
  // a partial permutation of episodes 1..9
  const size = 2 + Math.floor(r() * 5);
  const eps = [1, 2, 3, 4, 5, 6, 7, 8, 9].sort(() => r() - 0.5);
  const from = eps.slice(0, size);
  const to = [...from];
  const cut = r() < 0.6 ? size : 2;
  for (let i = 0; i < size; i++)
    if (i < cut) to[i] = from[(i + 1) % cut]!;
    else to[i] = i === size - 1 ? eps[size]! : from[i + 1]!;
  const contents: string[] = [];
  const owner = new Map<number, string>();
  for (let i = 0; i < size; i++) {
    const what = `real${to[i]}`;
    const id = await put(1, from[i]!, what, sure(1, to[i]!));
    owner.set(id, what);
    contents.push(what);
    if (r() < 0.45) {
      await fs.writeFile(at(rel(1, from[i]!).replace(".mkv", ".de.srt")), `sub${to[i]}`);
      contents.push(`sub${to[i]}`);
    }
  }
  const start = await onDisk();
  const { jobId, items } = await preview(await check(1));
  const goal = Object.fromEntries(
    Object.values(start).map((c) => [rel(1, Number(c.slice(-1))).replace(".mkv", c.startsWith("sub") ? ".de.srt" : ".mkv"), c]),
  );
  const phase = only?.phase ?? pick(["run", "undo", "run+resume", "run+again", "undo+resume"]);
  const kind = only?.kind ?? pick(KINDS);
  const n = only?.n ?? 1 + Math.floor(r() * (contents.length + 3));
  const kind2 = pick(KINDS);
  const n2 = only?.calm ? 999 : 1 + Math.floor(r() * 4);
  // Now and then somebody else is at the files too
  const chance = r();
  const meddling = (!only || only.rerun) && chance < 0.3 ? (chance < 0.2 ? ("tracks" as const) : ("replaced" as const)) : undefined;
  const moment = pick(["before", "during", "after"]);
  const which = r();
  const tracked: number[] = [];
  const meddleAt = async (now: string) => {
    if (!meddling || moment !== now || away) return;
    const id = await meddle(meddling, which);
    if (id !== undefined) tracked.push(id);
  };
  const label = `seed ${seed} ${phase} ${kind}@${n} ${phase.includes("+") ? `${kind2}@${n2}` : ""} [${from.map((f, i) => `${f}>${to[i]}`)}] items ${items.length}${meddling ? ` ${meddling}:${moment}` : ""}`;
  const bad: string[] = [];
  const say = (m: string) => bad.push(`${label}: ${m}`);

  const step = async (work: () => Promise<unknown>, k: Kind, at_: number) => {
    const s = inject(at_, k, jobId);
    const res = await Promise.race([
      work().then(
        () => "ok",
        (e) => `threw ${e}`,
      ),
      s.crash,
    ]);
    if (res === "crash") {
      broken.before = broken.after = undefined;
      const i = failInterruptedJobs(db);
      fresh();
      return { ...s, interrupted: i };
    }
    return { ...s, interrupted: [] as ReturnType<typeof failInterruptedJobs> };
  };
  const noHidden = async (when: string) => {
    const h = away ? [] : await hidden();
    const told = JSON.stringify(allItems(db, jobId).map((i) => i.error));
    for (const f of h) if (!told.includes(path.basename(f))) say(`${when}: hidden and nobody told: ${f}`);
  };
  let interrupted: ReturnType<typeof failInterruptedJobs> = [];
  if (phase.startsWith("undo")) await run(jobId);
  await meddleAt("before");
  const first = await step(() => (phase.startsWith("undo") ? jobs.undo({ jobId }) : run(jobId)), kind, n);
  interrupted = first.interrupted;
  let hit = first.hit;
  if (!interrupted.length && kind !== "crash") await noHidden("after first");
  if (phase.includes("+")) {
    // While the fault still holds the loop comes by once
    if (away) {
      broken.before = broken.after = undefined;
      interrupted = await jobs.resume(interrupted);
      await jobs.idle();
    }
    await heal();
    await meddleAt("during");
    const second = await step(
      async () => {
        if (phase.endsWith("again")) {
          await jobs.resume(interrupted);
          await run(jobId).catch(() => {});
        } else interrupted = await jobs.resume(interrupted);
        await jobs.idle();
      },
      kind2,
      n2,
    );
    hit ||= second.hit;
    if (second.interrupted.length) interrupted = second.interrupted;
  }
  if (away) {
    broken.before = broken.after = undefined;
    interrupted = await jobs.resume(interrupted);
    await jobs.idle();
  }
  await heal();
  if (!phase.includes("+")) await meddleAt("during");
  await jobs.resume(interrupted);
  await jobs.idle();
  await jobs.resume([]);
  await jobs.idle();
  await new Promise((q) => setTimeout(q, 5));

  const sorted = (d: Record<string, string>) => JSON.stringify(Object.entries(d).sort());
  const openRows = () => (db.$client.query("SELECT count(*) AS n FROM operations WHERE undone_at = 0").get() as { n: number }).n;
  const check1 = async (when: string) => {
    const d = await onDisk();
    // A move that the disk can tell of is not left open
    if (!foreign && openRows()) say(`${when}: ${openRows()} moves stay open`);
    const seen = Object.values(d);
    for (const c of contents) {
      const k = seen.filter((x) => x === c).length;
      if (k !== 1 && !(lost.has(c) && k === 0)) say(`${when}: ${c} exists ${k} times`);
    }
    for (const f of Object.keys(d)) if (f.includes("namarr-swap")) say(`${when}: HIDDEN ${f} (${d[f]})`);
    const lib = listLibraryFiles(db, titleId);
    for (const f of lib) {
      const c = d[path.relative(root, f.path)];
      if (!c) say(`${when}: library names ${path.basename(f.path)}, nothing there`);
    }
    for (const [f, c] of Object.entries(d))
      if (c.startsWith("real") && !lib.some((l) => l.path === at(f))) say(`${when}: library misses ${path.basename(f)} (${c})`);
    // swapped by halves without anybody hearing?
    const states = allItems(db, jobId);
    for (const i of states) {
      const c = Object.entries(start).find(([f]) => at(f) === i.sourcePath)![1];
      const now = Object.entries(d).find(([, x]) => x === c)?.[0];
      if (!now) continue;
      const where = at(now) === i.sourcePath ? "source" : at(now) === i.targetPath ? "target" : "elsewhere";
      if (i.state === "done" && where !== "target") say(`${when}: item of ${c} is done but file is at ${where}`);
      if (i.state !== "done" && where === "target") say(`${when}: item of ${c} is ${i.state} (${i.error}) but file is at target`);
      // Its subtitle lies next to it, or the entry says why not
      const sub = Object.entries(d).find(([, x]) => x === c.replace("real", "sub"))?.[0];
      if (sub && sub !== now.replace(".mkv", ".de.srt") && !i.error) say(`${when}: the subtitle of ${c} is apart from it, without word`);
      if (where === "elsewhere" && !i.error) say(`${when}: ${c} elsewhere without word`);
    }
  };
  await check1("settled");
  // A run that nothing disturbed does what was previewed
  if (phase.startsWith("run") && !hit && !foreign && !meddling && sorted(await onDisk()) !== sorted(goal))
    say("nothing went wrong, and it is not as previewed");
  if (only?.rerun && phase.startsWith("run")) {
    // Once more: at the goal, or all as it began, or every entry that is not done says why
    await jobs.executeNow(jobId, { action: "move" }).catch(() => {});
    await jobs.idle();
    await check1("after rerun");
    const d = sorted(await onDisk());
    const silent = allItems(db, jobId).filter((i) => i.state !== "done" && i.state !== "skipped" && !i.error);
    if (!foreign && d !== sorted(goal) && d !== sorted(start) && silent.length)
      say(`after rerun: neither goal nor start, and ${silent.map((i) => i.state)} without a reason`);
  }
  await meddleAt("after");
  if (tracked.length) {
    // Refused or not: everything stays true. Then all of it goes back, the newest first
    await jobs.undo({ jobId });
    await check1("after undo past new tracks");
  }
  // Undo: all back, or refused with a reason and nothing hidden
  const u = await jobs.undo(tracked.length ? { since: new Date(1) } : { jobId });
  const post = await onDisk();
  if (!u.failed.length && !foreign && sorted(post) !== sorted(start)) say(`undo said ok (${u.undone}), disk is not as before`);
  if (u.failed.length && !foreign)
    say(
      `undo refused without a foreign file: ${u.failed
        .map((f) => f.reason)
        .join("|")
        .slice(0, 200)}`,
    );
  if (u.failed.some((f) => !f.reason)) say("undo refused without a reason");
  await check1("after undo");
  return bad;
}
const FROM = Number(process.env.FUZZ_FROM ?? 1);
const COUNT = Number(process.env.FUZZ_COUNT ?? 100);
describe("Zufall", () => {
  if (process.env.FUZZ_ALL) {
    for (const s of [process.env.FUZZ_SEEDS ?? "3"].join().split(",").map(Number))
      for (const phase of (process.env.FUZZ_PHASES ?? "run,undo").split(","))
        for (const kind of KINDS)
          for (let n = 1; n <= 12; n++)
            it(`${phase} ${kind}@${n} seed ${s}`, async () => {
              expect(await scenario(s, { phase, kind, n, calm: true })).toEqual([]);
            }, 20000);
  } else
    for (let s = FROM; s < FROM + COUNT; s++) {
      it(`seed ${s}`, async () => {
        expect(await scenario(s)).toEqual([]);
      }, 20000);
      it(`seed ${s}, nach dem Abbruch noch einmal ausgeführt`, async () => {
        expect(await scenario(s, { rerun: true })).toEqual([]);
      }, 20000);
      it(`seed ${s}, ohne Fehler`, async () => {
        expect(await scenario(s, { phase: "run", kind: "eio", n: 999, calm: true })).toEqual([]);
      }, 20000);
    }
});
