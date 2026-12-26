import { expect, it } from "vitest";
import { askEvidence, classify, matchAll, parse } from "../src/index.ts";
import type { MediaCandidate, MetadataProvider } from "../src/types.ts";

it("viele Filme gleichen Namens: auch der, der nicht mehr unter den Alternativen steht, macht das Jahr zur Frage", async () => {
  const years = [2020, 2011, 2012, 2013, 2014, 2015, 2016, 2020];
  const list: MediaCandidate[] = years.map((year, i) => ({
    provider: "tmdb",
    id: String(i),
    kind: "movie",
    title: "Alone",
    year,
    votes: 3000,
  }));
  const provider: MetadataProvider = {
    name: "tmdb",
    searchMovie: async () => list,
    searchSeries: async () => [],
    details: async () => Promise.reject(new Error("not needed")),
    episodes: async () => [],
  };
  const ask = async (file: string, title?: string) => {
    const parsed = parse(file);
    const own = (await matchAll([{ key: file, parsed }], provider)).get(file)!;
    return classify((await askEvidence(parsed, own, { alone: true, innerTitle: async () => title }, provider)).confidence);
  };
  expect(await ask("Alone.2020.1080p.mkv")).toBe("suggest");
  expect(await ask("Alone.1080p.mkv", "Alone (2020)")).toBe("suggest");
});
