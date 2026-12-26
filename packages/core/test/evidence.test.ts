import { expect, it, vi } from "vitest";
import {
  askEvidence,
  assignParts,
  BY_FINGERPRINT,
  BY_INNER_TITLE,
  BY_NFO,
  classify,
  type Evidence,
  imdbOfNfo,
  isOpen,
  matchAll,
  parse,
} from "../src/index.ts";
import type { ExternalIds, MediaCandidate, MetadataProvider } from "../src/types.ts";

const c = (kind: "movie" | "series", id: string, title: string, year: number, originalTitle?: string): MediaCandidate => ({ provider: "tmdb", id, kind, title, year, originalTitle, votes: 9000 }); // biome-ignore format: short
const known: Record<string, MediaCandidate> = {
  tt0087182: c("movie", "dune84", "Dune", 1984),
  tt1160419: c("movie", "dune21", "Dune", 2021),
  tt0075148: c("movie", "rocky", "Rocky", 1976),
  tt5675620: c("movie", "parasite", "Parasite", 2019, "Gisaengchung"),
  tt5753856: c("series", "dark", "Dark", 2017),
  tt11280740: c("series", "severance", "Severance", 2022),
};
const provider: MetadataProvider = {
  name: "tmdb",
  searchMovie: async (q) => search("movie", q),
  searchSeries: async (q) => search("series", q),
  details: async () => Promise.reject(new Error("not needed")),
  findById: async (kind, ids: ExternalIds) => (known[ids.imdb ?? ""]?.kind === kind ? known[ids.imdb!] : undefined),
  episodes: async () => Array.from({ length: 20 }, (_, i) => ({ season: 1 + Math.floor(i / 10), episode: 1 + (i % 10) })),
};
const search = (kind: string, q: string) =>
  Object.values(known).filter((x) => x.kind === kind && x.title.toLowerCase().startsWith(q.toLowerCase()));
const nfo =
  (imdb: string, named = false) =>
  async () => ({ imdb, named });
const says = (title: string) => async () => title;

async function ask(files: string | string[], evidence: Partial<Evidence>) {
  const inputs = [files].flat().map((key) => ({ key, parsed: parse(key) }));
  assignParts(inputs.map((i) => i.parsed));
  const results = await matchAll(inputs, provider);
  const { key, parsed } = inputs[0]!;
  const own = results.get(key)!;
  if (!isOpen(parsed, own)) return { decision: `not asked: ${own.best?.id} ${classify(own.confidence)}`, match: own };
  const match = await askEvidence(parsed, own, { alone: inputs.length === 1, ...evidence }, provider);
  const episodes = match.episodes.map((e) => ` ${e.season}x${e.episode}`).join("");
  return { decision: `${match.best?.id}${episodes} ${classify(match.confidence)}`, match };
}
const decision = async (...args: Parameters<typeof ask>) => (await ask(...args)).decision;

it.each([
  ["Dune.mkv", "tt0087182", "dune84 auto"],
  ["Dune.mkv", "tt1160419", "dune21 auto"],
  ["Gisaengchung.mkv", "tt5675620", "parasite auto"],
])("Name und NFO sind sich einig, das läuft von selbst: %s mit %s", async (file, id, expected) => {
  const { decision, match } = await ask(file, { nfo: nfo(id) });
  expect(decision).toBe(expected);
  expect(match.reasons).toContain(BY_NFO);
});

it.each([
  ["zeichensalat", "a8f7d6b5c3.mkv", "tt0075148", "rocky suggest"],
  ["ein ganz anderer Name", "Urlaub auf Sylt.mkv", "tt0075148", "rocky suggest"],
  ["der Name nennt ein anderes Jahr", "Dune.1990.mkv", "tt0087182", "dune84 suggest"],
  [
    "im Ordner des Films, der Dateiname sagt nichts dazu",
    "Rocky.1976.German.1080p.BluRay.x264-GRP/xyz-abc.mkv",
    "tt0075148",
    "rocky suggest",
  ],
])("die NFO allein gibt nur einen Vorschlag: %s", async (_, file, id, expected) => {
  expect(await decision(file, { nfo: nfo(id) })).toBe(expected);
});

it("eine NFO, die wie die Datei heißt, spricht für die Datei", async () => {
  expect(await decision("Rocky.1976.German.1080p.BluRay.x264-GRP/xyz-abc.mkv", { nfo: nfo("tt0075148", true) })).toBe("rocky auto");
});

it("zwei Dateien im Filmordner: niemand weiß, welche der Film ist, also wird nichts gefragt", async () => {
  const dir = "Rocky.1976.German.1080p.BluRay.x264-GRP";
  expect(await decision([`${dir}/xyz-abc.mkv`, `${dir}/xyz-def.mkv`], { nfo: nfo("tt0075148") })).toBe("not asked: rocky suggest");
});

it("die NFO einer Serie macht eine zweifelhafte Folge nicht sicher", async () => {
  const { match } = await ask("dark.203.mkv", { nfo: nfo("tt5753856") });
  expect(classify(match.confidence)).toBe("suggest");
});

it("die NFO meint eine Serie, die Datei ist ein Film: kein Treffer daraus", async () => {
  expect(await decision("Urlaub auf Sylt.mkv", { nfo: nfo("tt5753856") })).toMatch(/^undefined/);
});

it.each([
  ["Dune.mkv", "Dune (1984)", "dune84 auto"],
  ["Rocky.1976.German.1080p.BluRay.x264-GRP/xyz-abc.mkv", "Rocky", "rocky auto"],
  ["dark.203.mkv", "Dark S02E03", "dark 2x3 auto"],
])("der Titel in der Datei bestätigt den Namen: %s, innen %s", async (file, title, expected) => {
  const { decision, match } = await ask(file, { innerTitle: says(title) });
  expect(decision).toBe(expected);
  expect(match.reasons).toContain(BY_INNER_TITLE);
});

it.each([
  ["a8f7d6b5c3.mkv", "Rocky.1976.German.DL.1080p.BluRay.x264-GRP", "rocky suggest"],
  ["a8f7d6b5c3.mkv", "Severance S02E03", "severance 2x3 suggest"],
  ["a8f7d6b5c3.mkv", "Rocky", "undefined manual"],
  ["a8f7d6b5c3.mkv", "www.beste-filme.example", "undefined manual"],
  ["dark.203.mkv", "Dark S01E04", "dark 2x3 suggest"],
  ["dark.203.mkv", "Dark", "dark 2x3 suggest"],
])("der Titel in der Datei allein läuft nie von selbst: %s, innen %s", async (file, title, expected) => {
  expect(await decision(file, { innerTitle: says(title) })).toBe(expected);
});

it("steht innen nur noch einmal der Dateiname, ist das keine zweite Meinung", async () => {
  const before = (await ask("Dune.mkv", {})).decision;
  expect(await decision("Dune.mkv", { innerTitle: says("Dune") })).toBe(before);
  const long = "Dune.1080p.BluRay.x264-GRP.mkv";
  expect(await decision(long, { innerTitle: says("Dune.1080p.BluRay.x264-GRP") })).toBe((await ask(long, {})).decision);
});

it("neben weiteren Videos zählt der Titel nicht: bei einer Disc tragen ihn auch die Extras", async () => {
  expect(await decision("Rocky.1976.German.1080p.BluRay.x264-GRP/xyz-abc.mkv", { innerTitle: says("Rocky"), alone: false })).toBe(
    "rocky suggest",
  );
});

const film = { kind: "movie" as const, ids: { imdb: "tt0075148" } };
const folge = { kind: "series" as const, ids: { imdb: "tt5753856" }, season: 2, episode: 3 };
it.each([
  ["Rocky.1976.German.1080p.BluRay.x264-GRP/xyz-abc.mkv", film, "rocky auto"],
  ["dark.203.mkv", folge, "dark 2x3 auto"],
  ["a8f7d6b5c3.mkv", film, "rocky suggest"],
  ["a8f7d6b5c3.mkv", folge, "dark 2x3 suggest"],
  ["dark.204.mkv", folge, "dark 2x4 suggest"],
  // The name agrees with the show, but only one knows the episode
  ["Dark.mkv", folge, "dark 2x3 suggest"],
])("Fingerabdruck: %s", async (file, identity, expected) => {
  const { decision, match } = await ask(file, { fingerprint: async () => identity });
  expect(decision).toBe(expected);
  expect(match.reasons.includes(BY_FINGERPRINT)).toBe(!file.includes("204"));
});

it("NFO und Titel in der Datei sind sich einig, auch wenn der Name nichts sagt", async () => {
  expect(await decision("a8f7d6b5c3.mkv", { nfo: nfo("tt0075148"), innerTitle: says("Rocky (1976)") })).toBe("rocky auto");
});

it("widerspricht die NFO dem Namen, entscheidet danach nichts anderes mehr", async () => {
  const innerTitle = vi.fn(says("Rocky (1976)"));
  const { decision, match } = await ask("Rocky.1976.German.1080p.BluRay.x264-GRP/xyz-abc.mkv", { nfo: nfo("tt0087182"), innerTitle });
  expect(decision).toBe("dune84 suggest");
  expect(match.alternatives.map((a) => a.candidate.id)).toContain("rocky");
  expect(innerTitle).not.toHaveBeenCalled();
});

it("was der Name sicher sagt, wird nicht nachgefragt; danach nur, bis es sicher ist", async () => {
  expect(await decision("Rocky.1976.1080p.mkv", {})).toBe("not asked: rocky auto");
  const innerTitle = vi.fn(says("x"));
  await ask("Dune.mkv", { nfo: nfo("tt0087182"), innerTitle });
  expect(innerTitle).not.toHaveBeenCalled();
});

it("antwortet eine Quelle nicht, bleibt der Treffer des Namens", async () => {
  const fail = async () => Promise.reject(new Error("weg"));
  const before = (await ask("Dune.mkv", {})).match;
  expect((await ask("Dune.mkv", { nfo: fail, innerTitle: fail, fingerprint: fail })).match).toEqual(before);
});

it.each([
  ["https://www.imdb.com/title/tt0075148/", "tt0075148"],
  ["IMDb: http://imdb.com/title/tt0075148 | http://www.imdb.com/title/tt0075148/reference", "tt0075148"],
  ['<uniqueid type="imdb">tt0075148</uniqueid><actor>nm0000230</actor>', "tt0075148"],
  ["tt0075148 und tt0079817", undefined],
  ["kein Link, nur butt1234567", undefined],
])("die IMDb-Nummer in der NFO: %s", (text, id) => expect(imdbOfNfo(text)).toBe(id));
