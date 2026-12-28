import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { partialOf, replaceFile } from "@namarr/core";
import {
  allItems,
  createJob,
  type Db,
  deletedOnPurpose,
  getLibraryFileByPath,
  insertItems,
  insertOperation,
  listLibraryFiles,
  listLibraryTitles,
  listOperations,
  openDatabase,
  removeLibraryFileByPath,
  saveCollection,
  setMovieDetails,
  setSettings,
  syncLibraryEpisodes,
  updateJob,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteBackups, listBackups } from "~/server/backups.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { LibraryService } from "~/server/library.server";
import { libraryCalendar } from "~/server/library-calendar.server";
import { recordNewVersion } from "~/server/tracks.server";
import { WatchedService } from "~/server/watched.server";
import { canGo } from "./can-go";
import { type FakeItem, FakeJellyfin, FakePlex, type Watch } from "./fake-media";

const fail = vi.hoisted(() => ({
  rename: undefined as ((from: string, to: string) => void) | undefined,
  /** A rename that never returns: the process died in it. */
  hang: undefined as ((from: string) => boolean) | undefined,
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const mocked = {
    ...real,
    rename: async (from: string, to: string) => {
      if (fail.hang?.(String(from))) await new Promise(() => {});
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
let watched: ReturnType<typeof canGo>;
let library: LibraryService;
/** namarr's time; a test may let it pass. */
let clock: number;
let jobs: JobService;
let refreshed: number;

const quiet = { info: () => {}, error: () => {} };

beforeEach(async () => {
  clock = NOW;
  fail.rename = undefined;
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-watched-")));
  [movies, tv] = [path.join(tmp, "movies"), path.join(tmp, "tv")];
  await fs.mkdir(movies);
  await fs.mkdir(tv);
  await fs.mkdir(path.join(tmp, "dl"));
  db = openDatabase(":memory:");
  setSettings(db, {
    folders: [
      { path: movies, name: "Movies", kind: "movies", default: true },
      { path: tv, name: "TV", kind: "series", default: true },
      { path: path.join(tmp, "dl"), name: "dl", kind: "folder" },
    ],
    libraryRefresh: [{ kind: "jellyfin", url: "http://media:8096", token: "secret-token" }],
  });
  jellyfin = new FakeJellyfin();
  refreshed = 0;
  const bus = new EventBus();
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
  watched = canGo(
    new WatchedService({
      db,
      bus,
      log: quiet,
      pathMap: [["/media", tmp]],
      inFileQueue: (work) => jobs.inFileQueue(work),
      settleFirst: () => jobs.settleFirst(),
      refresh: async () => void refreshed++,
      fetch: (url, init) => jellyfin.fetch(url, init),
      now: () => clock,
    }),
    db,
    () => clock,
  );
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

/** What the page gets once the choice of people was confirmed, which it asks for first. */
async function read() {
  const first = await watched.overview(true);
  if (!first.unchosen) return first;
  const users = first.users.filter((u) => u.chosen).map((u) => u.key);
  await watched.choose(users, first.mode);
  return watched.overview(true);
}

async function listed(category: "seen" | "never" = "seen", years = 1) {
  await read();
  const units = await watched.list(category, years);
  return units.map((u) => (u.season === null ? u.title : `${u.title} S${u.season}`));
}

/** As runtime() makes it; a second one stands for namarr after a restart. */
const service = () =>
  canGo(
    new WatchedService({
      db,
      bus: new EventBus(),
      log: quiet,
      pathMap: [],
      inFileQueue: (work) => work(),
      refresh: async () => {},
      fetch: (url, init) => jellyfin.fetch(url, init),
      now: () => clock,
    }),
    db,
    () => clock,
  );

const previewOf = async (category: "seen" | "never" = "seen") => {
  await read();
  const [unit] = await watched.list(category, 1);
  const [p] = await watched.preview([unit!.key]);
  if (!p || "refused" in p) throw new Error(p?.refused ?? "no preview");
  return p;
};
const names = (files: { path: string }[]) => files.map((f) => path.basename(f.path)).sort();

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
    await watched.choose(["jellyfin:media:8096:anna", "jellyfin:media:8096:ben"], "any");
    expect(await listed()).toEqual(["Nur Anna"]);
    await watched.choose(["jellyfin:media:8096:ben"], "all");
    expect(await listed()).toEqual([]);
    await watched.choose(["jellyfin:media:8096:anna"], "all");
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
    await watched.choose([], "all");
    expect(await watched.overview()).toMatchObject({ units: [], unmatched: 0 });
  });

  it("merkt sich Behaltenes und nimmt es zurück", async () => {
    await movie("Behalten", "1", seen());
    const [unit] = (await read()).units;
    await watched.keep(unit!.key);
    expect(await listed()).toEqual([]);
    expect(watched.kept()).toMatchObject([{ title: "Behalten", externalId: "1", season: -1 }]);
    watched.unkeep(watched.kept()[0]!);
    expect(await listed()).toEqual(["Behalten"]);
  });

  it("liest nur, mit Token im Header, und gibt keinen Schlüssel an die Oberfläche", async () => {
    await movie("Alt", "1", seen());
    const out = await read();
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
  const [unit] = watched.of((await read()).units, "seen");
  const [preview] = await watched.preview([unit!.key]);
  if (!preview || "refused" in preview) throw new Error(preview?.refused ?? "no preview");
  return preview;
}

const remove = (p: { key: string; signature: string }) => watched.remove([{ key: p.key, signature: p.signature }]);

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
    const o = await read();
    for (const u of o.units) {
      const [p] = await watched.preview([u.key]);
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
    // The rename arrives, and the process dies before it hears of it
    let reached!: () => void;
    const dead = new Promise<void>((r) => (reached = r));
    fail.hang = (from) => {
      renameSync(from, `${from}.namarr-bak-${NOW}`);
      reached();
      return true;
    };
    void service().remove([{ key: preview.key, signature: preview.signature }]);
    await dead;
    fail.hang = undefined;
    await service().recover();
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
        addedAt: at("2015-01-01"),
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
    await expect(read()).rejects.toThrow(/gone_error_server/);
  });
});

describe("Was nicht auf der Liste stehen darf", () => {
  it("„Eine Person reicht“ heißt: eine Person hat die ganze Staffel gesehen, nicht jede Folge irgendwer", async () => {
    await series("Geteilt", "1", [
      { season: 1, episode: 1, watch: { anna: { seen: true, at: LONG_AGO } } },
      { season: 1, episode: 2, watch: { ben: { seen: true, at: LONG_AGO } } },
    ]);
    await watched.choose(["jellyfin:media:8096:anna", "jellyfin:media:8096:ben"], "any");
    expect(await listed()).toEqual([]);
  });

  it("nennt auf einem frisch eingerichteten Server nichts „nie gesehen“, nur weil die Datei alt ist", async () => {
    // Jellyfin's DateCreated is the creation time of the file by default (UseFileCreationTimeForDateAdded), not the
    // day the server got it. All this server knows happened within the last month.
    await movie("Alte Datei", "1", undefined, { added: "2015-01-01T00:00:00.0000000Z" });
    await movie("Erster Abend", "2", seen(RECENT), { added: "2015-01-01T00:00:00.0000000Z" });
    expect(await listed("never", 2)).toEqual([]);
  });

  it("schlägt einen Film nicht vor, der früher gesehen und erst neulich wieder besorgt wurde", async () => {
    await movie("Wieder da", "1", seen(), { added: RECENT });
    expect(await listed()).toEqual([]);
  });

  it("lässt die neueste Staffel einer laufenden Anime-Serie stehen, die in namarr ein eigener Titel ist", async () => {
    const title = upsertLibraryTitle(db, {
      provider: "anidb",
      externalId: "77",
      kind: "series",
      title: "Anime 2",
      rootFolder: tv,
      seasonsAsEntries: true,
    });
    const file = await write(path.join(tv, "Anime 2", "Anime 2 - 01.mkv"));
    upsertLibraryFile(db, { titleId: title.id, path: file, size: 10, season: 1, episode: 1 });
    jellyfin.items.push(
      { id: "s", type: "Series", status: "Continuing" },
      { id: "e1", type: "Episode", path: "/elsewhere/s1e1.mkv", seriesId: "s", season: 1, episode: 1, watch: seen() },
      { id: "e2", type: "Episode", path: file, seriesId: "s", season: 2, episode: 1, watch: seen() },
    );
    expect(await listed()).toEqual([]);
  });

  it("achtet auch dort auf Folgen und Favoriten der Staffel, wie der Server sie zählt", async () => {
    const title = upsertLibraryTitle(db, {
      provider: "anidb",
      externalId: "77",
      kind: "series",
      title: "Anime 2",
      rootFolder: tv,
      seasonsAsEntries: true,
    });
    const file = await write(path.join(tv, "Anime 2", "Anime 2 - 01.mkv"));
    upsertLibraryFile(db, { titleId: title.id, path: file, size: 10, season: 1, episode: 1 });
    jellyfin.items.push(
      { id: "s", type: "Series", status: "Ended" },
      { id: "s2", type: "Season", seriesId: "s", season: 2, watch: { anna: { favorite: true } } },
      { id: "e2", type: "Episode", path: file, seriesId: "s", season: 2, episode: 1, watch: seen() },
      { id: "e3", type: "Episode", path: "/elsewhere/s2e2.mkv", seriesId: "s", season: 2, episode: 2 },
    );
    expect(await listed()).toEqual([]);
  });

  it("nennt keine Staffel „nie gesehen“, wenn von einer Folge nicht bekannt ist, seit wann sie da ist", async () => {
    await series("Unklar", "1", [
      { season: 1, episode: 1 },
      { season: 1, episode: 2 },
    ]);
    jellyfin.items.at(-1)!.added = "";
    expect(await listed("never", 1)).toEqual([]);
  });

  it("löscht nicht, wenn eine der gewählten Personen in der Antwort des Servers fehlt", async () => {
    await movie("Film", "1", { anna: { seen: true, at: LONG_AGO } });
    await watched.choose(["jellyfin:media:8096:anna", "jellyfin:media:8096:ben"], "all");
    expect(await listed()).toEqual([]);
    // Ben has not seen it; his account is not in the answer
    jellyfin.users = [{ id: "anna", name: "Anna" }];
    expect(await listed().catch(() => [])).toEqual([]);
  });

  it("vergisst die Personen eines Servers nicht still, wenn sich nur seine Adresse ändert", async () => {
    const second = { kind: "jellyfin" as const, url: "http://second:8096", token: "t2" };
    const first = { kind: "jellyfin" as const, url: "http://media:8096", token: "t1" };
    await movie("Film", "1", seen());
    // On the second server Ben watched it last month
    const other = new FakeJellyfin([{ ...jellyfin.items[0]!, watch: seen(RECENT) }]);
    const one = jellyfin.fetch;
    jellyfin.fetch = (url, init) => (new URL(url).host.startsWith("media") ? one(url, init) : other.fetch(url, init));
    setSettings(db, { libraryRefresh: [first, second] });
    const all = (await read()).users.map((u) => u.key);
    await watched.choose(all, "all");
    expect(await listed()).toEqual([]);
    setSettings(db, { libraryRefresh: [first, { ...second, url: "http://192.168.1.5:8096" }] });
    expect(await listed().catch(() => [])).toEqual([]);
  });

  it("liest weiter, wenn der Server zu einer vollen Seite keine Gesamtzahl nennt", async () => {
    const s = await series("Geliebt", "1", [{ season: 1, episode: 1, watch: seen() }]);
    expect(s.files).toHaveLength(1);
    const show = jellyfin.items.shift()!;
    for (let n = 0; n < 600; n++) jellyfin.items.push({ id: `x${n}`, type: "Movie", path: `/x/${n}.mkv` });
    // On the second page: an episode of the season nobody has seen, and the favourite
    jellyfin.items.push({ ...show, watch: { anna: { favorite: true } } });
    jellyfin.items.push({ id: "e2", type: "Episode", path: "/x/e2.mkv", seriesId: show.id, season: 1, episode: 2 });
    const two = await write(path.join(tv, "Geliebt", "Staffel 2", "Geliebt S02E01.mkv"));
    upsertLibraryFile(db, { titleId: s.title.id, path: two, size: 10, season: 2, episode: 1 });
    jellyfin.items.unshift({ id: "e21", type: "Episode", path: two, seriesId: show.id, season: 2, episode: 1 });
    const real = jellyfin.fetch;
    jellyfin.fetch = async (url, init) => {
      const res = await real(url, init);
      if (!url.includes("/Items")) return res;
      const { TotalRecordCount: _, ...body } = (await res.json()) as { TotalRecordCount: number };
      return new Response(JSON.stringify(body));
    };
    expect(await listed().catch(() => [])).toEqual([]);
  });
});

describe("Was mitgeht", () => {
  it("lässt das Poster der Serie liegen, wenn neben ihm nur eine Folge liegt und andere Staffeln bleiben", async () => {
    const s = await series("Serie", "1", [{ season: 2, episode: 1 }]);
    const single = await write(path.join(tv, "Serie", "Serie S01E01.mkv"));
    upsertLibraryFile(db, { titleId: s.title.id, path: single, size: 10, season: 1, episode: 1 });
    jellyfin.items.push({ id: "e1", type: "Episode", path: single, seriesId: "s1", season: 1, episode: 1, watch: seen() });
    for (const f of ["poster.jpg", "fanart.jpg"]) await write(path.join(tv, "Serie", f));
    expect(names((await previewOf()).files)).toEqual(["Serie S01E01.mkv"]);
  });

  it("nimmt den Trailer mit, auch wenn namarr ihn beim Umbenennen in die Bibliothek aufgenommen hat", async () => {
    const { title, file } = await movie("Film", "1", seen());
    const trailer = await write(file.replace(".mkv", "-trailer.mkv"));
    upsertLibraryFile(db, { titleId: title.id, path: trailer, size: 5 });
    expect(names((await previewOf()).files)).toEqual(["Film-trailer.mkv", "Film.mkv"]);
  });
});

describe("Abbruch mittendrin", () => {
  it("führt nach einem Absturz mitten in einer Staffel nur, was noch da ist", async () => {
    const s = await series("Serie", "1", [
      { season: 1, episode: 1, watch: seen() },
      { season: 1, episode: 2, watch: seen() },
      { season: 1, episode: 3, watch: seen() },
    ]);
    const p = await previewOf();
    // The process dies during the second rename: nothing of it runs on
    let reached!: () => void;
    const dead = new Promise<void>((r) => (reached = r));
    fail.hang = (from) => {
      if (!from.endsWith("E02.mkv")) return false;
      reached();
      return true;
    };
    void service().remove([{ key: p.key, signature: p.signature }]);
    await dead;
    fail.hang = undefined;
    await service().recover();
    expect(listOperations(db)).toMatchObject([{ action: "delete", fromPath: s.files[0] }]);
    expect(listLibraryFiles(db).map((f) => f.path)).toEqual([s.files[1], s.files[2]]);
  });

  it("holt den Film zurück oder sagt, dass er weg ist, wenn das Verschieben gelang und trotzdem einen Fehler meldet", async () => {
    // A network drive: the rename arrived, its answer was lost, the repeated one says ENOENT
    const { file } = await movie("Film", "1", seen());
    await write(file.replace(".mkv", ".de.srt"));
    const p = await previewOf();
    const { renameSync } = await import("node:fs");
    fail.rename = (from, to) => {
      if (!from.endsWith("Film.mkv")) return;
      renameSync(from, to);
      throw Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" });
    };
    const [result] = await watched.remove([{ key: p.key, signature: p.signature }]);
    fail.rename = undefined;
    const back = await fs.stat(file).then(
      () => true,
      () => false,
    );
    expect(back || result!.status === "deleted" || result!.reason?.includes("gone_error_half")).toBe(true);
  });
});

describe("Plex: Lücken in der Antwort", () => {
  const plexWith = (history: object[], change: (c: Record<string, unknown>) => void = () => {}) => {
    const plex = new FakePlex();
    plex.history = history as typeof plex.history;
    setSettings(db, { libraryRefresh: [{ kind: "plex", url: "http://media:32400", token: "t" }] });
    jellyfin.fetch = async (url, init) => {
      const body = (await (await plex.fetch(url, init)).json()) as { MediaContainer: Record<string, unknown> };
      change(body.MediaContainer);
      return new Response(JSON.stringify(body));
    };
    return plex;
  };
  const at = (iso: string) => Date.parse(iso) / 1000;

  it("liest den Verlauf weiter, wenn zu einer vollen Seite die Gesamtzahl fehlt", async () => {
    const { file } = await movie("Ben kennt ihn", "1");
    const others = Array.from({ length: 500 }, () => ({ ratingKey: "999", accountID: 7, viewedAt: at("2026-11-01T00:00:00Z") }));
    const plex = plexWith([...others, { ratingKey: "1", accountID: 7, viewedAt: at("2026-10-01T00:00:00Z") }], (c) => delete c.totalSize);
    plex.items.push({ ratingKey: "1", type: "movie", file, guids: ["tmdb://1"], addedAt: at("2015-01-01T00:00:00Z") });
    expect(await listed("never", 2).catch(() => [])).toEqual([]);
  });
});

/** Each turns red when its line is taken out. */
describe("Schutz beim Lesen und Verschieben", () => {
  const fill = (count: number) => {
    for (let n = 0; n < count; n++) jellyfin.items.unshift({ id: `x${n}`, type: "Movie", path: `/x/${n}.mkv` });
  };

  it("liest alle Seiten", async () => {
    await movie("Hinten", "1", seen());
    fill(1100);
    expect(await listed()).toEqual(["Hinten"]);
  });

  it("nennt nichts, wenn der Server weniger schickt, als er zählt", async () => {
    await movie("Film", "1", seen());
    const real = jellyfin.fetch;
    jellyfin.fetch = async (url, init) => {
      const body = (await (await real(url, init)).json()) as { TotalRecordCount?: number };
      if (body.TotalRecordCount) body.TotalRecordCount += 1;
      return new Response(JSON.stringify(body));
    };
    await expect(read()).rejects.toThrow(/gone_error_answer/);
  });

  it("lässt einen Eintrag weg, der nach IDs zu zwei Titeln gehören kann", async () => {
    for (const [provider, externalId] of [
      ["tmdb", "1"],
      ["tvdb", "5"],
    ] as const) {
      const file = await write(path.join(movies, provider, "Film.mkv"));
      const title = upsertLibraryTitle(db, { provider, externalId, kind: "movie", title: provider, rootFolder: movies });
      upsertLibraryFile(db, { titleId: title.id, path: file, size: 10 });
    }
    jellyfin.items.push({ id: "m", type: "Movie", path: "/other/film.mkv", ids: { Tmdb: "1", Tvdb: "5" }, watch: seen() });
    expect(await listed()).toEqual([]);
  });

  it("lässt beide Staffeln weg, wenn eine Datei Folgen aus beiden enthält", async () => {
    const s = await series("Serie", "1", [{ season: 1, episode: 1, watch: seen() }]);
    const file = await write(path.join(tv, "Serie", "Doppel.mkv"));
    upsertLibraryFile(db, { titleId: s.title.id, path: file, size: 10, season: 1, episode: 2, episodes: ["1x2", "2x1"] });
    jellyfin.items.push({ id: "d", type: "Episode", path: file, seriesId: "s1", season: 1, episode: 2, watch: seen() });
    expect(await listed()).toEqual([]);
  });

  it("legt nie eine Datei über eine Sicherung, die schon so heißt", async () => {
    const { file } = await movie("Film", "1", seen());
    const p = await previewOf();
    await write(`${file}.namarr-bak-${NOW}`, "ältere Sicherung");
    const [result] = await watched.remove([{ key: p.key, signature: p.signature }]);
    expect(result).toMatchObject({ status: "deleted" });
    expect(await fs.readFile(`${file}.namarr-bak-${NOW}`, "utf8")).toBe("ältere Sicherung");
  });
});

describe("Absichtlich Gelöschtes fehlt nicht", () => {
  const library = () =>
    new LibraryService({
      db,
      bus: new EventBus(),
      jobs,
      provider: () => undefined,
      log: { ...quiet, warn: () => {} } as never,
    });
  const delete_ = async () => remove(await firstUnit());

  it("zählt eine gelöschte Staffel nicht als fehlende Folgen, bis Rückgängig sie zurückholt", async () => {
    const s = await series("Serie", "1", [
      { season: 1, episode: 1, watch: seen() },
      { season: 2, episode: 1 },
    ]);
    syncLibraryEpisodes(db, s.title.id, [
      { season: 1, episode: 1, airDate: "2020-01-01" },
      { season: 2, episode: 1, airDate: "2021-01-01" },
    ]);
    const [result] = await delete_();
    const today = new Date(NOW);
    expect(library().listOverview(today)).toMatchObject([{ missingCount: 0, totalEpisodes: 1 }]);
    const detail = library().getTitleDetail(s.title.id, today)!;
    expect(detail.seasons.map((x) => x.missingCount)).toEqual([0, 0]);
    expect(libraryCalendar(db, "2019-12-01", "2020-02-01").episodes).toEqual([]);
    await jobs.undo({ operationIds: result!.operationIds });
    expect(library().listOverview(today)).toMatchObject([{ missingCount: 0, totalEpisodes: 2 }]);
  });

  it("führt einen gelöschten Film in seiner Filmreihe nicht als fehlend", async () => {
    await movie("Teil 1", "1", seen());
    await movie("Teil 2", "2", seen(RECENT));
    const parts = ["1", "2"].map((id) => ({ id, title: `Teil ${id}`, releaseDate: "2010-01-01" }));
    saveCollection(db, { id: "c", name: "Reihe", parts }, new Date(NOW));
    for (const t of listLibraryTitles(db)) setMovieDetails(db, t, { collectionId: "c", runtime: null, tmdbId: null }, new Date(NOW));
    expect(library().listFilmSeries(new Date(NOW))).toMatchObject([{ missing: 0 }]);
    const [result] = await delete_();
    expect(library().listFilmSeries(new Date(NOW))).toMatchObject([{ missing: 0, films: [{ id: "2" }] }]);
    await jobs.undo({ operationIds: result!.operationIds });
    expect(library().listFilmSeries(new Date(NOW))[0]!.films).toHaveLength(2);
  });
});

describe("Was man nicht weiß", () => {
  const unit = async () => (await read()).units;

  it("sagt, wer neu am Server ist, und zählt die Person nicht still mit", async () => {
    await movie("Film", "1", { anna: { seen: true, at: LONG_AGO }, ben: { seen: true, at: LONG_AGO } });
    await read();
    await watched.choose(["jellyfin:media:8096:anna", "jellyfin:media:8096:ben"], "all");
    jellyfin.users.push({ id: "cleo", name: "Cleo" });
    const o = await read();
    expect(o).toMatchObject({ newUsers: ["Cleo"], stale: false });
    expect(o.users.find((u) => u.name === "Cleo")).toMatchObject({ chosen: false });
  });

  it("löscht nichts, wenn inzwischen eine gewählte Person fehlt", async () => {
    const { file } = await movie("Film", "1", seen());
    await watched.choose(["jellyfin:media:8096:anna", "jellyfin:media:8096:ben"], "all");
    const p = await firstUnit();
    jellyfin.users = [{ id: "anna", name: "Anna" }];
    expect(await remove(p)).toMatchObject([{ status: "skipped", reason: expect.stringContaining("gone_skip_people") }]);
    expect((await read()).stale).toBe(true);
    await expect(fs.stat(file)).resolves.toBeDefined();
  });

  it("zählt gesperrte Konten nicht, solange niemand gewählt hat", async () => {
    await movie("Film", "1", { anna: { seen: true, at: LONG_AGO } });
    const real = jellyfin.fetch;
    jellyfin.fetch = async (url, init) => {
      if (!url.endsWith("/Users")) return real(url, init);
      const users = (await (await real(url, init)).json()) as { Name: string; Policy: { IsDisabled: boolean } }[];
      for (const u of users) u.Policy.IsDisabled = u.Name === "Ben";
      return new Response(JSON.stringify(users));
    };
    expect(await listed()).toEqual(["Film"]);
  });

  it("nennt nichts, wozu der Server zu einer Person nichts oder nur die Hälfte sagt", async () => {
    await movie("Film", "1", seen());
    const real = jellyfin.fetch;
    for (const drop of ["Played", "PlayCount", "IsFavorite", "PlaybackPositionTicks", "UserData"]) {
      jellyfin.fetch = async (url, init) => {
        const res = await real(url, init);
        if (!url.includes("userId=ben")) return res;
        const body = (await res.json()) as { Items: { UserData?: Record<string, unknown> }[] };
        for (const i of body.Items) {
          if (drop === "UserData") delete i.UserData;
          else delete i.UserData![drop];
        }
        return new Response(JSON.stringify(body));
      };
      expect(await unit().catch(() => []), drop).toEqual([]);
    }
  });

  it("nennt bei Emby das Datum des letzten Ansehens ausdrücklich und ohne es nichts", async () => {
    setSettings(db, { libraryRefresh: [{ kind: "emby", url: "http://media:8096", token: "k" }] });
    await movie("Film", "1", { anna: { seen: true }, ben: { seen: true } });
    expect(await listed()).toEqual([]);
    expect(await listed("never", 1)).toEqual([]);
    const items = jellyfin.calls.find((c) => c.url.pathname.endsWith("/Items"))!;
    expect(items.url.searchParams.get("Fields")).toContain("UserDataLastPlayedDate");
    expect(items.url.searchParams.get("CollapseBoxSetItems")).toBe("false");
  });

  it("überspringt, was namarr gerade bearbeitet", async () => {
    const { file } = await movie("Film", "1", seen());
    const p = await firstUnit();
    const job = createJob(db, { kind: "manual", sourcePaths: [movies], config: { mode: "media", action: "test", conflictPolicy: "skip" } });
    insertItems(db, [{ jobId: job.id, sourcePath: file, state: "ready" }]);
    updateJob(db, job.id, { status: "executing" });
    expect(await remove(p)).toMatchObject([{ status: "skipped", reason: expect.stringContaining("gone_skip_busy") }]);
    await expect(fs.stat(file)).resolves.toBeDefined();
  });

  it("zeigt ältere Sicherungen des Films in der Vorschau, und sie bleiben danach nicht „letzte Kopie“", async () => {
    const { file } = await movie("Film", "1", seen());
    const old = `${file}.namarr-bak-5`;
    await write(old);
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "move",
      fromPath: "/downloads/neu.mkv",
      toPath: file,
      size: 10,
      inode: (await fs.stat(file)).ino,
      backupPath: old,
      createdDirs: [],
      executedAt: new Date(0),
    });
    const p = await firstUnit();
    expect(p.older).toEqual([{ path: old, size: expect.any(Number), goes: true }]);
    await remove(p);
    await deleteBackups(db, {
      operationIds: listOperations(db)
        .filter((o) => o.action === "delete")
        .map((o) => o.id),
    });
    expect(await listBackups(db)).toMatchObject([{ path: old, replaced: true }]);
  });

  it("sagt verständlich, wenn der Name für die Sicherung zu lang ist", async () => {
    const { file } = await movie("Film", "1", seen());
    const p = await firstUnit();
    fail.rename = () => {
      throw Object.assign(new Error("ENAMETOOLONG: name too long"), { code: "ENAMETOOLONG" });
    };
    expect(await remove(p)).toMatchObject([{ reason: expect.stringContaining("gone_skip_name") }]);
    await expect(fs.stat(file)).resolves.toBeDefined();
  });
});

describe("Plex: was nicht sicher ist", () => {
  const at = (iso: string) => Date.parse(iso) / 1000;
  const setUp = async () => {
    const plex = new FakePlex();
    setSettings(db, { libraryRefresh: [{ kind: "plex", url: "http://media:32400", token: "t" }] });
    const { file } = await movie("Nie", "1");
    jellyfin.items.length = 0;
    plex.items.push({ ratingKey: "1", type: "movie", file, guids: ["tmdb://1"], addedAt: at("2015-01-01T00:00:00Z") });
    plex.history.push({ ratingKey: "1", accountID: 0, viewedAt: at("2016-01-01T00:00:00Z") });
    jellyfin.fetch = plex.fetch;
    return plex;
  };

  it("nennt nichts „nie gesehen“, wenn der Verlauf Einträge ohne Film kennt, etwa nach neuem ratingKey", async () => {
    const plex = await setUp();
    expect(await listed("never", 2)).toEqual(["Nie"]);
    plex.history.push({ ratingKey: "old-key", accountID: 7, viewedAt: at("2024-01-01T00:00:00Z") });
    expect(await listed("never", 2)).toEqual([]);
    expect((await watched.overview()).neverOff).toBe(true);
  });

  it("nennt nichts, wenn der Server weniger schickt, als er zählt", async () => {
    await setUp();
    const real = jellyfin.fetch;
    jellyfin.fetch = async (url, init) => {
      const body = (await (await real(url, init)).json()) as { MediaContainer: { totalSize?: number } };
      if (body.MediaContainer.totalSize) body.MediaContainer.totalSize += 1;
      return new Response(JSON.stringify(body));
    };
    await expect(read()).rejects.toThrow(/gone_error_answer/);
  });
});

/** One episode more of the series "s" on the server. */
async function episode(titleId: number, season: number, n: number, watch?: Record<string, Watch>) {
  const file = await write(path.join(tv, "Serie", `Staffel ${season}`, `Serie S0${season}E0${n}.mkv`));
  upsertLibraryFile(db, { titleId, path: file, size: 10, season, episode: n });
  jellyfin.items.push({ id: `e${season}-${n}`, type: "Episode", path: file, seriesId: "s", season, episode: n, watch });
  return file;
}

/** Previews and deletes the only entry of the list. */
async function deleteOnly() {
  // As if namarr did all this long ago: what it put there lately counts as new and is protected
  db.$client.exec("UPDATE operations SET executed_at = 0 WHERE action <> 'delete'");
  const units = watched.of((await read()).units, "seen");
  expect(units).toHaveLength(1);
  const [p] = await watched.preview([units[0]!.key]);
  if (!p || "refused" in p) throw new Error(p?.refused ?? "no preview");
  return (await watched.remove([{ key: p.key, signature: p.signature }], p.backupDays))[0]!;
}

describe("Sicherungen nach „Kann weg“", () => {
  it("die letzte Kopie eines anderen Films bleibt, auch wenn die Datei gelöscht wird, die sie einmal ersetzt hat", async () => {
    const run = async (source: string, match?: { id: string; kind: "movie" }) => {
      const job = await jobs.create({
        paths: [source],
        config: { mode: "media", action: "test", conflictPolicy: "skip", targets: { movie: movies } },
      });
      await jobs.idle();
      await jobs.updateItem(allItems(db, job.id)[0]!.id, { match, approve: true });
      await jobs.executeNow(job.id, { action: "move", conflictPolicy: "overwrite" });
      return allItems(db, job.id)[0]!;
    };
    // A file that really is The Matrix was taken for Dune, replaced it, and then got its right name
    await run(await write(path.join(tmp, "dl", "Dune.2021.1080p.mkv"), "der echte Film Dune"));
    const wrong = await run(await write(path.join(tmp, "dl", "Dune.2021.720p.mkv"), "in Wahrheit The Matrix"));
    const matrix = (await run(wrong.targetPath!, { id: "603", kind: "movie" })).targetPath!;
    const [dune] = await listBackups(db);
    expect(dune).toMatchObject({ replaced: false });

    // The Matrix was watched long ago and goes
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "603", kind: "movie", title: "The Matrix", rootFolder: movies });
    upsertLibraryFile(db, { titleId: title.id, path: matrix, size: 10 });
    jellyfin.items.push({ id: "m", type: "Movie", path: matrix, ids: { Tmdb: "603" }, watch: seen() });
    expect(await deleteOnly()).toMatchObject({ status: "deleted" });

    // Nobody deleted Dune: "delete all" and the retention leave its last copy alone
    await jobs.deleteBackups({ olderThanDays: 0 });
    expect(await fs.readFile(dune!.path, "utf8").catch(() => "gelöscht")).toBe("der echte Film Dune");
  });
});

describe("Große Mediatheken", () => {
  it("löscht auch, wenn der Server für 40.000 Folgen länger als eine Minute zum Antworten braucht", async () => {
    await movie("Film", "1", seen());
    for (let n = 0; n < 40_000; n++) jellyfin.items.push({ id: `x${n}`, type: "Episode", path: `/x/${n}.mkv` });
    // One second per page; the people are read side by side, so only one of them counts
    const real = jellyfin.fetch;
    jellyfin.fetch = (url, init) => {
      if (url.includes("userId=anna")) clock += 1000;
      return real(url, init);
    };
    // Nothing else is running: the answer is as fresh as it can be
    expect(await deleteOnly()).toMatchObject({ status: "deleted" });
  }, 60_000);
});

describe("Absichtlich Gelöschtes fehlt nicht, Neues schon", () => {
  /** Season 2 of a series that had ended was deleted, season 1 is still there. */
  async function deletedSeason() {
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "series", title: "Serie", rootFolder: tv });
    jellyfin.items.push({ id: "s", type: "Series", ids: { Tmdb: "1" }, status: "Ended" });
    await episode(title.id, 1, 1);
    const file = await episode(title.id, 2, 1, seen());
    const aired = [
      { season: 1, episode: 1, airDate: "2020-01-01" },
      { season: 2, episode: 1, airDate: "2021-01-01" },
    ];
    syncLibraryEpisodes(db, title.id, aired);
    expect(await deleteOnly()).toMatchObject({ status: "deleted", season: 2 });
    return { title, file, aired };
  }

  it("meldet eine Folge als fehlend, die erst nach dem Löschen der Staffel erscheint", async () => {
    const { title, aired } = await deletedSeason();
    // The series goes on after all
    syncLibraryEpisodes(db, title.id, [...aired, { season: 2, episode: 2, airDate: "2027-01-15" }]);
    expect(libraryCalendar(db, "2027-01-01", "2027-01-31").episodes).toMatchObject([{ season: 2, episode: 2 }]);
    const later = new Date("2027-02-01T00:00:00Z");
    // Only the new one, not the deleted one
    expect(library.listOverview(later)).toMatchObject([{ missingCount: 1 }]);
    expect(library.getTitleDetail(title.id, later)!.seasons.map((s) => s.missingCount)).toEqual([0, 1]);
  });

  it("meldet eine Staffel wieder als fehlend, die nach dem Löschen neu besorgt wurde und dann verschwand", async () => {
    const { title, file } = await deletedSeason();
    // Fetched again some days later: it is wanted now. Then the file is lost
    upsertLibraryFile(db, { titleId: title.id, path: file, size: 10, season: 2, episode: 1 });
    expect(library.listOverview(new Date(NOW))).toMatchObject([{ missingCount: 0, totalEpisodes: 2 }]);
    removeLibraryFileByPath(db, file);
    expect(library.listOverview(new Date(NOW))).toMatchObject([{ missingCount: 1 }]);
  });
});

describe("Personen", () => {
  it("nennt neue Personen auch, wenn die erste Auswahl gleich nach einem Neustart kam", async () => {
    await movie("Film", "1", seen());
    await read();
    // The page is still open while namarr restarts; then the person ticks
    watched = service();
    await watched.choose(["jellyfin:media:8096:anna", "jellyfin:media:8096:ben"], "all");
    await read();
    jellyfin.users.push({ id: "cleo", name: "Cleo" });
    expect((await read()).newUsers).toEqual(["Cleo"]);
  });
});

describe("Schutz, den jeweils nur eine Zeile hält", () => {
  /** Season 1 of its own in namarr, season 2 of an ended series on the server. */
  async function anime(...more: FakeItem[]) {
    const title = upsertLibraryTitle(db, {
      provider: "anidb",
      externalId: "77",
      kind: "series",
      title: "Anime 2",
      rootFolder: tv,
      seasonsAsEntries: true,
    });
    const file = await write(path.join(tv, "Anime 2", "Anime 2 - 01.mkv"));
    upsertLibraryFile(db, { titleId: title.id, path: file, size: 10, season: 1, episode: 1 });
    jellyfin.items.push(
      { id: "s", type: "Series", status: "Ended" },
      { id: "e2", type: "Episode", path: file, seriesId: "s", season: 2, episode: 1, watch: seen() },
      ...more,
    );
  }

  it("Anime: eine alte, ganz gesehene Staffel einer laufenden Serie steht auf der Liste", async () => {
    await anime({ id: "e31", type: "Episode", path: "/elsewhere/s3e1.mkv", seriesId: "s", season: 3, episode: 1 });
    jellyfin.items.find((i) => i.id === "s")!.status = "Continuing";
    expect(await listed()).toEqual(["Anime 2 S1"]);
  });

  it("Anime: allein der Favorit an der Staffel des Servers hält sie", async () => {
    await anime({ id: "s2", type: "Season", seriesId: "s", season: 2, watch: { anna: { favorite: true } } });
    expect(await listed()).toEqual([]);
  });

  it("Anime: allein eine ungesehene Folge in der Staffel des Servers hält sie", async () => {
    await anime({ id: "e3", type: "Episode", path: "/elsewhere/s2e2.mkv", seriesId: "s", season: 2, episode: 2 });
    expect(await listed()).toEqual([]);
  });

  it("lässt weg, was der Server zu einer anderen Staffel zählt als namarr", async () => {
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "series", title: "Serie", rootFolder: tv });
    jellyfin.items.push({ id: "s", type: "Series", ids: { Tmdb: "1" }, status: "Ended" });
    await episode(title.id, 1, 1, seen());
    jellyfin.items.at(-1)!.season = 2;
    expect(await listed()).toEqual([]);
  });

  it("löscht nichts mit einer Antwort, die in der Warteschlange alt geworden ist", async () => {
    const { file } = await movie("Film", "1", seen());
    const [unit] = (await read()).units;
    const [p] = await watched.preview([unit!.key]);
    let free!: () => void;
    // A long rename holds the queue
    const busy = jobs.inFileQueue(() => new Promise<void>((r) => (free = r)));
    const removing = watched.remove([{ key: p!.key, signature: (p as { signature: string }).signature }]);
    await new Promise((r) => setTimeout(r, 50));
    clock += 10 * 60_000;
    free();
    await busy;
    expect(await removing).toMatchObject([{ status: "skipped", reason: expect.stringContaining("gone_skip_stale") }]);
    await expect(fs.stat(file)).resolves.toBeDefined();
    expect(listOperations(db)).toEqual([]);
  });

  it("löscht nichts, wenn sich die Auswahl ändert, während die Löschung wartet", async () => {
    const { file } = await movie("Film", "1", seen());
    const [unit] = (await read()).units;
    const [p] = await watched.preview([unit!.key]);
    let free!: () => void;
    const busy = jobs.inFileQueue(() => new Promise<void>((r) => (free = r)));
    const removing = watched.remove([{ key: p!.key, signature: (p as { signature: string }).signature }]);
    await new Promise((r) => setTimeout(r, 50));
    await watched.choose([], "all");
    free();
    await busy;
    expect(await removing).toMatchObject([{ status: "skipped" }]);
    await expect(fs.stat(file)).resolves.toBeDefined();
  });
});

describe("Nur die Datei, die eine Sicherung ersetzt hat, nimmt ihr beim Löschen den Schutz", () => {
  /** A film that replaced an older file, as a job notes it. */
  async function replacedFilm(noted: { inode?: number; executedAt?: Date } = {}) {
    const { file, title } = await movie("Film", "1", seen());
    const old = await write(`${file}.namarr-bak-5`, "die ältere Fassung");
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "move",
      fromPath: "/downloads/neu.mkv",
      toPath: file,
      size: 10,
      inode: noted.inode ?? (await fs.stat(file)).ino,
      backupPath: old,
      createdDirs: [],
      // Long ago: what namarr put there lately would count as newly added and be protected
      executedAt: noted.executedAt ?? new Date(NOW - 3000 * 86_400_000),
    });
    return { file, title, old };
  }
  const older = async (old: string) => (await listBackups(db)).find((b) => b.path === old)!;
  const clean = () => jobs.deleteBackups({ olderThanDays: 0 });

  it("genau sie gelöscht: die ältere geht nach der zugesagten Zeit mit, gerechnet ab dem Löschen", async () => {
    const { old } = await replacedFilm();
    setSettings(db, { backupDays: 30 });
    const p = await firstUnit();
    expect(p.older).toMatchObject([{ path: old, goes: true }]);
    expect(await watched.remove([{ key: p.key, signature: p.signature }], 30)).toMatchObject([{ status: "deleted" }]);
    const day = 86_400_000;
    await deleteBackups(db, { olderThanDays: 30 }, clock + 29 * day);
    await expect(fs.stat(old)).resolves.toBeDefined();
    await deleteBackups(db, { olderThanDays: 30 }, clock + 31 * day);
    await expect(fs.stat(old)).rejects.toThrow();
  });

  it("eine andere Datei unter demselben Namen nimmt ihr den Schutz nicht", async () => {
    const { old } = await replacedFilm({ inode: 1 });
    const p = await firstUnit();
    expect(p.older).toMatchObject([{ path: old, goes: false }]);
    await remove(p);
    expect(await older(old)).toMatchObject({ replaced: false });
    await clean();
    await expect(fs.stat(old)).resolves.toBeDefined();
  });

  it("zurückgeholt und dann von außen gelöscht: die ältere ist wieder die letzte Kopie", async () => {
    const { file, old } = await replacedFilm();
    await remove(await firstUnit());
    await jobs.undo({
      operationIds: listOperations(db)
        .filter((o) => o.action === "delete")
        .map((o) => o.id),
    });
    await fs.rm(file);
    expect(await older(old)).toMatchObject({ replaced: false });
    await clean();
    await expect(fs.stat(old)).resolves.toBeDefined();
  });

  it("ein nur vorgemerktes Löschen nimmt ihr den Schutz nicht", async () => {
    const { file, old } = await replacedFilm();
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "delete",
      fromPath: file,
      toPath: `${file}.namarr-bak-9`,
      size: 10,
      inode: (await fs.stat(file)).ino,
      backupPath: `${file}.namarr-bak-9`,
      createdDirs: [],
      executedAt: new Date(0),
      undoneAt: new Date(0),
    });
    await fs.rm(file);
    expect(await older(old)).toMatchObject({ replaced: false });
  });

  it("eine Kette von Ersetzungen geht mit, wenn die letzte gelöscht wird", async () => {
    const { file, old } = await replacedFilm({ inode: 1 });
    // Replaced once more; this one is the file that is there now
    const second = await write(`${file}.namarr-bak-6`, "die mittlere Fassung");
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "move",
      fromPath: "/downloads/neuer.mkv",
      toPath: file,
      size: 10,
      inode: (await fs.stat(file)).ino,
      backupPath: second,
      createdDirs: [],
      executedAt: new Date(NOW - 2999 * 86_400_000),
    });
    await remove(await firstUnit());
    await clean();
    await expect(fs.stat(old)).rejects.toThrow();
    await expect(fs.stat(second)).rejects.toThrow();
  });
});

describe("Zuordnung, je ein Grund", () => {
  const eps = (i: FakeItem) => i.type === "Episode";

  it("lässt eine Staffel weg, deren Folgen der Server auf zwei Staffeln verteilt", async () => {
    const title = upsertLibraryTitle(db, {
      provider: "anidb",
      externalId: "7",
      kind: "series",
      title: "Anime",
      rootFolder: tv,
      seasonsAsEntries: true,
    });
    jellyfin.items.push({ id: "s", type: "Series", status: "Ended" });
    for (const [n, season] of [
      [1, 1],
      [2, 2],
    ] as const) {
      const file = await write(path.join(tv, "Anime", `Anime - 0${n}.mkv`));
      upsertLibraryFile(db, { titleId: title.id, path: file, size: 10, season: 1, episode: n });
      jellyfin.items.push({ id: `e${n}`, type: "Episode", path: file, seriesId: "s", season, episode: n, watch: seen() });
    }
    expect(await listed()).toEqual([]);
    for (const i of jellyfin.items.filter(eps)) i.season = 1;
    expect(await listed()).toEqual(["Anime S1"]);
  });

  it("lässt eine Folge ohne Serie auf dem Server weg", async () => {
    await series("Serie", "1", [{ season: 1, episode: 1, watch: seen() }]);
    jellyfin.items = jellyfin.items.filter(eps);
    expect(await listed()).toEqual([]);
  });

  it("verlangt bei zwei Servern, dass jede Person auf ihrem Server die Folge hat", async () => {
    setSettings(db, {
      libraryRefresh: [
        { kind: "jellyfin", url: "http://media:8096", token: "a" },
        { kind: "jellyfin", url: "http://zwei:8096", token: "b" },
      ],
    });
    const other = new FakeJellyfin();
    const first = jellyfin;
    watched = canGo(
      new WatchedService({
        db,
        bus: new EventBus(),
        log: quiet,
        pathMap: [],
        inFileQueue: (work) => work(),
        refresh: async () => {},
        fetch: (url, init) => (url.startsWith("http://zwei") ? other : first).fetch(url, init),
        now: () => clock,
      }),
      db,
      () => clock,
    );
    await series("Serie", "1", [
      { season: 1, episode: 1, watch: seen() },
      { season: 1, episode: 2, watch: seen() },
    ]);
    other.items = first.items.map((i) => ({ ...i }));
    expect(await listed()).toEqual(["Serie S1"]);
    // The second server does not have the second episode: its people never saw it
    other.items = other.items.filter((i) => i.id !== "e1-1-2");
    expect(await listed()).toEqual([]);
  });
});

describe("Vor der ersten Bestätigung und nach geänderter Aufbewahrung", () => {
  it("nennt und löscht nichts, bevor die Personen einmal bestätigt sind", async () => {
    await movie("Film", "1", seen());
    expect(await watched.overview(true)).toMatchObject({ unchosen: true, units: [], unmatched: 0 });
    const users = (await watched.overview()).users;
    expect(users.map((u) => u.chosen)).toEqual([true, true]);
    await watched.choose(
      users.map((u) => u.key),
      "all",
    );
    expect(await watched.overview()).toMatchObject({ unchosen: false, units: [{ title: "Film" }] });
  });

  it("löscht nicht, wenn die Aufbewahrung eine andere ist als die in der Vorschau", async () => {
    const { file } = await movie("Film", "1", seen());
    const p = await firstUnit();
    expect(p.backupDays).toBeUndefined();
    setSettings(db, { backupDays: 30 });
    expect(await remove(p)).toMatchObject([{ status: "skipped", reason: expect.stringContaining("gone_skip_retention") }]);
    await expect(fs.stat(file)).resolves.toBeDefined();
    expect((await firstUnit()).backupDays).toBe(30);
  });

  it("sagt das von Plex nur, solange dessen Personen gewählt sind", async () => {
    setSettings(db, {
      libraryRefresh: [
        { kind: "jellyfin", url: "http://media:8096", token: "a" },
        { kind: "plex", url: "http://media:32400", token: "b" },
      ],
    });
    const plex = new FakePlex();
    const first = jellyfin;
    jellyfin = { fetch: (url: string, init: RequestInit) => (url.includes(":32400") ? plex : first).fetch(url, init) } as FakeJellyfin;
    watched = service();
    expect((await read()).plex).toBe(true);
    await watched.choose(["jellyfin:media:8096:anna"], "all");
    expect((await watched.overview()).plex).toBe(false);
  });
});

describe("Ein gelöschter Film, der wiederkommt", () => {
  it("gilt wieder als gewollt, sobald eine Datei von ihm in der Mediathek liegt", async () => {
    const { file, title } = await movie("Film", "1", seen());
    await deleteOnly();
    expect([...deletedOnPurpose(db).films]).toEqual(["1"]);
    // Fetched again, as a title of its own: the old one went with its last file
    const again = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "movie", title: "Film", rootFolder: movies });
    expect(again.id).not.toBe(title.id);
    upsertLibraryFile(db, { titleId: again.id, path: file, size: 10 });
    removeLibraryFileByPath(db, file);
    expect([...deletedOnPurpose(db).films]).toEqual([]);
  });
});

describe("Untertitel mit angepassten Zeiten", () => {
  it("geht mit dem Film beiseite und kommt wieder, danach lassen sich auch die alten Zeiten holen", async () => {
    const { file } = await movie("Film", "1", seen());
    const srt = file.replace(".mkv", ".de.srt");
    await write(srt, "old times");
    await fs.writeFile(partialOf(srt), "new times");
    const digest = createHash("sha256").update("new times").digest("hex");
    const retimed = { digest, shift: { offsetMs: 1000, scale: 1 } };
    recordNewVersion(db, await replaceFile(srt, partialOf(srt), { retimed }));
    const [result] = await remove(await firstUnit());
    expect(result!.status).toBe("deleted");
    expect(await fs.access(srt).catch(() => "weg")).toBe("weg");
    expect((await jobs.undo({ operationIds: result!.operationIds! })).failed).toEqual([]);
    expect(await fs.readFile(srt, "utf8")).toBe("new times");
    const op = listOperations(db, {}).find((o) => o.action === "retime")!;
    expect((await jobs.undo({ operationIds: [op.id] })).failed).toEqual([]);
    expect(await fs.readFile(srt, "utf8")).toBe("old times");
  });
});
