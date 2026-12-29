import { describe, expect, it } from "vitest";
import { spacePath, spaceTree } from "../src/lib/library-space.ts";
import { partsOf, selection, tally, verdict, worth } from "../src/lib/library-storage.ts";
import type { LibraryHealth, SeasonHealth } from "../src/server/library-health.server.ts";

const names = { root: "Mediathek", movie: "Filme", series: "Serien", season: (n: number | null) => `Staffel ${n}` };

const held = (bytes: number, files = 1) => ({
  files,
  bytes,
  formats: [{ codec: "H.264", files, bytes }],
  resolutions: [{ resolution: "1080p", files, bytes }],
});
const saving = (season: number | null, bytes: number, estimate: number, overlap = 0) => ({
  season,
  files: 1,
  bytes,
  estimate,
  seconds: 100,
  resolutions: ["1080p"],
  codecs: ["H.264"],
  overlap,
});
const health = (more: Partial<LibraryHealth> & { bytes: number }): LibraryHealth => ({
  inspected: 1,
  duplicateBytes: 0,
  audio: [],
  subtitles: [],
  resolutions: held(more.bytes).resolutions,
  formats: held(more.bytes).formats,
  seasons: [],
  left: [],
  savings: [],
  tracks: [],
  damaged: 0,
  ...more,
});
const movie = (id: number, bytes: number, more: Partial<LibraryHealth> = {}) => ({
  id,
  title: `Film ${id}`,
  kind: "movie" as const,
  fileCount: 1,
  health: health({ bytes, ...more }),
});
const season = (n: number, bytes: number, more: Partial<SeasonHealth> = {}): SeasonHealth => ({
  season: n,
  duplicateBytes: 0,
  left: [],
  ...held(bytes),
  ...more,
});
const series = (id: number, seasons: SeasonHealth[], more: Partial<LibraryHealth> = {}) => ({
  id,
  title: `Serie ${id}`,
  kind: "series" as const,
  fileCount: seasons.length,
  health: health({ bytes: seasons.reduce((n, s) => n + s.bytes, 0), seasons, ...more }),
});

const titles = [
  movie(1, 40, { savings: [saving(null, 40, 10, 5)], duplicateBytes: 7, tracks: [{ season: null, files: 1, bytes: 6, unknown: 0 }] }),
  movie(2, 50, { left: [{ reason: "dv", files: 1, bytes: 50 }] }),
  series(3, [season(1, 100, { duplicateBytes: 3 }), season(2, 200)], { savings: [saving(1, 100, 40), saving(2, 200, 150)] }),
];
const tree = spaceTree(titles, names);
const parts = partsOf(titles);
const at = (space?: "movie" | "series" | number) => selection(spacePath(tree, space).at(-1)!, parts);

describe("Speicher: die Auswahl", () => {
  it("folgt der Ebene: alles, Filme, Serien, eine Serie", () => {
    expect(tally(at())).toMatchObject({ files: 4, bytes: 390, saved: 140, overlap: 5, duplicates: 10, sound: 6 });
    expect(tally(at("movie"))).toMatchObject({ files: 2, bytes: 90, saved: 30, duplicates: 7, sound: 6 });
    expect(tally(at("series"))).toMatchObject({ files: 2, bytes: 300, saved: 110, duplicates: 3, sound: 0 });
    expect(tally(at(3))).toMatchObject({ bytes: 300, saved: 110 });
  });

  it("fasst Format und Auflösung der Auswahl zusammen, das Größte zuerst", () => {
    expect(tally(at()).formats).toEqual([{ key: "H.264", files: 4, bytes: 390 }]);
    expect(tally(at(3)).resolutions).toEqual([{ key: "1080p", files: 2, bytes: 300 }]);
  });

  it("nennt, was nicht geschätzt wird, mit Titel, das Größte zuerst", () => {
    expect(tally(at()).left).toEqual([{ reason: "dv", files: 1, bytes: 50, parts: [parts.get("/movie/2")!] }]);
    expect(tally(at("series")).left).toEqual([]);
  });

  it("sagt je Eintrag: spart etwas, passt so, bleibt besser so oder noch nicht untersucht", () => {
    expect(verdict(tally(at(3)))).toEqual({ kind: "saves", bytes: 110 });
    const one = (more: Partial<LibraryHealth>) => {
      const own = [movie(9, 10, more)];
      return verdict(tally(selection(spaceTree(own, names), partsOf(own))));
    };
    expect(one({})).toEqual({ kind: "fine" });
    expect(
      one({
        left: [
          { reason: "dv", files: 1, bytes: 5 },
          { reason: "hdr10plus", files: 1, bytes: 5 },
        ],
      }),
    ).toEqual({ kind: "protected", reasons: ["dv", "hdr10plus"] });
    expect(one({ left: [{ reason: "unread", files: 1, bytes: 10 }] })).toEqual({ kind: "unread" });
    expect(one({ left: [{ reason: "damaged", files: 1, bytes: 10 }] })).toEqual({ kind: "unestimated" });
    // An old format hardly gets smaller: nothing to say against the file
    expect(one({ left: [{ reason: "format", files: 1, bytes: 10 }] })).toEqual({ kind: "fine" });
  });

  it("zeigt auf der obersten Ebene Filme und Staffeln getrennt, damit Staffeln keine Filme verdrängen", () => {
    const rows = (kind: "movie" | "series") => worth(at(), kind).map((r) => [r.part.title.id, r.part.season, r.saved]);
    expect(rows("movie")).toEqual([[1, null, 30]]);
    expect(rows("series")).toEqual([
      [3, 1, 60],
      [3, 2, 50],
    ]);
  });

  it("bleibt mit 2500 Filmen schnell", () => {
    const many = Array.from({ length: 2500 }, (_, i) => movie(i + 1, i + 1, { savings: [saving(null, i + 1, 1)] }));
    const started = performance.now();
    const all = spaceTree(many, names);
    const parts = partsOf(many);
    const found = selection(all, parts);
    tally(found);
    worth(found, "movie");
    for (const node of all.children[0]!.children.slice(0, 33)) tally(selection(node, parts));
    expect(performance.now() - started).toBeLessThan(500);
  });
});
