import type { MediaInfo } from "@namarr/core";
import type { LibraryFileRow, LibraryTitleRow } from "@namarr/db";
import { describe, expect, it } from "vitest";
import { libraryHealth } from "../src/server/library-health.server.ts";

const movie = { id: 1, kind: "movie", title: "Film", runtime: null } as LibraryTitleRow;
type Audio = MediaInfo["audio"][number];
const de: Audio = { codec: "ac3", language: "de", bitRate: 640_000 };
const fr: Audio = { codec: "ac3", language: "fr", bitRate: 640_000 };
let ids = 0;
const file = (audio: Audio[], { name = "Film.mkv", size = 2e9, ...media }: Partial<MediaInfo> & { name?: string } = {}) =>
  ({
    id: ++ids,
    path: `/m/${name}`,
    size,
    season: null,
    episode: null,
    part: null,
    media: { size, mtime: 1, duration: 3600, audio, subtitles: [], ...media },
  }) as LibraryFileRow;
const tracks = (files: LibraryFileRow[], keep = ["de"], spare = new Set<LibraryFileRow>()) =>
  libraryHealth(movie, files, spare, keep).tracks;

describe("Speicher: nicht benötigte Tonspuren", () => {
  it("schätzt aus Bitrate mal Laufzeit", () => {
    expect(tracks([file([de, fr])])).toEqual([{ season: null, files: 1, bytes: 288_000_000, unknown: 0 }]);
  });

  it("nichts ohne Sprachen, die bleiben sollen", () => {
    expect(tracks([file([de, fr])], [])).toEqual([]);
  });

  it.each([
    ["nur der Kommentar in der anderen Sprache", file([de, { ...fr, commentary: true }])],
    ["keine gewünschte Sprache", file([fr, { ...fr, language: "en" }])],
    ["kein MKV", file([de, fr], { name: "Film.mp4" })],
    ["eine beschädigte Datei", file([de, fr], { problem: "truncated" })],
  ])("nichts bei: %s", (_, f) => {
    expect(tracks([f])).toEqual([]);
  });

  it("zählt eine überzählige Kopie nicht noch einmal", () => {
    const copy = file([de, fr]);
    expect(tracks([copy], ["de"], new Set([copy]))).toEqual([]);
  });

  it("sagt, wo die Bitrate fehlt, statt zu raten", () => {
    expect(tracks([file([de, { ...fr, bitRate: undefined }])])).toEqual([{ season: null, files: 1, bytes: 0, unknown: 1 }]);
  });

  it("was auch umzuwandeln wäre, zählt nicht doppelt", () => {
    const big = file([de, { ...fr, codec: "truehd", bitRate: 4_000_000 }], {
      size: 20e9,
      videoCodec: "H.264",
      resolution: "1080p",
    });
    const health = libraryHealth(movie, [big], new Set(), ["de"]);
    // The estimate keeps 3.5 Mbit/s for the lossless track: what the track takes beyond that is in both ways
    expect(health.savings.h265[0]).toMatchObject({ overlap: (4_000_000 - 3_500_000) * 450 });
  });
});
