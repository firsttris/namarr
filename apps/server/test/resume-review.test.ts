import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  allItems,
  createJob,
  createWatchFolder,
  type Db,
  failInterruptedJobs,
  getItem,
  getJob,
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
const log = { info: () => {}, error: () => {} };
const service = () =>
  new JobService({ db, bus: new EventBus(), provider: () => new DemoProvider(), log, notify: async () => {}, notifyInbox: async () => {} });

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-review-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  watch = undefined;
});
afterEach(async () => {
  await watch?.stop();
  await fs.rm(tmp, { recursive: true, force: true });
});

const E1 = "dl/pack/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv";
const E2 = "dl/pack/Severance.S02E02.German.DL.1080p.WEB.h264-GRP.mkv";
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
const videos = async (dir = "media") =>
  (await fs.readdir(path.join(tmp, dir), { recursive: true }).catch(() => [] as string[])).filter((f) => f.endsWith(".mkv"));
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const read = (file: string) => fs.readFile(file, "utf8").catch(() => undefined);

/** An analysed job whose files are ready, stopped in the middle of the run. */
async function stopped(kind: JobKind, extra: Partial<JobConfig> = {}) {
  const before = service();
  const job = await before.create({ paths: [path.join(tmp, "dl/pack")], config: config(extra), kind: "manual" });
  await before.idle();
  updateJob(db, job.id, { status: "executing", kind });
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
    options: { action: "move", ...options },
    targets: { series: path.join(tmp, "media") },
    stableSeconds: 1,
  });

it.each(["Absturz", "Abbruch"] as const)(
  "Werkbank-Job im überwachten Ordner, %s mitten im Lauf: nach dem Neustart bleibt der Rest liegen",
  { timeout: 20_000 },
  async (what) => {
    folder();
    const file = await touch(E1);
    const job = await stopped("manual", { targetRoot: path.join(tmp, "chosen") });
    // Cancelled as execute() leaves it: the files that were not reached stay ready
    if (what === "Abbruch") updateJob(db, job.id, { status: "cancelled", finishedAt: new Date() });
    const { jobs } = await restart();
    watch = new WatchService({ db, bus: new EventBus(), jobs, log }, 50, 100);
    await watch.reload();
    await pause(3000);
    await jobs.idle();
    expect(await read(file)).toBe(E1);
    expect(listJobs(db).filter((j) => j.kind === "watch")).toHaveLength(0);
  },
);

it("Laufwerk kommt nach dem Start: hat der überwachte Ordner die Datei schon genommen, kopiert der wartende Job sie nicht noch einmal", {
  timeout: 20_000,
}, async () => {
  await fs.mkdir(path.join(tmp, "media"));
  const w = folder({ action: "copy", conflictPolicy: "suffix" });
  const file = await touch(path.basename(E1).replace(/^/, "dl/"));
  createJob(db, {
    sourcePaths: [file],
    config: config({ action: "copy", conflictPolicy: "suffix" }),
    kind: "watch",
    watchFolderId: w.id,
  });
  await fs.rename(path.join(tmp, "dl"), path.join(tmp, "away"));
  await fs.mkdir(path.join(tmp, "dl"));
  const { jobs, waiting } = await restart();
  expect(waiting).toHaveLength(1);
  watch = new WatchService({ db, bus: new EventBus(), jobs, log }, 50, 100);
  await watch.reload();
  await fs.rmdir(path.join(tmp, "dl"));
  await fs.rename(path.join(tmp, "away"), path.join(tmp, "dl"));
  await expect.poll(async () => (await videos()).length, { timeout: 8000 }).toBe(1);
  await jobs.idle();
  // The next round of the waiting jobs
  await jobs.resume(waiting);
  await jobs.idle();
  expect(await videos()).toHaveLength(1);
});

it("Laufwerk der Bibliothek beim Start noch nicht da: der Job wartet, statt an die leere Stelle zu schreiben", async () => {
  const file = await touch(E1);
  await fs.mkdir(path.join(tmp, "media"));
  await stopped("watch");
  await fs.rename(path.join(tmp, "media"), path.join(tmp, "away"));
  const { waiting } = await restart();
  expect(await read(file)).toBe(E1);
  expect(waiting).toHaveLength(1);
});

it("Laufwerk der Bibliothek kommt später: die beim Ersetzen beiseitegelegte Datei kommt dann zurück", async () => {
  await touch(E1, "neu");
  const job = await stopped("manual", { conflictPolicy: "overwrite" });
  const target = allItems(db, job.id)[0]!.targetPath!;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(`${target}.namarr-bak-1700000000000`, "alt");
  await fs.rename(path.join(tmp, "media"), path.join(tmp, "away"));
  const { jobs, waiting } = await restart();
  await fs.rename(path.join(tmp, "away"), path.join(tmp, "media"));
  await jobs.resume(waiting);
  expect(await read(target)).toBe("alt");
});

it("während des Aufräumens nach dem Start startet jemand den Job von Hand: der Lauf wird nicht gestört", { timeout: 60_000 }, async () => {
  for (let i = 1; i <= 400; i++) await touch(`dl/pack/Severance.S02E${String(i).padStart(3, "0")}.1080p.WEB.h264-GRP.mkv`, "x");
  const job = await stopped("manual", { action: "copy", conflictPolicy: "overwrite", mode: "rules", rules: [], targetRoot: undefined });
  const items = allItems(db, job.id);
  for (const i of items) updateItem(db, i.id, { state: "ready", targetPath: path.join(tmp, "media", path.basename(i.sourcePath)) });
  const last = items.at(-1)!;
  await fs.truncate(last.sourcePath, 1.5 * 1024 ** 3);
  const target = path.join(tmp, "media", path.basename(last.sourcePath));
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, "alt");
  const jobs = service();
  const cleaning = jobs.resume(failInterruptedJobs(db));
  const run = jobs.executeNow(job.id, { itemIds: [last.id] });
  await cleaning;
  await run;
  expect(getItem(db, last.id)).toMatchObject({ state: "done", error: null });
});

it("Absturz nach dem Kopieren, vor dem Eintrag im Verlauf: das Fortsetzen legt keine zweite Kopie an", async () => {
  await touch(E1);
  const job = await stopped("watch", { action: "copy", conflictPolicy: "suffix" });
  await crash(job.id);
  await restart();
  expect(await videos()).toHaveLength(1);
  expect(listOperations(db, { jobId: job.id })).toHaveLength(1);
});

it("Absturz nach dem Ersetzen, vor dem Eintrag im Verlauf: Rückgängig bringt die alte Datei der Bibliothek zurück", async () => {
  await touch(E1, "neu");
  const job = await stopped("watch", { action: "copy", conflictPolicy: "overwrite" });
  const target = allItems(db, job.id)[0]!.targetPath!;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, "alt");
  await crash(job.id);
  expect(await read(target)).toBe("neu");
  const { jobs } = await restart();
  await jobs.undo({ jobId: job.id });
  expect(await read(target)).toBe("alt");
});

it("unter v0.3.0 unterbrochen (kein config.running): nur die freigegebene Datei läuft, die früher abgebrochene bleibt liegen", async () => {
  await touch(E1);
  const other = await touch(E2);
  const job = await stopped("watch");
  await fs.mkdir(path.join(tmp, "media"));
  const { addToInbox } = await import("@namarr/db");
  const approved = allItems(db, job.id).find((i) => i.sourcePath.includes("E01"))!;
  // Approved in the inbox: v0.3.0 ran exactly this one, E02 is left from a cancelled run
  addToInbox(db, approved.id, "x");
  updateItem(db, approved.id, { approved: true });
  await restart();
  expect(getItem(db, approved.id)!.state).toBe("done");
  expect(await read(other)).toBe(E2);
});

it("mit überwachtem Ordner: auch dort wird ein Job, mit dem der Server stehen bleibt, nicht endlos wiederholt", {
  timeout: 40_000,
}, async () => {
  const w = folder();
  const file = await touch(path.basename(E1).replace(/^/, "dl/"));
  createJob(db, { sourcePaths: [file], config: config({ resumed: 3 }), kind: "watch", watchFolderId: w.id });
  const { jobs } = await restart();
  watch = new WatchService({ db, bus: new EventBus(), jobs, log }, 50, 100);
  await watch.reload();
  await pause(3000);
  expect(listJobs(db)).toHaveLength(1);
});

it("eine Datei aus derselben Millisekunde, in der ihr Job aufgegeben wurde, gilt nicht als neu", { timeout: 20_000 }, async () => {
  const w = folder();
  const file = await touch(path.basename(E1).replace(/^/, "dl/"));
  const job = createJob(db, { sourcePaths: [file], config: config({ resumed: 3 }), kind: "watch", watchFolderId: w.id });
  const { jobs } = await restart();
  // The history keeps whole milliseconds, the file system finer ones: a fast machine does both within one
  updateJob(db, job.id, { finishedAt: new Date(Math.floor((await fs.stat(file)).ctimeMs)) });
  watch = new WatchService({ db, bus: new EventBus(), jobs, log }, 50, 100);
  expect(await watch.catchUp(w)).toEqual([]);
});

it("Absturz nach dem Verschieben, vor dem Eintrag im Verlauf: die Datei steht danach im Verlauf und lässt sich zurücknehmen", async () => {
  const file = await touch(E1);
  const job = await stopped("watch");
  await crash(job.id);
  expect(await read(file)).toBeUndefined();
  const { jobs } = await restart();
  expect(getJob(db, job.id)!.status).toBe("done");
  await jobs.undo({ jobId: job.id });
  expect(await read(file)).toBe(E1);
});

it("eine gleich große Datei am Ziel gilt nie als die des Jobs, solange er sie nicht angefasst hat", async () => {
  const file = await touch(E1, "neu");
  const job = await stopped("watch", { action: "copy" });
  const target = allItems(db, job.id)[0]!.targetPath!;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.cp(file, target, { preserveTimestamps: true });
  await restart();
  expect(allItems(db, job.id)[0]!.state).toBe("skipped");
  expect(listOperations(db, { jobId: job.id })).toHaveLength(0);
});

it("Absturz zwischen Kopie und Löschen der Quelle (anderes Laufwerk): der Umzug wird fertig und steht im Verlauf", async () => {
  const file = await touch(E1, "neu");
  const job = await stopped("watch");
  const target = allItems(db, job.id)[0]!.targetPath!;
  await crash(job.id);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.cp(target, file);
  const { jobs } = await restart();
  expect(getJob(db, job.id)!.status).toBe("done");
  expect(await read(file)).toBeUndefined();
  await jobs.undo({ jobId: job.id });
  expect(await read(file)).toBe("neu");
});

it("der Bibliotheksordner fehlt: der Job legt ihn nie selbst an, sondern wartet, bis er da ist", async () => {
  await touch(E1);
  await stopped("watch");
  await fs.rm(path.join(tmp, "media"), { recursive: true, force: true });
  const { jobs, waiting } = await restart();
  expect(await jobs.resume(waiting)).toHaveLength(1);
  expect(await fs.readdir(tmp)).not.toContain("media");
  await fs.mkdir(path.join(tmp, "media"));
  expect(await jobs.resume(waiting)).toEqual([]);
  await jobs.idle();
  expect(await videos()).toHaveLength(1);
});
