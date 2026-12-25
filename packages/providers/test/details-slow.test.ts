import { loadDetails, type MatchResult } from "@namarr/core";
import { describe, expect, it } from "vitest";
import { TmdbProvider, TvdbProvider } from "../src/index.ts";

const film = (provider: string, id: number): MatchResult => ({
  best: { provider, id: String(id), kind: "movie", title: `Film ${id}` },
  episodes: [],
  alternatives: [],
  confidence: 1,
  reasons: [],
});
const films = (provider: string, n: number) => Array.from({ length: n }, (_, i) => film(provider, i + 1));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const failed = (files: MatchResult[]) => files.filter((f) => f.detailsFailed).length;

/** Times are a tenth or less of the real ones: 5 s without an answer, a second per answer. */
describe("Details von einer langsamen Quelle", () => {
  it("jede Antwort zählt, nicht erst der fertige Titel (TheTVDB: vier Anfragen je Film)", async () => {
    let answers = 0;
    const fetchImpl = (async (input: string | URL | Request) => {
      await sleep(100);
      answers++;
      const url = String(input);
      if (url.includes("/login")) return Response.json({ data: { token: "T" } });
      if (url.includes("/lists/")) return Response.json({ data: [{ name: "Reihe" }] });
      if (url.includes("extended")) return Response.json({ data: { lists: [{ id: 1, name: "X Collection", isOfficial: true }] } });
      return Response.json({ data: { id: 1, name: "Film", year: "1999" } });
    }) as typeof fetch;
    const files = films("tvdb", 16);
    await loadDetails(files, new TvdbProvider({ apiKey: "k", language: "de-DE", fetch: fetchImpl }), { full: true, stalledMs: 500 });
    expect(answers).toBeGreaterThan(10);
    expect(failed(files)).toBe(0);
  }, 20_000);

  it("bittet die Quelle um eine Pause, geht es danach weiter; eine Stunde wartet niemand", async () => {
    const after = async (seconds: string) => {
      let n = 0;
      const fetchImpl = (async () =>
        n++ < 4
          ? new Response("", { status: 429, headers: { "retry-after": seconds } })
          : Response.json({ id: 1, title: "F" })) as unknown as typeof fetch;
      // Four have to wait while the others are answered at once
      const files = films("tmdb", 16);
      await loadDetails(files, new TmdbProvider({ apiKey: "k", fetch: fetchImpl }), { full: true, stalledMs: 300 });
      return failed(files);
    };
    expect(await after("1")).toBe(0);
    expect(await after("3600")).toBe(4);
  }, 20_000);

  it("eine Anfrage je Titel, zwei Dateien teilen sie", async () => {
    let n = 0;
    const fetchImpl = (async () => {
      n++;
      return Response.json({ id: 1, title: "F" });
    }) as unknown as typeof fetch;
    const files = Array.from({ length: 400 }, (_, i) => film("tmdb", i >> 1));
    await loadDetails(files, new TmdbProvider({ apiKey: "k", rateLimit: 1000, fetch: fetchImpl }), { full: true });
    expect(n).toBe(200);
    expect(files.every((f) => f.best!.details)).toBe(true);
  }, 20_000);
});
