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
  insertItems,
  type JobConfig,
  type JobKind,
  listJobs,
  listOperations,
  openDatabase,
  setSettings,
  updateItem,
  updateJob,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { WatchService } from "~/server/watch.server";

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
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-review3-")));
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
const library = async (ext = ".mkv") =>
  (await fs.readdir(path.join(tmp, "media"), { recursive: true }).catch(() => [] as string[])).filter((f) => f.endsWith(ext));
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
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

it("am Ziel liegt eine fremde Datei gleicher Größe und Zeit, aber mit anderem Inhalt: die Quelle wird nicht gelöscht", async () => {
  const file = await touch(E1, "AAAA");
  const job = await analysed("watch");
  const target = allItems(db, job.id)[0]!.targetPath!;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, "BBBB");
  const { atime, mtime } = await fs.stat(file);
  await fs.utimes(target, atime, mtime);
  await restart();
  expect(await read(file)).toBe("AAAA");
});

it("die ersetzte Datei stammt selbst von namarr: Absturz vor dem Eintrag, Rückgängig bringt sie zurück", async () => {
  const first = await touch(E1, "alt");
  const one = await analysed("watch", {}, "ready");
  await service().executeNow(one.id);
  expect(await read(first)).toBeUndefined();
  await touch(E1, "besser");
  const two = await analysed("watch", { action: "copy", conflictPolicy: "overwrite" });
  const target = allItems(db, two.id)[0]!.targetPath!;
  await crash(two.id);
  const { jobs } = await restart();
  await jobs.undo({ jobId: two.id });
  expect(await read(target)).toBe("alt");
});

it("Staffel in zwei Jobs gemeldet, beim Erkennen des ersten unterbrochen: keine Folge bleibt liegen", async () => {
  await touch(E1);
  await touch(E2);
  const paths = [path.join(tmp, "dl/pack")];
  const one = createJob(db, { sourcePaths: paths, config: config(), kind: "watch" });
  insertItems(
    db,
    [E1, E2].map((f) => ({ jobId: one.id, sourcePath: path.join(tmp, f), size: f.length, state: "parsed" as const })),
  );
  updateJob(db, one.id, { status: "matching" });
  // The second flush of the same release folder waits behind it
  createJob(db, { sourcePaths: paths, config: config(), kind: "watch" });
  await restart();
  expect(await library()).toHaveLength(2);
});

it("von Hook und Ordner gemeldet, Absturz zwischen Datei und Untertitel: der Untertitel kommt nach", async () => {
  await touch(E1);
  await touch(E1.replace(".mkv", ".de.srt"));
  const one = await analysed("watch");
  await analysed("hook");
  const item = allItems(db, one.id)[0]!;
  expect(item.companions).toHaveLength(1);
  // The file is moved, neither history nor subtitle are done
  await crash(one.id);
  await restart();
  expect(await library(".srt")).toHaveLength(1);
  expect(getItem(db, item.id)!.state).toBe("done");
});

it("noch ein Neustart, während der Job auf sein Laufwerk wartet: er läuft danach trotzdem weiter", async () => {
  await touch(E1);
  const job = await analysed("watch");
  await fs.rename(path.join(tmp, "dl"), path.join(tmp, "away"));
  expect((await restart()).waiting).toHaveLength(1);
  await fs.rename(path.join(tmp, "away"), path.join(tmp, "dl"));
  await restart();
  expect(getJob(db, job.id)!.status).toBe("done");
});

it("das Laufwerk ist wieder da und jemand startet den wartenden Job selbst: die beiseitegelegte Datei bleibt zurückholbar", async () => {
  await touch(E1, "neu");
  const job = await analysed("manual", { conflictPolicy: "overwrite" });
  const target = allItems(db, job.id)[0]!.targetPath!;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(`${target}.namarr-bak-${Date.now()}`, "alt");
  await fs.rename(path.join(tmp, "media"), path.join(tmp, "away"));
  const { jobs, waiting } = await restart();
  expect(waiting).toHaveLength(1);
  await fs.rename(path.join(tmp, "away"), path.join(tmp, "media"));
  await jobs.executeNow(job.id);
  await jobs.resume(waiting);
  await jobs.undo({ jobId: job.id });
  expect(await read(target)).toBe("alt");
});

it("der überwachte Ordner hat die Datei gerade erkannt, sein Job kommt gleich: der wartende Job kopiert sie nicht zusätzlich", {
  timeout: 20_000,
}, async () => {
  const w = folder();
  const file = await touch(`dl/${NAME}.mkv`);
  createJob(db, {
    sourcePaths: [file],
    config: config({ action: "copy", conflictPolicy: "suffix" }),
    kind: "watch",
    watchFolderId: w.id,
  });
  await fs.rename(path.join(tmp, "dl"), path.join(tmp, "away"));
  const { jobs, waiting } = await restart();
  expect(waiting).toHaveLength(1);
  await fs.rename(path.join(tmp, "away"), path.join(tmp, "dl"));
  const bus = new EventBus();
  const detected = new Promise<void>((resolve) => bus.subscribe((e) => e.type === "watch.detected" && resolve()));
  watch = new WatchService({ db, bus, jobs, log }, 1500, 60_000);
  await watch.reload();
  await detected;
  await jobs.resume(waiting);
  await jobs.idle();
  await pause(2000);
  await jobs.idle();
  expect(await library()).toHaveLength(1);
});

it.each(["aufgegeben", "danach von Hand erledigt"])(
  "aufgegebener Job für einen Serienordner (%s): spätere neue Folgen darin nimmt der Ordner weiter",
  { timeout: 20_000 },
  async (what) => {
    const w = folder({ poll: true });
    await touch(E1);
    const job = await analysed("watch", { action: "copy" });
    updateJob(db, job.id, { watchFolderId: w.id, config: { ...getJob(db, job.id)!.config, resumed: 3 } });
    const { jobs } = await restart();
    expect(getJob(db, job.id)!.status).toBe("failed");
    if (what !== "aufgegeben") await jobs.executeNow(job.id);
    await pause(100);
    watch = new WatchService({ db, bus: new EventBus(), jobs, log }, 50, 100);
    await watch.reload();
    await pause(300);
    await touch(E2);
    await pause(3000);
    expect(listJobs(db)).toHaveLength(2);
  },
);

it("die Quelle wird gerade nachgeholt, während der Job auf sein Laufwerk wartet: er wird nicht vergessen", async () => {
  await touch(E1);
  await touch(E2);
  const job = await analysed("watch");
  const [a, b] = allItems(db, job.id);
  // E02 waits in the inbox for the metadata source, E01 was running
  updateItem(db, b!.id, { state: "needs_review", matchJson: { ...b!.matchJson!, sourceFailed: true } });
  addToInbox(db, b!.id, "x");
  await fs.rename(path.join(tmp, "dl"), path.join(tmp, "away"));
  const jobs = service();
  let waiting = await jobs.resume(failInterruptedJobs(db));
  expect(waiting).toHaveLength(1);
  let open = () => {};
  gate = new Promise((r) => (open = r));
  const retry = jobs.retryUnavailable();
  // The retry leaves a waiting job alone; its turn comes after it went on
  expect(getJob(db, job.id)!.status).toBe("failed");
  waiting = await jobs.resume(waiting);
  await fs.rename(path.join(tmp, "away"), path.join(tmp, "dl"));
  open();
  await retry;
  await jobs.idle();
  await jobs.resume(waiting);
  await jobs.idle();
  expect(getItem(db, a!.id)!.state).toBe("done");
});

it("Serienordner liegt über einen Link auf einem anderen Laufwerk: die Datei eines anderen Jobs gilt nicht als eigene", async () => {
  await touch(E1);
  await fs.mkdir(path.join(tmp, "disk2"));
  await fs.symlink(path.join(tmp, "disk2"), path.join(tmp, "media/Severance (2022)"));
  const one = await analysed("watch", { action: "copy" }, "ready");
  const two = await analysed("hook", { action: "copy" });
  const jobs = service();
  await jobs.executeNow(one.id);
  expect(listOperations(db, { jobId: one.id })).toHaveLength(1);
  const { jobs: after } = await restart();
  await after.undo({ jobId: two.id });
  // Still there: only the first job put it in place
  expect((await fs.readdir(path.join(tmp, "disk2"), { recursive: true })).filter((f) => f.endsWith(".mkv"))).toHaveLength(1);
});
