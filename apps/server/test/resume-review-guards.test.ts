// Green on the change; each turns red when the named line is broken, while resume.test.ts stays green.
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { allItems, type Db, failInterruptedJobs, getItem, getJob, insertOperation, openDatabase, setSettings, updateJob } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";

let tmp: string;
let db: Db;
const log = { info: () => {}, error: () => {} };
const service = () =>
  new JobService({ db, bus: new EventBus(), provider: () => new DemoProvider(), log, notify: async () => {}, notifyInbox: async () => {} });
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-review-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  await fs.mkdir(path.join(tmp, "media"));
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

/** E01 and E02 analysed and ready, the job stopped while it ran. */
async function stopped(kind: "watch" | "manual", conflictPolicy: "skip" | "overwrite" = "skip") {
  await fs.mkdir(path.join(tmp, "dl/pack"), { recursive: true });
  for (const n of [1, 2]) await fs.writeFile(path.join(tmp, `dl/pack/Severance.S02E0${n}.German.DL.1080p.WEB.h264-GRP.mkv`), `new ${n}`);
  const jobs = service();
  const job = await jobs.create({
    paths: [path.join(tmp, "dl/pack")],
    config: { mode: "media", preset: "jellyfin", action: "move", conflictPolicy, targetRoot: path.join(tmp, "media"), autoThreshold: 0.9 },
  });
  await jobs.idle();
  updateJob(db, job.id, { status: "executing", kind });
  return { job, items: allItems(db, job.id) };
}

it("nur die Dateien des unterbrochenen Laufs gehen weiter (config.running)", async () => {
  const { job, items } = await stopped("watch");
  updateJob(db, job.id, { config: { ...getJob(db, job.id)!.config, running: [items[0]!.id] } });
  const jobs = service();
  await jobs.resume(failInterruptedJobs(db));
  await jobs.idle();
  expect(items.map((i) => getItem(db, i.id)!.state)).toEqual(["done", "ready"]);
  expect(await fs.readFile(items[1]!.sourcePath, "utf8")).toBe("new 2");
});

it("nach dem Lauf ist config.running wieder leer: der nächste unterbrochene Lauf nimmt nicht die alte Auswahl", async () => {
  const { job, items } = await stopped("watch");
  updateJob(db, job.id, { status: "ready" });
  await service().executeNow(job.id, { itemIds: [items[0]!.id] });
  expect(getJob(db, job.id)!.config.running).toBeUndefined();
});

it("eine Sicherung aus dem Verlauf wird beim Aufräumen nicht zurückgelegt", async () => {
  const { job, items } = await stopped("manual", "overwrite");
  const target = items[0]!.targetPath!;
  const backup = `${target}.namarr-bak-1700000000000`;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(backup, "old");
  insertOperation(db, {
    jobId: job.id,
    jobItemId: null,
    action: "move",
    fromPath: "/x",
    toPath: target,
    size: 1,
    inode: 1,
    backupPath: backup,
    createdDirs: [],
  });
  await service().resume(failInterruptedJobs(db));
  expect(await fs.readFile(backup, "utf8")).toBe("old");
});

it("inzwischen von Hand ausgeführt: ein wartender Job räumt dort nicht mehr auf", async () => {
  const { job, items } = await stopped("manual", "overwrite");
  const interrupted = failInterruptedJobs(db);
  // The user's run is under way: the old file is moved aside, the copy still being written
  updateJob(db, job.id, { status: "executing" });
  const target = items[0]!.targetPath!;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(`${target}.namarr-bak-1700000000000`, "old");
  expect(await service().resume(interrupted)).toEqual(interrupted);
  await expect(fs.stat(target)).rejects.toThrow();
});
