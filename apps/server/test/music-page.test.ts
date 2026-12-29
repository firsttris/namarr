import type { JobItem } from "@namarr/db/types";
import { describe, expect, it } from "vitest";
import { countAlbums, listedAlbums, sortAlbums } from "~/lib/library-music";
import { inPlaceWork } from "~/lib/rename-view";
import type { AlbumSummary } from "~/server/music-overview.server";

const album = (id: number, patch: Partial<AlbumSummary> = {}): AlbumSummary => ({
  id,
  title: `Album ${String(id).padStart(5, "0")}`,
  artist: `Artist ${id % 500}`,
  year: 1970 + (id % 50),
  songs: 10,
  total: 10,
  missing: 0,
  duplicates: 0,
  wrongNames: 0,
  tagsMissing: 0,
  damaged: 0,
  cover: true,
  formats: ["flac"],
  ignored: false,
  added: id,
  rootFolder: "/music",
  titles: "One\nTwo\nThree",
  version: "1",
  ...patch,
});

const by = { status: "all" as const };

describe("Albenliste der Mediathek", () => {
  const albums = [
    album(1, { title: "Zulu", artist: "Anna", missing: 3 }),
    album(2, { title: "Alpha", artist: "Zoe", cover: false, formats: ["mp3"], titles: "Morning Run" }),
    album(3, { title: "Mike", artist: "Ben", ignored: true, missing: 1 }),
  ];

  it("findet Alben nach Titel, Künstler und Lied", () => {
    const found = (q: string) => listedAlbums(albums, { ...by, q }).map((a) => a.id);
    expect(found("zulu")).toEqual([1]);
    expect(found("zoe")).toEqual([2]);
    expect(found("morning")).toEqual([2]);
  });

  it("zählt jeden Zustand so, wie er auch listet, ohne ignorierte", () => {
    const counts = countAlbums(albums, by);
    expect(counts).toEqual({ all: 2, incomplete: 1, duplicates: 0, wrong: 0, ignored: 1 });
    expect(listedAlbums(albums, { ...by, lack: "cover" }).map((a) => a.id)).toEqual([2]);
    expect(listedAlbums(albums, { ...by, format: "mp3" }).map((a) => a.id)).toEqual([2]);
  });

  it("sortiert nach Titel oder Künstler", () => {
    expect(sortAlbums(albums, "az", "de").map((a) => a.title)).toEqual(["Alpha", "Mike", "Zulu"]);
    expect(sortAlbums(albums, "artist", "de").map((a) => a.artist)).toEqual(["Anna", "Ben", "Zoe"]);
  });

  it("bleibt auch mit tausenden Alben schnell", () => {
    const many = Array.from({ length: 5000 }, (_, i) => album(i + 1));
    const start = performance.now();
    for (const q of ["a", "al", "alb", "three"]) sortAlbums(listedAlbums(many, { ...by, q }), "artist", "de");
    countAlbums(many, by);
    expect(performance.now() - start).toBeLessThan(1500);
  });
});

describe("Knopf im Umbenennen für Alben, die schon richtig liegen", () => {
  const item = (id: number, target = `/m/${id}.flac`) =>
    ({ id, sourcePath: `/m/${id}.flac`, targetPath: target, companions: [] }) as unknown as JobItem;

  it("nennt, was wirklich passiert, statt Verschieben", () => {
    expect(inPlaceWork([item(1), item(2)], true, new Set())).toBe("tags");
    expect(inPlaceWork([item(1)], false, new Set([1]))).toBe("cover");
    expect(inPlaceWork([item(1)], true, new Set([1]))).toBe("both");
  });

  it("bleibt beim Verschieben, sobald eine Datei den Platz wechselt", () => {
    expect(inPlaceWork([item(1), item(2, "/m/other.flac")], true, new Set())).toBeUndefined();
    expect(inPlaceWork([item(1)], false, new Set())).toBeUndefined();
  });
});
