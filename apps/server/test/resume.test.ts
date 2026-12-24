import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { partialOf } from "@namarr/core";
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
  listInbox,
  listJobs,
  listOperations,
  openDatabase,
  setSettings,
  updateItem,
  updateJob,
  updateWatchFolder,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";

let tmp: string;
let db: Db;
let down: boolean;
const log = { info: () => {}, error: () => {} };
class Flaky extends DemoProvider {
  override async searchSeries(...args: Parameters<DemoProvider["searchSeries"]>) {
    if (down) throw new Error("fetch failed");
    return super.searchSeries(...args);
  }
}
/** A service as after a start: no queue, no memory of what ran before. */
const service = () =>
  new JobService({ db, bus: new EventBus(), provider: () => new Flaky(), log, notify: async () => {}, notifyInbox: async () => {} });

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-resume-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  down = false;
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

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
const library = async () =>
  (await fs.readdir(path.join(tmp, "media"), { recursive: true }).catch(() => [] as string[])).filter((f) =>
    /\.(mkv|srt|part)$|bak/.test(f),
  );

/** An analysed job whose files are ready, stopped in the middle of the run. */
async function stopped(kind: JobKind, extra: Partial<JobConfig> = {}, watchFolderId?: number) {
  const before = service();
  const job = await before.create({ paths: [path.join(tmp, "dl/pack")], config: config(extra), kind: "manual" });
  await before.idle();
  updateJob(db, job.id, { status: "executing", kind, watchFolderId: watchFolderId ?? null });
  return job;
}
async function restart() {
  const jobs = service();
  const waiting = await jobs.resume(failInterruptedJobs(db));
  await jobs.idle();
  return { jobs, waiting };
}

it.each(["watch", "hook"] as const)("%s-Job beim Umbenennen unterbrochen: der Rest läuft nach dem Neustart weiter", async (kind) => {
  await touch(E1);
  await touch(E2);
  const job = await stopped(kind);
  await restart();
  expect(getJob(db, job.id)).toMatchObject({ status: "done", error: null });
  expect(await library()).toHaveLength(2);
  expect(listOperations(db, { jobId: job.id })).toHaveLength(2);
});

it.each(["pending", "scanning", "matching"] as const)(
  "beim Erkennen unterbrochen (%s): der Job fängt von vorn an, jede Datei einmal",
  async (status) => {
    await touch(E1);
    const job = await stopped("watch");
    for (const i of allItems(db, job.id)) updateItem(db, i.id, { state: "parsed", matchJson: null, targetPath: null });
    updateJob(db, job.id, { status });
    await restart();
    expect(getJob(db, job.id)!.status).toBe("done");
    expect(allItems(db, job.id)).toHaveLength(1);
    expect(await library()).toHaveLength(1);
  },
);

it("ein Job aus der Werkbank läuft nicht von selbst weiter", async () => {
  const file = await touch(E1);
  const job = await stopped("manual");
  await restart();
  expect(getJob(db, job.id)!.status).toBe("failed");
  expect(await fs.readFile(file, "utf8")).toBe(E1);
});

it("nur die Dateien laufen weiter, die laufen sollten: eine früher abgebrochene bleibt liegen", async () => {
  await touch(E1);
  const other = await touch(E2);
  const job = await stopped("watch");
  updateJob(db, job.id, { status: "cancelled" });
  const first = allItems(db, job.id).find((i) => i.sourcePath.includes("E01"))!;
  // The click, and the server stops before the file queue gets to it
  void service()
    .executeNow(job.id, { itemIds: [first.id] })
    .catch(() => {});
  const interrupted = failInterruptedJobs(db);
  const snapshot = service();
  await snapshot.resume(interrupted);
  await snapshot.idle();
  await expect.poll(() => getItem(db, first.id)!.state).toBe("done");
  expect(await fs.readFile(other, "utf8")).toBe(E2);
});

it("Ordner inzwischen abgeschaltet: nichts läuft von selbst, die Dateien warten im Eingang", async () => {
  const file = await touch(E1);
  const folder = createWatchFolder(db, { name: "L", path: path.join(tmp, "dl"), options: {}, targets: {}, stableSeconds: 1 });
  const job = await stopped("watch", {}, folder.id);
  updateWatchFolder(db, folder.id, { enabled: false });
  await restart();
  expect(await fs.readFile(file, "utf8")).toBe(E1);
  expect(listInbox(db)).toHaveLength(1);
  expect(["ready", "done"]).toContain(getJob(db, job.id)!.status);
});

it("beim Nachholen der Quelle unterbrochen: die Dateien warten weiter im Eingang und werden wieder nachgeholt", async () => {
  await touch(E1);
  down = true;
  const before = service();
  const job = await before.create({ paths: [path.join(tmp, "dl/pack")], config: config(), kind: "watch" });
  await before.idle();
  updateJob(db, job.id, { status: "matching" });
  const { jobs } = await restart();
  expect(listInbox(db)).toHaveLength(1);
  expect(getJob(db, job.id)!.status).toBe("ready");
  down = false;
  expect(await jobs.retryUnavailable()).toBe(0);
  await jobs.idle();
  expect(getJob(db, job.id)!.status).toBe("done");
});

it("Absturz nach der Datei, vor ihrem Untertitel: der Untertitel wird nachgeholt, nichts gilt als gescheitert", async () => {
  await touch(E1);
  const sub = await touch(E1.replace(".mkv", ".de.srt"));
  const job = await stopped("watch");
  const before = service();
  updateJob(db, job.id, { status: "ready" });
  const item = allItems(db, job.id)[0]!;
  const companions = item.companions;
  expect(companions).toHaveLength(1);
  updateItem(db, item.id, { companions: [] });
  await before.executeNow(job.id);
  updateItem(db, item.id, { companions, state: "ready", targetPath: item.targetPath });
  updateJob(db, job.id, { status: "executing" });
  await restart();
  expect(getItem(db, item.id)).toMatchObject({ state: "done", error: null });
  expect(await library()).toHaveLength(2);
  await expect(fs.stat(sub)).rejects.toThrow();
  expect(listOperations(db, { jobId: job.id })).toHaveLength(2);
});

it("Absturz beim Ersetzen: die alte Datei kommt zurück, das Fortsetzen ersetzt sie mit Eintrag im Verlauf", async () => {
  await touch(E1, "neu und größer");
  const job = await stopped("watch", { conflictPolicy: "overwrite" });
  const target = allItems(db, job.id)[0]!.targetPath!;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(`${target}.namarr-bak-1700000000000`, "alt");
  await fs.writeFile(partialOf(target), "ne");
  await restart();
  expect(await fs.readFile(target, "utf8")).toBe("neu und größer");
  const [op] = listOperations(db, { jobId: job.id });
  expect(await fs.readFile(op!.backupPath!, "utf8")).toBe("alt");
  expect(await library()).toHaveLength(2);
});

it("Absturz beim Ersetzen aus der Werkbank: die alte Datei der Bibliothek ist nach dem Start wieder da", async () => {
  const file = await touch(E1, "neu");
  const job = await stopped("manual", { conflictPolicy: "overwrite" });
  const target = allItems(db, job.id)[0]!.targetPath!;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(`${target}.namarr-bak-1700000000000`, "alt");
  await restart();
  expect(await fs.readFile(target, "utf8")).toBe("alt");
  expect(await fs.readFile(file, "utf8")).toBe("neu");
});

it("das Laufwerk ist beim Start noch nicht da: der Job wartet darauf und läuft dann weiter", async () => {
  await touch(E1);
  const job = await stopped("watch");
  await fs.rename(path.join(tmp, "dl"), path.join(tmp, "away"));
  const { jobs, waiting } = await restart();
  expect(waiting.map((w) => w.id)).toEqual([job.id]);
  expect(getItem(db, allItems(db, job.id)[0]!.id)!.state).toBe("ready");
  await fs.rename(path.join(tmp, "away"), path.join(tmp, "dl"));
  expect(await jobs.resume(waiting)).toEqual([]);
  await jobs.idle();
  expect(getJob(db, job.id)!.status).toBe("done");
});

it("ein Job, mit dem der Server immer wieder stehen bleibt, wird nicht endlos wiederholt", async () => {
  await touch(E1);
  const job = createJob(db, { sourcePaths: [path.join(tmp, "dl/pack")], config: config(), kind: "watch" });
  for (let i = 0; i < 3; i++) {
    const jobs = service();
    await jobs.resume(failInterruptedJobs(db));
    await jobs.idle();
    updateJob(db, job.id, { status: "scanning" });
  }
  const jobs = service();
  await jobs.resume(failInterruptedJobs(db));
  await jobs.idle();
  expect(getJob(db, job.id)!.status).toBe("failed");
  expect(listJobs(db)).toHaveLength(1);
});
