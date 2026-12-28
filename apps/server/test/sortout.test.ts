import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  addKeep,
  type Db,
  dismissQuasarrWish,
  getLibraryFileByPath,
  listKeeps,
  openDatabase,
  replaceImdbRatings,
  saveCollection,
  setFileMedia,
  setFilmInfo,
  setMovieDetails,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
  upsertQuasarrDownload,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isClear } from "~/lib/sortout";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { LibraryService } from "~/server/library.server";
import { SortOutService } from "~/server/sortout.server";
import { WatchedService } from "~/server/watched.server";
import { type FakeItem, FakeJellyfin, FakePlex, type Watch } from "./fake-media";

const NOW = Date.parse("2026-12-01T00:00:00Z");
const LONG_AGO = "2023-05-01T20:00:00.0000000Z";
const RECENT = "2026-11-01T20:00:00.0000000Z";
/** Neither lately nor long ago: no reason, and nothing that protects. */
const SOME_TIME_AGO = "2026-03-01T20:00:00.0000000Z";
const seen = (at = LONG_AGO): Record<string, Watch> => ({ anna: { seen: true, at }, ben: { seen: true, at } });
/** Somebody saw something long ago, so "never watched" can be told. */
const SIGN: FakeItem = { id: "sign", type: "Movie", path: "/elsewhere/sign.mkv", watch: seen("2020-01-01T00:00:00Z") };

let tmp: string;
let movies: string[];
let tv: string;
let db: Db;
let jellyfin: FakeJellyfin;
let watched: WatchedService;
let sortOut: SortOutService;
let jobs: JobService;

const quiet = { info: () => {}, error: () => {}, warn: () => {} };

/** As runtime() makes them; a second call stands for namarr after a restart. */
function services() {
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
  sortOut = new SortOutService({ db, watched, now: () => NOW });
}

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-sortout-")));
  // Films on two drives
  movies = [path.join(tmp, "disk1", "movies"), path.join(tmp, "disk2", "movies")];
  tv = path.join(tmp, "disk1", "tv");
  for (const dir of [...movies, tv]) await fs.mkdir(dir, { recursive: true });
  db = openDatabase(":memory:");
  setSettings(db, {
    folders: [
      ...movies.map((p, i) => ({ path: p, name: `Movies ${i + 1}`, kind: "movies" as const })),
      { path: tv, name: "TV", kind: "series" },
    ],
    libraryRefresh: [{ kind: "jellyfin", url: "http://media:8096", token: "secret-token" }],
    imdb: { enabled: true, at: NOW },
  });
  jellyfin = new FakeJellyfin([SIGN]);
  services();
  // Nothing is listed until the people were confirmed
  await watched.choose(["jellyfin:media:8096:anna", "jellyfin:media:8096:ben"], "all");
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

type Film = {
  watch?: Record<string, Watch>;
  rating?: number;
  votes?: number;
  size?: number;
  genres?: string[];
  added?: string;
  drive?: number;
  media?: { resolution?: string; audio?: (string | undefined)[]; subtitles?: string[] };
  server?: false;
};

let next = 0;
const ratings = new Map<string, { rating: number; votes: number }>();
beforeEach(() => {
  next = 0;
  ratings.clear();
});

async function film(name: string, f: Film = {}) {
  const n = ++next;
  const root = movies[f.drive ?? 0]!;
  const file = path.join(root, name, `${name}.mkv`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, "x".repeat(f.size ?? 10));
  const title = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: String(n),
    kind: "movie",
    title: name,
    year: 2010,
    imdbId: `tt${n}`,
    rootFolder: root,
  });
  const row = upsertLibraryFile(db, { titleId: title.id, path: file, size: f.size ?? 10 });
  if (f.media) {
    setFileMedia(
      db,
      row,
      {
        size: f.size ?? 10,
        mtime: Date.parse(f.added ?? "2015-01-01T00:00:00Z"),
        resolution: f.media.resolution ?? "1080p",
        audio: (f.media.audio ?? ["de"]).map((language) => ({ language })),
        subtitles: (f.media.subtitles ?? []).map((language) => ({ language })),
      } as never,
      [],
    );
  }
  setFilmInfo(db, title, { genres: f.genres ?? ["Drama"], overview: `About ${name}` });
  if (f.rating !== undefined) {
    ratings.set(`tt${n}`, { rating: f.rating, votes: f.votes ?? 50_000 });
    replaceImdbRatings(
      db,
      [...ratings].map(([imdbId, r]) => ({ imdbId, ...r })),
    );
  }
  if (f.server !== false)
    jellyfin.items.push({
      id: `m${n}`,
      type: "Movie",
      path: file,
      ids: { Tmdb: String(n) },
      added: f.added ?? "2015-01-01T00:00:00.0000000Z",
      watch: f.watch,
    });
  return { file, title, key: `${title.id}:m` };
}

const overview = () => sortOut.overview(true);
const listed = async () => (await overview()).items.filter((i) => i.reasons.length).map((i) => i.title);
const reasonsOf = async (title: string) => (await overview()).items.find((i) => i.title === title)?.reasons.map((r) => r.kind);

describe("Aussortieren: die Gründe", () => {
  it("nennt eine schwache IMDb-Wertung mit Stimmen, die Schwellen sind einstellbar", async () => {
    await film("Schwach", { rating: 4.3, votes: 21_000, watch: seen(RECENT), added: "2020-01-01T00:00:00Z" });
    await film("Gut", { rating: 7.8 });
    await film("Ohne Wertung", { watch: seen(SOME_TIME_AGO) });
    // Recently watched is protected, whatever the rating
    expect(await listed()).not.toContain("Schwach");
    await film("Alt", { rating: 4.3, votes: 21_000, watch: seen() });
    replaceImdbRatings(db, [...ratings].map(([imdbId, r]) => ({ imdbId, ...r })).concat({ imdbId: "tt3", rating: null!, votes: null! }));
    const o = await overview();
    const alt = o.items.find((i) => i.title === "Alt")!;
    expect(alt.reasons.find((r) => r.kind === "rating")).toMatchObject({ rating: 4.3, votes: 21_000 });
    expect(o.cannotTell.map((c) => [c.title, c.why])).toEqual(expect.arrayContaining([["Ohne Wertung", "noRating"]]));
    sortOut.saveSettings({ minRating: 8 });
    expect(await reasonsOf("Gut")).toContain("rating");
    sortOut.saveSettings({ minRating: 5.5, minVotes: 30_000 });
    expect((await reasonsOf("Alt")) ?? []).not.toContain("rating");
  });

  it("hält Filme mit zu wenigen Stimmen als „nicht zu sagen“ getrennt", async () => {
    await film("Wenige", { rating: 2.0, votes: 40, watch: seen(SOME_TIME_AGO) });
    await film("Geschützt", { rating: 2.0, votes: 40, watch: seen(RECENT) });
    const o = await overview();
    expect(o.items).toEqual([]);
    expect(o.cannotTell.map((c) => [c.title, c.why])).toEqual([["Wenige", "fewVotes"]]);
  });

  it("sagt nicht „keine Wertung“, solange nicht nachgesehen wurde", async () => {
    await film("Neu dabei", { watch: seen(SOME_TIME_AGO) });
    expect((await overview()).cannotTell).toEqual([]);
    replaceImdbRatings(db, [{ imdbId: "tt1", rating: null, votes: null }]);
    expect((await overview()).cannotTell.map((c) => c.why)).toEqual(["noRating"]);
  });

  it("vergleicht mit dem Genre: üblich für Horror ist ein schwacher Grund", async () => {
    for (let i = 0; i < 24; i++) await film(`Horror ${i}`, { genres: ["Horror"], rating: 4.5 + i * 0.1, watch: seen(RECENT) });
    await film("Mittel", { genres: ["Horror"], rating: 5.4, watch: seen() });
    await film("Mies", { genres: ["Horror"], rating: 3.1, watch: seen() });
    const o = await overview();
    const rating = (title: string) => o.items.find((i) => i.title === title)?.reasons.find((r) => r.kind === "rating");
    expect(rating("Mittel")).toMatchObject({ genre: "Horror", usual: true });
    expect(rating("Mies")).toMatchObject({ genre: "Horror", usual: false });
  });

  it("sagt nie gesehen, lange her und abgebrochen", async () => {
    await film("Nie");
    await film("Lange", { watch: seen() });
    await film("Abgebrochen", { watch: { anna: { position: 500, at: LONG_AGO } } });
    await film("Gerade begonnen", { rating: 2, watch: { anna: { position: 500, at: RECENT } } });
    await film("Unbekannt wann", { rating: 2, watch: { anna: { position: 500 } } });
    await film("Frisch", { rating: 2, added: RECENT });
    await film("Favorit", { rating: 2, watch: { anna: { favorite: true } } });
    expect(await reasonsOf("Nie")).toEqual(["never"]);
    expect(await reasonsOf("Lange")).toEqual(["long"]);
    expect(await reasonsOf("Abgebrochen")).toEqual(["givenUp"]);
    for (const title of ["Gerade begonnen", "Unbekannt wann", "Frisch", "Favorit"]) expect(await reasonsOf(title)).toBeUndefined();
  });

  it("nennt „einmal gesehen, lange her“ nur, was niemand mehrmals gesehen hat", async () => {
    await film("Einmal", { watch: seen() });
    await film("Oft", { watch: { anna: { seen: true, at: LONG_AGO, plays: 4 }, ben: { seen: true, at: LONG_AGO } } });
    await film("Unbekannt oft", { watch: { anna: { seen: true, at: LONG_AGO, plays: 0 }, ben: { seen: true, at: LONG_AGO } } });
    await film("Oft und schlecht", { rating: 3, watch: { anna: { seen: true, at: LONG_AGO, plays: 4 } } });
    await watched.choose(["jellyfin:media:8096:anna"], "all");
    const o = await overview();
    const of = (t: string) => o.items.find((i) => i.title === t);
    expect(of("Einmal")!.reasons).toMatchObject([{ kind: "long", once: true }]);
    expect(of("Oft")).toBeUndefined();
    expect(of("Unbekannt oft")!.reasons).toMatchObject([{ kind: "long", once: false }]);
    expect(of("Oft und schlecht")).toMatchObject({ plays: 4 });
    expect(of("Oft und schlecht")!.reasons.map((r) => r.kind)).toEqual(["rating"]);
  });

  it("zählt bei Plex, wie oft: beim Besitzer aus dem Eintrag, bei den anderen aus dem Verlauf", async () => {
    setSettings(db, { libraryRefresh: [{ kind: "plex", url: "http://plex:32400", token: "t" }], watched: undefined });
    const at = Date.parse(LONG_AGO) / 1000;
    const files = [];
    for (const name of ["Einmal", "Zweimal", "Besitzerin oft"]) files.push(await film(name, { server: false }));
    const plex = new FakePlex(
      files.map((f, i) => ({
        ratingKey: `p${i}`,
        type: "movie",
        file: f.file,
        addedAt: at - 1000,
        ...(i === 2 ? { viewCount: 3, lastViewedAt: at } : {}),
      })),
    );
    plex.history = [
      { ratingKey: "p0", accountID: 7, viewedAt: at },
      { ratingKey: "p1", accountID: 7, viewedAt: at },
      { ratingKey: "p1", accountID: 7, viewedAt: at - 10 },
    ];
    watched = new WatchedService({
      db,
      bus: new EventBus(),
      log: quiet,
      pathMap: [],
      inFileQueue: (work) => work(),
      refresh: async () => {},
      fetch: (url, init) => plex.fetch(url, init),
      now: () => NOW,
    });
    sortOut = new SortOutService({ db, watched, now: () => NOW });
    await watched.choose(["plex:plex:32400:1", "plex:plex:32400:7"], "any");
    const o = await overview();
    expect(o.items.map((i) => [i.title, i.reasons])).toMatchObject([["Einmal", [{ kind: "long", once: true }]]]);
  });

  it("nennt einen Film, den der Server nicht kennt, nie einen klaren Fall und stellt ihn hinten an", async () => {
    await film("Fremd", { rating: 3, size: 900, server: false });
    await film("Bekannt", { rating: 3, size: 1, watch: seen(SOME_TIME_AGO) });
    const o = await overview();
    expect(o.items.map((i) => [i.title, Boolean(i.unsure)])).toEqual([
      ["Bekannt", false],
      ["Fremd", true],
    ]);
    expect(isClear(o.items[1]!.reasons, o.items[1]!.unsure)).toBe(false);
    setSettings(db, { libraryRefresh: [] });
    expect((await overview()).items.map((i) => Boolean(i.unsure))).toEqual([false, false]);
  });

  it("sagt „dazugekommen: unbekannt“ und nennt so einen Film nie „lange da“", async () => {
    const a = await film("Ohne Datum", { rating: 3 });
    jellyfin.items.find((i) => i.path === a.file)!.added = "";
    const [item] = (await overview()).items;
    expect(item).toMatchObject({ addedUnknown: true });
    expect(item!.reasons.map((r) => r.kind)).toEqual(["rating"]);
  });

  it("zählt Sprache nur, wenn jede Spur ihre nennt, und Bildqualität nie allein", async () => {
    setSettings(db, { sortOut: { languages: ["de"] } });
    await film("Französisch", { media: { audio: ["fr"] }, watch: seen(SOME_TIME_AGO) });
    await film("Mit Untertitel", { media: { audio: ["fr"], subtitles: ["de"] } });
    await film("Ohne Angabe", { media: { audio: [undefined] } });
    await film("Nur SD", { media: { resolution: "480p" }, watch: seen(SOME_TIME_AGO) });
    await film("SD und alt", { media: { resolution: "480p" }, watch: seen() });
    const all = await overview();
    const of = (t: string) => all.items.find((i) => i.title === t)?.reasons.map((r) => r.kind) ?? [];
    expect(of("Französisch")).toEqual(["language"]);
    expect(of("Mit Untertitel")).toEqual(["never"]);
    expect(of("Ohne Angabe")).toEqual(["never"]);
    expect(of("Nur SD")).toEqual([]);
    expect(of("SD und alt")).toEqual(["long", "quality"]);
  });

  it("lässt abgeschaltete Gründe weg", async () => {
    await film("Nie", { rating: 3 });
    sortOut.saveSettings({ off: ["never"] });
    expect(await reasonsOf("Nie")).toEqual(["rating"]);
  });

  it("ordnet starke und mehrere Gründe zuerst, dann die Größe; die Größe allein ist kein Grund", async () => {
    await film("Riesig", { size: 500, watch: seen(SOME_TIME_AGO) });
    await film("Nie klein", { size: 10 });
    await film("Nie groß", { size: 200, drive: 1 });
    await film("Zwei", { size: 5, rating: 3 });
    await film("Stark", { size: 1, rating: 3, watch: seen(SOME_TIME_AGO) });
    expect(await listed()).toEqual(["Zwei", "Stark", "Nie groß", "Nie klein"]);
  });

  it("markiert Teile einer Filmreihe", async () => {
    const one = await film("Teil 1");
    const two = await film("Teil 2", { rating: 3 });
    saveCollection(db, {
      id: "c",
      name: "Reihe",
      parts: ["1", "2", "3"].map((id, i) => ({ id, title: `Teil ${id}`, releaseDate: `200${i}-01-01` })),
    });
    for (const t of [one, two]) setMovieDetails(db, t.title, { runtime: null, collectionId: "c", tmdbId: t.title.externalId });
    const o = await overview();
    expect(o.items.find((i) => i.title === "Teil 2")?.part).toEqual({ name: "Reihe", index: 2, owned: 2, total: 3 });
  });

  it("kommt ohne Medienserver aus und sagt nichts über Gesehenes", async () => {
    setSettings(db, { libraryRefresh: [] });
    await film("Schwach", { rating: 3, server: false });
    await film("Sonst", { rating: 8, server: false });
    const o = await overview();
    expect(o.configured).toBe(false);
    expect(o.items.map((i) => [i.title, i.watch, i.reasons.map((r) => r.kind)])).toEqual([["Schwach", "unknown", ["rating"]]]);
  });

  it("sagt bei einem Film, den der Server nicht kennt, dass Gesehenes unbekannt ist", async () => {
    await film("Fremd", { rating: 3, server: false });
    const [item] = (await overview()).items;
    expect(item).toMatchObject({ title: "Fremd", watch: "unknown" });
    expect(item!.reasons.map((r) => r.kind)).toEqual(["rating"]);
  });

  it("listet nichts, solange niemand ausgewählt ist oder jemand Gewähltes fehlt", async () => {
    await film("Nie", { rating: 3 });
    await watched.choose(["jellyfin:media:8096:weg"], "all");
    const o = await overview();
    expect(o.stale).toBe(true);
    expect(o.items).toEqual([]);
  });

  it("listet nichts, bevor die Personen bestätigt sind", async () => {
    await film("Nie", { rating: 3 });
    setSettings(db, { watched: undefined });
    services();
    const o = await overview();
    expect(o.unchosen).toBe(true);
    expect(o.items).toEqual([]);
  });

  it("löscht nicht, wenn sich die Aufbewahrung seit der Vorschau geändert hat", async () => {
    const a = await film("A", { rating: 3 });
    await sortOut.choose(a.key, "go");
    const [chosen] = await sortOut.preview([a.key]);
    if (!chosen || "refused" in chosen) throw new Error("no preview");
    setSettings(db, { backupDays: 30 });
    const results = await sortOut.remove([{ key: a.key, signature: chosen.signature }], chosen.backupDays);
    expect(results).toMatchObject([{ status: "skipped" }]);
    await expect(fs.stat(a.file)).resolves.toBeDefined();
  });

  it("löscht nicht, wenn sich seit der Vorschau am Gesehenen etwas geändert hat", async () => {
    const a = await film("A", { rating: 3 });
    await sortOut.choose(a.key, "go");
    const [chosen] = await sortOut.preview([a.key]);
    if (!chosen || "refused" in chosen) throw new Error("no preview");
    // Marked as watched by hand: no date, so nothing protects it
    jellyfin.items.at(-1)!.watch = { anna: { seen: true } };
    expect(await sortOut.remove([{ key: a.key, signature: chosen.signature }])).toMatchObject([{ status: "skipped" }]);
    await expect(fs.stat(a.file)).resolves.toBeDefined();
  });

  it("sagt, wenn für einen Film gerade eine bessere Fassung unterwegs ist („Geht besser“)", async () => {
    const a = await film("A", { rating: 3 });
    await film("B", { rating: 3 });
    const wish = () =>
      upsertQuasarrDownload(db, {
        id: "d",
        releaseId: "r",
        title: "A.2160p",
        category: "movies",
        titleId: a.title.id,
        state: "downloading",
        wish: true,
      });
    wish();
    const downloads = async () => (await overview()).items.map((i) => [i.title, Boolean(i.download)]).sort();
    expect(await downloads()).toEqual([
      ["A", true],
      ["B", false],
    ]);
    // Put away under "Could be better": nothing is coming any more
    dismissQuasarrWish(db, "d");
    expect(await downloads()).toEqual([
      ["A", false],
      ["B", false],
    ]);
  });

  it("nennt Staffeln von Serien wie bisher", async () => {
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "900", kind: "series", title: "Serie", rootFolder: tv });
    const file = path.join(tv, "Serie", "Staffel 1", "Serie S01E01.mkv");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "x");
    upsertLibraryFile(db, { titleId: title.id, path: file, size: 1, season: 1, episode: 1 });
    jellyfin.items.push(
      { id: "s", type: "Series", ids: { Tmdb: "900" }, status: "Ended" },
      { id: "e", type: "Episode", path: file, seriesId: "s", season: 1, episode: 1, watch: seen() },
    );
    const [item] = (await overview()).items;
    expect(item).toMatchObject({ title: "Serie", season: 1, watch: "seen" });
    expect(item!.reasons.map((r) => r.kind)).toEqual(["long"]);
  });
});

describe("Aussortieren: wählen und löschen", () => {
  it("behält für immer, lässt das zurücknehmen und macht den letzten Schritt rückgängig", async () => {
    const a = await film("A");
    const b = await film("B");
    await sortOut.choose(a.key, "keep");
    await sortOut.choose(b.key, "go");
    // After a restart
    services();
    let o = await overview();
    expect(Object.fromEntries(o.items.map((i) => [i.title, i.choice]))).toEqual({ A: "keep", B: "go" });
    expect(listKeeps(db).map((k) => k.title)).toEqual(["A"]);
    expect(sortOut.undo()).toBe(b.key);
    expect(sortOut.undo()).toBe(a.key);
    expect(sortOut.undo()).toBeUndefined();
    expect(listKeeps(db)).toEqual([]);
    await sortOut.choose(a.key, "keep");
    watched.unkeep({ provider: "tmdb", kind: "movie", externalId: a.title.externalId, season: -1 });
    o = await overview();
    expect(o.items.find((i) => i.title === "A")?.choice).toBeUndefined();
  });

  it("zeigt nicht, was ohne Wahl schon behalten wird", async () => {
    const a = await film("A");
    await film("B");
    addKeep(db, { provider: "tmdb", kind: "movie", externalId: a.title.externalId, season: -1, title: "A" });
    expect((await overview()).items.map((i) => i.title)).toEqual(["B"]);
  });

  it("merkt sich „später“ und lässt eine Wahl wieder fallen", async () => {
    const a = await film("A");
    await sortOut.choose(a.key, "later");
    expect((await overview()).items[0]).toMatchObject({ choice: "later" });
    await sortOut.choose(a.key, null);
    expect((await overview()).items[0]!.choice).toBeUndefined();
  });

  it("löscht nur Gewähltes, nach Vorschau, in die Sicherung, und holt es zurück", async () => {
    const a = await film("A", { rating: 3 });
    const b = await film("B", { rating: 3, drive: 1 });
    await sortOut.choose(a.key, "go");
    const [chosen, other] = await sortOut.preview([a.key, b.key]);
    expect(other).toHaveProperty("refused");
    if (!chosen || "refused" in chosen) throw new Error("no preview");
    const [result] = await sortOut.remove([{ key: a.key, signature: chosen.signature }]);
    expect(result).toMatchObject({ status: "deleted", title: "A" });
    await expect(fs.stat(a.file)).rejects.toThrow();
    expect((await fs.readdir(path.dirname(a.file))).every((f) => f.includes(".namarr-bak-"))).toBe(true);
    expect(getLibraryFileByPath(db, a.file)).toBeUndefined();
    expect((await overview()).items.map((i) => i.title)).toEqual(["B"]);
    await jobs.undo({ operationIds: result!.operationIds });
    await expect(fs.stat(a.file)).resolves.toBeDefined();
    // Back again: it has to be chosen anew
    expect((await overview()).items.find((i) => i.title === "A")?.choice).toBeUndefined();
  });

  it("löscht auch ohne Medienserver, mit Vorschau", async () => {
    setSettings(db, { libraryRefresh: [] });
    const a = await film("A", { rating: 3, server: false });
    await sortOut.choose(a.key, "go");
    const [chosen] = await sortOut.preview([a.key]);
    if (!chosen || "refused" in chosen) throw new Error("no preview");
    expect(await sortOut.remove([{ key: a.key, signature: chosen.signature }])).toMatchObject([{ status: "deleted" }]);
  });

  it("löscht nicht, was nach der Wahl Favorit wurde oder gerade gesehen wird", async () => {
    const a = await film("A", { rating: 3 });
    await sortOut.choose(a.key, "go");
    const [chosen] = await sortOut.preview([a.key]);
    if (!chosen || "refused" in chosen) throw new Error("no preview");
    jellyfin.items.at(-1)!.watch = { anna: { position: 5, at: RECENT } };
    expect(await sortOut.remove([{ key: a.key, signature: chosen.signature }])).toMatchObject([{ status: "skipped" }]);
    await expect(fs.stat(a.file)).resolves.toBeDefined();
    expect((await overview()).items).toEqual([]);
  });

  it("löscht keine gewählte Staffel, die inzwischen wieder gesehen wurde", async () => {
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "900", kind: "series", title: "Serie", rootFolder: tv });
    const file = path.join(tv, "Serie", "Staffel 1", "Serie S01E01.mkv");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "x");
    upsertLibraryFile(db, { titleId: title.id, path: file, size: 1, season: 1, episode: 1 });
    jellyfin.items.push(
      { id: "s", type: "Series", ids: { Tmdb: "900" }, status: "Ended" },
      { id: "e", type: "Episode", path: file, seriesId: "s", season: 1, episode: 1, watch: seen() },
    );
    const key = `${title.id}:1`;
    await sortOut.choose(key, "go");
    const [chosen] = await sortOut.preview([key]);
    if (!chosen || "refused" in chosen) throw new Error("no preview");
    jellyfin.items.at(-1)!.watch = seen(RECENT);
    expect(await sortOut.remove([{ key, signature: chosen.signature }])).toMatchObject([{ status: "skipped" }]);
    await expect(fs.stat(file)).resolves.toBeDefined();
    const o = await overview();
    expect(o.items).toEqual([]);
    expect(o.heldBack).toBe(1);
  });

  it("überspringt, was es nicht mehr gibt, statt ganz abzubrechen", async () => {
    const a = await film("A", { rating: 3 });
    await sortOut.choose(a.key, "go");
    const [chosen] = await sortOut.preview([a.key]);
    if (!chosen || "refused" in chosen) throw new Error("no preview");
    const results = await sortOut.remove([
      { key: "999:m", signature: "x" },
      { key: a.key, signature: chosen.signature },
    ]);
    expect(results.map((r) => r.status)).toEqual(["skipped", "deleted"]);
  });
});
