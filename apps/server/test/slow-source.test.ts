import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  allItems,
  createWatchFolder,
  type Db,
  deleteWatchFolder,
  getJob,
  type JobConfig,
  listInbox,
  listJobs,
  openDatabase,
  setSettings,
  updateWatchFolder,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { WatchService } from "~/server/watch.server";

const hook = vi.hoisted(() => ({
  stat: undefined as ((p: string) => Promise<void>) | undefined,
  rename: undefined as ((p: string) => Promise<void>) | undefined,
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    stat: async (p: string, o?: never) => {
      await hook.stat?.(String(p));
      return real.stat(p, o);
    },
    rename: async (a: string, b: string) => {
      await hook.rename?.(String(b));
      return real.rename(a, b);
    },
  };
});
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
afterEach(() => {
  hook.stat = hook.rename = undefined;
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

const mkv = async () =>
  (await fs.readdir(path.join(tmp, "media"), { recursive: true }).catch(() => [])).map(String).filter((f) => f.endsWith(".mkv"));
const folderOf = (extra: object = {}) =>
  createWatchFolder(db, {
    name: "L",
    path: path.join(tmp, "dl"),
    options: { action: "move", poll: true, ...extra },
    targets: { series: path.join(tmp, "media") },
    stableSeconds: 1,
  });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const EP2 = SEV.replace("E01", "E02");

it("Rückgängig mehrerer Dateien dauert: die schon zurückgelegte ist kein neuer Download", { timeout: 40_000 }, async () => {
  await fs.mkdir(path.join(tmp, "dl"));
  folderOf({ poll: false });
  const watch = new WatchService({ db, bus, jobs, log }, 50, 100);
  await watch.reload();
  await wait(300);
  const files = [await touch(SEV), await touch(EP2)];
  await expect.poll(async () => (await mkv()).length, { timeout: 9000 }).toBe(2);
  await jobs.idle();
  await wait(300);
  // The second file is large and takes longer than the first needs to count as finished
  let n = 0;
  hook.rename = async (to) => {
    if (files.includes(to) && ++n === 2) await wait(5000);
  };
  expect(await jobs.undo({ since: new Date(Date.now() - 3_600_000) })).toMatchObject({ undone: 2 });
  await wait(2500);
  await watch.stop();
  await jobs.idle();
  expect(await Promise.all(files.map(there))).toEqual([true, true]);
  expect(listJobs(db)).toHaveLength(2);
});

it("neue Datei, während ein Musik-Job für den Ordner wartet: sie wird trotzdem verarbeitet", { timeout: 20_000 }, async () => {
  await fs.mkdir(path.join(tmp, "dl/Pack"), { recursive: true });
  folderOf();
  const h = hold();
  await touch("x/Dark.S01E01.mkv");
  await jobs.create({ paths: [path.join(tmp, "x")], config: config() });
  await h.waiting;
  await jobs.create({ paths: [path.join(tmp, "dl/Pack")], config: config({ media: "music" }) });
  const watch = new WatchService({ db, bus, jobs, log }, 50, 100);
  await watch.reload();
  const file = await touch(SEV.replace("dl/", "dl/Pack/"));
  await wait(500);
  h.open();
  await wait(3500);
  await watch.stop();
  await jobs.idle();
  expect(await there(file)).toBe(false);
});

it("neu geladen, während der erste Job die Datei noch untersucht (ffprobe): nur einmal verarbeitet", { timeout: 20_000 }, async () => {
  await fs.mkdir(path.join(tmp, "dl"));
  folderOf({ action: "copy", conflictPolicy: "suffix" });
  let open = () => {};
  const g = new Promise<void>((r) => {
    open = r;
  });
  jobs = new JobService({
    db,
    bus,
    provider: () => new Flaky(),
    log,
    notify: async () => {},
    notifyInbox: async () => {},
    probe: async () => {
      await g;
      return undefined;
    },
  });
  const watch = new WatchService({ db, bus, jobs, log }, 50, 100);
  await touch("dl/Severance.S02E01.mkv");
  await watch.reload();
  await expect.poll(() => listJobs(db)[0]?.status, { timeout: 9000 }).toBe("scanning");
  await watch.reload();
  await wait(2500);
  await watch.stop();
  open();
  await jobs.idle();
  expect(await mkv()).toHaveLength(1);
});

it.each(["pausiert", "gelöscht"])("Ordner %s, während das Nachholen auf die Quelle wartet: nichts wird verschoben", async (how) => {
  down = /./;
  const file = await touch(SEV);
  const folder = folderOf();
  await jobs.create({ paths: [file], config: config(), kind: "watch", watchFolderId: folder.id });
  await jobs.idle();
  down = undefined;
  const h = hold();
  const retry = jobs.retryUnavailable();
  await h.waiting;
  if (how === "pausiert") updateWatchFolder(db, folder.id, { enabled: false });
  else deleteWatchFolder(db, folder.id);
  h.open();
  await retry;
  await jobs.idle();
  expect(await there(file)).toBe(true);
});

it("Treffer von Hand, während das Nachholen die Vorschau berechnet: die Datei folgt nicht dem alten Treffer", async () => {
  down = /./;
  const file = await touch(SEV);
  const job = await jobs.create({ paths: [file], config: config(), kind: "watch" });
  await jobs.idle();
  down = undefined;
  let detail = () => {};
  const slow = new Promise<void>((r) => {
    detail = r;
  });
  const real = DemoProvider.prototype.details;
  Flaky.prototype.details = async function (...a) {
    await slow;
    return real.apply(this, a);
  };
  let result = "";
  try {
    const id = (await new DemoProvider().searchSeries("Dark"))[0]!.id;
    const choice = jobs.updateItem(allItems(db, job.id)[0]!.id, { match: { id, kind: "series" } }).then(
      () => {
        result = "ok";
      },
      () => {
        result = "busy";
      },
    );
    hook.stat = async (p) => {
      if (p !== file || getJob(db, job.id)!.status !== "matching") return;
      hook.stat = undefined;
      detail();
      await choice;
    };
    await jobs.retryUnavailable();
    await jobs.idle();
  } finally {
    delete (Flaky.prototype as { details?: unknown }).details;
  }
  // Either refused with a reason, or the choice counts
  if (result === "ok") expect((await mkv()).filter((f) => f.includes("Severance"))).toEqual([]);
  void listInbox;
});
