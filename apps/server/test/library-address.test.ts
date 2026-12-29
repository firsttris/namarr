import { describe, expect, it } from "vitest";
import { librarySearch } from "../src/lib/library-address";

/** What each tab puts into the address, with values nobody else would use. */
const TABS = {
  overview: {
    show: "movie",
    topic: "Krimi",
    since: 1990,
    until: 1999,
    rank: "added",
    find: "haus",
    filter: "duplicates",
    health: "audio",
    language: "fr",
    format: "hevc",
  },
  cleanup: { kind: "series", genre: "Drama", year: "2012-2019", note: "duplicate", sort: "size:asc" },
  upgrade: { below: "1080p", wanted: "de", reason: "resolution", q: "matrix", of: "movie", by: "name", dir: "asc", kept: true },
  upcoming: { view: "calendar", month: "2027-01", day: "2027-01-05" },
  storage: { space: "movie" },
  check: { folder: "/media/movies" },
} as const;

describe("Die Adresse der Mediathek", () => {
  const all = Object.assign({}, ...Object.values(TABS)) as Record<string, unknown>;

  it("gibt jedem Reiter eigene Namen", () => {
    const names = Object.values(TABS).flatMap((t) => Object.keys(t));
    expect(names.length).toBe(new Set(names).size);
  });

  it.each(Object.entries(TABS))("verliert nichts vom Reiter %s, was auch von den anderen darin steht", (tab, own) => {
    expect(librarySearch({ ...all, tab })).toMatchObject({ ...own, tab });
    expect(librarySearch({ ...own, tab })).toMatchObject(own);
  });

  it("führt alte Reiter weiter", () => {
    expect(librarySearch({ tab: "series" })).toMatchObject({ tab: "overview", show: "collections" });
    expect(librarySearch({ tab: "gone" }).tab).toBe("cleanup");
  });
});
