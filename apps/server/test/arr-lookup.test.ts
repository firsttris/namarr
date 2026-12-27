import type { MediaCandidate, MetadataProvider } from "@namarr/core";
import { openDatabase, setSettings } from "@namarr/db";
import { describe, expect, it } from "vitest";
import { emptyWantedPage, lookupMovieByImdb, lookupMovies, lookupSeries } from "../src/server/arr-lookup.server.ts";
import {
  type AuthContext,
  authMethod,
  isAuthenticated,
  isLookupRequest,
  mayUseHook,
  mayUseLookup,
  newApiToken,
} from "../src/server/auth.server.ts";
import { readEnv } from "../src/server/env.server.ts";

function fakeProvider(): MetadataProvider {
  const seriesEn: MediaCandidate = {
    provider: "tmdb",
    id: "1930",
    kind: "series",
    title: "The Beverly Hillbillies",
    originalTitle: "The Beverly Hillbillies",
    year: 1962,
    poster: "https://image.tmdb.org/t/p/w185/hillbillies.jpg",
    ids: { tmdb: "1930", imdb: "tt0055662", tvdb: "70601" },
  };
  const seriesDe: MediaCandidate = { ...seriesEn, title: "Die Beverly Hillbillies" };

  const movieEn: MediaCandidate = {
    provider: "tmdb",
    id: "53565",
    kind: "movie",
    title: "Steamboat Willie",
    originalTitle: "Steamboat Willie",
    year: 1928,
    poster: "https://image.tmdb.org/t/p/w185/willie.jpg",
    ids: { tmdb: "53565", imdb: "tt0019422" },
  };
  const movieDe: MediaCandidate = { ...movieEn, title: "Dampfschiff Willie" };

  return {
    name: "tmdb",
    async searchSeries(query) {
      return query.toLowerCase().includes("beverly") ? [seriesEn] : [];
    },
    async searchMovie(query) {
      return query.toLowerCase().includes("steamboat") ? [movieEn] : [];
    },
    async details(kind, id, opts) {
      const isDe = opts?.language?.toLowerCase().startsWith("de");
      if (kind === "series" && id === "1930") return isDe ? seriesDe : seriesEn;
      if (kind === "movie" && id === "53565") return isDe ? movieDe : movieEn;
      throw new Error("not found");
    },
    async findById(kind, ids) {
      if (kind === "series" && ids.imdb === "tt0055662") return seriesEn;
      if (kind === "movie" && ids.imdb === "tt0019422") return movieEn;
      return undefined;
    },
    async episodes() {
      return [];
    },
  };
}

describe("Stufe 0: Quasarr / Arr-Lookups und Token-Scope", () => {
  it("erlaubt lookup-Tokens nur per X-Api-Key auf /api/v3-Routen und sperrt andere Endpunkte", () => {
    const db = openDatabase(":memory:");
    const ctx: AuthContext = { db, env: readEnv({}) };
    const lookupToken = newApiToken(db, "Quasarr", "lookup");
    const jobsToken = newApiToken(db, "qBittorrent", "jobs");

    const xApiKey = new Headers({ "x-api-key": lookupToken.token });
    expect(mayUseLookup(ctx, xApiKey)).toBe(true);
    expect(mayUseHook(ctx, xApiKey)).toBe(false);
    expect(isAuthenticated(ctx, xApiKey)).toBe(false);

    const bearerLookup = new Headers({ authorization: `Bearer ${lookupToken.token}` });
    expect(mayUseLookup(ctx, bearerLookup)).toBe(true);
    expect(isAuthenticated(ctx, bearerLookup)).toBe(false);
    expect(authMethod(ctx, bearerLookup, Date.now(), { jobs: true })).toBeUndefined();

    const xApiKeyJobs = new Headers({ "x-api-key": jobsToken.token });
    expect(mayUseLookup(ctx, xApiKeyJobs)).toBe(false);

    expect(isLookupRequest("GET", "/api/v3/series/lookup")).toBe(true);
    expect(isLookupRequest("GET", "/api/v3/movie/lookup/imdb")).toBe(true);
    expect(isLookupRequest("GET", "/api/v3/movie/lookup")).toBe(true);
    expect(isLookupRequest("GET", "/api/v3/wanted/missing")).toBe(true);
    expect(isLookupRequest("GET", "/api/v3/wanted/cutoff")).toBe(true);
    expect(isLookupRequest("POST", "/api/v3/series/lookup")).toBe(false);
    expect(isLookupRequest("GET", "/api/jobs")).toBe(false);
  });

  it("liefert Serien- und Film-Lookups mit numerischer tmdbId und lokalisierten alternateTitles", async () => {
    const db = openDatabase(":memory:");
    setSettings(db, { language: "de-DE" });
    const provider = fakeProvider();
    const rt = { db, provider: () => provider };

    // Quasarr Sonarr connection check: tt0055662 -> tmdbId 1930
    const series = await lookupSeries(rt, "imdb:tt0055662");
    expect(series).toHaveLength(1);
    expect(series[0]!.tmdbId).toBe(1930);
    expect(series[0]!.tvdbId).toBe(70601);
    expect(series[0]!.imdbId).toBe("tt0055662");
    expect(series[0]!.remotePoster).toContain("hillbillies.jpg");
    expect(series[0]!.alternateTitles).toEqual(
      expect.arrayContaining([
        { title: "The Beverly Hillbillies", languageCode: "en" },
        { title: "Die Beverly Hillbillies", languageCode: "de" },
      ]),
    );

    // Quasarr Radarr connection check: tt0019422 -> tmdbId 53565 (single object!)
    const movie = await lookupMovieByImdb(rt, "tt0019422");
    expect(movie).not.toBeNull();
    expect(movie!.tmdbId).toBe(53565);
    expect(movie!.imdbId).toBe("tt0019422");
    expect(movie!.alternateTitles).toEqual(
      expect.arrayContaining([
        { title: "Steamboat Willie", languageCode: "en" },
        { title: "Dampfschiff Willie", languageCode: "de" },
      ]),
    );

    // Free-text movie lookup returns an array
    const byText = await lookupMovies(rt, "Steamboat");
    expect(byText).toHaveLength(1);
    expect(byText[0]!.tmdbId).toBe(53565);

    // Empty wanted page
    const wanted = emptyWantedPage(new URL("http://localhost/api/v3/wanted/missing?page=2&pageSize=25"));
    expect(wanted).toMatchObject({ page: 2, pageSize: 25, totalRecords: 0, records: [] });
  });
});
