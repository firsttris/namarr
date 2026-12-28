import { describe, expect, it } from "vitest";
import { TmdbProvider, TvdbProvider, TvmazeProvider } from "../src/index.ts";

const answers = (routes: Record<string, unknown>) =>
  (async (url: string | URL | Request) => {
    const found = Object.entries(routes).find(([part]) => String(url).includes(part));
    return new Response(JSON.stringify(found?.[1] ?? {}), { status: found ? 200 : 404 });
  }) as typeof fetch;

describe("Laufzeit der Folgen", () => {
  // `runtime` in minutes per episode; null or 0 where the source does not know it
  it("TMDB", async () => {
    const fetch = answers({
      "/tv/1/season/1": {
        episodes: [
          { season_number: 1, episode_number: 1, runtime: 57 },
          { season_number: 1, episode_number: 2, runtime: null },
        ],
      },
      "/tv/1?": { id: 1, seasons: [{ season_number: 1, episode_count: 2 }] },
    });
    const tmdb = new TmdbProvider({ apiKey: "k", fetch, rateLimit: 1000 });
    expect((await tmdb.episodes("1")).map((e) => e.runtime)).toEqual([57, undefined]);
  });

  it("TheTVDB", async () => {
    const fetch = answers({
      "/login": { data: { token: "t" } },
      "/series/1/episodes/default": {
        data: {
          episodes: [
            { seasonNumber: 1, number: 1, name: "A", runtime: 48 },
            { seasonNumber: 1, number: 2, name: "B", runtime: null },
          ],
        },
        links: { next: null },
      },
    });
    const tvdb = new TvdbProvider({ apiKey: "k", fetch, language: "en-US", rateLimit: 1000 });
    expect((await tvdb.episodes("1")).map((e) => e.runtime)).toEqual([48, undefined]);
  });

  it("TVmaze", async () => {
    const fetch = answers({
      "/shows/1/episodes": [
        { season: 1, number: 1, runtime: 30 },
        { season: 1, number: 2, runtime: null },
      ],
    });
    const tvmaze = new TvmazeProvider({ fetch: fetch });
    expect((await tvmaze.episodes("1")).map((e) => e.runtime)).toEqual([30, undefined]);
  });
});
