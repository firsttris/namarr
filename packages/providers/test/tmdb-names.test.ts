import { classify, matchAll, parse } from "@namarr/core";
import { describe, expect, it } from "vitest";
import { TmdbProvider } from "../src/index.ts";

type Row = { id: number; en: string; original?: string; de?: string; year: number; votes: number; alt?: string[] };
/** Answers like TMDB: the year filters, titles come in the language asked for, alternative titles separately. */
const tmdb = (language: string, kind: "movie" | "tv", rows: Row[]) => {
  const asked: string[] = [];
  const answer = (async (input: string) => {
    const url = new URL(input);
    const p = url.pathname.replace("/3", "");
    const de = (url.searchParams.get("language") ?? "en").startsWith("de");
    asked.push(`${p}?${url.searchParams.get("language")}`);
    const row = (r: Row) => {
      const title = de ? (r.de ?? r.en) : r.en;
      const common = { id: r.id, vote_count: r.votes };
      return kind === "movie"
        ? { ...common, title, original_title: r.original ?? r.en, release_date: `${r.year}-05-01` }
        : { ...common, name: title, original_name: r.original ?? r.en, first_air_date: `${r.year}-05-01`, origin_country: [] };
    };
    if (p === `/search/${kind}`) {
      const year = url.searchParams.get("year") ?? url.searchParams.get("first_air_date_year");
      return Response.json({ results: rows.filter((r) => !year || r.year === Number(year)).map(row) });
    }
    const r = rows.find((r) => p.startsWith(`/${kind}/${r.id}`));
    if (!r) return Response.json({ results: [], titles: [], movie_results: [], tv_results: [] });
    if (p.endsWith("/alternative_titles")) {
      const titles = [r.de, ...(r.alt ?? [])].filter(Boolean).map((title) => ({ title }));
      return Response.json({ titles, results: titles });
    }
    if (p.includes("/season/"))
      return Response.json({ episodes: [1, 2, 3].map((n) => ({ season_number: 1, episode_number: n, name: `T${n}` })) });
    return Response.json({ ...row(r), seasons: [{ season_number: 1, episode_count: 3 }] });
  }) as unknown as typeof fetch;
  const provider = new TmdbProvider({ apiKey: "k", language, fetch: answer, baseUrl: "https://example.test/3", rateLimit: 10_000 });
  return Object.assign(provider, { asked });
};
const match = async (name: string, provider: TmdbProvider, language: string) =>
  (await matchAll([{ key: "a", parsed: parse(name) }], provider, { language })).get("a")!;

const decision = (m: Awaited<ReturnType<typeof match>>) => [m.best?.id, classify(m.confidence)];

describe("Namen bei TMDB", () => {
  it("ein fast gleich heißender Film läuft nicht, wenn ein anderer auf Deutsch genau so heißt", async () => {
    const provider = tmdb("en-US", "movie", [
      { id: 2, en: "Der Verdachte", year: 2010, votes: 300 },
      { id: 1, en: "Suspicion", de: "Der Verdacht", year: 2010, votes: 500 },
    ]);
    const m = await match("Der.Verdacht.2010.German.1080p.WEB.x264-GRP.mkv", provider, "en-US");
    expect(decision(m)).toEqual(["1", "suggest"]);
  });

  it("eine fast gleich heißende Serie auch nicht", async () => {
    const provider = tmdb("en-US", "tv", [
      { id: 2, en: "Der Verdachte", year: 2012, votes: 300 },
      { id: 1, en: "Suspicion", de: "Der Verdacht", year: 2010, votes: 500 },
    ]);
    const m = await match("Der.Verdacht.S01E01.German.1080p.WEB.x264-GRP.mkv", provider, "en-US");
    expect(decision(m)).toEqual(["1", "suggest"]);
  });

  it("dasselbe gilt für die Namen auf Englisch, wenn Deutsch eingestellt ist", async () => {
    const provider = tmdb("de-DE", "movie", [
      { id: 2, en: "Suspicions", year: 2010, votes: 300 },
      { id: 1, en: "Suspicion", original: "Mistanke", de: "Verdacht", year: 2010, votes: 500 },
    ]);
    const m = await match("Suspicion.2010.1080p.WEB.x264-GRP.mkv", provider, "de-DE");
    expect(decision(m)).toEqual(["1", "suggest"]);
  });

  it("heißt einer genau so, kostet das keine weitere Anfrage", async () => {
    const provider = tmdb("en-US", "movie", [{ id: 1, en: "Heat", year: 1995, votes: 7000 }]);
    expect(decision(await match("Heat.1995.German.1080p.BluRay.x264-GRP.mkv", provider, "en-US"))).toEqual(["1", "auto"]);
    expect(provider.asked).toEqual(["/search/movie?en-US"]);
  });

  it("eine ID im Namen bleibt sicher, auch wenn der Film kaum Stimmen hat", async () => {
    const provider = tmdb("de-DE", "movie", [{ id: 123, en: "Neuigkeiten", year: 2024, votes: 0 }]);
    const m = await match("Neuigkeiten (2024) {tmdb-123}/Neuigkeiten (2024) {tmdb-123}.mkv", provider, "de-DE");
    expect(decision(m)).toEqual(["123", "auto"]);
  });

  it.each([
    ["tv", "Silo.2024.S01E01", 0],
    ["movie", "Silo.2024", 60],
  ] as const)("genau dieser Titel aus genau diesem Jahr läuft, auch wenn es einen bekannteren gibt (%s)", async (kind, name, votes) => {
    const provider = tmdb("de-DE", kind, [
      { id: 1, en: "Silo", year: 2023, votes: 3000 },
      { id: 2, en: "Silo", year: 2024, votes },
    ]);
    const m = await match(`${name}.German.1080p.WEB.x264-GRP.mkv`, provider, "de-DE");
    expect(decision(m)).toEqual(["2", "auto"]);
  });

  it("ein kaum bekannter Film wartet auch mit seinem Jahr im Namen", async () => {
    const provider = tmdb("de-DE", "movie", [
      { id: 1, en: "Silo", year: 2023, votes: 3000 },
      { id: 2, en: "Silo", year: 2024, votes: 4 },
    ]);
    expect(decision(await match("Silo.2024.German.1080p.WEB.x264-GRP.mkv", provider, "de-DE"))).toEqual(["2", "suggest"]);
  });
});
