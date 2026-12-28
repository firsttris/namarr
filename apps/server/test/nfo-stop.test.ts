import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { MetadataProvider } from "@namarr/core";
import { type Db, failInterruptedJobs, listOperations, openDatabase, setSettings, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { isOwnNfo, NfoService } from "~/server/nfo.server";

/**
 * The server stops at every change of the disk there is, before and after it, once and twice. Whatever it was doing,
 * after a start no video lies beside the info file of another episode, and undo ends where it all began.
 */

/** Changes of the disk until the server stops; from then on nothing it asks for happens any more. */
const stop = vi.hoisted(() => ({ left: Number.POSITIVE_INFINITY, after: false, hit: () => {}, dead: false }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const never = () => new Promise<never>(() => {});
  const guard =
    <A extends unknown[], R>(change: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      if (stop.dead) return never();
      if (--stop.left > 0) return change(...args);
      stop.dead = true;
      if (stop.after) await change(...args).catch(() => {});
      stop.hit();
      return never();
    };
  return {
    ...real,
    rename: guard(real.rename),
    link: guard(real.link),
    writeFile: guard(real.writeFile),
    unlink: guard(real.unlink),
    rm: guard(real.rm),
    rmdir: guard(real.rmdir),
    utimes: guard(real.utimes),
  };
});

const provider: MetadataProvider = {
  name: "tvdb",
  searchMovie: async () => [],
  searchSeries: async () => [],
  details: async () => ({ provider: "tvdb", id: "7", kind: "series", title: "Show" }),
  episodes: async () => [1, 2, 3].map((n) => ({ season: 1, episode: n, title: `Folge ${n}`, id: String(n) })),
};
const log = { info: () => {}, error: () => {} };

let tmp: string;
let db: Db;
afterEach(async () => {
  Object.assign(stop, { left: Number.POSITIVE_INFINITY, dead: false });
  await fs.rm(tmp, { recursive: true, force: true });
});

const at = (rel: string) => path.join(tmp, rel);
const video = (n: number) => `Show/Season 01/Show - S01E0${n}.mkv`;
const service = () => new JobService({ db, bus: new EventBus(), provider: () => provider, log });

/** A library of these episodes with their info files, and a job that is to rename them. */
async function setUp(moves: Record<number, number>) {
  Object.assign(stop, { left: Number.POSITIVE_INFINITY, dead: false });
  if (tmp) await fs.rm(tmp, { recursive: true, force: true });
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-stop-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  const title = upsertLibraryTitle(db, { provider: "tvdb", externalId: "7", kind: "series", title: "Show", rootFolder: tmp });
  await fs.mkdir(path.dirname(at(video(1))), { recursive: true });
  for (const n of Object.keys(moves).map(Number)) {
    await fs.writeFile(at(video(n)), `video ${n}`);
    upsertLibraryFile(db, { titleId: title.id, path: at(video(n)), size: 7, season: 1, episode: n });
  }
  const jobs = service();
  const nfo = new NfoService({ db, log, provider: () => provider, inFileQueue: (w) => jobs.inFileQueue(w), refresh: async () => {} });
  const { rows } = await nfo.preview(title.id);
  await nfo.write(
    title.id,
    rows.map((r) => ({ fileId: r.fileId, digest: r.digest! })),
  );
  const decided = Object.fromEntries(
    Object.entries(moves).map(([from, to]) => [
      at(video(Number(from))),
      { provider: "tvdb" as const, kind: "series" as const, id: "7", episodes: [{ season: 1, episode: to }] },
    ]),
  );
  const job = await jobs.create({
    paths: Object.keys(decided),
    config: {
      mode: "media",
      action: "move",
      conflictPolicy: "skip",
      targetRoot: tmp,
      template: { episode: "Show/Season {s00}/Show - S{s00}E{e00}" },
      decided,
    },
  });
  await jobs.idle();
  return { jobs, job };
}

/** The files that are no backups, with what they say. */
async function state(): Promise<Record<string, string>> {
  const dir = path.dirname(at(video(1)));
  const out: Record<string, string> = {};
  for (const name of (await fs.readdir(dir)).sort())
    if (!name.includes(".namarr-bak-")) out[name] = await fs.readFile(path.join(dir, name), "utf8");
  return out;
}

/** Every video has its info file again, and each says the number of its name. */
async function fitting(context: string) {
  const files = await state();
  for (const name of Object.keys(files)) if (name.endsWith(".mkv")) expect(files, context).toHaveProperty([name.replace(/mkv$/, "nfo")]);
  for (const [name, text] of Object.entries(files)) {
    expect(name, context).not.toMatch(/\.part$|namarr-swap/);
    if (!name.endsWith(".nfo")) continue;
    expect(files, context).toHaveProperty([name.replace(/nfo$/, "mkv")]);
    expect(await isOwnNfo(db, path.join(path.dirname(at(video(1))), name)), context).toBe(true);
    expect(text, context).toContain(`<episode>${/E0(\d)\.nfo$/.exec(name)![1]}</episode>`);
  }
}

/** Runs `work` until the server stops at the `k`-th change; false when it was done before that. */
async function until(k: number, after: boolean, work: () => Promise<unknown>): Promise<boolean> {
  const stopped = new Promise<true>((resolve) => Object.assign(stop, { left: k, after, dead: false, hit: () => resolve(true) }));
  const done = work().then(
    () => false,
    () => false,
  );
  const result = await Promise.race([stopped, done]);
  Object.assign(stop, { left: Number.POSITIVE_INFINITY, dead: false });
  return result;
}

const start = async () => {
  const jobs = service();
  await jobs.resume(failInterruptedJobs(db));
  await jobs.idle();
  return jobs;
};

describe.each([
  ["eine Folge verschoben", { 1: 2 }],
  ["zwei Folgen getauscht", { 1: 2, 2: 1 }],
])("Stopp an jeder Stelle: %s", (_, moves: Record<number, number>) => {
  it.each(["beim Umbenennen", "beim Zurücknehmen"])(
    "%s passt nach dem Start jede Infodatei, und alles geht zurück",
    async (when) => {
      let cases = 0;
      for (const after of [false, true]) {
        for (let k = 1; ; k++) {
          const { jobs, job } = await setUp(moves);
          const before = await state();
          const run = () => jobs.executeNow(job.id);
          if (when === "beim Zurücknehmen") await run();
          const stopped = await until(k, after, when === "beim Umbenennen" ? run : () => jobs.undo({ jobId: job.id }));
          if (!stopped) break;
          cases++;
          const context = `${when}, ${after ? "nach" : "vor"} Schritt ${k}`;
          // A second stop while the start tidies up, at another step each time
          const again = service();
          await until(1 + (k % 4), !after, async () => {
            await again.resume(failInterruptedJobs(db));
            await again.idle();
          });
          const last = await start();
          await fitting(`${context}, nach dem Start`);
          if (listOperations(db, { jobId: job.id }).length) await last.undo({ jobId: job.id });
          await fitting(context);
          expect(await state(), context).toEqual(before);
        }
      }
      expect(cases).toBeGreaterThan(6);
    },
    60_000,
  );
});
