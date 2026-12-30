import type { EpisodeInfo, MetadataProvider } from "@namarr/core";
import {
  getLibraryTitle,
  openDatabase,
  reassignLibraryTitle,
  setSettings,
  syncLibraryEpisodes,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { describe, expect, it } from "vitest";
import { EventBus } from "../src/server/events.server.ts";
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
    const provider = {
      name: "tmdb",
      details: async () => ({ provider: "tmdb", id: "1", kind: "series", title: "Dark" }),
      episodes: async () => [{ season: 1, episode: 1 }],
      seasonPosters: async () => posters,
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
