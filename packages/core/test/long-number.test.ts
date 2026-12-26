import { expect, it } from "vitest";
import { classify, matchAll } from "../src/index.ts";
import { parse } from "../src/parser/index.ts";
import type { EpisodeInfo, MetadataProvider } from "../src/types.ts";

async function match(file: string, title: string) {
  const all: EpisodeInfo[] = [];
  for (let s = 1; s <= 25; s++) for (let e = 1; e <= 60; e++) all.push({ season: s, episode: e });
  const provider: MetadataProvider = {
    name: "tmdb",
    searchMovie: async () => [],
    searchSeries: async (q) =>
      q.toLowerCase() === title.toLowerCase() ? [{ provider: "tmdb", id: "s", kind: "series", title, year: 2003, votes: 900 }] : [],
    details: async () => Promise.reject(new Error("not needed")),
    episodes: async (_, o) => all.filter((e) => o?.season === undefined || e.season === o.season),
  };
  const r = (await matchAll([{ key: file, parsed: parse(file) }], provider, { language: "en-US" })).get(file)!;
  return `${r.episodes.map((e) => `${e.season}x${e.episode}`).join("+") || "-"} ${classify(r.confidence)}`;
}
const R = "German.1080p.WEB.x264-GRP";

it.each([
  ["Mayday/Staffel 10/05. 1001 Nacht.mkv", "10x5 auto"],
  ["Mayday/Staffel 10/05 1001 Nacht.mkv", "10x5 auto"],
  ["Mayday/Staffel 10/05-Die 1001 Nacht.mkv", "10x5 auto"],
  ["Mayday/Staffel 10/05 - Route 1042 [12345678].mkv", "10x5 auto"],
  ["Mayday/Staffel 20/05 - Summer of 2042.mkv", "20x5 auto"],
  [`Mayday.S14.${R}/05.zimmer.1408.mkv`, "14x5 auto"],
  [`Mayday.S14.${R}/mayday.05.flug.1402.mkv`, "14x5 auto"],
])("die Folge steht vorn, die lange Zahl gehört zum Titel: %s", async (file, expected) => {
  expect(await match(file, "Mayday")).toBe(expected);
});

it.each([
  [`Mayday.S14E05.Flug.1402.${R}/mayday.flug.1402.mkv`],
  [`Mayday.S14E05.Flug.1402.${R}/grp-mayday-flug-1402.mkv`],
  [`Mayday.S14E05.${R}/flug.1402.mkv`],
])("die Nummer im Titel der Folge überstimmt den Ordner nicht: %s", async (file) => {
  expect(await match(file, "Mayday")).not.toMatch(/14x2/);
});

it.each(["Mayday/Staffel 10/Mayday 1001 Nacht.mkv", "Mayday/Staffel 14/Mayday Flug 1402.mkv", "Mayday/Staffel 20/Mayday Tokio 2042.mkv"])(
  "eine Zahl mitten im Titel läuft nicht von allein als Folge: %s",
  async (file) => expect(await match(file, "Mayday")).not.toMatch(/auto$/),
);

it.each([
  [`Mayday.S14.${R}/grp-mayday-1402.mkv`, "14x2 auto"],
  [`Mayday.S14.${R}/mayday.1402.1080p.mkv`, "14x2 auto"],
  ["Mayday/Staffel 14/Mayday 1402.mkv", "14x2 auto"],
])("direkt hinter dem Serientitel ist sie die Folge: %s", async (file, expected) => expect(await match(file, "Mayday")).toBe(expected));

it.each(["Artist/S14/Song 1402.mp3", "Staffel 14/Song 1402.mp3"])("Musik wird keine Folge: %s", (file) =>
  expect(parse(file).kind.value).not.toBe("episode"),
);

it("ein Titel, der nur wie eine Tonspur aussieht, bleibt", () => {
  expect(parse("DD51.2010.1080p.mkv").title).toBe("DD51");
});
