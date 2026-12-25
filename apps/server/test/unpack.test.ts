import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { packedPath, partialOf, Unpacker } from "@namarr/core";
import {
  allItems,
  createWatchFolder,
  type Db,
  failInterruptedJobs,
  getItem,
  getJob,
  type JobConfig,
  type JobItem,
  type JobStep,
  listInbox,
  listJobs,
  listOperations,
  openDatabase,
  setSettings,
  setStep,
  updateJob,
  type WatchOptions,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { localizeIn } from "~/lib/i18n";
import { EventBus } from "~/server/events.server";
import { createHookJob, readHookInput } from "~/server/hook.server";
import { JobService } from "~/server/jobs.server";
import type { Runtime } from "~/server/runtime.server";
import { existingFiles, WatchService } from "~/server/watch.server";
import { ArchiveWatch } from "~/server/watch-archives.server";
import { FIXTURES, fake7z, RAR_MAGIC } from "../../../packages/core/test/unpack-helpers.ts";

const REL = "Dark.S01E01.German.1080p.WEB.h264-GRP";
const TARGET = "media/Dark (2017)/Season 01/Dark (2017) - S01E01 - Geheimnisse.mkv";

let tmp: string;
let db: Db;
let jobs: JobService;
let watch: WatchService | undefined;
let calls: () => Promise<string[]>;
let unpacker: Unpacker;
const log = { info: () => {}, error: () => {} };
const p = (rel: string) => path.join(tmp, rel);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const exists = (rel: string) =>
  fs.access(p(rel)).then(
    () => true,
    () => false,
  );
const extracted = async () => (await calls()).filter((c) => c.startsWith("e ")).length;

const service = () =>
  new JobService({
    db,
    bus: new EventBus(),
    provider: () => new DemoProvider(),
    log,
    unpacker,
    notify: async () => {},
    notifyInbox: async () => {},
  });
/** Another 7-Zip from here on, for jobs and watch folders. */
async function use(options: Parameters<typeof fake7z>[1]) {
  const tool = await fake7z(p("bin"), options);
  calls = tool.calls;
  unpacker = new Unpacker([tool.command]);
  jobs = service();
}

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-unpack-")));
  for (const d of ["bin", "dl", "media"]) await fs.mkdir(p(d));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  await use({
    list: [
      { name: `${REL}.mkv`, size: 5 },
      { name: `Subs/${REL}.de.srt`, size: 5 },
    ],
  });
});
afterEach(async () => {
  await watch?.stop();
  watch = undefined;
  await jobs.idle();
  await fs.rm(tmp, { recursive: true, force: true });
});

async function archive(rel = `dl/${REL}/x.rar`) {
  await fs.mkdir(path.dirname(p(rel)), { recursive: true });
  await fs.writeFile(p(rel), RAR_MAGIC);
  return p(rel);
}
const config = (more: Partial<JobConfig> = {}): JobConfig => ({
  mode: "media",
  preset: "jellyfin",
  action: "move",
  conflictPolicy: "skip",
  targetRoot: p("media"),
  autoThreshold: 0.9,
  unpack: true,
  ...more,
});
async function analysed(kind: "manual" | "watch" | "hook" = "manual", more: Partial<JobConfig> = {}, source = `dl/${REL}`) {
  const job = await jobs.create({ paths: [p(source)], kind, config: config(more) });
  await jobs.idle();
  return { id: job.id, items: allItems(db, job.id) };
}
const reason = (i: JobItem | undefined) => localizeIn(i?.reasons[0] ?? "", "de");

describe("Jobs mit Archiven", () => {
  it("ohne den Schalter bleiben Archive unbeachtet", async () => {
    await archive();
    expect((await analysed("manual", { unpack: undefined })).items).toEqual([]);
    expect(await calls()).toEqual([]);
  });

  it("die Vorschau listet nur, erst das Ausführen entpackt; Rückgängig entfernt es wieder, das Archiv bleibt", async () => {
    const rar = await archive();
    const { id, items } = await analysed();
    expect(items).toMatchObject([{ sourcePath: packedPath(rar, `${REL}.mkv`), size: 5, state: "ready", targetPath: p(TARGET) }]);
    expect(await extracted()).toBe(0);
    await jobs.executeNow(id, { action: "test" });
    expect(await extracted()).toBe(0);

    await jobs.executeNow(id, { action: "move" });
    expect(getItem(db, items[0]!.id)).toMatchObject({ state: "done", error: null });
    expect(await fs.readFile(p(TARGET), "utf8")).toBe("video");
    expect(await exists(TARGET.replace(".mkv", ".de.srt"))).toBe(true);
    expect(listOperations(db, { jobId: id }).map((o) => o.action)).toEqual(["unpack", "unpack"]);
    expect(await fs.readdir(p(`dl/${REL}`))).toEqual(["x.rar"]);

    expect(await jobs.undo({ jobId: id })).toMatchObject({ undone: 2, failed: [] });
    expect(await fs.readdir(p("media"))).toEqual([]);
    expect(await fs.readdir(p(`dl/${REL}`))).toEqual(["x.rar"]);
    expect(getItem(db, items[0]!.id)?.state).toBe("undone");
  });

  it("Rückgängig ohne das Archiv lässt die Datei, sie ist die letzte Kopie", async () => {
    const rar = await archive();
    const { id } = await analysed();
    await jobs.executeNow(id);
    await fs.rm(rar);
    expect(await jobs.undo({ jobId: id })).toMatchObject({ undone: 0 });
    expect(await exists(TARGET)).toBe(true);
  });

  describe("Rückgängig bei einer großen Datei", () => {
    /** Unpacked; from here on comparing waits for `go`. */
    async function slow() {
      await archive();
      const { id } = await analysed();
      await jobs.executeNow(id);
      const real = unpacker;
      let go = () => {};
      const gate = new Promise<void>((resolve) => {
        go = resolve;
      });
      const compare: Unpacker["compare"] = async (file, copy, abort) => {
        abort?.throwIfAborted();
        await Promise.race([gate, new Promise((_, reject) => abort?.addEventListener("abort", () => reject(new Error("Aborted"))))]);
        return real.compare(file, copy, abort);
      };
      unpacker = { list: real.list.bind(real), source: real.source.bind(real), compare } as unknown as Unpacker;
      jobs = service();
      return { id, go };
    }

    it("hält andere Jobs nicht auf", { timeout: 15_000 }, async () => {
      const { id, go } = await slow();
      const undo = jobs.undo({ jobId: id });
      await fs.writeFile(p("dl/Dark.S01E02.German.1080p.mkv"), "video");
      const other = await jobs.create({ paths: [p("dl/Dark.S01E02.German.1080p.mkv")], config: config() });
      await expect.poll(() => getJob(db, other.id)?.status).toBe("ready");
      await jobs.executeNow(other.id, { itemIds: allItems(db, other.id).map((i) => i.id) });
      expect(getJob(db, other.id)?.status).toBe("done");
      expect(await exists(TARGET)).toBe(true);
      go();
      expect(await undo).toMatchObject({ undone: 2, failed: [] });
      expect(await exists(TARGET)).toBe(false);
    });

    it("prüft Datei und Archiv noch einmal, wenn es dran ist", { timeout: 15_000 }, async () => {
      const { id, go } = await slow();
      let release = () => {};
      const busy = new Promise<void>((resolve) => {
        release = resolve;
      });
      // The file queue is busy while the archive goes
      const inside = jobs as unknown as {
        serial: (q: string, work: () => Promise<void>) => Promise<void>;
        queues: { archives: Promise<void> };
      };
      const blocker = inside.serial("files", () => busy);
      const undo = jobs.undo({ jobId: id });
      go();
      await inside.queues.archives;
      await fs.rm(p(`dl/${REL}/x.rar`));
      release();
      await blocker;
      expect(await undo).toMatchObject({ undone: 0 });
      expect(await exists(TARGET)).toBe(true);
    });

    it("endet, wenn namarr beendet wird; die Datei bleibt", { timeout: 15_000 }, async () => {
      const { id } = await slow();
      const undo = jobs.undo({ jobId: id });
      await pause(200);
      jobs.stop();
      await jobs.idle();
      expect(await undo).toMatchObject({ undone: 0 });
      expect(await exists(TARGET)).toBe(true);
    });
  });

  it("ohne Bibliothek landet das Video neben dem Archiv, nicht darin", async () => {
    await archive();
    const { items } = await analysed("manual", { targetRoot: undefined });
    expect(items[0]!.targetPath).toBe(p(TARGET.replace("media", `dl/${REL}`)));
  });

  it("liegt am Ziel schon etwas, wird nicht entpackt", async () => {
    await archive();
    const { id, items } = await analysed();
    await fs.mkdir(path.dirname(p(TARGET)), { recursive: true });
    await fs.writeFile(p(TARGET), "alt");
    await jobs.executeNow(id);
    expect(getItem(db, items[0]!.id)?.state).toBe("skipped");
    expect(await extracted()).toBe(0);
    expect(await fs.readFile(p(TARGET), "utf8")).toBe("alt");
  });

  it("ein Fehler beim Untertitel macht das Video nicht rückgängig, wird aber genannt", async () => {
    await use({
      list: [
        { name: `${REL}.mkv`, size: 5 },
        { name: `${REL}.srt`, size: 5 },
      ],
      extract: 'case "$*" in *.srt) exit 2;; *) printf video;; esac',
    });
    await archive();
    const { id, items } = await analysed();
    await jobs.executeNow(id);
    const item = getItem(db, items[0]!.id)!;
    expect(item.state).toBe("done");
    expect(localizeIn(item.error ?? "", "de")).toContain("beschädigt");
    expect(await fs.readdir(path.dirname(p(TARGET)))).toEqual([path.basename(TARGET)]);
  });

  it("ein verschlüsseltes Archiv wartet mit der Meldung im Eingang; es lässt sich ignorieren, sonst nichts", async () => {
    await use({ before: 'echo "ERROR: x : Cannot open encrypted archive. Wrong password?" >&2; exit 2' });
    const rar = await archive();
    const { items } = await analysed("hook");
    expect(items).toMatchObject([{ sourcePath: rar, state: "needs_review", targetPath: null }]);
    expect(reason(items[0])).toContain("verschlüsselt");
    expect(listInbox(db)).toHaveLength(1);
    const id = items[0]!.id;
    // None of what the inbox and the workbench offer may trip over it
    await expect(jobs.updateItem(id, { match: { id: "1", kind: "movie" } })).rejects.toThrow();
    await jobs.assign([id], { id: "1", kind: "movie" });
    await jobs.approve([id]);
    await jobs.recompute(items[0]!.jobId);
    expect(getItem(db, id)).toMatchObject({ state: "needs_review", targetPath: null });
    await jobs.ignore([id], true);
    expect(listInbox(db)).toHaveLength(0);
    expect(getItem(db, id)?.state).toBe("skipped");
  });

  it("ein Archiv ohne Video: die Werkbank sagt es, wenn sonst nichts da ist", async () => {
    await use({
      list: [
        { name: "a.exe", size: 1 },
        { name: "inner.rar", size: 1 },
      ],
    });
    await archive();
    expect(reason((await analysed()).items[0])).toContain("nichts, was namarr umbenennt");
    await fs.writeFile(p(`dl/${REL}/${REL}.mkv`), "v");
    expect((await analysed()).items.map((i) => i.sourcePath)).toEqual([p(`dl/${REL}/${REL}.mkv`)]);
  });

  it("ohne 7-Zip sagt der Job, was fehlt", async () => {
    unpacker = new Unpacker([p("bin/gibt-es-nicht")]);
    jobs = service();
    await archive();
    expect(reason((await analysed()).items[0])).toContain("fehlt das Programm 7-Zip");
  });

  it("derselbe Download zweimal gemeldet: einmal entpackt", async () => {
    await archive();
    await analysed("hook");
    const second = await analysed("hook", { conflictPolicy: "suffix" });
    await jobs.idle();
    expect(getItem(db, second.items[0]!.id)?.state).toBe("skipped");
    expect(await fs.readdir(path.dirname(p(TARGET)))).toHaveLength(2);
    // Only by hand it comes out again
    const { id } = await analysed("manual", { conflictPolicy: "suffix" });
    await jobs.executeNow(id);
    expect(await fs.readdir(path.dirname(p(TARGET)))).toHaveLength(4);
  });

  it("vom Client entpackt und schon umbenannt: das Archiv daneben wird nicht noch einmal entpackt", async () => {
    await archive();
    await fs.writeFile(p(`dl/${REL}/${REL}.mkv`), "video");
    await analysed("hook", { unpack: undefined });
    await jobs.idle();
    expect(await exists(`dl/${REL}/${REL}.mkv`)).toBe(false);
    const { items } = await analysed("hook", { conflictPolicy: "suffix" });
    expect(items).toMatchObject([{ state: "skipped" }]);
    expect(reason(items[0])).toContain("schon entpackt");
    expect(await extracted()).toBe(0);
  });

  it("Abbrechen beim Entpacken: nichts bleibt liegen, die Datei ist weiter bereit", { timeout: 15_000 }, async () => {
    await use({ list: [{ name: `${REL}.mkv`, size: 5 }], extract: "printf vi; exec sleep 60" });
    await archive();
    const { id, items } = await analysed();
    const running = jobs.executeNow(id);
    await expect.poll(extracted, { timeout: 5000 }).toBe(1);
    await pause(200);
    jobs.cancel(id);
    await running;
    expect(getItem(db, items[0]!.id)?.state).toBe("ready");
    expect(await fs.readdir(p("media"))).toEqual([]);
  });

  it("Abbrechen beim Untertitel: er lässt sich danach noch holen, das Video kommt nicht noch einmal", { timeout: 15_000 }, async () => {
    await use({
      list: [
        { name: `${REL}.mkv`, size: 5 },
        { name: `${REL}.srt`, size: 5 },
      ],
      extract: `case "$*" in *.srt) [ -e ${p("weiter")} ] || exec sleep 60;; esac; printf video`,
    });
    await archive();
    const { id, items } = await analysed();
    const running = jobs.executeNow(id);
    await expect.poll(extracted, { timeout: 5000 }).toBe(2);
    await pause(200);
    jobs.cancel(id);
    await running;
    expect(getItem(db, items[0]!.id)?.state).toBe("ready");
    await fs.writeFile(p("weiter"), "");
    await jobs.executeNow(id);
    expect(getItem(db, items[0]!.id)).toMatchObject({ state: "done", error: null });
    expect(await fs.readdir(path.dirname(p(TARGET)))).toHaveLength(2);
    expect(await extracted()).toBe(3);
  });

  it("ein echter Ordner, der x.zip! heißt, ist kein Archiv", async () => {
    await fs.mkdir(p("dl/x.zip!"));
    await fs.writeFile(p(`dl/x.zip!/${REL}.mkv`), "video");
    const { id, items } = await analysed("manual", { unpack: undefined }, "dl/x.zip!");
    await jobs.executeNow(id);
    expect(getItem(db, items[0]!.id)).toMatchObject({ state: "done", error: null });
    expect(await exists(TARGET)).toBe(true);
    expect(await jobs.undo({ jobId: id })).toMatchObject({ undone: 1 });
    expect(await exists(`dl/x.zip!/${REL}.mkv`)).toBe(true);
  });

  it("ein anderes Archiv unter demselben Pfad wird wieder entpackt, wenn der Client es meldet", async () => {
    await archive();
    await analysed("hook");
    expect(await exists(TARGET)).toBe(true);
    await fs.rm(p("media/Dark (2017)"), { recursive: true });
    await fs.writeFile(p(`dl/${REL}/x.rar`), Buffer.concat([RAR_MAGIC, Buffer.from("REPACK")]));
    await analysed("hook");
    expect(await exists(TARGET)).toBe(true);
  });

  it("nach einem Absturz beim Entpacken räumt der nächste Start auf und macht weiter", async () => {
    const rar = await archive();
    // Uncertain, so that nothing runs before the "crash"
    const { id, items } = await analysed("watch", { autoThreshold: 1.1 });
    const item = items[0]!;
    const step: JobStep = {
      action: "unpack",
      from: packedPath(rar, `${REL}.mkv`),
      to: p(TARGET),
      size: 5,
      part: partialOf(p(TARGET)),
      jobId: id,
      itemId: item.id,
    };
    await fs.mkdir(path.dirname(p(TARGET)), { recursive: true });
    await fs.writeFile(step.part, "vi");
    await jobs.approve([item.id]);
    updateJob(db, id, { status: "executing", config: { ...getJob(db, id)!.config, running: [item.id] } });
    setStep(db, step);

    jobs = service();
    expect(await jobs.resume(failInterruptedJobs(db))).toEqual([]);
    await jobs.idle();
    expect(await fs.readFile(p(TARGET), "utf8")).toBe("video");
    expect((await fs.readdir(path.dirname(p(TARGET)))).filter((f) => f.endsWith(".part"))).toEqual([]);
    expect(await extracted()).toBe(2);
  });
});

describe("Hook", () => {
  const rt = () => ({ db, jobs, env: { pathMap: [] } }) as unknown as Runtime;
  const post = async (fields: Record<string, string>) => {
    const body = new URLSearchParams({ path: p(`dl/${REL}`), target: p("media"), ...fields });
    const job = await createHookJob(rt(), await readHookInput(new Request("http://x/api/jobs", { method: "POST", body })));
    await jobs.idle();
    return job;
  };

  it("entpackt nur mit unpack=true", async () => {
    await archive();
    await post({});
    expect(await exists(TARGET)).toBe(false);
    await post({ unpack: "true" });
    expect(await exists(TARGET)).toBe(true);
  });

  it("nimmt sonst die Einstellung des Überwachungsordners", async () => {
    await archive();
    createWatchFolder(db, { name: "A", path: p("dl"), options: { unpack: true } });
    await post({ watchFolder: "A", unpack: "false" });
    expect(await exists(TARGET)).toBe(false);
    await post({ watchFolder: "A" });
    expect(await exists(TARGET)).toBe(true);
  });
});

describe("Überwachungsordner", () => {
  const watched = () => listJobs(db).filter((j) => j.kind === "watch");
  const folder = (options: WatchOptions = {}) =>
    createWatchFolder(db, {
      name: "L",
      path: p("dl"),
      options: { unpack: true, ...options },
      targets: { series: p("media") },
      stableSeconds: 1,
    });
  async function start(missingAfter?: number) {
    await watch?.stop();
    watch = new WatchService({ db, bus: new EventBus(), jobs, log, unpacker }, 50, 200, async () => false, missingAfter);
    await watch.reload();
  }

  it.each([
    ["gemeldet", {}],
    ["regelmäßig nachgesehen", { poll: true }],
  ])("entpackt ein neues Archiv einmal, auch nach Neustart und Rückgängig (%s)", { timeout: 30_000 }, async (_, options) => {
    folder(options);
    await start();
    await pause(300);
    await archive();
    await expect.poll(() => exists(TARGET), { timeout: 8000 }).toBe(true);
    await jobs.idle();
    expect(watched()).toHaveLength(1);
    await start();
    await pause(2500);
    expect(watched()).toHaveLength(1);
    await jobs.undo({ jobId: watched()[0]!.id });
    await start();
    await pause(2500);
    expect(watched()).toHaveLength(1);
    // Once each to unpack the two files, once each to compare them for the undo
    expect(await extracted()).toBe(4);
    expect(await fs.readdir(p(`dl/${REL}`))).toEqual(["x.rar"]);
  });

  it("ohne den Schalter bleiben Archive liegen", { timeout: 15_000 }, async () => {
    folder({ unpack: undefined });
    await start();
    await archive();
    await pause(3000);
    expect(watched()).toEqual([]);
    expect(await calls()).toEqual([]);
  });

  it("wartet, bis alle Teile da sind und keiner mehr wächst", { timeout: 30_000 }, async () => {
    folder();
    await start();
    await pause(300);
    await archive();
    await fs.writeFile(p(`dl/${REL}/x.r01`), "b");
    // r00 is missing: not even looked into
    await pause(2500);
    expect(await calls()).toEqual([]);
    for (let i = 0; i < 6; i++) {
      await fs.appendFile(p(`dl/${REL}/x.r00`), "a");
      await pause(500);
      expect(watched()).toEqual([]);
    }
    await expect.poll(() => exists(TARGET), { timeout: 8000 }).toBe(true);
    expect(watched()).toHaveLength(1);
  });

  it("sieht erst hinein, wenn sich so lange nichts geändert hat, wie der Ordner verlangt", async () => {
    const rar = await archive();
    const found: string[] = [];
    const look = async (stableSeconds: number) => {
      const f = createWatchFolder(db, { name: `L${stableSeconds}`, path: p("dl"), options: { unpack: true }, stableSeconds });
      const own = new ArchiveWatch(
        { db, unpacker, log },
        f,
        async () => [rar],
        (a) => found.push(a),
      );
      await own.look(() => false);
      return own.look(() => false);
    };
    expect(await look(60)).toBe(true);
    expect(await calls()).toEqual([]);
    expect(await look(0)).toBe(false);
    expect(found).toEqual([rar]);
  });

  it("fehlt 7-Zip ein Teil am Ende, wartet namarr und meldet es erst spät; kommt er, geht es weiter", { timeout: 40_000 }, async () => {
    // The set needs x.r00, which no name in the folder tells
    const rar = p(`dl/${REL}/x.rar`);
    await use({
      list: [{ name: `${REL}.mkv`, size: 5 }],
      before: `[ -e "${p(`dl/${REL}/x.r00`)}" ] || { echo "ERROR = Missing volume : x.r00"; exit 2; }`,
    });
    folder();
    await start(4000);
    await archive();
    await pause(3000);
    expect(watched()).toEqual([]);
    await expect.poll(() => listInbox(db).length, { timeout: 8000 }).toBe(1);
    expect(localizeIn(listInbox(db)[0]!.reason, "de")).toContain("x.r00");
    // No loop, neither while running nor after a restart
    await start(0);
    await pause(3000);
    expect(watched()).toHaveLength(1);
    await fs.writeFile(p(`dl/${REL}/x.r00`), "b");
    await expect.poll(() => exists(TARGET), { timeout: 8000 }).toBe(true);
    expect(watched()).toHaveLength(2);
    expect(allItems(db, watched()[0]!.id)[0]!.sourcePath).toBe(packedPath(rar, `${REL}.mkv`));
  });

  it.each([
    ["dieselbe Folge, die der Client gerade selbst entpackt", `dl/${REL}/${REL}.mkv`],
    ["eine andere Folge", `dl/${REL}/${REL.replace("E01", "E02")}.mkv`],
  ])("ein Video neben dem Archiv, das noch geschrieben wird, bleibt liegen: %s", { timeout: 30_000 }, async (_, video) => {
    folder();
    await start();
    await pause(300);
    await archive();
    await fs.writeFile(p(video), "a");
    for (let i = 0; i < 12; i++) {
      await pause(400);
      expect(await exists(video)).toBe(true);
      await fs.appendFile(p(video), "a");
    }
    // Complete now
    await expect.poll(() => exists(video), { timeout: 8000 }).toBe(false);
    await jobs.idle();
    const sizes = listOperations(db, {})
      .filter((o) => o.fromPath === p(video))
      .map((o) => o.size);
    expect(sizes).toEqual([13]);
  });

  it("auch ohne Archiv: eine fertige Folge zieht die noch wachsende im selben Release nicht mit", { timeout: 30_000 }, async () => {
    folder({ unpack: undefined });
    await start();
    await pause(300);
    const [done, growing] = [`dl/Dark.S01/${REL}.mkv`, `dl/Dark.S01/${REL.replace("E01", "E02")}.mkv`];
    await fs.mkdir(p("dl/Dark.S01"));
    await fs.writeFile(p(done), "video");
    for (let i = 0; i < 10; i++) {
      await fs.appendFile(p(growing), "a");
      await pause(400);
    }
    expect(await exists(done)).toBe(false);
    expect(await exists(growing)).toBe(true);
  });

  it("ein beschädigtes Archiv, an Ort und Stelle repariert, wird entpackt; die Meldung verschwindet", { timeout: 30_000 }, async () => {
    const rar = p(`dl/${REL}/x.rar`);
    await use({
      list: [{ name: `${REL}.mkv`, size: 5 }],
      before: `grep -q gut "${rar}" || { echo "ERROR: Data Error" >&2; exit 2; }`,
    });
    folder();
    await start();
    await pause(300);
    await archive();
    await expect.poll(() => listInbox(db).length, { timeout: 8000 }).toBe(1);
    await fs.appendFile(rar, "gut");
    await expect.poll(() => exists(TARGET), { timeout: 9000 }).toBe(true);
    expect(listInbox(db)).toHaveLength(0);
  });

  it.each([
    ["gemeldet", {}],
    ["regelmäßig nachgesehen", { poll: true }],
  ])("beim Entpacken gescheitert: erst wieder, wenn das Archiv repariert ist (%s)", { timeout: 30_000 }, async (_, options) => {
    const rar = p(`dl/${REL}/x.rar`);
    await use({
      list: [{ name: `${REL}.mkv`, size: 5 }],
      extract: `grep -q gut "${rar}" && printf video || { printf vi; exit 2; }`,
    });
    folder(options);
    await start();
    await pause(300);
    await archive();
    await expect.poll(() => watched()[0]?.status, { timeout: 8000 }).toBe("failed");
    await start();
    await pause(2500);
    expect(watched()).toHaveLength(1);
    await fs.appendFile(rar, "gut");
    await start();
    await expect.poll(() => exists(TARGET), { timeout: 8000 }).toBe(true);
  });

  it("ein anderes Archiv unter einem alten Namen ist neu, ein Hardlink darauf ändert nichts", { timeout: 30_000 }, async () => {
    folder();
    await start();
    await pause(300);
    await archive("dl/movie.rar");
    await expect.poll(() => exists(TARGET), { timeout: 8000 }).toBe(true);
    await jobs.idle();
    // Cross-seeding: another ctime, the same archive
    await fs.link(p("dl/movie.rar"), p("seed.rar"));
    await start();
    await pause(2500);
    expect(watched()).toHaveLength(1);
    await fs.rm(p("dl/movie.rar"));
    await use({ list: [{ name: `${REL.replace("E01", "E02")}.mkv`, size: 5 }] });
    await start();
    await pause(500);
    await fs.writeFile(p("dl/movie.rar"), Buffer.concat([RAR_MAGIC, Buffer.from("2")]));
    await expect.poll(() => watched().length, { timeout: 8000 }).toBe(2);
    await jobs.idle();
    expect(allItems(db, watched()[0]!.id)[0]).toMatchObject({ state: "done" });
  });

  it("ein früher behandeltes Video gleichen Namens, aber anderer Größe macht ein Archiv nicht „schon entpackt“", {
    timeout: 30_000,
  }, async () => {
    folder();
    await start();
    await pause(300);
    await fs.writeFile(p("dl/movie.mkv"), "ein anderer Film, lange her");
    await expect.poll(() => watched().length, { timeout: 8000 }).toBe(1);
    await jobs.idle();
    await fs.rm(p("dl/movie.mkv"), { force: true });
    await use({ list: [{ name: "movie.mkv", size: 5 }] });
    await start();
    await archive(`dl/${REL}.rar`);
    await expect.poll(() => watched().length, { timeout: 8000 }).toBe(2);
    await jobs.idle();
    expect(allItems(db, watched()[0]!.id)[0]!.state).not.toBe("skipped");
  });

  it("ein leerer Teil ist ein Platzhalter: gewartet wird, bis er gefüllt ist", { timeout: 30_000 }, async () => {
    folder();
    await start();
    await pause(300);
    await archive();
    await fs.writeFile(p(`dl/${REL}/x.r00`), "");
    await pause(3500);
    expect(watched()).toEqual([]);
    await fs.writeFile(p(`dl/${REL}/x.r00`), "b");
    await expect.poll(() => exists(TARGET), { timeout: 8000 }).toBe(true);
  });

  it("wird 7-Zip später installiert, kommen die wartenden Archive ohne Neustart dran", { timeout: 30_000 }, async () => {
    const { command } = await fake7z(p("bin"), { list: [{ name: `${REL}.mkv`, size: 5 }] });
    await fs.rename(command, p("bin/weg"));
    // No minute of waiting until it asks again
    unpacker = new Unpacker([command], { askAgainMs: 0 });
    jobs = service();
    folder();
    await start();
    await pause(300);
    await archive();
    await pause(2500);
    expect(watched()).toEqual([]);
    await fs.rename(p("bin/weg"), command);
    await expect.poll(() => exists(TARGET), { timeout: 6000 }).toBe(true);
  });

  it("nimmt aus einem Release nur die fertigen Archive", { timeout: 20_000 }, async () => {
    folder();
    await start();
    await pause(300);
    await archive("dl/Dark.S01/a.rar");
    await archive("dl/Dark.S01/b.rar");
    await fs.writeFile(p("dl/Dark.S01/b.r01"), "b");
    await expect.poll(() => watched().length, { timeout: 8000 }).toBe(1);
    await jobs.idle();
    expect(allItems(db, watched()[0]!.id).map((i) => i.sourcePath)).toEqual([packedPath(p("dl/Dark.S01/a.rar"), `${REL}.mkv`)]);
  });

  it("alte Archive bleiben liegen, zählen aber unter dem, was schon da ist", { timeout: 15_000 }, async () => {
    await archive();
    const f = createWatchFolder(db, {
      name: "L",
      path: p("dl"),
      options: { unpack: true },
      targets: { series: p("media") },
      stableSeconds: 1,
      createdAt: new Date(Date.now() + 60_000),
    });
    await start();
    await pause(2500);
    expect(watched()).toEqual([]);
    expect(await existingFiles(db, f)).toEqual([p(`dl/${REL}/x.rar`)]);
  });

  it("ohne 7-Zip läuft alles andere weiter", { timeout: 15_000 }, async () => {
    unpacker = new Unpacker([p("bin/gibt-es-nicht")]);
    jobs = service();
    folder();
    await start();
    await pause(300);
    await archive();
    await fs.writeFile(p(`dl/${REL}.mkv`), "loose");
    await expect.poll(() => exists(TARGET), { timeout: 8000 }).toBe(true);
    expect(watched()).toHaveLength(1);
  });
});

describe.skipIf((await new Unpacker().available()) !== "ok")("mit echtem 7-Zip", () => {
  it("ein RAR in Teilen: Video, Untertitel und NFO heißen danach wie die Folge", async () => {
    unpacker = new Unpacker();
    jobs = service();
    await fs.mkdir(p(`dl/${REL}`));
    for (const f of (await fs.readdir(FIXTURES)).filter((f) => f.startsWith("rar5.")))
      await fs.copyFile(path.join(FIXTURES, f), p(`dl/${REL}/${f}`));
    const { id } = await analysed();
    await jobs.executeNow(id);
    const stem = path.basename(TARGET, ".mkv");
    expect((await fs.readdir(path.dirname(p(TARGET)))).sort()).toEqual([`${stem}.de.srt`, `${stem}.mkv`, `${stem}.nfo`]);
    await jobs.undo({ jobId: id });
    expect(await fs.readdir(p("media"))).toEqual([]);
    expect(await fs.readdir(p(`dl/${REL}`))).toHaveLength(4);
  });
});
