import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type Db, insertOperation, listJobs, listLibraryFiles, listOperations, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isSpare } from "~/lib/library-copies";
import { ranges } from "~/routes/library";
import { deleteBackups, listBackups } from "~/server/backups.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { LibraryService } from "~/server/library.server";
import { libraryReport, missingEpisodes, startCheck } from "~/server/library-check.server";

let tmp: string;
let db: Db;
let jobs: JobService;
let provider: DemoProvider;
const rt = () => ({ db, jobs, provider: () => provider });
const tv = (...p: string[]) => path.join(tmp, "tv", ...p);

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-check-")));
  db = openDatabase(":memory:");
  provider = new DemoProvider();
  await fs.mkdir(tv());
  setSettings(db, { folders: [{ path: tv(), name: "tv", kind: "series", default: true }] });
  jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => provider,
    log: { info: () => {}, error: () => {} },
    notify: async () => {},
    notifyInbox: async () => {},
  });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

async function put(file: string, content = file) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  return file;
}
const isThere = (p: string) =>
  fs.lstat(p).then(
    () => true,
    () => false,
  );

describe("Mediathek prüfen", () => {
  const right = () => tv("Dark (2017)/Season 01/Dark (2017) - S01E01 - Geheimnisse.mkv");

  async function check() {
    const job = await startCheck(rt(), tv());
    await jobs.idle();
    return (await libraryReport(rt(), job.id))!;
  }

  it("meldet falsche Namen, doppelte und fehlende Folgen und verschiebt nichts", async () => {
    await put(right());
    await put(tv("Dark (2017)/Season 01/Dark.S01E02.German.1080p.WEB.mkv"));
    await put(tv("Dark (2017)/Season 01/Dark.S01E04.German.720p.WEB.mkv"));
    await put(tv("Dark (2017)/Season 01/Dark.S01E04.German.1080p.WEB.mkv"));
    const before = (await fs.readdir(tv(), { recursive: true })).sort();
    const report = await check();
    expect(report.files).toBe(4);
    expect(report.wrong.shown.map((w) => path.basename(w.from))).not.toContain(path.basename(right()));
    expect(report.wrong.shown.map((w) => path.basename(w.from))).toContain("Dark.S01E02.German.1080p.WEB.mkv");
    expect(report.duplicates.shown).toMatchObject([{ title: "Dark", episode: "S01E04", files: [{}, {}] }]);
    expect(report.missing.shown).toMatchObject([{ title: "Dark", seasons: [{ season: 1, episodes: [3, 5, 6], whole: false }] }]);
    expect((await fs.readdir(tv(), { recursive: true })).sort()).toEqual(before);
  });

  it("eine Datei mit den Folgen 1 und 3 zählt nicht als Folge 2: deren einzige Datei ist nicht übrig", async () => {
    await put(tv("Dark (2017)/Season 01/Dark.S01E01E03.German.1080p.WEB.mkv"));
    const job = await startCheck(rt(), tv());
    await jobs.idle();
    const library = new LibraryService({ ...rt(), bus: new EventBus(), log: { info() {}, warn() {}, error() {} } });
    await library.syncFromCheckJob(job.id);
    const [title] = library.listOverview();
    const status = () =>
      library
        .getTitleDetail(title!.id)!
        .seasons[0]!.episodes.slice(0, 3)
        .map((e) => e.status);
    expect(listLibraryFiles(db)).toMatchObject([{ episode: 1, episodeEnd: 3, episodes: ["1x1", "1x3"] }]);
    expect(status()).toEqual(["have", "missing", "have"]);
  });

  it("eine Doppelfolge über die Staffelgrenze zählt zu beiden Staffeln und macht keine andere Datei übrig", async () => {
    const library = new LibraryService({ ...rt(), bus: new EventBus(), log: { info() {}, warn() {}, error() {} } });
    const spare = async () => {
      const job = await startCheck(rt(), tv());
      await jobs.idle();
      await library.syncFromCheckJob(job.id);
      const files = listLibraryFiles(db);
      return files.filter((f) => isSpare(f, files)).map((f) => path.basename(f.path));
    };
    const both = "[Grp] Severance - 9-10.mkv";
    await put(tv("Severance", both));
    await put(tv("Severance/Severance.S01E01.mkv"));
    await put(tv("Severance/Severance.S01E09.mkv"));
    expect(await spare()).toEqual(["Severance.S01E09.mkv"]);
    const [title] = library.listOverview();
    const second = library.getTitleDetail(title!.id)!.seasons.find((s) => s.season === 2)!;
    expect(second.episodes[0]!.files.map((f) => path.basename(f.path))).toEqual([both]);
    await put(tv("Severance/Severance.S02E01.mkv"));
    expect((await spare()).sort()).toEqual([both, "Severance.S01E09.mkv", "Severance.S02E01.mkv"].sort());
  });

  it("die Hälften einer Folge heißen richtig und sind keine doppelten Dateien", async () => {
    for (const n of [1, 2]) await put(tv(`Dark (2017)/Season 01/Dark (2017) - S01E01 - Geheimnisse - part${n}.mkv`));
    const report = await check();
    expect(report.wrong.shown).toEqual([]);
    expect(report.duplicates.shown).toEqual([]);
  });

  it("nach dem Umbenennen stimmt das Ergebnis, ohne neu zu prüfen", async () => {
    await put(tv("Dark.S01E02.German.1080p.WEB.mkv"));
    const job = await startCheck(rt(), tv());
    await jobs.idle();
    await jobs.executeNow(job.id, { action: "move" });
    const report = (await libraryReport(rt(), job.id))!;
    expect(report.wrong.total).toBe(0);
    expect(await isThere(tv("Dark (2017)/Season 01/Dark (2017) - S01E02 - Lügen.mkv"))).toBe(true);
  });

  it("eine Quelle ohne Antwort meldet keine fehlenden Folgen", async () => {
    await put(right());
    const job = await startCheck(rt(), tv());
    await jobs.idle();
    provider.episodes = async () => Promise.reject(new Error("fetch failed"));
    expect(await libraryReport(rt(), job.id)).toMatchObject({ missing: { total: 0 }, unanswered: ["Dark"] });
  });

  it("nur eine Prüfung zur gleichen Zeit, und nur in erlaubten Ordnern", async () => {
    await put(right());
    const [a, b] = [await startCheck(rt(), tv()), await startCheck(rt(), tv())];
    expect(a.id).toBe(b.id);
    await jobs.idle();
    await expect(startCheck(rt(), tmp)).rejects.toThrow();
    expect(listJobs(db, 10)).toHaveLength(1);
  });

  it("noch nicht gesendete Folgen und Specials fehlen nicht", () => {
    const e = (season: number, episode: number, airDate?: string) => ({ season, episode, airDate });
    const all = [
      e(0, 1, "2020-01-01"),
      e(1, 1, "2020-01-01"),
      e(1, 2, "2020-01-08"),
      e(2, 1, "2021-01-01"),
      e(2, 2, "2031-01-01"),
      e(3, 1),
    ];
    expect(missingEpisodes(all, [e(1, 1)], new Date("2026-01-01"))).toEqual([
      { season: 1, episodes: [2], whole: false },
      { season: 2, episodes: [1], whole: true },
    ]);
    // AniDB: every season is an entry of its own and counts from 1
    expect(missingEpisodes([e(1, 1), e(1, 2)], [e(2, 1)], new Date(), true)).toEqual([{ season: 1, episodes: [2], whole: false }]);
  });

  it("fasst Folgen zu Bereichen zusammen", () => {
    expect(ranges([1, 2, 3, 5, 7, 8])).toBe("1–3, 5, 7–8");
  });
});

describe("Sicherungen", () => {
  const DAY = 24 * 3600 * 1000;
  async function replaced(name: string, age = 0) {
    const to = await put(tv(`${name}.mkv`), "neu");
    const backup = await put(`${to}.namarr-bak-123`, "alt!");
    const st = await fs.lstat(to);
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "move",
      fromPath: path.join(tmp, `${name}.mkv`),
      toPath: to,
      size: st.size,
      inode: st.ino,
      backupPath: backup,
      createdDirs: [],
      executedAt: new Date(Date.now() - age * DAY),
    });
    return { to, backup, id: listOperations(db, { limit: 1 })[0]!.id };
  }

  it("löscht nur, was älter ist als die Frist; Rückgängig holt danach noch die neue Datei zurück", async () => {
    const old = await replaced("alt", 40);
    const fresh = await replaced("frisch", 5);
    expect(await jobs.deleteBackups({ olderThanDays: 30 })).toEqual({ deleted: 1, bytes: 4, kept: 0 });
    expect([await isThere(old.backup), await isThere(fresh.backup)]).toEqual([false, true]);
    expect(await jobs.undo({ operationIds: [old.id] })).toEqual({ undone: 1, failed: [] });
    expect(await fs.readFile(path.join(tmp, "alt.mkv"), "utf8")).toBe("neu");
  });

  it("behält eine Sicherung, deren Ersatz weg ist: es könnte die letzte Kopie sein", async () => {
    const a = await replaced("a");
    await fs.unlink(a.to);
    expect(await deleteBackups(db, { operationIds: [a.id] })).toMatchObject({ deleted: 0, kept: 1 });
    expect(await isThere(a.backup)).toBe(true);
  });

  it("findet den Ersatz auch nach einem späteren Umbenennen", async () => {
    const a = await replaced("a");
    await fs.rename(a.to, tv("b.mkv"));
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "move",
      fromPath: a.to,
      toPath: tv("b.mkv"),
      size: 3,
      inode: 1,
      createdDirs: [],
    });
    expect((await listBackups(db))[0]).toMatchObject({ replaced: true });
  });

  it("rührt nichts an, was keine Sicherung ist oder nicht mehr in den Ordnern von namarr liegt", async () => {
    const a = await replaced("a");
    db.$client.query("update operations set backup_path = ?").run(a.to);
    expect(await deleteBackups(db, { olderThanDays: 0 })).toMatchObject({ deleted: 0 });
    db.$client.query("update operations set backup_path = ?").run(a.backup);
    setSettings(db, { folders: [] });
    expect(await deleteBackups(db, { olderThanDays: 0 })).toMatchObject({ deleted: 0 });
    expect([await isThere(a.to), await isThere(a.backup)]).toEqual([true, true]);
  });

  it("ein Aufruf ohne Auswahl löscht nichts", async () => {
    const a = await replaced("a");
    await deleteBackups(db, {});
    expect(await isThere(a.backup)).toBe(true);
  });
});
