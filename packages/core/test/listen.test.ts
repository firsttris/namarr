import { describe, expect, it } from "vitest";
import {
  type AlbumTrack,
  type HeardAnswer,
  type MediaCandidate,
  type MetadataProvider,
  type MusicProvider,
  matchAll,
  msg,
  parseTrack,
} from "../src/index.ts";

/** Twelve tracks; the fifth is the song, its recording is called like the release. */
const release = (id: string, title: string, artist: string, song: string, more: Partial<MediaCandidate> = {}): MediaCandidate => ({
  provider: "musicbrainz",
  id,
  kind: "album",
  title,
  artist,
  trackCount: 12,
  tracks: Array.from(
    { length: 12 },
    (_, i): AlbumTrack => ({
      disc: 1,
      position: i + 1,
      title: i === 4 ? song : `${title} part ${i + 1}`,
      lengthMs: i === 4 ? 200_000 : 100_000 + i * 3000,
      recordingId: i === 4 ? `rec-${id}` : `rec-${id}-${i + 1}`,
    }),
  ),
  ...more,
});

const CARTER = release("w", "Tha Carter III", "Lil Wayne", "A Milli");
const ADELE = release("a", "21", "Adele", "Rumour Has It");
const SAMPLER = release("s", "Hits 2008", "Various Artists", "A Milli", { compilation: true });
SAMPLER.tracks![4]!.recordingId = "rec-w";
const RELEASES = [CARTER, ADELE, SAMPLER];

type Setup = { releases?: MediaCandidate[]; brokenLookup?: boolean; auto?: number };

async function match(
  files: { name: string; tags?: Record<string, string>; seconds?: number }[],
  heard: Record<string, HeardAnswer>,
  { releases = RELEASES, brokenLookup, auto = 0.9 }: Setup = {},
) {
  const asked: string[] = [];
  const music: MusicProvider = {
    name: "musicbrainz",
    searchAlbum: async (q) => releases.filter((r) => r.title === q.album).map(({ tracks, ...r }) => r),
    searchTrack: async (title, artist) =>
      releases.filter((r) => (!artist || r.artist === artist) && r.tracks!.some((t) => t.title === title)).map(({ tracks, ...r }) => r),
    album: async (id) => releases.find((r) => r.id === id)!,
    releasesOf: async (recording) => {
      if (brokenLookup) throw new Error("503");
      return releases.filter((r) => r.tracks!.some((t) => t.recordingId === recording)).map(({ tracks, ...r }) => r);
    },
  };
  const inputs = files.map(({ name, tags = {}, seconds = 200 }) => {
    const key = `/downloads/${name}`;
    return { key, parsed: parseTrack(key, { probe: { audio: [], duration: seconds, tags } }) };
  });
  const run = (listen: boolean) =>
    matchAll(inputs, { name: "test", music } as unknown as MetadataProvider, {
      ...(listen
        ? {
            listen: {
              auto,
              file: async (key: string) => {
                asked.push(key.slice("/downloads/".length));
                return heard[key.slice("/downloads/".length)];
              },
            },
          }
        : {}),
    });
  const [without, results] = [await run(false), await run(true)];
  return { asked, before: inputs.map((i) => without.get(i.key)!), results: inputs.map((i) => results.get(i.key)!) };
}

const HEARD = msg("matcher_reason_heard");
const HEARD_TOO = msg("matcher_reason_heardToo");
const is = (recordingId: string, score = 0.95) => [{ recordingId, score }];

describe("Aufnahme am Klang erkannt (AcoustID)", () => {
  it("findet eine Datei, deren Name und Tags nichts sagen, aber nur zum Prüfen", async () => {
    const { before, results } = await match([{ name: "Titres isolés/zzz.mp3" }], { "Titres isolés/zzz.mp3": is("rec-w") });
    expect(before[0]!.best).toBeUndefined();
    expect(results[0]).toMatchObject({ best: { id: "w" }, track: { title: "A Milli", position: 5 } });
    expect(results[0]!.reasons[0]).toBe(HEARD);
    expect(results[0]!.confidence).toBeGreaterThanOrEqual(0.6);
    expect(results[0]!.confidence).toBeLessThanOrEqual(0.85);
  });

  it("wartet auch bei einer niedrigeren Schwelle für die Automatik", async () => {
    const { results } = await match([{ name: "Titres isolés/zzz.mp3" }], { "Titres isolés/zzz.mp3": is("rec-w") }, { auto: 0.65 });
    expect(results[0]!.best?.id).toBe("w");
    expect(results[0]!.confidence).toBeLessThan(0.65);
  });

  it("Platzhalter in den Tags (Unknown Artist) halten den Treffer nicht auf", async () => {
    const tags = { artist: "Unknown Artist", album: "Unknown Album", title: "www.example.com", date: "1999" };
    const { results } = await match([{ name: "Titres isolés/zzz.mp3", tags }], { "Titres isolés/zzz.mp3": is("rec-w") });
    expect(results[0]).toMatchObject({ best: { id: "w" }, track: { title: "A Milli" } });
  });

  it("nimmt von mehreren Alben mit der Aufnahme das, zu dem die Tags passen", async () => {
    const { results } = await match([{ name: "Titres isolés/zzz.mp3", tags: { artist: "Lil Wayne", title: "Qqq" } }], {
      "Titres isolés/zzz.mp3": is("rec-w"),
    });
    expect(results[0]!.best?.id).toBe("w");
    const sampler = await match([{ name: "Titres isolés/zzz.mp3", tags: { album: "Hits 08", title: "Qqq" } }], {
      "Titres isolés/zzz.mp3": is("rec-w"),
    });
    expect(sampler.results[0]!.best?.id).toBe("s");
  });

  it("fragt nicht nach, wenn Tags, Name und Länge reichen", async () => {
    const { asked, before, results } = await match(
      [{ name: "Titres isolés/a.mp3", tags: { artist: "Lil Wayne", title: "A Milli", album: "Tha Carter III" } }],
      {
        "Titres isolés/a.mp3": is("rec-a"),
      },
    );
    expect(before[0]!.confidence).toBeGreaterThanOrEqual(0.9);
    expect(asked).toEqual([]);
    expect(results).toEqual(before);
  });

  it("bestätigt einen unsicheren Treffer, ohne ihn zu ändern", async () => {
    const file = { name: "Titres isolés/a.mp3", tags: { artist: "Lil Wayne", title: "Lil Wayne - A Milli" } };
    const { before, results } = await match([file], { "Titres isolés/a.mp3": is("rec-w") });
    expect(before[0]!.confidence).toBeLessThan(0.9);
    expect(results[0]).toEqual({ ...before[0], heard: { "rec-w": 0.95 }, reasons: [...before[0]!.reasons, HEARD_TOO] });
  });

  it("widerspricht der Klang allem anderen, bleibt der Treffer von heute", async () => {
    const file = { name: "Titres isolés/a.mp3", tags: { artist: "Lil Wayne", title: "Lil Wayne - A Milli" } };
    const { before, results } = await match([file], { "Titres isolés/a.mp3": is("rec-a") });
    expect(results[0]!.best?.id).toBe(before[0]!.best?.id);
    expect(results[0]!.confidence).toBe(before[0]!.confidence);
    expect(results[0]!.reasons).toEqual(before[0]!.reasons);
  });

  it("die Aufnahme entscheidet zwischen zwei Fassungen eines Titels", async () => {
    const live = release("live", "On Stage", "Lil Wayne", "A Milli");
    live.tracks![4]!.lengthMs = 245_000;
    const file = { name: "Titres isolés/a.mp3", tags: { artist: "Lil Wayne", title: "Lil Wayne - A Milli" }, seconds: 222 };
    const { results } = await match([file], { "Titres isolés/a.mp3": is("rec-live") }, { releases: [CARTER, live] });
    expect(results[0]!.best?.id).toBe("live");
  });

  it("ein zu unähnlicher Klang zählt nicht", async () => {
    const { before, results } = await match([{ name: "Titres isolés/zzz.mp3" }], { "Titres isolés/zzz.mp3": is("rec-w", 0.3) });
    expect(results).toEqual(before);
  });

  it("Ordner voller einzelner Titel: gefragt wird nur nach denen, die sonst offen bleiben", async () => {
    const { asked, results } = await match(
      [
        { name: "Titres isolés/qqq.mp3" },
        { name: "Titres isolés/b.mp3", tags: { artist: "Adele", title: "Rumour Has It" } },
        { name: "Titres isolés/zzz.mp3" },
      ],
      { "Titres isolés/zzz.mp3": is("rec-w") },
    );
    expect(asked).toEqual(["Titres isolés/qqq.mp3", "Titres isolés/zzz.mp3"]);
    expect(results.map((r) => r.best?.id)).toEqual([undefined, "a", "w"]);
    expect(results.every((r) => r.alone && r.confidence <= 0.85)).toBe(true);
  });

  const ripped = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      name: `rip/Track ${String(i + 1).padStart(2, "0")}.mp3`,
      seconds: i === 4 ? 200 : 100 + i * 3,
    }));

  it("ein Album ohne Tags und Namen: drei Dateien genügen für alle", async () => {
    const { asked, before, results } = await match(ripped(12), {
      "rip/Track 01.mp3": is("rec-w-1"),
      "rip/Track 02.mp3": is("rec-w-2"),
    });
    expect(before.some((r) => r.best)).toBe(false);
    expect(asked).toEqual(["rip/Track 01.mp3", "rip/Track 02.mp3", "rip/Track 03.mp3"]);
    expect(results.map((r) => [r.best?.id, r.track?.position])).toEqual(Array.from({ length: 12 }, (_, i) => ["w", i + 1]));
    expect(results.every((r) => r.confidence <= 0.85 && r.reasons[0] === HEARD)).toBe(true);
  });

  it("ein Release, auf dem die übrigen Dateien nicht stehen, ist nicht das Album", async () => {
    const files = ripped(12).map((f, i) => (i ? { ...f, seconds: 900 + i * 40 } : f));
    const { results } = await match(files, { "rip/Track 01.mp3": is("rec-w-1") });
    // The one that was recognised is on it, for itself
    expect(results.map((r) => r.best?.id)).toEqual(["w", ...Array.from({ length: 11 }, () => undefined)]);
    expect(results[0]!.alone).toBe(true);
  });
});

describe("AcoustID fällt aus", () => {
  const PROBLEM = msg("providers_acoustid_key");

  it("steht vorn, wenn es sonst nichts gibt, und hinten, wenn es einen Treffer gibt", async () => {
    const files = [
      { name: "Titres isolés/zzz.mp3" },
      { name: "Einzelne Titel/a.mp3", tags: { artist: "Lil Wayne", title: "Lil Wayne - A Milli" } },
    ];
    const { before, results } = await match(files, {
      "Titres isolés/zzz.mp3": { problem: PROBLEM },
      "Einzelne Titel/a.mp3": { problem: PROBLEM },
    });
    expect(results[0]!.reasons).toEqual([PROBLEM, ...before[0]!.reasons]);
    expect(results[1]).toEqual({ ...before[1], reasons: [...before[1]!.reasons, PROBLEM] });
  });

  it("antwortet MusicBrainz auf die Aufnahme nicht, bleibt der alte Treffer; ohne einen gilt die Datei als noch nicht bekannt", async () => {
    const files = [
      { name: "Titres isolés/zzz.mp3" },
      { name: "Einzelne Titel/a.mp3", tags: { artist: "Lil Wayne", title: "Lil Wayne - A Milli" } },
    ];
    const { before, results } = await match(
      files,
      { "Titres isolés/zzz.mp3": is("rec-w"), "Einzelne Titel/a.mp3": is("rec-w") },
      { brokenLookup: true },
    );
    expect(results[0]!.sourceFailed).toBe(true);
    expect(results[1]).toEqual(before[1]);
  });
});
