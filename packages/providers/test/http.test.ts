import { msg } from "@namarr/core/i18n";
import { describe, expect, it, vi } from "vitest";
import { MemoryCache } from "../src/cache.ts";
import { ProviderHttp, retryAfterMs } from "../src/http.ts";

describe("ProviderHttp", () => {
  it("merkt sich auch, dass etwas fehlt (404), nur kürzer", async () => {
    const cache = new MemoryCache();
    const set = vi.spyOn(cache, "set");
    const http = new ProviderHttp("tvdb", { cache, minTime: 0 });
    const load = vi.fn(async () => undefined);
    expect(await http.cached("/series/1/translations/deu", 7 * 24 * 3600, load)).toBeUndefined();
    expect(await http.cached("/series/1/translations/deu", 7 * 24 * 3600, load)).toBeUndefined();
    expect(load).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith("tvdb", "/series/1/translations/deu", expect.anything(), 3600);
    // Real values as before.
    const found = vi.fn(async () => ({ name: "Dark" }));
    expect(await http.cached("/series/2", 60, found)).toEqual({ name: "Dark" });
    expect(await http.cached("/series/2", 60, found)).toEqual({ name: "Dark" });
    expect(found).toHaveBeenCalledTimes(1);
  });
});

describe("Anfragen, die nicht gleich klappen", () => {
  /** Answers one after the other; an Error is a lost connection. */
  function http(answers: (Response | Error)[], options: Record<string, unknown> = {}) {
    const fetch = vi.fn(async () => {
      const next = answers.shift() ?? new Response("ok");
      if (next instanceof Error) throw next;
      return next;
    });
    return {
      fetch,
      http: new ProviderHttp("tmdb", { minTime: 0, retryDelayMs: 1, fetch: fetch as unknown as typeof globalThis.fetch, ...options }),
    };
  }

  it("dieselbe Anfrage gleichzeitig geht einmal hinaus; ein Fehler wird nicht gemerkt", async () => {
    const { http: h } = http([]);
    const load = vi.fn(async () => "x");
    expect(await Promise.all([1, 2, 3].map(() => h.cached("k", 60, load)))).toEqual(["x", "x", "x"]);
    expect(load).toHaveBeenCalledTimes(1);
    const failing = vi.fn(async () => Promise.reject(new Error("weg")));
    await expect(Promise.all([h.cached("f", 60, failing), h.cached("f", 60, failing)])).rejects.toThrow("weg");
    expect(await h.cached("f", 60, load)).toBe("x");
  });

  it("Serverfehler und abgerissene Verbindung werden wiederholt, höchstens zweimal", async () => {
    const flaky = http([new Response("", { status: 502 }), new Error("ECONNRESET")]);
    expect((await flaky.http.request("http://x/")).status).toBe(200);
    expect(flaky.fetch).toHaveBeenCalledTimes(3);

    const down = http([502, 502, 502, 502].map((status) => new Response("", { status })));
    expect((await down.http.request("http://x/")).status).toBe(502);
    expect(down.fetch).toHaveBeenCalledTimes(3);

    const gone = http([1, 2, 3].map(() => Object.assign(new Error("fetch http://x/?api_key=k"), { code: "ECONNRESET" })));
    await expect(gone.http.request("http://x/")).rejects.toThrow("ECONNRESET");
  });

  it("404 ist eine Antwort und wird nicht wiederholt", async () => {
    const { http: h, fetch } = http([new Response("", { status: 404 })]);
    expect((await h.request("http://x/")).status).toBe(404);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("eine Quelle, die schweigt, hält den Job nicht auf", async () => {
    const silent = vi.fn(
      (_: unknown, init?: RequestInit) =>
        new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason))),
    );
    const { http: h } = http([], { fetch: silent, timeoutMs: 20 });
    await expect(h.request("http://x/")).rejects.toThrow(msg("providers_timeout", { source: msg("providers_tmdb"), seconds: 0 }));
    expect(silent).toHaveBeenCalledTimes(1);
  });

  it("eine Antwort, die mittendrin abreißt, wird neu geholt", async () => {
    const broken = new Response(new ReadableStream({ start: (c) => c.error(new Error("ECONNRESET")) }));
    const { http: h } = http([broken, new Response("ganz")]);
    expect(await (await h.request("http://x/")).text()).toBe("ganz");
  });

  it("retry-after als Sekunden oder als Datum", () => {
    const now = Date.parse("Fri, 25 Dec 2026 12:00:00 GMT");
    expect(retryAfterMs("3", now)).toBe(3000);
    expect(retryAfterMs("0", now)).toBe(0);
    expect(retryAfterMs("Fri, 25 Dec 2026 12:00:05 GMT", now)).toBe(5000);
    expect(retryAfterMs("Fri, 25 Dec 2026 11:00:00 GMT", now)).toBe(0);
    expect(retryAfterMs("bald", now)).toBe(1000);
    expect(retryAfterMs(null, now)).toBe(1000);
  });
});
