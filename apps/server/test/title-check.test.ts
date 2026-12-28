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
import { DemoProvider, MemoryCache, TmdbProvider } from "@namarr/providers";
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

describe("Dateien neu einlesen: was dazwischenkommen kann", () => {
  it("behält eine Datei, die während des Einlesens wieder da ist (Rückgängig, Laufwerk kurz weg)", async () => {
    const first = await put(dark("Dark.S01E01.mkv"));
    await put(dark("Dark.S01E02.mkv"));
    await fullCheck(tv());
    await fs.rename(first, path.join(tmp, "away.mkv"));
    await put(dark("Severance.S01E01.mkv"));
    const search = provider.searchSeries.bind(provider);
    // The source takes its time, and meanwhile the file comes back
    provider.searchSeries = async (query: string) => {
      if (await fs.stat(path.join(tmp, "away.mkv")).catch(() => undefined)) await fs.rename(path.join(tmp, "away.mkv"), first);
      return search(query);
    };
    expect(await outcomeOf("Dark")).toMatchObject({ removed: 0 });
    expect(filesOf("Dark")).toHaveLength(2);
  });

  it("behält eine Datei, die ein Verweis auf ein Laufwerk ist, das gerade weg ist", async () => {
    // As a rename job with the action "symlink" leaves them
    const [a, b, disk] = [await put(dark("Dark.S01E01.mkv")), await put(dark("Dark.S01E02.mkv")), path.join(tmp, "disk")];
    await fullCheck(tv());
    await fs.mkdir(disk);
    for (const f of [a, b]) {
      await fs.rename(f, path.join(disk, path.basename(f)));
      await fs.symlink(path.join(disk, path.basename(f)), f);
    }
    expect(await outcomeOf("Dark")).toMatchObject({ removed: 0, unreachable: 0 });
    // Not mounted: the links are still there
    await fs.rename(disk, `${disk}.away`);
    expect(await outcomeOf("Dark")).toMatchObject({ removed: 0, unreachable: 2 });
    expect(listLibraryFiles(db)).toHaveLength(2);
  });

  it("wirft keinen Titel weg, dessen Datei nur einen Namen bekam, der nichts sagt", async () => {
    const file = await put(films("The Matrix (1999)", "The.Matrix.1999.mkv"));
    await put(films("Das Boot (1981)", "Das.Boot.1981.mkv"));
    await fullCheck(films());
    const id = titleNamed("The Matrix").id;
    await fs.rename(path.dirname(file), films("zzqx"));
    await fs.rename(films("zzqx", "The.Matrix.1999.mkv"), films("zzqx", "zzqx.mkv"));
    await outcomeOf("The Matrix");
    expect(listLibraryTitles(db).map((t) => t.id)).toContain(id);
  });

  it("legt eine neue Folge zu dem Titel, dem ihr Ordner von Hand zugeordnet wurde", async () => {
    await put(dark("Dark.S01E01.mkv"));
    await put(dark("Dark.S01E02.mkv"));
    await fullCheck(tv());
    const id = titleNamed("Dark").id;
    db.$client.query("update library_titles set external_id = 'by-hand', title = 'Von Hand' where id = ?").run(id);
    await put(dark("Dark.S01E03.mkv"));
    await outcomeOf("Von Hand");
    expect(filesOf("Von Hand")).toHaveLength(3);
  });

  it("zwei gleich große Folgen, die ihre Namen tauschen, und eine umnummerierte behalten nicht die alte Nummer", async () => {
    const [a, b, c] = [dark("Dark.S01E01.mkv"), dark("Dark.S01E02.mkv"), dark("Dark.S01E03.mkv")];
    for (const f of [a, b, c]) {
      size = 500;
      await put(f);
    }
    await fullCheck(tv());
    await fs.rename(a, `${a}.tmp`);
    await fs.rename(b, a);
    await fs.rename(`${a}.tmp`, b);
    await fs.rename(c, dark("Dark.S01E05.mkv"));
    await outcomeOf("Dark");
    const rows = listLibraryFiles(db, titleNamed("Dark").id);
    for (const r of rows) expect(r.path).toContain(`S01E0${r.episode}`);
    expect(rows.map((r) => r.episode).sort()).toEqual([1, 2, 5]);
  });

  it("eine Prüfung des ganzen Ordners, die währenddessen startet, verliert nichts", async () => {
    await put(dark("Dark.S01E01.mkv"));
    await put(dark("Dark.S01E02.mkv"));
    await put(tv("Severance", "Severance.S01E01.mkv"));
    await fullCheck(tv());
    await fs.rename(dark("Dark.S01E01.mkv"), dark("Dark.S01E01.1080p.mkv"));
    await put(dark("Dark.S01E03.mkv"));
    await checks.start(titleNamed("Dark").id);
    const full = await startCheck(rt(), tv());
    await Promise.all([checks.idle(), jobs.idle().then(() => library.syncFromCheckJob(full.id))]);
    await checks.idle();
    expect(filesOf("Dark")).toHaveLength(3);
    expect(filesOf("Severance")).toHaveLength(1);
  });

  it("ein Verweis auf einen Ordner, dessen Laufwerk weg ist, und eine Staffel, die nicht eingehängt ist, bleiben", async () => {
    await put(dark("Dark.S01E01.mkv"));
    await put(tv("Severance", "Season 01", "Severance.S01E01.mkv"));
    const second = await put(tv("Severance", "Season 02", "Severance.S02E01.mkv"));
    await fullCheck(tv());
    await fs.rename(tv("Dark (2017)"), path.join(tmp, "away"));
    await fs.symlink(path.join(tmp, "disk"), tv("Dark (2017)"));
    expect(await outcomeOf("Dark")).toMatchObject({ removed: 0, unreachable: 1 });
    await fs.rm(second);
    expect(await outcomeOf("Severance")).toMatchObject({ removed: 0, unreachable: 1 });
  });

  it("„Folgenliste neu laden“ fragt die Quelle wirklich und sagt nicht „Keine Änderungen“ aus dem Zwischenspeicher", async () => {
    await put(dark("Dark.S01E01.mkv"));
    await fullCheck(tv());
    let episodes = 2;
    const fetch = async (input: unknown) => {
      const season = { season_number: 1, name: "Season 1", episode_count: episodes };
      const list = Array.from({ length: episodes }, (_, i) => ({ season_number: 1, episode_number: i + 1, name: `Teil ${i + 1}` }));
      const url = String(input);
      const body = { id: 70523, name: "Dark", seasons: [season], episodes: list, "season/1": { ...season, episodes: list } };
      return new Response(JSON.stringify(/tv\//.test(url) ? body : {}), { status: 200 });
    };
    // As the server makes it: with a cache
    const tmdb = new TmdbProvider({ apiKey: "k", language: "de-DE", fetch: fetch as never, cache: new MemoryCache(), rateLimit: 1000 });
    library = new LibraryService({ db, jobs, provider: () => tmdb, bus: new EventBus(), log });
    const id = titleNamed("Dark").id;
    await library.refreshSeries(id);
    expect(listLibraryEpisodes(db, id)).toHaveLength(2);
    // A new episode is announced; the user presses the button
    episodes = 3;
    expect(await library.reloadEpisodes(id)).toMatchObject({ added: 1 });
  });
});

describe("Dateien neu einlesen: ein Name, der nichts sagt außer einer anderen Folge", () => {
  it("behält nicht die alte Nummer", async () => {
    await put(dark("Dark.S01E01.mkv"));
    await put(dark("Dark.S01E02.mkv"));
    await fullCheck(tv());
    await fs.rename(dark("Dark.S01E02.mkv"), dark("Zzqx.S01E05.mkv"));
    await outcomeOf("Dark");
    const file = listLibraryFiles(db).find((f) => f.path.includes("S01E05"));
    expect(file?.episode ?? 5).toBe(5);
    await fullCheck(tv());
    expect(listLibraryFiles(db).find((f) => f.path.includes("S01E05"))?.episode ?? 5).toBe(5);
  });

  it.each([
    ["eine andere Staffel", "Dark.S01E02.mkv", "Zzqx.S02E02.mkv"],
    ["nur die erste Hälfte einer Doppelfolge", "Dark.S01E02E03.mkv", "Zzqx.S01E02.mkv"],
    ["eine Doppelfolge statt der einen", "Dark.S01E02.mkv", "Zzqx.S01E02E03.mkv"],
  ])("behält die alten Nummern nicht, wenn der Name %s nennt", async (_, before, after) => {
    await put(dark("Dark.S01E01.mkv"));
    await put(dark(before));
    await fullCheck(tv());
    await fs.rename(dark(before), dark(after));
    expect(await outcomeOf("Dark")).toMatchObject({ renamed: 0, removed: 1 });
  });

  it("behält den Eintrag, wenn der unlesbare Name dieselbe Doppelfolge nennt", async () => {
    await put(dark("Dark.S01E01.mkv"));
    await put(dark("Dark.S01E02E03.mkv"));
    await fullCheck(tv());
    await fs.rename(dark("Dark.S01E02E03.mkv"), dark("Zzqx.S01E02E03.mkv"));
    expect(await outcomeOf("Dark")).toMatchObject({ renamed: 1, removed: 0 });
    expect(listLibraryFiles(db).find((f) => f.path.includes("Zzqx"))).toMatchObject({ episode: 2, episodeEnd: 3 });
  });
});
