import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MemoryCache, MusicBrainzProvider, ProviderError } from "../src/index.ts";

/** Replays responses recorded from musicbrainz.org (scripts/musicbrainz-fixture.ts); no live API in tests. */
function recorded(routes: Record<string, string>) {
  const calls: { url: string; at: number; agent: string | null }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${url.pathname}${url.search}`;
    calls.push({ url: key, at: Date.now(), agent: new Headers(init?.headers).get("user-agent") });
    const route = Object.entries(routes).find(([prefix]) => key.startsWith(prefix));
    if (!route) return new Response("{}", { status: 404 });
    if (typeof route[1] === "number") return new Response("{}", { status: route[1], headers: { "retry-after": "0" } });
    const body = readFileSync(new URL(`./fixtures/musicbrainz/${route[1]}.json`, import.meta.url), "utf8");
    return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

export const WALL = "9d14c055-4c82-44c7-bf12-e3741ee86e84";
export const AWESOME_MIX = "6ef1aa4d-8e7b-4075-bdfa-d7110ec1e80a";
export const NEVERMIND_1996 = "9dce399d-3ec7-34a4-97d0-b4bac54e5f08";

export const routes = {
  "/ws/2/release?query=release%3A%22The%20Wall%22%20AND%20artist%3A%22Pink%20Floyd%22": "search_the_wall",
  "/ws/2/release?query=release%3A%22Awesome%20Mix%20Vol.%201%22": "search_awesome_mix",
  "/ws/2/release?query=release%3A%22Nevermind%22": "search_nevermind",
  "/ws/2/recording?query=recording%3A%22Come%20Together%22": "recording_come_together",
  [`/ws/2/release/${WALL}`]: "release_9d14c055_the_wall",
  [`/ws/2/release/${AWESOME_MIX}`]: "release_6ef1aa4d_awesome_mix",
  [`/ws/2/release/${NEVERMIND_1996}`]: "release_9dce399d_nevermind_1996",
  "/ws/2/release/bcc627eb-1fc6-4b4c-a9d7-40161d3da800": "release_bcc627eb_nevermind_2013",
  "/ws/2/release/0fb1bdd3-1443-4569-943f-fc69c6424f99": "release_0fb1bdd3_nevermind_2009",
  "/ws/2/release/af67f638-b9ff-4b76-9135-f9588ccdd281": "release_af67f638_nevermind_30th",
};

export function musicbrainz(
  extra: Partial<ConstructorParameters<typeof MusicBrainzProvider>[0]> = {},
  table: Record<string, string> = routes,
) {
  const r = recorded(table);
  const provider = new MusicBrainzProvider({
    fetch: r.fetchImpl,
    baseUrl: "https://mb.test/ws/2",
    minTimeMs: 0,
    version: "0.1.11",
    ...extra,
  });
  return { provider, calls: r.calls };
}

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
