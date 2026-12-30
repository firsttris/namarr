import { matchAll, parse } from "@namarr/core";
import { describe, expect, it } from "vitest";
import { text } from "../../core/test/text.ts";
import { MemoryCache, ProviderError, TvdbProvider } from "../src/index.ts";
import { fakeFetch, status } from "./fake-fetch.ts";

const ds9 = {
  id: 72073,
  name: "Star Trek: Deep Space Nine",
  year: "1993",
  originalLanguage: "eng",
  image: "https://artworks.thetvdb.com/ds9.jpg",
};
const ep = (seasonNumber: number, number: number, absoluteNumber: number, name: string | null) => ({
  seasonNumber,
  number,
  absoluteNumber,
  name,
  aired: `1993-01-${String(number).padStart(2, "0")}`,
  id: seasonNumber * 1000 + number,
  overview: ` Plot ${number} `,
});

const routes = {
  "POST /v4/login": { status: "success", data: { token: "TOKEN" } },
  "GET /v4/search?limit=10&query=Deep+Space+Nine&type=series&year=1993": { data: [] },
  "GET /v4/search?limit=10&query=Deep+Space+Nine&type=series": {
    data: [
      {
        tvdb_id: "72073",
        name: "Star Trek: Deep Space Nine",
        year: "1993",
        translations: { deu: "Star Trek: Deep Space Nine", eng: "Star Trek: Deep Space Nine" },
        aliases: ["DS9", "Star Trek: DS9"],
        thumbnail: "https://artworks.thetvdb.com/ds9-thumb.jpg",
      },
    ],
  },
  "GET /v4/search?limit=10&query=Das+Boot&type=movie": {
    data: [{ tvdb_id: "1234", name: "The Boat", year: "1981", translations: { deu: "Das Boot" } }],
  },
  "GET /v4/series/72073": { data: ds9 },
  "GET /v4/series/72073/translations/deu": { data: { name: "Star Trek: Deep Space Nine", language: "deu" } },
  "GET /v4/series/72073/episodes/default/deu?page=0": {
    data: {
      series: ds9,
      episodes: [ep(1, 1, 1, "Der Abgesandte (1)"), ep(1, 2, 2, "Der Abgesandte (2)"), ep(0, 1, 0, "Behind the Scenes")],
    },
    links: { next: "https://api4.thetvdb.com/v4/series/72073/episodes/default/deu?page=1" },
  },
  "GET /v4/series/72073/episodes/default/deu?page=1": {
    data: { series: ds9, episodes: [ep(1, 3, 3, "Die Khon-Ma"), ep(1, 7, 7, null)] },
    links: { next: null },
  },
  "GET /v4/series/72073/episodes/default/eng?page=0": {
    data: { series: ds9, episodes: [ep(1, 1, 1, "Emissary (1)"), ep(1, 7, 7, "Q-Less")] },
    links: { next: null },
  },
  "GET /v4/series/72073/episodes/dvd/deu?page=0": {
    data: { series: ds9, episodes: [ep(1, 1, 1, "Der Abgesandte")] },
    links: { next: null },
  },
  "GET /v4/search/remoteid/tt0106145": { data: [{ series: { id: 72073 } }] },
};

function tvdb(extra: Record<string, unknown> = {}, pin?: string) {
  const f = fakeFetch({ ...routes, ...extra });
  const provider = new TvdbProvider({
    apiKey: "KEY",
    pin,
    language: "de-DE",
    fetch: f.fetchImpl,
    baseUrl: "https://api.test/v4",
    rateLimit: 1000,
  });
  return { provider, calls: f.calls };
}

describe("TheTVDB-Provider", () => {
  it("meldet sich einmal an und sucht mit Bearer-Token", async () => {
    const { provider, calls } = tvdb({}, "1234");
    const [first] = await provider.searchSeries("Deep Space Nine", { year: 1993 });
    expect(first).toEqual({
      provider: "tvdb",
      id: "72073",
      kind: "series",
      title: "Star Trek: Deep Space Nine",
      originalTitle: undefined,
      aliases: ["DS9", "Star Trek: DS9"],
      year: 1993,
      poster: "https://artworks.thetvdb.com/ds9-thumb.jpg",
    });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ apikey: "KEY", pin: "1234" });
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(calls.at(-1)!.headers.get("authorization")).toBe("Bearer TOKEN");
  });

  it("Filme: deutscher Titel, Original als zweiter Titel", async () => {
    const { provider } = tvdb();
    expect(await provider.searchMovie("Das Boot")).toMatchObject([
      { kind: "movie", title: "Das Boot", originalTitle: "The Boat", year: 1981 },
    ]);
  });

  it("Episoden über alle Seiten, fehlende Übersetzung aus dem Englischen", async () => {
    const { provider } = tvdb();
    const all = await provider.episodes("72073");
    expect(all.map((e) => [e.season, e.episode, e.absolute, e.title])).toEqual([
      [1, 1, 1, "Der Abgesandte (1)"],
      [1, 2, 2, "Der Abgesandte (2)"],
      [0, 1, undefined, "Behind the Scenes"],
      [1, 3, 3, "Die Khon-Ma"],
      [1, 7, 7, "Q-Less"],
    ]);
    expect(all.find((e) => e.season === 1 && e.episode === 1)).toMatchObject({ id: "1001", overview: "Plot 1" });
    expect(await provider.episodes("72073", { season: 0 })).toHaveLength(1);
  });

  it("DVD-Reihenfolge nutzt den DVD-Staffeltyp", async () => {
    const { provider, calls } = tvdb();
    expect(await provider.episodes("72073", { order: "dvd" })).toMatchObject([{ season: 1, episode: 1, title: "Der Abgesandte" }]);
    expect(calls.some((c) => c.url.startsWith("/v4/series/72073/episodes/dvd/deu"))).toBe(true);
  });

  it("findet Serien über TVDB- und IMDb-IDs", async () => {
    const { provider } = tvdb();
    expect(await provider.findById("series", { tvdb: "72073" })).toMatchObject({
      id: "72073",
      title: "Star Trek: Deep Space Nine",
      year: 1993,
    });
    expect(await provider.findById("series", { imdb: "tt0106145" })).toMatchObject({ id: "72073" });
    expect(await provider.findById("series", { tvdb: "999" })).toBeUndefined();
  });

  it("abgelaufenes Token: einmal neu anmelden; falscher Key: verständlicher Fehler", async () => {
    // The first series call answers 401, the retry with a fresh token succeeds
    let first = true;
    const f = fakeFetch(routes);
    const flaky = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/series/72073") && first) {
        first = false;
        return new Response("", { status: 401 });
      }
      return f.fetchImpl(input, init);
    }) as typeof fetch;
    const retrying = new TvdbProvider({ apiKey: "KEY", fetch: flaky, baseUrl: "https://api.test/v4", rateLimit: 1000 });
    expect(await retrying.details("series", "72073")).toMatchObject({ id: "72073" });
    expect(f.calls.filter((c) => c.method === "POST")).toHaveLength(2);

    const denied = tvdb({ "POST /v4/login": status(401) }).provider;
    const err = await denied.searchSeries("Deep Space Nine").catch((e: ProviderError) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(text((err as Error).message, "de")).toBe("TheTVDB: API-Key oder PIN ungültig");
  });

  it("die ID im Ordnernamen spart die Suche", async () => {
    const { provider, calls } = tvdb();
    const file = "/tv/Star Trek - Deep Space Nine (1993) [tvdbid-72073]/Season 01/Star Trek - Deep Space Nine S01E07 'Q'-unerwünscht.mkv";
    const result = (await matchAll([{ key: "a", parsed: parse(file) }], provider, { language: "de-DE" })).get("a")!;
    expect(result).toMatchObject({ best: { id: "72073" }, confidence: 1, episodes: [{ season: 1, episode: 7, title: "Q-Less" }] });
    expect(calls.some((c) => c.url.startsWith("/v4/search"))).toBe(false);
  });
});

describe("Titel, Länder und Platzhalter (TheTVDB)", () => {
  const tvdb = (routes: Record<string, unknown>) =>
    new TvdbProvider({
      apiKey: "k",
      language: "de-DE",
      fetch: fakeFetch({ "POST /v4/login": { data: { token: "T" } }, ...routes }).fetchImpl,
      baseUrl: "https://api.test/v4",
      rateLimit: 1000,
    });

  it("alle Übersetzungen zählen als weitere Titel, das Land kommt mit", async () => {
    const provider = tvdb({
      "GET /v4/search*": {
        data: [
          {
            tvdb_id: "1",
            name: "La casa de papel",
            country: "usa",
            translations: { deu: "Haus des Geldes", eng: "Money Heist", spa: "La casa de papel" },
          },
        ],
      },
    });
    const [first] = await provider.searchSeries("Money Heist");
    expect(first).toMatchObject({ title: "Haus des Geldes", aliases: ["Money Heist"], countries: ["US"] });
  });
});

describe("TheTVDB: Filmreihe, Genres, Regie, Freigabe, Sender", () => {
  const extended = {
    genres: [{ id: 1, name: "Action" }],
    lists: [
      { id: 5, name: "Best of the 90s", isOfficial: false },
      { id: 6, name: "Sci-Fi Universe", isOfficial: true },
      { id: 7, name: "The Matrix Collection", isOfficial: true },
    ],
    characters: [
      { peopleType: "Actor", personName: "Keanu Reeves" },
      { peopleType: "Director", personName: "Lana Wachowski" },
    ],
    contentRatings: [
      { name: "R", country: "usa" },
      { name: "16", country: "deu" },
    ],
  };
  const source = (extra: Record<string, unknown> = {}) => {
    const { fetchImpl, calls } = fakeFetch({
      "POST /v4/login": { data: { token: "T" } },
      "GET /v4/movies/603": { data: { id: 603, name: "The Matrix", year: "1999" } },
      "GET /v4/movies/603/extended": { data: extended },
      "GET /v4/series/72073": { data: ds9 },
      "GET /v4/series/72073/extended": {
        data: { genres: [{ name: "Drama" }], originalNetwork: { name: "Syndication" }, lists: null },
      },
      ...extra,
    });
    return { tvdb: new TvdbProvider({ apiKey: "k", language: "de-DE", fetch: fetchImpl, rateLimit: 1000 }), calls };
  };

  it("die offizielle Reihe, übersetzt, wenn es das gibt", async () => {
    const want = { genres: ["Action"], directors: ["Lana Wachowski"], certification: "16" };
    expect((await source().tvdb.details("movie", "603", { full: true })).details).toEqual({ ...want, collection: "The Matrix Collection" });
    const german = source({ "GET /v4/lists/7/translations/deu": { data: [{ name: "Matrix Filmreihe", language: "deu" }] } });
    expect((await german.tvdb.details("movie", "603", { full: true })).details).toEqual({ ...want, collection: "Matrix Filmreihe" });
  });

  it("ein Film nur auf Listen von Nutzern hat keine Reihe", async () => {
    const lists = [{ id: 5, name: "My Favourite Collection", isOfficial: false }];
    const { tvdb } = source({ "GET /v4/movies/603/extended": { data: { ...extended, lists } } });
    expect((await tvdb.details("movie", "603", { full: true })).details!.collection).toBeUndefined();
  });

  it("Serien mit Sender; ungefragt keine weitere Anfrage", async () => {
    const { tvdb, calls } = source();
    expect((await tvdb.details("series", "72073", { full: true })).details).toEqual({
      genres: ["Drama"],
      network: "Syndication",
      certification: undefined,
    });
    const before = calls.length;
    expect((await tvdb.details("movie", "603")).details).toBeUndefined();
    expect(calls.slice(before).some((c) => c.url.includes("extended"))).toBe(false);
  });
});

describe("TheTVDB: Hintergrundbild", () => {
  const art = [
    { type: 2, image: "https://artworks.thetvdb.com/poster.jpg", score: 900 },
    { type: 3, image: "https://artworks.thetvdb.com/titled.jpg", score: 500, language: "eng" },
    { type: 3, image: "https://artworks.thetvdb.com/plain.jpg", score: 100, language: null },
    { type: 15, image: "https://artworks.thetvdb.com/film.jpg", score: 1 },
  ];
  it("das am besten bewertete ohne Schrift, je nach Film oder Serie", async () => {
    const { fetchImpl } = fakeFetch({
      "POST /v4/login": { data: { token: "T" } },
      "GET /v4/movies/603": { data: { id: 603, name: "The Matrix" } },
      "GET /v4/movies/603/extended": { data: { artworks: art } },
      "GET /v4/series/72073": { data: ds9 },
      "GET /v4/series/72073/extended": { data: { artworks: art } },
    });
    const tvdb = new TvdbProvider({ apiKey: "k", fetch: fetchImpl, rateLimit: 1000 });
    expect((await tvdb.details("series", "72073", { full: true })).details!.backdrop).toBe("https://artworks.thetvdb.com/plain.jpg");
    expect((await tvdb.details("movie", "603", { full: true })).details!.backdrop).toBe("https://artworks.thetvdb.com/film.jpg");
  });

  it("fragt einmal neu, wenn die gemerkte Antwort von einer Version ohne Bilder stammt", async () => {
    const cache = new MemoryCache();
    // As an earlier version slimmed it: no `artworks`
    await cache.set("tvdb", "/movies/603/extended", { data: { genres: [{ name: "Action" }] } }, 3600);
    const { fetchImpl, calls } = fakeFetch({
      "POST /v4/login": { data: { token: "T" } },
      "GET /v4/movies/603": { data: { id: 603, name: "The Matrix" } },
      "GET /v4/movies/603/extended": { data: { genres: [{ name: "Action" }], artworks: null } },
    });
    const tvdb = new TvdbProvider({ apiKey: "k", cache, fetch: fetchImpl, rateLimit: 1000 });
    for (let i = 0; i < 2; i++) {
      expect((await tvdb.details("movie", "603", { full: true })).details).toMatchObject({ genres: ["Action"], backdrop: undefined });
    }
    expect(calls.filter((c) => c.url.includes("extended"))).toHaveLength(1);
  });

  it("das Bild einer Folge kommt ohne Rechner in der Adresse und wird zu einer ganzen", async () => {
    const { fetchImpl } = fakeFetch({
      "POST /v4/login": { data: { token: "T" } },
      "GET /v4/series/81189/episodes/default/eng?page=0": {
        data: {
          episodes: [
            { ...ep(1, 1, 1, "Pilot"), image: "/banners/episodes/81189/349232.jpg" },
            { ...ep(1, 2, 2, "Second"), image: "https://artworks.thetvdb.com/banners/episodes/81189/2.jpg" },
            { ...ep(1, 3, 3, "Third"), image: null },
          ],
        },
        links: { next: null },
      },
    });
    const tvdb = new TvdbProvider({ apiKey: "k", language: "en-US", fetch: fetchImpl, rateLimit: 1000 });
    expect((await tvdb.episodes("81189")).map((e) => e.still)).toEqual([
      "https://artworks.thetvdb.com/banners/episodes/81189/349232.jpg",
      "https://artworks.thetvdb.com/banners/episodes/81189/2.jpg",
      undefined,
    ]);
  });
});

describe("TheTVDB: Beschreibung und Trailer", () => {
  const show = { id: 1, name: "Dark", originalLanguage: "deu" };
  const yt = (id: string, language: string, name: string) => ({ url: `https://www.youtube.com/watch?v=${id}`, language, name });
  const extended = (data: object) => ({ "GET /v4/series/1/extended": { data: { artworks: [], trailers: [], ...data } } });
  const translation = (lang: string, overview?: string) => ({
    [`GET /v4/series/1/translations/${lang}`]: { data: { name: "Dark", overview, language: lang } },
  });
  const details = (extra: Record<string, unknown>) =>
    tvdb({ "GET /v4/series/1": { data: show }, ...extra }).provider.details("series", "1", { full: true });

  it("die Beschreibung in der eingestellten Sprache, sonst auf Englisch, sonst im Original", async () => {
    const all = { ...extended({ originalLanguage: "fra", overview: "Base" }) };
    const overview = async (extra: Record<string, unknown>) => (await details({ ...all, ...extra })).details!.overview;
    expect(await overview({ ...translation("deu", " Deutsch "), ...translation("eng", "English") })).toBe("Deutsch");
    expect(await overview({ ...translation("deu"), ...translation("eng", "English") })).toBe("English");
    expect(await overview({ ...translation("fra", "Français") })).toBe("Français");
    expect(await overview({})).toBe("Base");
  });

  it("der Trailer in der eingestellten Sprache, offiziell vor inoffiziell, und nur von YouTube", async () => {
    const trailers = [
      yt("englisch001", "eng", "Official Trailer"),
      yt("teaser00001", "deu", "Offizieller Teaser"),
      yt("inoffiziell", "deu", "Trailer"),
      { url: "https://example.com/watch?v=woanders001", language: "deu", name: "Offizieller Trailer" },
    ];
    expect((await details(extended({ trailers }))).details!.trailerUrl).toBe("https://www.youtube.com/watch?v=teaser00001");
    expect((await details(extended({ trailers: [trailers[3]] }))).details!.trailerUrl).toBeUndefined();
  });

  it.each(["Unofficial Trailer", "Inoffizieller Trailer", "Non-Official Trailer"])("„%s“ zählt nicht als offiziell", async (name) => {
    const trailers = [yt("inoffiziell", "deu", name), yt("schlicht001", "deu", "Trailer")];
    const found = async (list: object[]) => (await details(extended({ trailers: list }))).details!.trailerUrl;
    // Ranked like the plain one: the first of the source stays, and it must not beat it for its name
    expect(await found([trailers[1]!, trailers[0]!])).toBe("https://www.youtube.com/watch?v=schlicht001");
    expect(await found([...trailers, yt("teaser00001", "deu", "Main Official Teaser")])).toBe(
      "https://www.youtube.com/watch?v=teaser00001",
    );
  });

  it("fragt neu, wenn die Antwort im Zwischenspeicher noch ohne Trailer ist, und merkt sich nur einen je Sprache", async () => {
    const cache = new MemoryCache();
    await cache.set("tvdb", "/series/1/extended", { data: { artworks: [] } }, 3600);
    const f = fakeFetch({
      ...routes,
      "GET /v4/series/1": { data: show },
      ...extended({ trailers: [yt("englisch001", "eng", "Trailer"), yt("englisch002", "eng", "Official Trailer")] }),
    });
    const provider = new TvdbProvider({ apiKey: "KEY", language: "de-DE", fetch: f.fetchImpl, baseUrl: "https://api.test/v4", cache });
    const found = await provider.details("series", "1", { full: true });
    expect(found.details!.trailerUrl).toBe("https://www.youtube.com/watch?v=englisch002");
    expect(JSON.stringify(await cache.get("tvdb", "/series/1/extended"))).not.toContain("englisch001");
  });
});
