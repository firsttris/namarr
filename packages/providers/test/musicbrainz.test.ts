import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MemoryCache, MusicBrainzProvider, ProviderError } from "../src/index.ts";
import { AWESOME_MIX, musicbrainz, NEVERMIND_1996, routes, WALL } from "./musicbrainz-fixtures.ts";

describe("MusicBrainz-Provider", () => {
  it("sucht Releases nach Album und Künstler und kennt Titelzahl und CD-Anzahl schon aus der Suche", async () => {
    const { provider } = musicbrainz();
    const found = await provider.searchAlbum({ album: "The Wall", artist: "Pink Floyd" });
    expect(found.length).toBeGreaterThan(5);
    expect(found[0]).toMatchObject({
      provider: "musicbrainz",
      kind: "album",
      id: WALL,
      title: "The Wall",
      artist: "Pink Floyd",
      year: 1985,
      trackCount: 26,
      discCount: 2,
      ids: { musicbrainz: WALL },
    });
    // The tracklist costs a request of its own: a search does not carry it.
    expect(found[0]!.tracks).toBeUndefined();
    // Editions are told apart by their note.
    expect(found.some((c) => c.edition?.includes("half-speed"))).toBe(true);
  });

  it("lädt die Titelliste mit Laufzeiten, Mehr-CD-Alben zählen die CD mit", async () => {
    const { provider } = musicbrainz();
    const wall = await provider.album(WALL);
    expect(wall).toMatchObject({ title: "The Wall", artist: "Pink Floyd", trackCount: 26, discCount: 2 });
    expect(wall.tracks).toHaveLength(26);
    expect(wall.tracks![0]).toMatchObject({ disc: 1, position: 1, title: "In the Flesh?", lengthMs: 199560, artist: "Pink Floyd" });
    expect(wall.tracks![13]).toMatchObject({ disc: 2, position: 1 });
    expect(wall.tracks!.at(-1)).toMatchObject({ disc: 2, position: 13, title: "Outside the Wall", lengthMs: 104000 });
  });

  it("erkennt Zusammenstellungen: Various Artists, mit dem Künstler je Titel", async () => {
    const { provider } = musicbrainz();
    const [first] = await provider.searchAlbum({ album: "Awesome Mix Vol. 1", artist: "Various Artists" });
    expect(first).toMatchObject({ artist: "Various Artists", compilation: true });
    const mix = await provider.album(AWESOME_MIX);
    expect(mix).toMatchObject({ artist: "Various Artists", compilation: true, trackCount: 12 });
    expect(mix.tracks![0]!.artist).not.toBe("Various Artists");
    expect(new Set(mix.tracks!.map((t) => t.artist)).size).toBeGreaterThan(5);
  });

  it("dasselbe Album in mehreren Editionen: jede mit eigener Titelzahl und Laufzeit", async () => {
    const { provider } = musicbrainz();
    const editions = await provider.searchAlbum({ album: "Nevermind", artist: "Nirvana" });
    expect(new Set(editions.map((e) => e.trackCount))).toContain(12);
    expect(editions.some((e) => e.trackCount === 28 && e.edition?.includes("30th"))).toBe(true);
    const original = await provider.album(NEVERMIND_1996);
    // The hidden track is part of the last track here: 20 minutes instead of 3:43.
    expect(original.tracks!.at(-1)).toMatchObject({ title: "Something in the Way / Endless, Nameless", lengthMs: 1235160 });
  });

  it("findet Releases über die MBID aus dem Ordnernamen; Unbekanntes und Unsinn bleiben leer", async () => {
    const { provider, calls } = musicbrainz();
    expect(await provider.findById({ musicbrainz: WALL })).toMatchObject({ id: WALL, title: "The Wall" });
    expect(await provider.findById({ musicbrainz: "not-an-id" })).toBeUndefined();
    expect(await provider.findById({ tmdb: "603" })).toBeUndefined();
    expect(await provider.findById({ musicbrainz: "00000000-0000-0000-0000-000000000000" })).toBeUndefined();
    expect(calls.some((c) => c.url.includes("not-an-id"))).toBe(false);
    await expect(provider.album("00000000-0000-0000-0000-000000000000")).rejects.toBeInstanceOf(ProviderError);
  });

  it("sucht Releases zu einem Titel ohne Albumangabe, jedes nur einmal", async () => {
    const { provider } = musicbrainz();
    const found = await provider.searchTrack("Come Together", "The Beatles");
    expect(found.length).toBeGreaterThan(0);
    expect(new Set(found.map((f) => f.id)).size).toBe(found.length);
    expect(found[0]).toMatchObject({ kind: "album", title: expect.any(String), artist: expect.any(String) });
  });

  it("nennt sich mit namarr-Version und Repo-URL", async () => {
    const { provider, calls } = musicbrainz();
    await provider.album(WALL);
    expect(calls[0]!.agent).toBe("namarr/0.1.11 ( https://github.com/firsttris/namarr )");
    expect(provider.userAgent).toContain("https://github.com/firsttris/namarr");
  });

  it("fragt höchstens einmal pro Sekunde, auch bei mehreren Anfragen gleichzeitig", async () => {
    const { provider, calls } = musicbrainz({ minTimeMs: undefined });
    await Promise.all([provider.album(WALL), provider.album(AWESOME_MIX), provider.album(NEVERMIND_1996)]);
    expect(calls).toHaveLength(3);
    const gaps = calls.slice(1).map((c, i) => c.at - calls[i]!.at);
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(1000);
  });

  it("merkt sich Antworten: dieselbe Frage geht nur einmal raus", async () => {
    const cache = new MemoryCache();
    const first = musicbrainz({ cache });
    await first.provider.album(WALL);
    await first.provider.searchAlbum({ album: "The Wall", artist: "Pink Floyd" });
    expect(first.calls).toHaveLength(2);
    // A second provider (another job, same cache) asks nothing.
    const second = musicbrainz({ cache });
    await second.provider.album(WALL);
    await second.provider.searchAlbum({ album: "The Wall", artist: "Pink Floyd" });
    expect(second.calls).toHaveLength(0);
  });

  it("wartet bei 503 (zu viele Anfragen) und versucht es noch einmal; sonst eine verständliche Meldung", async () => {
    let busy = 1;
    const calls: number[] = [];
    const fetchImpl = (async () => {
      calls.push(Date.now());
      if (busy-- > 0) return new Response('{"error":"busy"}', { status: 503, headers: { "retry-after": "0" } });
      return new Response(readFileSync(new URL("./fixtures/musicbrainz/release_9d14c055_the_wall.json", import.meta.url), "utf8"));
    }) as unknown as typeof fetch;
    const provider = new MusicBrainzProvider({ fetch: fetchImpl, minTimeMs: 0 });
    expect((await provider.album(WALL)).title).toBe("The Wall");
    expect(calls).toHaveLength(2);

    const broken = new MusicBrainzProvider({
      fetch: (async () => new Response("", { status: 500 })) as unknown as typeof fetch,
      minTimeMs: 0,
    });
    await expect(broken.album(WALL)).rejects.toMatchObject({ status: 500 });
  });

  it("findet bei verrutschten Tags über einzelne Wörter, wenn die genaue Phrase nichts liefert", async () => {
    const { provider, calls } = musicbrainz({}, { ...routes, "/ws/2/release?query=release%3A(Nevermind": "search_nevermind" });
    const found = await provider.searchAlbum({ album: "Nevermind (Remastered)", artist: "Nirvana" });
    expect(found.length).toBeGreaterThan(0);
    expect(calls).toHaveLength(2);
  });
});

describe("Releases einer Aufnahme", () => {
  const RECORDING = "22222222-2222-4222-8222-222222222201";
  // By hand, in the form of https://musicbrainz.org/doc/MusicBrainz_API/Examples
  const release = (id: string, date: string, status: string | null, secondary: string[] = []) => ({
    id,
    title: id,
    date,
    status,
    "release-group": { id: "g", "primary-type": "Album", "secondary-types": secondary },
    media: [{ position: 1, "track-count": 12 }],
  });

  it("die offiziellen zuerst, Sampler hinter Alben, sonst die ältesten; ohne Titelliste", async () => {
    const urls: string[] = [];
    const provider = new MusicBrainzProvider({
      minTimeMs: 0,
      fetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({
          releases: [
            release("bootleg", "1999", "Bootleg"),
            release("sampler", "2007", "Official", ["Compilation"]),
            release("undated", "", "Official"),
            release("later", "2010-01-01", null),
            release("first", "2008-06-10", "Official"),
          ],
        });
      }) as unknown as typeof fetch,
    });
    const found = await provider.releasesOf(RECORDING);
    expect(found.map((r) => r.id)).toEqual(["first", "later", "undated", "sampler", "bootleg"]);
    expect(found[0]!.trackCount).toBe(12);
    expect(found[0]!.tracks).toBeUndefined();
    expect(urls).toEqual([
      `https://musicbrainz.org/ws/2/release?recording=${RECORDING}&inc=artist-credits+release-groups+media&fmt=json&limit=100`,
    ]);
  });

  it("fragt nicht nach etwas, das keine ID ist, und nimmt eine unbekannte hin", async () => {
    const { provider, calls } = musicbrainz();
    expect(await provider.releasesOf("../release")).toEqual([]);
    expect(calls).toEqual([]);
    expect(await provider.releasesOf(RECORDING)).toEqual([]);
  });
});
