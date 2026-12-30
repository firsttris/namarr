import type { EpisodeInfo, MetadataProvider, SeasonPoster } from "@namarr/core";
import {
  type Db,
  EPISODES_VERSION,
  getLibraryTitle,
  getSettings,
  listLibraryEpisodes,
  openDatabase,
  reassignLibraryTitle,
  setFilmInfo,
  setSettings,
  syncLibraryEpisodes,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { MemoryCache, TmdbProvider } from "@namarr/providers";
import { describe, expect, it, vi } from "vitest";
import { EventBus } from "../src/server/events.server.ts";
import { FilmInfo } from "../src/server/film-info.server.ts";
import { LibraryService } from "../src/server/library.server.ts";

const silentLog = { info: () => {}, warn: () => {}, error: () => {} };

describe("Stufen 1 & 2: Persistente Bibliothek, Ignorieren und Demnächst", () => {
  it("berechnet vorhandene, fehlende, doppelte, falsch benannte und kommende Folgen korrekt", () => {
    const db = openDatabase(":memory:");
    const service = new LibraryService({
      db,
      bus: new EventBus(),
      jobs: {
        create: async () => {
          throw new Error("unused");
        },
      },
      provider: () => undefined,
      log: silentLog,
    });

    const series = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "1396",
      kind: "series",
      title: "Breaking Bad",
      year: 2008,
      imdbId: "tt0903747",
      tmdbId: "1396",
      rootFolder: "/media/series",
    });

    syncLibraryEpisodes(db, series.id, [
      { season: 1, episode: 1, title: "Pilot", airDate: "2008-01-20" },
      { season: 1, episode: 2, title: "Cat's in the Bag...", airDate: "2008-01-27" },
      { season: 1, episode: 3, title: "...And the Bag's in the River", airDate: "2008-02-10" },
      { season: 2, episode: 1, title: "Future Episode", airDate: "2027-05-01" },
    ]);

    // Episode 1 present twice (duplicate) and one has wrongTarget
    upsertLibraryFile(db, {
      titleId: series.id,
      path: "/media/series/Breaking Bad/S01E01.mkv",
      size: 1_000_000,
      season: 1,
      episode: 1,
      quality: "1080p",
    });
    upsertLibraryFile(db, {
      titleId: series.id,
      path: "/media/series/Breaking Bad/S01E01.720p.mkv",
      size: 500_000,
      season: 1,
      episode: 1,
      quality: "720p",
      wrongTarget: "/media/series/Breaking Bad/Season 01/Breaking Bad - S01E01.mkv",
    });

    const today = new Date("2026-12-27T12:00:00Z");
    const overview = service.listOverview(today);
    expect(overview).toHaveLength(1);
    expect(overview[0]).toMatchObject({
      title: "Breaking Bad",
      haveEpisodes: 1,
      totalEpisodes: 3,
      missingCount: 2,
      upcomingCount: 1,
      duplicateCount: 1,
      wrongNameCount: 1,
    });

    const upcoming = service.listUpcoming(today);
    expect(upcoming).toHaveLength(1);
    expect(upcoming[0]).toMatchObject({
      seriesTitle: "Breaking Bad",
      season: 2,
      episode: 1,
      airDate: "2027-05-01",
    });

    // Ignoring episode S01E02 reduces missingCount from 2 to 1 and survives episode refresh
    service.setEpisodeIgnored(series.id, 1, 2, true);
    syncLibraryEpisodes(db, series.id, [
      { season: 1, episode: 1, title: "Pilot", airDate: "2008-01-20" },
      { season: 1, episode: 2, title: "Cat's in the Bag...", airDate: "2008-01-27" },
      { season: 1, episode: 3, title: "...And the Bag's in the River", airDate: "2008-02-10" },
      { season: 2, episode: 1, title: "Future Episode", airDate: "2027-05-01" },
    ]);
    expect(service.listOverview(today)[0]!.missingCount).toBe(1);

    // Ignoring season 2 hides its upcoming episode
    service.setSeasonIgnored(series.id, 2, true);
    expect(service.listUpcoming(today)).toHaveLength(0);

    // Undo removes the file from library_files
    service.syncUndoneOperations([{ fromPath: "/downloads/x.mkv", toPath: "/media/series/Breaking Bad/S01E01.720p.mkv" }]);
    expect(service.listOverview(today)[0]!.duplicateCount).toBe(0);
    expect(service.listOverview(today)[0]!.wrongNameCount).toBe(0);
  });

  it("aktualisiert Episodenlisten fälliger Serien über den Metadata-Provider", async () => {
    const db = openDatabase(":memory:");
    setSettings(db, { language: "de-DE" });
    const eps: EpisodeInfo[] = [
      { season: 1, episode: 1, title: "Folge 1", airDate: "2025-01-01" },
      { season: 1, episode: 2, title: "Folge 2", airDate: "2027-01-15" },
    ];
    const fakeProvider: MetadataProvider = {
      name: "tmdb",
      async searchMovie() {
        return [];
      },
      async searchSeries() {
        return [];
      },
      async details(_kind, id) {
        return { provider: "tmdb", id, kind: "series", title: "Test Show", ids: { tmdb: id, imdb: "tt1234567" } };
      },
      async episodes() {
        return eps;
      },
    };

    const service = new LibraryService({
      db,
      bus: new EventBus(),
      jobs: {
        create: async () => {
          throw new Error("unused");
        },
      },
      provider: () => fakeProvider,
      log: silentLog,
    });

    const row = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "42",
      kind: "series",
      title: "Test Show",
      rootFolder: "/media/series",
    });

    const refreshed = await service.refreshDueSeries(24, 5);
    expect(refreshed).toBe(1);
    const detail = service.getTitleDetail(row.id, new Date("2026-12-27T00:00:00Z"));
    expect(detail?.title.imdbId).toBe("tt1234567");
    expect(detail?.seasons).toHaveLength(1);
    expect(detail?.seasons[0]?.episodes.map((e) => e.status)).toEqual(["missing", "upcoming"]);
  });

  it("schlägt fehlende IMDb-IDs bei AniDB-Serien per Fallback über TMDB nach", async () => {
    const db = openDatabase(":memory:");
    const anidbProvider: MetadataProvider = {
      name: "anidb",
      async searchMovie() {
        return [];
      },
      async searchSeries() {
        return [];
      },
      async details(_kind, id) {
        return { provider: "anidb", id, kind: "series", title: "Frieren", year: 2023 };
      },
      async episodes() {
        return [{ season: 1, episode: 1, absolute: 1, title: "The Journey's End", airDate: "2023-09-29" }];
      },
    };
    const tmdbProvider: MetadataProvider = {
      name: "tmdb",
      async searchMovie() {
        return [];
      },
      async searchSeries() {
        return [{ provider: "tmdb", id: "209867", kind: "series", title: "Frieren", year: 2023 }];
      },
      async details(_kind, id) {
        return {
          provider: "tmdb",
          id,
          kind: "series",
          title: "Frieren",
          year: 2023,
          ids: { tmdb: "209867", imdb: "tt22248376" },
        };
      },
      async episodes() {
        return [];
      },
    };

    const service = new LibraryService({
      db,
      bus: new EventBus(),
      jobs: {
        create: async () => {
          throw new Error("unused");
        },
      },
      provider: (choice) => (choice?.series === "tmdb" ? tmdbProvider : anidbProvider),
      log: silentLog,
    });

    const row = upsertLibraryTitle(db, {
      provider: "anidb",
      externalId: "17617",
      kind: "series",
      title: "Frieren",
      year: 2023,
      order: "absolute",
      rootFolder: "/media/anime",
    });

    await service.refreshSeries(row.id);
    const detail = service.getTitleDetail(row.id);
    expect(detail?.title.imdbId).toBe("tt22248376");
    expect(detail?.title.tmdbId).toBe("209867");
  });

  it("merkt sich beim Lesen der Folgenliste die Poster der Staffeln, nur in der Reihenfolge der Ausstrahlung", async () => {
    const db = openDatabase(":memory:");
    const posters = { 1: "https://image.tmdb.org/t/p/w185/s1.jpg" };
    const found = { 1: { poster: posters[1], episodes: 1 } };
    const provider = {
      name: "tmdb",
      details: async () => ({ provider: "tmdb", id: "1", kind: "series", title: "Dark" }),
      episodes: async () => [{ season: 1, episode: 1 }],
      seasonPosters: async () => found,
    } as unknown as MetadataProvider;
    const service = new LibraryService({
      db,
      bus: new EventBus(),
      jobs: {
        create: async () => {
          throw new Error("unused");
        },
      },
      provider: () => provider,
      log: silentLog,
    });
    const show = (externalId: string, order: "aired" | "dvd") =>
      upsertLibraryTitle(db, { provider: "tmdb", externalId, kind: "series", title: "Dark", order, rootFolder: "/media/series" });
    const [aired, dvd] = [show("1", "aired"), show("2", "dvd")];
    for (const { id } of [aired, dvd]) await service.refreshSeries(id);
    expect(getLibraryTitle(db, aired.id)!.seasonPosters).toEqual(posters);
    expect(getLibraryTitle(db, dvd.id)!.seasonPosters).toBeNull();
    // Another match: they were the old one's
    reassignLibraryTitle(db, aired.id, { provider: "tmdb", externalId: "3", title: "Other" });
    expect(getLibraryTitle(db, aired.id)!.seasonPosters).toBeNull();
  });
});

describe("Staffelposter für Serien von TheTVDB", () => {
  const url = (n: number) => `https://image.tmdb.org/t/p/w185/s${n}.jpg`;
  /** `count` episodes of a season. */
  const season = (number: number, count: number): EpisodeInfo[] =>
    Array.from({ length: count }, (_, i) => ({ season: number, episode: i + 1 }));

  function setup({
    tmdbId = "70523" as string | undefined,
    key = "k" as string | undefined,
    tmdb: real = undefined as MetadataProvider | undefined,
  } = {}) {
    const db = openDatabase(":memory:");
    setSettings(db, { tmdbApiKey: key });
    const asked: string[] = [];
    const state = {
      episodes: [...season(0, 2), ...season(1, 10), ...season(2, 8)],
      tmdb: (): Record<number, SeasonPoster> | Promise<Record<number, SeasonPoster>> => ({
        0: { poster: url(0), episodes: 30 },
        1: { poster: url(1), episodes: 11 },
        2: { poster: url(2), episodes: 8 },
      }),
    };
    const tvdb = {
      name: "tvdb",
      details: async () => ({ provider: "tvdb", id: "1", kind: "series", title: "Dark" }),
      episodes: async () => state.episodes,
    } as unknown as MetadataProvider;
    const tmdb = {
      name: "tmdb",
      searchSeries: async () => [],
      seasonPosters: async (id: string) => {
        asked.push(id);
        return state.tmdb();
      },
    } as unknown as MetadataProvider;
    const service = new LibraryService({
      db,
      bus: new EventBus(),
      jobs: {
        create: async () => {
          throw new Error("unused");
        },
      },
      provider: (choice) => (choice?.series === "tmdb" ? (real ?? tmdb) : tvdb),
      log: silentLog,
    });
    const show = upsertLibraryTitle(db, {
      provider: "tvdb",
      externalId: "334824",
      kind: "series",
      title: "Dark",
      tmdbId,
      rootFolder: "/media/series",
    });
    const read = async () => {
      await service.refreshSeries(show.id);
      return getLibraryTitle(db, show.id)!;
    };
    return { db, state, asked, read, service, id: show.id };
  }

  it("kommen über die TMDB-ID, auch für die Specials", async () => {
    const { read, asked } = setup();
    expect((await read()).seasonPosters).toEqual({ 0: url(0), 1: url(1), 2: url(2) });
    expect(asked).toEqual(["70523"]);
  });

  it("fehlen, wo TMDB die Staffel anders zählt oder nur eine Seite die Specials hat", async () => {
    const { read, state } = setup();
    // TMDB counts the two seasons as one
    state.tmdb = () => ({ 1: { poster: url(1), episodes: 18 }, 2: { poster: url(2), episodes: 8 } });
    expect((await read()).seasonPosters).toEqual({ 2: url(2) });
    state.episodes = season(1, 18);
    state.tmdb = () => ({ 0: { poster: url(0), episodes: 3 }, 1: { poster: url(1), episodes: 20 } });
    expect((await read()).seasonPosters).toEqual({ 1: url(1) });
  });

  it("ohne TMDB-ID wird TMDB nicht gefragt, ohne Schlüssel auch nicht", async () => {
    for (const without of [{ tmdbId: "" }, { key: "" }]) {
      const { read, asked } = setup(without);
      expect((await read()).seasonPosters).toBeNull();
      expect(asked).toEqual([]);
    }
  });

  it("antwortet TMDB nicht, steht die Folgenliste trotzdem, und beim nächsten Mal wird wieder gefragt", async () => {
    const { db, read, state } = setup();
    const answer = state.tmdb;
    const down = () => {
      throw new Error("down");
    };
    state.tmdb = down;
    const title = await read();
    expect([title.seasonPosters, title.episodesVersion]).toEqual([null, EPISODES_VERSION]);
    expect(listLibraryEpisodes(db, title.id)).toHaveLength(20);
    state.tmdb = answer;
    expect(Object.keys((await read()).seasonPosters!)).toEqual(["0", "1", "2"]);
    // What was read once stays
    state.tmdb = down;
    expect(Object.keys((await read()).seasonPosters!)).toEqual(["0", "1", "2"]);
  });

  it("22 und 25 Folgen liegen mehr als zwei und mehr als ein Zehntel auseinander, 27 und 30 nicht", async () => {
    const { read, state } = setup();
    state.episodes = [...season(1, 22), ...season(2, 27)];
    state.tmdb = () => ({ 1: { poster: url(1), episodes: 25 }, 2: { poster: url(2), episodes: 30 } });
    expect((await read()).seasonPosters).toEqual({ 2: url(2) });
  });

  it("die Folgenliste steht, während TMDB noch nicht geantwortet hat", async () => {
    const { db, state, service, id } = setup();
    let answer!: (seasons: Record<number, SeasonPoster>) => void;
    state.tmdb = () => new Promise<Record<number, SeasonPoster>>((resolve) => (answer = resolve));
    const running = service.refreshSeries(id);
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect(listLibraryEpisodes(db, id)).toHaveLength(20);
    answer({});
    await running;
  });

  it("nach drei Ausfällen in Folge wird TMDB in diesem Lauf nicht mehr gefragt, die Folgenlisten kommen weiter", async () => {
    const { db, state, asked, service, id } = setup();
    state.tmdb = () => {
      throw new Error("down");
    };
    const ids = [id];
    for (let i = 1; i < 5; i++)
      ids.push(
        upsertLibraryTitle(db, {
          provider: "tvdb",
          externalId: `${i}`,
          kind: "series",
          title: `${i}`,
          tmdbId: `${i}`,
          rootFolder: "/media/series",
        }).id,
      );
    // Details are noted: only the episode lists are due, as after an update
    for (const show of ids) setFilmInfo(db, getLibraryTitle(db, show)!, { language: getSettings(db).language });
    const info = new FilmInfo({
      db,
      // There for the details, so that the titles are looked at
      provider: () => ({}) as unknown as MetadataProvider,
      log: silentLog,
      pause: async () => {},
      episodes: (titleId, failed) => service.refreshSeries(titleId, undefined, false, failed),
    });
    await info.fillSeries();
    expect(asked).toHaveLength(3);
    for (const show of ids) expect(listLibraryEpisodes(db, show)).toHaveLength(20);
  });

  it("'Folgenliste neu laden' fragt auch für die Poster TMDB und nicht den Zwischenspeicher", async () => {
    let there = 2;
    const fetch = (async () =>
      Response.json({
        id: 70523,
        seasons: [{ season_number: 1, episode_count: there, poster_path: "/s1.jpg" }],
      })) as unknown as typeof globalThis.fetch;
    const tmdb = new TmdbProvider({ apiKey: "k", fetch, cache: new MemoryCache() });
    const { db, state, service, id } = setup({ tmdb });
    state.episodes = season(1, 10);
    await service.refreshSeries(id);
    expect(getLibraryTitle(db, id)!.seasonPosters).toEqual({});
    there = 10;
    await service.reloadEpisodes(id);
    expect(getLibraryTitle(db, id)!.seasonPosters).toEqual({ 1: url(1) });
  });

  it("ein gespeichertes Poster bleibt, wenn die Zählungen später nicht zusammenpassen, nicht aber bei anderer TMDB-ID oder Reihenfolge", async () => {
    const stored = async () => {
      const test = setup();
      await test.read();
      // One source is ahead, or the other's answer is older
      test.state.episodes = [...season(0, 2), ...season(1, 20), ...season(2, 8)];
      expect((await test.read()).seasonPosters).toEqual({ 0: url(0), 1: url(1), 2: url(2) });
      return test;
    };
    const change = (db: Db, patch: { tmdbId?: string; order?: "dvd" }) =>
      upsertLibraryTitle(db, {
        provider: "tvdb",
        externalId: "334824",
        kind: "series",
        title: "Dark",
        rootFolder: "/media/series",
        ...patch,
      });

    const other = await stored();
    change(other.db, { tmdbId: "1" });
    expect(getLibraryTitle(other.db, other.id)!.seasonPosters).toBeNull();
    expect((await other.read()).seasonPosters).toEqual({ 0: url(0), 2: url(2) });

    const dvd = await stored();
    change(dvd.db, { order: "dvd" });
    expect(getLibraryTitle(dvd.db, dvd.id)!.seasonPosters).toBeNull();
    expect((await dvd.read()).seasonPosters).toBeNull();
  });
});
