import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { MediaCandidate, MetadataProvider } from "@namarr/core";
import {
  allItems,
  createWatchFolder,
  type Db,
  getSettings,
  insertOperation,
  lastCheck,
  listJobs,
  listOperations,
  openDatabase,
  setSettings,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listBackups } from "~/server/backups.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { libraryReport, startCheck } from "~/server/library-check.server";
import { WatchService } from "~/server/watch.server";

let tmp: string;
let db: Db;
let jobs: JobService;
let provider: MetadataProvider;
const log = { info: () => {}, error: () => {} };
const rt = () => ({ db, jobs, provider: () => provider });
const tv = (...p: string[]) => path.join(tmp, "tv", ...p);

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-review-")));
  db = openDatabase(":memory:");
  provider = new DemoProvider();
  await fs.mkdir(tv());
  setSettings(db, { folders: [{ path: tv(), name: "tv", kind: "series", default: true }] });
  jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => provider,
    log,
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
async function check(folder = tv()) {
  const job = await startCheck(rt(), folder);
  await jobs.idle();
  return { job, report: (await libraryReport(rt(), job.id))! };
}

describe("Sicherungen: nie die letzte Kopie", () => {
  function replacedBy(action: string, to: string, size: number, inode: number, from = path.join(tmp, "dl", "film.mkv")) {
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: action as "move",
      fromPath: from,
      toPath: to,
      size,
      inode,
      backupPath: `${to}.namarr-bak-123`,
      createdDirs: [],
      executedAt: new Date(Date.now() - 400 * 24 * 3600 * 1000),
    });
    return listOperations(db, { limit: 1 })[0]!.id;
  }

  it("ein toter Symlink ist kein Ersatz: die Sicherung bleibt", async () => {
    // A former version linked instead of moving; the download is deleted since, the link points nowhere.
    const to = tv("film.mkv");
    await put(`${to}.namarr-bak-123`, "die einzige echte Datei");
    await fs.symlink(path.join(tmp, "dl", "film.mkv"), to);
    const st = await fs.lstat(to);
    replacedBy("symlink", to, st.size, st.ino);
    await jobs.deleteBackups({ olderThanDays: 30 });
    expect(await isThere(`${to}.namarr-bak-123`)).toBe(true);
  });

  it("eine leere Datei am Platz des Ersatzes ist kein Ersatz", async () => {
    const to = await put(tv("film.mkv"), "");
    await put(`${to}.namarr-bak-123`, "die einzige echte Datei");
    replacedBy("move", to, 5000, 1);
    await jobs.deleteBackups({ olderThanDays: 30 });
    expect(await isThere(`${to}.namarr-bak-123`)).toBe(true);
  });

  it("ein Ordner am Platz des Ersatzes ist kein Ersatz", async () => {
    const to = tv("film.mkv");
    await fs.mkdir(to);
    await put(`${to}.namarr-bak-123`, "die einzige echte Datei");
    replacedBy("move", to, 5000, 1);
    expect((await listBackups(db))[0]).toMatchObject({ replaced: false });
  });
});

it("„Alle löschen“ löscht nur, was beim Klick schon da war, nicht die Sicherungen eines laufenden Jobs", async () => {
  const dl = path.join(tmp, "dl");
  setSettings(db, {
    folders: [
      { path: tv(), name: "tv", kind: "series", default: true },
      { path: dl, name: "dl", kind: "folder" },
    ],
  });
  await put(tv("Dark (2017)/Season 01/Dark (2017) - S01E01 - Geheimnisse.mkv"), "alt");
  await put(path.join(dl, "Dark.S01E01.German.1080p.WEB.mkv"), "neu und größer");
  // Reading the files takes a moment, as with ffprobe: the replacement happens after the click
  jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => provider,
    log,
    notify: async () => {},
    probe: () => new Promise((r) => setTimeout(r, 50, undefined)),
  });
  const job = await jobs.create({
    paths: [dl],
    config: { mode: "media", action: "test", conflictPolicy: "skip", targets: { series: tv() } },
  });
  await jobs.idle();
  // The file queue is busy (a large copy); then comes the click, then the replacement finishes
  const run = jobs.executeNow(job.id, { action: "move", conflictPolicy: "keep-better" });
  await new Promise((r) => setTimeout(r, 0));
  expect(await listBackups(db)).toHaveLength(0);
  const removed = jobs.deleteBackups({ olderThanDays: 0 });
  await run;
  expect((await removed).deleted).toBe(0);
  expect(await listBackups(db)).toHaveLength(1);
});

describe("Mediathek prüfen", () => {
  it("ein Mediathek-Ordner, der ein Symlink ist, zeigt seine letzte Prüfung", async () => {
    await put(tv("Dark.S01E01.German.1080p.WEB.mkv"));
    const link = path.join(tmp, "serien");
    await fs.symlink(tv(), link);
    setSettings(db, { folders: [{ path: link, name: "serien", kind: "series", default: true }] });
    const { job } = await check(link);
    // Exactly what getLibrary asks for its folder list
    expect(lastCheck(db, getSettings(db).folders[0]!.path)?.id).toBe(job.id);
  });

  it("eine in der Werkbank abgewählte Datei ist noch da: sie fehlt nicht", async () => {
    for (const n of [1, 2, 3, 4, 5, 6]) await put(tv(`Dark.S01E0${n}.German.1080p.WEB.mkv`));
    const { job, report } = await check();
    expect(report.missing.total).toBe(0);
    const two = allItems(db, job.id).find((i) => i.sourcePath.includes("E02"))!;
    await jobs.updateItem(two.id, { excluded: true });
    expect((await libraryReport(rt(), job.id))!.missing.shown).toEqual([]);
  });

  it("nach dem Umbenennen einer Datei fehlen die schon richtig benannten Folgen nicht", async () => {
    const titles = ["Geheimnisse", "Lügen", "Vergangenheit und Gegenwart", "Doppelleben", "Wahrheiten"];
    for (const [i, t] of titles.entries()) await put(tv(`Dark (2017)/Season 01/Dark (2017) - S01E0${i + 1} - ${t}.mkv`));
    await put(tv("Dark (2017)/Season 01/Dark.S01E06.German.1080p.WEB.mkv"));
    const { job, report } = await check();
    expect(report).toMatchObject({ files: 6, wrong: { total: 1 }, missing: { total: 0 } });
    await jobs.executeNow(job.id, { action: "move" });
    expect(await libraryReport(rt(), job.id)).toMatchObject({ files: 6, wrong: { total: 0 }, missing: { shown: [], total: 0 } });
  });

  it("nach einem Wechsel der Quelle werden die alten Nummern nicht bei der neuen nachgeschlagen", async () => {
    for (const n of [1, 2, 3, 4, 5, 6]) await put(tv(`Dark.S01E0${n}.German.1080p.WEB.mkv`));
    const { job } = await check();
    const tmdb = provider;
    const tvdb = {
      name: "tvdb",
      // 70523 is another series there
      episodes: async () => Array.from({ length: 200 }, (_, i) => ({ season: 1, episode: i + 1, airDate: "2001-01-01" })),
    } as unknown as MetadataProvider;
    const after = { db, provider: (c?: { series?: string }) => (c?.series === "tmdb" ? tmdb : tvdb) };
    setSettings(db, { seriesProvider: "tvdb" });
    expect((await libraryReport(after, job.id))!.missing.shown).toEqual([]);
  });

  it("AniDB: Folge 1 von Staffel 1 und Folge 1 von Staffel 2 sind nicht doppelt", async () => {
    const best: MediaCandidate = { provider: "anidb", id: "1", kind: "series", title: "Show", year: 2010, seasonsAsEntries: true };
    provider = {
      name: "anidb",
      searchMovie: async () => [],
      searchSeries: async () => [best],
      details: async () => best,
      findById: async () => best,
      episodes: async () => [1, 2].map((n) => ({ season: 1, episode: n, title: `E${n}`, airDate: "2010-01-01" })),
    };
    await put(tv("Show (2010) [anidb-1]/Season 01/Show (2010) - S01E01.mkv"));
    await put(tv("Show (2010) [anidb-1]/Season 02/Show (2010) - S02E01.mkv"));
    const { report } = await check();
    expect(report.duplicates.shown).toEqual([]);
  });

  it("Trailer und Extras eines Films sind keine Kopien des Films", async () => {
    setSettings(db, { folders: [{ path: tv(), name: "filme", kind: "movies", default: true }] });
    await put(tv("Dune (2021)/Dune (2021).mkv"));
    await put(tv("Dune (2021)/Dune (2021)-trailer.mkv"));
    expect((await check()).report.duplicates.shown).toEqual([]);
  });

  it("zwei Schnittfassungen sind keine Kopien", async () => {
    setSettings(db, { folders: [{ path: tv(), name: "filme", kind: "movies", default: true }] });
    await put(tv("Dune (2021)/Dune (2021) {edition-Director's Cut}.mkv"));
    await put(tv("Dune (2021)/Dune (2021) {edition-IMAX}.mkv"));
    await put(tv("Dune (2021)/Dune (2021) {edition-Fan Edit}.mkv"));
    await put(tv("Dune (2021)/Dune (2021).mkv"));
    expect((await check()).report.duplicates.shown).toEqual([]);
  });

  it("CD1 und CD2 sowie pt1 und pt2 sind keine Kopien", async () => {
    setSettings(db, { folders: [{ path: tv(), name: "filme", kind: "movies", default: true }] });
    for (const s of ["cd1", "cd2"]) await put(tv(`Das Boot (1981)/Das Boot (1981) - ${s}.mkv`));
    for (const s of ["pt1", "pt2"]) await put(tv(`Dune (2021)/Dune (2021)-${s}.mkv`));
    expect((await check()).report.duplicates.shown).toEqual([]);
  });

  it("eine Doppelfolge zählt für beide Folgen und nicht als doppelt", async () => {
    await put(tv("Dark (2017)/Season 01/Dark (2017) - S01E01E02.mkv"));
    await put(tv("Dark (2017)/Season 01/Dark (2017) - S01E03-E04.mkv"));
    const { report } = await check();
    expect(report.duplicates.shown).toEqual([]);
    expect(report.missing.shown).toMatchObject([{ seasons: [{ episodes: [5, 6] }] }]);
  });

  /** Files the watch folder `_neu` in the library takes, with or without a check just before. */
  async function taken(checkFirst: boolean) {
    const inbox = tv("_neu");
    await fs.mkdir(inbox);
    const folder = createWatchFolder(db, { name: "neu", path: inbox, options: {}, targets: {}, stableSeconds: 0 });
    // A new download is there, the check runs before the watch folder takes it
    await put(path.join(inbox, "Dark.S01E02.German.1080p.WEB", "Dark.S01E02.German.1080p.WEB.mkv"));
    if (checkFirst) await check();
    const watch = new WatchService({ db, bus: new EventBus(), jobs, log }, 5);
    await watch.catchUp(folder);
    await new Promise((r) => setTimeout(r, 200));
    await jobs.idle();
    await watch.stop();
    const items = listJobs(db, 10)
      .filter((j) => j.kind === "watch")
      .flatMap((j) => allItems(db, j.id));
    return items.length;
  }

  it("Gegenprobe: ohne Prüfung nimmt der überwachte Ordner die neue Datei", async () => {
    expect(await taken(false)).toBe(1);
  });

  it("eine Prüfung nimmt einem überwachten Ordner in der Mediathek keine neue Datei weg", async () => {
    expect(await taken(true)).toBe(1);
  });

  it("eine abgebrochene Prüfung ist kein Ergebnis", async () => {
    await put(tv("Dark.S01E01.German.1080p.WEB.mkv"));
    const job = await startCheck(rt(), tv());
    jobs.cancel(job.id);
    await jobs.idle();
    expect(await libraryReport(rt(), job.id)).toBeNull();
  });
});
