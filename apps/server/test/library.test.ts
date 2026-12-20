import { describe, expect, it } from "vitest";
import { libraryLabel, libraryTargets } from "~/lib/library";

const settings = {
  folders: [
    { path: "/downloads", name: "downloads", kind: "folder" as const },
    { path: "/movies", name: "movies", kind: "movies" as const, default: true },
    { path: "/tvshows", name: "tvshows", kind: "series" as const, default: true },
  ],
};

describe("Ziel Mediathek", () => {
  it("nennt die Standard-Ordner der Einstellungen, Arten ohne Ordner fallen weg", () => {
    expect(libraryTargets(undefined, settings)).toEqual({ movie: "/movies", series: "/tvshows" });
    expect(libraryLabel(libraryTargets(undefined, settings))).toBe("Library: movies → /movies · series → /tvshows");
  });

  it("die Ordner des Jobs gehen vor", () => {
    expect(libraryTargets({ movie: "/movies/4k" }, settings)).toEqual({ movie: "/movies/4k", series: "/tvshows" });
  });

  it("ohne Mediathek-Ordner bleibt der alte Name (Tests laufen auf Englisch)", () => {
    expect(libraryLabel(libraryTargets(undefined, { folders: [] }))).toBe("Library (movies/series)");
  });
});
