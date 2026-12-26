import { expect, it } from "vitest";
import { matchAll } from "../src/index.ts";
import { assignParts, parse } from "../src/parser/index.ts";
import type { MediaCandidate, MetadataProvider } from "../src/types.ts";

const c = (kind: "movie" | "series", title: string, year: number): MediaCandidate => ({
  provider: "tmdb",
  id: `${kind}:${title}`,
  kind,
  title,
  year,
  votes: 9000,
});
const films = [c("movie", "Rocky", 1976), c("movie", "Rocky II", 1979), c("movie", "Rocky Balboa", 2006), c("movie", "Dark", 2019)];
const shows = [c("series", "Dark", 2017)];

async function match(folder: string, files: string[]) {
  const find = (list: MediaCandidate[]) => async (q: string) => list.filter((x) => x.title.toLowerCase().startsWith(q.toLowerCase()));
  const provider: MetadataProvider = {
    name: "tmdb",
    searchMovie: find(films),
    searchSeries: find(shows),
    details: async () => Promise.reject(new Error("not needed")),
    episodes: async () => Array.from({ length: 10 }, (_, i) => ({ season: 1, episode: i + 1 })),
  };
  const keys = files.map((f) => `${folder}/${f}`);
  const parsed = keys.map((k) => parse(k));
  assignParts(parsed);
  const map = await matchAll(
    keys.map((key, i) => ({ key, parsed: parsed[i]! })),
    provider,
    { language: "en-US" },
  );
  return keys.map((k) => map.get(k)!.best?.id);
}
const R = "German.1080p.BluRay.x264-GRP";

it.each(["making.of.rocky.mkv", "interview.mkv", "grp-bonus.mkv"])("Extras im Ordner ohne Jahr sind nicht der Film: %s", async (file) => {
  // With the year in the folder's name it is an extra already.
  expect(await match(`Rocky.1976.${R}`, [file])).toEqual([undefined]);
  expect(await match(`Rocky.${R}`, [file])).toEqual([undefined]);
});

it("durchnummerierte Dateien im Ordner ohne Jahr werden nicht alle derselbe Film", async () => {
  expect(await match(`Dark.${R}`, ["01.mkv", "02.mkv", "03.mkv"])).not.toContain("movie:Dark");
});

it("eine Datei im Staffelordner darunter wird kein Film", async () => {
  expect(await match(`Dark.${R}/Staffel 1`, ["foo.mkv"])).not.toContain("movie:Dark");
});

it.each(["Rocky.Balboa.mkv", "Rocky.II.mkv", "grp-rocky2.mkv"])(
  "ein anderer Teil wird im Ordner ohne Jahr nicht als der erste vorgeschlagen: %s",
  async (file) => {
    expect(await match(`Rocky.${R}`, [file])).not.toContain("movie:Rocky");
  },
);
