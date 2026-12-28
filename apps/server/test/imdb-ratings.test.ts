import { gzipSync } from "node:zlib";
import { type Db, getSettings, listImdbRatings, openDatabase, setSettings, upsertLibraryTitle } from "@namarr/db";
import { beforeEach, describe, expect, it } from "vitest";
import { ImdbRatings, RATINGS_URL } from "~/server/imdb.server";

/** As IMDb documents title.ratings.tsv: a header line, tab separated. Generated, not the real file. */
const tsv = (rows: [string, number, number][]) => `tconst\taverageRating\tnumVotes\n${rows.map((r) => r.join("\t")).join("\n")}\n`;
const HOUR = 3600_000;

let db: Db;
let now: number;
let calls: { url: string; headers: Record<string, string> }[];
let answer: () => Response;
let ratings: ImdbRatings;

const ok = (rows: [string, number, number][], headers: Record<string, string> = {}) =>
  new Response(gzipSync(tsv(rows)), { status: 200, headers });
const film = (imdbId: string) =>
  upsertLibraryTitle(db, { provider: "tmdb", externalId: imdbId, kind: "movie", title: imdbId, imdbId, rootFolder: "/m" });

beforeEach(() => {
  db = openDatabase(":memory:");
  setSettings(db, { imdb: { enabled: true } });
  now = Date.parse("2026-12-01T00:00:00Z");
  calls = [];
  film("tt0000001");
  film("tt0000002");
  answer = () =>
    ok(
      [
        ["tt0000001", 5.7, 2100],
        ["tt0000009", 9.9, 5],
      ],
      { "last-modified": "Mon, 30 Nov 2026 01:00:00 GMT", etag: '"a"' },
    );
  ratings = new ImdbRatings({
    db,
    log: { info: () => {}, error: () => {} },
    now: () => now,
    fetch: async (url, init) => {
      calls.push({ url: String(url), headers: init.headers as Record<string, string> });
      return answer();
    },
  });
});

const held = () => Object.fromEntries(listImdbRatings(db).map((r) => [r.imdbId, r.rating]));

describe("IMDb-Wertungen", () => {
  it("lädt nichts, solange es nicht eingeschaltet ist", async () => {
    setSettings(db, { imdb: { enabled: false } });
    await ratings.refresh();
    expect(calls).toEqual([]);
  });

  it("behält nur die Titel der Bibliothek und merkt sich, was fehlt", async () => {
    await ratings.refresh();
    expect(calls[0]!.url).toBe(RATINGS_URL);
    expect(calls[0]!.headers["user-agent"]).toMatch(/^namarr\//);
    expect(held()).toEqual({ tt0000001: 5.7, tt0000002: null });
    expect(getSettings(db).imdb).toMatchObject({ enabled: true, at: now });
  });

  it("nimmt eine Zeile ohne Angabe (\\N) als keine Wertung", async () => {
    answer = () => new Response(gzipSync("tconst\taverageRating\tnumVotes\ntt0000001\t\\N\t\\N\ntt0000002\t6.1\t12\n"));
    await ratings.refresh();
    expect(held()).toEqual({ tt0000001: null, tt0000002: 6.1 });
  });

  it("fragt höchstens einmal am Tag und dann nur nach Neuerem", async () => {
    await ratings.refresh();
    now += HOUR;
    await ratings.refresh();
    expect(calls).toHaveLength(1);
    now += 24 * HOUR;
    answer = () => new Response(null, { status: 304 });
    await ratings.refresh();
    expect(calls[1]!.headers).toMatchObject({ "if-modified-since": "Mon, 30 Nov 2026 01:00:00 GMT", "if-none-match": '"a"' });
    expect(held()).toEqual({ tt0000001: 5.7, tt0000002: null });
    expect(getSettings(db).imdb!.at).toBe(now);
  });

  it("holt die Datei ganz, wenn inzwischen ein Film dazugekommen ist", async () => {
    await ratings.refresh();
    film("tt0000003");
    now += 25 * HOUR;
    await ratings.refresh();
    expect(calls[1]!.headers["if-modified-since"]).toBeUndefined();
    expect(held()).toHaveProperty("tt0000003", null);
  });

  it("sagt, was schiefging, und behält die alten Wertungen", async () => {
    await ratings.refresh();
    for (const broken of [
      () => new Response("", { status: 503 }),
      () => new Response("<html>not the file</html>"),
      () => new Response(gzipSync(tsv([["tt0000001", 1, 1]])).subarray(0, 20)),
      () => {
        throw Object.assign(new Error("refused"), { code: "ConnectionRefused" });
      },
    ]) {
      now += 25 * HOUR;
      film(`tt${now}`);
      answer = broken;
      await ratings.refresh();
      expect(getSettings(db).imdb!.error).toBeTruthy();
      expect(held().tt0000001).toBe(5.7);
    }
    now += 25 * HOUR;
    answer = () => ok([["tt0000001", 6, 2200]]);
    await ratings.refresh();
    expect(getSettings(db).imdb!.error).toBeUndefined();
  });

  it("lädt auf Wunsch sofort", async () => {
    await ratings.refresh();
    await ratings.refresh(true);
    expect(calls).toHaveLength(2);
  });
});
