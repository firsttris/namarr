import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { msg } from "@namarr/core/i18n";
import {
  allItems,
  createJob,
  type Db,
  getJob,
  insertItems,
  insertOperation,
  lastDoneCheck,
  listLibraryFiles,
  openDatabase,
  operationsSetAside,
  pruneJobs,
  setSettings,
  updateItem,
  updateJob,
  upsertLibraryFile,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isUnsure } from "~/lib/preview-filter";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { archiveDuplicate, LibraryService } from "~/server/library.server";
import { checkTallies, startCheck } from "~/server/library-check.server";
import { listTrash, restoreTrash } from "~/server/trash.server";

let tmp: string;
let db: Db;
let jobs: JobService;
let library: LibraryService;
const provider = new DemoProvider();
const rt = () => ({ db, jobs, provider: () => provider });
const tv = (...p: string[]) => path.join(tmp, "tv", ...p);

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-refresh-")));
  db = openDatabase(":memory:");
  await fs.mkdir(tv());
  setSettings(db, { folders: [{ path: tv(), name: "tv", kind: "series", default: true }] });
  const log = { info: () => {}, warn: () => {}, error: () => {} };
  jobs = new JobService({ db, bus: new EventBus(), provider: () => provider, log, notify: async () => {}, notifyInbox: async () => {} });
  library = new LibraryService({ ...rt(), bus: new EventBus(), log });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

const put = (file: string) => fs.writeFile(tv(file), file);

async function refresh() {
  const job = await startCheck(rt(), tv());
  await jobs.idle();
  await library.syncFromCheckJob(job.id);
  return job.id;
}

describe("Mediathek aktualisieren", () => {
  it("sagt, wie viele Dateien neu und wie viele nicht mehr da sind", async () => {
    await put("Dark.S01E01.German.1080p.WEB.mkv");
    await put("Dark.S01E02.German.1080p.WEB.mkv");
    expect(getJob(db, await refresh())!.config.changes).toEqual({ added: 2, gone: 0, empty: false });
    await fs.rm(tv("Dark.S01E02.German.1080p.WEB.mkv"));
    await put("Dark.S01E03.German.1080p.WEB.mkv");
    expect(getJob(db, await refresh())!.config.changes).toEqual({ added: 1, gone: 1, empty: false });
  });

  it("sagt, dass nichts mehr da ist, wo vorher Dateien waren", async () => {
    await put("Dark.S01E01.German.1080p.WEB.mkv");
    await refresh();
    await fs.rm(tv("Dark.S01E01.German.1080p.WEB.mkv"));
    expect(getJob(db, await refresh())!.config.changes).toMatchObject({ gone: 1, empty: true });
  });

  it("nimmt als Stand den letzten Lauf, der den Ordner gelesen hat, und räumt ihn nicht weg", async () => {
    await put("Dark.S01E01.German.1080p.WEB.mkv");
    const good = await refresh();
    const config = { mode: "media" as const, action: "test" as const, conflictPolicy: "skip" as const, check: tv() };
    const failed = createJob(db, { sourcePaths: [tv()], config });
    updateJob(db, failed.id, { status: "failed" });
    expect(lastDoneCheck(db, tv())?.id).toBe(good);
    pruneJobs(db, new Date());
    expect(lastDoneCheck(db, tv())?.id).toBe(good);
  });

  it("der Link „nicht sicher erkannt“ zeigt in der Werkbank genau die gezählten Dateien", async () => {
    await put("Dark.S01E01.German.1080p.WEB.mkv");
    await put("qqq.unknown.thing.mkv");
    const job = await refresh();
    const items = allItems(db, job);
    expect(checkTallies(rt(), job).unsure).toBe(1);
    expect(items.filter(isUnsure).map((i) => path.basename(i.sourcePath))).toEqual(["qqq.unknown.thing.mkv"]);
  });
});

describe("Mediathek aktualisieren: was gezählt wird", () => {
  const config = () => ({ mode: "media" as const, action: "test" as const, conflictPolicy: "skip" as const, check: tv() });

  it("zählt als „nicht mehr da“ nur, was wirklich fehlt, auch wenn der Lauf eine Datei gar nicht ansah", async () => {
    await put("Dark.S01E01.German.1080p.WEB.mkv");
    await refresh();
    const [title] = library.listOverview();
    await put("notes.txt");
    upsertLibraryFile(db, { titleId: title!.id, path: tv("notes.txt"), size: 1 });
    expect(getJob(db, await refresh())!.config.changes).toMatchObject({ gone: 0 });
  });

  it("nennt eine Datei nicht „nicht mehr da“, die noch da ist und nur nicht sicher erkannt wurde", async () => {
    await put("Dark.S01E01.German.1080p.WEB.mkv");
    await put("qqq.unknown.thing.mkv");
    await refresh();
    const [title] = library.listOverview();
    upsertLibraryFile(db, { titleId: title!.id, path: tv("qqq.unknown.thing.mkv"), size: 1 });
    expect(getJob(db, await refresh())!.config.changes).toMatchObject({ gone: 0 });
  });

  it("nennt nach einem abgebrochenen Lauf nichts als verschwunden, und einen leeren neuen Ordner nicht „leer geworden“", async () => {
    const first = await refresh();
    expect(getJob(db, first)!.config.changes).toEqual({ added: 0, gone: 0, empty: false });
    await put("Dark.S01E01.German.1080p.WEB.mkv");
    await put("Dark.S01E02.German.1080p.WEB.mkv");
    await refresh();
    const job = await startCheck(rt(), tv());
    await jobs.idle();
    // Stopped after the first file was recognized: the second was not looked at
    updateJob(db, job.id, { status: "cancelled" });
    updateItem(db, allItems(db, job.id).find((i) => i.sourcePath.includes("E02"))!.id, { matchJson: null });
    await library.syncFromCheckJob(job.id);
    expect(getJob(db, job.id)!.config.changes).toMatchObject({ gone: 0 });
  });

  it("zählt als falsch benannt nur, was sicher ist und nicht in Zweifel, und als da nicht, was ein anderer Auftrag hat", () => {
    const job = createJob(db, { sourcePaths: [tv()], config: config() });
    const best = { provider: "tmdb", kind: "series", id: "1", title: "Show" };
    const item = (name: string, over: object = {}) => ({
      jobId: job.id,
      sourcePath: tv(name),
      targetPath: tv("Show", name),
      state: "ready" as const,
      matchJson: { best, episodes: [], confidence: 1 } as never,
      ...over,
    });
    insertItems(db, [
      item("wrong.mkv"),
      item("named.mkv", { targetPath: tv("named.mkv") }),
      item("doubted.mkv", { reasons: ['{"key":"jobs_doubt_seasonLong"}'] }),
      item("taken.mkv", { state: "skipped", matchJson: null, reasons: [msg("jobs_reason_takenByOtherJob")] }),
    ]);
    expect(checkTallies(rt(), job.id)).toEqual({ unsure: 0, wrong: 1 });
  });

  it("nimmt den Lauf über einen einzelnen Titel nicht als Stand des Ordners", async () => {
    const whole = await refresh();
    const one = createJob(db, { sourcePaths: [tv()], config: { ...config(), titleCheck: 1 } });
    updateJob(db, one.id, { status: "ready" });
    expect(lastDoneCheck(db, tv())?.id).toBe(whole);
  });

  it("merkt sich beim Beiseitelegen eines Duplikats, was es war: Zurückholen bringt auch den Eintrag zurück", async () => {
    await put("Dark.S01E01.German.720p.WEB.mkv");
    await put("Dark.S01E01.German.1080p.WEB.mkv");
    await refresh();
    const [title] = library.listOverview();
    const small = listLibraryFiles(db).find((f) => f.path.includes("720p"))!;
    await archiveDuplicate({ db, jobs, bus: new EventBus(), log: { info() {} } as never }, title!.id, small.id);
    const [op] = operationsSetAside(db);
    expect(op!.restore).toMatchObject({ title: { title: "Dark" }, file: { season: 1, episode: 1 } });
  });
});

describe("Zurückholen aus dem Papierkorb", () => {
  const target = () => tv("Dark (2017)/Season 01/Dark (2017) - S01E01 - Geheimnisse.mkv");

  /** As a run leaves it that put a new file where an older one was. */
  async function replaced() {
    await fs.mkdir(path.dirname(target()), { recursive: true });
    await fs.writeFile(target(), "new version");
    await fs.writeFile(`${target()}.namarr-bak-1`, "old version");
    const st = await fs.lstat(target());
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "move",
      fromPath: tv("Dark.S01E01.German.1080p.WEB.mkv"),
      toPath: target(),
      size: st.size,
      inode: st.ino,
      mtime: Math.floor(st.mtimeMs),
      backupPath: `${target()}.namarr-bak-1`,
      createdDirs: [],
      executedAt: new Date(),
    });
    const [entry] = await listTrash(db);
    return entry!;
  }

  it("zeigt eine verkleinerte Datei als „Verkleinert“ und holt das Original zurück", async () => {
    // As converting leaves it: the MP4 became an MKV, the original lies aside
    const [mp4, mkv] = [tv("Dark.S01E01.German.1080p.WEB.mp4"), tv("Dark.S01E01.German.1080p.WEB.mkv")];
    await fs.writeFile(mkv, "small");
    await fs.writeFile(`${mp4}.namarr-bak-1`, "the large original");
    const st = await fs.lstat(mkv);
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "convert",
      fromPath: mp4,
      toPath: mkv,
      size: st.size,
      inode: st.ino,
      mtime: Math.floor(st.mtimeMs),
      backupPath: `${mp4}.namarr-bak-1`,
      removed: { audio: 0, subtitles: 0, size: 18 },
      createdDirs: [],
      executedAt: new Date(),
    });
    const [entry] = await listTrash(db);
    expect(entry).toMatchObject({ why: "converted", now: 5, size: 18, removed: { audio: 0, subtitles: 0 }, files: [{ protected: false }] });
    expect(await restoreTrash(rt(), [entry!.files[0]!.operationId])).toMatchObject({ undone: 1, failed: [] });
    expect(await fs.readFile(mp4, "utf8")).toBe("the large original");
    expect(await fs.readdir(tv())).toEqual(["Dark.S01E01.German.1080p.WEB.mp4"]);
  });

  it("holt die ersetzte Datei zurück, wie Rückgängig es tut", async () => {
    const entry = await replaced();
    expect(entry).toMatchObject({ why: "replaced" });
    expect(
      await restoreTrash(
        rt(),
        entry.files.map((f) => f.operationId),
      ),
    ).toMatchObject({ undone: 1, failed: [] });
    expect(await fs.readFile(target(), "utf8")).toBe("old version");
  });

  it("sagt, warum es abgelehnt wird, und lässt alles, wie es ist", async () => {
    const entry = await replaced();
    // Something newer is in the way: the file namarr put there was changed since
    await fs.writeFile(target(), "something else entirely");
    const result = await restoreTrash(
      rt(),
      entry.files.map((f) => f.operationId),
    );
    expect(result.undone).toBe(0);
    expect(result.failed).toHaveLength(1);
    expect(await listTrash(db)).toHaveLength(1);
  });
});
