/** What the views of the library ask about the titles on screen: only what is stored, in batches by ID. */
import { libraryAlbums, openDatabase, replaceImdbRatings, setFilmInfo, setSettings, upsertLibraryTitle, upsertTrack } from "@namarr/db";
import { describe, expect, it, vi } from "vitest";
import { albumCards, titleCards } from "~/server/library-cards.server";

const film = (externalId: string, imdbId?: string) => ({
  provider: "tmdb" as const,
  kind: "movie" as const,
  externalId,
  imdbId,
  title: `Film ${externalId}`,
  rootFolder: "/movies",
});

describe("Angaben zu den Titeln auf dem Schirm", () => {
  it("nennt Handlung, Hintergrundbild und die Wertung, bei IMDb vor TMDB, ohne jemanden zu fragen", () => {
    const fetched = vi.spyOn(globalThis, "fetch");
    const db = openDatabase(":memory:");
    setSettings(db, { imdb: { enabled: true } });
    const rated = upsertLibraryTitle(db, film("1", "tt0000001"));
    const tmdb = upsertLibraryTitle(db, film("2", "tt0000002"));
    const bare = upsertLibraryTitle(db, film("3"));
    setFilmInfo(db, rated, { genres: ["Drama"], overview: "Zwei Schwestern.", backdrop: "https://image.tmdb.org/t/p/w1280/a.jpg" });
    setFilmInfo(db, tmdb, { genres: ["Drama"], overview: "Ein Sommer.", tmdb: { rating: 6.5, votes: 10 } });
    replaceImdbRatings(db, [{ imdbId: "tt0000001", rating: 7.4, votes: 100 }]);

    expect(titleCards(db, [rated.id, tmdb.id, bare.id, 999])).toEqual({
      [rated.id]: {
        plot: "Zwei Schwestern.",
        backdrop: "https://image.tmdb.org/t/p/w1280/a.jpg",
        rating: { source: "imdb", value: 7.4 },
      },
      [tmdb.id]: { plot: "Ein Sommer.", backdrop: null, rating: { source: "tmdb", value: 6.5 } },
      [bare.id]: { plot: null, backdrop: null },
    });
    expect(fetched).not.toHaveBeenCalled();
    fetched.mockRestore();
  });

  it("nennt die ersten Lieder eines Albums mit ihrer Länge, nur aus den Musikordnern", () => {
    const db = openDatabase(":memory:");
    setSettings(db, { folders: [{ path: "/music", kind: "music", name: "Musik" }] as never });
    const insert = (rootFolder: string, key: string) =>
      db.insert(libraryAlbums).values({ key, rootFolder, title: key }).returning().get().id;
    const id = insert("/music", "a");
    const outside = insert("/elsewhere", "b");
    for (let n = 1; n <= 10; n++)
      upsertTrack(db, {
        albumId: id,
        path: `/music/a/${n}.flac`,
        format: "flac",
        duration: 180 + n,
        tags: { title: `Lied ${n}`, track: n },
      });

    const cards = albumCards(db, [id, outside, 999]);
    expect(Object.keys(cards)).toEqual([String(id)]);
    expect(cards[id]!.songs).toHaveLength(8);
    expect(cards[id]!.songs[0]).toEqual({ number: 1, title: "Lied 1", length: 181 });
  });
});
