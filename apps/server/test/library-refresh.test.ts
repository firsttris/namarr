import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  allItems,
  createJob,
  type Db,
  getJob,
  insertOperation,
  lastDoneCheck,
  openDatabase,
  pruneJobs,
  setSettings,
  updateJob,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { filterItems } from "~/lib/preview-filter";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { LibraryService } from "~/server/library.server";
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
    expect(filterItems(items, "", "unsure").map((i) => path.basename(i.sourcePath))).toEqual(["qqq.unknown.thing.mkv"]);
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
