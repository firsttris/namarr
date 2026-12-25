import { describe, expect, it, vi } from "vitest";
import { msg } from "../src/i18n.ts";
import {
  classify,
  DOUBLE_EPISODE,
  FOLDER_SHARED,
  groupInputs,
  jaroWinkler,
  KNOWN_TITLE,
  loadDetails,
  type MatchResult,
  matchAll,
  NO_MATCH,
  normalizeTitle,
  overridePattern,
  rank,
  resolveEpisodes,
  scoreCandidate,
  TITLE_FROM_FOLDER,
} from "../src/matcher/index.ts";
import { titleSimilarity } from "../src/matcher/similarity.ts";
import { parse } from "../src/parser/index.ts";
import type { EpisodeInfo, MediaCandidate, MetadataProvider } from "../src/types.ts";
import { FakeProvider, severance, severanceEpisodes } from "./helpers.ts";
import { text } from "./text.ts";

describe("Ähnlichkeit", () => {
  it("Jaro-Winkler Referenzwerte", () => {
    expect(jaroWinkler("martha", "marhta")).toBeCloseTo(0.961, 3);
    expect(jaroWinkler("dixon", "dicksonx")).toBeCloseTo(0.813, 3);
    expect(jaroWinkler("", "abc")).toBe(0);
    expect(jaroWinkler("abc", "abc")).toBe(1);
  });

  it("normalisiert Titel", () => {
    expect(normalizeTitle("The Lord of the Rings: The Two Towers")).toBe("lord of the rings the two towers");
    expect(normalizeTitle("Amélie")).toBe("amelie");
    expect(normalizeTitle("Fast & Furious")).toBe("fast and furious");
    expect(normalizeTitle("Die Straße")).toBe("strasse");
  });
});

describe("Schwellen", () => {
  it("ab 0,9 automatisch, 0,6 bis 0,9 Vorschlag, darunter manuell", () => {
    expect(classify(0.95)).toBe("auto");
    expect(classify(0.9)).toBe("auto");
    expect(classify(0.75)).toBe("suggest");
    expect(classify(0.59)).toBe("manual");
    expect(classify(0.85, 0.8)).toBe("auto");
  });
});

describe("Bewertung", () => {
  const dune2024: MediaCandidate = { provider: "tmdb", id: "693134", kind: "movie", title: "Dune: Part Two", year: 2024 };
  const dune2021: MediaCandidate = { provider: "tmdb", id: "438631", kind: "movie", title: "Dune", year: 2021 };

  it("Jahr entscheidet zwischen ähnlichen Titeln", () => {
    const parsed = parse("dune.part.two.2024.2160p.mkv");
    expect(scoreCandidate(parsed, dune2024)).toBeGreaterThan(scoreCandidate(parsed, dune2021));
    const { ranked, confidence } = rank(parsed, [dune2021, dune2024]);
    expect(ranked[0]!.candidate.id).toBe("693134");
    expect(confidence).toBeGreaterThan(0.9);
  });

  it("gleiche Titel senken die Confidence (The Office US/UK)", () => {
    const parsed = parse("The.Office.S03E05.720p.mkv");
    const us: MediaCandidate = { provider: "tmdb", id: "2316", kind: "series", title: "The Office", year: 2005 };
    const uk: MediaCandidate = { provider: "tmdb", id: "2996", kind: "series", title: "The Office", year: 2001 };
    const { confidence, reasons } = rank(parsed, [us, uk]);
    expect(confidence).toBeLessThan(0.9);
    expect(reasons.map((r) => text(r, "de"))).toContain("Mehrere Treffer mit gleichem Titel");
    expect(reasons.map((r) => text(r, "en"))).toContain("Several matches with the same title");
  });

  describe("gleichnamige Titel nach Bekanntheit", () => {
    const thisYear = new Date().getFullYear();
    const show = (id: string, title: string, year: number | undefined, votes?: number): MediaCandidate => ({
      provider: "tmdb",
      id,
      kind: "series",
      title,
      year,
      votes,
    });
    const film = (id: string, title: string, year: number, votes?: number): MediaCandidate => ({
      ...show(id, title, year, votes),
      kind: "movie",
    });
    const silo = show("125988", "Silo", 2023, 3018);

    it("der bekannte Titel gewinnt gegen unbekannte Namensvettern", () => {
      const parsed = parse("Silo.S03E05.German.DL.1080p.WEB.h264-GRP.mkv");
      const { ranked, confidence, reasons } = rank(parsed, [show("1", "Silo", 2017, 0), silo, show("2", "Silos", 2019, 3)]);
      expect(ranked[0]!.candidate.id).toBe("125988");
      expect(classify(confidence)).toBe("auto");
      // Also when it runs on its own: the preview shows what decided.
      expect(reasons).toEqual([KNOWN_TITLE]);
    });

    it("zwei bekannte Titel bleiben eine Frage", () => {
      const parsed = parse("Avatar.The.Last.Airbender.S01E03.1080p.mkv");
      const both = [show("1", "Avatar: The Last Airbender", 2005, 5313), show("2", "Avatar: The Last Airbender", 2024, 1430)];
      expect(classify(rank(parsed, both).confidence)).toBe("suggest");
    });

    it("ohne Stimmen der Quelle oder mit wenigen Stimmen auch", () => {
      const parsed = parse("Silo.S03E05.1080p.mkv");
      expect(classify(rank(parsed, [show("1", "Silo", 2023), show("2", "Silo", 2017)]).confidence)).toBe("suggest");
      expect(classify(rank(parsed, [show("1", "Silo", 2023, 60), show("2", "Silo", 2017, 0)]).confidence)).toBe("suggest");
    });

    it("eine Neuauflage ohne Stimmen bleibt eine Frage, solange der Name kein Jahr hat", () => {
      const both = [silo, show("9", "Silo", thisYear, 2)];
      expect(classify(rank(parse("Silo.S01E01.1080p.mkv"), both).confidence)).toBe("suggest");
      const remake = rank(parse(`Silo.${thisYear}.S01E01.1080p.mkv`), [silo, show("9", "Silo", thisYear, 12)]);
      expect(remake.ranked[0]!.candidate.id).toBe("9");
      expect(classify(remake.confidence)).toBe("auto");
      // Announced for later: cannot be the file.
      expect(classify(rank(parse("Silo.S01E01.1080p.mkv"), [silo, show("9", "Silo", thisYear + 1, 0)]).confidence)).toBe("auto");
    });

    it("ein unbekannter Film genau aus dem Jahr schlägt den bekannten vom Jahr daneben nicht", async () => {
      const movies = [film("1446823", "Fight or Flight", 2024, 3), film("1212855", "Fight or Flight", 2025, 458)];
      const file = "Fight.or.Flight.2024.German.DL.1080p.WEB.H264-GRP.mkv";
      const match = (await matchAll([{ key: file, parsed: parse(file) }], new FakeProvider({ movies }))).get(file)!;
      expect(match.best?.id).toBe("1212855");
      expect(classify(match.confidence)).toBe("suggest");
    });

    it("ein kaum bekannter Titel läuft nie von selbst, auch wenn er der einzige ist", async () => {
      const file = "The.Piano.Tuner.2025.German.DL.1080p.WEB.H264-GRP.mkv";
      const run = async (votes?: number) => {
        const provider = new FakeProvider({ movies: [film("1571662", "The Piano Tuner", 2025, votes)] });
        return (await matchAll([{ key: file, parsed: parse(file) }], provider)).get(file)!;
      };
      const match = await run(0);
      expect(classify(match.confidence)).toBe("suggest");
      expect(match.reasons.map((r) => text(r, "en"))).toContain("Hardly known title, another one may be meant");
      expect(classify((await run(40)).confidence)).toBe("auto");
      expect(classify((await run()).confidence)).toBe("auto");
    });

    it("ein nur ähnlicher Titel gewinnt nicht durch Bekanntheit", () => {
      const { ranked } = rank(parse("Freelancer.2023.1080p.mkv"), [film("1", "Freelance", 2023, 1238), film("2", "Freelancer", 2023, 0)]);
      expect(ranked[0]!.candidate.id).toBe("2");
    });
  });

  it("ohne passenden Kandidaten: Confidence 0", () => {
    const { confidence, reasons } = rank(parse("video_2024_final_v2.mp4"), [dune2021]);
    expect(confidence).toBe(0);
    expect(reasons).toEqual([NO_MATCH]);
  });

  it("Episodenzahl über der Anzahl der Serie wird bestraft", () => {
    const parsed = parse("[Grp] Show - 30.mkv");
    const short = { ...severance, title: "Show", episodeCount: 12 };
    const long = { ...severance, title: "Show", episodeCount: 50 };
    expect(scoreCandidate(parsed, short)).toBeLessThan(scoreCandidate(parsed, long));
  });
});

describe("Gruppierung und matchAll", () => {
  it("Serien mit verschiedenen Jahren sind verschiedene Gruppen", () => {
    const groups = (files: string[]) =>
      groupInputs(files.map((f) => ({ key: f, parsed: parse(f) }))).map((g) => [g.title, g.year, g.items.map((i) => i.key)]);
    expect(groups(["The.Office.2005.S01E01.mkv", "The.Office.2001.S01E01.mkv"])).toHaveLength(2);
    // Without a year: joins the only dated group of the show.
    expect(groups(["Severance.2022.S02E01.mkv", "Severance.S02E02.mkv"])).toEqual([
      ["Severance", 2022, ["Severance.2022.S02E01.mkv", "Severance.S02E02.mkv"]],
    ]);
    // But not a show whose name only starts the same.
    expect(groups(["Dark.S01E01.mkv", "Dark.Matter.2015.S01E01.mkv"])).toHaveLength(2);
  });

  it("lädt nur die Staffeln, die die Dateien nennen", async () => {
    const provider = new FakeProvider({ series: [severance], episodes: { "95396": severanceEpisodes } });
    const episodes = vi.spyOn(provider, "episodes");
    const files = ["Severance.S02E01.mkv", "Severance.S02E02.mkv"].map((f) => ({ key: f, parsed: parse(f) }));
    const results = await matchAll(files, provider);
    expect(episodes).toHaveBeenCalledTimes(1);
    expect(episodes.mock.calls[0]![1]).toMatchObject({ season: 2 });
    expect(results.get("Severance.S02E02.mkv")!.episodes).toEqual([severanceEpisodes.find((e) => e.season === 2 && e.episode === 2)]);
    // Without a season every season is needed.
    episodes.mockClear();
    await matchAll([{ key: "a", parsed: parse("Severance - 10.mkv") }], provider);
    expect(episodes.mock.calls[0]![1]).toMatchObject({ season: undefined });
  });

  it("mehrere Titel gleichzeitig, höchstens vier", async () => {
    let active = 0;
    let most = 0;
    const provider = new FakeProvider({ series: [severance], episodes: { "95396": severanceEpisodes } });
    const search = provider.searchSeries.bind(provider);
    provider.searchSeries = async (query: string) => {
      most = Math.max(most, ++active);
      await new Promise((r) => setTimeout(r, 10));
      active--;
      return search(query);
    };
    const titles = ["Severance", "Andor", "Dark", "Slow Horses", "Shogun", "Fallout"];
    const progress: number[] = [];
    const results = await matchAll(
      titles.map((t, i) => ({ key: String(i), parsed: parse(`${t}.S01E01.mkv`) })),
      provider,
      { onProgress: (done) => progress.push(done) },
    );
    expect(results.size).toBe(6);
    expect(results.get("0")!.best?.title).toBe("Severance");
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(4);
    expect(progress).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("ein bestätigter Treffer hebt den Parser-Abzug auf", async () => {
    const dune: MediaCandidate = { provider: "tmdb", id: "438631", kind: "movie", title: "Dune", year: 2021 };
    const provider = new FakeProvider({ movies: [dune], series: [severance], episodes: { "95396": severanceEpisodes } });
    const conf = async (file: string) => (await matchAll([{ key: "x", parsed: parse(file) }], provider)).get("x")!.confidence;
    // Clean title and year the source knows exactly: sure enough to run on its own.
    expect(await conf("Dune (2021).mkv")).toBeGreaterThanOrEqual(0.9);
    // Season folder and an episode that exists in it.
    expect(await conf("Severance/Staffel 2/03.mkv")).toBeGreaterThanOrEqual(0.9);
    // "203" could be an absolute number: stays below the threshold.
    expect(await conf("severance.203.mkv")).toBeLessThan(0.9);
  });

  const files = [
    "Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv",
    "Severance.S02E02.German.DL.1080p.WEB.h264-GRP.mkv",
    "Severance.S02E03.German.DL.1080p.WEB.h264-GRP.mkv",
    "severance.204-205.720p.mkv",
    "Severance/Staffel 2/06.mkv",
    "video_2024_final_v2.mp4",
  ].map((p) => ({ key: p, parsed: parse(p) }));

  it("gruppiert Dateien derselben Serie", () => {
    const groups = groupInputs(files);
    expect(groups.filter((g) => g.kind === "series")).toHaveLength(1);
    expect(groups.find((g) => g.kind === "series")!.items).toHaveLength(5);
  });

  it("sucht die Serie nur einmal und lädt Episoden einmal", async () => {
    const provider = new FakeProvider({ series: [severance], episodes: { "95396": severanceEpisodes } });
    const results = await matchAll(files, provider);
    expect(provider.calls.searchSeries).toBe(1);
    expect(provider.calls.episodes).toBe(1);

    const e1 = results.get(files[0]!.key)!;
    expect(e1.best?.id).toBe("95396");
    expect(e1.episodes.map((e) => e.title)).toEqual(["Hallo, Frau Cobel"]);
    expect(classify(e1.confidence)).toBe("auto");

    const double = results.get("severance.204-205.720p.mkv")!;
    expect(double.episodes.map((e) => e.episode)).toEqual([4, 5]);
    expect(double.reasons).toContain(DOUBLE_EPISODE);
    expect(classify(double.confidence)).toBe("suggest");

    expect(results.get("Severance/Staffel 2/06.mkv")!.episodes[0]?.title).toBe("Attila");
    expect(results.get("video_2024_final_v2.mp4")!.best).toBeUndefined();
  });

  it("fehlende Episode beim Anbieter senkt die Confidence", async () => {
    const provider = new FakeProvider({ series: [severance], episodes: { "95396": severanceEpisodes } });
    const input = [{ key: "x", parsed: parse("Severance.S02E09.1080p.mkv") }];
    const result = (await matchAll(input, provider)).get("x")!;
    expect(result.reasons.map((r) => text(r, "de"))).toContain("Episode nicht beim Anbieter gefunden");
    expect(classify(result.confidence)).not.toBe("auto");
  });

  it("gelernte Entscheidung mit Jahr: Doctor Who 1963 und 2005 bleiben getrennt", async () => {
    const classic: MediaCandidate = { provider: "tmdb", id: "121", kind: "series", title: "Doctor Who", year: 1963 };
    const modern: MediaCandidate = { provider: "tmdb", id: "57243", kind: "series", title: "Doctor Who", year: 2005 };
    const provider = new FakeProvider({ series: [classic, modern] });
    const pattern = (file: string) => overridePattern(parse(file))!;
    expect(pattern("Doctor.Who.2005.S01E01.mkv")).toBe("Doctor Who (2005)");
    const overrides = [
      { pattern: "Doctor Who (1963)", provider: "tmdb", externalId: "121" },
      { pattern: "Doctor Who (2005)", provider: "tmdb", externalId: "57243" },
    ];
    const best = async (file: string) => (await matchAll([{ key: "x", parsed: parse(file) }], provider, { overrides })).get("x")!.best?.id;
    expect(await best("Doctor.Who.2005.S01E01.mkv")).toBe("57243");
    expect(await best("Doctor.Who.1963.S01E01.mkv")).toBe("121");
    // A year no decision names: searched, not overridden.
    expect(
      (await matchAll([{ key: "x", parsed: parse("Doctor.Who.2023.S01E01.mkv") }], provider, { overrides })).get("x")!.overridden,
    ).toBe(false);
  });

  it("gespeicherte Entscheidung (Override) gewinnt", async () => {
    const other: MediaCandidate = { provider: "tmdb", id: "1", kind: "series", title: "Office Space Show" };
    const provider = new FakeProvider({ series: [other, severance], episodes: { "95396": severanceEpisodes } });
    const input = [{ key: "x", parsed: parse("Sev.S02E01.mkv") }];
    const result = (await matchAll(input, provider, { overrides: [{ pattern: "Sev", provider: "tmdb", externalId: "95396" }] })).get("x")!;
    expect(result.best?.id).toBe("95396");
    expect(result.confidence).toBe(1);
    expect(result.overridden).toBe(true);
    expect(provider.calls.searchSeries).toBe(0);
  });

  it("Override per Release-Gruppe mit Staffel-Versatz", async () => {
    const provider = new FakeProvider({ series: [severance], episodes: { "95396": severanceEpisodes } });
    const input = [{ key: "x", parsed: parse("Whatever.S01E03.1080p.WEB-ABC.mkv") }];
    const result = (
      await matchAll(input, provider, {
        overrides: [{ pattern: "group:ABC", provider: "tmdb", externalId: "95396", seasonOffset: 1 }],
      })
    ).get("x")!;
    expect(result.episodes[0]?.title).toBe("Wer ist lebendig?");
  });

  it("meldet Fortschritt pro Gruppe", async () => {
    const provider = new FakeProvider({ series: [severance], episodes: { "95396": severanceEpisodes } });
    const progress: number[] = [];
    await matchAll(files, provider, { onProgress: (done) => progress.push(done) });
    expect(progress).toEqual([1, 2]);
  });
});

describe("Titel aus dem Release-Ordner", () => {
  const damnation: MediaCandidate = { provider: "tmdb", id: "133121", kind: "movie", title: "Resident Evil: Damnation", year: 2012 };
  const vendetta: MediaCandidate = { provider: "tmdb", id: "400136", kind: "movie", title: "Resident Evil: Vendetta", year: 2017 };
  const castle: MediaCandidate = { provider: "tmdb", id: "62017", kind: "series", title: "The Man in the High Castle", year: 2015 };
  const castleEpisodes = [1, 2].map((episode) => ({ season: 3, episode, title: `Folge ${episode}` }));
  // Like TMDB: a hit needs every word of the query in the title.
  class StrictProvider extends FakeProvider {
    queries: string[] = [];
    private strict(list: MediaCandidate[], query: string) {
      this.queries.push(query);
      return list.filter((c) =>
        normalizeTitle(query)
          .split(" ")
          .every((w) => normalizeTitle(c.title).split(" ").includes(w)),
      );
    }
    override async searchMovie(query: string) {
      return this.strict([damnation, vendetta], query);
    }
    override async searchSeries(query: string) {
      return this.strict([castle], query);
    }
  }
  const run = async (files: string[]) => {
    const provider = new StrictProvider({ movies: [damnation, vendetta], series: [castle], episodes: { "62017": castleEpisodes } });
    const results = await matchAll(
      files.map((f) => ({ key: f, parsed: parse(f) })),
      provider,
    );
    return { provider, results: files.map((f) => results.get(f)!) };
  };

  it.each([
    ["Resident.Evil.Damnation.2012.German.DL.DTS.1080p.BluRay.x264-STARS/stars-resident.evil.damnation.1080p.mkv", "133121"],
    ["Resident.Evil.Vendetta.2017.German.DL.2160p.UHD.BluRay.x265-ENDSTATiON/endstation-residentevilvedetta-2160p.mkv", "400136"],
  ])("Film: %s", async (file, id) => {
    const [match] = (await run([file])).results;
    expect(match!.best?.id).toBe(id);
    expect(classify(match!.confidence)).toBe("auto");
    expect(match!.reasons).toContain(TITLE_FROM_FOLDER);
  });

  it("Folge: der Ordner bestätigt die Nummer der Datei", async () => {
    const dir = "The.Man.in.the.High.Castle.S03E01.Schmerzhafte.Verluste.German.DD+51.DL.1080p.AmazonUHD.x264-TVS";
    const [match] = (await run([`${dir}/tvs-tmithc-dd51-dl-18p-azuhd-x264-301.mkv`])).results;
    expect(match!.best?.id).toBe("62017");
    expect(match!.episodes).toEqual([castleEpisodes[0]]);
    expect(classify(match!.confidence)).toBe("auto");
  });

  it("Staffelordner: die Nummer kommt aus der Datei, der Ordner bestätigt die Staffel", async () => {
    const dir = "The.Man.in.the.High.Castle.S03.German.1080p.WEB.x264-TVS";
    const [sure, compact] = (await run([`${dir}/tvs-tmithc-s03e01.mkv`, `${dir}/tvs-tmithc-302.mkv`])).results;
    expect(sure!.episodes).toEqual([castleEpisodes[0]]);
    expect(classify(sure!.confidence)).toBe("auto");
    expect(compact!.episodes).toEqual([castleEpisodes[1]]);
    // "302" in a folder of season 3 is no guess.
    expect(classify(compact!.confidence)).toBe("auto");
  });

  it("widerspricht der Ordner der Folge, gilt die Datei", async () => {
    const [match] = (await run(["The.Man.in.the.High.Castle.S03E01.German.1080p-TVS/tvs-tmithc-s03e02.mkv"])).results;
    expect(match!.episodes).toEqual([castleEpisodes[1]]);
  });

  it("mehrere Dateien für denselben Film oder dieselbe Folge laufen nie von selbst, außer dem einen, der genau so abgekürzt ist", async () => {
    const movie = "Resident.Evil.Damnation.2012.German.1080p.BluRay.x264-STARS";
    const episode = "The.Man.in.the.High.Castle.S03E01.German.1080p.WEB.x264-TVS";
    const files = [`${movie}/stars-red.mkv`, `${movie}/stars-bonusfilm.mkv`, `${episode}/tvs-tmithc-a.mkv`, `${episode}/tvs-tmithc-b.mkv`];
    const [main, ...others] = (await run(files)).results;
    // "red": Resident Evil Damnation, and no other file is called like that.
    expect(classify(main!.confidence)).toBe("auto");
    for (const match of others) {
      expect(classify(match.confidence)).not.toBe("auto");
      expect(match.reasons).toContain(FOLDER_SHARED);
    }
  });

  it("nummerierte Hälften einer Folge sind zwei Ziele", async () => {
    const dir = "The.Man.in.the.High.Castle.S03E01.German.1080p.WEB.x264-TVS";
    for (const match of (await run([`${dir}/tvs-tmithc-cd1.mkv`, `${dir}/tvs-tmithc-cd2.mkv`])).results) {
      expect(match.best?.id).toBe("62017");
      expect(match.reasons).not.toContain(FOLDER_SHARED);
    }
  });

  it("auch neben einer Datei, die sich selbst zuordnet", async () => {
    const dir = "Resident.Evil.Damnation.2012.German.1080p.BluRay.x264-STARS";
    const [main, extra] = (await run([`${dir}/Resident.Evil.Damnation.2012.1080p.mkv`, `${dir}/making-of.mkv`])).results;
    expect(classify(main!.confidence)).toBe("auto");
    expect(classify(extra!.confidence)).not.toBe("auto");
  });

  it("ein Dateiname mit Treffer und ein Ordner ohne Release-Namen lösen keine zweite Suche aus", async () => {
    const own = await run(["Something.Else.2001.1080p-GRP/Resident.Evil.Damnation.2012.1080p.mkv"]);
    expect(own.results[0]!.best?.id).toBe("133121");
    expect(own.provider.queries).toHaveLength(1);
    const plain = await run(["Resident Evil Damnation/stars-red.1080p.mkv"]);
    expect(plain.results[0]!.best).toBeUndefined();
    expect(plain.provider.queries).toHaveLength(1);
  });
});

describe("Titel in der Sprache des Releases", () => {
  const titles = [
    { id: "675", year: 2007, en: "Harry Potter and the Order of the Phoenix", de: "Harry Potter und der Orden des Phönix" },
    { id: "350", year: 2006, en: "The Devil Wears Prada", de: "Der Teufel trägt Prada" },
    { id: "1022789", year: 2024, en: "Despicable Me 4", de: "Ich – Einfach unverbesserlich 4" },
  ];
  // Like TMDB: finds translated titles whatever the language, answers in the one asked for.
  class Translated extends FakeProvider {
    searches: [string, string | undefined][] = [];
    override async searchMovie(query: string, opts?: { language?: string }): Promise<MediaCandidate[]> {
      this.searches.push([query, opts?.language]);
      const words = (s: string) => normalizeTitle(s.replace(/ö/g, "oe")).split(" ");
      return titles
        .filter((t) => [t.en, t.de].some((title) => words(query).every((w) => words(title).includes(w))))
        .map((t) => ({ provider: "tmdb", id: t.id, kind: "movie", title: opts?.language?.startsWith("de") ? t.de : t.en, year: t.year }));
    }
  }
  const run = async (file: string, language = "en-US") => {
    const provider = new Translated({});
    const match = (await matchAll([{ key: "f", parsed: parse(file) }], provider, { language })).get("f")!;
    return { match, searches: provider.searches };
  };

  it.each([
    ["Harry.Potter.und.der.Orden.des.Phoenix.2007.German.DL.1080p.BluRay.x264-WARNER.mkv", "Harry Potter and the Order of the Phoenix"],
    ["Ich.Einfach.Unverbesserlich.4.2024.German.DL.2160p.WEB.H265-BALENCiAGA.mkv", "Despicable Me 4"],
    ["Der.Teufel.traegt.Prada.2006.German.DL.1080p.BluRay.x264-GRP.mkv", "The Devil Wears Prada"],
  ])("%s: erkannt, benannt in der eingestellten Sprache", async (file, title) => {
    const { match } = await run(file);
    expect(classify(match.confidence)).toBe("auto");
    expect(match.best?.title).toBe(title);
  });

  it("fragt nur nach, wenn der Titel in der eingestellten Sprache nicht reicht", async () => {
    expect((await run("The.Devil.Wears.Prada.2006.German.DL.1080p.mkv")).searches).toEqual([["The Devil Wears Prada", "en-US"]]);
    expect((await run("Der.Orden.2007.1080p.mkv")).searches).toHaveLength(1);
  });

  it("das Jahr zählt weiter", async () => {
    const { match } = await run("Harry.Potter.und.der.Orden.des.Phoenix.1999.German.1080p.mkv");
    expect(classify(match.confidence)).not.toBe("auto");
  });
});

describe("IDs aus dem Ordnernamen", () => {
  const ds9: MediaCandidate = { provider: "tvdb", id: "72073", kind: "series", title: "Star Trek: Deep Space Nine", year: 1993 };
  class ById extends FakeProvider {
    found: unknown[] = [];
    async findById(_kind: "movie" | "series", ids: { tvdb?: string }) {
      this.found.push(ids);
      return ids.tvdb === "72073" ? ds9 : undefined;
    }
  }

  it("die ID entscheidet ohne Suche, mit voller Sicherheit", async () => {
    const provider = new ById({ episodes: { "72073": [{ season: 1, episode: 7, title: "Q-Less" }] } });
    const files = [{ key: "a", parsed: parse("/tv/DS9 [tvdbid-72073]/Season 01/ds9.s01e07.mkv") }];
    const result = (await matchAll(files, provider)).get("a")!;
    expect(result).toMatchObject({ best: ds9, confidence: 1, episodes: [{ title: "Q-Less" }] });
    expect(text(result.reasons[0]!, "en")).toBe("ID from the folder name");
    expect(provider.calls.searchSeries).toBe(0);
  });

  it("passt keine ID, wird wie gewohnt gesucht", async () => {
    const provider = new ById({ series: [severance], episodes: { "95396": severanceEpisodes } });
    const files = [{ key: "a", parsed: parse("/tv/Severance [tvdbid-1]/Severance.S02E01.mkv") }];
    expect((await matchAll(files, provider)).get("a")!.best).toEqual(severance);
    expect(provider.calls.searchSeries).toBe(1);
  });
});

describe("Anbieter mit einem Eintrag pro Staffel (AniDB)", () => {
  const frieren2: MediaCandidate = {
    provider: "anidb",
    id: "18290",
    kind: "series",
    title: "Sousou no Frieren (2026)",
    seasonsAsEntries: true,
  };
  const provider = new FakeProvider({
    series: [frieren2],
    episodes: { "18290": [1, 2, 3, 4, 5].map((n) => ({ season: 1, episode: n, absolute: n, title: `Folge ${n}` })) },
  });

  it("S02E05 ist Folge 5 des gefundenen Eintrags, mit Hinweis zum Prüfen", async () => {
    const result = (await matchAll([{ key: "a", parsed: parse("Sousou.no.Frieren.S02E05.1080p.WEB.mkv") }], provider)).get("a")!;
    expect(result.episodes).toEqual([{ season: 1, episode: 5, absolute: 5, title: "Folge 5" }]);
    expect(result.confidence).toBeLessThanOrEqual(0.7);
    expect(text(result.reasons.at(-1)!, "de")).toContain("Staffel 2 ist beim Anbieter ein eigener Eintrag");
  });

  it("Staffel 1 bleibt unverändert", async () => {
    const result = (await matchAll([{ key: "a", parsed: parse("Sousou.no.Frieren.S01E03.1080p.WEB.mkv") }], provider)).get("a")!;
    expect(result.episodes[0]).toMatchObject({ episode: 3 });
    expect(result.reasons.join()).not.toContain("eigener Eintrag");
  });
});

describe("resolveEpisodes", () => {
  it("absolute Nummer über die Liste des Anbieters", () => {
    const parsed = parse("[SubsPlease] Severance - 10 (1080p).mkv");
    expect(resolveEpisodes(parsed, severanceEpisodes)[0]).toMatchObject({ season: 2, episode: 1 });
  });

  it("absolute Nummer ohne Angabe des Anbieters: durchzählen", () => {
    const parsed = parse("[SubsPlease] Severance - 2 (1080p).mkv");
    const withoutAbsolute = severanceEpisodes.map(({ absolute: _, ...e }) => e);
    expect(resolveEpisodes(parsed, withoutAbsolute)[0]).toMatchObject({ season: 2, episode: 1 });
  });

  it("Datum für Talkshows", () => {
    const parsed = parse("Show.2026.09.28.mkv");
    expect(resolveEpisodes(parsed, [{ season: 5, episode: 3, airDate: "2026-09-28" }])).toHaveLength(1);
  });
});

describe("Titel in anderer Schreibweise", () => {
  it("Umlaute zählen auch ausgeschrieben, ohne dass andere Titel gleich werden", () => {
    expect(titleSimilarity("Fuer immer", "Für immer")).toBe(1);
    expect(titleSimilarity("Fur immer", "Für immer")).toBe(1);
    expect(titleSimilarity("Smorrebrod", "Smørrebrød")).toBe(1);
    expect(titleSimilarity("Duell", "Dull")).toBeLessThan(1);
  });

  it("Schriften ohne lateinische Buchstaben bleiben unterscheidbar", () => {
    expect(normalizeTitle("進撃の巨人")).toBe("進撃の巨人");
    expect(titleSimilarity("進撃の巨人", "鬼滅の刃")).toBeLessThan(0.7);
    expect(normalizeTitle("!!!")).not.toBe(normalizeTitle("÷"));
    const groups = groupInputs(["進撃の巨人.S01E01.mkv", "鬼滅の刃.S01E01.mkv"].map((key) => ({ key, parsed: parse(key) })));
    expect(groups).toHaveLength(2);
  });
});

describe("Tausende Dateien", () => {
  it("andere Anfragen kommen zwischendurch dran", async () => {
    const inputs = Array.from({ length: 12_000 }, (_, i) => ({ key: String(i), parsed: parse(`Serie ${i % 6000} Nord.S01E01.mkv`) }));
    const provider = {
      name: "tmdb",
      searchSeries: async (title: string) => [{ provider: "tmdb", id: title, kind: "series", title }],
      episodes: async () => [{ season: 1, episode: 1 }],
    } as unknown as MetadataProvider;
    // Counts turns of the event loop, not milliseconds: a fast machine needs few of them, but never none
    let turns = 0;
    const turn = () => {
      turns++;
      next = setImmediate(turn);
    };
    let next = setImmediate(turn);
    const results = await matchAll(inputs, provider);
    clearImmediate(next);
    expect(results.get("5999")!.confidence).toBeGreaterThan(0.9);
    expect(turns).toBeGreaterThan(0);
  }, 20_000);
});

describe("Land im Seriennamen", () => {
  const office = (id: string, year: number, countries?: string[]): MediaCandidate => ({
    provider: "tmdb",
    id,
    kind: "series",
    title: "The Office",
    year,
    countries,
  });

  it("entscheidet, wenn die Quelle das Land nennt", () => {
    const { ranked, confidence } = rank(parse("The.Office.US.S01E01.mkv"), [office("uk", 2001, ["GB"]), office("us", 2005, ["US"])]);
    expect(ranked[0]!.candidate.id).toBe("us");
    expect(classify(confidence)).toBe("auto");
  });

  it("nennt die Quelle kein Land, bleibt es ein Vorschlag", () => {
    const { confidence } = rank(parse("The.Office.US.S01E01.mkv"), [office("uk", 2001), office("us", 2005)]);
    expect(classify(confidence)).not.toBe("auto");
    expect(classify(rank(parse("The.Office.US.S01E01.mkv"), [office("uk", 2001)]).confidence)).not.toBe("auto");
  });
});

describe("Folgen mit doppeldeutiger Nummer", () => {
  const long: EpisodeInfo[] = [1, 2].flatMap((season) =>
    Array.from({ length: 12 }, (_, i) => ({ season, episode: i + 1, absolute: (season - 1) * 12 + i + 1 })),
  );
  const at = (name: string) => resolveEpisodes(parse(name), long).map((e) => `${e.season}x${e.episode}`);

  it("E20 ohne Staffel zählt durch, S02E20 nur innerhalb der genannten Staffel", () => {
    expect(at("Show.E20.German.mkv")).toEqual(["2x8"]);
    expect(at("Show.S02E20.mkv")).toEqual(["2x8"]);
    expect(at("Show.S01E20.mkv")).toEqual([]);
    expect(at("Show.S02E05.mkv")).toEqual(["2x5"]);
  });

  it("fehlt der Quelle die letzte Folge einer Staffel, ist es keine andere", async () => {
    const list = [26, 29].flatMap((n, s) =>
      Array.from({ length: n }, (_, i) => ({ season: s + 1, episode: i + 1, absolute: s * 26 + i + 1 })),
    );
    expect(resolveEpisodes(parse("Hannah.Montana.S02E30.German.mkv"), list)).toEqual([]);
    expect(resolveEpisodes(parse("Hannah.Montana.S02E29.German.mkv"), list)).toHaveLength(1);
    // The folder made it season 2, the file counts on
    expect(resolveEpisodes(parse("Show/Staffel 2/Show - 30.mkv"), list)).toMatchObject([{ season: 2, episode: 4 }]);
    const show: MediaCandidate = { provider: "tmdb", id: "1", kind: "series", title: "Hannah Montana", year: 2006 };
    const key = "Hannah.Montana.S02E30.German.mkv";
    const provider = new FakeProvider({ series: [show], episodes: { "1": list } });
    const result = (await matchAll([{ key, parsed: parse(key) }], provider)).get(key)!;
    expect(result.episodes).toEqual([]);
    expect(classify(result.confidence)).not.toBe("auto");
    expect(result.reasons).toContain(msg("matcher_reason_episodeNotFound"));
  });

  it("eine durchgezählte Folge ist nie automatisch", async () => {
    const show: MediaCandidate = { provider: "tmdb", id: "1", kind: "series", title: "Langläufer", year: 2010 };
    const provider = new FakeProvider({ series: [show], episodes: { "1": long } });
    for (const key of ["Langläufer.S02E20.mkv", "Langläufer.E20.mkv"]) {
      const result = (await matchAll([{ key, parsed: parse(key) }], provider)).get(key)!;
      expect(result.episodes[0]).toMatchObject({ season: 2, episode: 8 });
      expect(classify(result.confidence)).toBe("suggest");
      expect(result.reasons).toContain(msg("matcher_reason_absoluteNumber"));
    }
  });
});

describe("Eintrag pro Staffel, Staffel im Namen", () => {
  it("heißt der Eintrag wie die Datei, ist nichts geraten", async () => {
    const entry = (id: string, title: string, year: number): MediaCandidate => ({
      provider: "anidb",
      id,
      kind: "series",
      title,
      year,
      seasonsAsEntries: true,
    });
    const provider = new FakeProvider({
      series: [entry("1", "Oshi no Ko", 2023), entry("2", "Oshi no Ko 2nd Season", 2024)],
      episodes: { "2": [{ season: 1, episode: 3, absolute: 3 }] },
    });
    const key = "[SubsPlease] Oshi no Ko 2nd Season - 03 (1080p).mkv";
    const result = (await matchAll([{ key, parsed: parse(key) }], provider)).get(key)!;
    expect(result.best?.id).toBe("2");
    expect(result.episodes[0]).toMatchObject({ episode: 3 });
    expect(classify(result.confidence)).toBe("auto");
  });
});

describe("Titel aus dem Ordner", () => {
  it("bestätigt der Dateiname ihn nicht, bleibt es ein Vorschlag mit Grund", async () => {
    const movie: MediaCandidate = { provider: "tmdb", id: "1", kind: "movie", title: "Inception", year: 2010 };
    const provider = new FakeProvider({ movies: [movie] });
    const match = async (key: string) => (await matchAll([{ key, parsed: parse(key) }], provider)).get(key)!;
    const guessed = await match("Inception (2010)/title_t00.mkv");
    expect(classify(guessed.confidence)).toBe("suggest");
    expect(text(guessed.reasons.at(-1)!, "de")).toContain("aus dem Ordner");
    expect(classify((await match("Inception (2010)/Inception.mkv")).confidence)).toBe("auto");
  });
});

describe("Details nachladen", () => {
  const match = (id: string): MatchResult => ({
    best: { provider: "tmdb", id, kind: "movie", title: `Film ${id}` },
    episodes: [],
    alternatives: [],
    confidence: 1,
    reasons: [],
  });
  const source = (details: MetadataProvider["details"]) => ({ name: "tmdb", details }) as MetadataProvider;

  it("fragt einmal pro Titel; wer keine Antwort bekam, wird vermerkt und beim nächsten Mal wieder gefragt", async () => {
    const asked: string[] = [];
    let down = true;
    const provider = source(async (_kind, id, opts) => {
      asked.push(`${id}${opts?.full ? " full" : ""}`);
      if (down && id === "2") throw new Error("fetch failed");
      return { ...match(id).best!, details: { collection: `Reihe ${id}` } };
    });
    const files = [match("1"), match("1"), match("2")];
    const errors: string[] = [];
    await loadDetails(files, provider, { full: true, onError: (_e, title) => errors.push(title) });
    expect(asked.sort()).toEqual(["1 full", "2 full"]);
    expect(files.map((f) => f.best!.details?.collection)).toEqual(["Reihe 1", "Reihe 1", undefined]);
    expect(files.map((f) => Boolean(f.detailsFailed))).toEqual([false, false, true]);
    expect(errors).toEqual(["Film 2"]);
    down = false;
    await loadDetails(files, provider, { full: true });
    expect(files[2]).toMatchObject({ best: { details: { collection: "Reihe 2" } } });
    expect(files[2]!.detailsFailed).toBeUndefined();
    expect(asked).toHaveLength(3);
  });

  it("einen Titel, den es bei der Quelle nicht mehr gibt, fragt es nicht noch einmal", async () => {
    const files = [match("1")];
    await loadDetails(
      files,
      source(() => Promise.reject(Object.assign(new Error("gone"), { status: 404 }))),
      { full: true },
    );
    expect(files[0]).toMatchObject({ best: { details: {}, ids: {} } });
    expect(files[0]!.detailsFailed).toBeUndefined();
  });

  it("eine stumme Quelle hält nicht auf, und eine tote wird nicht für jeden Titel gefragt", async () => {
    const silent = [match("1")];
    await loadDetails(
      silent,
      source(() => new Promise(() => {})),
      { full: true, stalledMs: 20 },
    );
    expect(silent[0]!.detailsFailed).toBe("noAnswer");
    let asked = 0;
    const many = Array.from({ length: 200 }, (_, i) => match(String(i)));
    await loadDetails(
      many,
      source(async () => Promise.reject(new Error(String(++asked)))),
      { full: true },
    );
    expect(asked).toBeLessThan(20);
    expect(many.every((m) => m.detailsFailed)).toBe(true);
  });

  it("einzelne Fehler zwischen Antworten halten den Rest nicht auf", async () => {
    let asked = 0;
    const many = Array.from({ length: 60 }, (_, i) => match(String(i)));
    const provider = source(async (_kind, id) => {
      asked++;
      if (Number(id) % 3 !== 2) throw new Error("fetch failed");
      return match(id).best!;
    });
    await loadDetails(many, provider, { full: true });
    expect(asked).toBe(60);
    expect(many.filter((m) => m.best!.details)).toHaveLength(20);
  });

  it("fragt keine andere Quelle nach der ID", async () => {
    const files = [match("1")];
    await loadDetails(files, { ...source(async () => match("1").best!), name: "tvdb" } as MetadataProvider, { full: true });
    expect(files[0]!.detailsFailed).toBe("noAnswer");
  });
});
