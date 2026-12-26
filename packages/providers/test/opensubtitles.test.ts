import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { movieHash, OpenSubtitles, ranked, type Subtitle, type SubtitleTitle, subtitleBytes } from "../src/opensubtitles.ts";

// A real HTTP server that answers as documented; only the host is exchanged on the way to it.
const SRT = "1\n00:00:01,000 --> 00:00:02,000\nGrüße\n";
type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };
type Seen = { method: string; host: string; path: string; headers: Headers; body: string };
let server: ReturnType<typeof Bun.serve>;
let seen: Seen[];
let routes: Record<string, Reply | (() => Reply)>;
let client: OpenSubtitles;
const ACCESS = { apiKey: "geheimer-key", user: "ich", password: "geheimes-passwort" };
const later = "2030-01-02T03:04:05.000Z";

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const url = new URL(req.url);
      const at = url.pathname + url.search;
      seen.push({ method: req.method, host: req.headers.get("x-host")!, path: at, headers: req.headers, body: await req.text() });
      const hit = Object.entries(routes).find(([k]) => `${req.method} ${at}`.startsWith(k))?.[1];
      const reply = typeof hit === "function" ? hit() : hit;
      if (!reply) return new Response("not found", { status: 404 });
      const { body } = reply;
      return new Response(typeof body === "string" || body instanceof Uint8Array ? (body as BodyInit) : JSON.stringify(body), {
        status: reply.status ?? 200,
        headers: reply.headers,
      });
    },
  });
});
afterAll(() => server.stop(true));

const toServer = (async (input: string, init?: RequestInit) => {
  const url = new URL(String(input));
  const headers = new Headers(init?.headers);
  headers.set("x-host", url.host);
  return fetch(`http://127.0.0.1:${server.port}${url.pathname}${url.search}`, { ...init, headers });
}) as typeof fetch;

const link = "https://www.opensubtitles.com/download/abc/subfile/evil.exe";
beforeEach(() => {
  seen = [];
  routes = {
    "POST /api/v1/login": {
      body: { token: "tok", base_url: "vip-api.opensubtitles.com", user: { allowed_downloads: 20, level: "Sub leecher" }, status: 200 },
    },
    "POST /api/v1/download": { body: { link, file_name: "../../evil.exe", requests: 1, remaining: 19, reset_time_utc: later } },
    "GET /download/": { body: SRT },
  };
  client = new OpenSubtitles({ ...ACCESS, version: "1.2.3", fetch: toServer, minTime: 0 });
});

const entry = (file_id: number, attributes: object = {}) => ({
  id: String(file_id),
  type: "subtitle",
  attributes: {
    language: "de",
    download_count: 1,
    hearing_impaired: false,
    foreign_parts_only: false,
    machine_translated: false,
    ai_translated: false,
    from_trusted: false,
    moviehash_match: false,
    files: [{ file_id, file_name: "x.srt" }],
    ...attributes,
  },
});
const caught = async (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error("kein Fehler");
    },
    (e) => e as Error & { scope?: string; retryAt?: number; passing?: boolean },
  );

describe("Suche", () => {
  it("fragt nach dem Hash, mit Schlüssel und Kennung der App, und nimmt nur echte Hash-Treffer", async () => {
    routes["GET /api/v1/subtitles?"] = {
      body: { data: [entry(1, { moviehash_match: true }), entry(2), entry(3, { moviehash_match: true, language: "en" })] },
    };
    const found = await client.byHash("8e245d9679d31e12", ["en", "de"]);
    expect(found.map((s) => s.fileId)).toEqual([1, 3]);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.host).toBe("api.opensubtitles.com");
    expect(decodeURIComponent(seen[0]!.path)).toBe(
      "/api/v1/subtitles?languages=de,en&machine_translated=include&moviehash=8e245d9679d31e12",
    );
    expect(seen[0]!.headers.get("api-key")).toBe("geheimer-key");
    expect(seen[0]!.headers.get("user-agent")).toBe("namarr v1.2.3");
  });

  it.each([
    ["ein Film", [{ feature_type: "Movie", tmdb_id: 603, imdb_id: 133093 }], { kind: "movie", ids: { tmdb: "603", imdb: "tt0133093" } }],
    [
      "eine Folge",
      [{ feature_type: "Episode", parent_tmdb_id: 70523, tmdb_id: 1, season_number: 2, episode_number: 3 }],
      { kind: "series", ids: { tmdb: "70523" }, season: 2, episode: 3 },
    ],
    [
      "zwei verschiedene",
      [
        { feature_type: "Movie", tmdb_id: 603 },
        { feature_type: "Movie", tmdb_id: 604 },
      ],
      undefined,
    ],
    ["ohne Nummer", [{ feature_type: "Movie" }], undefined],
    ["niemand kennt sie", [], undefined],
  ])("sagt, was eine Datei ist, ohne Anmeldung: %s", async (_, features, expected) => {
    const data = [...features.map((f, i) => entry(i + 1, { moviehash_match: true, feature_details: f })), entry(9, { feature_details: { feature_type: "Movie", tmdb_id: 9 } })]; // biome-ignore format: short
    routes["GET /api/v1/subtitles?"] = { body: { data } };
    expect(await client.identify("8e245d9679d31e12")).toEqual(expected);
    expect(seen.map((s) => decodeURIComponent(s.path))).toEqual([
      "/api/v1/subtitles?machine_translated=include&moviehash=8e245d9679d31e12",
    ]);
  });

  it("fragt für einen Film nach seiner ID; was zu einem anderen gehört, zählt nicht", async () => {
    routes["GET /api/v1/subtitles?"] = {
      body: {
        data: [
          entry(1, { feature_details: { feature_type: "Movie", tmdb_id: 603, imdb_id: 133093 } }),
          entry(2, { feature_details: { feature_type: "Movie", tmdb_id: 604 } }),
        ],
      },
    };
    const found = await client.byId({ tmdb: "603", imdb: "tt0133093" }, "de");
    expect(found.map((s) => s.fileId)).toEqual([1]);
    expect(seen[0]!.path).toBe("/api/v1/subtitles?languages=de&machine_translated=include&tmdb_id=603&type=movie");
    await client.byId({ imdb: "tt0133093" }, "de");
    expect(seen[1]!.path).toBe("/api/v1/subtitles?imdb_id=133093&languages=de&machine_translated=include&type=movie");
  });

  it("fragt für eine Folge nach Serie, Staffel und Folge", async () => {
    const f = (episode_number: number, parent_tmdb_id = 95396) => ({
      feature_details: { feature_type: "Episode", season_number: 2, episode_number, parent_tmdb_id },
    });
    routes["GET /api/v1/subtitles?"] = { body: { data: [entry(1, f(1)), entry(2, f(2)), entry(3, f(1, 5))] } };
    const found = await client.byId({ tmdb: "95396", season: 2, episode: 1 }, "de");
    expect(found.map((s) => s.fileId)).toEqual([1]);
    expect(seen[0]!.path).toBe(
      "/api/v1/subtitles?episode_number=1&languages=de&machine_translated=include&parent_tmdb_id=95396&season_number=2&type=episode",
    );
  });

  it("ohne ID wird nicht gesucht, und eine Antwort ohne Liste ist kein Absturz", async () => {
    expect(await client.byId({}, "de")).toEqual([]);
    expect(seen).toHaveLength(0);
    routes["GET /api/v1/subtitles?"] = { body: { data: [null, { attributes: null }, entry(1, { files: [{ file_id: "1; rm" }] })] } };
    expect(await client.byId({ tmdb: "1" }, "de")).toEqual([]);
    routes["GET /api/v1/subtitles?"] = { body: "<html>" };
    expect((await caught(client.byId({ tmdb: "1" }, "de"))).scope).toBe("service");
  });
});

describe("Auswahl", () => {
  const sub = (fileId: number, s: Partial<Subtitle> = {}): Subtitle => ({
    fileId,
    language: "de",
    hash: false,
    machine: false,
    hearingImpaired: false,
    trusted: false,
    downloads: 0,
    ...s,
  });
  const pick = (...all: Subtitle[]) => ranked(all, "de")[0]?.fileId;
  it("Hash vor Mensch vor Maschine, ohne Hinweise für Gehörlose, sonst das meistgeladene", () => {
    expect(pick(sub(1, { downloads: 9999 }), sub(2, { hash: true, hearingImpaired: true }))).toBe(2);
    expect(pick(sub(1, { machine: true, downloads: 9999 }), sub(2, { hearingImpaired: true }))).toBe(2);
    expect(pick(sub(1, { hearingImpaired: true, downloads: 9999 }), sub(2))).toBe(2);
    expect(pick(sub(1, { downloads: 5 }), sub(2, { downloads: 6 }), sub(3, { language: "en", downloads: 7 }))).toBe(2);
    expect(pick(sub(1, { downloads: 5 }), sub(2, { trusted: true }))).toBe(2);
    expect(pick(sub(1, { machine: true, hearingImpaired: true }))).toBe(1);
    expect(pick()).toBeUndefined();
  });

  it("erzwungene und auf mehrere Dateien verteilte kommen nicht infrage", async () => {
    routes["GET /api/v1/subtitles?"] = {
      body: { data: [entry(1, { foreign_parts_only: true }), entry(2, { files: [{ file_id: 2 }, { file_id: 3 }] })] },
    };
    expect(await client.byId({ tmdb: "1" }, "de")).toEqual([]);
  });
});

describe("ein anderer Titel", () => {
  const found = (feature_details: object) => {
    routes["GET /api/v1/subtitles?"] = { body: { data: [entry(7, { moviehash_match: true, feature_details })] } };
  };
  const EPISODE = { feature_type: "Episode", tmdb_id: 387, parent_tmdb_id: 999, season_number: 1, episode_number: 2 };

  it("mit derselben Nummer wird nicht genommen: TMDB zählt Filme und Serien getrennt", async () => {
    found(EPISODE);
    expect(await client.byId({ tmdb: "387" }, "de")).toEqual([]);
    found({ feature_type: "Movie", tmdb_id: 5, parent_tmdb_id: 387 });
    expect(await client.byId({ tmdb: "387", season: 1, episode: 2 }, "de")).toEqual([]);
  });

  it("zählt auch beim Hash nicht, denn den tragen Menschen ein", async () => {
    const byHash = async (known?: SubtitleTitle) => (await client.byHash("0".repeat(16), ["de"], known)).length;
    found({ feature_type: "Movie", tmdb_id: 603, imdb_id: 133093 });
    expect(await byHash({ tmdb: "387" })).toBe(0);
    expect(await byHash({ tmdb: "603" })).toBe(1);
    // One of two IDs is enough, and without a known title the hash alone counts
    expect(await byHash({ tmdb: "387", imdb: "tt0133093" })).toBe(1);
    expect(await byHash()).toBe(1);
    found(EPISODE);
    expect(await byHash({ tmdb: "999", season: 1, episode: 2 })).toBe(1);
    expect(await byHash({ tmdb: "999", season: 1, episode: 3 })).toBe(0);
    expect(await byHash({ tmdb: "999", series: true })).toBe(1);
    expect(await byHash({ tmdb: "998", series: true })).toBe(0);
    found({ feature_type: "Movie" });
    expect(await byHash({ tmdb: "387" })).toBe(1);
  });

  it("ohne sichere Folge wird nicht nach der Serie gesucht", async () => {
    expect(await client.byId({ tmdb: "999", series: true }, "de")).toEqual([]);
    expect(seen).toEqual([]);
  });
});

describe("Laden", () => {
  it("meldet sich einmal an, nimmt den genannten Server und verrät dem Link weder Schlüssel noch Anmeldung", async () => {
    const got = await client.download(7);
    expect(new TextDecoder().decode(got.bytes)).toBe(SRT);
    expect(got).toMatchObject({ remaining: 19, resetAt: Date.parse(later) });
    await client.download(8);
    expect(seen.map((s) => `${s.method} ${s.host}`)).toEqual([
      "POST api.opensubtitles.com",
      "POST vip-api.opensubtitles.com",
      "GET www.opensubtitles.com",
      "POST vip-api.opensubtitles.com",
      "GET www.opensubtitles.com",
    ]);
    expect(JSON.parse(seen[0]!.body)).toEqual({ username: "ich", password: "geheimes-passwort" });
    expect(seen[1]!.headers.get("authorization")).toBe("Bearer tok");
    expect(JSON.parse(seen[1]!.body)).toEqual({ file_id: 7, sub_format: "srt" });
    for (const h of ["api-key", "authorization"]) expect(seen[2]!.headers.get(h)).toBeNull();
    expect(seen[2]!.headers.get("user-agent")).toBe("namarr v1.2.3");
  });

  it("nimmt einen fremden Server aus der Anmeldung nicht an", async () => {
    for (const base_url of ["evil.example", "opensubtitles.com.evil.example", "evil.example/opensubtitles.com", "x@evil.example"]) {
      seen = [];
      const c = new OpenSubtitles({ ...ACCESS, version: "1", fetch: toServer, minTime: 0 });
      routes["POST /api/v1/login"] = { body: { token: "tok", base_url } };
      await c.download(7);
      expect(seen[1]!.host, base_url).toBe("api.opensubtitles.com");
    }
  });

  it("lädt nur über https von opensubtitles.com", async () => {
    for (const bad of [
      "http://www.opensubtitles.com/download/x",
      "https://evil.example/download/x",
      "https://opensubtitles.com.evil.example/download/x",
      "https://evilopensubtitles.com/download/x",
      "https://www.opensubtitles.com@evil.example/download/x",
      "https://www.opensubtitles.com:8443/download/x",
      "https://127.0.0.1/download/x",
      "file:///etc/passwd",
      "",
      undefined,
    ]) {
      seen = [];
      routes["POST /api/v1/download"] = { body: { link: bad, remaining: 5 } };
      expect((await caught(client.download(7))).message, String(bad)).toContain("providers_opensubtitles_address");
      expect(seen.filter((s) => s.method === "GET")).toEqual([]);
    }
  });

  it("folgt keiner Weiterleitung nach draußen, einer im Haus schon", async () => {
    routes["GET /download/"] = { status: 302, headers: { location: "https://evil.example/x" } };
    routes["GET /x"] = { body: SRT };
    expect((await caught(client.download(7))).message).toContain("providers_opensubtitles_address");
    routes["GET /download/"] = { status: 302, headers: { location: "https://dl.opensubtitles.com/x" } };
    expect((await client.download(7)).bytes.length).toBeGreaterThan(0);
    routes["GET /x"] = { status: 302, headers: { location: "/x" } };
    expect((await caught(client.download(7))).message).toContain("providers_opensubtitles_address");
  });

  it("ein zu großer oder zu stark gepackter Inhalt wird abgelehnt", async () => {
    const huge = SRT + " ".repeat(6 * 1024 * 1024);
    for (const reply of [{ body: huge }, { body: gzipSync(huge) }, { body: gzipSync(huge), headers: { "content-encoding": "gzip" } }]) {
      routes["GET /download/"] = reply;
      expect((await caught(client.download(7))).message).toContain("providers_opensubtitles_tooLarge");
    }
    routes["GET /download/"] = { body: gzipSync(SRT) };
    expect(new TextDecoder().decode((await client.download(7)).bytes)).toBe(SRT);
  });

  it("was kein Untertitel ist, wird abgelehnt und betrifft nur diese Datei", async () => {
    for (const body of ["<html>Wartung</html>", new Uint8Array([0x4d, 0x5a, 0, 1, 2]), `${SRT}\0`, ""]) {
      routes["GET /download/"] = { body };
      const e = await caught(client.download(7));
      expect(e.message).toContain("providers_opensubtitles_noSubtitle");
      expect(e.scope).toBe("file");
    }
  });
});

describe("Grenzen und Fehler", () => {
  it.each([404, 410, 500, 503])("ein Link, der %i antwortet, betrifft nur diesen Untertitel", async (status) => {
    routes["GET /download/"] = { status, body: "weg" };
    expect(await caught(client.download(7))).toMatchObject({ scope: "file", passing: status >= 500 });
  });

  it("nur „zu viele Anfragen“ gilt auch beim Link für alle", async () => {
    routes["GET /download/"] = { status: 429, body: "", headers: { "retry-after": "5" } };
    expect(await caught(client.download(7))).toMatchObject({ scope: "limit" });
  });

  it("ein Link, der nicht zu erreichen ist, ebenso", async () => {
    const cut = ((url: string, init?: RequestInit) =>
      String(url).includes("www.") ? Promise.reject(new Error("abgerissen")) : toServer(url, init)) as typeof fetch;
    client = new OpenSubtitles({ ...ACCESS, version: "1", fetch: cut, minTime: 0 });
    expect(await caught(client.download(7))).toMatchObject({ scope: "file", passing: true });
  });

  it.each([400, 404, 422])("eine Nummer, die mit %i abgelehnt wird, betrifft nur diesen Untertitel", async (status) => {
    routes["POST /api/v1/download"] = { status, body: { message: "invalid file_id" } };
    expect(await caught(client.download(7))).toMatchObject({ scope: "file", passing: false });
  });

  it("eine Seite voller Leerzeilen hält den Server nicht auf", () => {
    for (const blank of ["\n", "\r", "\u2028", " "]) {
      const start = performance.now();
      expect(() => subtitleBytes(new TextEncoder().encode(`${blank.repeat(200_000)}x`))).toThrow();
      expect(performance.now() - start).toBeLessThan(500);
    }
  });

  it("Tageslimit: sagt, wann es weitergeht", async () => {
    routes["POST /api/v1/download"] = { status: 406, body: { requests: 21, remaining: -1, message: "quota", reset_time_utc: later } };
    expect(await caught(client.download(7))).toMatchObject({ scope: "limit", retryAt: Date.parse(later) });
  });

  it("429: fragt nicht noch einmal, sondern nennt die Zeit aus retry-after", async () => {
    routes["GET /api/v1/subtitles?"] = { status: 429, headers: { "retry-after": "120" }, body: {} };
    const before = Date.now();
    const e = await caught(client.byId({ tmdb: "1" }, "de"));
    expect(e.scope).toBe("limit");
    expect(e.retryAt! - before).toBeGreaterThanOrEqual(120_000);
    expect(e.retryAt! - before).toBeLessThan(125_000);
    expect(seen).toHaveLength(1);
  });

  it("eine abgelaufene Anmeldung wird einmal erneuert, nicht in einer Schleife", async () => {
    let n = 0;
    const ok = routes["POST /api/v1/download"] as Reply;
    routes["POST /api/v1/download"] = () => (n++ === 0 ? { status: 401, body: {} } : ok);
    await client.download(7);
    expect(seen.filter((s) => s.path === "/api/v1/login")).toHaveLength(2);
    seen = [];
    routes["POST /api/v1/download"] = { status: 401, body: {} };
    expect((await caught(client.download(7))).scope).toBe("access");
    expect(seen.length).toBeLessThanOrEqual(3);
  });

  it("falsches Passwort und falscher Schlüssel sind zwei verschiedene Antworten", async () => {
    routes["POST /api/v1/login"] = { status: 401, body: { message: "Error, invalid username/password" } };
    expect(await caught(client.check())).toMatchObject({
      scope: "access",
      message: expect.stringContaining("providers_opensubtitles_login"),
    });
    routes["POST /api/v1/login"] = { status: 403, body: { message: "You cannot consume this service" } };
    expect(await caught(client.check())).toMatchObject({
      scope: "access",
      passing: true,
      message: expect.stringContaining("providers_opensubtitles_key"),
    });
    routes["POST /api/v1/login"] = { body: { user: {} } };
    expect((await caught(client.check())).scope).toBe("service");
  });

  it("die Prüfung des Zugangs nennt die Downloads am Tag", async () => {
    expect(await client.check()).toEqual({ downloads: 20 });
    expect(seen).toHaveLength(1);
  });

  it("seltsame Server-Adressen in der Anmeldung führen nie aus OpenSubtitles heraus", async () => {
    const odd = ["api.opensubtitles.com@evil.example", "evil.example/api.opensubtitles.com", "evil.example\\.opensubtitles.com"];
    for (const base_url of [...odd, "evilopensubtitles.com", "http://api.opensubtitles.com", "api.opensubtitles.com:8443", null, 5]) {
      client = new OpenSubtitles({ ...ACCESS, version: "1", fetch: toServer, minTime: 0 });
      routes["POST /api/v1/login"] = { body: { token: "tok", base_url } };
      await client.download(7).catch(() => {});
    }
    for (const { host } of seen) expect(host).toMatch(/^([a-z-]+\.)?opensubtitles\.com$/);
  });

  it("ein Schlüssel, den kein Header fasst, steht nicht in der Meldung", async () => {
    client = new OpenSubtitles({ ...ACCESS, apiKey: "geheim\nkey\u2603", version: "1", fetch: toServer, minTime: 0 });
    const e = await caught(client.check());
    expect(`${e.message} ${e.stack}`).not.toContain("geheim\n");
  });

  it("kein Fehler enthält Schlüssel, Passwort, Anmeldung oder Link", async () => {
    const broken = (async () => {
      throw Object.assign(new Error("Unable to connect https://api.opensubtitles.com geheimer-key"), { code: "ConnectionRefused" });
    }) as unknown as typeof fetch;
    const errors = [await caught(new OpenSubtitles({ ...ACCESS, version: "1", fetch: broken, minTime: 0 }).check())];
    for (const [route, reply] of [
      ["POST /api/v1/login", { status: 500, body: "geheimes-passwort" }],
      ["POST /api/v1/download", { status: 400, body: { message: "tok geheimer-key" } }],
      ["GET /download/", { status: 410, body: link }],
    ] as const) {
      const old = routes[route]!;
      routes[route] = reply;
      errors.push(await caught(new OpenSubtitles({ ...ACCESS, version: "1", fetch: toServer, minTime: 0 }).download(7)));
      routes[route] = old;
    }
    for (const e of errors) expect(JSON.stringify([e.message, e.stack, e])).not.toMatch(/geheim|"tok|evil\.exe/);
  });
});

describe("Hash einer Datei", () => {
  let tmp: string;
  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-hash-"));
  });
  afterEach(() => fs.rm(tmp, { recursive: true, force: true }));
  const hashOf = async (content: Buffer) => {
    const file = path.join(tmp, "film.mkv");
    await fs.writeFile(file, content);
    return movieHash(file);
  };

  it("Größe plus die Summe der ersten und letzten 64 KiB als 64-Bit-Zahlen", async () => {
    const size = 200_000;
    expect(await hashOf(Buffer.alloc(size))).toBe(size.toString(16).padStart(16, "0"));
    const b = Buffer.alloc(size);
    b.writeBigUInt64LE(5n, 8);
    b.writeBigUInt64LE(7n, size - 8);
    // In the middle: not part of it
    b.writeBigUInt64LE(1000n, 100_000);
    expect(await hashOf(b)).toBe((size + 12).toString(16).padStart(16, "0"));
    b.writeBigUInt64LE(0xffff_ffff_ffff_ffffn, 16);
    expect(await hashOf(b)).toBe((size + 11).toString(16).padStart(16, "0"));
  });

  it("eine zu kleine Datei hat keinen", async () => expect(await hashOf(Buffer.alloc(131_071))).toBeUndefined());
});

describe("Zeichensatz", () => {
  it("UTF-8 und UTF-16 werden UTF-8 ohne Marke, Unklares bleibt Byte für Byte", () => {
    const utf8 = new TextEncoder().encode(SRT);
    expect(subtitleBytes(utf8)).toEqual(utf8);
    expect(subtitleBytes(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]))).toEqual(utf8);
    const le = Buffer.from(`\ufeff${SRT}`, "utf16le");
    expect(subtitleBytes(new Uint8Array(le))).toEqual(utf8);
    expect(subtitleBytes(new Uint8Array(Buffer.from(le).swap16()))).toEqual(utf8);
    const latin1 = new Uint8Array(Buffer.from(SRT, "latin1"));
    expect(subtitleBytes(latin1)).toEqual(latin1);
  });
});
