import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { allItems, createWatchFolder, type Db, getJob, type JobConfig, listInbox, listJobs, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import type { InboxSummary } from "~/server/notify.server";
import { isNetworkType, WatchService } from "~/server/watch.server";

let tmp: string;
let db: Db;
let jobs: JobService;
let notes: InboxSummary[];
/** Titles the source cannot answer right now. */
let down: RegExp | undefined;
const log = { info: () => {}, error: () => {} };

class FlakyProvider extends DemoProvider {
  override async searchSeries(...args: Parameters<DemoProvider["searchSeries"]>) {
    if (down?.test(args[0])) throw new Error("fetch failed");
    return super.searchSeries(...args);
  }
}

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-rel-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  notes = [];
  down = undefined;
  jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => new FlakyProvider(),
    log,
    notify: async () => {},
    notifyInbox: async (_s, summary) => {
      notes.push(summary);
    },
  });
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
const states = (jobId: number) => Object.fromEntries(allItems(db, jobId).map((i) => [path.basename(i.sourcePath).split(".")[0], i.state]));

describe("Metadatenquelle antwortet nicht", () => {
  const pack = async () => {
    await touch("dl/pack/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv");
    await touch("dl/pack/Dark.S01E01.German.DL.1080p.WEB.h264-GRP.mkv");
    return path.join(tmp, "dl/pack");
  };

  it("nur der betroffene Titel wartet im Eingang, der Rest läuft durch", async () => {
    down = /dark/i;
    const job = await jobs.create({ paths: [await pack()], config: config(), kind: "watch" });
    await jobs.idle();
    expect(getJob(db, job.id)!.status).toBe("done");
    expect(states(job.id)).toEqual({ Severance: "done", Dark: "needs_review" });
    expect(listInbox(db)).toHaveLength(1);
    expect(listInbox(db)[0]!.reason).toContain("matcher_reason_sourceFailed");
    expect(notes).toHaveLength(1);
  });

  it("sobald die Quelle wieder antwortet, holt namarr es nach, ohne erneute Nachricht", async () => {
    down = /./;
    const job = await jobs.create({ paths: [await pack()], config: config(), kind: "watch" });
    await jobs.idle();
    expect(listInbox(db)).toHaveLength(2);
    // Still down: nothing changes
    expect(await jobs.retryUnavailable()).toBe(2);
    expect(listInbox(db)).toHaveLength(2);
    down = undefined;
    expect(await jobs.retryUnavailable()).toBe(0);
    await jobs.idle();
    expect(states(job.id)).toEqual({ Severance: "done", Dark: "done" });
    expect(getJob(db, job.id)!.status).toBe("done");
    expect(listInbox(db)).toHaveLength(0);
    expect(notes).toHaveLength(1);
  });

  it("„Immer prüfen“ gilt auch beim Nachholen: der Treffer steht im Eingang, nichts läuft", async () => {
    down = /./;
    const job = await jobs.create({ paths: [await pack()], config: config({ alwaysReview: true }), kind: "watch" });
    await jobs.idle();
    down = undefined;
    await jobs.retryUnavailable();
    await jobs.idle();
    expect(states(job.id)).toEqual({ Severance: "needs_review", Dark: "needs_review" });
    expect(listInbox(db).every((e) => e.item.targetPath && !e.reason.includes("sourceFailed"))).toBe(true);
  });

  it("in der Werkbank scheitert der Job mit dem Grund, wenn kein Titel beantwortet wurde", async () => {
    down = /./;
    const job = await jobs.create({ paths: [await pack()], config: config(), kind: "manual" });
    await jobs.idle();
    expect(getJob(db, job.id)).toMatchObject({ status: "failed", error: "fetch failed" });
  });
});

describe("Zwei Warteschlangen", () => {
  it("während eine Datei kopiert wird, entsteht eine neue Vorschau", async () => {
    const first = await touch("dl/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv");
    const second = await touch("dl/Severance.S02E02.German.DL.1080p.WEB.h264-GRP.mkv");
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let probing = () => {};
    const copying = new Promise<void>((resolve) => {
      probing = resolve;
    });
    await touch("media/Severance (2022)/Season 02/Severance (2022) - S02E01 - Hallo, Frau Cobel.mkv");
    // keep-better asks for the quality of both files inside the execution: that is where it hangs
    const service = new JobService({
      db,
      bus: new EventBus(),
      provider: () => new DemoProvider(),
      log,
      notify: async () => {},
      probe: async () => {
        if (executing) {
          probing();
          await gate;
        }
        return undefined;
      },
    });
    let executing = false;
    const one = await service.create({ paths: [first], config: config({ conflictPolicy: "keep-better" }) });
    await service.idle();
    executing = true;
    const run = service.executeNow(one.id);
    await copying;
    executing = false;
    const two = await service.create({ paths: [second], config: config() });
    await expect.poll(() => getJob(db, two.id)!.status, { timeout: 2000 }).toBe("ready");
    expect(getJob(db, one.id)!.status).toBe("executing");
    release();
    await run;
    await service.idle();
  });

  it("ein Watch-Job, der auf die Dateiwarteschlange wartet, lässt sich abbrechen", async () => {
    const file = await touch("dl/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv");
    const bus = new EventBus();
    const service = new JobService({ db, bus, provider: () => new DemoProvider(), log, notify: async () => {} });
    bus.subscribe((e) => {
      if (e.type === "job.progress" && e.status === "executing") service.cancel(e.jobId);
    });
    const job = await service.create({ paths: [file], config: config(), kind: "watch" });
    await service.idle();
    expect(getJob(db, job.id)!.status).toBe("cancelled");
    expect((await fs.stat(file)).isFile()).toBe(true);
  });
});

describe("Überwachung ohne Änderungsmeldungen (Netzlaufwerke)", { timeout: 20_000 }, () => {
  it("erkennt NFS, SMB und 9p am Dateisystem", () => {
    expect([0x6969, 0xff534d42, 0xfe534d42, 0x517b, 0x01021997].map(isNetworkType)).toEqual([true, true, true, true, true]);
    expect([0xef53, 0x9123683e, 0x794c7630].map(isNetworkType)).toEqual([false, false, false]);
  });

  it("findet neue Dateien durch regelmäßiges Nachsehen, jede genau einmal, alten Bestand nie", async () => {
    await touch("dl/Old.Show.S01E01.mkv");
    await new Promise((r) => setTimeout(r, 3100)); // created_at has whole seconds, plus the slack for coarse clocks
    const folder = createWatchFolder(db, {
      name: "NAS",
      path: path.join(tmp, "dl"),
      options: { poll: true, action: "copy" },
      targets: { series: path.join(tmp, "media") },
      stableSeconds: 1,
    });
    expect(folder.enabled).toBe(true);
    const watch = new WatchService({ db, bus: new EventBus(), jobs, log }, 50, 100);
    await watch.reload();
    await new Promise((r) => setTimeout(r, 300));
    const file = await touch("dl/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv");
    await expect.poll(() => listJobs(db).length, { timeout: 5000 }).toBe(1);
    await new Promise((r) => setTimeout(r, 1500));
    await watch.stop();
    await jobs.idle();
    expect(listJobs(db).map((j) => j.sourcePaths)).toEqual([[file]]);
    expect(listJobs(db)[0]!.status).toBe("done");
  });

  it("ein Laufwerk, das kurz weg war, macht aus altem Bestand keine neuen Downloads", async () => {
    const folder = createWatchFolder(db, {
      name: "NAS",
      path: path.join(tmp, "dl"),
      options: { poll: true, action: "copy" },
      targets: { series: path.join(tmp, "media") },
      stableSeconds: 1,
    });
    expect(folder.options.poll).toBe(true);
    const file = await touch("dl/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv");
    const watch = new WatchService({ db, bus: new EventBus(), jobs, log }, 50, 100);
    await watch.reload();
    await expect.poll(() => listJobs(db).length, { timeout: 5000 }).toBe(1);
    // An empty mount point, then the drive is back
    await fs.rename(path.join(tmp, "dl"), path.join(tmp, "away"));
    await fs.mkdir(path.join(tmp, "dl"));
    await new Promise((r) => setTimeout(r, 300));
    await fs.rmdir(path.join(tmp, "dl"));
    await fs.rename(path.join(tmp, "away"), path.join(tmp, "dl"));
    await new Promise((r) => setTimeout(r, 1500));
    expect(listJobs(db)).toHaveLength(1);
    // The same name again, but another file: a new download
    await fs.rm(file);
    await new Promise((r) => setTimeout(r, 300));
    await fs.writeFile(file, "a newer, longer release");
    await expect.poll(() => listJobs(db).length, { timeout: 5000 }).toBe(2);
    await watch.stop();
    await jobs.idle();
  });
});
