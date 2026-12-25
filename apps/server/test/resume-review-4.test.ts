import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  addToInbox,
  allItems,
  createJob,
  createWatchFolder,
  type Db,
  failInterruptedJobs,
  getItem,
  getJob,
  type JobConfig,
  type JobKind,
  listOperations,
  openDatabase,
  setSettings,
  updateItem,
  updateJob,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JOB_WAITS, JobService } from "~/server/jobs.server";
import type { WatchService } from "~/server/watch.server";

let tmp: string;
let db: Db;
let watch: WatchService | undefined;
/** While set, the metadata source answers only when this settles. */
let gate: Promise<void> | undefined;
const log = { info: () => {}, error: () => {} };
class Slow extends DemoProvider {
  override async searchSeries(...args: Parameters<DemoProvider["searchSeries"]>) {
    await gate;
    return super.searchSeries(...args);
  }
}
const service = () =>
  new JobService({ db, bus: new EventBus(), provider: () => new Slow(), log, notify: async () => {}, notifyInbox: async () => {} });

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-review4-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  await fs.mkdir(path.join(tmp, "media"));
  watch = undefined;
  gate = undefined;
});
afterEach(async () => {
  await watch?.stop();
  await fs.rm(tmp, { recursive: true, force: true });
});

const NAME = "Severance.S02E01.German.DL.1080p.WEB.h264-GRP";
const E1 = `dl/pack/${NAME}.mkv`;
const E2 = E1.replace("E01", "E02");
async function touch(rel: string, content = rel) {
  const full = path.join(tmp, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content);
  return full;
}
const config = (extra: Partial<JobConfig> = {}): JobConfig => ({
  mode: "media",
  preset: "jellyfin",
  action: "move",
  conflictPolicy: "skip",
  targetRoot: path.join(tmp, "media"),
  autoThreshold: 0.9,
  ...extra,
});
const read = (file: string) => fs.readFile(file, "utf8").catch(() => undefined);

async function analysed(kind: JobKind, extra: Partial<JobConfig> = {}, status: "executing" | "ready" = "executing") {
  const before = service();
  const job = await before.create({ paths: [path.join(tmp, "dl/pack")], config: config(extra), kind: "manual" });
  await before.idle();
  updateJob(db, job.id, { status, kind });
  return job;
}
async function restart() {
  const jobs = service();
  const waiting = await jobs.resume(failInterruptedJobs(db));
  await jobs.idle();
  return { jobs, waiting };
}
/** Runs the job and stops the server between a file's place in the library and its entry in the history. */
async function crash(jobId: number) {
  const jobs = service();
  let snapshot: Uint8Array | undefined;
  (jobs as unknown as { record: () => void }).record = () => {
    snapshot ??= db.$client.serialize();
    throw new Error("crash");
  };
  updateJob(db, jobId, { status: "ready" });
  await jobs.executeNow(jobId).catch(() => {});
  const file = path.join(tmp, `after-${jobId}.sqlite`);
  await fs.writeFile(file, snapshot!);
  db = openDatabase(file);
}
const folder = (options: object = {}) =>
  createWatchFolder(db, {
    name: "L",
    path: path.join(tmp, "dl"),
    options: { action: "copy", conflictPolicy: "suffix", ...options },
    targets: { series: path.join(tmp, "media") },
    stableSeconds: 1,
  });

/** As `crash`, but the server stops while the copy is written: the old file is aside, the new one is not there. */
async function crashInCopy(jobId: number, old: string) {
  const { from, to } = { from: allItems(db, jobId)[0]!.sourcePath, to: allItems(db, jobId)[0]!.targetPath! };
  await fs.mkdir(path.dirname(to), { recursive: true });
  const backup = `${to}.namarr-bak-${Date.now()}`;
  await fs.writeFile(backup, old);
  const { size } = await fs.stat(from);
  const { setStep } = await import("@namarr/db");
  const { partialOf } = await import("@namarr/core");
  setStep(db, { jobId, itemId: allItems(db, jobId)[0]!.id, action: "move", from, to, size, part: partialOf(to), backup });
  return to;
}
const away = (name: string) => fs.rename(path.join(tmp, name), path.join(tmp, `${name}-away`));
const back = async (name: string) => {
  await fs.rm(path.join(tmp, name), { recursive: true, force: true });
  await fs.rename(path.join(tmp, `${name}-away`), path.join(tmp, name));
};

it("Absturz beim Ersetzen, die Quelle ist inzwischen gelöscht: die alte Datei der Bibliothek kommt trotzdem zurück", async () => {
  const file = await touch(E1, "neu");
  const job = await analysed("watch", { conflictPolicy: "overwrite" });
  const target = await crashInCopy(job.id, "alt");
  await fs.rm(file);
  const { jobs, waiting } = await restart();
  await jobs.resume(waiting);
  expect(await read(target)).toBe("alt");
});

it("eine Quelle ist für immer weg: die übrigen Dateien des Jobs werden trotzdem wieder nachgeholt", async () => {
  const file = await touch(E1);
  await touch(E2);
  const job = await analysed("watch");
  const other = allItems(db, job.id)[1]!;
  updateItem(db, other.id, { state: "needs_review", matchJson: { ...other.matchJson!, sourceFailed: true } });
  addToInbox(db, other.id, "x");
  await fs.rm(file);
  const { jobs, waiting } = await restart();
  await jobs.resume(waiting);
  await jobs.idle();
  await jobs.retryUnavailable();
  await jobs.idle();
  expect(getItem(db, other.id)!.state).toBe("done");
});

it("jemand gibt eine Eingangsdatei des wartenden Jobs frei: die unterbrochene Datei läuft danach trotzdem weiter", async () => {
  await touch(E1);
  await touch(E2);
  const job = await analysed("watch");
  const [open, waits] = allItems(db, job.id);
  updateItem(db, waits!.id, { state: "needs_review" });
  addToInbox(db, waits!.id, "x");
  await away("dl");
  const { jobs, waiting } = await restart();
  expect(waiting).toHaveLength(1);
  await back("dl");
  const ready = await jobs.approve([waits!.id]);
  await jobs.executeNow(job.id, { itemIds: ready.get(job.id)! });
  await jobs.resume(waiting);
  await jobs.idle();
  expect(getItem(db, waits!.id)!.state).toBe("done");
  expect(getItem(db, open!.id)!.state).toBe("done");
});

it("jemand startet den wartenden Job, während das Laufwerk der Bibliothek fehlt: die alte Datei kommt mit dem Laufwerk zurück", async () => {
  await touch(E1, "neu");
  const job = await analysed("manual", { conflictPolicy: "overwrite" });
  const target = await crashInCopy(job.id, "alt");
  await away("media");
  const { jobs, waiting } = await restart();
  expect(waiting).toHaveLength(1);
  await jobs.executeNow(job.id).catch(() => {});
  await back("media");
  await jobs.resume(waiting);
  await jobs.idle();
  await jobs.undo({ jobId: job.id });
  expect(await read(target)).toBe("alt");
});

it("Hook-Job für eine Serie, der Filmordner wurde nie angelegt: der Job läuft nach dem Neustart weiter", async () => {
  await touch(E1);
  const job = createJob(db, {
    sourcePaths: [path.join(tmp, "dl/pack")],
    config: config({ targetRoot: undefined, targets: { series: path.join(tmp, "media"), movie: path.join(tmp, "movies") } }),
    kind: "hook",
  });
  const { jobs, waiting } = await restart();
  await jobs.resume(waiting);
  await jobs.idle();
  expect(getJob(db, job.id)!.status).toBe("done");
});

it("Ordner abgeschaltet, die Datei war beim Absturz schon verschoben: sie gilt als erledigt und wartet nicht im Eingang", async () => {
  await touch(E1);
  const w = folder({ action: "move" });
  const job = await analysed("watch");
  updateJob(db, job.id, { watchFolderId: w.id });
  await crash(job.id);
  const { updateWatchFolder } = await import("@namarr/db");
  updateWatchFolder(db, w.id, { enabled: false });
  await restart();
  expect(listOperations(db, { jobId: job.id })).toHaveLength(1);
  expect(allItems(db, job.id)[0]!.state).toBe("done");
});

it("noch ein Absturz gleich nach dem Nachtragen: die Datei steht nur einmal im Verlauf", async () => {
  await touch(E1);
  const job = await analysed("watch");
  await crash(job.id);
  let snapshot: Uint8Array | undefined;
  const stopping = {
    error: () => {},
    // Between the entry in the history and the job forgetting its step
    info: (_: unknown, text?: string) => {
      if (text?.includes("added to the history")) snapshot = db.$client.serialize();
    },
  };
  const jobs = new JobService({ db, bus: new EventBus(), provider: () => new Slow(), log: stopping, notify: async () => {} });
  await jobs.resume(failInterruptedJobs(db));
  await jobs.idle();
  const file = path.join(tmp, "second.sqlite");
  await fs.writeFile(file, snapshot!);
  db = openDatabase(file);
  await restart();
  expect(listOperations(db, { jobId: job.id })).toHaveLength(1);
});

it("erst das Erkennen zeigt, dass der Bibliotheksordner fehlt: auch dann wird er nicht angelegt, sondern gewartet", async () => {
  await touch(E1);
  const job = createJob(db, { sourcePaths: [path.join(tmp, "dl/pack")], config: config(), kind: "watch" });
  await away("media");
  const { jobs, waiting } = await restart();
  expect(waiting).toEqual([]);
  expect(await fs.readdir(tmp)).not.toContain("media");
  const still = await jobs.resume(waiting);
  expect(still).toHaveLength(1);
  await back("media");
  await jobs.resume(still);
  await jobs.idle();
  expect(getJob(db, job.id)!.status).toBe("done");
});

it("ein wartender Job, der noch nichts erkannt hat, lässt sich nicht von Hand starten und wird dabei nicht vergessen", async () => {
  await touch(E1);
  const job = createJob(db, { sourcePaths: [path.join(tmp, "dl/pack")], config: config(), kind: "watch" });
  await away("dl");
  const { jobs, waiting } = await restart();
  expect(() => jobs.executeNow(job.id)).toThrow(JOB_WAITS);
  await back("dl");
  await jobs.resume(waiting);
  await jobs.idle();
  expect(getJob(db, job.id)!.status).toBe("done");
});

it("von Hand gestartet, das Laufwerk fehlt: es wird gesagt, und der Job läuft weiter, wenn es da ist", async () => {
  await touch(E1);
  const job = await analysed("watch");
  await away("media");
  const { jobs, waiting } = await restart();
  await expect(jobs.executeNow(job.id)).rejects.toThrow(JOB_WAITS);
  expect(getJob(db, job.id)!.status).toBe("failed");
  await back("media");
  await jobs.resume(waiting);
  await jobs.idle();
  expect(getJob(db, job.id)!.status).toBe("done");
});

it("das Laufwerk der Downloads fehlt noch: die ersetzte Datei der Bibliothek ist gleich wieder da, der Job folgt später", async () => {
  await touch(E1, "neu");
  const job = await analysed("watch", { conflictPolicy: "overwrite" });
  const target = await crashInCopy(job.id, "alt");
  await away("dl");
  const { jobs, waiting } = await restart();
  expect(waiting).toHaveLength(1);
  expect(await read(target)).toBe("alt");
  await back("dl");
  await jobs.resume(waiting);
  await jobs.idle();
  expect(await read(target)).toBe("neu");
  await jobs.undo({ jobId: job.id });
  expect(await read(target)).toBe("alt");
});
