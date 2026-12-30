import { readFileSync } from "node:fs";
import { classify, matchAll, parse } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import { describe, expect, it } from "vitest";
import { isPlaceholderTitle, MemoryCache, ProviderError, RoutedProvider, TmdbProvider, TvmazeProvider } from "../src/index.ts";
import { fakeFetch } from "./fake-fetch.ts";

/** Replays recorded TMDB responses; no live API in CI. */
function recorded(routes: Record<string, string>) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(`${url.pathname}${url.search}`);
    const auth = new Headers(init?.headers).get("authorization");
    const route = Object.entries(routes).find(([prefix]) => `${url.pathname}${url.search}`.startsWith(prefix));
    if (!route) return new Response("{}", { status: 404 });
    if (route[1] === "429") return new Response("{}", { status: 429, headers: { "retry-after": "0" } });
    if (route[1] === "401") return new Response("{}", { status: 401 });
    const body = readFileSync(new URL(`./fixtures/tmdb/${route[1]}.json`, import.meta.url), "utf8");
    return new Response(body, { status: 200, headers: { "content-type": "application/json", "x-auth": auth ?? "" } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const routes = {
  "/3/search/tv?first_air_date_year=&language=de-DE&query=Severance": "search_tv_severance",
  "/3/search/tv?language=de-DE&query=Severance": "search_tv_severance",
  "/3/tv/95396/season/1": "tv_95396_season_1",
  "/3/tv/95396/season/2": "tv_95396_season_2",
  "/3/tv/95396/episode_groups": "tv_95396_episode_groups",
  "/3/tv/episode_group/grp-dvd": "episode_group_grp-dvd",
  "/3/tv/95396": "tv_95396",
  "/3/movie/603?append_to_response=external_ids": "movie_603",
  "/3/find/371980?external_source=tvdb_id&language=de-DE": "find_tvdb_371980",
  "/3/search/movie?include_adult=false&language=de-DE&query=Dune": "search_movie_dune",
  "/3/search/movie?include_adult=false&language=de-DE&query=Das": "search_movie_das_boot",
};

function provider(extra: Partial<ConstructorParameters<typeof TmdbProvider>[0]> = {}) {
  const r = recorded(routes);
  const tmdb = new TmdbProvider({
    apiKey: "k",
    language: "de-DE",
    fetch: r.fetchImpl,
    baseUrl: "https://api.test/3",
    rateLimit: 1000,
    ...extra,
  });
  return { tmdb, calls: r.calls };
}

describe("TMDB-Provider", () => {
  it("sucht Serien und bildet Kandidaten", async () => {
    const { tmdb } = provider();
    const [first] = await tmdb.searchSeries("Severance");
    expect(first).toEqual({
      provider: "tmdb",
      id: "95396",
      kind: "series",
      title: "Severance",
      originalTitle: undefined,
      year: 2022,
      countries: ["US"],
      poster: "https://image.tmdb.org/t/p/w185/pPHpeI2X1qEd1CS1SeyrdhZ4qnT.jpg",
      episodeCount: undefined,
      rating: 8.4,
      votes: 2551,
    });
  });

  it("Details mit IMDb-ID und Bewertung, für {imdb} und {rating}", async () => {
    const { tmdb } = provider();
    expect(await tmdb.details("movie", "603")).toMatchObject({
      id: "603",
      title: "Matrix",
      rating: 8.219,
      ids: { tmdb: "603", imdb: "tt0133093" },
    });
  });

  it("sucht Filme, mit Jahr und ohne", async () => {
    const { tmdb, calls } = provider();
    const results = await tmdb.searchMovie("Dune Part Two", { year: 2024 });
    expect(results.map((r) => r.id)).toEqual(["693134", "438631"]);
    expect(calls[0]).toContain("year=2024");
  });

  it("lädt Episoden aller Staffeln mit absoluter Nummer", async () => {
    const { tmdb } = provider();
    const eps = await tmdb.episodes("95396");
    expect(eps).toHaveLength(6);
    expect(eps.find((e) => e.season === 2 && e.episode === 1)).toEqual({
      season: 2,
      episode: 1,
      title: "Hallo, Frau Cobel",
      airDate: "2025-01-16",
      absolute: 4,
      id: "11",
    });
  });

  it("nur eine Staffel: ein Request, absolute Nummern zählen trotzdem durch", async () => {
    const { tmdb, calls } = provider();
    const eps = await tmdb.episodes("95396", { season: 2 });
    expect(eps.map((e) => e.season)).toEqual([2, 2, 2]);
    expect(calls.filter((c) => c.includes("/season/"))).toEqual([expect.stringContaining("/season/2")]);
    // Season 1 has 9 episodes (show details): season 2 starts at 10.
    expect(eps.find((e) => e.episode === 1)!.absolute).toBe(10);
  });

  it("unübersetzte Episodentitel kommen aus der Originalsprache, dann aus Englisch", async () => {
    const r = recorded({
      "/3/tv/95396/season/2?language=de-DE": "tv_95396_season_2_untranslated",
      "/3/tv/95396/season/2?language=en-US": "tv_95396_season_2_en_us",
      "/3/tv/95396/season/2?language=en&": "tv_95396_season_2_en",
      ...routes,
    });
    const tmdb = new TmdbProvider({ apiKey: "k", language: "de-DE", fetch: r.fetchImpl, baseUrl: "https://api.test/3", rateLimit: 1000 });
    const eps = await tmdb.episodes("95396", { season: 2 });
    expect(eps.map((e) => e.title)).toEqual(["Hallo, Frau Cobel", "Goodbye, Mrs. Selvig", "Who Is Alive?"]);
    // Only the season with gaps is fetched again
    expect(r.calls.filter((c) => c.includes("/season/")).map((c) => new URL(`http://x${c}`).searchParams.get("language"))).toEqual([
      "de-DE",
      "en",
      "en-US",
    ]);
  });

  it("Platzhalter-Titel werden erkannt", () => {
    for (const t of ["Episode 5", "Folge 12", "Épisode 3", "Episodio 7", "第5話", "12", "", undefined])
      expect(isPlaceholderTitle(t)).toBe(true);
    for (const t of ["Hallo, Frau Cobel", "Episode IV", "The 5th Episode", "Folge dem Licht"]) expect(isPlaceholderTitle(t)).toBe(false);
  });

  it("DVD-Reihenfolge über Episode Groups", async () => {
    const { tmdb } = provider();
    const eps = await tmdb.episodes("95396", { order: "dvd" });
    expect(eps.map((e) => `${e.season}x${e.episode} ${e.title}`)).toEqual([
      "1x1 Halb-Lokal",
      "1x2 Gute Neuigkeiten über die Hölle",
      "2x1 Hallo, Frau Cobel",
    ]);
  });

  it("ohne passende Episode Group: Ausstrahlungsreihenfolge", async () => {
    const { tmdb } = provider();
    expect(await tmdb.episodes("95396", { order: "absolute", season: 1 })).toHaveLength(3);
  });

  it("cached Antworten (keine zweite Anfrage)", async () => {
    const { tmdb, calls } = provider();
    await tmdb.searchSeries("Severance");
    await tmdb.searchSeries("Severance");
    expect(calls).toHaveLength(1);
  });

  it("Cache läuft nach TTL ab", async () => {
    let now = 0;
    const cache = new MemoryCache(() => now);
    await cache.set("tmdb", "k", 1, 10);
    expect(await cache.get("tmdb", "k")).toBe(1);
    now = 10_001;
    expect(await cache.get("tmdb", "k")).toBeUndefined();
  });

  it("v4-Token als Bearer, v3-Key als Query", async () => {
    const r = recorded(routes);
    let seen: Headers | undefined;
    const spy = (async (input: string | URL | Request, init?: RequestInit) => {
      seen = new Headers(init?.headers);
      return r.fetchImpl(input, init);
    }) as typeof fetch;
    await new TmdbProvider({ apiKey: "eyJtoken", fetch: spy, baseUrl: "https://api.test/3", language: "de-DE" }).searchSeries("Severance");
    expect(seen?.get("authorization")).toBe("Bearer eyJtoken");
    expect(r.calls[0]).not.toContain("api_key");

    const { tmdb, calls } = provider();
    await tmdb.searchSeries("Severance");
    expect(calls[0]).toContain("api_key=k");
  });

  it("wiederholt bei 429 und meldet 401 verständlich", async () => {
    let n = 0;
    const flaky = (async (input: string | URL | Request, init?: RequestInit) => {
      if (n++ === 0) return new Response("{}", { status: 429, headers: { "retry-after": "0" } });
      return recorded(routes).fetchImpl(input, init);
    }) as typeof fetch;
    const tmdb = new TmdbProvider({ apiKey: "k", fetch: flaky, baseUrl: "https://api.test/3", language: "de-DE" });
    expect(await tmdb.searchSeries("Severance")).toHaveLength(1);

    const bad = new TmdbProvider({ apiKey: "k", fetch: recorded({ "/3/": "401" }).fetchImpl, baseUrl: "https://api.test/3" });
    await expect(bad.searchMovie("x")).rejects.toThrow(new ProviderError(msg("providers_tmdb_invalidKey"), 401));
  });

  it("Ende-zu-Ende: Parser + Matcher gegen aufgezeichnete Antworten", async () => {
    const { tmdb } = provider();
    const inputs = ["Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv", "Das.Boot.1981.Directors.Cut.German.DL.1080p.BluRay.mkv"].map(
      (key) => ({ key, parsed: parse(key) }),
    );
    const results = await matchAll(inputs, tmdb, { language: "de-DE" });
    const ep = results.get(inputs[0]!.key)!;
    expect(ep.best?.title).toBe("Severance");
    expect(ep.episodes[0]?.title).toBe("Hallo, Frau Cobel");
    expect(classify(ep.confidence)).toBe("auto");
    const movie = results.get(inputs[1]!.key)!;
    expect(movie.best).toMatchObject({ id: "387", year: 1981 });
    expect(classify(movie.confidence)).toBe("auto");
  });

  it("findet Serien über TMDB-, TVDB- und IMDb-IDs aus dem Ordnernamen", async () => {
    const { tmdb, calls } = provider();
    expect(await tmdb.findById("series", { tmdb: "95396" })).toMatchObject({ id: "95396", title: "Severance" });
    expect(await tmdb.findById("series", { tvdb: "371980" })).toMatchObject({ id: "95396" });
    expect(await tmdb.findById("series", { tmdb: "1", imdb: "tt0" })).toBeUndefined();
    expect(calls).toContain("/3/find/371980?external_source=tvdb_id&language=de-DE&api_key=k");
  });
});

describe("Titel in anderen Sprachen (TMDB)", () => {
  const show = (name: string, id = 71446) => ({ results: [{ id, name, original_name: "La casa de papel", first_air_date: "2017-05-02" }] });
  function tmdb(routes: Record<string, unknown>, language = "de-DE") {
    const f = fakeFetch(routes);
    const provider = new TmdbProvider({ apiKey: "k", language, fetch: f.fetchImpl, baseUrl: "https://api.test/3", rateLimit: 1000 });
    return { provider, calls: f.calls };
  }
  const titles = (c?: { title: string; aliases?: string[] }) => [c?.title, ...(c?.aliases ?? [])];

  it("der englische Name im Dateinamen führt zum deutschen Eintrag", async () => {
    const { provider, calls } = tmdb({
      "GET /3/search/tv?language=de-DE*": show("Haus des Geldes"),
      "GET /3/search/tv?language=en-US*": show("Money Heist"),
      "GET /3/tv/71446/season/1*": { episodes: [{ season_number: 1, episode_number: 1, name: "Der Plan" }] },
      "GET /3/tv/71446?*": { id: 71446, name: "Haus des Geldes", seasons: [{ season_number: 1, episode_count: 1 }] },
    });
    const result = (await matchAll([{ key: "a", parsed: parse("Money.Heist.S01E01.1080p.mkv") }], provider)).get("a")!;
    expect(result.best).toMatchObject({ id: "71446", title: "Haus des Geldes" });
    expect(classify(result.confidence)).toBe("auto");
    expect(calls.filter((c) => c.url.includes("/search/"))).toHaveLength(2);
    expect(calls.some((c) => c.url.includes("alternative_titles"))).toBe(false);
  });

  it("hilft Englisch nicht, zählen die anderen Titel des ersten Treffers", async () => {
    const { provider, calls } = tmdb({
      "GET /3/search/tv?*": show("Frieren", 209867),
      "GET /3/tv/209867/alternative_titles*": { results: [{ title: "Sousou no Frieren" }] },
    });
    const [first] = await provider.searchSeries("Sousou no Frieren", { aliases: true });
    expect(titles(first)).toContain("Sousou no Frieren");
    expect(calls).toHaveLength(3);
  });

  it("passt der Titel gleich, bleibt es bei einer Anfrage; ebenso bei der Suche im Dialog", async () => {
    const routes = { "GET /3/search/tv?*": show("Haus des Geldes") };
    const matched = tmdb(routes);
    await matched.provider.searchSeries("Haus des Geldes", { aliases: true });
    expect(matched.calls).toHaveLength(1);
    const dialog = tmdb(routes);
    await dialog.provider.searchSeries("Money Heist");
    expect(dialog.calls).toHaveLength(1);
  });

  it("ein Eintrag ohne andere Titel (404) bricht die Suche nicht ab", async () => {
    const { provider } = tmdb({ "GET /3/search/tv?*": show("Haus des Geldes") }, "en-US");
    expect(await provider.searchSeries("Money Heist", { aliases: true })).toHaveLength(1);
  });

  it("bleibt nur ein Platzhalter, hat die Folge keinen Titel; eine Zahl als Titel bleibt", async () => {
    const { provider } = tmdb({
      "GET /3/tv/1/season/1*": {
        episodes: [
          { season_number: 1, episode_number: 5, name: "Episode 5" },
          { season_number: 1, episode_number: 6, name: "6" },
          { season_number: 1, episode_number: 7, name: "1969" },
        ],
      },
      "GET /3/tv/1?*": { id: 1, name: "X", seasons: [{ season_number: 1, episode_count: 7 }] },
    });
    expect((await provider.episodes("1")).map((e) => e.title)).toEqual([undefined, undefined, "1969"]);
  });
});

describe("TMDB: Filmreihe, Genres, Regie, Freigabe, Sender", () => {
  const routes = {
    "GET /3/movie/603?*": {
      id: 603,
      title: "Matrix",
      genres: [
        { id: 28, name: "Action" },
        { id: 878, name: "Science Fiction" },
      ],
      belongs_to_collection: { id: 2344, name: "Matrix Filmreihe" },
      credits: {
        cast: [{ name: "Keanu Reeves" }],
        crew: [
          { job: "Producer", name: "Joel Silver" },
          { job: "Director", name: "Lana Wachowski" },
          { job: "Director", name: "Lilly Wachowski" },
        ],
      },
      release_dates: {
        results: [
          { iso_3166_1: "US", release_dates: [{ certification: "R" }] },
          { iso_3166_1: "DE", release_dates: [{ certification: "" }, { certification: "16" }] },
        ],
      },
    },
    "GET /3/movie/387?*": { id: 387, title: "Das Boot", belongs_to_collection: null, genres: [] },
    "GET /3/tv/70523?*": {
      id: 70523,
      name: "Dark",
      genres: [{ name: "Krimi" }],
      networks: [{ name: "Netflix" }],
      content_ratings: { results: [{ iso_3166_1: "DE", rating: "16" }] },
    },
  };
  const source = (language = "de-DE") => {
    const { fetchImpl, calls } = fakeFetch(routes);
    const cache = new MemoryCache();
    return {
      tmdb: new TmdbProvider({ apiKey: "k", language, fetch: fetchImpl, baseUrl: "https://api.test/3", rateLimit: 1000, cache }),
      calls,
      cache,
    };
  };

  it("Film und Serie, in einer Anfrage und in der eingestellten Sprache", async () => {
    const { tmdb, calls } = source();
    expect((await tmdb.details("movie", "603", { full: true })).details).toEqual({
      collection: "Matrix Filmreihe",
      collectionId: "2344",
      genres: ["Action", "Science Fiction"],
      directors: ["Lana Wachowski", "Lilly Wachowski"],
      certification: "16",
    });
    expect((await tmdb.details("series", "70523", { full: true })).details).toEqual({
      genres: ["Krimi"],
      network: "Netflix",
      certification: "16",
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toContain("language=de-DE");
    await tmdb.details("movie", "603", { full: true });
    expect(calls).toHaveLength(2);
  });

  it("ohne Reihe und Freigabe bleibt es leer; ungefragt kommt nichts mit", async () => {
    const { tmdb } = source("en-US");
    const { details } = await tmdb.details("movie", "387", { full: true });
    expect(details).toMatchObject({ collection: undefined, genres: [], certification: undefined });
    expect((await tmdb.details("movie", "603")).details).toBeUndefined();
  });

  it("„en“ ohne Land meint die Freigabe der USA", async () => {
    expect((await source("en").tmdb.details("movie", "603", { full: true })).details!.certification).toBe("R");
  });

  it("legt die Besetzung nicht im Zwischenspeicher ab", async () => {
    const { tmdb, cache } = source();
    let stored = "";
    const set = cache.set.bind(cache);
    cache.set = async (...args) => {
      stored += JSON.stringify(args);
      return set(...args);
    };
    await tmdb.details("movie", "603", { full: true });
    expect(stored).toContain("Lana Wachowski");
    expect(stored).not.toMatch(/Keanu Reeves|Joel Silver/);
  });
});

describe("Filmreihen", () => {
  // https://developer.themoviedb.org/reference/collection-details
  const answers: Record<string, unknown> = {
    "/3/movie/603": { id: 603, title: "Matrix", belongs_to_collection: { id: 2344, name: "Matrix Filmreihe", poster_path: null } },
    "/3/collection/2344": {
      id: 2344,
      name: "Matrix Filmreihe",
      poster_path: "/reihe.jpg",
      parts: [
        { id: 603, title: "Matrix", release_date: "1999-03-31", poster_path: "/1.jpg" },
        { id: 9, title: "Angekündigt", release_date: "" },
      ],
    },
  };
  const tmdb = new TmdbProvider({
    apiKey: "k",
    language: "de-DE",
    baseUrl: "https://api.test/3",
    fetch: (async (input: string) => Response.json(answers[new URL(input).pathname] ?? {})) as unknown as typeof fetch,
  });

  it("nennt zum Film die ID seiner Reihe und zur Reihe alle Filme, auch angekündigte ohne Datum", async () => {
    const found = await tmdb.details("movie", "603", { full: true });
    expect(found.details?.collectionId).toBe("2344");
    const image = "https://image.tmdb.org/t/p/w185";
    expect(await tmdb.collection("2344")).toEqual({
      id: "2344",
      name: "Matrix Filmreihe",
      poster: `${image}/reihe.jpg`,
      parts: [
        { id: "603", title: "Matrix", year: 1999, releaseDate: "1999-03-31", poster: `${image}/1.jpg` },
        { id: "9", title: "Angekündigt", year: undefined, releaseDate: undefined, poster: undefined },
      ],
    });
  });

  it("gibt es auch, wenn Serien aus einer anderen Quelle kommen", async () => {
    const routed = new RoutedProvider(tmdb, new TvmazeProvider());
    expect((await routed.collection?.("2344"))?.name).toBe("Matrix Filmreihe");
    expect(new RoutedProvider(new TvmazeProvider(), tmdb).collection).toBeUndefined();
  });
});

describe("TMDB: Folgenbild und Inhalt", () => {
  it("kommen aus der Staffelliste, ohne Anfrage je Folge", async () => {
    const { fetchImpl, calls } = fakeFetch({
      "GET /3/tv/1?*": { id: 1, name: "Dark", seasons: [{ season_number: 1, episode_count: 2 }] },
      "GET /3/tv/1/season/1*": {
        episodes: [
          { season_number: 1, episode_number: 1, name: "Geheimnisse", overview: "Ein Junge fehlt.", still_path: "/s.jpg" },
          { season_number: 1, episode_number: 2, name: "Lügen", overview: "", still_path: null },
        ],
      },
    });
    const provider = new TmdbProvider({ apiKey: "k", language: "de-DE", fetch: fetchImpl, rateLimit: 1000 });
    expect((await provider.episodes("1")).map((e) => [e.overview, e.still])).toEqual([
      ["Ein Junge fehlt.", "https://image.tmdb.org/t/p/w300/s.jpg"],
      [undefined, undefined],
    ]);
    expect(calls).toHaveLength(2);
  });
});

describe("TMDB: Staffelposter", () => {
  it("kommen aus der Antwort zur Serie, ohne weitere Anfrage; eine Staffel ohne Poster fehlt", async () => {
    const { fetchImpl, calls } = fakeFetch({
      "GET /3/tv/1?*": {
        id: 1,
        name: "Dark",
        seasons: [
          { season_number: 0, episode_count: 1, poster_path: null },
          { season_number: 1, episode_count: 1, poster_path: "/s1.jpg" },
        ],
      },
      "GET /3/tv/1/season/*": { episodes: [] },
    });
    const provider = new TmdbProvider({ apiKey: "k", language: "de-DE", fetch: fetchImpl, rateLimit: 1000, cache: new MemoryCache() });
    await provider.episodes("1");
    const asked = calls.length;
    const routed = new RoutedProvider(new TvmazeProvider(), provider);
    expect(await routed.seasonPosters("1")).toEqual({ 1: { poster: "https://image.tmdb.org/t/p/w185/s1.jpg", episodes: 1 } });
    expect(calls).toHaveLength(asked);
    expect(await new RoutedProvider(provider, new TvmazeProvider()).seasonPosters("1")).toEqual({});
  });
});

describe("TMDB: Trailer", () => {
  const video = (key: string, iso_639_1: string, extra: object = {}) => ({ site: "YouTube", type: "Trailer", key, iso_639_1, ...extra });
  const source = (results: object[]) => {
    const cache = new MemoryCache();
    let stored = "";
    const set = cache.set.bind(cache);
    cache.set = async (...args) => {
      stored += JSON.stringify(args);
      return set(...args);
    };
    const { fetchImpl, calls } = fakeFetch({ "GET /3/movie/603?*": { id: 603, title: "Matrix", videos: { results } } });
    const provider = new TmdbProvider({ apiKey: "k", language: "de-DE", fetch: fetchImpl, baseUrl: "https://api.test/3", cache });
    const trailer = async () => (await provider.details("movie", "603", { full: true })).details!.trailerUrl;
    return { trailer, calls, stored: () => stored };
  };

  it("fragt auch nach Videos in anderen Sprachen und hält nur den gewählten im Zwischenspeicher", async () => {
    const { trailer, calls, stored } = source([
      video("englisch001", "en", { official: true }),
      video("deutsch0001", "de", { type: "Teaser" }),
      video("clip0000001", "de", { type: "Clip", official: true }),
      { site: "Vimeo", type: "Trailer", key: "vimeo000001", iso_639_1: "de", official: true },
    ]);
    expect(await trailer()).toBe("https://www.youtube.com/watch?v=deutsch0001");
    const languages = new URL(calls[0]!.url, "https://api.test").searchParams.get("include_video_language")!.split(",");
    expect(languages.slice(0, 3)).toEqual(["de", "en", "null"]);
    expect(languages).toContain("ja");
    expect(stored()).not.toMatch(/englisch001|clip0000001|vimeo000001/);
  });

  it("ohne deutschen der englische, ein kaputter Schlüssel gar keiner", async () => {
    expect(await source([video("franzos0001", "fr", { official: true }), video("englisch001", "en")]).trailer()).toBe(
      "https://www.youtube.com/watch?v=englisch001",
    );
    expect(await source([video('x"><script>', "de")]).trailer()).toBeUndefined();
  });
});
