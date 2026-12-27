import {
  openDatabase,
  saveCollection,
  setCollectionIgnored,
  setSeasonIgnored,
  setTitleIgnored,
  syncLibraryEpisodes,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { describe, expect, it } from "vitest";
import { libraryCalendar } from "../src/server/library-calendar.server.ts";

const setup = () => {
  const db = openDatabase(":memory:");
  const series = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "series", title: "Dark", rootFolder: "/tv" });
  syncLibraryEpisodes(db, series.id, [
    { season: 0, episode: 1, airDate: "2027-03-05" },
    { season: 1, episode: 1, airDate: "2027-02-28" },
    { season: 1, episode: 2, airDate: "2027-03-01" },
    { season: 1, episode: 3, airDate: "2027-03-31" },
    { season: 1, episode: 4, airDate: "2027-05-02" },
    { season: 1, episode: 5 },
    { season: 2, episode: 1, airDate: "2027-03-10" },
  ]);
  upsertLibraryFile(db, { titleId: series.id, path: "/tv/Dark/S01E01-E02.mkv", size: 1, season: 1, episode: 1, episodeEnd: 2 });
  return { db, series };
};

describe("Kalender der Mediathek", () => {
  it("liefert den ganzen Zeitraum samt vergangener Tage, mit dem was da ist, und den nächsten Termin danach", () => {
    const { db } = setup();
    const { episodes, next } = libraryCalendar(db, "2027-03-01", "2027-03-31");
    expect(episodes.map((e) => [e.date, e.season, e.episode, e.have])).toEqual([
      ["2027-03-01", 1, 2, true],
      ["2027-03-10", 2, 1, false],
      ["2027-03-31", 1, 3, false],
    ]);
    expect(next).toBe("2027-05-02");
  });

  it("zeigt nichts von ignorierten Staffeln und Titeln", () => {
    const { db, series } = setup();
    setSeasonIgnored(db, series.id, 2, true);
    expect(libraryCalendar(db, "2027-03-01", "2027-03-31").episodes).toHaveLength(2);
    setTitleIgnored(db, series.id, true);
    expect(libraryCalendar(db, "2027-03-01", "2027-03-31")).toEqual({ episodes: [], films: [], next: null });
  });

  it("nimmt die Filme einer Filmreihe mit, deren Erscheinungstag bekannt ist", () => {
    const db = openDatabase(":memory:");
    const owned = upsertLibraryTitle(db, { provider: "tmdb", externalId: "10", kind: "movie", title: "Dune", rootFolder: "/m" });
    db.$client.query("UPDATE library_titles SET collection_id = 'c' WHERE id = ?").run(owned.id);
    saveCollection(db, {
      id: "c",
      name: "Dune Filmreihe",
      parts: [
        { id: "10", title: "Dune", releaseDate: "2021-09-15" },
        { id: "11", title: "Dune: Part Three", releaseDate: "2027-03-20" },
        { id: "12", title: "Angekündigt" },
      ],
    });
    expect(libraryCalendar(db, "2027-03-01", "2027-03-31").films).toEqual([
      { date: "2027-03-20", filmId: "11", title: "Dune: Part Three", poster: null, titleId: null, have: false },
    ]);
    expect(libraryCalendar(db, "2027-01-01", "2027-01-31").next).toBe("2027-03-20");
  });

  it("ein eigener Film ist da, ignorierte Filme und Filmreihen fehlen", () => {
    const db = openDatabase(":memory:");
    const owned = upsertLibraryTitle(db, { provider: "tmdb", externalId: "10", kind: "movie", title: "Dune", rootFolder: "/m" });
    db.$client.query("UPDATE library_titles SET collection_id = 'c' WHERE id = ?").run(owned.id);
    const second = upsertLibraryTitle(db, { provider: "tmdb", externalId: "11", kind: "movie", title: "Zwei", rootFolder: "/m" });
    db.$client.query("UPDATE library_titles SET collection_id = 'c' WHERE id = ?").run(second.id);
    saveCollection(db, {
      id: "c",
      name: "Dune Filmreihe",
      parts: [
        { id: "10", title: "Dune", releaseDate: "2027-03-02" },
        { id: "11", title: "Zwei", releaseDate: "2027-03-03" },
      ],
    });
    const films = () => libraryCalendar(db, "2027-03-01", "2027-03-31").films.map((f) => [f.title, f.have, f.titleId]);
    expect(films()).toEqual([
      ["Dune", true, owned.id],
      ["Zwei", true, second.id],
    ]);
    setTitleIgnored(db, second.id, true);
    expect(films()).toEqual([["Dune", true, owned.id]]);
    setCollectionIgnored(db, "c", true);
    expect(films()).toEqual([]);
  });
});
