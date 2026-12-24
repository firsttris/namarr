import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createWatchFolder, type Db, type JobConfig, listJobs, openDatabase, operations, setSettings, updateWatchFolder } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { WatchService } from "~/server/watch.server";

let tmp: string;
let db: Db;
let bus: EventBus;
let jobs: JobService;
let down: RegExp | undefined;
let gate: Promise<void> | undefined;
let asked = () => {};
const log = { info: () => {}, error: () => {} };
class Flaky extends DemoProvider {
  override async searchSeries(...args: Parameters<DemoProvider["searchSeries"]>) {
    asked();
    await gate;
    if (down?.test(args[0])) throw new Error("fetch failed");
    return super.searchSeries(...args);
  }
}
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-parallel-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  down = gate = undefined;
  asked = () => {};
  bus = new EventBus();
  jobs = new JobService({ db, bus, provider: () => new Flaky(), log, notify: async () => {}, notifyInbox: async () => {} });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));
async function touch(rel: string) {
  const full = path.join(tmp, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, rel);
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
const there = (f: string) =>
  fs.stat(f).then(
    () => true,
    () => false,
  );
/** Holds the source's next answer until `open()`; `waiting` resolves when it was asked. */
function hold() {
  let open = () => {};
  gate = new Promise<void>((r) => {
    open = r;
  });
  const waiting = new Promise<void>((r) => {
    asked = r;
  });
  return { waiting, open };
}
const SEV = "dl/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv";

it("Ordner neu geladen, während der erste Job noch wartet: die Datei wird nur einmal verarbeitet", { timeout: 25_000 }, async () => {
  await fs.mkdir(path.join(tmp, "dl"));
  createWatchFolder(db, {
    name: "L",
    path: path.join(tmp, "dl"),
    options: { action: "copy", conflictPolicy: "suffix", poll: true },
    targets: { series: path.join(tmp, "media") },
    stableSeconds: 1,
  });
  const h = hold();
  await touch("x/Dark.S01E01.mkv");
  await jobs.create({ paths: [path.join(tmp, "x")], config: config() });
  await h.waiting;
  const watch = new WatchService({ db, bus, jobs, log }, 50, 100);
  await touch(SEV);
  await watch.reload();
  await expect.poll(() => listJobs(db).length, { timeout: 9000 }).toBe(2);
  await watch.reload();
  await new Promise((r) => setTimeout(r, 2500));
  await watch.stop();
  h.open();
  await jobs.idle();
  expect((await fs.readdir(path.join(tmp, "media"), { recursive: true })).filter((f) => String(f).endsWith(".mkv"))).toHaveLength(1);
});

it("neu geladen, während die Ordner noch starten: ein danach abgeschalteter Ordner wird nicht mehr überwacht", {
  timeout: 20_000,
}, async () => {
  const folders = [];
  for (const n of ["a", "b", "c"]) {
    await fs.mkdir(path.join(tmp, n), { recursive: true });
    folders.push(
      createWatchFolder(db, {
        name: n,
        path: path.join(tmp, n),
        options: {},
        targets: { series: path.join(tmp, "media") },
        stableSeconds: 1,
      }),
    );
  }
  // The second save arrives when the first folder of the first reload is up
  let second: Promise<void> | undefined;
  const watch: WatchService = new WatchService(
    {
      db,
      bus,
      jobs,
      log: {
        error: () => {},
        info: () => {
          second ??= Promise.resolve().then(() => watch.reload());
        },
      },
    },
    50,
  );
  await watch.reload();
  await second;
  for (const f of folders) updateWatchFolder(db, f.id, { enabled: false });
  await watch.reload();
  await new Promise((r) => setTimeout(r, 300));
  const file = await touch("c/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv");
  await new Promise((r) => setTimeout(r, 5000));
  await watch.stop();
  await jobs.idle();
  expect(listJobs(db)).toHaveLength(0);
  expect(await there(file)).toBe(true);
});

it("dieselbe Folge nach einem Rückgängig noch einmal geladen: das ist ein neuer Download", { timeout: 20_000 }, async () => {
  await fs.mkdir(path.join(tmp, "dl"));
  createWatchFolder(db, {
    name: "L",
    path: path.join(tmp, "dl"),
    options: { action: "move", poll: true },
    targets: { series: path.join(tmp, "media") },
    stableSeconds: 1,
  });
  const watch = new WatchService({ db, bus, jobs, log }, 50, 100);
  await watch.reload();
  const file = await touch(SEV);
  await expect.poll(() => listJobs(db)[0]?.status, { timeout: 9000 }).toBe("done");
  await jobs.idle();
  await jobs.undo({ jobId: listJobs(db)[0]!.id });
  // The undo lies an hour back
  db.update(operations)
    .set({ undoneAt: new Date(Date.now() - 3_600_000) })
    .run();
  await fs.rm(file);
  await new Promise((r) => setTimeout(r, 400));
  await touch(SEV);
  await expect.poll(() => listJobs(db).length, { timeout: 6000 }).toBe(2);
  await watch.stop();
  await jobs.idle();
});

it("Ordner neu geladen, während der Job eines Release-Ordners noch wartet: kein zweiter Job", { timeout: 25_000 }, async () => {
  await fs.mkdir(path.join(tmp, "dl"));
  const options = { action: "copy" as const, conflictPolicy: "suffix" as const, poll: true };
  createWatchFolder(db, { name: "L", path: path.join(tmp, "dl"), options, targets: { series: path.join(tmp, "media") }, stableSeconds: 1 });
  const h = hold();
  await touch("x/Dark.S01E01.mkv");
  await jobs.create({ paths: [path.join(tmp, "x")], config: config() });
  await h.waiting;
  const watch = new WatchService({ db, bus, jobs, log }, 50, 100);
  await watch.reload();
  await touch("dl/Pack/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv");
  await expect.poll(() => listJobs(db).length, { timeout: 9000 }).toBe(2);
  await watch.reload();
  await new Promise((r) => setTimeout(r, 2500));
  await watch.stop();
  expect(listJobs(db)).toHaveLength(2);
  h.open();
  await jobs.idle();
});
