import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createWatchFolder, type Db, type JobConfig, listJobs, openDatabase, setSettings, updateWatchFolder } from "@namarr/db";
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
const _config = (extra: Partial<JobConfig> = {}): JobConfig => ({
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
function _hold() {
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

it("Rückgängig bei einem Netzlaufwerk: die zurückgelegte Datei ist kein neuer Download", { timeout: 20_000 }, async () => {
  const other = await fs.mkdtemp("/dev/shm/namarr-rev-"); // another file system, as between NAS and library
  try {
    setSettings(db, {
      folders: [
        { path: tmp, name: "root", kind: "folder" },
        { path: other, name: "lib", kind: "series" },
      ],
    });
    await fs.mkdir(path.join(tmp, "dl"));
    createWatchFolder(db, {
      name: "NAS",
      path: path.join(tmp, "dl"),
      options: { poll: true, action: "move" },
      targets: { series: other },
      stableSeconds: 1,
    });
    const watch = new WatchService({ db, bus, jobs, log }, 50, 100);
    await watch.reload();
    const file = await touch(SEV);
    await expect.poll(() => there(file), { timeout: 6000 }).toBe(false);
    await expect.poll(() => listJobs(db)[0]?.status, { timeout: 6000 }).toBe("done");
    await new Promise((r) => setTimeout(r, 300));
    expect(await jobs.undo({ jobId: listJobs(db)[0]!.id })).toMatchObject({ undone: 1 });
    await new Promise((r) => setTimeout(r, 3000));
    await watch.stop();
    await jobs.idle();
    expect(listJobs(db)).toHaveLength(1);
    expect(await there(file)).toBe(true);
  } finally {
    await fs.rm(other, { recursive: true, force: true });
  }
});

it("zweimal kurz nacheinander gespeichert: ein danach abgeschalteter Ordner wird nicht mehr überwacht", { timeout: 20_000 }, async () => {
  const make = async (n: string) => {
    await fs.mkdir(path.join(tmp, n), { recursive: true });
    return createWatchFolder(db, {
      name: n,
      path: path.join(tmp, n),
      options: {},
      targets: { series: path.join(tmp, "media") },
      stableSeconds: 1,
    });
  };
  const folders = [await make("a"), await make("b")];
  const watch = new WatchService({ db, bus, jobs, log }, 50);
  await Promise.all([watch.reload(), watch.reload()]);
  for (const f of folders) updateWatchFolder(db, f.id, { enabled: false });
  await watch.reload();
  await new Promise((r) => setTimeout(r, 300));
  const file = await touch("b/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv");
  await new Promise((r) => setTimeout(r, 5000));
  await watch.stop();
  await jobs.idle();
  expect(listJobs(db)).toHaveLength(0);
  expect(await there(file)).toBe(true);
});

it("lokaler Ordner: Rückgängig ist kein neuer Download", { timeout: 20_000 }, async () => {
  await fs.mkdir(path.join(tmp, "dl"));
  createWatchFolder(db, {
    name: "L",
    path: path.join(tmp, "dl"),
    options: { action: "move" },
    targets: { series: path.join(tmp, "media") },
    stableSeconds: 1,
  });
  const watch = new WatchService({ db, bus, jobs, log }, 50);
  await watch.reload();
  await new Promise((r) => setTimeout(r, 300));
  const file = await touch(SEV);
  await expect.poll(() => listJobs(db)[0]?.status, { timeout: 9000 }).toBe("done");
  await jobs.idle();
  await new Promise((r) => setTimeout(r, 500));
  expect(await jobs.undo({ jobId: listJobs(db)[0]!.id })).toMatchObject({ undone: 1 });
  await new Promise((r) => setTimeout(r, 4500));
  await watch.stop();
  await jobs.idle();
  expect(listJobs(db)).toHaveLength(1);
  expect(await there(file)).toBe(true);
});
