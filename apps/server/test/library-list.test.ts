import { describe, expect, it } from "vitest";
import {
  countTitles,
  type ListedCollection,
  type ListedTitle,
  letterOf,
  listedSearch,
  narrowCollections,
  narrowTitles,
  pickYear,
  sortCollections,
  sortKey,
  sortTitles,
  withStatus,
} from "../src/lib/library-list";

describe("Artikel beim Sortieren", () => {
  it("zählt Der, Die, Das und The in einer deutschen Mediathek nicht", () => {
    expect(["Der Pate", "Die Welle", "Das Boot", "The Matrix"].map((t) => sortKey(t, "de"))).toEqual(["Pate", "Welle", "Boot", "Matrix"]);
  });

  it("zählt The, A und An in einer englischen Mediathek nicht", () => {
    expect(["The Wire", "A Quiet Place", "An Education", "Die Hard"].map((t) => sortKey(t, "en"))).toEqual([
      "Wire",
      "Quiet Place",
      "Education",
      "Die Hard",
    ]);
  });

  it("lässt englische Titel mit Die auch in einer deutschen Mediathek unter D", () => {
    for (const title of ["Die Hard", "Die Hard: Jetzt erst recht", "Die Another Day", "Die My Love"]) {
      expect(sortKey(title, "de")).toBe(title);
      expect(letterOf(title, "de")).toBe("D");
    }
  });

  it("kennt An in einer deutschen Mediathek als Präposition, nicht als Artikel", () => {
    expect(sortKey("An jedem verdammten Sonntag", "de")).toBe("An jedem verdammten Sonntag");
  });

  it("streicht nichts, wenn nichts übrig bliebe oder das Wort nur so beginnt", () => {
    expect(["Die", "The ...", "A.I. – Künstliche Intelligenz", "Dieb", "Theater"].map((t) => sortKey(t, "de"))).toEqual([
      "Die",
      "The ...",
      "A.I. – Künstliche Intelligenz",
      "Dieb",
      "Theater",
    ]);
  });

  it("findet den Buchstaben ohne Akzente, alles andere steht unter #", () => {
    expect([letterOf("Das Übel", "de"), letterOf("2001", "de"), letterOf("Die 12 Geschworenen", "de")]).toEqual(["U", "#", "#"]);
  });
});

const title = (over: Partial<ListedTitle> & { id: number; title: string }): ListedTitle => ({
  kind: "movie",
  year: 2000,
  ignored: false,
  missingCount: 0,
  duplicateCount: 0,
  wrongNameCount: 0,
  health: { inspected: 1, damaged: 0, audio: [], subtitles: [], resolutions: [], formats: [] },
  ...over,
});

const TITLES = [
  title({ id: 1, title: "Der Pate", year: 1972, genres: ["Krimi"], added: 10, rating: 9.2 }),
  title({ id: 2, title: "Dark", kind: "series", year: 2017, genres: ["Mystery"], missingCount: 2, added: 30 }),
  title({ id: 3, title: "Amélie", year: 2001, ignored: true, rating: 8.3 }),
  title({ id: 4, title: "Brazil", year: 1985, genres: ["Krimi"], duplicateCount: 1, added: 20 }),
];
const by = { language: "de", titleLanguage: "de" };
const ids = (list: { id: number | string }[]) => list.map((t) => t.id);

describe("Titel eingrenzen", () => {
  it("grenzt nach Art, Genre, Zeitraum und Suche zugleich ein", () => {
    expect(ids(narrowTitles(TITLES, { ...by, genre: "Krimi" }))).toEqual([1, 4]);
    expect(ids(narrowTitles(TITLES, { ...by, kind: "series" }))).toEqual([2]);
    expect(ids(narrowTitles(TITLES, { ...by, year: 1985 }))).toEqual([4]);
    expect(ids(narrowTitles(TITLES, { ...by, year: 1972, until: 2001 }))).toEqual([1, 3, 4]);
    expect(ids(narrowTitles(TITLES, { ...by, q: "  pate " }))).toEqual([1]);
    expect(ids(narrowTitles(TITLES, { ...by, genre: "Krimi", q: "bra" }))).toEqual([4]);
  });

  it("zählt den Status innerhalb der anderen Filter", () => {
    expect(countTitles(narrowTitles(TITLES, by), false)).toEqual({ all: 3, incomplete: 1, duplicates: 1, wrong: 0, ignored: 1 });
    expect(countTitles(narrowTitles(TITLES, { ...by, genre: "Krimi" }), false)).toMatchObject({ all: 2, incomplete: 0, duplicates: 1 });
  });

  it("zeigt Ignoriertes nur auf Wunsch oder wenn nach einem Format gefragt ist", () => {
    expect(ids(withStatus(TITLES, "all", false))).toEqual([1, 2, 4]);
    expect(ids(withStatus(TITLES, "ignored", false))).toEqual([3]);
    expect(ids(withStatus(TITLES, "all", true))).toEqual([1, 2, 3, 4]);
    // The state of another list
    expect(ids(withStatus(TITLES, "complete", false))).toEqual([1, 2, 4]);
  });

  it("sortiert A–Z ohne Artikel, nach Jahr, Zugang, Bewertung und Problemen; Unbekanntes steht am Ende", () => {
    expect(ids(sortTitles(TITLES, "az", "de"))).toEqual([3, 4, 2, 1]);
    expect(ids(sortTitles(TITLES, "year", "de"))).toEqual([2, 3, 4, 1]);
    expect(ids(sortTitles(TITLES, "added", "de"))).toEqual([2, 4, 1, 3]);
    expect(ids(sortTitles(TITLES, "rating", "de"))).toEqual([1, 3, 4, 2]);
    expect(ids(sortTitles(TITLES, "issues", "de"))).toEqual([4, 2, 3, 1]);
  });
});

const series = (id: string, name: string, films: [string, number, number?][], ignored = false): ListedCollection => ({
  id,
  name,
  ignored,
  films: films.map(([t, year, titleId], i) => ({ id: `${id}-${i}`, title: t, year, titleId })),
  missing: films.filter((f) => f[2] === undefined).length,
});

const COLLECTIONS = [
  series("a", "Der Pate Filmreihe", [
    ["Der Pate", 1972, 1],
    ["Der Pate 2", 1974],
    ["Der Pate 3", 1990],
  ]),
  series("b", "Alien Filmreihe", [
    ["Alien", 1979, 9],
    ["Aliens", 1986],
  ]),
  series("c", "Dune Filmreihe", [["Dune", 2021, 5]]),
  series("d", "Rocky Filmreihe", [["Rocky", 1976]], true),
];
const genres = new Map([
  [1, ["Krimi"]],
  [9, ["Horror"]],
]);

describe("Filmreihen eingrenzen", () => {
  it("findet eine Reihe auch über einen Film darin, vorhanden oder fehlend", () => {
    expect(ids(narrowCollections(COLLECTIONS, { q: "aliens" }, genres))).toEqual(["b"]);
    expect(ids(narrowCollections(COLLECTIONS, { q: "pate 3" }, genres))).toEqual(["a"]);
    expect(ids(narrowCollections(COLLECTIONS, { q: "dune" }, genres))).toEqual(["c"]);
  });

  it("nimmt das Jahr irgendeines Films und das Genre der vorhandenen", () => {
    expect(ids(narrowCollections(COLLECTIONS, { year: 1990 }, genres))).toEqual(["a"]);
    expect(ids(narrowCollections(COLLECTIONS, { year: 1975, until: 1980 }, genres))).toEqual(["b", "d"]);
    expect(ids(narrowCollections(COLLECTIONS, { genre: "Horror" }, genres))).toEqual(["b"]);
  });

  it("sortiert nach Name ohne Artikel, nach Vollständigkeit und nach dem neuesten Film", () => {
    expect(ids(sortCollections(COLLECTIONS, "az", "de"))).toEqual(["b", "c", "a", "d"]);
    expect(ids(sortCollections(COLLECTIONS, "near", "de"))).toEqual(["c", "b", "d", "a"]);
    expect(ids(sortCollections(COLLECTIONS, "newest", "de"))).toEqual(["c", "a", "b", "d"]);
  });
});

describe("Jahr auswählen", () => {
  it("nimmt mit einem Klick ein Jahr, mit dem zweiten einen Zeitraum", () => {
    expect(pickYear({}, 2001)).toEqual({ year: 2001 });
    expect(pickYear({ year: 2001 }, 1999)).toEqual({ year: 1999, until: 2001 });
    expect(pickYear({ year: 2001 }, 2005)).toEqual({ year: 2001, until: 2005 });
  });

  it("nimmt das einzelne Jahr zurück und beginnt nach einem Zeitraum neu", () => {
    expect(pickYear({ year: 2001 }, 2001)).toEqual({});
    expect(pickYear({ year: 1999, until: 2001 }, 2010)).toEqual({ year: 2010 });
  });
});

describe("Was in der Adresse steht", () => {
  it("liest Suche, Art, Genre, Jahre und Sortierung und verwirft Unsinn", () => {
    expect(listedSearch({ q: 1917, kind: "movie", genre: "Krimi", year: 1990, until: "1999", sort: "added" })).toEqual({
      q: "1917",
      kind: "movie",
      genre: "Krimi",
      year: 1990,
      until: 1999,
      sort: "added",
    });
    expect(listedSearch({ q: "", kind: "books", year: "bald", until: 2000, sort: "x" })).toEqual({});
  });

  it("führt den alten Link auf den Reiter Filmreihen zur Auswahl Filmreihen", () => {
    expect(listedSearch({ tab: "series" })).toEqual({ kind: "collections" });
  });
});
