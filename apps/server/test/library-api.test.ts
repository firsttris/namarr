import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  deleteApiToken,
  openDatabase,
  replaceImdbRatings,
  replaceIntroDbSegments,
  saveHeardSegments,
  saveOmdbRating,
  setFileMedia,
  setFilmInfo,
  setSeasonPosters,
  setSettings,
  setTitleIgnored,
  syncLibraryEpisodes,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  apiTokenOwner,
  authMethod,
  crossSiteRefusal,
  isLibraryRequest,
  mayUseLibrary,
  newApiToken,
  newSession,
  SESSION_COOKIE,
  signOut,
} from "~/server/auth.server";
import { readEnv } from "~/server/env.server";
import { listTitles, playLink, titleAnswer, titleDetail, titlesResponse } from "~/server/library-api.server";
import { OmdbRatings } from "~/server/omdb.server";
import { PlayLinks } from "~/server/play-links.server";

let dir = "";
let movies = "";

const setup = () => {
  const db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: movies, name: "movies", kind: "folder" }] });
  return { db, env: readEnv({ NAMARR_TOKEN: "from-env" }), links: new PlayLinks() };
};

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-api-")));
  movies = path.join(dir, "movies");
  await fs.mkdir(movies);
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const bearer = (token: string) => new Headers({ authorization: `Bearer ${token}` });

describe("Bibliotheks-API: wer darf", () => {
  it("nur ein Token für die Bibliothek oder für alles, und das nur auf den Routen der Mediathek", () => {
    const ctx = setup();
    const token = (scope: "all" | "jobs" | "lookup" | "library") => bearer(newApiToken(ctx.db, scope, scope).token);
    expect(mayUseLibrary(ctx, token("library"))).toBe(true);
    expect(mayUseLibrary(ctx, token("all"))).toBe(true);
    expect(mayUseLibrary(ctx, bearer("from-env"))).toBe(true);
    expect(mayUseLibrary(ctx, token("jobs"))).toBe(false);
    expect(mayUseLibrary(ctx, token("lookup"))).toBe(false);
    expect(mayUseLibrary(ctx, new Headers())).toBe(false);
    const library = token("library");
    expect(authMethod(ctx, library)).toBeUndefined();
    expect(authMethod(ctx, library, Date.now(), { jobs: true, lookup: true })).toBeUndefined();

    expect(isLibraryRequest("GET", "/api/library/titles")).toBe(true);
    expect(isLibraryRequest("GET", "/api/library/titles/12")).toBe(true);
    expect(isLibraryRequest("POST", "/api/library/files/3/play")).toBe(true);
    expect(isLibraryRequest("GET", "/api/library/progress")).toBe(true);
    expect(isLibraryRequest("PUT", "/api/library/files/3/progress")).toBe(true);
    expect(isLibraryRequest("POST", "/api/library/files/3/subtitles")).toBe(true);
    for (const [method, pathname] of [
      ["POST", "/api/library/titles"],
      ["GET", "/api/library/files/3/play"],
      ["POST", "/api/library/progress"],
      ["GET", "/api/library/files/3/subtitles"],
      ["DELETE", "/api/library/files/3/progress"],
      ["GET", "/api/library/files/3/stream"],
      ["GET", "/api/library/albums/1/cover"],
      ["GET", "/api/library/titles/12/more"],
      ["POST", "/api/jobs"],
      ["POST", "/api/mcp"],
    ] as const)
      expect(isLibraryRequest(method, pathname), `${method} ${pathname}`).toBe(false);
  });

  it("ein POST mit dem Token ist keine fremde Seite, einer mit der Sitzung von woanders schon", () => {
    const request = new Request("http://nas:8420/api/library/files/1/play", {
      method: "POST",
      headers: { origin: "http://evil.example" },
    });
    expect(crossSiteRefusal(request, "library-token")).toBeUndefined();
    expect(crossSiteRefusal(request, "session")).toBeDefined();
  });
});

/** A film, a series with a double episode and a title that must not show. */
async function library() {
  const ctx = setup();
  const { db } = ctx;
  const film = upsertLibraryTitle(db, {
    provider: "tmdb",
    externalId: "603",
    kind: "movie",
    title: "The Matrix",
    year: 1999,
    poster: "https://image.tmdb.org/t/p/w185/p.jpg",
    tmdbId: "603",
    imdbId: "tt0133093",
    rootFolder: movies,
  });
  setFilmInfo(db, film, {
    genres: ["Action"],
    overview: "Neo.",
    backdrop: "https://image.tmdb.org/t/p/w1280/b.jpg",
    trailerUrl: "https://www.youtube.com/watch?v=vKQi3bBA1y8",
    tmdb: { rating: 8.2, votes: 27000 },
  });
  const video = path.join(movies, "The Matrix (1999).mkv");
  await fs.writeFile(video, "0123456789");
  const filmFile = upsertLibraryFile(db, { titleId: film.id, path: video, size: 10, quality: "1080p" });
  setFileMedia(
    db,
    filmFile,
    {
      size: 10,
      mtime: 1,
      videoCodec: "H.265",
      width: 1920,
      height: 800,
      hdr: "HDR10",
      duration: 8160,
      audio: [{ codec: "eac3", channels: 6, language: "de", title: "Deutsch" }],
      subtitles: [{ codec: "subrip", language: "en", forced: false }],
    },
    ["de"],
  );

  const series = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "series", title: "Dark", rootFolder: movies });
  syncLibraryEpisodes(db, series.id, [
    { season: 1, episode: 1, title: "Eins", airDate: "2017-12-01", runtime: 50, overview: "O1", still: "https://x/1.jpg" },
    { season: 1, episode: 2, title: "Zwei", runtime: 52 },
    { season: 1, episode: 3, title: "Ohne Datei", runtime: 52 },
  ]);
  const double = upsertLibraryFile(db, {
    titleId: series.id,
    path: path.join(movies, "Dark S01E01E02.mkv"),
    size: 1,
    season: 1,
    episode: 1,
    episodeEnd: 2,
  });

  upsertLibraryTitle(db, { provider: "tmdb", externalId: "2", kind: "movie", title: "Ohne Datei", rootFolder: movies });
  const ignored = upsertLibraryTitle(db, { provider: "tmdb", externalId: "3", kind: "movie", title: "Ignoriert", rootFolder: movies });
  upsertLibraryFile(db, { titleId: ignored.id, path: path.join(movies, "x.mkv"), size: 1 });
  setTitleIgnored(db, ignored.id, true);
  return { ...ctx, film, series, filmFile, double, video, ignored };
}

describe("Bibliotheks-API: lesen", () => {
  it("die Liste nennt nur Titel mit Dateien, keine ignorierten", async () => {
    const { db, film, series } = await library();
    const list = listTitles(db);
    expect(list.map((t) => t.id).sort()).toEqual([film.id, series.id].sort());
    expect(list.find((t) => t.id === film.id)).toEqual({
      id: film.id,
      kind: "movie",
      title: "The Matrix",
      year: 1999,
      poster: "https://image.tmdb.org/t/p/w185/p.jpg",
      backdrop: "https://image.tmdb.org/t/p/w1280/b.jpg",
      genres: ["Action"],
      runtime: null,
      addedAt: film.addedAt!.toISOString(),
      fileCount: 1,
      imdbId: "tt0133093",
      rating: 8.2,
      quality: "1080p",
    });
    expect(list.find((t) => t.id === series.id)).toMatchObject({
      kind: "series",
      runtime: 52,
      fileCount: 1,
      episodes: 2,
      seasonCount: 1,
      genres: [],
      rating: null,
      quality: null,
    });
  });

  it("die Liste nennt die Wertung von IMDb, ohne sie die von TMDB", async () => {
    const { db, film } = await library();
    const rating = () => listTitles(db).find((t) => t.id === film.id)!.rating;
    replaceImdbRatings(db, [{ imdbId: "tt0133093", rating: 8.7, votes: 2_000_000 }]);
    // Turned off: what is stored of IMDb does not count
    expect(rating()).toBe(8.2);
    setSettings(db, { imdb: { enabled: true } });
    expect(rating()).toBe(8.7);
    replaceImdbRatings(db, []);
    expect(rating()).toBe(8.2);
  });

  it("die Liste nennt die höchste Auflösung der Dateien, ohne die der Extras", async () => {
    const { db, film, series } = await library();
    const quality = (id: number) => listTitles(db).find((t) => t.id === id)!.quality;
    const add = (titleId: number, name: string, quality: string) =>
      upsertLibraryFile(db, { titleId, path: path.join(movies, name), size: 1, quality });
    add(film.id, "The Matrix (1999)-trailer.mkv", "2160p");
    add(film.id, "The Matrix (1999) - 720p.mkv", "720p");
    expect(quality(film.id)).toBe("1080p");
    // What the video says wins over its name
    const small = add(film.id, "The Matrix (1999) - gross.mkv", "480p");
    setFileMedia(db, small, { size: 1, mtime: 1, resolution: "2160p", audio: [], subtitles: [] }, []);
    expect(quality(film.id)).toBe("2160p");
    add(series.id, "Dark S02E01.mkv", "480p");
    add(series.id, "Dark S02E02.mkv", "720p");
    expect(quality(series.id)).toBe("720p");
  });

  it("die Liste nennt auch eine Auflösung mit Halbbildern, die nur der Name kennt", async () => {
    const { db } = await library();
    for (const [i, quality] of ["576i", "480i"].entries()) {
      const film = upsertLibraryTitle(db, { provider: "tmdb", externalId: `9${i}`, kind: "movie", title: quality, rootFolder: movies });
      upsertLibraryFile(db, { titleId: film.id, path: path.join(movies, `${quality}.mkv`), size: 1, quality });
      expect(listTitles(db).find((t) => t.id === film.id)!.quality).toBe(quality);
    }
  });

  it("von 576i und 576p ist 576p die höhere, 576i höher als 480p", async () => {
    const { db, series } = await library();
    const quality = () => listTitles(db).find((t) => t.id === series.id)!.quality;
    for (const [i, [added, best]] of [
      ["480p", "480p"],
      ["576i", "576i"],
      ["576p", "576p"],
    ].entries()) {
      upsertLibraryFile(db, { titleId: series.id, path: path.join(movies, `Dark S02E0${i}.mkv`), size: 1, quality: added });
      expect(quality()).toBe(best);
    }
  });

  it("die Liste zählt die Staffeln mit Dateien, ohne die Specials", async () => {
    const { db, series } = await library();
    const count = () => listTitles(db).find((t) => t.id === series.id)!.seasonCount;
    const add = (season: number) =>
      upsertLibraryFile(db, { titleId: series.id, path: path.join(movies, `Dark S${season}.mkv`), size: 1, season, episode: 1 });
    add(0);
    expect(count()).toBe(1);
    add(3);
    expect(count()).toBe(2);
  });

  it("unverändert antwortet sie mit 304", async () => {
    const { db, series } = await library();
    const first = titlesResponse(db, new Headers());
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag")!;
    expect(((await first.json()) as { titles: unknown[] }).titles).toHaveLength(2);
    const again = titlesResponse(db, new Headers({ "if-none-match": etag }));
    expect([again.status, await again.text()]).toEqual([304, ""]);
    setTitleIgnored(db, series.id, true);
    expect(titlesResponse(db, new Headers({ "if-none-match": etag })).status).toBe(200);
  });

  it("eine neue Wertung, Auflösung oder Staffel ändert den ETag", async () => {
    const { db, film, series, filmFile, double } = await library();
    let etag = "";
    const changed = () => {
      const next = titlesResponse(db, new Headers({ "if-none-match": etag }));
      etag = next.headers.get("etag")!;
      return next.status === 200;
    };
    expect([changed(), changed()]).toEqual([true, false]);
    setSettings(db, { imdb: { enabled: true } });
    replaceImdbRatings(db, [{ imdbId: "tt0133093", rating: 8.7, votes: 10 }]);
    expect(changed()).toBe(true);
    setFileMedia(db, filmFile, { size: 10, mtime: 1, resolution: "2160p", audio: [], subtitles: [] }, []);
    expect(changed()).toBe(true);
    // As many episodes as before, in one season more
    upsertLibraryFile(db, { titleId: series.id, path: double.path, size: 1, season: 1, episode: 1, episodes: ["1x1", "2x1"] });
    expect(changed()).toBe(true);
  });

  it("ein Film mit dem, was über seine Datei gespeichert ist", async () => {
    const { db, film, filmFile, ignored } = await library();
    expect(titleDetail(db, film.id)).toMatchObject({
      overview: "Neo.",
      trailer: "https://www.youtube.com/watch?v=vKQi3bBA1y8",
      imdbId: "tt0133093",
      tmdbId: "603",
      files: [
        {
          id: filmFile.id,
          name: "The Matrix (1999).mkv",
          size: 10,
          quality: "1080p",
          edition: null,
          part: null,
          duration: 8160,
          video: { codec: "H.265", width: 1920, height: 800, hdr: "HDR10" },
          audio: [{ language: "de", codec: "eac3", channels: 6, title: "Deutsch" }],
          subtitles: [
            { language: "en", codec: "subrip", external: false },
            { language: "de", external: true },
          ],
        },
      ],
    });
    expect(titleDetail(db, ignored.id)).toBeUndefined();
    expect(titleDetail(db, 999)).toBeUndefined();
  });

  it("die Wertungen aus dem Gespeicherten, nur von eingeschalteten Quellen", async () => {
    const { db, film, series } = await library();
    replaceImdbRatings(db, [{ imdbId: "tt0133093", rating: 8.7, votes: 2_000_000 }]);
    saveOmdbRating(db, { imdbId: "tt0133093", tomatoes: 83, metascore: 73, fetchedAt: 1 });
    const tmdb = { value: 8.2, votes: 27000 };
    const none = { imdb: null, rottenTomatoes: null, metacritic: null, tmdb: null };
    expect(titleDetail(db, film.id)!.ratings).toEqual({ ...none, tmdb });
    setSettings(db, { imdb: { enabled: true }, critics: { enabled: true } });
    expect(titleDetail(db, film.id)!.ratings).toEqual({
      imdb: { value: 8.7, votes: 2_000_000 },
      rottenTomatoes: 83,
      metacritic: 73,
      tmdb,
    });
    expect(titleDetail(db, series.id)!.ratings).toEqual(none);
    setSettings(db, { critics: { enabled: false } });
    expect(titleDetail(db, film.id)!.ratings).toMatchObject({ rottenTomatoes: null, metacritic: null });
  });

  it("fragt OMDb beim ersten Öffnen eines Titels, danach nicht mehr, und wartet nicht auf eine Antwort, die ausbleibt", async () => {
    const { db, film } = await library();
    setSettings(db, { critics: { enabled: true }, omdbApiKey: "key" });
    let calls = 0;
    const service = (answer: () => Promise<Response>) =>
      new OmdbRatings({
        db,
        log: console,
        fetch: () => {
          calls++;
          return answer();
        },
      });
    const silent = service(() => new Promise(() => {}));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const waiting = titleAnswer({ db, omdb: silent }, film.id);
      await vi.advanceTimersByTimeAsync(3000);
      expect((await waiting)!.ratings).toMatchObject({ rottenTomatoes: null, metacritic: null });
    } finally {
      vi.useRealTimers();
    }
    const omdb = service(async () =>
      Response.json({ Response: "True", imdbID: "tt0133093", Metascore: "73", Ratings: [{ Source: "Rotten Tomatoes", Value: "83%" }] }),
    );
    for (let i = 0; i < 2; i++)
      expect((await titleAnswer({ db, omdb }, film.id))!.ratings).toMatchObject({ rottenTomatoes: 83, metacritic: 73 });
    expect(calls).toBe(2);
    expect(await titleAnswer({ db, omdb }, 999)).toBeUndefined();
  });

  it("eine Staffel mit ihrem eigenen Poster, sonst ohne eines", async () => {
    const { db, series } = await library();
    upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "1",
      kind: "series",
      title: "Dark",
      poster: "https://image.tmdb.org/t/p/w185/show.jpg",
      rootFolder: movies,
    });
    const posters = () => {
      const detail = titleDetail(db, series.id);
      if (detail?.kind !== "series") throw new Error("not a series");
      return detail.seasons.map((s) => s.poster);
    };
    // Never the poster of the series
    expect(posters()).toEqual([null]);
    setSeasonPosters(db, series.id, { 1: "https://image.tmdb.org/t/p/w185/s1.jpg" });
    expect(posters()).toEqual(["https://image.tmdb.org/t/p/w185/s1.jpg"]);
  });

  it("eine Serie nach Staffeln, nur Folgen mit Datei, eine Doppelfolge an beiden", async () => {
    const { db, series, double } = await library();
    const detail = titleDetail(db, series.id);
    if (detail?.kind !== "series") throw new Error("not a series");
    expect(detail.seasons).toHaveLength(1);
    expect(detail.seasons[0]!.episodes.map((e) => [e.episode, e.title, e.still, e.files.map((f) => f.id)])).toEqual([
      [1, "Eins", "https://x/1.jpg", [double.id]],
      [2, "Zwei", null, [double.id]],
    ]);
    // Never looked into: nothing is read for the request
    expect(detail.seasons[0]!.episodes[0]!.files[0]).toMatchObject({ duration: null, video: null, audio: [], subtitles: [] });
  });
});

describe("Bibliotheks-API: abspielen", () => {
  const ask = (ctx: Awaited<ReturnType<typeof library>>, url: string, init?: RequestInit) =>
    ctx.links.serve(new Request(`http://nas:8420${url}`, init), (id) => (id === ctx.filmFile.id ? ctx.filmFile : undefined), [movies]);

  it("ein Link mit Teilabrufen, dazu die Untertiteldateien daneben", async () => {
    const ctx = await library();
    for (const [name, text] of [
      ["The Matrix (1999).de.srt", "Hallo"],
      ["The Matrix (1999).en.forced.ass", "x"],
      ["The Matrix (1999).srt", "y"],
      // VobSub cannot be handed over by two links
      ["The Matrix (1999).fr.idx", "i"],
      ["The Matrix (1999).fr.sub", "s"],
      ["The Matrix (1999).nfo", "n"],
      ["Other.de.srt", "o"],
    ])
      await fs.writeFile(path.join(movies, name!), text!);
    const token = newApiToken(ctx.db, "tv", "library").token;
    const link = (await playLink(ctx, bearer(token), ctx.filmFile.id))!;
    const part = await ask(ctx, link.url, { headers: { range: "bytes=2-4" } });
    expect([part.status, await part.text()]).toEqual([206, "234"]);
    expect(link.subtitles.map((s) => [s.language, decodeURIComponent(s.url.split("/").at(-1)!)])).toEqual([
      ["de", "The Matrix (1999).de.srt"],
      ["en", "The Matrix (1999).en.forced.ass"],
      ["und", "The Matrix (1999).srt"],
    ]);
    expect(await (await ask(ctx, link.subtitles[0]!.url)).text()).toBe("Hallo");
  });

  it("ein Untertitel-Link endet, wenn das Video nicht mehr in der Bibliothek ist, und zeigt nie aus den Ordnern hinaus", async () => {
    const ctx = await library();
    await fs.writeFile(path.join(dir, "secret"), "secret");
    await fs.symlink(path.join(dir, "secret"), path.join(movies, "The Matrix (1999).it.srt"));
    await fs.writeFile(path.join(movies, "The Matrix (1999).de.srt"), "Hallo");
    const link = (await playLink(ctx, bearer("from-env"), ctx.filmFile.id))!;
    expect(link.subtitles.map((s) => s.language)).toEqual(["de"]);
    const moved = await ctx.links.serve(new Request(`http://nas:8420${link.subtitles[0]!.url}`), () => undefined, [movies]);
    expect(moved.status).toBe(404);
  });

  it("endet mit dem Token, das ihn gemacht hat, und mit der Sitzung", async () => {
    const ctx = await library();
    const made = newApiToken(ctx.db, "tv", "library");
    const other = newApiToken(ctx.db, "laptop", "all");
    const session = new Headers({ cookie: `${SESSION_COOKIE}=${newSession(ctx.db)}` });
    const [byToken, byOther, bySession] = [
      (await playLink(ctx, bearer(made.token), ctx.filmFile.id))!,
      (await playLink(ctx, bearer(other.token), ctx.filmFile.id))!,
      (await playLink(ctx, session, ctx.filmFile.id))!,
    ];
    // What removing a token in the settings does
    deleteApiToken(ctx.db, made.id);
    ctx.links.revokeSession(apiTokenOwner(made.id));
    expect((await ask(ctx, byToken.url)).status).toBe(404);
    expect((await ask(ctx, byOther.url)).status).toBe(200);
    signOut(ctx, session);
    expect((await ask(ctx, bySession.url)).status).toBe(404);
  });

  it("ein Token, das während des Machens entfernt wird, bekommt keinen Link", async () => {
    const ctx = await library();
    const made = newApiToken(ctx.db, "tv", "library");
    const pending = playLink(ctx, bearer(made.token), ctx.filmFile.id);
    ctx.links.revokeSession(apiTokenOwner(made.id));
    expect(await pending).toBeUndefined();
  });

  it("keine solche Datei, oder außerhalb der Ordner: kein Link", async () => {
    const ctx = await library();
    expect(await playLink(ctx, bearer("from-env"), 999)).toBeUndefined();
    setSettings(ctx.db, { folders: [] });
    expect(await playLink(ctx, bearer("from-env"), ctx.filmFile.id)).toBeUndefined();
  });
});

describe("Bibliotheks-API: Vorspann, Rückblick und Abspann", () => {
  const media = (duration: number, extra: object = {}) => ({ size: 1, mtime: 1000, duration, audio: [], subtitles: [], ...extra });
  const none = { intro: null, recap: null, credits: null, afterCredits: false };

  async function filled() {
    const ctx = setup();
    const { db } = ctx;
    const series = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "1",
      kind: "series",
      title: "Show",
      imdbId: "tt0000001",
      rootFolder: movies,
    });
    const add = (name: string, numbers: { season: number; episode: number; episodeEnd?: number }, info?: ReturnType<typeof media>) => {
      const file = upsertLibraryFile(db, { titleId: series.id, path: path.join(movies, name), size: 1, ...numbers });
      if (info) setFileMedia(db, file, info, []);
    };
    add("e1.mkv", { season: 1, episode: 1 }, media(3000));
    add("e2.mkv", { season: 1, episode: 2 }, media(2000, { mtime: 2000, segmentChapters: [{ kind: "intro", start: 10, end: 40 }] }));
    add("e3.mkv", { season: 1, episode: 3, episodeEnd: 4 }, media(3000, { segmentChapters: [{ kind: "intro", start: 10, end: 40 }] }));
    replaceIntroDbSegments(db, [
      { imdbId: "tt0000001", season: 1, episode: 1, segment: "intro", startMs: 176_300, endMs: 192_100 },
      { imdbId: "tt0000001", season: 1, episode: 1, segment: "outro", startMs: 2_900_000, endMs: 3_000_000 },
      { imdbId: "tt0000001", season: 1, episode: 3, segment: "intro", startMs: 10_000, endMs: 40_000 },
    ]);
    saveHeardSegments(db, { size: 1, mtime: 2000, intro: null, credits: { start: 1900, end: 2000, sure: true } });
    const segmentsOf = () => {
      const detail = titleDetail(db, series.id)!;
      if (detail.kind !== "series") throw new Error("series expected");
      return detail.seasons[0]!.episodes.map((e) => e.files[0]!.segments);
    };
    return { ...ctx, series, segmentsOf };
  }

  it("nennt sie bei jeder Datei einer Folge, mit Quelle und ob sie sicher sind", async () => {
    const { segmentsOf } = await filled();
    expect(segmentsOf()).toEqual([
      {
        intro: { start: 176.3, end: 192.1, source: "introdb", sure: true },
        recap: null,
        credits: { start: 2900, end: 3000, source: "introdb", sure: true },
        afterCredits: false,
      },
      {
        intro: { start: 10, end: 40, source: "chapters", sure: true },
        recap: null,
        credits: { start: 1900, end: 2000, source: "sound", sure: true },
        afterCredits: false,
      },
      // A file with several episodes has none
      none,
      none,
    ]);
  });

  it("behält Gehörtes, wenn ein Verschieben die Zeit der Datei um eine Millisekunde kürzt", async () => {
    const { db, segmentsOf } = await filled();
    // A copy to another file system sets the time cut to the millisecond, the key was rounded
    saveHeardSegments(db, { size: 1, mtime: 2001, intro: null, credits: { start: 1900, end: 2000, sure: true } });
    db.$client.exec("DELETE FROM heard_segments WHERE mtime = 2000");
    expect(segmentsOf()[1]!.credits).toMatchObject({ source: "sound", start: 1900 });
  });

  it("nimmt IntroDB nicht, wenn die Folgen anders gezählt sind", async () => {
    const { db, segmentsOf } = await filled();
    upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "series", title: "Show", order: "dvd", rootFolder: movies });
    expect(segmentsOf()[0]).toEqual(none);
  });

  it("nimmt IntroDB nicht, wo jede Staffel ein eigener Eintrag ist", async () => {
    const { db, segmentsOf } = await filled();
    upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "1",
      kind: "series",
      title: "Show",
      seasonsAsEntries: true,
      rootFolder: movies,
    });
    expect(segmentsOf()[0]).toEqual(none);
  });

  it("nennt sie auch bei einem Film, aber nicht bei dessen Trailer oder Teilen", async () => {
    const { db } = setup();
    const film = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "9",
      kind: "movie",
      title: "Film",
      imdbId: "tt0000009",
      rootFolder: movies,
    });
    for (const [name, part] of [
      ["Film.mkv", undefined],
      ["Film-trailer.mkv", undefined],
      ["Film part1.mkv", 1],
    ] as const) {
      const file = upsertLibraryFile(db, { titleId: film.id, path: path.join(movies, name), size: 1, part });
      setFileMedia(db, file, media(7200), []);
    }
    replaceIntroDbSegments(db, [{ imdbId: "tt0000009", season: -1, episode: -1, segment: "outro", startMs: 7_000_000, endMs: 7_200_000 }]);
    const detail = titleDetail(db, film.id)!;
    if (detail.kind !== "movie") throw new Error("movie expected");
    const credits = Object.fromEntries(detail.files.map((f) => [f.name, f.segments.credits?.start ?? null]));
    expect(credits).toEqual({ "Film.mkv": 7000, "Film-trailer.mkv": null, "Film part1.mkv": null });
  });
});
