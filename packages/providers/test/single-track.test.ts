import { type MetadataProvider, matchAll, type ProbeInfo, parseTrack } from "@namarr/core";
import { describe, expect, it } from "vitest";
import { musicbrainz } from "./musicbrainz-fixtures.ts";

// Issue #159. The answers in fixtures/musicbrainz/handmade_*.json are written by hand, not recorded.
const CARTER_III = "11111111-1111-4111-8111-111111111101";
const CARTER_II = "11111111-1111-4111-8111-111111111102";

const routes = {
  "/ws/2/recording?query=recording%3A%22A%20Milli%22%20AND%20artist%3A%22Lil%20Wayne%22": "handmade_recording_a_milli",
  "/ws/2/release?query=release%3A%22Tha%20Carter%20III%22": "handmade_search_carter_iii",
  [`/ws/2/release/${CARTER_III}`]: "handmade_release_carter_iii",
  [`/ws/2/release/${CARTER_II}`]: "handmade_release_carter_ii",
};

const FILE = "/music/Titres isolés/Lil Wayne - A Milli.mp3";

async function match(tags: Record<string, string>, duration: number, file = FILE) {
  const { provider: music, calls } = musicbrainz({}, routes);
  const probe: ProbeInfo = { audio: [], duration, tags };
  const results = await matchAll([{ key: file, parsed: parseTrack(file, { probe }) }], {
    name: "test",
    music,
  } as unknown as MetadataProvider);
  const recordings = calls.map((c) => decodeURIComponent(c.url)).filter((u) => u.includes("/recording?"));
  return { result: results.get(file)!, recordings };
}

describe("einzelner Titel (Issue #159)", () => {
  it("Titel-Tag wiederholt den Künstler: der Titel wird ohne ihn gesucht und gefunden, aber nur zum Prüfen", async () => {
    const { result, recordings } = await match({ artist: "Lil Wayne", title: "Lil Wayne - A Milli" }, 221);
    expect(result.track).toMatchObject({ title: "A Milli" });
    expect(recordings).toHaveLength(1);
    expect(result.confidence).toBeGreaterThanOrEqual(0.6);
    expect(result.confidence).toBeLessThan(0.9);
  });

  it("unbrauchbarer Titel-Tag: ein zweiter Versuch mit Künstler und Titel aus dem Dateinamen", async () => {
    const { result, recordings } = await match({ artist: "Lil Wayne", title: "A Milli [www.example.com]" }, 221);
    expect(result.track).toMatchObject({ title: "A Milli" });
    expect(recordings).toHaveLength(2);
    expect(result.confidence).toBeLessThan(0.9);
  });

  it("findet auch der zweite Versuch nichts, bleibt es bei zwei Suchen", async () => {
    const { result, recordings } = await match(
      { artist: "Lil Wayne", title: "Nowhere" },
      221,
      "/music/Titres isolés/Lil Wayne - Nothing.mp3",
    );
    expect(result.best).toBeUndefined();
    expect(recordings).toHaveLength(2);
  });

  it("der genaue Titel gewinnt gegen die Laufzeit eines anderen Titels, auch gegen ein ähnlich benanntes Album", async () => {
    const { result } = await match({ artist: "Lil Wayne", title: "A Milli", album: "Tha Carter III", date: "2008" }, 245);
    expect(result.best?.id).toBe(CARTER_III);
    expect(result.track).toMatchObject({ position: 3, title: "A Milli" });
    // The length disagrees: a suggestion.
    expect(result.confidence).toBeGreaterThanOrEqual(0.6);
    expect(result.confidence).toBeLessThan(0.9);
  });
});
