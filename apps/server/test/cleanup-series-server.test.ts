import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  addKeep,
  type Db,
  insertOperation,
  openDatabase,
  setSettings,
  syncLibraryEpisodes,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { selectableSeasons } from "~/lib/cleanup-series";
import { CleanupService } from "~/server/cleanup.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { LibraryService } from "~/server/library.server";
import { WatchedService } from "~/server/watched.server";
import { FakeJellyfin, FakePlex, type Watch } from "./fake-media";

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

let tmp: string;
let tv: string;
let db: Db;
let jellyfin: FakeJellyfin;
let watched: WatchedService;
let cleanup: CleanupService;
let jobs: JobService;
let library: LibraryService;

const quiet = { info: () => {}, error: () => {}, warn: () => {} };

beforeEach(async () => {
  fail.rename = undefined;
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-seasons-")));
  tv = path.join(tmp, "tv");
  await fs.mkdir(tv);
  db = openDatabase(":memory:");
  setSettings(db, {
    folders: [{ path: tv, name: "TV", kind: "series" }],
    libraryRefresh: [{ kind: "jellyfin", url: "http://media:8096", token: "secret-token" }],
  });
  // Something watched long ago: since then the server could have told what was never played
  jellyfin = new FakeJellyfin([{ id: "sign", type: "Movie", path: "/elsewhere/sign.mkv", watch: seen("2020-01-01T00:00:00Z") }]);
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

async function write(file: string, content = path.basename(file)) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  return file;
}

type Ep = { s: number; e: number; watch?: Record<string, Watch>; added?: string };
let next = 0;

/** A series whose episodes are files in "Staffel N" folders. */
async function series(name: string, episodes: Ep[], status: "Ended" | "Continuing" = "Ended") {
  const n = String(++next);
  const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: n, kind: "series", title: name, year: 2010, rootFolder: tv });
  jellyfin.items.push({ id: `s${n}`, type: "Series", ids: { Tmdb: n }, status });
  const files: string[] = [];
  for (const { s, e, watch, added } of episodes) {
    const file = await write(path.join(tv, name, `Staffel ${s}`, `${name} S0${s}E0${e}.mkv`), "x".repeat(10));
    upsertLibraryFile(db, { titleId: title.id, path: file, size: 10, season: s, episode: e });
    jellyfin.items.push({ id: `e${n}-${s}-${e}`, type: "Episode", path: file, seriesId: `s${n}`, season: s, episode: e, watch, added });
    files.push(file);
  }
  return { title, files, id: `s${n}` };
}

const all = async () => (await cleanup.overview()).series;
const the = async (name: string) => (await all()).find((s) => s.title === name)!;
const season = async (name: string, n: number) => (await the(name)).seasons.find((s) => s.season === n)!;
const locks = async (name: string) => (await the(name)).seasons.map((s) => s.lock);

async function ticked(name: string, n: number) {
  return { id: (await the(name)).id, season: n, mark: (await season(name, n)).mark };
}

async function previewed(name: string, n: number) {
  const chosen = await ticked(name, n);
  const [preview] = await cleanup.previewSeasons([chosen]);
  if (!preview || "refused" in preview) throw new Error(preview?.refused ?? "no preview");
  return { chosen, preview };
}

async function remove(name: string, n: number) {
  const { chosen, preview } = await previewed(name, n);
  return cleanup.removeSeasons([{ ...chosen, signature: preview.signature }]);
}

const tree = async () =>
  (await fs.readdir(tv, { recursive: true, withFileTypes: true }))
    .filter((e) => !e.isDirectory())
    .map((e) => path.relative(tv, path.join(e.parentPath, e.name)).replace(/(\.namarr-bak)-\d+$/, "$1"))
    .sort();

describe("Serien beim Aufräumen", () => {
  it("nennt je Staffel Folgen, Größe und wann zuletzt angesehen wurde", async () => {
    await series("Serie", [
      { s: 1, e: 1, watch: seen() },
      { s: 1, e: 2, watch: seen() },
      { s: 2, e: 1 },
    ]);
    const s = await the("Serie");
    expect(s.seasons.map((x) => [x.season, x.episodes, x.size, x.watch, x.played])).toEqual([
      [1, 2, 20, "long", true],
      [2, 1, 10, "never", false],
    ]);
    expect(s.seasons[0]!.lastPlayed).toBe(Date.parse(LONG_AGO));
  });

  it("zählt „nie“ und „lange nicht“ nur, wenn jede Folge so ist und lange genug da ist", async () => {
    await series("Teils", [
      { s: 1, e: 1, watch: seen() },
      { s: 1, e: 2 },
    ]);
    await series("Frisch", [{ s: 1, e: 1, added: RECENT }]);
    await series("Neulich", [{ s: 1, e: 1, watch: seen(RECENT) }]);
    const teils = await season("Teils", 1);
    expect([teils.lock, teils.watch]).toEqual(["partial", undefined]);
    const frisch = await season("Frisch", 1);
    expect([frisch.fresh, frisch.watch]).toEqual([true, undefined]);
    const neulich = await season("Neulich", 1);
    expect([neulich.recent, neulich.watch]).toEqual([true, undefined]);
  });

  it("sperrt Favoriten der Serie, der Staffel und einer Folge, auch Angefangenes", async () => {
    const whole = await series("Geliebt", [
      { s: 1, e: 1 },
      { s: 2, e: 1 },
    ]);
    jellyfin.items.find((i) => i.id === whole.id)!.watch = { ben: { favorite: true } };
    const one = await series("Eine Staffel", [
      { s: 1, e: 1 },
      { s: 2, e: 1 },
    ]);
    jellyfin.items.push({ id: "fav", type: "Season", seriesId: one.id, season: 2, watch: { anna: { favorite: true } } });
    await series("Folge", [{ s: 1, e: 1, watch: { anna: { favorite: true } } }]);
    await series("Halb", [{ s: 1, e: 1, watch: { anna: { position: 100 } } }]);
    expect(await locks("Geliebt")).toEqual(["favorite", "favorite"]);
    expect(await locks("Eine Staffel")).toEqual([undefined, "favorite"]);
    expect(await locks("Folge")).toEqual(["favorite"]);
    expect(await locks("Halb")).toEqual(["started"]);
  });

  it("sperrt die neueste Staffel einer laufenden Serie, die einer beendeten nicht", async () => {
    const eps = [
      { s: 1, e: 1, watch: seen() },
      { s: 2, e: 1, watch: seen() },
    ];
    await series("Läuft", eps, "Continuing");
    await series("Zu Ende", eps);
    const due = await series("Kommt noch", [{ s: 1, e: 1, watch: seen() }]);
    syncLibraryEpisodes(db, due.title.id, [{ season: 1, episode: 2, airDate: "2027-03-01" }]);
    expect(await locks("Läuft")).toEqual([undefined, "running"]);
    expect(await locks("Zu Ende")).toEqual([undefined, undefined]);
    expect(await locks("Kommt noch")).toEqual(["running"]);
  });

  it("sperrt beide Staffeln, die sich eine Datei teilen, und zählt sie einmal", async () => {
    const s = await series("Doppelfolge", [{ s: 1, e: 1 }]);
    upsertLibraryFile(db, { titleId: s.title.id, path: s.files[0]!, size: 10, season: 1, episode: 1, episodes: ["1x1", "2x1"] });
    expect((await the("Doppelfolge")).seasons.map((x) => [x.lock, x.size])).toEqual([
      ["shared", 10],
      ["shared", 0],
    ]);
  });

  it("zeigt ohne Medienserver Liste und Größen, aber nichts über das Ansehen", async () => {
    await series("Serie", [
      { s: 1, e: 1, watch: seen() },
      { s: 2, e: 1 },
    ]);
    setSettings(db, { libraryRefresh: [], watched: undefined });
    const s = await the("Serie");
    expect(s.seasons.map((x) => [x.size, x.played, x.lastPlayed, x.watch, x.unsure, x.lock])).toEqual([
      [10, undefined, undefined, undefined, undefined, undefined],
      [10, undefined, undefined, undefined, undefined, undefined],
    ]);
  });

  it("lässt „Alle“ aus, was man nicht weiß, wenn der Server nicht antwortet", async () => {
    await series("Serie", [{ s: 1, e: 1, watch: seen() }]);
    jellyfin.down = true;
    const overview = await cleanup.overview(true);
    expect(overview.warning).toEqual({ kind: "unreachable" });
    expect(overview.series[0]!.seasons[0]).toMatchObject({ unsure: true });
    expect(selectableSeasons(overview.series[0]!.seasons)).toEqual([]);
  });

  it("nimmt Behaltene aus „Sort out“ mit und gibt sie wieder frei", async () => {
    await series("Serie", [{ s: 1, e: 1 }]);
    addKeep(db, { provider: "tmdb", kind: "series", externalId: String(next), season: 1, title: "Serie" });
    expect(await season("Serie", 1)).toMatchObject({ kept: true });
    cleanup.unkeepSeasons([{ id: (await the("Serie")).id, season: 1 }]);
    expect((await season("Serie", 1)).kept).toBeUndefined();
  });
});

describe("Staffeln löschen", () => {
  const two = async () => {
    const s = await series("Serie", [
      { s: 1, e: 1, watch: seen() },
      { s: 1, e: 2, watch: seen() },
      { s: 2, e: 1 },
    ]);
    await write(path.join(tv, "Serie/Staffel 1/Serie S01E01.de.srt"));
    await write(path.join(tv, "Serie/tvshow.nfo"));
    syncLibraryEpisodes(db, s.title.id, [
      { season: 1, episode: 1, airDate: "2020-01-01" },
      { season: 1, episode: 2, airDate: "2020-01-08" },
      { season: 2, episode: 1, airDate: "2021-01-01" },
    ]);
    return s;
  };
  const untouched = async () => {
    expect((await tree()).filter((f) => f.endsWith(".namarr-bak"))).toEqual([]);
  };

  it("verschiebt nur die Staffel, zählt sie nicht als fehlend und holt sie mit Rückgängig zurück", async () => {
    const s = await two();
    const [result] = await remove("Serie", 1);
    expect(result).toMatchObject({ status: "deleted", season: 1 });
    expect(await tree()).toEqual([
      "Serie/Staffel 1/Serie S01E01.de.srt.namarr-bak",
      "Serie/Staffel 1/Serie S01E01.mkv.namarr-bak",
      "Serie/Staffel 1/Serie S01E02.mkv.namarr-bak",
      "Serie/Staffel 2/Serie S02E01.mkv",
      "Serie/tvshow.nfo",
    ]);
    const today = new Date(NOW);
    expect(library.listOverview(today)).toMatchObject([{ missingCount: 0 }]);
    await jobs.undo({ operationIds: result!.operationIds });
    expect(library.listOverview(today)).toMatchObject([{ missingCount: 0, totalEpisodes: 3 }]);
    expect((await tree()).filter((f) => f.endsWith(".namarr-bak"))).toEqual([]);
    expect(s.files).toHaveLength(3);
  });

  it("holt alles zurück, wenn eine Folge gesperrt ist und sich nicht verschieben lässt", async () => {
    await two();
    const { chosen, preview } = await previewed("Serie", 1);
    fail.rename = (from) => {
      if (from.endsWith("E02.mkv")) throw Object.assign(new Error("locked"), { code: "EBUSY" });
    };
    expect(await cleanup.removeSeasons([{ ...chosen, signature: preview.signature }])).toMatchObject([{ status: "failed" }]);
    await untouched();
  });

  it("löscht nichts, wenn sich eine Datei seit der Vorschau geändert hat", async () => {
    const s = await two();
    const { chosen, preview } = await previewed("Serie", 1);
    await fs.writeFile(s.files[0]!, "replaced by another");
    expect(await cleanup.removeSeasons([{ ...chosen, signature: preview.signature }])).toMatchObject([{ status: "skipped" }]);
    await untouched();
  });

  it("löscht keine Staffel, die inzwischen angesehen wurde", async () => {
    await two();
    const { chosen, preview } = await previewed("Serie", 2);
    jellyfin.items.find((i) => i.id.endsWith("-2-1"))!.watch = seen(RECENT);
    expect(await cleanup.removeSeasons([{ ...chosen, signature: preview.signature }])).toMatchObject([{ status: "skipped" }]);
    await untouched();
  });

  it("verweigert Gesperrtes und Behaltenes, auch wenn danach gefragt wird", async () => {
    await series("Läuft", [{ s: 1, e: 1 }], "Continuing");
    await series("Serie", [{ s: 1, e: 1 }]);
    cleanup.keepSeasons([{ id: (await the("Serie")).id, season: 1 }]);
    const asked = [await ticked("Läuft", 1), await ticked("Serie", 1)];
    expect((await cleanup.previewSeasons(asked)).map((p) => "refused" in p)).toEqual([true, true]);
    const results = await cleanup.removeSeasons(asked.map((c) => ({ ...c, signature: "" })));
    expect(results.map((r) => r.status)).toEqual(["skipped", "skipped"]);
    await untouched();
  });

  it("löscht nichts, wenn der Server nicht antwortet", async () => {
    await two();
    const { chosen, preview } = await previewed("Serie", 1);
    jellyfin.down = true;
    await expect(cleanup.removeSeasons([{ ...chosen, signature: preview.signature }])).rejects.toThrow();
    await untouched();
  });
});

describe("Schutz bei Serien", () => {
  /** A season of its own in namarr, season 2 of a series on the server. */
  async function anime() {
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
    );
  }

  it("Anime: der Favorit an der Staffel, wie der Server sie zählt, hält sie", async () => {
    await anime();
    jellyfin.items.push({ id: "s2", type: "Season", seriesId: "s", season: 2, watch: { anna: { favorite: true } } });
    expect(await locks("Anime 2")).toEqual(["favorite"]);
  });

  it("zählt auch Folgen, die nur der Server hat", async () => {
    await anime();
    jellyfin.items.push({ id: "e3", type: "Episode", path: "/elsewhere/s2e2.mkv", seriesId: "s", season: 2, episode: 2 });
    expect(await locks("Anime 2")).toEqual(["partial"]);
  });

  it("„Eine Person reicht“ heißt: eine Person hat die ganze Staffel gesehen", async () => {
    await series("Serie", [
      { s: 1, e: 1, watch: { anna: { seen: true, at: LONG_AGO } } },
      { s: 1, e: 2, watch: { ben: { seen: true, at: LONG_AGO } } },
    ]);
    await watched.choose(["jellyfin:media:8096:anna", "jellyfin:media:8096:ben"], "any");
    expect(await locks("Serie")).toEqual(["partial"]);
  });

  it("weiß nichts, wenn der Server eine Staffel anders zählt, und nennt sie nie „nie angesehen“", async () => {
    await series("Serie", [{ s: 1, e: 1 }]);
    jellyfin.items.find((i) => i.id.endsWith("-1-1"))!.season = 2;
    const s = await season("Serie", 1);
    expect([s.unsure, s.watch, s.played]).toEqual([true, undefined, undefined]);
  });

  it("Plex kennt kein Ende einer Serie, darum bleibt die neueste Staffel", async () => {
    const plex = new FakePlex();
    setSettings(db, { libraryRefresh: [{ kind: "plex", url: "http://media:32400", token: "plex-token" }], watched: undefined });
    jellyfin.fetch = plex.fetch;
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "5", kind: "series", title: "Serie", rootFolder: tv });
    plex.items.push({ ratingKey: "show", type: "show", guids: ["tmdb://5"] });
    for (const n of [1, 2]) {
      const file = await write(path.join(tv, "Serie", `Staffel ${n}`, `Serie S0${n}E01.mkv`));
      upsertLibraryFile(db, { titleId: title.id, path: file, size: 10, season: n, episode: 1 });
      plex.items.push({ ratingKey: `e${n}`, type: "episode", file, grandparentRatingKey: "show", parentIndex: n, index: 1 });
    }
    await watched.choose(["plex:media:32400:1"], "all");
    expect(await locks("Serie")).toEqual([undefined, "running"]);
  });
});

describe("Was nur eine Zeile schützt", () => {
  it("hält eine geliebte Serie auch dann, wenn der Server die Folge nicht kennt", async () => {
    const s = await series("Geliebt", [{ s: 1, e: 1 }]);
    jellyfin.items = jellyfin.items.filter((i) => i.type !== "Episode");
    jellyfin.items.find((i) => i.id === s.id)!.watch = { anna: { favorite: true } };
    expect(await locks("Geliebt")).toEqual(["favorite"]);
  });

  it("zeigt keine Vorschau, wenn die Staffel nach dem Ankreuzen angesehen wurde", async () => {
    await series("Serie", [{ s: 1, e: 1 }]);
    const chosen = await ticked("Serie", 1);
    jellyfin.items.find((i) => i.id.endsWith("-1-1"))!.watch = seen(RECENT);
    await watched.read(true);
    expect((await cleanup.previewSeasons([chosen]))[0]).toHaveProperty("refused");
  });

  it("sperrt auch ohne Medienserver eine Staffel, zu der noch etwas kommt", async () => {
    const s = await series("Läuft", [{ s: 1, e: 1 }]);
    syncLibraryEpisodes(db, s.title.id, [{ season: 1, episode: 2, airDate: "2027-03-01" }]);
    setSettings(db, { libraryRefresh: [], watched: undefined });
    expect(await locks("Läuft")).toEqual(["running"]);
  });

  it("lässt Poster und Infodatei der Serie liegen, wenn die Folgen ohne Staffelordner daliegen", async () => {
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "90", kind: "series", title: "Flach", rootFolder: tv });
    jellyfin.items.push({ id: "s90", type: "Series", ids: { Tmdb: "90" }, status: "Ended" });
    const file = await write(path.join(tv, "Flach", "Flach S01E01.mkv"));
    await write(path.join(tv, "Flach", "poster.jpg"));
    await write(path.join(tv, "Flach", "tvshow.nfo"));
    upsertLibraryFile(db, { titleId: title.id, path: file, size: 10, season: 1, episode: 1 });
    jellyfin.items.push({ id: "f1", type: "Episode", path: file, seriesId: "s90", season: 1, episode: 1 });
    await remove("Flach", 1);
    expect(await tree()).toEqual(["Flach/Flach S01E01.mkv.namarr-bak", "Flach/poster.jpg", "Flach/tvshow.nfo"]);
  });
});

describe("Nur die Staffel selbst geht", () => {
  it("lässt eine Folge der Specials im Ordner Extras der Staffel liegen", async () => {
    const s = await series("Serie", [{ s: 1, e: 1, watch: seen() }]);
    const special = await write(path.join(tv, "Serie/Staffel 1/Extras/Serie S00E01.mkv"));
    upsertLibraryFile(db, { titleId: s.title.id, path: special, size: 10, season: 0, episode: 1 });
    jellyfin.items.push({ id: "sp", type: "Episode", path: special, seriesId: s.id, season: 0, episode: 1 });
    expect((await previewed("Serie", 1)).preview.files.map((f) => path.basename(f.path))).toEqual(["Serie S01E01.mkv"]);
  });

  it("lässt eine Folge einer anderen Staffel liegen, die wie ein Extra heißt", async () => {
    const s = await series("Serie", [{ s: 1, e: 1, watch: seen() }]);
    const short = await write(path.join(tv, "Serie/Staffel 1/Serie S02E01-short.mkv"));
    upsertLibraryFile(db, { titleId: s.title.id, path: short, size: 10, season: 2, episode: 1 });
    await remove("Serie", 1);
    await expect(fs.stat(short)).resolves.toBeDefined();
  });
});

describe("Was man bei Staffeln nicht weiß", () => {
  it("lässt die neueste Staffel stehen, wenn die Folge nicht gefunden wird und anders gezählt ist als beim Server", async () => {
    const title = upsertLibraryTitle(db, {
      provider: "tvdb",
      externalId: "77",
      kind: "series",
      title: "Absolut",
      rootFolder: tv,
      order: "absolute",
    });
    const file = await write(path.join(tv, "Absolut", "Staffel 1", "Absolut S01E01.mkv"));
    upsertLibraryFile(db, { titleId: title.id, path: file, size: 10, season: 1, episode: 1 });
    jellyfin.items.push(
      { id: "abs", type: "Series", ids: { Tvdb: "77" }, status: "Continuing" },
      { id: "other", type: "Episode", path: "/elsewhere/a.mkv", seriesId: "abs", season: 1, episode: 1 },
    );
    syncLibraryEpisodes(db, title.id, [{ season: 1, episode: 2, airDate: "2027-03-01" }]);
    expect(await locks("Absolut")).toEqual(["running"]);
  });

  it("lässt die neueste Staffel stehen, wenn der Server die Serie gar nicht kennt", async () => {
    await series("Fremd", [{ s: 1, e: 1 }]);
    jellyfin.items = jellyfin.items.filter((i) => i.type === "Movie");
    expect(await locks("Fremd")).toEqual(["running"]);
  });

  it("nennt bei Plex nichts „nie“, wenn der Verlauf Einträge ohne Folge kennt", async () => {
    const plex = new FakePlex();
    setSettings(db, { libraryRefresh: [{ kind: "plex", url: "http://media:32400", token: "plex-token" }], watched: undefined });
    jellyfin.fetch = plex.fetch;
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "5", kind: "series", title: "Serie", rootFolder: tv });
    plex.items.push({ ratingKey: "show", type: "show", guids: ["tmdb://5"] });
    for (const n of [1, 2]) {
      const file = await write(path.join(tv, "Serie", `Staffel ${n}`, `Serie S0${n}E01.mkv`));
      upsertLibraryFile(db, { titleId: title.id, path: file, size: 10, season: n, episode: 1 });
      plex.items.push({ ratingKey: `e${n}`, type: "episode", file, grandparentRatingKey: "show", parentIndex: n, index: 1 });
    }
    plex.history = [{ ratingKey: "gone", accountID: 1, viewedAt: 1_580_000_000 }];
    await watched.choose(["plex:media:32400:1"], "all");
    const s = await season("Serie", 1);
    expect([s.played, s.watch]).toEqual([undefined, undefined]);
  });
});

/** The rules main held for seasons, each on its own. */
describe("Regeln für Staffeln, je eine", () => {
  const watchOf = async (name: string, n = 1) => (await season(name, n)).watch;
  /** Another episode of the season, on the server too unless said otherwise. */
  async function episode(s: { title: { id: number }; id: string }, file: string, e: number, extra: object = {}) {
    await write(file);
    upsertLibraryFile(db, { titleId: s.title.id, path: file, size: 10, season: 1, episode: e });
    jellyfin.items.push({ id: `x${e}`, type: "Episode", path: file, seriesId: s.id, season: 1, episode: e, ...extra });
  }

  it("weiß nichts von einer Staffel, deren Folgen der Server auf zwei Staffeln verteilt", async () => {
    const s = await series("DVD", [
      { s: 1, e: 1, watch: seen() },
      { s: 1, e: 2, watch: seen() },
    ]);
    upsertLibraryTitle(db, { provider: "tmdb", externalId: String(next), kind: "series", title: "DVD", rootFolder: tv, order: "dvd" });
    expect(await watchOf("DVD")).toBe("long");
    jellyfin.items.find((i) => i.id.endsWith("-1-2"))!.season = 2;
    await watched.read(true);
    const got = await season("DVD", 1);
    expect([got.unsure, got.watch]).toEqual([true, undefined]);
    expect(s.files).toHaveLength(2);
  });

  it("nennt nichts „lange nicht“, dessen letzter Zeitpunkt unbekannt ist", async () => {
    await series("Serie", [{ s: 1, e: 1, watch: { anna: { seen: true }, ben: { seen: true, at: LONG_AGO } } }]);
    expect(await watchOf("Serie")).toBeUndefined();
  });

  it("nennt auf einem frisch eingerichteten Server nichts „nie“, nur weil die Datei alt ist", async () => {
    jellyfin.items = [];
    await series("Serie", [{ s: 1, e: 1 }]);
    expect(await watchOf("Serie")).toBeUndefined();
  });

  it("nennt keine Staffel „nie“ oder „lange nicht“, wenn von einer Folge nicht bekannt ist, seit wann sie da ist", async () => {
    await series("Nie", [
      { s: 1, e: 1 },
      { s: 1, e: 2, added: "" },
    ]);
    await series("Lange", [
      { s: 1, e: 1, watch: seen() },
      { s: 1, e: 2, watch: seen(), added: "" },
    ]);
    expect([await watchOf("Nie"), await watchOf("Lange")]).toEqual([undefined, undefined]);
  });

  it("schützt eine Staffel, die namarr gestern einsortiert hat", async () => {
    const s = await series("Serie", [{ s: 1, e: 1 }]);
    expect(await watchOf("Serie")).toBe("never");
    const at = new Date(NOW - 24 * 3600_000);
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "move",
      fromPath: "/downloads/x.mkv",
      toPath: s.files[0]!,
      size: 10,
      inode: 1,
      mtime: 0,
      createdDirs: [],
      executedAt: at,
    });
    const got = await season("Serie", 1);
    expect([got.fresh, got.watch]).toEqual([true, undefined]);
  });

  it("weiß nichts, wenn der Server zwei Fassungen einer Folge in einem Eintrag führt", async () => {
    const s = await series("Serie", [{ s: 1, e: 1, watch: seen() }]);
    const copy = await write(path.join(tv, "Serie/Staffel 1/Serie S01E01 Extended.mkv"));
    upsertLibraryFile(db, { titleId: s.title.id, path: copy, size: 10, season: 1, episode: 1 });
    const got = await season("Serie", 1);
    expect([got.unsure, got.watch]).toEqual([true, undefined]);
  });

  it("lässt die letzte Staffel der Mediathek gehen, wenn der Server schon eine neuere kennt", async () => {
    const s = await series("Läuft", [{ s: 1, e: 1, watch: seen() }], "Continuing");
    await episode({ title: s.title, id: s.id }, path.join(tmp, "elsewhere", "e.mkv"), 2);
    jellyfin.items.at(-1)!.season = 2;
    upsertLibraryFile(db, { titleId: s.title.id, path: path.join(tmp, "elsewhere", "e.mkv"), size: 10, season: null, episode: null });
    expect(await locks("Läuft")).toEqual([undefined]);
  });

  it("zählt Specials nie als neueste Staffel", async () => {
    await series("Specials", [{ s: 0, e: 1, watch: seen() }], "Continuing");
    expect(await locks("Specials")).toEqual([undefined]);
  });
});
