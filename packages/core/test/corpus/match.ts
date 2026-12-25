import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { classify, matchAll, normalizeTitle } from "../../src/matcher/index.ts";
import { parse } from "../../src/parser/index.ts";
import type { EpisodeInfo, MediaCandidate, MetadataProvider } from "../../src/types.ts";

type Entry = Omit<MediaCandidate, "provider"> & { episodes?: number[]; german?: string };
export type MatchCase = { name: string; expect: string; language?: string };

const file = parseYaml(readFileSync(new URL("./matches.yaml", import.meta.url), "utf8")) as { catalogue: Entry[]; cases: MatchCase[] };
export const matchCases = file.cases;

const words = (s: string) =>
  normalizeTitle(s.replace(/[äöü]/g, (c) => ({ ä: "ae", ö: "oe", ü: "ue" })[c]!))
    .split(" ")
    .filter((w) => w !== "the");

/** Answers like a source: every title that shares a word with the query, episodes with absolute numbers. */
const source: MetadataProvider = {
  name: "tmdb",
  searchMovie: async (q, opts) => search("movie", q, opts?.language),
  searchSeries: async (q, opts) => search("series", q, opts?.language),
  details: async () => Promise.reject(new Error("not needed")),
  episodes: async (id, opts) => {
    const out: EpisodeInfo[] = [];
    for (const [i, count] of (file.catalogue.find((c) => c.id === id)?.episodes ?? []).entries()) {
      for (let e = 1; e <= count; e++) out.push({ season: i + 1, episode: e, absolute: out.length + 1 });
    }
    return opts?.season === undefined ? out : out.filter((e) => e.season === opts.season);
  },
};

function search(kind: "movie" | "series", query: string, language?: string): MediaCandidate[] {
  const wanted = words(query);
  return file.catalogue
    .filter(
      (c) => c.kind === kind && [c.title, c.originalTitle ?? "", c.german ?? ""].some((t) => words(t).some((w) => wanted.includes(w))),
    )
    .map(({ episodes: _, german, ...c }) => ({ ...c, title: (language?.startsWith("de") && german) || c.title, provider: "tmdb" }));
}

/** The match of one name in the form of the corpus: `dark S02E03 auto`. */
export async function matchOf(name: string, language?: string): Promise<string> {
  const result = (await matchAll([{ key: name, parsed: parse(name) }], source, { language })).get(name)!;
  const two = (n: number) => String(n).padStart(2, "0");
  const [first, last] = [result.episodes[0], result.episodes.at(-1)];
  const episode =
    first && last ? `S${two(first.season)}E${two(first.episode)}${first === last ? "" : `-E${two(last.episode)}`}` : undefined;
  return [result.best?.id, episode, classify(result.confidence)].filter(Boolean).join(" ");
}
