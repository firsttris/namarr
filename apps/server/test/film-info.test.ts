import type { MetadataProvider } from "@namarr/core";
import {
  type Db,
  getLibraryTitle,
  getSettings,
  INFO_VERSION,
  openDatabase,
  setFilmInfo,
  setSettings,
  setTitleArtwork,
  syncLibraryEpisodes,
  upsertLibraryTitle,
} from "@namarr/db";
import { describe, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { FilmInfo } from "~/server/film-info.server";
import { LibraryService } from "~/server/library.server";

const film = (db: Db, externalId: string) =>
  upsertLibraryTitle(db, { provider: "tmdb", externalId, kind: "movie", title: externalId, rootFolder: "/films" });

describe("Genres nachladen", () => {
  it("ein Titel, der im Moment ankommt, in dem der Lauf endet, wird gleich danach nachgesehen", async () => {
    const db = openDatabase(":memory:");
    film(db, "first");
    const asked: string[] = [];
    let late: Promise<void> | undefined;
    const info: FilmInfo = new FilmInfo({
      db,
      provider: () =>
        ({
          details: async (_: string, id: string) => {
            asked.push(id);
            return { details: { genres: ["Drama"] } };
          },
        }) as unknown as MetadataProvider,
      log: { warn: () => {} },
      // Called when the run has looked for the last time
      learned: () => {
        if (late) return;
        film(db, "second");
        late = info.fill();
      },
    });
    await info.fill();
    await late;
    expect(asked).toEqual(["first", "second"]);
  });
});

const series = (db: Db, externalId: string) =>
  upsertLibraryTitle(db, { provider: "tmdb", externalId, kind: "series", title: externalId, rootFolder: "/tv" });

/** A source that knows everything about everything, and notes what it was asked. */
function source(asked: string[]) {
  return () =>
    ({
      details: async (kind: string, id: string, opts: { language: string }) => {
        asked.push(`${kind} ${id} ${opts.language}`);
        return { details: { genres: ["Drama"], overview: "Plot", backdrop: `https://image/${id}.jpg` } };
      },
    }) as unknown as MetadataProvider;
}

describe("Hintergrundbilder und Folgenlisten nachladen", () => {
  it("füllt Filme und Serien, auch solche aus der Zeit davor, und fragt danach nicht wieder", async () => {
    const db = openDatabase(":memory:");
    const [a, b] = [film(db, "a"), series(db, "b")];
    // As an earlier version left it: genres noted, no background, no version
    setFilmInfo(db, a, { genres: ["Drama"], language: "de-DE" });
    db.$client.exec("UPDATE library_titles SET info_version = NULL");
    setSettings(db, { language: "de-DE" });
    const asked: string[] = [];
    const listed: number[] = [];
    const info = new FilmInfo({
      db,
      provider: source(asked),
      log: { warn: () => {} },
      pause: async () => {},
      episodes: async (id) => {
        listed.push(id);
        syncLibraryEpisodes(db, id, []);
      },
    });
    await info.fillAll();
    expect(asked).toEqual(["movie a de-DE", "series b de-DE"]);
    expect(listed).toEqual([b.id]);
    expect([a, b].map((t) => getLibraryTitle(db, t.id)!.backdrop)).toEqual(["https://image/a.jpg", "https://image/b.jpg"]);
    expect(getLibraryTitle(db, b.id)).toMatchObject({ overview: "Plot", genres: ["Drama"] });
    await info.fillAll();
    expect([asked.length, listed.length]).toEqual([2, 1]);
    // Another language: genres, plot and the episodes' texts again
    setSettings(db, { language: "en-US" });
    await info.fillAll();
    expect([asked.length, listed.length]).toEqual([4, 2]);
  });

  it("lässt ein gewähltes Hintergrundbild stehen", async () => {
    const db = openDatabase(":memory:");
    const a = film(db, "a");
    setTitleArtwork(db, a.id, { backdrop: "https://image/chosen.jpg" });
    await new FilmInfo({ db, provider: source([]), log: { warn: () => {} } }).fill();
    expect(getLibraryTitle(db, a.id)!.backdrop).toBe("https://image/chosen.jpg");
  });

  it("eine Folgenliste, die nicht kommt, ist beim nächsten Mal wieder dran, ohne die Details neu zu fragen", async () => {
    const db = openDatabase(":memory:");
    const b = series(db, "b");
    const asked: string[] = [];
    let down = true;
    const info = new FilmInfo({
      db,
      provider: source(asked),
      log: { warn: () => {} },
      pause: async () => {},
      episodes: async (id) => {
        if (down) throw new Error("down");
        syncLibraryEpisodes(db, id, []);
      },
    });
    await info.fillSeries();
    expect(getLibraryTitle(db, b.id)!.episodesVersion).toBeNull();
    down = false;
    await info.fillSeries();
    expect(getLibraryTitle(db, b.id)!.episodesVersion).toBe(1);
    expect(asked).toHaveLength(1);
  });

  it("Serien, die es bei der Quelle nicht mehr gibt, halten die anderen nicht auf und sind nicht jedes Mal wieder dran", async () => {
    const db = openDatabase(":memory:");
    for (const id of ["1-gone", "2-gone", "3-gone"]) series(db, id);
    const there = series(db, "4-there");
    const gone = (id: string) => id.endsWith("gone");
    const notFound = Object.assign(new Error("not found"), { status: 404 });
    const listed: string[] = [];
    const info = new FilmInfo({
      db,
      provider: () =>
        ({
          details: async (_kind: string, id: string) => {
            if (gone(id)) throw notFound;
            return { details: { genres: ["Drama"] } };
          },
        }) as unknown as MetadataProvider,
      log: { warn: () => {} },
      pause: async () => {},
      episodes: async (id) => {
        const { externalId } = getLibraryTitle(db, id)!;
        listed.push(externalId);
        if (gone(externalId)) throw notFound;
        syncLibraryEpisodes(db, id, []);
      },
    });
    await info.fillSeries();
    expect(getLibraryTitle(db, there.id)!.genres).toEqual(["Drama"]);
    await info.fillSeries();
    expect(listed).toEqual(["1-gone", "2-gone", "3-gone", "4-there"]);
  });

  it("nach einem Sprachwechsel ist eine Folgenliste, die nicht kam, beim nächsten Mal wieder dran", async () => {
    const db = openDatabase(":memory:");
    series(db, "b");
    setSettings(db, { language: "de-DE" });
    const listed: string[] = [];
    let down = false;
    const info = new FilmInfo({
      db,
      provider: source([]),
      log: { warn: () => {} },
      pause: async () => {},
      episodes: async (id) => {
        if (down) throw new Error("down");
        listed.push(getSettings(db).language);
        syncLibraryEpisodes(db, id, []);
      },
    });
    await info.fillSeries();
    setSettings(db, { language: "en-US" });
    down = true;
    await info.fillSeries();
    down = false;
    await info.fillSeries();
    expect(listed).toEqual(["de-DE", "en-US"]);
  });
});

describe("Trailer nachladen", () => {
  const trailer = (id: string) => `https://www.youtube.com/watch?v=${id}`;
  const show = (db: Db) =>
    upsertLibraryTitle(db, { provider: "tvdb", externalId: "1", tmdbId: "2", kind: "series", title: "Dark", rootFolder: "/tv" });

  /** TheTVDB without a trailer, and a TMDB that answers what `tmdb` says. */
  function setup(tmdb: () => string | undefined, own?: string) {
    const db = openDatabase(":memory:");
    setSettings(db, { tmdbApiKey: "k" });
    const asked: string[] = [];
    const info = new FilmInfo({
      db,
      provider: (from) =>
        ({
          details: async (_kind: string, id: string) => {
            asked.push(`${from} ${id}`);
            // TheTVDB's own score is no rating of TMDB's users
            const votes = from === "tmdb" ? { rating: 7.5, votes: 120 } : { rating: 3, votes: 9 };
            return { ...votes, details: { genres: ["Drama"], overview: "Plot", trailerUrl: from === "tmdb" ? tmdb() : own } };
          },
        }) as unknown as MetadataProvider,
      log: { warn: () => {} },
      pause: async () => {},
    });
    return { db, info, asked, title: show(db) };
  }

  it("bei TheTVDB zuerst dessen Trailer, sonst den von TMDB über die TMDB-ID", async () => {
    const own = setup(() => trailer("vonTmdb0001"), trailer("vonTvdb0001"));
    await own.info.fillSeries();
    expect(getLibraryTitle(own.db, own.title.id)!.trailerUrl).toBe(trailer("vonTvdb0001"));
    expect(own.asked).toEqual(["tvdb 1"]);
    expect(getLibraryTitle(own.db, own.title.id)).toMatchObject({ tmdbRating: null, tmdbVotes: null });

    const other = setup(() => trailer("vonTmdb0001"));
    await other.info.fillSeries();
    expect(getLibraryTitle(other.db, other.title.id)!.trailerUrl).toBe(trailer("vonTmdb0001"));
    expect(other.asked).toEqual(["tvdb 1", "tmdb 2"]);
    expect(getLibraryTitle(other.db, other.title.id)).toMatchObject({ tmdbRating: 7.5, tmdbVotes: 120 });
  });

  it("antwortet TMDB nicht, bleibt der gespeicherte, und der Titel ist beim nächsten Mal wieder dran", async () => {
    let down = true;
    const { db, info, title } = setup(() => {
      if (down) throw new Error("down");
      return trailer("neu00000001");
    });
    // As an earlier run left it, before a version that takes more
    setFilmInfo(db, title, { trailerUrl: trailer("alt00000001"), language: "de-DE" });
    db.$client.exec("UPDATE library_titles SET info_version = 1");
    await info.fillSeries();
    expect(getLibraryTitle(db, title.id)).toMatchObject({ overview: "Plot", trailerUrl: trailer("alt00000001"), infoVersion: 1 });
    down = false;
    await info.fillSeries();
    expect(getLibraryTitle(db, title.id)!.trailerUrl).toBe(trailer("neu00000001"));
  });

  it("eine neu aufgenommene Serie gilt nach dem Lesen ihrer Folgen noch nicht als fertig", async () => {
    const { db, info, title } = setup(() => trailer("vonTmdb0001"));
    const provider = {
      details: async () => ({ details: { genres: ["Drama"] } }),
      episodes: async () => [],
    } as unknown as MetadataProvider;
    const log = { info: () => {}, warn: () => {}, error: () => {} };
    await new LibraryService({ db, jobs: {} as never, provider: () => provider, bus: new EventBus(), log }).refreshSeries(title.id);
    expect(getLibraryTitle(db, title.id)).toMatchObject({ genres: ["Drama"], infoVersion: null });
    await info.fillSeries();
    expect(getLibraryTitle(db, title.id)!.trailerUrl).toBe(trailer("vonTmdb0001"));
  });

  it("nach einem Sprachwechsel liest ein TMDB, das nicht antwortet, die Folgen nicht jedes Mal neu", async () => {
    let down = false;
    const { db } = setup(() => undefined);
    const listed: string[] = [];
    const info = new FilmInfo({
      db,
      provider: (from) =>
        ({
          details: async () => {
            if (from === "tmdb" && down) throw new Error("down");
            return { details: { genres: ["Drama"] } };
          },
        }) as unknown as MetadataProvider,
      log: { warn: () => {} },
      pause: async () => {},
      episodes: async (id) => {
        listed.push(getSettings(db).language);
        syncLibraryEpisodes(db, id, []);
      },
    });
    setSettings(db, { language: "de-DE" });
    await info.fillSeries();
    setSettings(db, { language: "en-US" });
    down = true;
    await info.fillSeries();
    await info.fillSeries();
    expect(listed).toEqual(["de-DE", "en-US"]);
  });

  it("eine schon gefragte Serie ohne Trailer bleibt nach dem Lesen ihrer Folgen fertig", async () => {
    const { db, info, title } = setup(() => undefined);
    await info.fillSeries();
    const provider = {
      details: async () => ({ details: { genres: ["Drama"] } }),
      episodes: async () => [],
    } as unknown as MetadataProvider;
    const log = { info: () => {}, warn: () => {}, error: () => {} };
    await new LibraryService({ db, jobs: {} as never, provider: () => provider, bus: new EventBus(), log }).refreshSeries(title.id);
    expect(getLibraryTitle(db, title.id)!.infoVersion).toBe(INFO_VERSION);
  });

  it("ein später eingetragener TMDB-Schlüssel holt die fehlenden Trailer beim nächsten Lauf", async () => {
    const { db, info, title } = setup(() => trailer("vonTmdb0001"));
    setSettings(db, { tmdbApiKey: undefined });
    await info.fillSeries();
    expect(getLibraryTitle(db, title.id)!.trailerUrl).toBeNull();
    setSettings(db, { tmdbApiKey: "k" });
    await info.fillSeries();
    expect(getLibraryTitle(db, title.id)!.trailerUrl).toBe(trailer("vonTmdb0001"));
  });

  it("ohne TMDB-Schlüssel wird nicht gefragt und nichts geleert", async () => {
    const { db, info, asked, title } = setup(() => trailer("vonTmdb0001"));
    setSettings(db, { tmdbApiKey: undefined });
    setFilmInfo(db, title, { trailerUrl: trailer("alt00000001") });
    db.$client.exec("UPDATE library_titles SET info_version = 1");
    await info.fillSeries();
    expect(asked).toEqual(["tvdb 1"]);
    expect(getLibraryTitle(db, title.id)!.trailerUrl).toBe(trailer("alt00000001"));
  });
});

describe("TMDB-Wertung nachladen", () => {
  it("von TMDB-Titeln, ohne Stimmen keine", async () => {
    const db = openDatabase(":memory:");
    const [a, b] = [film(db, "rated"), film(db, "unrated")];
    await new FilmInfo({
      db,
      provider: () =>
        ({
          details: async (_: string, id: string) => ({ rating: 6.4, votes: id === "rated" ? 50 : 0, details: {} }),
        }) as unknown as MetadataProvider,
      log: { warn: () => {} },
    }).fill();
    expect(getLibraryTitle(db, a.id)).toMatchObject({ tmdbRating: 6.4, tmdbVotes: 50 });
    expect(getLibraryTitle(db, b.id)).toMatchObject({ tmdbRating: null, tmdbVotes: null });
  });
});
