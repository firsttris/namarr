import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { type Db, getSettings, listIntroDbSegments, openDatabase, setSettings, upsertLibraryTitle } from "@namarr/db";
import { beforeEach, describe, expect, it } from "vitest";
import { IntroDb, MANIFEST_URL, SEGMENTS_URL } from "~/server/introdb.server";

/** In the format of IntroDB's open data; made up, not the real files. */
const HEADER = "imdb_id,is_movie,season,episode,segment,start_ms,end_ms,confidence,submission_count,updated_at";
const csv = (rows: string[]) => `${[HEADER, ...rows.map((r) => `${r},1.000,2,2026-04-08T19:30:10Z`)].join("\n")}\n`;
const HOUR = 3600_000;

let db: Db;
let now: number;
let calls: string[];
let file: Uint8Array<ArrayBuffer>;
let manifest: () => Response;
let segments: () => Response;
let introdb: IntroDb;

const manifestOf = (data: Uint8Array, over: object = {}) =>
  Response.json({
    schema_version: 1,
    license: "ODbL-1.0",
    files: [{ name: "segments.csv.gz", rows: 1, bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), ...over }],
  });
const publish = (rows: string[]) => {
  file = new Uint8Array(gzipSync(csv(rows)));
  manifest = () => manifestOf(file);
  segments = () => new Response(file);
};
const series = (imdbId: string) =>
  upsertLibraryTitle(db, { provider: "tmdb", externalId: imdbId, kind: "series", title: imdbId, imdbId, rootFolder: "/s" });
const film = (imdbId: string) =>
  upsertLibraryTitle(db, { provider: "tmdb", externalId: imdbId, kind: "movie", title: imdbId, imdbId, rootFolder: "/m" });
const held = () =>
  listIntroDbSegments(db)
    .filter((r) => r.segment)
    .map((r) => `${r.imdbId} ${r.season}x${r.episode} ${r.segment} ${r.startMs}-${r.endMs}`)
    .sort();

beforeEach(() => {
  db = openDatabase(":memory:");
  setSettings(db, { introdb: { enabled: true } });
  now = Date.parse("2026-12-01T00:00:00Z");
  calls = [];
  series("tt0000001");
  film("tt0000002");
  publish([
    "tt0000001,f,1,1,intro,360500,375000",
    "tt0000001,f,1,1,outro,2900000,",
    "tt0000001,f,1,2,something_new,1,2",
    "tt0000001,f,1,1,post-credits,2990000,3000000",
    "tt0000002,t,0,0,outro,7000000,7100000",
    "tt0000009,f,1,1,intro,1000,30000",
  ]);
  introdb = new IntroDb({
    db,
    log: { info: () => {}, error: () => {} },
    now: () => now,
    fetch: async (url) => {
      calls.push(String(url));
      return String(url) === MANIFEST_URL ? manifest() : segments();
    },
  });
});

const EXPECTED = [
  "tt0000001 1x1 intro 360500-375000",
  "tt0000001 1x1 outro 2900000-null",
  "tt0000001 1x1 post-credits 2990000-3000000",
  "tt0000002 -1x-1 outro 7000000-7100000",
];

describe("Zeiten von IntroDB", () => {
  it("lädt nichts, solange es nicht eingeschaltet ist", async () => {
    setSettings(db, { introdb: undefined });
    await introdb.refresh(true);
    expect(calls).toEqual([]);
  });

  it("behält nur die Titel der Bibliothek und die bekannten Abschnitte", async () => {
    await introdb.refresh();
    expect(calls).toEqual([MANIFEST_URL, SEGMENTS_URL]);
    expect(held()).toEqual(EXPECTED);
    expect(getSettings(db).introdb).toMatchObject({ enabled: true, at: now });
  });

  it("fragt höchstens einmal am Tag und lädt eine unveränderte Datei nicht noch einmal", async () => {
    await introdb.refresh();
    now += HOUR;
    await introdb.refresh();
    expect(calls).toHaveLength(2);
    now += 24 * HOUR;
    await introdb.refresh();
    expect(calls.slice(2)).toEqual([MANIFEST_URL]);
    expect(getSettings(db).introdb!.at).toBe(now);
  });

  it("holt für einen neuen Titel die Datei, ohne einen Tag zu warten", async () => {
    await introdb.refresh();
    series("tt0000009");
    now += HOUR;
    await introdb.refresh();
    expect(held()).toContain("tt0000009 1x1 intro 1000-30000");
  });

  it("behält, was da ist, wenn der Download kaputt ist oder fehlt", async () => {
    await introdb.refresh();
    const good = file;
    for (const broken of [
      () => {
        manifest = () => new Response("", { status: 503 });
      },
      () => {
        manifest = () => new Response("<html>");
      },
      () => {
        // Another file than the manifest says
        manifest = () => manifestOf(gzipSync(csv(["tt0000001,f,1,1,intro,1,2"])));
      },
      () => {
        manifest = () => manifestOf(good, { bytes: 10 ** 10, sha256: "0".repeat(64) });
      },
      () => {
        const other = new Uint8Array(gzipSync("not,the,file\n"));
        manifest = () => manifestOf(other);
        segments = () => new Response(other);
      },
      () => {
        manifest = () => manifestOf(file, { sha256: "0".repeat(64) });
        segments = () => new Response(null, { status: 404 });
      },
      () => {
        manifest = () => {
          throw Object.assign(new Error("refused"), { code: "ConnectionRefused" });
        };
      },
    ]) {
      broken();
      now += 25 * HOUR;
      await introdb.refresh();
      expect(getSettings(db).introdb!.error).toBeTruthy();
      expect(held()).toEqual(EXPECTED);
    }
    publish(["tt0000001,f,1,1,intro,5000,35000"]);
    now += 25 * HOUR;
    await introdb.refresh();
    expect(getSettings(db).introdb!.error).toBeUndefined();
    expect(held()).toEqual(["tt0000001 1x1 intro 5000-35000"]);
  });

  it("löscht die Zeiten beim Ausschalten und lädt beim Einschalten neu", async () => {
    await introdb.refresh();
    introdb.setEnabled(false);
    expect(listIntroDbSegments(db)).toEqual([]);
    introdb.setEnabled(true);
    await introdb.refresh();
    expect(held()).toEqual(EXPECTED);
  });

  it("lädt neu, wenn während einer Prüfung aus- und wieder eingeschaltet wird", async () => {
    await introdb.refresh();
    const published = manifest;
    manifest = () => {
      manifest = published;
      introdb.setEnabled(false);
      introdb.setEnabled(true);
      return published();
    };
    now += 25 * HOUR;
    await introdb.refresh();
    expect(held()).toEqual(EXPECTED);
  });

  it("schreibt nichts mehr, wenn währenddessen ausgeschaltet wird", async () => {
    segments = () => {
      introdb.setEnabled(false);
      return new Response(file);
    };
    await introdb.refresh();
    expect(listIntroDbSegments(db)).toEqual([]);
    expect(getSettings(db).introdb).toEqual({ enabled: false });
  });
});
