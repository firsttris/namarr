import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Unpacker } from "@namarr/core";
import {
  allItems,
  createJob,
  createWatchFolder,
  type Db,
  getJob,
  listJobs,
  openDatabase,
  setSettings,
  updateJob,
  updateWatchFolder,
  type WatchOptions,
} from "@namarr/db";
import { DemoMusicProvider, DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { WatchService } from "~/server/watch.server";
import { zipOf } from "../../../packages/core/test/unpack-helpers.ts";

const E1 = "Dark.S01E01.German.1080p.WEB.h264-GRP.mkv";
const E2 = "Dark.S01E02.German.1080p.WEB.h264-GRP.mkv";
let tmp: string, db: Db, jobs: JobService, watch: WatchService | undefined, unpacker: Unpacker;
const log = { info: () => {}, error: () => {} };
const p = (rel: string) => path.join(tmp, rel);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const watched = () => listJobs(db, 50).filter((j) => j.kind === "watch");
const names = async (dir: string) => (await fs.readdir(p(dir), { recursive: true })).filter((f) => /\.(mkv|flac)$/.test(f)).sort();
const taken = () =>
  watched()
    .flatMap((j) => allItems(db, j.id).map((i) => path.basename(i.sourcePath)))
    .sort();
async function write(rel: string, content: string | Buffer = rel) {
  await fs.mkdir(path.dirname(p(rel)), { recursive: true });
  await fs.writeFile(p(rel), content);
}
const music = new DemoMusicProvider();
const service = (retryAfterMs?: number) =>
  new JobService({
    db,
    bus: new EventBus(),
    provider: () => Object.assign(new DemoProvider(), { music }),
    log,
    probe: async (file: string) => {
      const t = path.basename(file, ".flac");
      return file.endsWith(".flac")
        ? {
            audio: [{ codec: "flac" }],
            duration: [201, 187.5, 243.2, 312.8][Number(t.slice(0, 2)) - 1],
            tags: { album: "First Light", artist: "The Sample Band", title: t.slice(5), track: `${Number(t.slice(0, 2))}/4` },
          }
        : undefined;
    },
    retryAfterMs,
    unpacker,
    notify: async () => {},
    notifyInbox: async () => {},
  });

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-complete-")));
  for (const d of ["bin", "dl", "lib", "data"]) await fs.mkdir(p(d));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  unpacker = new Unpacker();
  jobs = service();
});
afterEach(async () => {
  await watch?.stop();
  watch = undefined;
  await jobs.idle();
  await fs.rm(tmp, { recursive: true, force: true });
});
const folder = (options: WatchOptions = {}, more = {}) =>
  createWatchFolder(db, {
    name: "L",
    path: p("dl"),
    options,
    stableSeconds: 1,
    targets: { series: p("lib"), movie: p("lib"), music: p("lib") },
    ...more,
  });
async function start(poll = false) {
  await watch?.stop();
  watch = new WatchService({ db, bus: new EventBus(), jobs, log, unpacker }, 50, 200, async () => poll);
  await watch.reload();
  await pause(300);
}

// What reaches a watch folder is taken once it is complete, whatever way it comes.

describe("Nichts wird vergessen", () => {
  it("ein Release-Ordner, der als Verknüpfung im überwachten Ordner erscheint", { timeout: 15_000 }, async () => {
    folder();
    await start();
    await write(`data/Rel/${E1}`);
    await fs.symlink(p("data/Rel"), p("dl/Rel"));
    await expect.poll(() => watched().length, { timeout: 6000 }).toBeGreaterThan(0);
    await jobs.idle();
    expect(taken()).toEqual([E1]);
  });
  it("eine einzelne Datei als Verknüpfung", { timeout: 15_000 }, async () => {
    folder();
    await start();
    await write(`data/${E1}`);
    await fs.symlink(p(`data/${E1}`), p(`dl/${E1}`));
    await expect.poll(() => watched().length, { timeout: 6000 }).toBeGreaterThan(0);
    await jobs.idle();
    expect(taken()).toEqual([E1]);
  });
  it("der überwachte Ordner ist inzwischen eine Verknüpfung (Daten umgezogen)", { timeout: 15_000 }, async () => {
    folder();
    await fs.rmdir(p("dl"));
    await fs.symlink(p("data"), p("dl"));
    await start();
    await write(`data/Rel/${E1}`);
    await expect.poll(() => watched().length, { timeout: 6000 }).toBeGreaterThan(0);
    await jobs.idle();
    expect(taken()).toEqual([E1]);
  });
  it.each([false, true])(
    "Staffel: eine Folge fertig, eine noch im Laden, Neustart dazwischen (abfragen: %s)",
    { timeout: 25_000 },
    async (poll) => {
      folder();
      await start(poll);
      await write(`dl/Rel/${E1}`);
      await write(`dl/Rel/${E2}`, "a");
      let on = true;
      const grow = (async () => {
        while (on) {
          await fs.appendFile(p(`dl/Rel/${E2}`), "a").catch(() => {});
          await pause(150);
        }
      })();
      await expect.poll(() => taken(), { timeout: 8000 }).toEqual([E1]);
      await jobs.idle();
      await start(poll);
      await pause(1500);
      expect(taken()).toEqual([E1]);
      on = false;
      await grow;
      await expect.poll(() => taken(), { timeout: 8000 }).toEqual([E1, E2]);
      await jobs.idle();
      expect(await names("lib")).toHaveLength(2);
    },
  );
  it("aufgegebener Auftrag: was er nie nehmen durfte, bleibt neu", { timeout: 15_000 }, async () => {
    const f = folder();
    await write(`dl/Rel/${E1}`);
    await write(`dl/Rel/${E2}`);
    const j = createJob(db, {
      kind: "watch",
      watchFolderId: f.id,
      sourcePaths: [p("dl/Rel")],
      config: { mode: "media", action: "move", conflictPolicy: "skip", abandoned: true, files: [p(`dl/Rel/${E1}`)] },
    });
    updateJob(db, j.id, { status: "failed", finishedAt: new Date(Date.now() + 100) });
    await pause(200);
    await start();
    await pause(3500);
    await jobs.idle();
    expect(taken()).toEqual([E2]);
  });
  it.each(["zusammen", "die erste zuerst", "je eine", "die letzte lädt noch"])(
    "Album, die Stücke kommen %s: alle liegen im Album",
    { timeout: 30_000 },
    async (how) => {
      folder({ media: "music" });
      await start();
      const dir = "dl/The Sample Band - First Light (2019)";
      const tracks = ["01 - Opening", "02 - Morning Run", "03 - Long Way Home", "04 - Last Light"];
      let n = 0;
      for (const t of tracks) {
        await write(`${dir}/${t}.flac`);
        n++;
        if (how === "je eine" || (how === "die erste zuerst" && n === 1)) {
          await expect.poll(() => taken().length, { timeout: 8000 }).toBe(n);
          await jobs.idle();
        }
      }
      if (how === "die letzte lädt noch")
        for (let i = 0; i < 15; i++) {
          await fs.appendFile(p(`${dir}/04 - Last Light.flac`), "x").catch(() => {});
          await pause(200);
        }
      await expect.poll(() => taken().length, { timeout: 8000 }).toBe(4);
      await jobs.idle();
      const items = watched().flatMap((j) => allItems(db, j.id));
      expect({
        files: await names("lib"),
        why: items.filter((i) => i.state !== "done").map((i) => [i.state, i.confidence, i.reasons]),
      }).toEqual({ files: tracks.map((_, i) => expect.stringContaining(`First Light (2019)/0${i + 1}`)), why: [] });
    },
  );

  it("liegt der überwachte Ordner hinter einer Verknüpfung, ist nach einem Neustart nichts davon wieder neu", {
    timeout: 20_000,
  }, async () => {
    await fs.rmdir(p("dl"));
    await fs.symlink(p("data"), p("dl"));
    folder({ action: "copy" });
    for (const poll of [false, true]) {
      await start(poll);
      if (!poll) await write(`data/Rel/${E1}`);
      await expect.poll(() => taken(), { timeout: 8000 }).toEqual([E1]);
      await jobs.idle();
      await start(poll);
      await pause(3000);
      expect(watched()).toHaveLength(1);
    }
  });

  it("ein Archiv in einem überwachten Ordner hinter einer Verknüpfung", { timeout: 15_000 }, async () => {
    await fs.rmdir(p("dl"));
    await fs.symlink(p("data"), p("dl"));
    folder({ unpack: true });
    await start();
    await write("data/Rel/x.zip", zipOf([[E1, "video"]]));
    await expect.poll(() => names("lib"), { timeout: 8000 }).toHaveLength(1);
  });
});

describe("Der Speicher ist kurz weg", () => {
  /** A job as the watch folder makes it, for a file that cannot be reached. */
  const job = async (f: { id: number }) => {
    const { id } = await jobs.create({
      paths: [p("dl/Rel")],
      kind: "watch",
      watchFolderId: f.id,
      config: {
        mode: "media",
        action: "move",
        conflictPolicy: "skip",
        targets: { series: p("lib") },
        autoThreshold: 0.9,
        files: [p(`dl/Rel/${E1}`)],
      },
    });
    await jobs.idle();
    expect(getJob(db, id)?.status).toBe("failed");
    return id;
  };

  it("die Dateien kommen dran, sobald er wieder da ist, ohne Neustart", { timeout: 15_000 }, async () => {
    jobs = service(100);
    const id = await job(folder());
    await write(`dl/Rel/${E1}`);
    await expect.poll(() => names("lib"), { timeout: 5000 }).toHaveLength(1);
    await jobs.idle();
    expect(getJob(db, id)).toMatchObject({ status: "done", error: null });
    expect(watched()).toHaveLength(1);
  });

  it("nach sechs Versuchen ist Schluss", { timeout: 15_000 }, async () => {
    jobs = service(5);
    const id = await job(folder());
    await pause(1500);
    expect(getJob(db, id)).toMatchObject({ status: "failed", config: { retried: 6 } });
  });

  it("nicht, wenn der Überwachungsordner inzwischen aus ist oder namarr beendet wird", { timeout: 15_000 }, async () => {
    jobs = service(300);
    const f = folder();
    const id = await job(f);
    updateWatchFolder(db, f.id, { enabled: false });
    await pause(600);
    updateWatchFolder(db, f.id, { enabled: true });
    const second = await job(f);
    jobs.stop();
    await pause(600);
    for (const j of [id, second]) expect(getJob(db, j)?.config.retried).toBeUndefined();
  });

  it("was inzwischen ein anderer Job hat, nimmt er nicht noch einmal", { timeout: 15_000 }, async () => {
    jobs = service(3000);
    await job(folder({ action: "copy" }));
    await write(`dl/Rel/${E1}`);
    await start();
    await expect.poll(() => taken(), { timeout: 6000 }).toEqual([E1]);
    await pause(4000);
    await jobs.idle();
    expect(taken()).toEqual([E1]);
  });
});
