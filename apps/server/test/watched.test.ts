import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  type Db,
  getLibraryFileByPath,
  listLibraryFiles,
  listLibraryTitles,
  listOperations,
  openDatabase,
  setSettings,
  syncLibraryEpisodes,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isListed } from "~/lib/watched";
import { deleteBackups, listBackups } from "~/server/backups.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { LibraryService } from "~/server/library.server";
import { WatchedService } from "~/server/watched.server";
import { type FakeItem, FakeJellyfin, FakePlex, type Watch } from "./fake-media";

const fail = vi.hoisted(() => ({ rename: undefined as ((from: string, to: string) => void) | undefined }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const mocked = {
    ...real,
    rename: async (from: string, to: string) => {
      fail.rename?.(String(from), String(to));
      return real.rename(from, to);
    },
  };
  return { ...mocked, default: mocked };
});

const NOW = Date.parse("2026-12-01T00:00:00Z");
const LONG_AGO = "2023-05-01T20:00:00.0000000Z";
const RECENT = "2026-11-01T20:00:00.0000000Z";
const seen = (at = LONG_AGO): Record<string, Watch> => ({ anna: { seen: true, at }, ben: { seen: true, at } });

let tmp: string;
let movies: string;
let tv: string;
let db: Db;
let jellyfin: FakeJellyfin;
let watched: WatchedService;
let jobs: JobService;
let refreshed: number;

const quiet = { info: () => {}, error: () => {} };

beforeEach(async () => {
  fail.rename = undefined;
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-watched-")));
  [movies, tv] = [path.join(tmp, "movies"), path.join(tmp, "tv")];
  await fs.mkdir(movies);
  await fs.mkdir(tv);
  db = openDatabase(":memory:");
  setSettings(db, {
    folders: [
      { path: movies, name: "Movies", kind: "movies" },
      { path: tv, name: "TV", kind: "series" },
    ],
    libraryRefresh: [{ kind: "jellyfin", url: "http://media:8096", token: "secret-token" }],
  });
  jellyfin = new FakeJellyfin();
  refreshed = 0;
  const bus = new EventBus();
  let library!: LibraryService;
  jobs = new JobService({
    db,
    bus,
    provider: () => new DemoProvider(),
    log: quiet,
    notify: async () => {},
    notifyInbox: async () => {},
    onUndone: (ops) => library.syncUndoneOperations(ops),
  });
  library = new LibraryService({ db, bus, jobs, provider: () => undefined, log: { ...quiet, warn: () => {} } as never });
  watched = new WatchedService({
    db,
    bus,
    log: quiet,
    pathMap: [["/media", tmp]],
    inFileQueue: (work) => jobs.inFileQueue(work),
    settleFirst: () => jobs.settleFirst(),
    refresh: async () => void refreshed++,
    fetch: (url, init) => jellyfin.fetch(url, init),
    now: () => NOW,
  });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

async function write(file: string, content = path.basename(file)) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  return file;
}

/** A film in the library and on the server. */
async function movie(name: string, tmdb: string, watch?: Record<string, Watch>, extra: Partial<FakeItem> = {}, size?: number) {
  const file = await write(path.join(movies, name, `${name}.mkv`), "x".repeat(size ?? 10));
  const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: tmdb, kind: "movie", title: name, year: 2010, rootFolder: movies });
  upsertLibraryFile(db, { titleId: title.id, path: file, size: size ?? 10 });
  jellyfin.items.push({ id: `m${tmdb}`, type: "Movie", path: file, ids: { Tmdb: tmdb }, watch, ...extra });
  return { file, title };
}

type Ep = { season: number; episode: number; watch?: Record<string, Watch> };

/** A series whose episodes are files in "Staffel N" folders. */
async function series(name: string, tmdb: string, episodes: Ep[], status: "Ended" | "Continuing" = "Ended") {
  const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: tmdb, kind: "series", title: name, rootFolder: tv });
  jellyfin.items.push({ id: `s${tmdb}`, type: "Series", ids: { Tmdb: tmdb }, status });
  const files: string[] = [];
  for (const e of episodes) {
    const file = await write(path.join(tv, name, `Staffel ${e.season}`, `${name} S0${e.season}E0${e.episode}.mkv`));
    upsertLibraryFile(db, { titleId: title.id, path: file, size: 10, season: e.season, episode: e.episode });
    jellyfin.items.push({
      id: `e${tmdb}-${e.season}-${e.episode}`,
      type: "Episode",
      path: file,
      seriesId: `s${tmdb}`,
      season: e.season,
      episode: e.episode,
      watch: e.watch,
    });
    files.push(file);
  }
  return { title, files };
}

async function listed(category: "seen" | "never" = "seen", years = 1) {
  const o = await watched.overview(true);
  return o.units.filter((u) => isListed(u, category, years, NOW)).map((u) => (u.season === null ? u.title : `${u.title} S${u.season}`));
}

describe("Was weg kann", () => {
  it("nennt Filme und Staffeln, die alle Gewählten vor über einem Jahr gesehen haben, die größten zuerst", async () => {
    await movie("Alt", "1", seen(), {}, 100);
    await movie("Neu", "2", seen(RECENT));
    await series("Serie", "3", [
      { season: 1, episode: 1, watch: seen() },
      { season: 1, episode: 2, watch: seen() },
    ]);
    expect(await listed()).toEqual(["Alt", "Serie S1"]);
    expect(await listed("never")).toEqual([]);
  });

  it("verlangt standardmäßig alle, auf Wunsch reicht eine Person", async () => {
    await movie("Nur Anna", "1", { anna: { seen: true, at: LONG_AGO } });
    expect(await listed()).toEqual([]);
    watched.choose(["jellyfin:media:8096:anna", "jellyfin:media:8096:ben"], "any");
    expect(await listed()).toEqual(["Nur Anna"]);
    watched.choose(["jellyfin:media:8096:ben"], "all");
    expect(await listed()).toEqual([]);
    watched.choose(["jellyfin:media:8096:anna"], "all");
    expect(await listed()).toEqual(["Nur Anna"]);
  });

  it("schlägt Favoriten und angefangene Titel nie vor", async () => {
    await movie("Favorit", "1", { ...seen(), ben: { seen: true, at: LONG_AGO, favorite: true } });
    await movie("Halb", "2", { ...seen(), anna: { seen: true, at: LONG_AGO, position: 1000 } });
    const s = await series("Geliebt", "3", [{ season: 1, episode: 1, watch: seen() }]);
    jellyfin.items.find((i) => i.id === "s3")!.watch = { anna: { favorite: true } };
    expect(s.files).toHaveLength(1);
    expect(await listed()).toEqual([]);
  });

  it("zählt eine Staffel erst, wenn jede Folge gesehen ist, auch die, die nur der Server hat", async () => {
    await series("Teilweise", "1", [
      { season: 1, episode: 1, watch: seen() },
      { season: 1, episode: 2 },
    ]);
    await series("Fehlt", "2", [{ season: 1, episode: 1, watch: seen() }]);
    jellyfin.items.push({ id: "extern", type: "Episode", path: "/elsewhere/e2.mkv", seriesId: "s2", season: 1, episode: 2 });
    expect(await listed()).toEqual([]);
    expect(await listed("never", 1)).toEqual([]);
  });

  it("nimmt die neueste Staffel einer laufenden Serie nie, die einer beendeten schon", async () => {
    const eps = [
      { season: 1, episode: 1, watch: seen() },
      { season: 2, episode: 1, watch: seen() },
    ];
    await series("Läuft", "1", eps, "Continuing");
    await series("Zu Ende", "2", eps, "Ended");
    const due = await series("Kommt noch", "3", [{ season: 1, episode: 1, watch: seen() }], "Ended");
    syncLibraryEpisodes(db, due.title.id, [{ season: 2, episode: 1, airDate: "2027-03-01" }]);
    expect(await listed()).toEqual(["Läuft S1", "Zu Ende S1", "Zu Ende S2"]);
  });

  it("hält „nie gesehen“ getrennt und rechnet ab dem Tag, an dem der Server die Datei bekam", async () => {
    await movie("Vergessen", "1");
    await movie("Frisch", "2", undefined, { added: RECENT });
    await movie("Angefangen", "3", { anna: { plays: 1 } });
    await movie("Alt gesehen", "4", seen());
    expect(await listed("never", 2)).toEqual(["Vergessen"]);
    expect(await listed()).toEqual(["Alt gesehen"]);
  });

  it("nennt nichts, dessen letzter Zeitpunkt unbekannt ist", async () => {
    await movie("Ohne Datum", "1", { anna: { seen: true }, ben: { seen: true, at: LONG_AGO } });
    expect(await listed()).toEqual([]);
    expect(await listed("never")).toEqual([]);
  });

  it("findet Dateien über Pfadzuordnung oder IDs und lässt Zweideutiges weg und zählt es", async () => {
    const mapped = await movie("Zugeordnet", "1", seen());
    jellyfin.items.at(-1)!.path = mapped.file.replace(tmp, "/media");
    await movie("Nur ID", "2", seen());
    jellyfin.items.at(-1)!.path = "/other/mount/nur-id.mkv";
    await movie("Doppelt", "3", seen());
    jellyfin.items.at(-1)!.path = "/a/doppelt.mkv";
    jellyfin.items.push({ id: "m3b", type: "Movie", path: "/b/doppelt.mkv", ids: { Tmdb: "3" }, watch: seen() });
    await movie("Widerspruch", "4", seen());
    jellyfin.items.at(-1)!.path = "/a/w.mkv";
    jellyfin.items.at(-1)!.ids = { Tmdb: "999" };
    const dvd = await series("DVD", "5", [{ season: 1, episode: 1, watch: seen() }]);
    for (const i of jellyfin.items) if (i.seriesId === "s5") i.path = "/x/e.mkv";
    upsertLibraryTitle(db, { provider: "tmdb", externalId: "5", kind: "series", title: "DVD", rootFolder: tv, order: "dvd" });
    expect(dvd.files).toHaveLength(1);
    expect((await listed()).sort()).toEqual(["Nur ID", "Zugeordnet"]);
    expect((await watched.overview()).unmatched).toBe(3);
  });

  it("lässt weg, was der Server als zwei Fassungen in einem Eintrag führt: gesehen sein kann auch die andere", async () => {
    const { file, title } = await movie("Fassungen", "1");
    const other = await write(file.replace(".mkv", " Extended.mkv"));
    upsertLibraryFile(db, { titleId: title.id, path: other, size: 10 });
    expect(await listed("never", 2)).toEqual([]);
    expect((await watched.overview()).unmatched).toBe(1);
  });

  it("zählt ohne gewählte Person nichts als nicht zugeordnet", async () => {
    await movie("Alt", "1", seen());
    watched.choose([], "all");
    expect(await watched.overview()).toMatchObject({ units: [], unmatched: 0 });
  });

  it("merkt sich Behaltenes und nimmt es zurück", async () => {
    await movie("Behalten", "1", seen());
    const [unit] = (await watched.overview(true)).units;
    await watched.keep(unit!.key);
    expect(await listed()).toEqual([]);
    expect(watched.kept()).toMatchObject([{ title: "Behalten", externalId: "1", season: -1 }]);
    watched.unkeep(watched.kept()[0]!);
    expect(await listed()).toEqual(["Behalten"]);
  });

  it("liest nur, mit Token im Header, und gibt keinen Schlüssel an die Oberfläche", async () => {
    await movie("Alt", "1", seen());
    const out = await watched.overview(true);
    expect(jellyfin.calls.every((c) => c.method === "GET" && !c.url.search.includes("secret-token"))).toBe(true);
    expect(jellyfin.calls[0]!.headers.authorization).toContain("secret-token");
    expect(JSON.stringify(out)).not.toMatch(/secret-token|media:8096\/|\.mkv/);
  });

  it("sagt ohne Medienserver, dass nichts eingerichtet ist", async () => {
    setSettings(db, { libraryRefresh: [] });
    expect(await watched.overview()).toMatchObject({ configured: false, units: [] });
  });
});

async function firstUnit() {
  const [unit] = (await watched.overview(true)).units;
  const [preview] = await watched.preview([unit!.key], "seen", 1);
  if (!preview || "refused" in preview) throw new Error(preview?.refused ?? "no preview");
  return preview;
}

const remove = (p: { key: string; signature: string }) => watched.remove([{ key: p.key, signature: p.signature }], "seen", 1);

const tree = async (dir: string) =>
  (await fs.readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((e) => !e.isDirectory())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).replace(/(\.namarr-bak)-\d+$/, "$1"))
    .sort();

async function filmWithEverything() {
  const film = await movie("Film", "1", seen(), {}, 50);
  const dir = path.dirname(film.file);
  for (const f of ["Film.de.srt", "Film.nfo", "Film-poster.jpg", "poster.jpg", "Film-trailer.mp4", "extras/Making.mkv", "notizen.txt"])
    await write(path.join(dir, f));
  return { ...film, dir };
}

describe("Löschen", () => {
  it("zeigt vorher jede Datei mit Pfad: Video, Untertitel und Extras, nichts Fremdes", async () => {
    const { dir } = await filmWithEverything();
    const preview = await firstUnit();
    expect(preview.files.map((f) => `${f.kind} ${path.relative(dir, f.path)}`).sort()).toEqual([
      "extra Film-poster.jpg",
      "extra Film-trailer.mp4",
      "extra Film.nfo",
      "extra extras/Making.mkv",
      "extra poster.jpg",
      "subtitle Film.de.srt",
      "video Film.mkv",
    ]);
  });

  it("nimmt aus einem geteilten Ordner nur, was zum Film gehört", async () => {
    await movie("A", "1", seen());
    await write(path.join(movies, "A", "B.mkv"));
    await write(path.join(movies, "A", "poster.jpg"));
    expect((await firstUnit()).files.map((f) => path.basename(f.path))).toEqual(["A.mkv"]);
  });

  it("legt die Dateien zur Seite, hält sie im Verlauf fest und holt sie mit Rückgängig samt Eintrag zurück", async () => {
    const { dir, file } = await filmWithEverything();
    const before = await tree(dir);
    const [result] = await remove(await firstUnit());
    expect(result).toMatchObject({ status: "deleted" });
    expect(await tree(dir)).toContain("Film.mkv.namarr-bak");
    expect(await tree(dir)).toContain("notizen.txt");
    expect(await tree(dir)).not.toContain("Film.mkv");
    expect(getLibraryFileByPath(db, file)).toBeUndefined();
    expect(listOperations(db).every((o) => o.action === "delete" && o.backupPath)).toBe(true);
    expect(listOperations(db)).toHaveLength(7);
    expect(refreshed).toBe(1);

    expect(await jobs.undo({ operationIds: result!.operationIds })).toMatchObject({ undone: 7, failed: [] });
    expect(await tree(dir)).toEqual(before);
    expect(getLibraryFileByPath(db, file)).toMatchObject({ size: 50 });
    expect(listLibraryTitles(db).map((t) => t.title)).toEqual(["Film"]);
    expect(await listed()).toEqual(["Film"]);
  });

  it("gibt den Platz erst beim endgültigen Löschen frei und räumt dann leere Ordner auf, nie fremde", async () => {
    const a = await movie("Leer", "1", seen(), {}, 40);
    const b = await movie("Voll", "2", seen());
    await write(path.join(path.dirname(b.file), "notizen.txt"));
    const o = await watched.overview(true);
    for (const u of o.units) {
      const [p] = await watched.preview([u.key], "seen", 1);
      await remove(p as never);
    }
    const backups = await listBackups(db);
    expect(backups.map((x) => [path.basename(x.file), x.deleted, x.replaced]).sort()).toEqual([
      ["Leer.mkv", true, true],
      ["Voll.mkv", true, true],
    ]);
    await deleteBackups(db, { upTo: 1e9 });
    await expect(fs.stat(path.dirname(a.file))).rejects.toThrow();
    expect(await tree(path.dirname(b.file))).toEqual(["notizen.txt"]);
    await expect(fs.stat(movies)).resolves.toBeDefined();
  });

  it("überspringt Dateien, die sich seit der Vorschau geändert haben", async () => {
    const { file } = await movie("Film", "1", seen());
    const preview = await firstUnit();
    await fs.writeFile(file, "eine neue, größere Fassung");
    expect(await remove(preview)).toMatchObject([{ status: "skipped" }]);
    expect(await fs.readdir(path.dirname(file))).toEqual(["Film.mkv"]);
  });

  it("fragt vor dem Löschen noch einmal und überspringt, was inzwischen gesehen oder Favorit wurde", async () => {
    const { file } = await movie("Film", "1", seen());
    const preview = await firstUnit();
    jellyfin.items[0]!.watch = seen(RECENT);
    expect(await remove(preview)).toMatchObject([{ status: "skipped" }]);
    jellyfin.items[0]!.watch = { ...seen(), anna: { seen: true, at: LONG_AGO, favorite: true } };
    expect(await remove(preview)).toMatchObject([{ status: "skipped" }]);
    expect(await fs.readdir(path.dirname(file))).toEqual(["Film.mkv"]);
  });

  it("löscht nichts, wenn der Server nicht antwortet", async () => {
    const { file } = await movie("Film", "1", seen());
    const preview = await firstUnit();
    jellyfin.down = true;
    await expect(remove(preview)).rejects.toThrow(/gone_error_server/);
    expect(await fs.readdir(path.dirname(file))).toEqual(["Film.mkv"]);
  });

  it("holt alles zurück, wenn eine Datei sich nicht verschieben lässt", async () => {
    const { dir } = await filmWithEverything();
    const before = await tree(dir);
    const preview = await firstUnit();
    fail.rename = (from) => {
      if (from.endsWith("Film.mkv")) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    };
    expect(await remove(preview)).toMatchObject([{ status: "failed", reason: expect.stringContaining("EACCES") }]);
    expect(await tree(dir)).toEqual(before);
    expect(listOperations(db, { includeUndone: true })).toEqual([]);
    expect(listLibraryFiles(db)).toHaveLength(1);
  });

  it("sagt, was nicht zurückgeht, lässt es im Verlauf und führt es nicht weiter als vorhanden", async () => {
    const s = await series("Serie", "1", [
      { season: 1, episode: 1, watch: seen() },
      { season: 1, episode: 2, watch: seen() },
    ]);
    const preview = await firstUnit();
    fail.rename = (from) => {
      if (from.endsWith("E02.mkv") || from.includes("namarr-bak")) throw Object.assign(new Error("EIO"), { code: "EIO" });
    };
    expect(await remove(preview)).toMatchObject([{ status: "failed", reason: expect.stringContaining("gone_error_half") }]);
    expect(listOperations(db)).toMatchObject([{ action: "delete", fromPath: s.files[0] }]);
    expect(listLibraryFiles(db).map((f) => f.path)).toEqual([s.files[1]]);
    fail.rename = undefined;
    await jobs.undo({ operationIds: listOperations(db).map((o) => o.id) });
    expect(listLibraryFiles(db)).toHaveLength(2);
  });

  it("merkt sich Verschobenes, wenn das Laufwerk mittendrin verschwindet, und räumt nach seiner Rückkehr auf", async () => {
    const { dir, file } = await filmWithEverything();
    const before = await tree(dir);
    const preview = await firstUnit();
    const away = `${movies}-away`;
    const { renameSync } = await import("node:fs");
    let count = 0;
    fail.rename = () => {
      if (++count < 3) return;
      fail.rename = undefined;
      renameSync(movies, away);
    };
    const [result] = await remove(preview);
    expect(result).toMatchObject({ status: "failed" });
    await fs.rename(away, movies);
    await watched.recover();
    // What moved is in the history and can be undone, the rest is as it was
    const ops = listOperations(db);
    expect(ops.length).toBeGreaterThan(0);
    await jobs.undo({ operationIds: ops.map((o) => o.id) });
    expect(await tree(dir)).toEqual(before);
    expect(getLibraryFileByPath(db, file)).toBeDefined();
  });

  it("holt nach einem Absturz mitten im Verschieben nach, was die Platte sagt", async () => {
    const { file } = await movie("Film", "1", seen());
    const preview = await firstUnit();
    const { renameSync } = await import("node:fs");
    fail.rename = (from, to) => {
      renameSync(from, to);
      throw new Error("crash");
    };
    await remove(preview);
    fail.rename = undefined;
    await watched.recover();
    expect(listOperations(db)).toMatchObject([{ action: "delete", fromPath: file }]);
    expect(listLibraryFiles(db)).toEqual([]);
  });

  it("sagt, dass ein Hardlink (etwa beim Seeden) nichts freigibt", async () => {
    const { file } = await movie("Film", "1", seen(), {}, 70);
    await fs.link(file, path.join(tmp, "seeding.mkv"));
    const preview = await firstUnit();
    expect(preview.frees).toBe(0);
    expect(preview.files).toMatchObject([{ linked: true }]);
  });

  it("verschiebt bei einer verlinkten Datei nur den Link, nie das Ziel, das noch geseedet wird", async () => {
    const { file } = await movie("Film", "1", seen());
    const seeding = await write(path.join(movies, "downloads/Film.mkv"), "x".repeat(10));
    await fs.rm(file);
    await fs.symlink(seeding, file);
    const preview = await firstUnit();
    expect(preview.frees).toBe(0);
    expect(preview.files).toMatchObject([{ path: file, linked: true }]);
    await remove(preview);
    await expect(fs.readFile(seeding, "utf8")).resolves.toHaveLength(10);
    expect((await fs.lstat(seeding)).isFile()).toBe(true);
    await expect(fs.lstat(file)).rejects.toThrow();
  });

  it("erkennt auch hinter einem verlinkten Bibliotheksordner, dass sich Filme einen Ordner teilen", async () => {
    const real = path.join(tmp, "disk");
    await fs.rename(movies, real);
    await fs.symlink(real, movies);
    const a = await movie("A", "1", seen());
    const other = await write(path.join(path.dirname(a.file), "sub/B.mkv"));
    const b = upsertLibraryTitle(db, { provider: "tmdb", externalId: "2", kind: "movie", title: "B", rootFolder: movies });
    upsertLibraryFile(db, { titleId: b.id, path: other, size: 5 });
    await write(path.join(path.dirname(a.file), "extras/Making.mkv"));
    expect((await firstUnit()).files.map((f) => path.basename(f.path))).toEqual(["A.mkv"]);
  });

  it("nimmt bei einem Film direkt im Bibliotheksordner nur, was wie er heißt", async () => {
    const film = await write(path.join(movies, "Flach.mkv"));
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "movie", title: "Flach", rootFolder: movies });
    upsertLibraryFile(db, { titleId: title.id, path: film, size: 9 });
    jellyfin.items.push({ id: "m1", type: "Movie", path: film, watch: seen() });
    for (const f of ["Flach.de.srt", "Flach-poster.jpg", "folder.jpg", "movie.nfo"]) await write(path.join(movies, f));
    expect((await firstUnit()).files.map((f) => path.basename(f.path)).sort()).toEqual(["Flach-poster.jpg", "Flach.de.srt", "Flach.mkv"]);
  });

  it("löscht eine Staffel mit ihren Untertiteln und lässt Serienordner und andere Staffeln stehen", async () => {
    await series("Serie", "1", [
      { season: 1, episode: 1, watch: seen() },
      { season: 2, episode: 1 },
    ]);
    await write(path.join(tv, "Serie/Staffel 1/Serie S01E01.de.srt"));
    await write(path.join(tv, "Serie/tvshow.nfo"));
    const preview = await firstUnit();
    expect(preview.season).toBe(1);
    await remove(preview);
    expect(await tree(path.join(tv, "Serie"))).toEqual([
      "Staffel 1/Serie S01E01.de.srt.namarr-bak",
      "Staffel 1/Serie S01E01.mkv.namarr-bak",
      "Staffel 2/Serie S02E01.mkv",
      "tvshow.nfo",
    ]);
  });

  it("überspringt Dateien, die inzwischen aus den erlaubten Ordnern führen", async () => {
    const { file } = await movie("Film", "1", seen());
    const preview = await firstUnit();
    const outside = await write(path.join(tmp, "outside/Film.mkv"), "x".repeat(10));
    await fs.rm(path.dirname(file), { recursive: true });
    await fs.symlink(path.dirname(outside), path.dirname(file));
    expect(await remove(preview)).toMatchObject([{ status: "skipped" }]);
    await expect(fs.stat(outside)).resolves.toBeDefined();
  });
});

describe("Emby", () => {
  it("liest Personen und Gesehenes je Person", async () => {
    setSettings(db, { libraryRefresh: [{ kind: "emby", url: "http://media:8096", token: "k" }] });
    await movie("Alt", "1", seen());
    expect(await listed()).toEqual(["Alt"]);
    expect(jellyfin.calls.map((c) => c.url.pathname)).toContain("/Users/anna/Items");
    expect(jellyfin.calls[0]!.headers["X-Emby-Token"]).toBe("k");
  });
});

describe("Plex", () => {
  let plex: FakePlex;
  const at = (iso: string) => Math.floor(Date.parse(iso) / 1000);
  const old = at("2023-05-01T00:00:00Z");

  beforeEach(async () => {
    plex = new FakePlex();
    setSettings(db, { libraryRefresh: [{ kind: "plex", url: "http://media:32400", token: "plex-token" }] });
    jellyfin.fetch = plex.fetch;
  });

  async function film(name: string, tmdb: string, entry: object = {}) {
    const { file } = await movie(name, tmdb);
    jellyfin.items.length = 0;
    plex.items.push({ ratingKey: tmdb, type: "movie", file, guids: [`tmdb://${tmdb}`], addedAt: at("2015-01-01"), ...entry });
  }

  it("nimmt die Besitzerin aus den Einträgen, alle anderen aus dem Verlauf", async () => {
    await film("Beide", "1", { viewCount: 1, lastViewedAt: old });
    await film("Nur Besitzerin", "2", { viewCount: 1, lastViewedAt: old });
    await film("Begonnen", "3", { viewOffset: 5000 });
    plex.history.push({ ratingKey: "1", accountID: 7, viewedAt: old });
    expect(await listed()).toEqual(["Beide"]);
    expect(await listed("never", 2)).toEqual([]);
    expect(
      plex.calls.every((c) => c.method === "GET" && c.headers["X-Plex-Token"] === "plex-token" && !c.url.search.includes("plex-token")),
    ).toBe(true);
  });

  it("kennt kein Ende einer Serie, darum bleibt die neueste Staffel", async () => {
    const s = await series("Serie", "5", [
      { season: 1, episode: 1 },
      { season: 2, episode: 1 },
    ]);
    jellyfin.items.length = 0;
    plex.items.push({ ratingKey: "show", type: "show", guids: ["tmdb://5"] });
    for (const [n, file] of s.files.entries()) {
      plex.items.push({
        ratingKey: `e${n}`,
        type: "episode",
        file,
        grandparentRatingKey: "show",
        parentIndex: n + 1,
        index: 1,
        viewCount: 1,
        lastViewedAt: old,
      });
      plex.history.push({ ratingKey: `e${n}`, accountID: 7, viewedAt: old });
    }
    expect(await listed()).toEqual(["Serie S1"]);
    expect((await watched.overview()).plex).toBe(true);
  });

  it("sagt es, wenn der Token den Verlauf nicht lesen darf", async () => {
    plex.owner = false;
    await expect(watched.overview(true)).rejects.toThrow(/gone_error_server/);
  });
});
