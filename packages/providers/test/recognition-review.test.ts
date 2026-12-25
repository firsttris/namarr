import { createServer } from "node:http";
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { ProviderHttp } from "../src/http.ts";
import { AnidbProvider, MemoryCache, TmdbProvider } from "../src/index.ts";
import { fakeFetch, status } from "./fake-fetch.ts";

describe("Quellen", () => {
  it("der API-Schlüssel steht nicht im Fehler einer abgelehnten Verbindung", async () => {
    const p = new TmdbProvider({ apiKey: "SECRETKEY", baseUrl: "http://127.0.0.1:9/3" });
    const e = (await p.searchMovie("Dune").catch((x) => x)) as Error;
    expect(e).toBeInstanceOf(Error);
    expect(JSON.stringify({ ...e, message: e.message, stack: e.stack }) + inspect(e)).not.toContain("SECRETKEY");
  });
  it("scheitert nur die Suche nach weiteren Namen, bleibt das Ergebnis der ersten", async () => {
    const f = fakeFetch({
      "GET /3/search/tv?language=de-DE*": { results: [{ id: 1, name: "Haus des Geldes", first_air_date: "2017-05-02" }] },
      "GET /3/search/tv?language=en-US*": status(500),
      "GET /3/tv/1/alternative_titles*": status(403),
    });
    const p = new TmdbProvider({ apiKey: "k", language: "de-DE", fetch: f.fetchImpl, baseUrl: "https://a.test/3" });
    expect(await p.searchSeries("Money Heist", { aliases: true })).toMatchObject([{ id: "1" }]);
  });
  it("AniDB: nach abgelehnter Titelliste fragt nicht jede Serie des Jobs neu", async () => {
    const f = fakeFetch({ "GET /t.gz": status(403) });
    const p = new AnidbProvider({
      client: "n",
      clientVersion: 1,
      fetch: f.fetchImpl,
      cache: new MemoryCache(),
      titlesUrl: "https://a.test/t.gz",
      minTime: 0,
    });
    for (const q of ["Frieren", "Naruto", "Bleach", "Kanon"]) await p.searchSeries(q).catch(() => {});
    expect(f.calls.length).toBe(1);
  });
  it("AniDB: war das Netz weg, klappt ein neuer Versuch nach einer Minute", async () => {
    let now = 0;
    let down = true;
    const fetchImpl = (async () => {
      if (down) throw Object.assign(new Error("weg"), { code: "ECONNRESET" });
      return new Response("<animetitles/>");
    }) as unknown as typeof fetch;
    const p = new AnidbProvider({
      client: "n",
      clientVersion: 1,
      fetch: fetchImpl,
      cache: new MemoryCache(() => now),
      titlesUrl: "https://a.test/t.gz",
      minTime: 0,
    });
    await expect(p.searchSeries("x")).rejects.toThrow("ECONNRESET");
    down = false;
    now = 61_000;
    expect(await p.searchSeries("x")).toEqual([]);
  });
  it("AniDB: auch die Wiederholung nach 429 hält die Pause ein", async () => {
    const at: number[] = [];
    const fetchImpl = (async () => {
      at.push(performance.now());
      return new Response("", { status: 429, headers: { "retry-after": "0" } });
    }) as unknown as typeof fetch;
    const p = new AnidbProvider({ client: "n", clientVersion: 1, fetch: fetchImpl, titlesUrl: "https://a.test/t.gz", minTime: 201 });
    await p.searchSeries("x").catch(() => {});
    expect(at.slice(1).every((t, i) => t - at[i]! >= 190)).toBe(true);
  });
  it("Fehler vergiften den Speicher nicht; 4xx nur einmal; Sprachen getrennt; hängender Rumpf", async () => {
    const cache = new MemoryCache();
    let n = 0;
    const seen: string[] = [];
    const fetchImpl = (async (u: string) => {
      seen.push(new URL(u).searchParams.get("language") ?? "");
      return ++n === 1 ? new Response("{}", { status: 403 }) : Response.json({ results: [] });
    }) as unknown as typeof fetch;
    const p = new TmdbProvider({ apiKey: "k", fetch: fetchImpl, cache });
    const both = await Promise.allSettled([p.searchMovie("a", { language: "de" }), p.searchMovie("a", { language: "de" })]);
    expect(both.map((b) => b.status)).toEqual(["rejected", "rejected"]);
    expect(n).toBe(1);
    await Promise.all([
      p.searchMovie("a", { language: "de" }),
      p.searchMovie("a", { language: "de" }),
      p.searchMovie("a", { language: "fr" }),
    ]);
    expect(seen).toEqual(["de", "de", "fr"]);
    const srv = createServer((_q, r) => {
      r.writeHead(200);
      r.write("x");
    }).listen(0);
    const http = new ProviderHttp("tmdb", { minTime: 0, timeoutMs: 200 });
    await expect(http.request(`http://127.0.0.1:${(srv.address() as { port: number }).port}/`)).rejects.toThrow();
    srv.closeAllConnections?.();
    srv.close();
  });
});
