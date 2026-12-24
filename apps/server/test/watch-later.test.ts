import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createWatchFolder, type Db, type JobConfig, listJobs, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { WatchService } from "~/server/watch.server";

let tmp: string;
let db: Db;
let jobs: JobService;
let watch: WatchService | undefined;
const log = { info: () => {}, error: () => {} };
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-later-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => new DemoProvider(),
    log,
    notify: async () => {},
    notifyInbox: async () => {},
  });
});
afterEach(async () => {
  await watch?.stop();
  await jobs.idle();
  await fs.rm(tmp, { recursive: true, force: true });
});
async function touch(rel: string) {
  const full = path.join(tmp, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, rel);
  return full;
}
const SEV = "Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv";
const config = (): JobConfig => ({
  mode: "media",
  preset: "jellyfin",
  action: "copy",
  conflictPolicy: "suffix",
  targetRoot: path.join(tmp, "media"),
  autoThreshold: 0.9,
});
const folder = (poll?: boolean) =>
  createWatchFolder(db, {
    name: "L",
    path: path.join(tmp, "dl"),
    options: { action: "copy", conflictPolicy: "suffix", poll },
    targets: { series: path.join(tmp, "media") },
    stableSeconds: 1,
  });
const watched = () => listJobs(db).filter((j) => j.kind === "watch");
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

it("der Ordner ist beim Start leer und wird später eingehängt: seine neuen Dateien kommen an, jede einmal", {
  timeout: 20_000,
}, async () => {
  await fs.mkdir(path.join(tmp, "dl"));
  folder();
  watch = new WatchService({ db, bus: new EventBus(), jobs, log }, 50, 100);
  await watch.reload();
  // Mounted over the empty folder: another folder under the same path, with a file already in it
  await touch(`drive/${SEV}`);
  await fs.rmdir(path.join(tmp, "dl"));
  await fs.rename(path.join(tmp, "drive"), path.join(tmp, "dl"));
  await expect.poll(() => watched().length, { timeout: 6000 }).toBe(1);
  // And it is really watched from now on
  await touch(`dl/${SEV.replace("E01", "E02")}`);
  await expect.poll(() => watched().length, { timeout: 6000 }).toBe(2);
  await pause(1500);
  expect(watched()).toHaveLength(2);
});

it("der Ordner fehlt beim Start ganz und kommt später", { timeout: 20_000 }, async () => {
  folder();
  watch = new WatchService({ db, bus: new EventBus(), jobs, log }, 50, 100);
  await watch.reload();
  await pause(300);
  await touch(`dl/${SEV}`);
  await expect.poll(() => watched().length, { timeout: 6000 }).toBe(1);
  await pause(1500);
  expect(watched()).toHaveLength(1);
});

it("wird der Ordner erst nach dem Start zum Netzlaufwerk, sieht namarr dort regelmäßig nach", { timeout: 20_000 }, async () => {
  await fs.mkdir(path.join(tmp, "dl"));
  folder();
  let network = false;
  const active: unknown[] = [];
  const info = (o: object) => active.push((o as { poll?: boolean }).poll);
  watch = new WatchService({ db, bus: new EventBus(), jobs, log: { ...log, info } }, 50, 100, async () => network);
  await watch.reload();
  network = true;
  await expect.poll(() => active, { timeout: 4000 }).toEqual([false, true]);
  await touch(`dl/${SEV}`);
  await expect.poll(() => watched().length, { timeout: 6000 }).toBe(1);
  await pause(500);
  expect(active).toEqual([false, true]);
});

it("angehalten, während die Art des Ordners geprüft wird: danach wird nichts mehr überwacht", { timeout: 20_000 }, async () => {
  await fs.mkdir(path.join(tmp, "dl"));
  folder();
  let answer: (v: boolean) => void = () => {};
  let calls = 0;
  const kind = async () => (++calls === 1 ? false : new Promise<boolean>((r) => (answer = r)));
  watch = new WatchService({ db, bus: new EventBus(), jobs, log }, 50, 100, kind);
  await watch.reload();
  await expect.poll(() => calls, { timeout: 4000 }).toBe(2);
  await watch.stop();
  answer(true);
  await touch(`dl/${SEV}`);
  await pause(2500);
  expect(watched()).toHaveLength(0);
});

it.each([true, false])(
  "nur in der Werkbank angesehen (Nachsehen: %s): der überwachte Ordner nimmt die Datei trotzdem",
  { timeout: 20_000 },
  async (poll) => {
    folder(poll);
    const file = await touch(`dl/${SEV}`);
    await jobs.create({ paths: [file], config: config() });
    await jobs.idle();
    watch = new WatchService({ db, bus: new EventBus(), jobs, log }, 50, 100);
    await watch.reload();
    await expect.poll(() => watched().length, { timeout: 6000 }).toBe(1);
  },
);

it.each([true, false])(
  "in der Werkbank kopiert, abgewählt oder zurückgenommen (Nachsehen: %s): der Ordner lässt die Datei liegen",
  { timeout: 20_000 },
  async (poll) => {
    folder(poll);
    for (const [i, what] of (["done", "excluded", "undone"] as const).entries()) {
      const file = await touch(`dl/${SEV.replace("E01", `E0${i + 1}`)}`);
      const job = await jobs.create({ paths: [file], config: config() });
      await jobs.idle();
      const { listItems } = await import("@namarr/db");
      if (what === "excluded") await jobs.updateItem(listItems(db, job.id).items[0]!.id, { excluded: true });
      else await jobs.executeNow(job.id);
      if (what === "undone") await jobs.undo({ jobId: job.id });
    }
    watch = new WatchService({ db, bus: new EventBus(), jobs, log }, 50, 100);
    await watch.reload();
    await pause(2500);
    expect(watched()).toHaveLength(0);
  },
);

it("während das Nachsehen noch wartet, in der Werkbank umbenannt: kein zweiter Job", { timeout: 20_000 }, async () => {
  folder(true);
  watch = new WatchService({ db, bus: new EventBus(), jobs, log }, 50, 100);
  await watch.reload();
  const file = await touch(`dl/${SEV}`);
  await pause(250);
  const job = await jobs.create({ paths: [file], config: config() });
  await jobs.idle();
  await jobs.executeNow(job.id);
  await pause(2500);
  expect(watched()).toHaveLength(0);
});
