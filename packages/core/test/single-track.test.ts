import { describe, expect, it } from "vitest";
import { type AlbumTrack, assignTracks, type MusicHints, type MusicProvider, matchAlbum } from "../src/index.ts";

const hints = (tags: MusicHints["tags"], rest: Partial<MusicHints> = {}): MusicHints => ({
  folder: "/x",
  tags,
  names: {},
  ...rest,
});

/** What the title search is asked for a single file. */
async function searched(tags: MusicHints["tags"], names: MusicHints["names"] = {}) {
  const asked: [string, string | undefined][] = [];
  const music = {
    name: "musicbrainz",
    searchAlbum: async () => [],
    searchTrack: async (title: string, artist?: string) => {
      asked.push([title, artist]);
      return [];
    },
  } as unknown as MusicProvider;
  await matchAlbum([{ key: "a", music: hints(tags, { names }) }], music);
  return asked;
}

describe("Künstler vorne im Titel-Tag", () => {
  it("fällt weg, gleich in welcher Schreibweise und mit welchem Strich", async () => {
    for (const title of ["Beyonce - Halo", "BEYONCÉ – Halo", "Beyoncé — Halo"])
      expect(await searched({ artist: "Beyoncé", title })).toEqual([["Halo", "Beyoncé"]]);
  });

  it("auch wenn der Künstler selbst einen Strich trägt", async () => {
    expect(await searched({ artist: "Jay-Z", title: "Jay-Z - 99 Problems" })).toEqual([["99 Problems", "Jay-Z"]]);
    expect(await searched({ artist: "A - B", title: "A - B - Song" })).toEqual([["Song", "A - B"]]);
  });

  it("bleibt, wenn er zum Titel gehört, nichts oder nur der Künstler übrig wäre", async () => {
    for (const [artist, title] of [
      ["Lil Wayne", "Lil Wayne Is Back"],
      ["Jay", "Jay-Z Interlude"],
      ["Lil Wayne", "Lil Wayne -"],
      ["Talk Talk", "Talk Talk - Talk Talk"],
      ["Lil Wayne", "Drake - A Milli"],
    ] as const)
      expect(await searched({ artist, title })).toEqual([[title, artist]]);
    expect(await searched({ title: "Lil Wayne - A Milli" })).toEqual([["Lil Wayne - A Milli", undefined]]);
  });

  it("zweiter Versuch nur, wenn der Dateiname etwas anderes sagt", async () => {
    expect(await searched({ artist: "X", title: "Song" }, { artist: "x", title: "song" })).toHaveLength(1);
    expect(await searched({ artist: "X", title: "Soong" }, { artist: "X", title: "Song" })).toEqual([
      ["Soong", "X"],
      ["Song", "X"],
    ]);
  });
});

const tracks: AlbumTrack[] = [
  { disc: 1, position: 1, title: "A Milli", lengthMs: 221000 },
  { disc: 1, position: 2, title: "Got Money", lengthMs: 245000 },
  { disc: 1, position: 3, title: "A Milli", lengthMs: 300000 },
];
const pick = (music: MusicHints) => assignTracks([{ key: "a", music }], tracks).assignments[0]!.track.position;

describe("einzelne Datei: Titel und Laufzeit", () => {
  it("der genaue Titel zählt mehr als die Laufzeit eines anderen", () => {
    expect(pick(hints({ title: "A Milli" }, { duration: 245 }))).toBe(1);
    expect(pick(hints({ artist: "Lil Wayne", title: "Lil Wayne - A Milli" }, { duration: 245 }))).toBe(1);
  });

  it("zwischen gleichen Titeln entscheidet die Laufzeit", () => {
    expect(pick(hints({ title: "A Milli" }, { duration: 300 }))).toBe(3);
  });

  it("ohne oder mit fremdem Titel entscheidet die Laufzeit", () => {
    expect(pick(hints({}, { duration: 245 }))).toBe(2);
    expect(pick(hints({ title: "Zzz" }, { duration: 245 }))).toBe(2);
  });

  it("ein ganzes Album bleibt, wie es war: ein Ausreißer im Titel kippt die Laufzeiten nicht", () => {
    const files = [
      { key: "a", music: hints({ title: "Got Money" }, { duration: 221 }) },
      { key: "b", music: hints({ title: "A Milli" }, { duration: 245 }) },
      { key: "c", music: hints({ title: "A Milli" }, { duration: 300 }) },
    ];
    expect(assignTracks(files, tracks).assignments.map((a) => a.track.position)).toEqual([1, 2, 3]);
  });
});
