import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Db, getSettings, openDatabase, replaceImdbRatings, setSettings, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { ProviderError, TmdbProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isLibraryRequest, newApiToken } from "~/server/auth.server";
import { readEnv } from "~/server/env.server";
import { OmdbRatings } from "~/server/omdb.server";

let rt: { db: Db; env: ReturnType<typeof readEnv>; provider: () => TmdbProvider; omdb: OmdbRatings };
vi.mock("~/server/runtime.server", () => ({ runtime: () => rt }));

const { Route } = await import("~/routes/api/library.lookup.$kind.$imdbId");
const { startInstance } = await import("~/start");
type Handler = (input: { request: Request; params: { kind: string; imdbId: string } }) => Promise<Response>;
const get = (Route as unknown as { options: { server: { handlers: { GET: Handler } } } }).options.server.handlers.GET;

/** What the faked services were asked, and how they answer. */
let asked: string[];
let down: Set<"find" | "details" | "omdb">;
let token: string;
let trailerKey: string;

const movie = {
  id: 603,
  title: "Matrix",
  release_date: "1999-03-31",
  poster_path: "/p.jpg",
  backdrop_path: "/b.jpg",
  overview: "Ein Hacker.",
  runtime: 136,
  genres: [{ name: "Action" }],
  vote_average: 8.2,
  vote_count: 26000,
};

const tmdbFetch = (async (input: string | URL | Request) => {
  const url = new URL(String(input));
  const path = url.pathname.replace("/3", "");
  asked.push(`tmdb ${path} ${url.searchParams.get("language")}`);
  if (down.has(path.startsWith("/find") ? "find" : "details")) return new Response("", { status: 400 });
  if (path.startsWith("/find")) {
    const known = path.endsWith("tt0133093");
    const show = path.endsWith("tt0903747");
    return Response.json({ movie_results: known ? [movie] : [], tv_results: show ? [{ id: 1396, name: "Breaking Bad" }] : [] });
  }
  if (path === "/tv/1396") {
    const external_ids = { imdb_id: "tt0903747", tvdb_id: 81189 };
    const show = { id: 1396, name: "Breaking Bad", first_air_date: "2008-01-20", episode_run_time: [47], genres: [] };
    return Response.json({ ...show, external_ids });
  }
  return Response.json({ ...movie, videos: { results: [{ site: "YouTube", type: "Trailer", key: trailerKey }] } });
}) as typeof fetch;

const omdbFetch = async (input: string) => {
  asked.push(`omdb ${new URL(input).searchParams.get("i")}`);
  if (down.has("omdb")) return new Response("", { status: 500 });
  return Response.json({
    Response: "True",
    imdbID: new URL(input).searchParams.get("i"),
    imdbRating: "8.7",
    imdbVotes: "2,100,000",
    Metascore: "73",
    Ratings: [{ Source: "Rotten Tomatoes", Value: "83%" }],
  });
};

beforeEach(() => {
  const db = openDatabase(":memory:");
  setSettings(db, { tmdbApiKey: "key", omdbApiKey: "omdb", critics: { enabled: true }, language: "de-DE" });
  const provider = new TmdbProvider({ apiKey: "key", language: "de-DE", fetch: tmdbFetch });
  rt = { db, env: readEnv({}), provider: () => provider, omdb: new OmdbRatings({ db, log: console, fetch: omdbFetch }) };
  token = newApiToken(db, "tv", "library").token;
  asked = [];
  down = new Set();
  trailerKey = "abcdefghijk";
});
afterEach(() => vi.useRealTimers());

const call = (imdbId = "tt0133093", kind = "movie", headers: Record<string, string> = {}) =>
  get({
    request: new Request(`http://nas/api/library/lookup/${kind}/${imdbId}`, {
      headers: { authorization: `Bearer ${token}`, ...headers },
    }),
    params: { kind, imdbId },
  });
const body = async (imdbId?: string, kind?: string) => (await call(imdbId, kind)).json();

describe("Bibliotheks-API: Angaben zu Titeln, die nicht in der Bibliothek sind", () => {
  it("liefert Beschreibung, Bilder, Trailer und Bewertungen von TMDB und OMDb", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      titleId: null,
      kind: "movie",
      title: "Matrix",
      year: 1999,
      overview: "Ein Hacker.",
      genres: ["Action"],
      runtime: 136,
      poster: "https://image.tmdb.org/t/p/w185/p.jpg",
      backdrop: "https://image.tmdb.org/t/p/w1280/b.jpg",
      trailer: "https://www.youtube.com/watch?v=abcdefghijk",
      ratings: { imdb: { value: 8.7, votes: 2100000 }, rottenTomatoes: 83, metacritic: 73, tmdb: { value: 8.2, votes: 26000 } },
      theme: false,
    });
    expect([...asked].sort()).toEqual(["omdb tt0133093", "tmdb /find/tt0133093 de-DE", "tmdb /movie/603 de-DE"]);
  });

  it("liefert auch Serien", async () => {
    expect(await body("tt0903747", "series")).toMatchObject({ kind: "series", title: "Breaking Bad", year: 2008, runtime: 47 });
  });

  it("baut den Trailer nur aus einer gültigen Video-ID", async () => {
    trailerKey = "x&evil=1";
    expect((await body()).trailer).toBeNull();
  });

  it("nimmt IMDb aus dem Datensatz, wenn er ihn hat, und fragt OMDb nicht, wenn es aus ist", async () => {
    setSettings(rt.db, { imdb: { enabled: true }, critics: { enabled: false } });
    replaceImdbRatings(rt.db, [{ imdbId: "tt0133093", rating: 8.6, votes: 5 }]);
    expect((await body()).ratings).toMatchObject({ imdb: { value: 8.6, votes: 5 }, rottenTomatoes: null, metacritic: null });
    expect(asked.filter((a) => a.startsWith("omdb"))).toEqual([]);
  });

  it("fragt beim zweiten Öffnen und bei gleichzeitigen Anfragen keinen Dienst noch einmal", async () => {
    await Promise.all([body(), body(), body()]);
    await body();
    expect(asked).toHaveLength(3);
  });

  it("beantwortet ein ETag, das noch gilt, mit 304", async () => {
    const etag = (await call()).headers.get("etag")!;
    expect((await call("tt0133093", "movie", { "if-none-match": etag })).status).toBe(304);
  });

  it("liefert ohne OMDb den Rest und fragt nicht lange danach erneut", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    down.add("omdb");
    expect((await body()).ratings).toMatchObject({ imdb: null, rottenTomatoes: null, tmdb: { value: 8.2 } });
    down.clear();
    // OMDb leaves a title it failed on alone for a day
    vi.advanceTimersByTime(25 * 3600_000);
    expect((await body()).ratings.rottenTomatoes).toBe(83);
  });

  it("liefert ohne die Details von TMDB, was die Suche wusste, und fragt später erneut", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    down.add("details");
    expect(await body()).toMatchObject({ title: "Matrix", year: 1999, overview: null, genres: [], trailer: null });
    down.clear();
    vi.advanceTimersByTime(6 * 60_000);
    expect((await body()).overview).toBe("Ein Hacker.");
  });

  it("merkt sich nicht, dass TMDB nicht geantwortet hat", async () => {
    down.add("find");
    const res = await call();
    expect([res.status, (await res.json()).error]).toEqual([502, "unavailable"]);
    down.clear();
    expect((await call()).status).toBe(200);
  });

  it("antwortet 404 für eine unbekannte ID", async () => {
    const res = await call("tt9999999");
    expect([res.status, await res.json()]).toEqual([404, { error: "not-found" }]);
  });

  it.each(["tt123456", "tt12345678901", "TT0133093", "nm0133093", "tt0133093x", "../x"])("weist %s ab, ohne zu fragen", async (id) => {
    expect((await call(id)).status).toBe(400);
    expect(asked).toEqual([]);
  });

  it("kennt nur Filme und Serien", async () => {
    expect((await call("tt0133093", "music")).status).toBe(400);
  });

  it("meldet den Ausfall auch, wenn der Fehler aus dem anderen Bundle kommt", async () => {
    // server.ts makes the runtime, so its providers throw its own copy of ProviderError
    vi.resetModules();
    const other = await import("@namarr/providers");
    expect(other.ProviderError).not.toBe(ProviderError);
    const provider = new other.TmdbProvider({ apiKey: "key", fetch: tmdbFetch });
    rt.provider = () => provider;
    down.add("find");
    const res = await call();
    expect([res.status, await res.json()]).toEqual([502, { error: "unavailable" }]);
  });

  it("meldet eine Antwort von TMDB, die kein JSON ist, als Ausfall", async () => {
    const provider = new TmdbProvider({ apiKey: "key", fetch: (async () => new Response("<html>")) as unknown as typeof fetch });
    rt.provider = () => provider;
    const res = await call();
    expect([res.status, await res.json()]).toEqual([502, { error: "unavailable" }]);
  });

  it.each([
    ["movie", "nm0133093"],
    ["movie", "TT0133093"],
    ["music", "tt0133093"],
  ])("lässt das Token der Bibliothek bis zur Antwort 400 durch: %s/%s", async (kind, id) => {
    type Gate = (input: { request: Request; next: () => Promise<Response> }) => Promise<Response>;
    const options = await startInstance.getOptions();
    const gate = (options.requestMiddleware!.at(-1) as unknown as { options: { server: Gate } }).options.server;
    const request = new Request(`http://nas/api/library/lookup/${kind}/${id}`, { headers: { authorization: `Bearer ${token}` } });
    const res = await gate({ request, next: () => call(id, kind) });
    expect([res.status, await res.text()]).toEqual([400, '{"error":"bad-request"}']);
  });

  it("sagt ohne TMDB-Schlüssel, dass nichts eingerichtet ist", async () => {
    setSettings(rt.db, { tmdbApiKey: undefined });
    expect(getSettings(rt.db).tmdbApiKey).toBeUndefined();
    const res = await call();
    expect([res.status, await res.json()]).toEqual([503, { error: "not-set-up" }]);
  });

  it("verlangt die Anmeldung und steht dem Token der Bibliothek offen", async () => {
    token = "wrong";
    expect((await call()).status).toBe(401);
    expect(asked).toEqual([]);
    expect(isLibraryRequest("GET", "/api/library/lookup/series/tt0903747")).toBe(true);
    expect(isLibraryRequest("POST", "/api/library/lookup/series/tt0903747")).toBe(false);
  });
});

describe("Bibliotheks-API: Nachschlagen eines Titels, der doch in der Bibliothek ist", () => {
  const stored = (imdbId: string | undefined, externalId = "1") => {
    const title = upsertLibraryTitle(rt.db, {
      provider: "tmdb",
      externalId,
      imdbId,
      kind: "movie",
      title: "Gespeichert",
      rootFolder: "/m",
    });
    upsertLibraryFile(rt.db, { titleId: title.id, path: "/m/Film.mkv", size: 1 });
    return title.id;
  };

  it("nimmt das Gespeicherte und fragt niemanden, auch ohne TMDB-Schlüssel", async () => {
    const id = stored("tt0133093");
    setSettings(rt.db, { tmdbApiKey: undefined });
    expect(await body()).toMatchObject({ titleId: id, title: "Gespeichert", theme: false });
    expect(asked).toEqual([]);
  });

  it("sagt, ob der Titel in der Bibliothek ein Titellied hat", async () => {
    const root = await mkdtemp(join(tmpdir(), "namarr-lookup-"));
    try {
      await mkdir(join(root, "Film (1999)"));
      await writeFile(join(root, "Film (1999)/Film.mkv"), "x");
      await writeFile(join(root, "Film (1999)/theme.mp3"), "x");
      setSettings(rt.db, { folders: [{ path: root, name: "Filme", kind: "movies" }] });
      const title = upsertLibraryTitle(rt.db, { provider: "tmdb", externalId: "603", kind: "movie", title: "Matrix", rootFolder: root });
      upsertLibraryFile(rt.db, { titleId: title.id, path: join(root, "Film (1999)/Film.mkv"), size: 1 });
      expect(await body()).toMatchObject({ titleId: title.id, theme: true });
    } finally {
      await rm(root, { recursive: true });
    }
  });

  it("findet eine Serie von TheTVDB ohne IMDb- und TMDB-Nummer über die TVDB-Nummer", async () => {
    const { id } = upsertLibraryTitle(rt.db, {
      provider: "tvdb",
      externalId: "81189",
      tvdbId: "81189",
      kind: "series",
      title: "Gespeichert",
      rootFolder: "/s",
    });
    upsertLibraryFile(rt.db, { titleId: id, path: "/s/S01E01.mkv", size: 1, season: 1, episode: 1 });
    expect(await body("tt0903747", "series")).toMatchObject({ titleId: id, title: "Gespeichert" });
  });

  it("findet ihn auch über die TMDB-Nummer, wenn die IMDb-ID fehlt", async () => {
    const id = stored(undefined, "603");
    expect(await body()).toMatchObject({ titleId: id, title: "Gespeichert" });
    expect(asked).toEqual(["tmdb /find/tt0133093 de-DE"]);
  });
});
