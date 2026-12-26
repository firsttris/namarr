import { describe, expect, it } from "vitest";
import { askEvidence, assignParts, classify, type Evidence, isOpen, matchAll, parse } from "../src/index.ts";
import type { MediaCandidate, MetadataProvider } from "../src/types.ts";

type Known = MediaCandidate & { imdb: string };
const c = (kind: "movie" | "series", id: string, title: string, year: number, votes = 9000): Known => ({
  provider: "tmdb",
  id,
  imdb: `tt${id.padStart(7, "0")}`,
  kind,
  title,
  year,
  votes,
});

async function ask(file: string, list: Known[], evidence: Partial<Evidence>, auto?: number) {
  const plain = ({ imdb: _, ...rest }: Known) => rest;
  const find = (kind: string) => async (q: string) =>
    list.filter((x) => x.kind === kind && x.title.toLowerCase().startsWith(q.toLowerCase())).map(plain);
  const provider: MetadataProvider = {
    name: "tmdb",
    searchMovie: find("movie"),
    searchSeries: find("series"),
    details: async () => Promise.reject(new Error("not needed")),
    findById: async (kind, ids) => list.filter((x) => x.kind === kind && x.imdb === ids.imdb).map(plain)[0],
    // Season 1: 1-61, season 2: 62-77
    episodes: async () =>
      Array.from({ length: 77 }, (_, i) => ({ season: i < 61 ? 1 : 2, episode: i < 61 ? i + 1 : i - 60, absolute: i + 1 })),
  };
  const parsed = parse(file);
  assignParts([parsed]);
  const own = (await matchAll([{ key: file, parsed }], provider)).get(file)!;
  const say = (m: typeof own) =>
    `${m.best?.id}${m.episodes.map((e) => ` ${e.season}x${e.episode}`).join("")} ${classify(m.confidence, auto)}`;
  expect(isOpen(parsed, own, auto)).toBe(true);
  return { before: say(own), after: say(await askEvidence(parsed, own, { alone: true, ...evidence }, provider, { auto })) };
}
const nfo = (imdb: string) => ({ nfo: async () => ({ imdb, named: false }) });
const inner = (title: string) => ({ innerTitle: async () => title });

describe("falscher Titel von selbst", () => {
  it("zwei Filme gleichen Namens aus demselben Jahr: das Jahr in der Datei entscheidet nicht", async () => {
    const both = [c("movie", "1", "Pinocchio", 2022, 3000), c("movie", "2", "Pinocchio", 2022, 2500)];
    const named = await ask("Pinocchio.2022.1080p.mkv", both, {});
    expect(named.after).toBe("1 suggest");
    expect((await ask("Pinocchio.1080p.mkv", both, inner("Pinocchio (2022)"))).after).not.toMatch(/auto/);
  });

  it("zwei Serien gleichen Namens aus demselben Jahr, Titel im Ordner", async () => {
    const both = [c("series", "1", "Ghosts", 2021, 900), c("series", "2", "Ghosts", 2021, 800)];
    const file = "Ghosts.2021.S01.German.1080p.WEB.x264-GRP/grp-ghosts.s01e02.mkv";
    expect((await ask(file, both, inner("Ghosts S01E02"))).after).not.toMatch(/auto/);
  });

  it("das Jahr im Namen widerspricht dem Titel in der Datei", async () => {
    const list = [c("movie", "84", "Dune", 1984)];
    expect((await ask("Dune.1990.mkv", list, nfo("tt0000084"))).after).toBe("84 suggest");
    expect((await ask("Dune.1990.mkv", list, inner("Dune (1984)"))).after).toBe("84 suggest");
  });

  it("den Film genau dieses Jahres gibt es, die NFO nennt den vom Jahr danach", async () => {
    const both = [c("movie", "24", "Fight or Flight", 2024, 0), c("movie", "25", "Fight or Flight", 2025, 9000)];
    expect((await ask("Fight.or.Flight.2024.1080p.WEB.mkv", both, nfo("tt0000025"))).after).not.toMatch(/auto/);
  });

  it("eine durchgezählte Folge bleibt eine Annahme, auch wenn innen dieselbe Nummer steht", async () => {
    const file = "One.Piece.S02.German.1080p.WEB.x264-GRP/grp-onepiece.s02e70.mkv";
    const { before, after } = await ask(file, [c("series", "1", "One Piece", 1999)], inner("One Piece S02E70"));
    expect(before).toBe("1 2x9 suggest");
    expect(after).toBe("1 2x9 suggest");
  });

  it("niedrigere Schwelle: die NFO allein, gegen den Namen, läuft nicht", async () => {
    const list = [c("movie", "84", "Dune", 1984), c("movie", "76", "Rocky", 1976)];
    expect((await ask("Dune.1080p.mkv", list, nfo("tt0000076"), 0.8)).after).not.toMatch(/auto/);
  });

  it("niedrigere Schwelle: die NFO allein, der Name sagt nichts, läuft nicht", async () => {
    expect((await ask("a8f7d6b5c3.mkv", [c("movie", "76", "Rocky", 1976)], nfo("tt0000076"), 0.8)).after).not.toMatch(/auto/);
  });
});

it("ein fremder langer Titel in der Datei kostet keine Zeit", async () => {
  for (const t of [
    "1401 ".repeat(60),
    "a-".repeat(150),
    "S01E01".repeat(50),
    "(".repeat(300),
    "2010 - ".repeat(43),
    "x264-GRP - ".repeat(27),
    "01-02-".repeat(50),
    "tt1234567".repeat(33),
  ]) {
    const start = performance.now();
    await ask("Dune.mkv", [c("movie", "84", "Dune", 1984)], inner(t));
    expect(performance.now() - start, t.slice(0, 12)).toBeLessThan(200);
  }
});
