import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  addConversion,
  type Db,
  getLibraryFileByPath,
  getSettings,
  listKeeps,
  listOperations,
  openDatabase,
  replaceImdbRatings,
  saveCollection,
  saveOmdbRating,
  setFileMedia,
  setFilmInfo,
  setMovieDetails,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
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

const fail = vi.hoisted(() => ({ rename: undefined as ((from: string) => void) | undefined }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const mocked = {
    ...real,
    rename: async (from: string, to: string) => {
      fail.rename?.(String(from));
      return real.rename(from, to);
    },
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
