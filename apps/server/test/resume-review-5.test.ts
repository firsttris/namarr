import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  addToInbox,
  allItems,
  createWatchFolder,
  type Db,
  failInterruptedJobs,
  getItem,
  type JobConfig,
  type JobKind,
  openDatabase,
  setSettings,
  updateItem,
  updateJob,
  updateWatchFolder,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { approveInbox } from "~/server/commands.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import type { Runtime } from "~/server/runtime.server";

let tmp: string;
let db: Db;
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
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-review5-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  await fs.mkdir(path.join(tmp, "media"));
  gate = undefined;
});
afterEach(async () => {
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
const park = (id: number) => {
  updateItem(db, id, { state: "needs_review" });
  addToInbox(db, id, "x");
};

it("alles im Eingang freigeben, ein Job wartet noch auf sein Laufwerk: die Dateien der übrigen Jobs laufen trotzdem", async () => {
  await touch(E1);
  await touch(E2);
  // Its library drive is missing: one file was running, one waits in the inbox
  const waits = await analysed("watch", { targetRoot: path.join(tmp, "usb") });
  park(allItems(db, waits.id)[1]!.id);
  await restart();
  await touch("dl/pack2/Severance.S02E03.German.DL.1080p.WEB.h264-GRP.mkv");
  const before = service();
  const healthy = await before.create({ paths: [path.join(tmp, "dl/pack2")], config: config({ alwaysReview: true }), kind: "watch" });
  await before.idle();
  const jobs = service();
  await approveInbox({ db, jobs } as unknown as Runtime, {}).catch(() => {});
  await jobs.idle();
  expect(getItem(db, allItems(db, healthy.id)[0]!.id)!.state).toBe("done");
});

it("Ordner abgeschaltet, jemand gibt eine andere Datei des Jobs frei: die unterbrochene wartet danach im Eingang", async () => {
  await touch(E1);
  await touch(E2);
  const w = createWatchFolder(db, { name: "L", path: path.join(tmp, "dl"), options: {}, targets: {}, stableSeconds: 1 });
  const job = await analysed("watch");
  updateJob(db, job.id, { watchFolderId: w.id });
  const [open, waits] = allItems(db, job.id);
  park(waits!.id);
  updateWatchFolder(db, w.id, { enabled: false });
  await fs.rename(path.join(tmp, "dl"), path.join(tmp, "away"));
  const { jobs, waiting } = await restart();
  expect(waiting).toHaveLength(1);
  await fs.rename(path.join(tmp, "away"), path.join(tmp, "dl"));
  await approveInbox({ db, jobs } as unknown as Runtime, { itemIds: [waits!.id] });
  await jobs.resume(waiting);
  await jobs.idle();
  expect(getItem(db, waits!.id)!.state).toBe("done");
  expect(getItem(db, open!.id)!.state).toBe("needs_review");
});

it("Werkbank-Job in einen neuen Ordner, vor der ersten Datei unterbrochen: von Hand gestartet läuft er wie bisher", async () => {
  await touch(E1);
  const job = await analysed("manual", { targetRoot: path.join(tmp, "new library") });
  const { jobs } = await restart();
  await jobs.executeNow(job.id).catch(() => {});
  expect(getItem(db, allItems(db, job.id)[0]!.id)!.state).toBe("done");
});
