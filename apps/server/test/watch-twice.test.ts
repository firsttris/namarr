import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Unpacker } from "@namarr/core";
import { allItems, createWatchFolder, type Db, listJobs, listOperations, openDatabase, setSettings, type WatchOptions } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { WatchService } from "~/server/watch.server";
import { zipOf } from "../../../packages/core/test/unpack-helpers.ts";

const E1 = "Dark.S01E01.German.1080p.WEB.h264-GRP.mkv";
const E2 = "Dark.S01E02.German.1080p.WEB.h264-GRP.mkv";
const REL = "Dark.S01.German.1080p.WEB.h264-GRP";
let tmp: string, db: Db, jobs: JobService, watch: WatchService | undefined, unpacker: Unpacker;
const log = { info: () => {}, error: () => {} };
const p = (rel: string) => path.join(tmp, rel);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const watched = () => listJobs(db, 50).filter((j) => j.kind === "watch");
const names = async (dir: string) => (await fs.readdir(p(dir), { recursive: true })).filter((f) => f.endsWith(".mkv")).sort();
const taken = () =>
  watched()
    .flatMap((j) => allItems(db, j.id).map((i) => path.basename(i.sourcePath)))
    .sort();
async function write(rel: string, content: string | Buffer = rel) {
  await fs.mkdir(path.dirname(p(rel)), { recursive: true });
  await fs.writeFile(p(rel), content);
}

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-twice-")));
  for (const d of ["dl", "lib"]) await fs.mkdir(p(d));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  unpacker = new Unpacker();
  jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => new DemoProvider(),
    log,
    // Looked up at each call: a test puts a slow one in its place
    unpacker: {
      list: (set) => unpacker.list(set),
      source: (file, size) => unpacker.source(file, size),
      compare: (file, copy, abort) => unpacker.compare(file, copy, abort),
    },
    notify: async () => {},
    notifyInbox: async () => {},
  });
});
afterEach(async () => {
  await watch?.stop();
  watch = undefined;
  await jobs.idle();
  await fs.rm(tmp, { recursive: true, force: true });
});
const folder = (options: WatchOptions = {}, more = {}) =>
  createWatchFolder(db, { name: "L", path: p("dl"), options, stableSeconds: 1, targets: { series: p("lib"), movie: p("lib") }, ...more });
async function start() {
  await watch?.stop();
  // Looks for missed files every two seconds
  watch = new WatchService({ db, bus: new EventBus(), jobs, log, unpacker }, 50, 200, async () => false);
  await watch.reload();
  await pause(300);
}

describe("Nichts wird zweimal genommen", () => {
  it.each([
    ["kopiert", 0.5, 1],
    ["im Eingang", 1.01, 0],
  ])(
    "der Hook war schneller (%s): die Meldung des Ordners danach ist nichts Neues",
    { timeout: 20_000 },
    async (_n, autoThreshold, copies) => {
      const f = folder({ action: "copy" });
      await start();
      await write(`dl/${REL}/${E1}`);
      await jobs.create({
        paths: [p(`dl/${REL}`)],
        kind: "hook",
        watchFolderId: f.id,
        config: {
          mode: "media",
          action: "copy",
          conflictPolicy: "skip",
          targets: { series: p("lib") },
          autoThreshold,
          alwaysReview: !copies,
        } as never,
      });
      await jobs.idle();
      expect(await names("lib")).toHaveLength(copies);
      await pause(4500);
      await jobs.idle();
      expect(taken()).toEqual([]);
    },
  );
  it("kopiert und behalten, der Ordner kurz weg und unverändert wieder da", { timeout: 20_000 }, async () => {
    folder({ action: "copy" });
    await start();
    await write(`dl/${REL}/${E1}`);
    await expect.poll(() => names("lib"), { timeout: 8000 }).toHaveLength(1);
    await jobs.idle();
    await fs.rename(p(`dl/${REL}`), p("off"));
    await pause(1500);
    await fs.rename(p("off"), p(`dl/${REL}`));
    await pause(4500);
    await jobs.idle();
    expect(taken()).toEqual([E1]);
  });
  it("das Nachsehen findet die Datei, der Wächter meldet sie später doch noch", { timeout: 20_000 }, async () => {
    folder({ action: "copy" });
    await start();
    const w = [...(watch as unknown as { watchers: Map<number, { emit(e: string, f: string): void }> }).watchers.values()][0]!;
    await write(`dl/${REL}/${E1}`);
    await expect.poll(() => names("lib"), { timeout: 8000 }).toHaveLength(1);
    await jobs.idle();
    await pause(300);
    w.emit("add", p(`dl/${REL}/${E1}`));
    await pause(1500);
    await jobs.idle();
    expect(taken()).toEqual([E1]);
  });
  it("abgelehnt, abgewählt, älter als der Ordner: das Nachsehen lässt sie liegen", { timeout: 25_000 }, async () => {
    await write(`dl/alt/${E1}`);
    await pause(3500);
    folder({}, { autoThreshold: 1.01 });
    await start();
    await write(`dl/${REL}/${E2}`);
    await expect.poll(() => taken(), { timeout: 8000 }).toEqual([E2]);
    await jobs.idle();
    const item = allItems(db, watched()[0]!.id)[0]!;
    await jobs.updateItem(item.id, { excluded: true });
    await start();
    await pause(6000);
    await jobs.idle();
    expect(taken()).toEqual([E2]);
  });
  it("Rückgängig, während das Entpacken noch läuft: der Untertitel geht mit", { timeout: 20_000 }, async () => {
    await write(
      "data/Rel/Dark.S01E01.German.1080p.WEB.h264-GRP.zip",
      zipOf([
        [E1, "film"],
        [E1.replace(".mkv", ".srt"), "text"],
      ]),
    );
    const j = await jobs.create({
      paths: [p("data/Rel")],
      config: { mode: "media", action: "move", conflictPolicy: "skip", targetRoot: p("lib"), unpack: true },
    });
    await jobs.idle();
    const real = unpacker;
    let go = () => {};
    const wait = new Promise<void>((r) => (go = r));
    unpacker = {
      list: real.list.bind(real),
      compare: real.compare.bind(real),
      source: async (f: string, s?: number) => {
        if (f.endsWith(".srt")) await wait;
        return real.source(f, s);
      },
    } as never;
    const run = jobs.executeNow(j.id, { action: "move" });
    await expect.poll(() => listOperations(db, { jobId: j.id }).length).toBe(1);
    const undo = jobs.undo({ jobId: j.id });
    await pause(300);
    go();
    await run;
    await undo;
    expect((await fs.readdir(p("lib"), { recursive: true })).filter((f) => /\.(mkv|srt)$/.test(f))).toEqual([]);
    expect(allItems(db, j.id)[0]!.state).toBe("undone");
  });
  it("was beim Start liegen blieb, nimmt auch das Nachsehen nicht, wenn sich nur die Rechte ändern", { timeout: 20_000 }, async () => {
    await write(`dl/alt/${E1}`);
    await pause(3000);
    folder();
    await start();
    await fs.chmod(p(`dl/alt/${E1}`), 0o600);
    await pause(5000);
    await jobs.idle();
    expect(taken()).toEqual([]);
  });
});
