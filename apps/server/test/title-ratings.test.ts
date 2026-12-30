/** The ratings on the page of a film or series: each under the name of whoever gave it. */
import { getLibraryTitle, openDatabase, replaceImdbRatings, saveOmdbRating, setSettings, upsertLibraryTitle } from "@namarr/db";
import { describe, expect, it } from "vitest";
import { ratingsFor, titleRatings } from "~/server/title-ratings.server";

const film = { provider: "tmdb" as const, kind: "movie" as const, externalId: "603", imdbId: "tt0133093", title: "Face/Off & Co?" };
const tomatoes = "https://www.rottentomatoes.com/search?search=Face%20Off%20%26%20Co%3F";
const metacritic = "https://www.metacritic.com/search/Face%20Off%20%26%20Co%3F/";
const on = { imdb: true, critics: true, key: true };
const all = {
  title: film,
  on,
  own: { rating: 8.2, votes: 26000 },
  imdb: { rating: 8.7, votes: 2100000 },
  omdb: { tomatoes: 83, metascore: 73 },
};
const sources = (r: ReturnType<typeof titleRatings>) => r.list.map((x) => x.source);

describe("Wertungen auf der Seite eines Titels", () => {
  it("nennt IMDb, Rotten Tomatoes, Metacritic und TMDB in dieser Reihenfolge, IMDb und TMDB mit ihrer Seite", () => {
    const r = titleRatings(all);
    expect(r.list).toEqual([
      { source: "imdb", value: 8.7, votes: 2100000, url: "https://www.imdb.com/title/tt0133093/" },
      { source: "tomatoes", value: 83, url: tomatoes, search: true },
      { source: "metacritic", value: 73, url: metacritic, search: true },
      { source: "tmdb", value: 8.2, votes: 26000, url: "https://www.themoviedb.org/movie/603" },
    ]);
    expect(r.missing).toBeUndefined();
  });

  it("verlinkt eine Serie bei TMDB als Serie", () => {
    const r = titleRatings({ ...all, title: { ...film, kind: "series" } });
    expect(r.list.at(-1)!.url).toBe("https://www.themoviedb.org/tv/603");
  });

  it("nennt die Wertung einer anderen Quelle nicht TMDB", () => {
    for (const [provider, url] of [
      ["tvmaze", "https://www.tvmaze.com/shows/82"],
      ["anidb", "https://anidb.net/anime/82"],
      ["tvdb", undefined],
    ] as const) {
      const r = titleRatings({ title: { provider, kind: "series", externalId: "82", imdbId: null, title: "X" }, on, own: { rating: 7.9 } });
      expect(r.list).toEqual([{ source: provider, value: 7.9, ...(url ? { url } : {}) }]);
    }
  });

  it("lässt weg, was keinen Wert hat", () => {
    const r = titleRatings({ title: film, on, own: {}, imdb: { rating: null, votes: null }, omdb: { tomatoes: null, metascore: 73 } });
    expect(sources(r)).toEqual(["metacritic"]);
  });

  it("zeigt nichts aus IMDb und OMDb, solange sie ausgeschaltet sind, und sagt, was fehlt", () => {
    const off = (imdb: boolean, critics: boolean, key = true) => titleRatings({ ...all, on: { imdb, critics, key } });
    expect(sources(off(false, false))).toEqual(["tmdb"]);
    expect(off(false, false).missing).toBe("both");
    expect(off(false, true).missing).toBe("imdb");
    expect(off(true, false).missing).toBe("critics");
    // Turned on, but OMDb cannot be asked without a key
    expect(off(true, true, false).missing).toBe("key");
    expect(off(false, true, false).missing).toBe("both");
  });

  it("bietet ohne IMDb-ID nichts zum Einschalten an", () => {
    const r = titleRatings({ title: { ...film, imdbId: null }, on: { imdb: false, critics: false, key: false }, own: {} });
    expect(r.missing).toBeUndefined();
  });

  it("nimmt die Kritikerwertung des Medienservers nur, wo OMDb keine hat, wie unter „Aufräumen“", () => {
    const jellyfin = { percent: 31, server: "jellyfin" as const };
    expect(sources(titleRatings({ ...all, critic: jellyfin }))).not.toContain("server");
    const r = titleRatings({ ...all, omdb: undefined, critic: jellyfin });
    expect(r.list).toContainEqual({ source: "server", value: 31, server: "jellyfin" });
    // Plex keeps Rotten Tomatoes' share
    const plex = { percent: 64, server: "plex" as const };
    const fromPlex = titleRatings({ ...all, omdb: { tomatoes: null, metascore: null }, critic: plex });
    expect(fromPlex.list).toContainEqual({ source: "tomatoes", value: 64, server: "plex", url: tomatoes, search: true });
    expect(sources(titleRatings({ ...all, omdb: { tomatoes: 83, metascore: null }, critic: plex }))).toEqual(["imdb", "tomatoes", "tmdb"]);
    // With critics off, nothing of the server's either
    expect(sources(titleRatings({ ...all, on: { ...on, critics: false }, critic: jellyfin }))).toEqual(["imdb", "tmdb"]);
  });
});

describe("Wertungen auf der Seite eines Titels, aus der Datenbank und vom Medienserver", () => {
  const stored = () => {
    const db = openDatabase(":memory:");
    const { id } = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "603",
      kind: "movie",
      title: "Matrix",
      rootFolder: "/m",
      imdbId: "tt0133093",
    });
    setSettings(db, {
      imdb: { enabled: true },
      critics: { enabled: true },
      omdbApiKey: "key",
      libraryRefresh: [{ kind: "jellyfin", url: "http://j", token: "k" }],
    });
    replaceImdbRatings(db, [{ imdbId: "tt0133093", rating: 8.7, votes: 9 }]);
    return { db, title: getLibraryTitle(db, id)! };
  };
  const watched = (read: () => Promise<unknown>, percent = 31) =>
    ({ read, films: () => new Map([[1, { critic: { percent, server: "jellyfin" } }]]) }) as never;
  const own = { rating: 8.2, votes: 26000 };

  it("liest IMDb und OMDb, und den Medienserver nur, wo OMDb nichts hat", async () => {
    const { db, title } = stored();
    let asked = 0;
    const server = watched(async () => ++asked);
    const before = await ratingsFor({ db, watched: server }, title, own);
    expect(sources(before)).toEqual(["imdb", "server", "tmdb"]);
    saveOmdbRating(db, { imdbId: "tt0133093", tomatoes: 83, metascore: 73, fetchedAt: 1 });
    expect(sources(await ratingsFor({ db, watched: server }, title, own))).toEqual(["imdb", "tomatoes", "metacritic", "tmdb"]);
    expect(asked).toBe(1);
  });

  it("wartet nicht auf einen Medienserver, der nicht antwortet oder scheitert", async () => {
    const { db, title } = stored();
    for (const read of [() => new Promise(() => {}), () => Promise.reject(new Error("down"))])
      expect(sources(await ratingsFor({ db, watched: watched(read), patience: 5 }, title, own))).toEqual(["imdb", "tmdb"]);
  });
});
