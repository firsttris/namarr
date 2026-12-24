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
  openDatabase,
  setSettings,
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

it("Abbrechen während des Nachholens: die Datei bleibt liegen", async () => {
  down = /./;
  const file = await touch(SEV);
  const job = await jobs.create({ paths: [file], config: config(), kind: "watch" });
  await jobs.idle();
  down = undefined;
  const h = hold();
  const retry = jobs.retryUnavailable();
  await h.waiting;
  expect(getJob(db, job.id)!.status).toBe("matching");
  expect(jobs.cancel(job.id)).toBe(true);
  h.open();
  await retry;
  await jobs.idle();
  expect(await there(file)).toBe(true);
});

it("ein von Hand gewählter Treffer wird vom Nachholen nicht überschrieben", async () => {
  down = /./;
  const file = await touch(SEV);
  const job = await jobs.create({ paths: [file], config: config(), kind: "watch" });
  await jobs.idle();
  down = undefined;
  const provider = new DemoProvider();
  const dark = (await provider.searchSeries("Dark"))[0]!;
  // The details of the choice take a moment; the retry starts meanwhile
  let detail = () => {};
  const slow = new Promise<void>((r) => {
    detail = r;
  });
  const real = DemoProvider.prototype.details;
  Flaky.prototype.details = async function (...a) {
    await slow;
    return real.apply(this, a);
  };
  try {
    const choice = jobs.updateItem(allItems(db, job.id)[0]!.id, { match: { id: dark.id, kind: "series" } });
    const h = hold();
    const retry = jobs.retryUnavailable();
    await h.waiting;
    detail();
    await choice;
    expect(allItems(db, job.id)[0]!.matchJson!.best!.title).toBe("Dark");
    h.open();
    await retry;
    await jobs.idle();
  } finally {
    delete (Flaky.prototype as { details?: unknown }).details;
  }
  expect(allItems(db, job.id)[0]!.matchJson!.best!.title).toBe("Dark");
  expect(await there(file)).toBe(true);
});

it("Rückgängig während des Nachholens: der Job bleibt rückgängig gemacht", async () => {
  down = /dark/i;
  await touch("dl/pack/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv");
  await touch("dl/pack/Dark.S01E01.German.DL.1080p.WEB.h264-GRP.mkv");
  const job = await jobs.create({ paths: [path.join(tmp, "dl/pack")], config: config(), kind: "watch" });
  await jobs.idle();
  const h = hold();
  const retry = jobs.retryUnavailable();
  await h.waiting;
  expect(await jobs.undo({ jobId: job.id })).toMatchObject({ undone: 1, failed: [] });
  h.open();
  await retry;
  await jobs.idle();
  expect(getJob(db, job.id)!.status).toBe("undone");
});

it("das Nachholen eines Titels ändert den Zustand der anderen Dateien nicht (rückgängig, übersprungen)", async () => {
  down = /dark/i;
  await touch("dl/pack/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv");
  await touch("dl/pack/Dark.S01E01.German.DL.1080p.WEB.h264-GRP.mkv");
  const job = await jobs.create({ paths: [path.join(tmp, "dl/pack")], config: config({ action: "copy" }), kind: "watch" });
  await jobs.idle();
  await jobs.undo({ jobId: job.id });
  down = undefined;
  await jobs.retryUnavailable();
  await jobs.idle();
  const sev = allItems(db, job.id).find((i) => i.sourcePath.includes("Severance"))!;
  expect(sev.state).toBe("undone");
});

it("nachgeholt, aber das Ziel gibt es schon: der Eingang nennt den neuen Grund", async () => {
  down = /./;
  const file = await touch(SEV);
  await jobs.create({ paths: [file], config: config(), kind: "watch" });
  await jobs.idle();
  await touch("media/Severance (2022)/Season 02/Severance (2022) - S02E01 - Hallo, Frau Cobel.mkv");
  down = undefined;
  await jobs.retryUnavailable();
  await jobs.idle();
  expect(await there(file)).toBe(true);
  expect(
    listInbox(db)
      .map((e) => [e.item.state, e.reason])
      .join(),
  ).not.toContain("sourceFailed");
});

it("abgeschalteter Überwachungsordner: das Nachholen verschiebt nichts mehr", async () => {
  down = /./;
  const file = await touch(SEV);
  const folder = createWatchFolder(db, { name: "dl", path: path.join(tmp, "dl"), options: {}, targets: {}, stableSeconds: 1 });
  await jobs.create({ paths: [file], config: config(), kind: "watch", watchFolderId: folder.id });
  await jobs.idle();
  updateWatchFolder(db, folder.id, { enabled: false });
  down = undefined;
  await jobs.retryUnavailable();
  await jobs.idle();
  expect(await there(file)).toBe(true);
});

it("freigegeben, bevor es einen Treffer gab: ein unsicherer Treffer läuft trotzdem nicht ungesehen", async () => {
  down = /./;
  const file = await touch("dl/Severance.Unlocked.S01E01.mkv");
  const job = await jobs.create({ paths: [file], config: config(), kind: "watch" });
  await jobs.idle();
  const item = () => allItems(db, job.id)[0]!;
  expect(item().targetPath).toBe(null);
  const rt = { db, jobs } as unknown as Runtime;
  expect(await approveInbox(rt, { itemIds: [item().id] })).toEqual({ approved: 0, done: 0 });
  down = undefined;
  await jobs.retryUnavailable();
  await jobs.idle();
  expect(item().confidence).toBeLessThan(0.9);
  expect(await there(file)).toBe(true);
});

it("dieselbe Datei doppelt gemeldet: kein Fehlschlag im zweiten Job", async () => {
  const file = await touch("dl/rel/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv");
  await touch("dl/rel/notes.txt");
  const a = await jobs.create({ paths: [path.dirname(file)], config: config(), kind: "watch" });
  const b = await jobs.create({ paths: [path.dirname(file)], config: config(), kind: "hook" });
  await jobs.idle();
  expect(getJob(db, a.id)!.status).toBe("done");
  expect(getJob(db, b.id)!.status).not.toBe("failed");
});

it("Hook neben einem Überwachungsordner: keine Fehlermeldung für eine Datei, die schon verschoben ist", async () => {
  const failed: number[] = [];
  const service = new JobService({
    db,
    bus,
    provider: () => new DemoProvider(),
    log,
    notify: async (_s, sum) => {
      failed.push(sum.failed);
    },
    notifyInbox: async () => {},
  });
  const file = await touch(SEV);
  await service.create({ paths: [file], config: config(), kind: "hook" });
  await service.create({ paths: [file], config: config(), kind: "watch" });
  await service.idle();
  expect(await there(file)).toBe(false);
  expect(failed.filter((n) => n > 0)).toEqual([]);
});

it("gelöschter Überwachungsordner: das Nachholen verschiebt nichts ungefragt", async () => {
  down = /./;
  const file = await touch(SEV);
  const folder = createWatchFolder(db, { name: "dl", path: path.join(tmp, "dl"), options: {}, targets: {}, stableSeconds: 1 });
  await jobs.create({ paths: [file], config: config(), kind: "watch", watchFolderId: folder.id });
  await jobs.idle();
  deleteWatchFolder(db, folder.id);
  down = undefined;
  await jobs.retryUnavailable();
  await jobs.idle();
  expect(await there(file)).toBe(true);
  expect(listInbox(db)[0]!.item.targetPath).toContain("Severance (2022)");
});

it("startet das Nachholen, während ein Treffer von Hand geladen wird, schreibt die Wahl nicht in den laufenden Job", async () => {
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
  try {
    const id = (await new DemoProvider().searchSeries("Dark"))[0]!.id;
    const choice = jobs.updateItem(allItems(db, job.id)[0]!.id, { match: { id, kind: "series" } });
    const refused = expect(choice).rejects.toThrow();
    updateJob(db, job.id, { status: "executing" });
    detail();
    await refused;
  } finally {
    delete (Flaky.prototype as { details?: unknown }).details;
  }
});
