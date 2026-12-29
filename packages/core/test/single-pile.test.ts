import { describe, expect, it } from "vitest";
import {
  type MatchResult,
  type MediaCandidate,
  type MetadataProvider,
  type MusicProvider,
  matchAll,
  type ProbeInfo,
  parseTrack,
} from "../src/index.ts";

/** An album of twelve tracks of which one is the single looked for. */
const release = (id: string, title: string, artist: string, song: string): MediaCandidate => ({
  provider: "musicbrainz",
  id,
  kind: "album",
  title,
  artist,
  trackCount: 12,
  tracks: Array.from({ length: 12 }, (_, i) => ({
    disc: 1,
    position: i + 1,
    title: i === 4 ? song : `${title} part ${i + 1}`,
    lengthMs: i === 4 ? 200000 : 100000 + i * 3000,
  })),
});

const RELEASES = [
  release("w", "Tha Carter III", "Lil Wayne", "A Milli"),
  release("a", "21", "Adele", "Rumour Has It"),
  release("m", "Absolution", "Muse", "Hysteria"),
  release("w2", "Rebirth", "Lil Wayne", "Drop the World"),
];

function source(fails?: string) {
  const asked: string[] = [];
  const music: MusicProvider = {
    name: "musicbrainz",
    searchAlbum: async (q) => {
      asked.push(`album ${q.album}`);
      return [];
    },
    searchTrack: async (title, artist) => {
      asked.push(`track ${title}`);
      if (title === fails) throw new Error("503");
      return RELEASES.filter((r) => r.artist === artist && r.tracks!.some((t) => t.title === title)).map(({ tracks, ...r }) => r);
    },
    album: async (id) => {
      asked.push(`load ${id}`);
      return RELEASES.find((r) => r.id === id)!;
    },
  };
  return { asked, provider: { name: "test", music } as unknown as MetadataProvider };
}

type Single = [file: string, tags?: Record<string, string>];
const single = (artist: string, title: string): Single => [`${artist} - ${title}.mp3`, { artist, title }];

async function match(singles: Single[], fails?: string) {
  const { asked, provider } = source(fails);
  const inputs = singles.map(([file, tags = {}]) => {
    const probe: ProbeInfo = { audio: [], duration: 200, tags };
    const key = `/music/Titres isolés/${file}`;
    return { key, parsed: parseTrack(key, { probe }) };
  });
  const results = await matchAll(inputs, provider);
  return { asked, results: inputs.map((i) => results.get(i.key)!) };
}

const found = (r: MatchResult) => [r.best?.id, r.track?.title];
const suggestion = (r: MatchResult) => {
  expect(r.confidence).toBeGreaterThanOrEqual(0.6);
  expect(r.confidence).toBeLessThanOrEqual(0.85);
};

// The first file is one the source does not know, so the folder as a whole finds nothing.
const UNKNOWN = single("Nobody", "Demo");

describe("ein Ordner voller einzelner Titel ohne Album und Nummer", () => {
  it("drei Titel von drei Künstlern: jeder wird für sich gefunden, nur zum Prüfen", async () => {
    const { results } = await match([
      UNKNOWN,
      single("Lil Wayne", "A Milli"),
      single("Adele", "Rumour Has It"),
      single("Muse", "Hysteria"),
    ]);
    expect(results.map(found)).toEqual([
      [undefined, undefined],
      ["w", "A Milli"],
      ["a", "Rumour Has It"],
      ["m", "Hysteria"],
    ]);
    results.slice(1).forEach(suggestion);
    expect(results.every((r) => r.alone && !r.sourceFailed)).toBe(true);
  });

  it("zwei Titel eines Künstlers aus verschiedenen Alben, einer unbekannt", async () => {
    const { results, asked } = await match([UNKNOWN, single("Lil Wayne", "A Milli"), single("Lil Wayne", "Drop the World")]);
    expect(results.map(found)).toEqual([
      [undefined, undefined],
      ["w", "A Milli"],
      ["w2", "Drop the World"],
    ]);
    // Nothing is asked twice.
    expect(new Set(asked).size).toBe(asked.length);
  });

  it("die Quelle fällt mittendrin aus: Gefundenes bleibt, der Rest gilt als noch nicht bekannt", async () => {
    const { results } = await match(
      [UNKNOWN, single("Lil Wayne", "A Milli"), single("Adele", "Rumour Has It"), single("Muse", "Hysteria")],
      "Rumour Has It",
    );
    expect(found(results[1]!)).toEqual(["w", "A Milli"]);
    expect(results.map((r) => Boolean(r.sourceFailed))).toEqual([false, false, true, true]);
  });

  it("nummerierte Dateien ohne Tags bleiben eine Einheit", async () => {
    const { results, asked } = await match([["01 - Demo.mp3"], ["02 - A Milli.mp3"]]);
    expect(asked.filter((a) => a.startsWith("track"))).toEqual(["track Demo"]);
    expect(results.some((r) => r.alone || r.best)).toBe(false);
  });

  it("mit Album-Tag bleibt es eine Einheit", async () => {
    const { results } = await match([
      ["a.mp3", { artist: "Nobody", title: "Demo", album: "X" }],
      ["b.mp3", { artist: "Lil Wayne", title: "A Milli", album: "X" }],
    ]);
    expect(results.some((r) => r.alone || r.best)).toBe(false);
  });

  it("über 30 Dateien bleibt alles wie bisher", async () => {
    const { results, asked } = await match([UNKNOWN, ...Array.from({ length: 30 }, (_, i) => single("Lil Wayne", `Song ${i}`))]);
    expect(asked.filter((a) => a.startsWith("track"))).toHaveLength(1);
    expect(results.some((r) => r.alone)).toBe(false);
  });

  it("findet schon der Ordner ein Album, bleibt es dabei", async () => {
    const { results } = await match([single("Lil Wayne", "A Milli"), single("Lil Wayne", "Tha Carter III part 1")]);
    expect(results.map((r) => [r.best?.id, r.alone])).toEqual([
      ["w", undefined],
      ["w", undefined],
    ]);
  });
});
