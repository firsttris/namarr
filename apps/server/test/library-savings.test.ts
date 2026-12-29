import type { MediaInfo } from "@namarr/core";
import { type Db, openDatabase, setFileMedia, setMovieDetails, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { beforeEach, describe, expect, it } from "vitest";
import { affected } from "../src/lib/library-health.ts";
import { convertedSize, estimatedSize, formatName } from "../src/lib/library-savings.ts";
import { spaceTree } from "../src/lib/library-space.ts";
import { isKnown, partsOf, savable, selection, tally, verdict } from "../src/lib/library-storage.ts";
import { EventBus } from "../src/server/events.server.ts";
import { LibraryService } from "../src/server/library.server.ts";

const GB = 1024 ** 3;
const NINETY = 90 * 60;
const media = (more: Partial<MediaInfo> = {}): MediaInfo => ({
  size: 1,
  mtime: 1,
  resolution: "1080p",
  videoCodec: "H.264",
  duration: NINETY,
  audio: [{ codec: "ac3" }],
  subtitles: [],
  ...more,
});
const file = (size: number, more: Partial<MediaInfo> = {}, path = "/m/Film.mkv") => ({ size, path, media: media(more) });

describe("Schätzung beim Umwandeln", () => {
  it("schätzt einen großen 4K-Film von 90 Minuten auf 10 bis 14 GB", () => {
    const to = estimatedSize(file(37.5 * GB, { resolution: "2160p", videoCodec: "H.265", duration: 5520 }));
    expect(to! / GB).toBeGreaterThan(10);
    expect(to! / GB).toBeLessThan(14);
  });

  it("gibt je Format und Qualität eine eigene Größe, für H.265 ausgewogen dieselbe wie die Lager-Seite", () => {
    const big = file(40 * GB);
    const of = (format: "h265" | "av1", quality: "original" | "balanced" | "small") => convertedSize(big, { format, quality })!;
    expect(of("h265", "balanced")).toBe(estimatedSize(big));
    for (const format of ["h265", "av1"] as const) {
      expect(of(format, "original")).toBeGreaterThan(of(format, "balanced"));
      expect(of(format, "balanced")).toBeGreaterThan(of(format, "small"));
    }
    expect(of("av1", "balanced")).toBeLessThan(of("h265", "balanced"));
  });

  it("verspricht nie mehr, als die Datei hat, und nennt nichts, wo sich nichts sagen lässt", () => {
    const choice = { format: "h265", quality: "original" } as const;
    expect(convertedSize(file(0.5 * GB), choice)).toBe(0.5 * GB);
    expect(convertedSize(file(40 * GB, { hdr: "DV" }), choice)).toBeUndefined();
    expect(convertedSize(file(40 * GB, { duration: undefined }), choice)).toBeUndefined();
    expect(convertedSize({ size: 40 * GB, path: "/m/Film.mkv", media: null }, choice)).toBeUndefined();
  });

  it("schlägt große H.264- und MPEG-2-Dateien vor, sparsame nicht", () => {
    expect(estimatedSize(file(20 * GB))).toBeDefined();
    expect(estimatedSize(file(6 * GB, { resolution: "576p", videoCodec: "MPEG2VIDEO" }))).toBeDefined();
    // From the web, about 6 Mbit/s
    expect(estimatedSize(file(4 * GB))).toBeUndefined();
    expect(estimatedSize(file(0.7 * GB, { resolution: "480p", videoCodec: "XviD" }))).toBeUndefined();
  });

  it("lohnt sich nicht für ein paar hundert MB, auch wenn der Anteil groß ist", () => {
    expect(estimatedSize(file(0.6 * GB, { resolution: "576p", duration: 600 }))).toBeUndefined();
  });

  it("rechnet für verlustfreie Tonspuren mehr Platz ein", () => {
    const plain = estimatedSize(file(30 * GB))!;
    const lossless = estimatedSize(file(30 * GB, { audio: [{ codec: "dts", profile: "DTS-HD MA" }, { codec: "truehd" }] }))!;
    expect(lossless).toBeGreaterThan(plain);
  });

  it("lässt AV1, Dolby Vision, HDR10+, beschädigte Dateien und solche ohne Angaben aus", () => {
    const big = 40 * GB;
    expect(estimatedSize(file(big, { videoCodec: "AV1" }))).toBeUndefined();
    expect(estimatedSize(file(big, { hdr: "DV" }))).toBeUndefined();
    expect(estimatedSize(file(big, { hdr: "HDR10" }, "/m/Film.2160p.HDR10+.mkv"))).toBeUndefined();
    expect(estimatedSize(file(big, { hdr: "HDR10" }))).toBeDefined();
    expect(estimatedSize(file(big, { problem: "truncated" }))).toBeUndefined();
    expect(estimatedSize(file(big, { duration: undefined }))).toBeUndefined();
    expect(estimatedSize(file(big, { resolution: undefined }))).toBeUndefined();
    expect(estimatedSize(file(big, { videoCodec: undefined }))).toBeUndefined();
    expect(estimatedSize({ size: big, path: "/m/Film.mkv", media: null })).toBeUndefined();
  });

  it("schlägt keine Formate vor, die kaum schrumpfen oder neuer sind", () => {
    for (const videoCodec of ["VVC", "XviD", "MSMPEG4V3"]) expect(estimatedSize(file(20 * GB, { videoCodec }))).toBeUndefined();
  });

  it("glaubt keiner Laufzeit, mit der die Bitrate unmöglich wäre", () => {
    expect(estimatedSize(file(20 * GB, { duration: 1 }))).toBeUndefined();
  });

  it("nennt die Formate so, wie man sie kennt", () => {
    expect(["MPEG2VIDEO", "VC1", "MSMPEG4V3", "H.264"].map(formatName)).toEqual(["MPEG-2", "VC-1", "DivX", "H.264"]);
  });
});

let db: Db;
let library: LibraryService;
beforeEach(() => {
  db = openDatabase(":memory:");
  library = new LibraryService({
    db,
    bus: new EventBus(),
    jobs: { create: async () => Promise.reject() },
    provider: () => undefined,
    log: { info: () => {}, warn: () => {}, error: () => {} },
  });
});

const title = (kind: "movie" | "series", name: string) =>
  upsertLibraryTitle(db, { provider: "tmdb", externalId: name, kind, title: name, rootFolder: "/m" });
function add(titleId: number, path: string, size: number, more: Partial<MediaInfo> = {}, row: object = {}) {
  const added = upsertLibraryFile(db, { titleId, path, size, ...row });
  setFileMedia(db, added, media({ size, ...more }), []);
}
const health = (id: number) => library.listOverview().find((t) => t.id === id)!.health;

describe("Was sich beim Umwandeln lohnt", () => {
  it("fasst eine Serie je Staffel zusammen, ohne die sparsamen Folgen", () => {
    const { id } = title("series", "Serie");
    for (const [season, episode, size] of [
      [1, 1, 10],
      [1, 2, 10],
      [1, 3, 1],
      [2, 1, 12],
    ] as const)
      add(id, `/m/S${season}E${episode}.mkv`, size * GB, { duration: 2700 }, { season, episode });
    const savings = health(id).savings.h265;
    expect(savings.map((s) => [s.season, s.files, s.bytes / GB])).toEqual([
      [1, 2, 20],
      [2, 1, 12],
    ]);
    expect(savings[0]).toMatchObject({ resolutions: ["1080p"], codecs: ["H.264"], seconds: 5400 });
    expect(savings[0]!.estimate).toBeLessThan(savings[0]!.bytes);
  });

  it("behält von zwei Kopien die ganze, auch wenn die abgeschnittene größer ist", () => {
    const { id } = title("movie", "Film");
    add(id, "/m/kaputt.mkv", 20 * GB, { problem: "truncated" });
    add(id, "/m/ganz.mkv", 15 * GB);
    expect(health(id)).toMatchObject({ duplicateBytes: 20 * GB, savings: { h265: [{ files: 1, bytes: 15 * GB }] } });
  });

  it("behält von zwei Kopien die ganze, auch wenn die zu kurze größer ist", () => {
    const row = title("movie", "Film");
    setMovieDetails(db, row, { runtime: 90, collectionId: null, tmdbId: null });
    add(row.id, "/m/kurz.mkv", 20 * GB, { duration: 1000 });
    add(row.id, "/m/ganz.mkv", 15 * GB);
    expect(health(row.id)).toMatchObject({ duplicateBytes: 20 * GB, savings: { h265: [{ files: 1, bytes: 15 * GB }] } });
  });

  const double = { season: 1, episode: 1, episodeEnd: 2, episodes: ["1x1", "1x2"] };

  it("hält Dateien einer Serie ohne Folgennummer nicht für Kopien voneinander", () => {
    const { id } = title("series", "Serie");
    for (const name of ["Making of", "Interview", "Pressekonferenz"])
      add(id, `/m/${name}.mkv`, 5 * GB, {}, { season: null, episode: null });
    expect(health(id).duplicateBytes).toBe(0);
  });

  it("nimmt keine Doppelfolge als übrig, deren zweite Folge es sonst nicht gibt", () => {
    const { id } = title("series", "Serie");
    add(id, "/m/S01E01.mkv", 20 * GB, { duration: 2700 }, { season: 1, episode: 1 });
    add(id, "/m/S01E01E02.mkv", 15 * GB, { duration: 5400 }, double);
    expect(health(id)).toMatchObject({ duplicateBytes: 20 * GB, savings: { h265: [{ files: 1, bytes: 15 * GB }] } });
  });

  it("zählt eine zweite Folge neben der Doppelfolge als Duplikat, auch im Filter", () => {
    const { id } = title("series", "Serie");
    add(id, "/m/S01E02.mkv", 4 * GB, { duration: 2700 }, { season: 1, episode: 2 });
    add(id, "/m/S01E01E02.mkv", 15 * GB, { duration: 5400 }, double);
    expect(health(id).duplicateBytes).toBe(4 * GB);
    expect(library.listOverview()[0]!.duplicateCount).toBe(1);
  });

  it("zählt Dateien, von denen keine entfallen kann, nicht als Duplikat", () => {
    const { id } = title("series", "Serie");
    add(id, "/m/S01E01E02.mkv", 4 * GB, {}, double);
    add(id, "/m/S01E01E03.mkv", 4 * GB, {}, { season: 1, episode: 1, episodeEnd: 3, episodes: ["1x1", "1x3"] });
    expect(health(id).duplicateBytes).toBe(0);
    expect(library.listOverview()[0]!.duplicateCount).toBe(0);
  });

  it("zählt bei mehrfach Vorhandenem nur die größte Datei, die anderen gehören zu den Duplikaten", () => {
    const { id } = title("movie", "Film");
    add(id, "/m/a.mkv", 20 * GB);
    add(id, "/m/b.mkv", 15 * GB);
    expect(health(id)).toMatchObject({ duplicateBytes: 15 * GB, savings: { h265: [{ files: 1, bytes: 20 * GB }] } });
  });

  it("lässt Extras und zu kurze Dateien aus", () => {
    const row = title("movie", "Film");
    setMovieDetails(db, row, { runtime: 90, collectionId: null, tmdbId: null });
    const { id } = row;
    add(id, "/m/Film-trailer.mkv", 20 * GB);
    add(id, "/m/Film.mkv", 20 * GB, { duration: 1000 });
    expect(health(id).savings).toEqual({ h265: [], av1: [] });
  });

  it("zählt die Dateien je Format, nicht untersuchte ohne", () => {
    const { id } = title("movie", "Film");
    add(id, "/m/a.mkv", 20 * GB);
    add(id, "/m/b.mkv", 5 * GB, { videoCodec: "H.265" }, { part: 2 });
    upsertLibraryFile(db, { titleId: id, path: "/m/c.mkv", size: GB, part: 3 });
    expect(health(id).formats).toEqual([
      { codec: "H.264", files: 1, bytes: 20 * GB },
      { codec: "H.265", files: 1, bytes: 5 * GB },
      { codec: "", files: 1, bytes: GB },
    ]);
    expect(affected(health(id), "damaged", "de")).toBe(0);
  });
});

describe("Warum etwas nicht in der Liste steht", () => {
  it("nennt je Film den Grund: Dolby Vision, HDR10+, noch nicht untersucht, beschädigt, Angaben fehlen, altes Format", () => {
    const cases: [string, Partial<MediaInfo>, string][] = [
      ["dv", { hdr: "DV" }, "/m/dv.mkv"],
      ["hdr10plus", { hdr: "HDR10" }, "/m/Film.HDR10+.mkv"],
      ["damaged", { problem: "truncated" }, "/m/kaputt.mkv"],
      ["unknown", { duration: undefined }, "/m/ohne.mkv"],
      ["format", { videoCodec: "AV1" }, "/m/av1.mkv"],
    ];
    for (const [reason, more, path] of cases) {
      const { id } = title("movie", reason);
      add(id, path, 30 * GB, more);
      expect(health(id).left).toEqual([{ reason, files: 1, bytes: 30 * GB }]);
    }
    const { id } = title("movie", "neu");
    upsertLibraryFile(db, { titleId: id, path: "/m/neu.mkv", size: GB });
    expect(health(id).left).toEqual([{ reason: "unread", files: 1, bytes: GB }]);
  });

  it("nennt keinen Grund für sparsame Dateien und für die überzähligen Kopien", () => {
    const { id } = title("movie", "Film");
    add(id, "/m/a.mkv", 4 * GB);
    add(id, "/m/b.mkv", 3 * GB, { hdr: "DV" });
    expect(health(id)).toMatchObject({ duplicateBytes: 3 * GB, left: [], savings: { h265: [], av1: [] } });
  });

  it("hält bei einer Serie alles je Staffel fest, was die Seite für eine Auswahl braucht", () => {
    const { id } = title("series", "Serie");
    add(id, "/m/S1E1.mkv", 10 * GB, { duration: 2700 }, { season: 1, episode: 1 });
    add(id, "/m/S1E1b.mkv", 2 * GB, { duration: 2700 }, { season: 1, episode: 1 });
    add(id, "/m/S2E1.mkv", 9 * GB, { duration: 2700, hdr: "DV", videoCodec: "H.265", resolution: "2160p" }, { season: 2, episode: 1 });
    expect(health(id).seasons).toEqual([
      {
        season: 1,
        files: 2,
        bytes: 12 * GB,
        duplicateBytes: 2 * GB,
        counted: 1,
        formats: [{ codec: "H.264", files: 2, bytes: 12 * GB }],
        resolutions: [{ resolution: "1080p", files: 2, bytes: 12 * GB }],
        left: [],
      },
      {
        season: 2,
        files: 1,
        bytes: 9 * GB,
        duplicateBytes: 0,
        counted: 1,
        formats: [{ codec: "H.265", files: 1, bytes: 9 * GB }],
        resolutions: [{ resolution: "2160p", files: 1, bytes: 9 * GB }],
        left: [{ reason: "dv", files: 1, bytes: 9 * GB }],
      },
    ]);
  });
});

describe("Umwandeln in H.265 oder AV1", () => {
  it("rechnet für beide Formate, mit derselben Größe wie die Titelseite", () => {
    const { id } = title("movie", "Film");
    add(id, "/m/Film.mkv", 20 * GB);
    const { savings } = health(id);
    for (const format of ["h265", "av1"] as const) {
      expect(savings[format][0]!.estimate).toBe(convertedSize(file(20 * GB), { format, quality: "balanced" }));
    }
    expect(savings.av1[0]!.estimate).toBeLessThan(savings.h265[0]!.estimate);
  });

  it("nennt eine Datei, die sich nur als AV1 lohnt, auch nur dort", () => {
    const { id } = title("movie", "Film");
    // 90 minutes of 1080p: too little to gain as H.265, enough as AV1
    const size = [...Array(100)]
      .map((_, i) => (4 + i / 20) * GB)
      .find((s) => estimatedSize(file(s), "h265") === undefined && estimatedSize(file(s), "av1") !== undefined)!;
    add(id, "/m/Film.mkv", size);
    expect(health(id).savings).toMatchObject({ h265: [], av1: [{ files: 1, bytes: size }] });
  });
});

/** What the storage page makes of the whole library. */
const storage = () => {
  const titles = library.listOverview();
  const names = { root: "Mediathek", movie: "Filme", series: "Serien", season: String };
  return tally(selection(spaceTree(titles, names), partsOf(titles)), "h265");
};
const unread = (titleId: number, path: string, size: number) => upsertLibraryFile(db, { titleId, path, size });

describe("Befunde aus dem Review", () => {
  it("behauptet nicht, dass nichts zu gewinnen ist, solange von den gezählten Dateien keine untersucht ist", () => {
    const copies = title("movie", "Zwei Kopien").id;
    unread(copies, "/m/a.mkv", 20 * GB);
    unread(copies, "/m/b.mkv", 15 * GB);
    expect(isKnown(storage())).toBe(false);
    const trailer = title("movie", "Mit Trailer").id;
    unread(trailer, "/m/Film.mkv", 20 * GB);
    unread(trailer, "/m/Film-trailer.mkv", GB);
    expect(isKnown(storage())).toBe(false);
  });

  it("sagt bei einem beschädigten Film nicht „passt so“, auch neben Trailer oder zweiter Kopie", () => {
    const { id } = title("movie", "Film");
    add(id, "/m/Film.mkv", 20 * GB, { problem: "truncated" });
    add(id, "/m/Film-trailer.mkv", GB);
    expect(verdict(storage())).toEqual({ kind: "unestimated" });
    add(id, "/m/Film2.mkv", 10 * GB, { problem: "truncated" });
    expect(verdict(storage())).toEqual({ kind: "unestimated" });
  });

  it("nennt beim Umwandeln dieselbe Zahl wie Ringe und Liste, und zählt nur in der Summe nichts doppelt", () => {
    const sum = { saved: 100, sound: 30, overlap: 10, duplicates: 5 };
    expect(savable(sum)).toEqual({ convert: 100, sound: 30, total: 125 });
  });
});
