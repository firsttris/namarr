import { describe, expect, it } from "vitest";
import { type CoverArtOptions, CoverArtProvider } from "../src/coverart.ts";

// Hand-made: the addresses and redirects as the Cover Art Archive documents them, nothing was recorded from it
const ID = "76df3287-6cda-33eb-8e9a-044b5e15ffdd";
const START = `https://coverartarchive.org/release/${ID}/front-1200`;
const ARCHIVE = `https://archive.org/download/mbid-${ID}/front.jpg`;
const STORE = `https://ia800505.us.archive.org/1/items/mbid-${ID}/front.jpg`;

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

const to = (location: string, status = 307) => new Response(null, { status, headers: { location } });

/** `routes`: what each address answers; a list answers in turn. */
function client(routes: Record<string, Response | (() => Response) | Response[]>, options: CoverArtOptions = {}) {
  const calls: { url: string; agent: string | null; redirect?: string }[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, agent: new Headers(init?.headers).get("user-agent"), redirect: init?.redirect });
    const hit = routes[url];
    if (!hit) return new Response("not found", { status: 404 });
    if (Array.isArray(hit)) return hit.shift()!;
    return typeof hit === "function" ? hit() : hit;
  }) as typeof fetch;
  return { provider: new CoverArtProvider({ fetch: fetchImpl, minTimeMs: 0, version: "1.2.3", ...options }), calls };
}

const chain = (image: Response | (() => Response)) => ({ [START]: to(ARCHIVE), [ARCHIVE]: to(STORE, 302), [STORE]: image });

describe("Cover Art Archive", () => {
  it("holt das Frontcover über die Weiterleitungen und sagt, wer fragt", async () => {
    const { provider, calls } = client(chain(new Response(JPEG, { headers: { "content-type": "image/jpeg" } })));
    expect(await provider.front(ID)).toEqual({ bytes: JPEG, type: "image/jpeg" });
    expect(calls.map((c) => c.url)).toEqual([START, ARCHIVE, STORE]);
    for (const call of calls) {
      expect(call.agent).toBe("namarr/1.2.3 ( https://github.com/firsttris/namarr )");
      expect(call.redirect).toBe("manual");
    }
  });

  it("erkennt ein PNG an seinem Inhalt, nicht an dem, was der Server sagt", async () => {
    const { provider } = client(chain(new Response(PNG, { headers: { "content-type": "image/jpeg" } })));
    expect(await provider.front(ID)).toEqual({ bytes: PNG, type: "image/png" });
  });

  it("antwortet leer, wenn die Veröffentlichung kein Cover hat", async () => {
    const { provider } = client({});
    expect(await provider.front(ID)).toBeUndefined();
  });

  it("fragt nicht mit etwas, das keine Release-ID ist", async () => {
    const { provider, calls } = client({});
    await expect(provider.front("../../x")).rejects.toMatchObject({ code: "id" });
    expect(calls).toEqual([]);
  });

  it.each([
    "https://evil.test/front.jpg",
    "https://archive.org.evil.test/front.jpg",
    "https://notarchive.org/front.jpg",
    "http://evil.test/front.jpg",
    "http://archive.org:8080/front.jpg",
    "http://user@archive.org/front.jpg",
    "ftp://archive.org/front.jpg",
    "https://user:pw@archive.org/front.jpg",
    "https://archive.org:8443/front.jpg",
    "https://127.0.0.1/front.jpg",
  ])("folgt keiner Weiterleitung nach %s", async (location) => {
    const { provider, calls } = client({ [START]: to(location) });
    await expect(provider.front(ID)).rejects.toMatchObject({ code: "redirect" });
    expect(calls).toHaveLength(1);
  });

  it("fragt nach einer Weiterleitung zu http beim selben Ort über TLS", async () => {
    const { provider, calls } = client({ [START]: to(ARCHIVE.replace("https:", "http:")), [ARCHIVE]: new Response(JPEG) });
    expect(await provider.front(ID)).toMatchObject({ type: "image/jpeg" });
    expect(calls.map((c) => c.url)).toEqual([START, ARCHIVE]);
  });

  it("gibt bei Weiterleitungen im Kreis auf", async () => {
    const { provider, calls } = client({ [START]: () => to(START) });
    await expect(provider.front(ID)).rejects.toMatchObject({ code: "redirect" });
    expect(calls.length).toBeLessThanOrEqual(6);
  });

  it("nimmt nichts, was größer als die Grenze ist, ob angekündigt oder nicht", async () => {
    const announced = client(chain(new Response(JPEG, { headers: { "content-length": "999999" } })), { maxBytes: 100 });
    await expect(announced.provider.front(ID)).rejects.toMatchObject({ code: "too-large" });
    let cancelled = false;
    const endless = new ReadableStream({
      pull: (controller) => controller.enqueue(new Uint8Array(64).fill(0xff)),
      cancel: () => {
        cancelled = true;
      },
    });
    const silent = client(chain(new Response(endless)), { maxBytes: 1000 });
    await expect(silent.provider.front(ID)).rejects.toMatchObject({ code: "too-large" });
    expect(cancelled).toBe(true);
  });

  it.each([
    ["eine Fehlerseite", new TextEncoder().encode("<html>Error</html>")],
    ["ein leerer Körper", new Uint8Array()],
    ["ein abgeschnittenes JPEG", JPEG.subarray(0, 6)],
    ["ein abgeschnittenes PNG", PNG.subarray(0, 12)],
    ["ein GIF", new TextEncoder().encode("GIF89a......")],
  ])("nimmt %s nicht als Bild", async (_, body) => {
    const { provider } = client(chain(new Response(body, { headers: { "content-type": "image/jpeg" } })));
    await expect(provider.front(ID)).rejects.toMatchObject({ code: "not-an-image" });
  });

  it("wartet nach 503 einmal und fragt erneut, dann gibt es auf", async () => {
    const busy = () => new Response("busy", { status: 503, headers: { "retry-after": "0" } });
    const once = client({ [START]: [busy(), to(STORE)], [STORE]: new Response(JPEG) });
    expect(await once.provider.front(ID)).toMatchObject({ type: "image/jpeg" });
    const always = client({ [START]: busy });
    await expect(always.provider.front(ID)).rejects.toMatchObject({ code: "http", status: 503 });
    expect(always.calls).toHaveLength(2);
  });

  it("meldet Zeitüberschreitung und Netzfehler, ohne den Fehlertext durchzureichen", async () => {
    const hangs = new CoverArtProvider({
      minTimeMs: 0,
      timeoutMs: 20,
      fetch: ((_: unknown, init?: RequestInit) =>
        new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)))) as typeof fetch,
    });
    await expect(hangs.front(ID)).rejects.toMatchObject({ code: "timeout" });
    const gone = new CoverArtProvider({
      minTimeMs: 0,
      fetch: (() => Promise.reject(Object.assign(new Error("secret"), { code: "ECONNRESET" }))) as unknown as typeof fetch,
    });
    await expect(gone.front(ID)).rejects.toMatchObject({ code: "unreachable", message: expect.not.stringContaining("secret") });
  });
});
