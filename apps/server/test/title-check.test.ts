import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  type Db,
  lastCheck,
  listJobs,
  listLibraryEpisodes,
  listLibraryFiles,
  listLibraryTitles,
  openDatabase,
  pruneJobs,
  setSettings,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { episodeOutcomeText } from "~/lib/title-outcome";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { LibraryService } from "~/server/library.server";
import { libraryReport, startCheck } from "~/server/library-check.server";
import { TitleChecks } from "~/server/title-check.server";

let tmp: string;
let db: Db;
let jobs: JobService;
let library: LibraryService;
let checks: TitleChecks;
let provider: DemoProvider;
const rt = () => ({ db, jobs, provider: () => provider });
const tv = (...p: string[]) => path.join(tmp, "tv", ...p);
const films = (...p: string[]) => path.join(tmp, "films", ...p);
const log = { info() {}, warn() {}, error() {} };

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-title-")));
  db = openDatabase(":memory:");
  provider = new DemoProvider();
  await fs.mkdir(tv());
  await fs.mkdir(films());
  setSettings(db, {
    folders: [
      { path: tv(), name: "tv", kind: "series", default: true },
      { path: films(), name: "films", kind: "movies", default: true },
    ],
  });
  const bus = new EventBus();
  jobs = new JobService({ db, bus, provider: () => provider, log, notify: async () => {}, notifyInbox: async () => {} });
  library = new LibraryService({ ...rt(), bus, log });
  checks = new TitleChecks({ db, bus, jobs, log, refreshSeries: (id) => library.refreshSeries(id), pollMs: 5 });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

/** Every file gets a size of its own, as videos have: a renamed one is told by it. */
let size = 100;
async function put(file: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, "x".repeat(size++));
  return file;
}

async function fullCheck(folder: string) {
  const job = await startCheck(rt(), folder);
  await jobs.idle();
  await library.syncFromCheckJob(job.id);
  return job;
}

const titleNamed = (name: string) => listLibraryTitles(db).find((t) => t.title === name)!;
const filesOf = (name: string) =>
  listLibraryFiles(db, titleNamed(name).id)
    .map((f) => path.relative(tmp, f.path))
    .sort();

async function outcomeOf(name: string) {
  const id = titleNamed(name).id;
  await checks.start(id);
  await checks.idle();
  const state = checks.state(id);
  if (state.status !== "done") throw new Error(JSON.stringify(state));
  return state.outcome;
}

const dark = (name: string) => tv("Dark (2017)", "Season 01", name);

describe("Dateien eines Titels neu einlesen", () => {
  it("findet neue, umbenannte und gelöschte Dateien, auch in einem neuen Staffelordner, und verschiebt nichts", async () => {
    await put(dark("Dark.S01E01.mkv"));
    await put(dark("Dark.S01E02.mkv"));
    await put(dark("Dark.S01E03.mkv"));
    await fullCheck(tv());
    await fs.rename(dark("Dark.S01E01.mkv"), dark("Dark.S01E01.German.1080p.mkv"));
    await fs.rm(dark("Dark.S01E02.mkv"));
    await put(tv("Dark (2017)", "Season 01", "Dark.S01E04.mkv"));
    const before = (await fs.readdir(tv(), { recursive: true })).sort();
    expect(await outcomeOf("Dark")).toMatchObject({ added: 1, renamed: 1, removed: 1, unreachable: 0 });
    expect(filesOf("Dark")).toEqual(
      ["Dark.S01E01.German.1080p.mkv", "Dark.S01E03.mkv", "Dark.S01E04.mkv"].map((n) => `tv/Dark (2017)/Season 01/${n}`),
    );
    expect((await fs.readdir(tv(), { recursive: true })).sort()).toEqual(before);
    expect(await outcomeOf("Dark")).toMatchObject({ added: 0, renamed: 0, removed: 0 });
  });

  it("nach einem nur anders geschriebenen Namen (SMB, macOS) bleibt es ein Eintrag", async () => {
    await put(dark("Dark.S01E01.mkv"));
    await fullCheck(tv());
    // As such a drive shows it: the old name still answers, and it is the same file
    await fs.link(dark("Dark.S01E01.mkv"), dark("dark.S01E01.mkv"));
    expect(await outcomeOf("Dark")).toMatchObject({ added: 0, renamed: 1 });
    expect(filesOf("Dark")).toEqual(["tv/Dark (2017)/Season 01/dark.S01E01.mkv"]);
  });

  it("entfernt nie Dateien anderer Titel oder aus dem Rest des Ordners", async () => {
    await put(dark("Dark.S01E01.mkv"));
    await put(dark("Dark.S01E02.mkv"));
    const other = await put(tv("Severance", "Severance.S01E01.mkv"));
    const filed = await put(dark("Severance.S01E02.mkv"));
    await fullCheck(tv());
    await fs.rm(other);
    await fs.rm(filed);
    await put(dark("Dark.S01E03.mkv"));
    await fs.rm(dark("Dark.S01E02.mkv"));
    expect(await outcomeOf("Dark")).toMatchObject({ removed: 1 });
    expect(filesOf("Severance")).toHaveLength(2);
  });

  it("bei Filmen direkt im Bibliotheksordner zählen nur die Dateien dieses Films", async () => {
    await put(films("The.Matrix.1999.mkv"));
    const boot = await put(films("Das.Boot.1981.mkv"));
    await fullCheck(films());
    await fs.rename(films("The.Matrix.1999.mkv"), films("The Matrix (1999).mkv"));
    await put(films("Dune.2021.mkv"));
    await fs.rm(boot);
    expect(await outcomeOf("The Matrix")).toMatchObject({ added: 0, renamed: 1, removed: 0, elsewhere: 0 });
    expect(
      listLibraryFiles(db)
        .map((f) => path.basename(f.path))
        .sort(),
    ).toEqual(["Das.Boot.1981.mkv", "The Matrix (1999).mkv"]);
  });

  it("findet die Dateien wieder, wenn der Ordner des Titels umbenannt wurde", async () => {
    await put(dark("Dark.S01E01.mkv"));
    await fullCheck(tv());
    const [row] = listLibraryFiles(db);
    await fs.rename(tv("Dark (2017)"), tv("Dark"));
    expect(await outcomeOf("Dark")).toMatchObject({ renamed: 1, removed: 0, added: 0 });
    expect(listLibraryFiles(db)).toMatchObject([{ id: row!.id, path: tv("Dark", "Season 01", "Dark.S01E01.mkv") }]);
  });

  it("nimmt Dateien aus mehreren Bibliotheksordnern und lässt einen leeren (Laufwerk weg) in Ruhe", async () => {
    await fs.mkdir(tv("..", "tv2"));
    const second = path.join(tmp, "tv2");
    setSettings(db, {
      folders: [
        { path: tv(), name: "tv", kind: "series", default: true },
        { path: second, name: "tv2", kind: "series" },
      ],
    });
    await put(dark("Dark.S01E01.mkv"));
    await put(path.join(second, "Dark", "Dark.S01E05.mkv"));
    await fullCheck(tv());
    await fullCheck(second);
    expect(filesOf("Dark")).toHaveLength(2);
    await put(dark("Dark.S01E02.mkv"));
    // Not mounted: the folder is there and empty
    await fs.rm(path.join(second, "Dark"), { recursive: true });
    expect(await outcomeOf("Dark")).toMatchObject({ added: 1, removed: 0, unreachable: 1 });
    expect(filesOf("Dark")).toHaveLength(3);
  });

  it("entfernt nichts, wenn der Ordner nicht gelesen werden kann", async () => {
    await put(dark("Dark.S01E01.mkv"));
    await fullCheck(tv());
    await fs.rm(tv("Dark (2017)"), { recursive: true });
    // A link to itself: every look below it fails with ELOOP
    await fs.symlink("Dark (2017)", tv("Dark (2017)"));
    await put(tv("other.txt"));
    expect(await outcomeOf("Dark")).toMatchObject({ removed: 0, unreachable: 1 });
    expect(filesOf("Dark")).toHaveLength(1);
  });

  it("eine falsch abgelegte Datei geht wie bei der Prüfung an ihren Titel, nicht an diesen", async () => {
    await put(dark("Dark.S01E01.mkv"));
    await put(dark("Dark.S01E02.mkv"));
    await fullCheck(tv());
    await put(dark("Severance.S01E01.mkv"));
    expect(await outcomeOf("Dark")).toMatchObject({ added: 0, elsewhere: 1 });
    expect(filesOf("Dark")).toHaveLength(2);
    expect(filesOf("Severance")).toEqual(["tv/Dark (2017)/Season 01/Severance.S01E01.mkv"]);
  });

  it("was der Nutzer entschieden hat, bleibt: Zuordnung von Hand, ignorierte Folgen, auch über eine Umbenennung", async () => {
    await put(dark("Dark.S01E01.mkv"));
    await put(dark("Dark.S01E02.mkv"));
    await fullCheck(tv());
    // Assigned by hand: the names still say Dark
    const id = titleNamed("Dark").id;
    db.$client.query("update library_titles set external_id = 'by-hand', title = 'Von Hand' where id = ?").run(id);
    library.setEpisodeIgnored(id, 1, 3, true);
    await fs.rename(dark("Dark.S01E02.mkv"), dark("Dark.S01E02.1080p.mkv"));
    expect(await outcomeOf("Von Hand")).toMatchObject({ renamed: 1, added: 0, removed: 0, elsewhere: 0 });
    expect(listLibraryTitles(db)).toHaveLength(1);
    expect(filesOf("Von Hand")).toHaveLength(2);
    expect(listLibraryEpisodes(db, id).filter((e) => e.ignored)).toHaveLength(1);
  });

  it("entfernt nichts, wenn die Quelle zu einer der neuen Dateien nicht antwortet", async () => {
    await put(dark("Dark.S01E01.mkv"));
    await put(dark("Dark.S01E02.mkv"));
    await fullCheck(tv());
    await fs.rm(dark("Dark.S01E02.mkv"));
    await put(dark("Dark.S01E03.mkv"));
    await put(dark("Severance.S01E01.mkv"));
    const search = provider.searchSeries.bind(provider);
    provider.searchSeries = async (query: string) => (/severance/i.test(query) ? Promise.reject(new Error("fetch failed")) : search(query));
    expect(await outcomeOf("Dark")).toMatchObject({ added: 1, removed: 0, noSource: true });
    expect(filesOf("Dark")).toHaveLength(3);
  });

  it("zählt nicht als Prüfung des Ordners, weder für den Stand noch für den automatischen Scan", async () => {
    await put(dark("Dark.S01E01.mkv"));
    const full = await fullCheck(tv());
    await put(dark("Dark.S01E02.mkv"));
    await outcomeOf("Dark");
    const own = listJobs(db, 10).find((j) => j.config.titleCheck !== undefined)!;
    expect(lastCheck(db, tv())!.id).toBe(full.id);
    expect(await libraryReport(rt(), own.id)).toBeNull();
    // Would prune everything else in the folder
    await put(tv("Severance", "Severance.S01E01.mkv"));
    await fullCheck(tv());
    await library.syncFromCheckJob(own.id);
    expect(listLibraryTitles(db)).toHaveLength(2);
    // Synced as a folder check, its first file would pass for the library folder
    expect(titleNamed("Dark").rootFolder).toBe(tv());
    pruneJobs(db, new Date());
    expect(
      listJobs(db, 10)
        .map((j) => j.config.titleCheck !== undefined)
        .sort(),
    ).toEqual([false, true]);
  });

  it("ein zweiter Klick startet nichts, und neben der Prüfung des Ordners läuft keine eigene", async () => {
    await put(dark("Dark.S01E01.mkv"));
    await fullCheck(tv());
    await put(dark("Dark.S01E02.mkv"));
    const id = titleNamed("Dark").id;
    const [a, b] = await Promise.all([checks.start(id), checks.start(id)]);
    expect([a.status, b.status]).toEqual(["running", "running"]);
    await checks.idle();
    expect(listJobs(db, 10).filter((j) => j.config.titleCheck !== undefined)).toHaveLength(1);
    expect(filesOf("Dark")).toHaveLength(2);
    const full = await startCheck(rt(), tv());
    expect((await checks.start(id)).status).toBe("folderBusy");
    await jobs.idle();
    await library.syncFromCheckJob(full.id);
    expect(filesOf("Dark")).toHaveLength(2);
  });
});

describe("Folgenliste neu laden", () => {
  it("sagt, was sich geändert hat, und sonst, dass sich nichts geändert hat", async () => {
    await put(dark("Dark.S01E01.mkv"));
    await fullCheck(tv());
    const id = titleNamed("Dark").id;
    expect(await library.refreshSeries(id)).toEqual({ added: 0, removed: 0, titled: 0, dated: 0 });
    db.$client.query("delete from library_episodes where season = 1 and episode in (2, 3)").run();
    db.$client.query("update library_episodes set title = 'Alt' where season = 1 and episode = 1").run();
    const changes = (await library.refreshSeries(id))!;
    expect(changes).toEqual({ added: 2, removed: 0, titled: 1, dated: 0 });
    expect(episodeOutcomeText(changes)).toBe("2 new episodes, 1 title changed");
    expect(episodeOutcomeText({ added: 0, removed: 0, titled: 0, dated: 0 })).toBe("No changes");
  });
});
