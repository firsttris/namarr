import type { EpisodeInfo, MetadataProvider } from "@namarr/core";
import { openDatabase, setSettings, syncLibraryEpisodes, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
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
});
