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

const track = (position: number, title: string, seconds: number, recordingId: string): AlbumTrack => ({
  disc: 1,
  position,
  title,
  lengthMs: seconds * 1000,
  recordingId,
});
const album = (id: string, title: string, artist: string, tracks: AlbumTrack[]): MediaCandidate => ({
  provider: "musicbrainz",
  id,
  kind: "album",
  title,
  artist,
  trackCount: tracks.length,
  tracks,
});
const bare = ({ tracks, ...r }: MediaCandidate) => r;

async function match(
  releases: MediaCandidate[],
  files: { name: string; tags?: Record<string, string>; seconds?: number }[],
  heard: Record<string, HeardAnswer>,
) {
  const music: MusicProvider = {
    name: "musicbrainz",
    searchAlbum: async (q) => releases.filter((r) => r.title === q.album).map(bare),
    searchTrack: async (title, artist) =>
      releases
        .filter(
          (r) =>
            (!artist || r.artist === artist) &&
            r.tracks!.some((t) => t.title.replace("Rumour", "Rumor") === title.replace("Rumour", "Rumor")),
        )
        .map(bare),
    album: async (id) => releases.find((r) => r.id === id)!,
    releasesOf: async (rec) => releases.filter((r) => r.tracks!.some((t) => t.recordingId === rec)).map(bare),
  };
  const inputs = files.map(({ name, tags = {}, seconds = 200 }) => {
    const key = `/downloads/${name}`;
    return { key, parsed: parseTrack(key, { probe: { audio: [], duration: seconds, tags } }) };
  });
  const run = (on: boolean) =>
    matchAll(
      inputs,
      { name: "test", music } as unknown as MetadataProvider,
      on ? { listen: { auto: 0.9, file: async (key) => heard[key.slice("/downloads/".length)] } } : {},
    );
  const [without, results] = [await run(false), await run(true)];
  return { before: inputs.map((i) => without.get(i.key)!), results: inputs.map((i) => results.get(i.key)!) };
}

const FILE = "Titres isolés/a.mp3";

describe("AcoustID: Länge, Fassungen, Gründe", () => {
  it("nennt kein Release zweimal, wenn der Klang zu einem der schon gefundenen führt", async () => {
    // Seven releases hold a song of that title; the recording that is heard is on the sixth, whose tracklist was not loaded
    const releases = Array.from({ length: 7 }, (_, i) =>
      album(`r${i}`, `Album ${i}`, "Lil Wayne", [
        track(1, "A Milli", i === 5 ? 200 : 206, `rec${i}`),
        track(2, `Other ${i}`, 90 + i, `o${i}`),
      ]),
    );
    const { before, results } = await match(releases, [{ name: FILE, tags: { artist: "Lil Wayne", title: "A Milli" } }], {
      [FILE]: [{ recordingId: "rec5", score: 0.97 }],
    });
    const ids = (r: (typeof results)[number]) => [r.best!.id, ...r.alternatives.map((a) => a.candidate.id)];
    expect(new Set(ids(before[0]!)).size).toBe(ids(before[0]!).length);
    expect(results[0]!.best!.id).toBe("r5");
    expect(ids(results[0]!)).toEqual([...new Set(ids(results[0]!))]);
  });

  it("die Aufnahme entscheidet auch zwischen zwei gleich langen Fassungen eines Titels", async () => {
    const releases = [
      album("old", "First Recordings", "Lil Wayne", [track(1, "A Milli", 200, "rec-old"), track(2, "Foo", 100, "x")]),
      album("new", "Recorded Again", "Lil Wayne", [track(1, "A Milli", 200, "rec-new"), track(2, "Bar", 120, "y")]),
    ];
    const { before, results } = await match(releases, [{ name: FILE, tags: { artist: "Lil Wayne", title: "A Milli" } }], {
      [FILE]: [{ recordingId: "rec-new", score: 0.98 }],
    });
    expect(before[0]!.confidence).toBeLessThan(0.9);
    expect(results[0]!.best!.id).toBe("new");
  });

  it("findet die Aufnahme auch, wenn die Datei sechs Sekunden länger ist als beim Release", async () => {
    // AcoustID itself allows seven seconds (FINGERPRINT_MAX_LENGTH_DIFF)
    const releases = [album("w", "Tha Carter III", "Lil Wayne", [track(1, "Intro", 90, "i"), track(2, "A Milli", 200, "rec")])];
    const { results } = await match(releases, [{ name: "Titres isolés/zzz.mp3", seconds: 206 }], {
      "Titres isolés/zzz.mp3": [{ recordingId: "rec", score: 0.95 }],
    });
    expect(results[0]).toMatchObject({ best: { id: "w" }, track: { title: "A Milli" } });
  });

  it("die Störung steht auch bei einem Treffer im Ordner voller einzelner Titel hinten", async () => {
    const releases = [album("w", "Tha Carter III", "Lil Wayne", [track(1, "Intro", 90, "i"), track(2, "A Milli", 200, "rec")])];
    const problem = msg("providers_acoustid_key");
    const { before, results } = await match(
      releases,
      [{ name: "Titres isolés/a.mp3", tags: { artist: "Lil Wayne", title: "A Milli" }, seconds: 204 }, { name: "Titres isolés/zzz.mp3" }],
      { "Titres isolés/a.mp3": { problem }, "Titres isolés/zzz.mp3": { problem } },
    );
    expect(before[0]!.best!.id).toBe("w");
    expect(results[0]!.reasons).toEqual([...before[0]!.reasons, problem]);
  });

  it("widerspricht der Klang Titel, Interpret und Länge, bleibt der Treffer auch bei leicht anderer Schreibweise", async () => {
    // "Rumor" for "Rumour"; two editions, so the match waits and AcoustID is asked
    const releases = [
      album("a1", "21", "Adele", [track(1, "Rumour Has It", 200, "rec-a"), track(2, "Turning Tables", 250, "t")]),
      album("a2", "21 Live", "Adele", [track(1, "Rumour Has It", 200, "rec-b"), track(2, "Someone Like You", 285, "s")]),
      album("w", "Tha Carter III", "Lil Wayne", [track(1, "A Milli", 262, "rec-w"), track(2, "Lollipop", 299, "l")]),
    ];
    const tags = { artist: "Adele", title: "Rumor Has It" };
    const { before, results } = await match(releases, [{ name: FILE, tags }], { [FILE]: [{ recordingId: "rec-w", score: 0.55 }] });
    expect(before[0]).toMatchObject({ best: { artist: "Adele" }, track: { title: "Rumour Has It" } });
    expect(before[0]!.confidence).toBeLessThan(0.9);
    expect(results[0]).toMatchObject({ best: { artist: "Adele" }, track: { title: "Rumour Has It" } });
  });

  it("auch ein sicherer Klang mit passender Länge schlägt nicht Titel und Länge zusammen", async () => {
    const releases = [
      album("a1", "21", "Adele", [track(1, "Rumour Has It", 200, "rec-a"), track(2, "Turning Tables", 250, "t")]),
      album("a2", "21 Live", "Adele", [track(1, "Rumour Has It", 200, "rec-b"), track(2, "Someone Like You", 285, "s")]),
      album("w", "Tha Carter III", "Lil Wayne", [track(1, "A Milli", 200, "rec-w"), track(2, "Lollipop", 299, "l")]),
    ];
    const tags = { artist: "Adele", title: "Rumor Has It" };
    const { before, results } = await match(releases, [{ name: FILE, tags }], { [FILE]: [{ recordingId: "rec-w", score: 0.95 }] });
    expect(before[0]).toMatchObject({ best: { artist: "Adele" }, track: { title: "Rumour Has It" } });
    expect(before[0]!.confidence).toBeLessThan(0.9);
    expect(results[0]).toMatchObject({ best: { artist: "Adele" }, track: { title: "Rumour Has It" } });
  });

  it("widerspricht der Klang Titel und Länge, bleibt auch auf demselben Release der Titel von heute", async () => {
    // "Rumor" for "Rumour"; the number is that of a longer edition, so the match waits and AcoustID is asked
    const releases = [album("a", "21", "Adele", [track(1, "Rumour Has It", 200, "rec-a"), track(2, "Turning Tables", 250, "rec-t")])];
    const tags = { artist: "Adele", title: "Rumor Has It", album: "21", track: "5/11" };
    const { before, results } = await match(releases, [{ name: FILE, tags }], { [FILE]: [{ recordingId: "rec-t", score: 0.55 }] });
    expect(before[0]).toMatchObject({ best: { id: "a" }, track: { title: "Rumour Has It" } });
    expect(before[0]!.confidence).toBeLessThan(0.9);
    expect(results[0]).toMatchObject({ best: { id: "a" }, track: { title: "Rumour Has It" } });
  });

  it("ein anderer Titel mit passender Nummer schlägt nicht den genau gleichen Titel", async () => {
    const releases = [
      album("hits", "Hits 2008", "Lil Wayne", [track(1, "Got Money", 240, "rec-g"), track(2, "A Milli", 200, "rec-a")]),
      album("w", "Tha Carter III", "Lil Wayne", [track(1, "Lollipop", 200, "rec-l"), track(2, "Dr. Carter", 264, "rec-d")]),
    ];
    const tags = { title: "A Milli", track: "1" };
    const { before, results } = await match(releases, [{ name: FILE, tags }], { [FILE]: [{ recordingId: "rec-l", score: 0.69 }] });
    expect(before[0]).toMatchObject({ best: { id: "hits" }, track: { title: "A Milli" } });
    expect(before[0]!.confidence).toBeLessThan(0.9);
    expect(results[0]).toMatchObject({ best: { id: "hits" }, track: { title: "A Milli" } });
  });
});
