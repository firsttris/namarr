import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  addConversion,
  type Db,
  dismissQuasarrWish,
  getLibraryFileByPath,
  getSettings,
  insertOperation,
  listKeeps,
  listOperations,
  openDatabase,
  replaceImdbRatings,
  saveChecksum,
  saveCollection,
  saveOmdbRating,
  setConversion,
  setFileMedia,
  setFilmInfo,
  setMovieDetails,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
  upsertQuasarrDownload,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { estimatedSize } from "~/lib/library-savings";
import { CleanupService } from "~/server/cleanup.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { LibraryService } from "~/server/library.server";
import { WatchedService } from "~/server/watched.server";
import { type FakeItem, FakeJellyfin, type Watch } from "./fake-media";

const fail = vi.hoisted(() => ({
  rename: undefined as ((from: string) => void) | undefined,
  /** Another path that is the same file on the disk, as a second mount of a folder shows it. */
  same: undefined as { path: string; as: string } | undefined,
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const mocked = {
    ...real,
    rename: async (from: string, to: string) => {
      fail.rename?.(String(from));
      return real.rename(from, to);
    },
    stat: (file: string) => real.stat(fail.same?.path === String(file) ? fail.same.as : file),
  };
  return { ...mocked, default: mocked };
});

const NOW = Date.parse("2026-12-01T00:00:00Z");
const LONG_AGO = "2023-05-01T20:00:00.0000000Z";
const RECENT = "2026-11-01T20:00:00.0000000Z";
const seen = (at = LONG_AGO): Record<string, Watch> => ({ anna: { seen: true, at }, ben: { seen: true, at } });
const SIGN: FakeItem = { id: "sign", type: "Movie", path: "/elsewhere/sign.mkv", watch: seen("2020-01-01T00:00:00Z") };

let tmp: string;
let movies: string;
let db: Db;
let jellyfin: FakeJellyfin;
let watched: WatchedService;
let cleanup: CleanupService;
let jobs: JobService;

const quiet = { info: () => {}, error: () => {}, warn: () => {} };

beforeEach(async () => {
  fail.rename = undefined;
  fail.same = undefined;
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-cleanup-")));
  movies = path.join(tmp, "movies");
  await fs.mkdir(movies);
  db = openDatabase(":memory:");
  setSettings(db, {
    folders: [{ path: movies, name: "Movies", kind: "movies" }],
    libraryRefresh: [{ kind: "jellyfin", url: "http://media:8096", token: "secret-token" }],
    imdb: { enabled: true, at: NOW },
  });
  jellyfin = new FakeJellyfin([SIGN]);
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
  library = new LibraryService({ db, bus, jobs, provider: () => undefined, log: quiet as never });
  watched = new WatchedService({
    db,
    bus,
    log: quiet,
    pathMap: [],
    inFileQueue: (work) => jobs.inFileQueue(work),
    settleFirst: () => jobs.settleFirst(),
    refresh: async () => {},
    fetch: (url, init) => jellyfin.fetch(url, init),
    now: () => NOW,
  });
  cleanup = new CleanupService({ db, watched, now: () => NOW });
  await watched.choose(["jellyfin:media:8096:anna", "jellyfin:media:8096:ben"], "all");
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

async function write(file: string, size = 10) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, "x".repeat(size));
  return file;
}

type Version = { name?: string; size?: number; lines?: string; codec?: string; audio?: (string | undefined)[]; part?: number };

let next = 0;
beforeEach(() => {
  next = 0;
});

/** A film in the library and on the server, with one file per version in its own folder. */
async function film(name: string, o: { versions?: Version[]; watch?: Record<string, Watch>; imdb?: string } = {}) {
  const n = ++next;
  const title = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: String(n),
    kind: "movie",
    title: name,
    year: 2010,
    imdbId: o.imdb ?? `tt${n}`,
    rootFolder: movies,
  });
  setFilmInfo(db, title, { genres: ["Drama"] });
  const files: string[] = [];
  for (const [i, v] of (o.versions ?? [{}]).entries()) {
    const file = await write(path.join(movies, name, `${v.name ?? name}.mkv`), v.size ?? 10);
    files.push(file);
    const row = upsertLibraryFile(db, { titleId: title.id, path: file, size: v.size ?? 10, part: v.part });
    setFileMedia(
      db,
      row,
      {
        size: v.size ?? 10,
        mtime: Date.parse("2015-01-01"),
        resolution: v.lines ?? "1080p",
        videoCodec: v.codec ?? "H.264",
        audio: (v.audio ?? ["de"]).map((language) => ({ language })),
        subtitles: [],
      } as never,
      [],
    );
    jellyfin.items.push({
      id: `m${n}-${i}`,
      type: "Movie",
      path: file,
      ids: { Tmdb: String(n) },
      added: "2015-01-01T00:00:00.0000000Z",
      watch: o.watch,
    });
  }
  return { title, files };
}

const listed = async () => (await cleanup.overview()).films;
const the = async (title: string) => (await listed()).find((f) => f.title === title)!;

/** What the page asks with for these versions (all of them when unsaid). */
async function ticked(title: string, ...which: number[]) {
  const f = await the(title);
  return { id: f.id, mark: f.mark, versions: which.length ? which.map((i) => f.versions[i]!.id) : f.versions.map((v) => v.id) };
}

async function previewed(title: string, ...which: number[]) {
  const chosen = await ticked(title, ...which);
  const [p] = await cleanup.preview([chosen]);
  if (!p || "refused" in p) throw new Error(p?.refused ?? "no preview");
  return { chosen, preview: p };
}

async function remove(title: string, ...which: number[]) {
  const { chosen, preview } = await previewed(title, ...which);
  return cleanup.remove([{ ...chosen, signature: preview.signature }]);
}

const tree = async () =>
  (await fs.readdir(movies, { recursive: true, withFileTypes: true }))
    .filter((e) => !e.isDirectory())
    .map((e) => path.relative(movies, path.join(e.parentPath, e.name)).replace(/(\.namarr-bak)-\d+$/, "$1"))
    .sort();

const two = () =>
  film("Film", {
    versions: [
      { name: "Film - 1080p", size: 40 },
      { name: "Film - 480p", lines: "480p", size: 10 },
    ],
  });

describe("Aufräumen: was die Liste sagt", () => {
  it("nennt alle Filme mit Fassungen, die beste zuerst, und was fehlt, fehlt", async () => {
    await film("Doppelt", {
      versions: [
        { name: "klein", lines: "480p", codec: "MPEG2VIDEO", size: 10, audio: ["fr"] },
        { name: "groß", codec: "H.265", size: 40 },
      ],
    });
    const [f] = await listed();
    expect(f).toMatchObject({ duplicate: true, genres: ["Drama"], rating: undefined, meta: undefined });
    expect(f!.versions.map((v) => [v.quality, v.codec, v.old, v.size])).toEqual([
      ["1080p", "H.265", false, 40],
      ["480p", "MPEG-2", true, 10],
    ]);
  });

  it("zeigt eine IMDb-Wertung erst ab 1000 Stimmen und Metacritic nur mit eingeschalteten Kritiken", async () => {
    await film("Viele");
    await film("Wenige");
    replaceImdbRatings(db, [
      { imdbId: "tt1", rating: 4.3, votes: 5000 },
      { imdbId: "tt2", rating: 9.9, votes: 12 },
    ]);
    saveOmdbRating(db, { imdbId: "tt1", metascore: 31, tomatoes: null, fetchedAt: NOW });
    expect(await the("Viele")).toMatchObject({ rating: 4.3, meta: undefined });
    expect((await the("Wenige")).rating).toBeUndefined();
    setSettings(db, { critics: { enabled: true } });
    expect((await the("Viele")).meta).toBe(31);
  });

  it("nennt eine Wertung mit zu wenigen Stimmen nur als solche: nicht zum Sortieren, nicht „schwach fürs Genre“", async () => {
    for (let n = 0; n < 20; n++) await film(`Film ${n}`);
    await film("Kaum bewertet");
    replaceImdbRatings(db, [
      ...Array.from({ length: 20 }, (_, n) => ({ imdbId: `tt${n + 1}`, rating: 7, votes: 5000 })),
      { imdbId: "tt21", rating: 1.5, votes: 40 },
    ]);
    const f = await the("Kaum bewertet");
    expect([f.rating, f.weakFor]).toEqual([undefined, undefined]);
    expect(f.few).toEqual({ rating: 1.5, votes: 40 });
    expect((await the("Film 1")).few).toBeUndefined();
  });

  it("sagt, welcher Teil einer Filmreihe ein Film ist, und ohne Wissen nichts", async () => {
    const one = await film("Teil eins");
    const two = await film("Teil zwei");
    await film("Allein");
    const parts = [
      { id: "1", title: "Teil eins", releaseDate: "2001-01-01" },
      { id: "2", title: "Teil zwei", releaseDate: "2003-01-01" },
      { id: "99", title: "Teil drei", releaseDate: "2005-01-01" },
      { id: "100", title: "Angekündigt", releaseDate: "2030-01-01" },
    ];
    saveCollection(db, { id: "c", name: "Reihe", parts }, new Date(NOW));
    for (const { title } of [one, two])
      setMovieDetails(db, title, { collectionId: "c", runtime: null, tmdbId: title.externalId }, new Date(NOW));
    expect((await the("Teil eins")).part).toEqual({ index: 1, total: 3 });
    expect((await the("Teil zwei")).part).toEqual({ index: 2, total: 3 });
    expect((await the("Allein")).part).toBeUndefined();
  });

  it("nennt Fremdsprache nur ohne Ton und Untertitel in einer verstandenen Sprache", async () => {
    setSettings(db, { keepLanguages: ["de"] });
    await film("Nur Französisch", { versions: [{ audio: ["fr"] }] });
    await film("Deutsch", { versions: [{ audio: ["fr", "de"] }] });
    await film("Unbekannt", { versions: [{ audio: ["fr", undefined] }] });
    expect((await the("Nur Französisch")).foreign).toEqual(["fr"]);
    expect((await the("Deutsch")).foreign).toBeUndefined();
    expect((await the("Unbekannt")).foreign).toBeUndefined();
  });

  it("nennt „nie angesehen“ nicht, was der Server nicht kennt", async () => {
    const a = await film("Nie");
    jellyfin.items.at(-1)!.watch = undefined;
    const b = await film("Fremd");
    jellyfin.items = jellyfin.items.filter((i) => i.path !== b.files[0]);
    expect(a.files).toHaveLength(1);
    expect((await the("Nie")).watch).toBe("never");
    const unknown = await the("Fremd");
    expect([unknown.unsure, unknown.watch]).toEqual([true, undefined]);
  });

  it("schätzt, was Verkleinern spart, wie der Speicher-Reiter, und nur wo es sich lohnt", async () => {
    await film("Groß", { versions: [{ name: "a", size: 10 }] });
    const row = getLibraryFileByPath(db, path.join(movies, "Groß", "a.mkv"))!;
    const media = { ...row.media!, duration: 5400 };
    const size = 20 * 1024 ** 3;
    upsertLibraryFile(db, { titleId: row.titleId, path: row.path, size });
    setFileMedia(db, getLibraryFileByPath(db, row.path)!, media, []);
    await film("Schon H.265", { versions: [{ codec: "H.265", size: 10 }] });
    const big = (await the("Groß")).versions[0]!;
    expect(big.savings).toBe(size - estimatedSize({ size, path: row.path, media })!);
    expect((await the("Schon H.265")).versions[0]!.savings).toBeUndefined();
  });

  it("behält und nimmt das zurück; gespeicherte Wahlen von früher bleiben gültig", async () => {
    await film("A");
    const { id } = await the("A");
    cleanup.keep([id]);
    expect((await the("A")).kept).toBe(true);
    expect(listKeeps(db)).toMatchObject([{ title: "A", season: -1 }]);
    cleanup.unkeep([id]);
    expect((await the("A")).kept).toBeUndefined();
  });
});

describe("Aufräumen: eine Fassung löschen", () => {
  it("zeigt und verschiebt nur die angekreuzte Fassung mit ihren Untertiteln, der Rest bleibt", async () => {
    const { files } = await two();
    for (const f of ["Film - 1080p.de.srt", "Film - 480p.de.srt", "poster.jpg"]) await write(path.join(movies, "Film", f));
    const { preview } = await previewed("Film", 1);
    expect(preview.files.map((f) => path.basename(f.path)).sort()).toEqual(["Film - 480p.de.srt", "Film - 480p.mkv"]);
    expect(preview.stays).toBe(1);
    expect(await remove("Film", 1)).toMatchObject([{ status: "deleted" }]);
    expect(await tree()).toEqual([
      "Film/Film - 1080p.de.srt",
      "Film/Film - 1080p.mkv",
      "Film/Film - 480p.de.srt.namarr-bak",
      "Film/Film - 480p.mkv.namarr-bak",
      "Film/poster.jpg",
    ]);
    expect(getLibraryFileByPath(db, files[0]!)).toBeDefined();
    await jobs.undo({ operationIds: listOperations(db).map((o) => o.id) });
    expect((await the("Film")).versions).toHaveLength(2);
  });

  it("nimmt Untertitel, die nach der anderen Fassung heißen, nicht mit", async () => {
    await film("Film", {
      versions: [
        { name: "Film", size: 40 },
        { name: "Film.480p", lines: "480p" },
      ],
    });
    await write(path.join(movies, "Film", "Film.480p.de.srt"));
    await write(path.join(movies, "Film", "Film.de.srt"));
    const { preview } = await previewed("Film", 0);
    expect(preview.files.map((f) => path.basename(f.path)).sort()).toEqual(["Film.de.srt", "Film.mkv"]);
  });

  it("lässt einen Film, von dem eine Fassung bleibt, nicht als gelöscht gelten", async () => {
    const { title } = await two();
    saveCollection(db, { id: "c", name: "Reihe", parts: [{ id: "1", title: "Film", releaseDate: "2010-01-01" }] }, new Date(NOW));
    setMovieDetails(db, title, { collectionId: "c", runtime: null, tmdbId: null }, new Date(NOW));
    await remove("Film", 1);
    expect(listOperations(db).every((o) => o.restore === null || o.restore.wanted)).toBe(true);
  });

  it("löscht nicht, wenn die Fassung, die bleiben sollte, inzwischen weg ist", async () => {
    const { files } = await two();
    const { chosen, preview } = await previewed("Film", 1);
    await fs.rm(files[0]!);
    expect(await cleanup.remove([{ ...chosen, signature: preview.signature }])).toMatchObject([
      { status: "skipped", reason: expect.stringContaining("gone_skip_version") },
    ]);
    await expect(fs.stat(files[1]!)).resolves.toBeDefined();
    expect(listOperations(db)).toEqual([]);
  });

  it("löscht nicht, wenn die bleibende Fassung nur ein Link auf die angekreuzte ist", async () => {
    const { files } = await two();
    await fs.rm(files[0]!);
    await fs.symlink(files[1]!, files[0]!);
    const chosen = await ticked("Film", 1);
    const [p] = await cleanup.preview([chosen]);
    expect(p).toMatchObject({ refused: expect.stringContaining("gone_skip_version") });
  });

  it("holt alles zurück, wenn sich eine Datei der Fassung nicht verschieben lässt", async () => {
    await two();
    await write(path.join(movies, "Film", "Film - 480p.de.srt"));
    const before = await tree();
    fail.rename = (from) => {
      if (from.endsWith("480p.mkv")) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    };
    expect(await remove("Film", 1)).toMatchObject([{ status: "failed", reason: expect.stringContaining("EACCES") }]);
    expect(await tree()).toEqual(before);
    expect(listOperations(db, { includeUndone: true })).toEqual([]);
    expect((await the("Film")).versions).toHaveLength(2);
  });

  it("nimmt einen geteilten Film nur ganz: CD1 allein ist keine Fassung", async () => {
    await film("Zwei CDs", {
      versions: [
        { name: "a CD1", part: 1 },
        { name: "a CD2", part: 2 },
      ],
    });
    const f = await the("Zwei CDs");
    expect(f.versions).toHaveLength(1);
    const second = f.versions[0]!.files[1]!;
    const [p] = await cleanup.preview([{ id: f.id, mark: f.mark, versions: [second] }]);
    expect(p).toMatchObject({ refused: expect.stringContaining("gone_skip_changed") });
    expect((await previewed("Zwei CDs")).preview.files).toHaveLength(2);
  });
});

describe("Aufräumen: die Prüfung direkt vor dem Löschen", () => {
  it("überspringt, was nach dem Ankreuzen Favorit wurde, und nennt den Film", async () => {
    const { files } = await film("Lieblingsfilm", { watch: seen() });
    const chosen = await ticked("Lieblingsfilm");
    const { preview } = await previewed("Lieblingsfilm");
    jellyfin.items.at(-1)!.watch = { anna: { favorite: true } };
    expect(await cleanup.remove([{ ...chosen, signature: preview.signature }])).toMatchObject([
      { status: "skipped", title: expect.anything(), reason: expect.stringContaining("gone_skip_changed") },
    ]);
    await expect(fs.stat(files[0]!)).resolves.toBeDefined();
  });

  it("lässt Favoriten einzeln löschen, sagt es aber in der Vorschau", async () => {
    await film("Lieblingsfilm", { watch: { anna: { seen: true, at: RECENT, favorite: true } } });
    const { preview } = await previewed("Lieblingsfilm");
    expect(preview).toMatchObject({ favorite: true, recent: true });
    expect(await remove("Lieblingsfilm")).toMatchObject([{ status: "deleted" }]);
  });

  it("überspringt, was inzwischen behalten wurde oder eine neue Datei bekam", async () => {
    const a = await film("A");
    const b = await film("B");
    const picked = [await ticked("A"), await ticked("B")];
    const previews = await cleanup.preview(picked);
    cleanup.keep([a.title.id]);
    const more = await write(path.join(movies, "B", "B neu.mkv"));
    upsertLibraryFile(db, { titleId: b.title.id, path: more, size: 10 });
    const results = await cleanup.remove(picked.map((c, i) => ({ ...c, signature: (previews[i] as { signature: string }).signature })));
    expect(results.map((r) => r.status)).toEqual(["skipped", "skipped"]);
    expect(listOperations(db)).toEqual([]);
  });

  it("löscht nichts, bevor bestätigt ist, wessen Stand zählt, und sagt warum", async () => {
    await film("A");
    const chosen = await ticked("A");
    setSettings(db, { watched: undefined });
    expect((await cleanup.overview()).watchKnown).toBe(false);
    const [p] = await cleanup.preview([chosen]);
    expect(p).toMatchObject({ title: "A", refused: expect.stringContaining("gone_skip_people") });
  });

  it("zeigt die Filme auch, wenn der Medienserver nicht antwortet, löscht dann aber nichts", async () => {
    await film("A");
    const chosen = await ticked("A");
    watched = new WatchedService({
      db,
      bus: new EventBus(),
      log: quiet,
      pathMap: [],
      inFileQueue: (work) => work(),
      refresh: async () => {},
      fetch: () => Promise.reject(new Error("ECONNREFUSED")),
      now: () => NOW,
    });
    cleanup = new CleanupService({ db, watched, now: () => NOW });
    const o = await cleanup.overview();
    expect(o).toMatchObject({ watchKnown: false, films: [{ title: "A" }] });
    await expect(cleanup.preview([chosen])).rejects.toThrow();
    expect(getSettings(db).libraryRefresh).toHaveLength(1);
  });
});

describe("Aufräumen: während umgewandelt wird", () => {
  it("löscht keine Datei, die in der Warteschlange zum Verkleinern steht", async () => {
    const { files } = await film("A");
    const { chosen, preview } = await previewed("A");
    const file = getLibraryFileByPath(db, files[0]!)!;
    addConversion(db, { fileId: file.id, path: file.path, size: file.size, mtime: 0, format: "h265", quality: "balanced" });
    expect(await cleanup.remove([{ ...chosen, signature: preview.signature }])).toMatchObject([
      { status: "skipped", reason: expect.stringContaining("gone_skip_busy") },
    ]);
    await expect(fs.stat(files[0]!)).resolves.toBeDefined();
  });
});

describe("Aufräumen: ohne Medienserver und wenn er verschwindet", () => {
  it("löscht ohne Medienserver, mit Vorschau", async () => {
    setSettings(db, { libraryRefresh: [], watched: undefined });
    const { files } = await film("A");
    expect((await cleanup.overview()).watchKnown).toBe(false);
    expect(await remove("A")).toMatchObject([{ status: "deleted" }]);
    await expect(fs.stat(files[0]!)).rejects.toThrow();
  });

  it("gibt Favoriten nicht frei, wenn der Medienserver aus den Einstellungen verschwindet", async () => {
    const { files } = await film("A", { watch: { anna: { favorite: true } } });
    const chosen = await ticked("A");
    setSettings(db, { libraryRefresh: [] });
    const [p] = await cleanup.preview([chosen]);
    expect(p).toMatchObject({ refused: expect.stringContaining("gone_skip_people") });
    await expect(fs.stat(files[0]!)).resolves.toBeDefined();
  });

  it("löscht nicht, was der Server seit der Vorschau nicht mehr kennt: „unbekannt“ ist nicht „nie gesehen“", async () => {
    const { files } = await film("A");
    const { chosen, preview } = await previewed("A");
    jellyfin.items = [SIGN];
    expect(await cleanup.remove([{ ...chosen, signature: preview.signature }])).toMatchObject([{ status: "skipped" }]);
    await expect(fs.stat(files[0]!)).resolves.toBeDefined();
  });

  it("überspringt, was es nicht mehr gibt, statt ganz abzubrechen", async () => {
    await film("A");
    const { chosen, preview } = await previewed("A");
    const results = await cleanup.remove([
      { id: 999, versions: [1], mark: "x", signature: "x" },
      { ...chosen, signature: preview.signature },
    ]);
    expect(results.map((r) => r.status)).toEqual(["skipped", "deleted"]);
  });
});

describe("Aufräumen: Kritikerwertungen", () => {
  it("fragt OMDb nach allen Filmen mit IMDb-Nummer, die schwächsten zuerst", async () => {
    await film("Gut");
    await film("Schlecht");
    replaceImdbRatings(db, [
      { imdbId: "tt1", rating: 8, votes: 5000 },
      { imdbId: "tt2", rating: 2, votes: 5000 },
    ]);
    setSettings(db, { critics: { enabled: true }, omdbApiKey: "key" });
    const asked: string[] = [];
    const omdb = {
      load: async (films: { imdbId: string }[]) => void asked.push(...films.map((f) => f.imdbId)),
      status: () => ({}) as never,
      cancel: () => {},
      forget: () => {},
    };
    await new CleanupService({ db, watched, omdb, now: () => NOW }).loadCritics();
    expect(asked).toEqual(["tt2", "tt1"]);
  });
});

describe("Aufräumen: Kritikerwertungen auch für Serien", () => {
  const show = (externalId: string, imdbId: string) =>
    upsertLibraryTitle(db, { provider: "tmdb", externalId, kind: "series", title: `Serie ${externalId}`, rootFolder: "/m", imdbId });
  const asked: string[] = [];
  let counted: number;
  const omdb = {
    load: async (titles: { imdbId: string }[]) => void asked.push(...titles.map((t) => t.imdbId)),
    status: (titles: { imdbId: string }[]) => {
      counted = titles.length;
      return {} as never;
    },
    cancel: () => {},
    forget: () => {},
  };
  beforeEach(async () => {
    asked.length = 0;
    await film("Gut");
    show("91", "tt91");
    show("92", "tt92");
    replaceImdbRatings(db, [
      { imdbId: "tt91", rating: 8, votes: 5000 },
      { imdbId: "tt92", rating: 3, votes: 5000 },
    ]);
    setSettings(db, { imdb: { enabled: true }, critics: { enabled: true }, omdbApiKey: "key" });
  });

  it("fragt erst nach den Filmen, dann nach den Serien, die schwächsten zuerst", async () => {
    await new CleanupService({ db, watched, omdb, now: () => NOW }).loadCritics();
    expect(asked).toEqual(["tt1", "tt92", "tt91"]);
  });

  it("zählt Filme und Serien in den Einstellungen", async () => {
    await new CleanupService({ db, watched, omdb, now: () => NOW }).settingsStatus();
    expect(counted).toBe(3);
  });

  it("holt die Serien auch nach, wenn vor dem Update alle Filme beantwortet waren", async () => {
    setSettings(db, { critics: { enabled: true, pending: false } as never });
    await new CleanupService({ db, watched, omdb, now: () => NOW }).loadCritics();
    expect(asked).toContain("tt92");
  });
});

const skipped = (why: string) => [{ status: "skipped", reason: expect.stringContaining(why) }];

/** Previews version `which`, does `between`, and deletes. */
async function removeAfter(title: string, which: number, between: () => unknown) {
  const { chosen, preview } = await previewed(title, which);
  await between();
  return cleanup.remove([{ ...chosen, signature: preview.signature }]);
}

describe("Aufräumen: die Fassung, die bleiben soll", () => {
  it("löscht nicht, wenn sie dieselbe Datei ist wie die angekreuzte, über einen zweiten Einhängepunkt gesehen", async () => {
    const { files } = await two();
    fail.same = { path: files[0]!, as: files[1]! };
    const [p] = await cleanup.preview([await ticked("Film", 1)]);
    expect(p).toMatchObject({ refused: expect.stringContaining("gone_skip_version") });
  });

  it("holt alles zurück, wenn sie mit dem Verschieben verschwindet", async () => {
    const { files } = await two();
    const before = await tree();
    const { rmSync, writeFileSync } = await import("node:fs");
    fail.rename = (from) => {
      if (from === files[1]) rmSync(files[0]!);
    };
    const [result] = await remove("Film", 1);
    fail.rename = undefined;
    expect(result).toMatchObject({ status: "failed", reason: expect.stringContaining("gone_skip_version") });
    writeFileSync(files[0]!, "x".repeat(40));
    expect(await tree()).toEqual(before);
    expect(listOperations(db)).toEqual([]);
  });

  it("zählt eine leere Datei nicht als Fassung, die bleibt", async () => {
    const { files } = await two();
    await fs.writeFile(files[0]!, "");
    const [p] = await cleanup.preview([await ticked("Film", 1)]);
    expect(p).toMatchObject({ refused: expect.stringContaining("gone_skip_version") });
  });

  it("löscht nicht, wenn sie seit der Vorschau ersetzt wurde", async () => {
    const { files } = await two();
    const results = await removeAfter("Film", 1, () => fs.writeFile(files[0]!, "something else"));
    expect(results).toMatchObject(skipped("gone_skip_files"));
  });

  it("stellt eine beschädigte hinter die heilen und sagt es, auch in der Vorschau", async () => {
    const { files } = await two();
    const row = getLibraryFileByPath(db, files[0]!)!;
    setFileMedia(db, row, { ...row.media!, problem: "truncated" }, []);
    const { versions } = await the("Film");
    expect(versions.map((v) => [v.quality, v.damaged])).toEqual([
      ["480p", undefined],
      ["1080p", true],
    ]);
    expect((await previewed("Film", 0)).preview.damagedStays).toBe(true);
    expect((await previewed("Film", 1)).preview.damagedStays).toBeUndefined();
  });

  it("nennt auch eine viel zu kurze Fassung beschädigt", async () => {
    const { title, files } = await two();
    setMovieDetails(db, title, { collectionId: null, runtime: 100, tmdbId: "1" }, new Date(NOW));
    for (const [i, duration] of [600, 6000].entries()) {
      const row = getLibraryFileByPath(db, files[i]!)!;
      setFileMedia(db, row, { ...row.media!, duration }, []);
    }
    expect((await the("Film")).versions.map((v) => [v.quality, v.damaged])).toEqual([
      ["480p", undefined],
      ["1080p", true],
    ]);
  });
});

describe("Aufräumen: was beim Umwandeln offen ist", () => {
  async function queued(state: "running" | "failed", step?: { file: string; part: string; backup: string; size: number }) {
    const { files } = await film("A");
    const row = getLibraryFileByPath(db, files[0]!)!;
    const c = addConversion(db, { fileId: row.id, path: row.path, size: row.size, mtime: 0, format: "h265", quality: "balanced" });
    setConversion(db, c.id, { state, step });
    return files[0]!;
  }

  it("löscht keine Datei, die gerade umgewandelt wird", async () => {
    await queued("running");
    expect(await remove("A")).toMatchObject(skipped("gone_skip_busy"));
  });

  it("löscht keine Datei, deren Tausch noch offen ist", async () => {
    const file = await queued("failed", { file: "f", part: "p", backup: "b", size: 5 });
    expect(await remove("A")).toMatchObject(skipped("gone_skip_busy"));
    await expect(fs.stat(file)).resolves.toBeDefined();
  });

  it("sagt, welche Fassungen schon zum Verkleinern anstehen", async () => {
    await queued("running");
    expect((await the("A")).versions[0]!.queued).toBe(true);
  });
});

describe("Aufräumen: feste Zeiten", () => {
  it("richtet sich nicht nach Jahren, die unter „Aussortieren“ einmal eingestellt waren", async () => {
    await film("Neu");
    jellyfin.items.at(-1)!.watch = undefined;
    jellyfin.items.at(-1)!.added = "2026-01-01T00:00:00.0000000Z";
    const row = getLibraryFileByPath(db, path.join(movies, "Neu", "Neu.mkv"))!;
    setFileMedia(db, row, { ...row.media!, mtime: Date.parse("2026-01-01") }, []);
    setSettings(db, { sortOut: { neverYears: 0.5, seenYears: 0.1 } });
    expect((await the("Neu")).watch).toBeUndefined();
  });
});

describe("Aufräumen: warum nichts gelöscht werden kann, oder wessen Favoriten fehlen", () => {
  const warning = async () => (await cleanup.overview()).warning;

  it("sagt nichts, wenn alles stimmt, und nichts ohne Medienserver", async () => {
    expect(await warning()).toBeUndefined();
    setSettings(db, { libraryRefresh: [], watched: undefined });
    expect(await warning()).toBeUndefined();
  });

  it("nennt neue Personen, unbestätigte Auswahl, fehlende Person und den entfernten Server", async () => {
    jellyfin.users.push({ id: "cleo", name: "Cleo" });
    await watched.read(true);
    expect(await warning()).toEqual({ kind: "newUsers", names: ["Cleo"] });
    jellyfin.users = [jellyfin.users[0]!];
    await watched.read(true);
    expect(await warning()).toEqual({ kind: "stale" });
    setSettings(db, { watched: undefined });
    expect(await warning()).toEqual({ kind: "unconfirmed" });
    setSettings(db, { libraryRefresh: [], watched: { users: ["x"], mode: "all" } });
    expect(await warning()).toEqual({ kind: "stale" });
  });

  it("sagt, wenn der Medienserver nicht antwortet", async () => {
    jellyfin.down = true;
    // Asked again, not from the answer of a moment ago
    setSettings(db, { watched: { users: ["jellyfin:media:8096:ben", "jellyfin:media:8096:anna"], mode: "all" } });
    expect(await warning()).toEqual({ kind: "unreachable" });
  });
});

describe("Aufräumen: Schutz, den je nur eine Zeile hält", () => {
  const long = async () => {
    await film("Alt", { watch: seen() });
    return path.join(movies, "Alt", "Alt.mkv");
  };
  const move = (from: string, to: string, at: string) =>
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "move",
      fromPath: from,
      toPath: to,
      size: 10,
      inode: 1,
      mtime: 1,
      createdDirs: [],
      executedAt: new Date(at),
    });

  it("zählt, was namarr selbst neulich einsortiert hat, als neu", async () => {
    const file = await long();
    expect((await the("Alt")).watch).toBe("long");
    move("/downloads/Alt.mkv", file, "2026-11-01");
    expect((await the("Alt")).watch).toBeUndefined();
  });

  it("folgt Umbenennungen in der Mediathek zurück: aufgeräumte Namen machen nichts neu", async () => {
    const file = await long();
    move("/downloads/Alt.mkv", path.join(movies, "alt.mkv"), "2019-01-01");
    move(path.join(movies, "alt.mkv"), file, "2026-11-01");
    expect((await the("Alt")).watch).toBe("long");
  });

  it("zählt Angefangenes ohne Datum als vor Kurzem angesehen", async () => {
    await film("Halb", { watch: { anna: { position: 500 } } });
    expect((await the("Halb")).recent).toBe(true);
  });

  it("lässt Untertitel liegen, die auch nach der bleibenden Fassung heißen", async () => {
    const { title, files } = await film("Film");
    const other = await write(path.join(movies, "Film", "Film.mp4"), 5);
    upsertLibraryFile(db, { titleId: title.id, path: other, size: 5 });
    await write(path.join(movies, "Film", "Film.de.srt"));
    for (const which of [0, 1]) {
      const { preview } = await previewed("Film", which);
      expect(preview.files.map((f) => path.basename(f.path))).toHaveLength(1);
    }
    expect(files).toHaveLength(1);
  });

  it("nimmt aus einem Ordner, in dem ein anderer Film als „Kurzfilm“ liegt, weder ihn noch das Poster", async () => {
    await film("A");
    const short = await write(path.join(movies, "A", "shorts", "B.mkv"));
    const b = upsertLibraryTitle(db, { provider: "tmdb", externalId: "90", kind: "movie", title: "B", rootFolder: movies });
    upsertLibraryFile(db, { titleId: b.id, path: short, size: 10 });
    await write(path.join(movies, "A", "poster.jpg"));
    expect((await previewed("A")).preview.files.map((f) => path.basename(f.path))).toEqual(["A.mkv"]);
  });

  it("sagt in der Vorschau, dass es ein Favorit sein könnte, wenn der Server den Film nicht kennt", async () => {
    await film("Unbekannt");
    jellyfin.items = [SIGN];
    expect((await previewed("Unbekannt")).preview.unsure).toBe(true);
  });

  it("löscht höchstens 100 Filme auf einmal", async () => {
    for (let n = 0; n < 101; n++) await film(`Film ${n}`);
    const films = await listed();
    const chosen = films.map((f) => ({ id: f.id, mark: f.mark, versions: f.versions.map((v) => v.id), signature: "x" }));
    expect(await cleanup.remove(chosen)).toHaveLength(100);
  });

  it("zählt erzwungene Untertitel nicht, Untertiteldateien schon, und sagt nichts über ungelesene Dateien", async () => {
    setSettings(db, { keepLanguages: ["de"] });
    const forced = await film("Erzwungen", { versions: [{ audio: ["fr"] }] });
    const row = getLibraryFileByPath(db, forced.files[0]!)!;
    setFileMedia(db, row, { ...row.media!, subtitles: [{ codec: "srt", language: "de", forced: true }] }, []);
    const beside = await film("Daneben", { versions: [{ audio: ["fr"] }] });
    const other = getLibraryFileByPath(db, beside.files[0]!)!;
    setFileMedia(db, other, other.media!, ["de"]);
    const half = await film("Halb gelesen", { versions: [{ audio: ["fr"] }] });
    const unread = await write(path.join(movies, "Halb gelesen", "zwei.mkv"));
    upsertLibraryFile(db, { titleId: half.title.id, path: unread, size: 10 });
    expect((await the("Erzwungen")).foreign).toEqual(["fr"]);
    expect((await the("Daneben")).foreign).toBeUndefined();
    expect((await the("Halb gelesen")).foreign).toBeUndefined();
  });
});

describe("Aufräumen: Entscheidungen zu „alle auswählen“", () => {
  it("nennt neu, was in den letzten sechs Monaten dazukam, auch in der Vorschau", async () => {
    await film("Neu");
    jellyfin.items.at(-1)!.added = "2026-10-01T00:00:00.0000000Z";
    expect((await the("Neu")).fresh).toBe(true);
    expect((await previewed("Neu")).preview.fresh).toBe(true);
  });

  it("nennt Gesehenes ohne Datum", async () => {
    await film("Ohne Datum", { watch: { anna: { seen: true }, ben: { seen: true } } });
    expect(await the("Ohne Datum")).toMatchObject({ undated: true });
  });

  it("weiß bei einem Server, der nicht antwortet oder unbestätigt ist, von keinem Film etwas", async () => {
    await film("A");
    setSettings(db, { watched: undefined });
    expect((await the("A")).unsure).toBe(true);
    setSettings(db, { watched: { users: ["jellyfin:media:8096:ben", "jellyfin:media:8096:anna"], mode: "all" } });
    jellyfin.down = true;
    expect((await the("A")).unsure).toBe(true);
  });

  it("zählt Sprachen aus den Einstellungen und die früher unter „Aussortieren“ gewählten", async () => {
    setSettings(db, { keepLanguages: ["de"], sortOut: { languages: ["fr"] } });
    await film("Französisch", { versions: [{ audio: ["fr"] }] });
    await film("Italienisch", { versions: [{ audio: ["it"] }] });
    expect((await the("Französisch")).foreign).toBeUndefined();
    expect((await the("Italienisch")).foreign).toEqual(["it"]);
  });

  it("richtet sich nicht nach früher eingestellten Mindeststimmen", async () => {
    await film("Wenige");
    replaceImdbRatings(db, [{ imdbId: "tt1", rating: 3, votes: 500 }]);
    setSettings(db, { sortOut: { minVotes: 100 } });
    expect((await the("Wenige")).rating).toBeUndefined();
  });

  it("zeigt ohne Metascore die Wertung des Medienservers, mit Herkunft, nur wenn Kritiken eingeschaltet sind", async () => {
    await film("A");
    jellyfin.items.at(-1)!.critic = 31;
    setSettings(db, { watched: { users: ["jellyfin:media:8096:ben", "jellyfin:media:8096:anna"], mode: "all" } });
    expect((await the("A")).critic).toBeUndefined();
    setSettings(db, { critics: { enabled: true } });
    expect((await the("A")).critic).toEqual({ percent: 31, server: "jellyfin" });
    saveOmdbRating(db, { imdbId: "tt1", metascore: 70, tomatoes: null, fetchedAt: NOW });
    const f = await the("A");
    expect([f.meta, f.critic]).toEqual([70, undefined]);
  });
});

describe("Aufräumen: was der Server und „Geht besser“ sonst wissen", () => {
  it("sagt, wenn eine bessere Fassung unterwegs ist, und nicht mehr, wenn der Wunsch weggelegt wurde", async () => {
    const a = await film("A");
    await film("B");
    upsertQuasarrDownload(db, {
      id: "d",
      releaseId: "r",
      title: "A.2160p",
      category: "movies",
      titleId: a.title.id,
      state: "downloading",
      wish: true,
    });
    expect((await listed()).map((f) => [f.title, f.coming])).toEqual([
      ["A", true],
      ["B", undefined],
    ]);
    expect((await previewed("A")).preview.coming).toBe(true);
    dismissQuasarrWish(db, "d");
    expect((await the("A")).coming).toBeUndefined();
  });

  it("zählt die Filme, die der Medienserver nicht sicher zuordnet", async () => {
    await film("A");
    await film("Fremd");
    expect((await cleanup.overview()).unmatched).toBe(0);
    jellyfin.items = jellyfin.items.filter((i) => !i.path?.includes("Fremd"));
    await watched.read(true);
    expect((await cleanup.overview()).unmatched).toBe(1);
  });

  it("fragt den Medienserver auf „Neu abfragen“ sofort neu", async () => {
    await film("A");
    await cleanup.overview();
    jellyfin.items.at(-1)!.watch = { anna: { favorite: true } };
    expect((await the("A")).favorite).toBeUndefined();
    expect((await cleanup.overview(true)).films[0]!.favorite).toBe(true);
  });
});

describe("Schutz, den jeweils nur eine Zeile hält", () => {
  it("lässt das vollständige Paar heil, wenn daneben eine einzelne CD2 liegt", async () => {
    const { title } = await film("Paar", { versions: [] });
    for (const [dir, n, lines] of [
      ["A", 2, "1080p"],
      ["B", 1, "480p"],
      ["B", 2, "480p"],
    ] as const) {
      const file = await write(path.join(movies, "Paar", dir, `Paar CD${n}.mkv`));
      const row = upsertLibraryFile(db, { titleId: title.id, path: file, size: 10, part: n });
      const media = { size: 10, mtime: Date.parse("2015-01-01"), resolution: lines, videoCodec: "H.264", audio: [], subtitles: [] };
      setFileMedia(db, row, media as never, []);
    }
    // The lone part, which stands behind the whole copy
    expect(await remove("Paar", 1)).toMatchObject([{ status: "deleted" }]);
    expect((await tree()).filter((f) => f.endsWith(".mkv"))).toEqual(["Paar/B/Paar CD1.mkv", "Paar/B/Paar CD2.mkv"]);
  });

  it("löscht eine von zwei Fassungen, die ein Hardlink verbindet: die andere bleibt", async () => {
    const { files } = await two();
    await fs.rm(files[0]!);
    await fs.link(files[1]!, files[0]!);
    const { preview } = await previewed("Film", 1);
    expect(preview.frees).toBe(0);
    expect(await remove("Film", 1)).toMatchObject([{ status: "deleted" }]);
    await expect(fs.stat(files[0]!)).resolves.toBeDefined();
  });

  it("nennt eine Fassung beschädigt, die die Dateiprüfung so nennt", async () => {
    const { files } = await two();
    saveChecksum(db, files[0]!, { state: "damaged" });
    expect((await the("Film")).versions.find((v) => v.damaged)?.id).toBe(getLibraryFileByPath(db, files[0]!)!.id);
  });

  it("löscht nicht, wenn eine Fassung erst nach dem Ankreuzen als beschädigt auffällt", async () => {
    const { files } = await two();
    const { chosen, preview } = await previewed("Film", 1);
    saveChecksum(db, files[0]!, { state: "damaged" });
    expect(await cleanup.remove([{ ...chosen, signature: preview.signature }])).toMatchObject([{ status: "skipped" }]);
  });

  it("verweigert eine Auswahl mit einer Fassung, die es nicht gibt", async () => {
    await two();
    const chosen = await ticked("Film", 1);
    const asked = { ...chosen, versions: [...chosen.versions, 999_999] };
    expect((await cleanup.preview([asked]))[0]).toHaveProperty("refused");
  });
});

describe("Eine Fassung, der ein Teil fehlt", () => {
  /** A whole copy in two parts and a lone second part of a better one. */
  async function lone() {
    const { title } = await film("Teile", { versions: [] });
    for (const [dir, n, lines] of [
      ["A", 2, "1080p"],
      ["B", 1, "480p"],
      ["B", 2, "480p"],
    ] as const) {
      const file = await write(path.join(movies, "Teile", dir, `Teile CD${n}.mkv`));
      const row = upsertLibraryFile(db, { titleId: title.id, path: file, size: 10, part: n });
      const media = { size: 10, mtime: Date.parse("2015-01-01"), resolution: lines, videoCodec: "H.264", audio: [], subtitles: [] };
      setFileMedia(db, row, media as never, []);
    }
    return (await the("Teile")).versions;
  }

  it("heißt unvollständig und steht hinter den ganzen", async () => {
    expect((await lone()).map((v) => [v.quality, v.incomplete])).toEqual([
      ["480p", undefined],
      ["1080p", true],
    ]);
  });

  it("zählt nicht als Fassung, die bleibt, und die Vorschau warnt", async () => {
    await lone();
    const { preview } = await previewed("Teile", 0);
    expect([preview.stays, preview.incompleteStays]).toEqual([undefined, true]);
    const other = await previewed("Teile", 1);
    expect([other.preview.stays, other.preview.incompleteStays]).toEqual([1, undefined]);
  });
});

describe("Beschädigt und unvollständig zusammen", () => {
  it("warnt, wenn nur eine beschädigte und eine unvollständige Fassung bleiben", async () => {
    await film("Drei", {
      versions: [{ name: "gut", lines: "720p" }, { name: "kaputt" }, { name: "halb CD1", part: 1, lines: "480p" }],
    });
    const row = getLibraryFileByPath(db, path.join(movies, "Drei", "kaputt.mkv"))!;
    setFileMedia(db, row, { ...row.media!, problem: "truncated" }, []);
    const { preview } = await previewed("Drei", 0);
    expect(preview.incompleteStays).toBe(true);
    // Nothing that stays can be called a version of the film
    expect(preview.stays).toBeUndefined();
  });
});
