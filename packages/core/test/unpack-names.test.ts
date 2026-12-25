import { describe, expect, it } from "vitest";
import { archiveSets, folderOf, packedIn, packedPath } from "../src/unpack/names.ts";
import { type PackedVideo, parsePacked, stemOf } from "../src/unpack/scan.ts";

const sets = (...names: string[]) =>
  archiveSets(names.map((n) => `/dl/${n}`)).map((s) => ({ ...s, first: s.first.slice(4), volumes: s.volumes.length }));

describe("Archive und ihre Teile", () => {
  it("fasst die Teile eines Archivs zusammen, auch ungeordnet und über r99 hinaus", () => {
    expect(sets("x.r01", "x.rar", "x.r00", "y.mkv")).toEqual([{ first: "x.rar", volumes: 3 }]);
    expect(sets("x.part2.rar", "x.part1.rar", "x.part10.rar", ...[3, 4, 5, 6, 7, 8, 9].map((n) => `x.part${n}.rar`))).toEqual([
      { first: "x.part1.rar", volumes: 10 },
    ]);
    const long = Array.from({ length: 101 }, (_, i) => (i < 100 ? `x.r${String(i).padStart(2, "0")}` : "x.s00"));
    expect(sets("x.rar", ...long)).toEqual([{ first: "x.rar", volumes: 102 }]);
    expect(sets("a.7z", "b.7z.002", "b.7z.001", "c.zip", "d.zip", "d.z01")).toEqual([
      { first: "a.7z", volumes: 1 },
      { first: "b.7z.001", volumes: 2 },
      { first: "c.zip", volumes: 1 },
      { first: "d.zip", volumes: 2 },
    ]);
  });

  it("nennt den Teil, der mittendrin oder am Anfang fehlt", () => {
    expect(sets("x.rar", "x.r00", "x.r02")[0]).toMatchObject({ missing: "x.r01" });
    expect(sets("x.part03.rar", "x.part02.rar")[0]).toMatchObject({ first: "x.part02.rar", missing: "x.part01.rar" });
    expect(sets("x.7z.001", "x.7z.003")[0]).toMatchObject({ missing: "x.7z.002" });
  });

  it("Namen, die sich nur in der Schreibung unterscheiden, sind zwei Archive", () => {
    expect(sets("Foo.zip", "foo.zip", "x.RAR", "x.R00")).toEqual([
      { first: "Foo.zip", volumes: 1 },
      { first: "foo.zip", volumes: 1 },
      { first: "x.RAR", volumes: 2 },
    ]);
  });

  it("auch zwanzigtausend Teile sind schnell sortiert", () => {
    const names = Array.from({ length: 20_000 }, (_, i) => `/a/x.part${String(i + 1).padStart(5, "0")}.rar`);
    const start = performance.now();
    expect(archiveSets(names)).toHaveLength(1);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("Teile ohne ihr Archiv und andere Dateien sind keins", () => {
    expect(sets("x.r05", "x.z01", "x.001", "x.mkv", "rar", ".rar")).toEqual([]);
  });

  it("der Pfad im Archiv führt zu Archiv und Ordner zurück", () => {
    const p = packedPath("/dl/Rel/x.part1.rar", "Subs/a.srt");
    expect(packedIn(p)).toEqual({ archive: "/dl/Rel/x.part1.rar", inner: "Subs/a.srt" });
    expect(folderOf(p)).toBe("/dl/Rel");
    expect(packedIn("/dl/x.rar!//y.zip!/a.mkv")).toEqual({ archive: "/dl/x.rar", inner: "y.zip!/a.mkv" });
    // A real folder of that name
    expect(packedIn("/dl/x.rar!/a.mkv")).toBeUndefined();
    expect(folderOf("/dl/x.rar!/a.mkv")).toBe("/dl/x.rar!");
    expect(packedIn("/dl/Mamma Mia!/a.mkv")).toBeUndefined();
    expect(folderOf("/dl/Mamma Mia!/a.mkv")).toBe("/dl/Mamma Mia!");
  });

  it("der Name des Archivs ohne Endung und Teilnummer", () => {
    expect(["a.b.part01.rar", "a.b.rar", "a.b.7z.001", "a.b.zip"].map(stemOf)).toEqual(["a.b", "a.b", "a.b", "a.b"]);
  });
});

describe("Name eines gepackten Videos", () => {
  const video = (archive: string, relative: string, alone = true) => ({ archive, relative, alone }) as PackedVideo;

  it("liest Name und Release-Ordner wie bei einer Datei, die daneben liegt", () => {
    const p = parsePacked("The.Matrix.1999.German.1080p.BluRay.x264-GRP", video("/dl/grp-mtrx.rar", "grp-mtrx.mkv"));
    expect(p).toMatchObject({ title: "The Matrix", year: 1999, kind: { value: "movie" } });
  });

  it("sagen beide nichts, zählt der Name des Archivs, aber nur für ein einzelnes Video", () => {
    const archive = "/dl/Dark.S01.German.1080p.WEB-GRP/dark.s01e03-grp.part1.rar";
    expect(parsePacked("Dark.S01.German.1080p.WEB-GRP", video(archive, "x9d8f7g.mkv"))).toMatchObject({ season: 1, episodes: [3] });
    expect(parsePacked("Dark.S01.German.1080p.WEB-GRP", video(archive, "x9d8f7g.mkv", false)).episodes).toEqual([]);
  });
});
