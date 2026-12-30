import { expect, it } from "vitest";
import { type MediaCandidate, type MetadataProvider, type MusicProvider, matchAll, parseTrack } from "../src/index.ts";

const release = (id: string, titles: string[]): MediaCandidate => ({
  provider: "musicbrainz",
  id,
  kind: "album",
  title: `Album ${id}`,
  artist: "Lil Wayne",
  trackCount: titles.length,
  tracks: titles.map((title, i) => ({ disc: 1, position: i + 1, title, lengthMs: 100_000 + i * 20_000, recordingId: `${id}-${i + 1}` })),
});
async function match(releases: MediaCandidate[], names: string[], heard: (string | undefined)[], auto = 0.9) {
  const music: MusicProvider = {
    name: "musicbrainz",
    searchAlbum: async () => [],
    searchTrack: async () => [],
    album: async (id) => releases.find((r) => r.id === id)!,
    releasesOf: async (rec) => releases.filter((r) => rec.startsWith(r.id)).map(({ tracks, ...r }) => r),
  };
  const inputs = names.map((name, i) => {
    const key = `/downloads/rip/${name}`;
    return { key, parsed: parseTrack(key, { probe: { audio: [], duration: 100 + i * 20, tags: {} } }) };
  });
  const results = await matchAll(inputs, { name: "test", music } as unknown as MetadataProvider, {
    listen: {
      auto,
      file: async (key) => {
        const id = heard[inputs.findIndex((i) => i.key === key)];
        return id ? [{ recordingId: id, score: 0.95 }] : [];
      },
    },
  });
  return inputs.map((i) => results.get(i.key)!);
}

it("ein eindeutiger, nur am Klang erkannter Treffer bleibt unter einer niedrigen Schwelle", async () => {
  const [r] = await match([release("a", ["A Milli"])], ["zzz.mp3"], ["a-1"], 0.65);
  expect(r!.best!.id).toBe("a");
  expect(r!.confidence).toBeLessThan(0.65);
});

it("ein Release, dessen Titel anders heißen als die übrigen Dateien, ist nicht ihr Album", async () => {
  const names = ["01 - Qqqq.mp3", "02 - Sonnenblume.mp3", "03 - Winterreise.mp3", "04 - Hafenlicht.mp3"];
  const found = await match([release("a", ["Dr. Carter", "Got Money", "Phone Home", "Lollipop"])], names, ["a-1"]);
  expect(found.map((r) => r.best?.id)).toEqual([undefined, undefined, undefined, undefined]);
});

it("ein Release, auf dem nur eine von drei erkannten Dateien steht, ist nicht ihr Album", async () => {
  const songs = ["One", "Two", "Three"];
  const found = await match(
    ["a", "b", "c"].map((id) => release(id, songs)),
    ["01.mp3", "02.mp3", "03.mp3"],
    ["a-1", "b-2", "c-3"],
  );
  expect(found.map((r) => r.best?.id)).toEqual([undefined, undefined, undefined]);
});
