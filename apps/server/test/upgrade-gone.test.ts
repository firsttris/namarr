import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ProbeVerdict } from "@namarr/core";
import {
  allItems,
  type Db,
  getJob,
  insertOperation,
  listLibraryFiles,
  listOperations,
  openDatabase,
  reassignLibraryTitle,
  removeLibraryFileByPath,
  setFileMedia,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
  upsertQuasarrDownload,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deleteBackups, listBackups } from "../src/server/backups.server.ts";
import { EventBus } from "../src/server/events.server.ts";
import { JobService } from "../src/server/jobs.server.ts";
import { LibraryService } from "../src/server/library.server.ts";
import { QuasarrService } from "../src/server/quasarr.server.ts";
import { UpgradeService } from "../src/server/upgrade.server.ts";
import { WatchedService } from "../src/server/watched.server.ts";
import { canGo } from "./can-go.ts";
import { FakeJellyfin } from "./fake-media.ts";

/** Where "could be better" and "can go" meet: the same film may be on its way in and on its way out. */

const log = { info: () => {}, warn: () => {}, error: () => {} };
const NOW = Date.parse("2026-12-01T00:00:00Z");
const SEEN = { seen: true, at: "2023-05-01T20:00:00.0000000Z" };

const probe = async (file: string): Promise<ProbeVerdict> => {
  const [resolution = "", language = ""] = (await fs.readFile(file, "utf8")).split(/\s+/);
  const audio = [{ codec: "ac3", channels: 6, language }];
  return { info: { resolution, videoCodec: "H.264", videoBitRate: 5_000_000, duration: 3600, audio, subtitles: [] } };
};

let tmp: string;
let db: Db;
let jobs: JobService;
let library: LibraryService;
let quasarr: QuasarrService;
let upgrade: UpgradeService;
let watched: ReturnType<typeof canGo>;
let jellyfin: FakeJellyfin;
let grabbed: number;

const at = (...p: string[]) => path.join(tmp, ...p);
const read = (file: string) => fs.readFile(at(file), "utf8");
const names = (dir: string) => fs.readdir(at(dir)).then((n) => n.sort());
const write = async (file: string, text: string) => {
  await fs.mkdir(path.dirname(at(file)), { recursive: true });
  await fs.writeFile(at(file), text);
};

const OLD = "mv/Dune (2021)/Dune (2021).avi";
const NEW = "Dune.2021.German.DL.1080p.BluRay.h264-GRP.mkv";
const DIR = "mv/Dune (2021)";

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-gone-")));
  for (const dir of ["dl", "mv", "tv"]) await fs.mkdir(at(dir));
  db = openDatabase(":memory:");
  setSettings(db, {
    language: "de-DE",
    folders: [
      { path: at("dl"), name: "dl", kind: "folder" },
      { path: at("mv"), name: "mv", kind: "movies", default: true },
      { path: at("tv"), name: "tv", kind: "series", default: true },
    ],
    quasarr: { url: "http://quasarr.test", apiKey: "k" },
    libraryRefresh: [{ kind: "jellyfin", url: "http://media:8096", token: "t" }],
  });
  const bus = new EventBus();
  const provider = () => new DemoProvider();
  jobs = new JobService({
    db,
    bus,
    provider,
    log: log as never,
    notify: async () => {},
    renamed: (ids) => void library.syncRenamedItems(ids),
    onUndone: (ops) => library.syncUndoneOperations(ops),
  });
  library = new LibraryService({ db, bus, jobs, provider, log });
  grabbed = 0;
  const fetchFn = (async () => {
    grabbed++;
    return Response.json({ download: { id: "d1", title: "Release", category: "movies", state: "queued" }, items: [], complete: true });
  }) as unknown as typeof fetch;
  quasarr = new QuasarrService({ db, bus, jobs, envPathMap: [], log, fetch: fetchFn });
  upgrade = new UpgradeService({ db, jobs, quasarr, probe });
  jellyfin = new FakeJellyfin();
  watched = canGo(
    new WatchedService({
      db,
      bus,
      log,
      pathMap: [],
      inFileQueue: (work) => jobs.inFileQueue(work),
      settleFirst: () => jobs.settleFirst(),
      refresh: async () => {},
      fetch: (url, init) => jellyfin.fetch(url, init),
      now: () => NOW,
    }),
    db,
    () => NOW,
  );
});
afterEach(async () => {
  await jobs.idle();
  await fs.rm(tmp, { recursive: true, force: true });
});

const DUNE = { provider: "tmdb" as const, externalId: "438631", kind: "movie" as const, title: "Dune", year: 2021 };

/** In the library and on the media server, watched long ago by everybody. */
async function film(text = "720p de") {
  await write(OLD, text);
  const title = upsertLibraryTitle(db, { ...DUNE, imdbId: "tt1160419", rootFolder: at("mv") });
  const row = upsertLibraryFile(db, { titleId: title.id, path: at(OLD), size: text.length });
  // Watched long ago: the file is that old too, or it would count as fetched again
  await fs.utimes(at(OLD), new Date("2020-01-01"), new Date("2020-01-01"));
  const st = await fs.stat(at(OLD));
  const media = { size: st.size, mtime: Math.round(st.mtimeMs), resolution: "720p", duration: 3600 };
  setFileMedia(db, row, { ...media, audio: [{ codec: "ac3", channels: 6, language: "de" }], subtitles: [] }, []);
  jellyfin.items.push({ id: "m1", type: "Movie", path: at(OLD), ids: { Tmdb: "438631" }, watch: { anna: SEEN, ben: SEEN } });
  return title.id;
}

async function arrive(titleId: number) {
  await write(`dl/pack/${NEW}`, "1080p de");
  const row = { id: "d1", releaseId: "r1", title: "Release", category: "movies", state: "completed", importReady: true };
  const jobId = (await quasarr.importDownload(upsertQuasarrDownload(db, { ...row, titleId, wish: true, outputPath: at("dl/pack") })))!;
  await expect.poll(() => getJob(db, jobId)?.status, { timeout: 10_000 }).toBe("ready");
  return jobId;
}

/** Previewed now, deleted when `run` is called: the click in "can go". */
async function choose() {
  // As if namarr did all this long ago: what it put there lately counts as new and is protected
  db.$client.exec("UPDATE operations SET executed_at = 0 WHERE action <> 'delete'");
  const first = await watched.overview(true);
  if (first.unchosen)
    await watched.choose(
      first.users.filter((u) => u.chosen).map((u) => u.key),
      first.mode,
    );
  const [unit] = await watched.list("seen", 1);
  const [p] = await watched.preview([unit!.key]);
  if (!p || "refused" in p) throw new Error(p?.refused ?? "no preview");
  return { preview: p, run: () => watched.remove([{ key: p.key, signature: p.signature }]) };
}
const remove = async () => (await choose()).run();

const candidates = async () => {
  const [first] = await upgrade.arrivals("de");
  if (first?.state !== "arrived") throw new Error(`not arrived: ${first?.state}`);
  return first.files;
};
const replace = async () => {
  const [c] = await candidates();
  await upgrade.replace("d1", "de", [{ itemId: c!.itemId, seen: c!.seen! }], true);
};
const replaced = async (id: number) => {
  const jobId = await arrive(id);
  await replace();
  await jobs.idle();
  return jobId;
};
const listed = () => upgrade.list({ below: "1080p", wanted: "de", limit: 50 }).rows.map((e) => e.title);
const backups = async () => (await names(DIR)).filter((n) => n.includes(".namarr-bak-"));
const deletion = () => listOperations(db, {}).find((o) => o.action === "delete")!;

describe("Gelöscht, während ein Wunsch läuft", () => {
  it("sagt beim angekommenen Download, dass die alte absichtlich gelöscht ist, und tut nichts von selbst", async () => {
    const id = await film();
    await arrive(id);
    expect(await remove()).toMatchObject([{ status: "deleted" }]);
    const [c] = await candidates();
    expect(c).toMatchObject({ judgement: "new", deleted: true });
    expect(c!.old).toBeUndefined();
    expect(await names("dl/pack")).toEqual([NEW]);
    // Brought back, it is compared again
    await jobs.undo({ operationIds: [deletion().id] });
    expect(await candidates()).toMatchObject([{ judgement: { verdict: "better" } }]);
  });

  it("die Zustimmung wartet noch: erst gelöscht, dann wird nichts ersetzt", async () => {
    const id = await film();
    const jobId = await arrive(id);
    const chosen = await choose();
    let go!: () => void;
    void jobs.inFileQueue(() => new Promise<void>((done) => (go = done)));
    const removing = chosen.run();
    // The deletion is in the queue first
    await new Promise((r) => setTimeout(r, 100));
    await replace();
    go();
    expect(await removing).toMatchObject([{ status: "deleted" }]);
    await jobs.idle();
    expect(await backups()).toHaveLength(1);
    expect(await names(DIR)).toHaveLength(1);
    expect(await names("dl/pack")).toEqual([NEW]);
    expect(allItems(db, jobId)).toMatchObject([{ state: "failed" }]);
  });

  it("das Ersetzen wartet schon: dann löscht „Kann weg“ die neue nicht ungesehen", async () => {
    const id = await film();
    await arrive(id);
    const chosen = await choose();
    let go!: () => void;
    void jobs.inFileQueue(() => new Promise<void>((done) => (go = done)));
    await replace();
    const removing = chosen.run();
    await new Promise((r) => setTimeout(r, 100));
    go();
    expect(await removing).toMatchObject([{ status: "skipped" }]);
    await jobs.idle();
    expect(await read(`${DIR}/Dune (2021).mkv`)).toBe("1080p de");
  });

  it("aus der Liste verschwindet ein gelöschter Film und lässt sich nicht mehr suchen oder laden", async () => {
    const id = await film();
    expect(listed()).toEqual(["Dune"]);
    await remove();
    expect(listed()).toEqual([]);
    await expect(upgrade.search({ titleId: id, wanted: "de" })).rejects.toThrow();
    // The page with the results was still open
    await expect(quasarr.grab({ releaseId: "r1", title: "x", category: "movies", titleId: id, wish: true })).rejects.toThrow(
      /upgrade_error_changed/,
    );
    expect(grabbed).toBe(0);
    await jobs.undo({ operationIds: [deletion().id] });
    await expect(upgrade.search({ titleId: listTitle(id), wanted: "de" })).resolves.toMatchObject({ complete: true });
  });
});

describe("Eine Staffel", () => {
  it("die gelöschte sagt es bei jeder Folge des Pakets und wird nicht mehr gesucht", async () => {
    const title = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "70523",
      kind: "series",
      title: "Dark",
      year: 2017,
      imdbId: "tt5753856",
      rootFolder: at("tv"),
    });
    jellyfin.items.push({ id: "s1", type: "Series", ids: { Tmdb: "70523" }, status: "Ended" });
    for (const [season, episode] of [
      [1, 1],
      [2, 1],
    ] as const) {
      const file = `tv/Dark/Season 0${season}/Dark - S0${season}E0${episode}.avi`;
      await write(file, "720p de");
      upsertLibraryFile(db, { titleId: title.id, path: at(file), size: 7, season, episode });
      const watch = season === 1 ? { anna: SEEN, ben: SEEN } : undefined;
      jellyfin.items.push({ id: `e${season}`, type: "Episode", path: at(file), seriesId: "s1", season, episode, watch });
    }
    await write("dl/pack/Dark.S01E01.German.1080p.WEB.h264-GRP.mkv", "1080p de");
    const row = { id: "d1", releaseId: "r1", title: "Release", category: "tv", state: "completed", importReady: true };
    const dl = upsertQuasarrDownload(db, { ...row, titleId: title.id, season: 1, wish: true, outputPath: at("dl/pack") });
    const jobId = (await quasarr.importDownload(dl))!;
    await expect.poll(() => getJob(db, jobId)?.status, { timeout: 10_000 }).toBe("ready");
    // Deleted as "Sort out" deleted seasons before: it is still not reported as missing
    const gone = at("tv/Dark/Season 01/Dark - S01E01.avi");
    const { provider, externalId, kind, title: name, year, poster, imdbId, tmdbId, tvdbId, order } = title;
    const { seasonsAsEntries, rootFolder, ignored, ignoredSeasons } = title;
    const about = { provider, externalId, kind, title: name, year, poster, imdbId, tmdbId, tvdbId, order };
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "delete",
      fromPath: gone,
      toPath: `${gone}.namarr-bak-1`,
      size: 7,
      inode: 1,
      mtime: 1,
      backupPath: `${gone}.namarr-bak-1`,
      restore: {
        title: { ...about, seasonsAsEntries, rootFolder, ignored, ignoredSeasons },
        file: {
          path: gone,
          size: 7,
          season: 1,
          episode: 1,
          episodeEnd: null,
          episodes: null,
          quality: null,
          edition: null,
          part: null,
          wrongTarget: null,
        },
      },
      createdDirs: [],
      executedAt: new Date(NOW),
    });
    await fs.rename(gone, `${gone}.namarr-bak-1`);
    removeLibraryFileByPath(db, gone);
    expect(await candidates()).toMatchObject([{ judgement: "new", deleted: true }]);
    await expect(upgrade.search({ titleId: title.id, season: 1, wanted: "de" })).rejects.toThrow(/upgrade_error_changed/);
    await expect(quasarr.grab({ releaseId: "r1", title: "x", category: "tv", titleId: title.id, season: 1, wish: true })).rejects.toThrow(
      /upgrade_error_changed/,
    );
  });
});

describe("Ersetzt und später gelöscht", () => {
  it("die Sicherung der ersetzten Datei ist keine letzte Kopie mehr und geht mit", async () => {
    const id = await film();
    await replaced(id);
    jellyfin.items[0]!.path = at(`${DIR}/Dune (2021).mkv`);
    const chosen = await choose();
    expect(chosen.preview.older).toMatchObject([{ goes: true }]);
    expect(await chosen.run()).toMatchObject([{ status: "deleted" }]);
    expect((await listBackups(db)).map((b) => b.replaced)).toEqual([true, true]);
    await deleteBackups(db, { upTo: 1e9 });
    const left = await fs.readdir(at("mv"), { recursive: true, withFileTypes: true });
    expect(left.filter((e) => e.isFile())).toEqual([]);
  });

  async function replacedAndDeleted() {
    const id = await film();
    const jobId = await replaced(id);
    jellyfin.items[0]!.path = at(`${DIR}/Dune (2021).mkv`);
    expect(await remove()).toMatchObject([{ status: "deleted" }]);
    return { id, jobId };
  }

  it("erst das Löschen, dann das Ersetzen zurücknehmen: am Ende steht wieder die alte", async () => {
    const { id, jobId } = await replacedAndDeleted();
    expect(await jobs.undo({ operationIds: [deletion().id] })).toMatchObject({ failed: [] });
    expect(await jobs.undo({ jobId })).toMatchObject({ failed: [] });
    expect(await names(DIR)).toEqual(["Dune (2021).avi"]);
    expect(await read(OLD)).toBe("720p de");
    expect(await read(`dl/pack/${NEW}`)).toBe("1080p de");
    expect(listLibraryFiles(db, listTitle(id)).map((f) => f.path)).toEqual([at(OLD)]);
  });

  it("erst das Ersetzen zurücknehmen, während die neue gelöscht ist: nichts geht verloren", async () => {
    const { jobId } = await replacedAndDeleted();
    const before = await names(DIR);
    const result = await jobs.undo({ jobId });
    expect(result.failed).toHaveLength(1);
    expect(await names(DIR)).toEqual(before);
    // The other way round it works
    await jobs.undo({ operationIds: [deletion().id] });
    expect(await jobs.undo({ jobId })).toMatchObject({ failed: [] });
    expect(await read(OLD)).toBe("720p de");
  });
});

/** The title may have gone with its last file and come back under another number. */
const listTitle = (fallback: number) =>
  (db.$client.query("SELECT id FROM library_titles WHERE external_id = '438631'").get() as { id: number } | null)?.id ?? fallback;

describe("Gelöscht und neu geholt", () => {
  it("das Gelöschte zurückzuholen überschreibt den neuen Download nicht", async () => {
    const id = await film();
    await arrive(id);
    await remove();
    await replace();
    await jobs.idle();
    const kept = await names(DIR);
    await jobs.undo({ operationIds: [deletion().id] });
    const all = await Promise.all((await names(DIR)).map((n) => read(`${DIR}/${n}`)));
    expect(all.sort()).toEqual(["1080p de", "720p de"]);
    expect((await names(DIR)).length).toBe(kept.length);
  });
});

describe("„So lassen“", () => {
  it("bleibt, wenn der Titel anders zugeordnet wird", async () => {
    const id = await film();
    upgrade.keep(id, null, true);
    reassignLibraryTitle(db, id, { provider: "tmdb", externalId: "603", title: "Matrix", year: 1999 });
    expect(listed()).toEqual([]);
  });
});
