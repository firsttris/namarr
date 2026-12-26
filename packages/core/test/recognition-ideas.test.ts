import { describe, expect, it } from "vitest";
import {
  classify,
  FOLDER_SHARED,
  formatPath,
  KNOWN_TITLE,
  type MatchResult,
  matchAll,
  normalizeTitle,
  PRESETS,
  TITLE_FROM_FOLDER,
} from "../src/index.ts";
import { assignParts, parse } from "../src/parser/index.ts";
import type { EpisodeInfo, MediaCandidate, MetadataProvider } from "../src/types.ts";

type Entry = Omit<MediaCandidate, "provider"> & { german?: string; seasons?: number[] };
const year = new Date().getFullYear();

/** Answers like TMDB: every word of the query has to be in a title, whatever its language. */
function source(list: Entry[], failing?: (query: string, language?: string) => boolean) {
  const asked: string[] = [];
  const search = (kind: string) => async (query: string, opts?: { language?: string }) => {
    asked.push(`${opts?.language}: ${query}`);
    if (failing?.(query, opts?.language)) throw new Error("weg");
    const words = (s: string) => normalizeTitle(s).split(" ");
    return list
      .filter((c) => c.kind === kind && [c.title, c.german ?? ""].some((t) => words(query).every((w) => words(t).includes(w))))
      .map(({ german, seasons: _, ...c }) => ({ ...c, provider: "tmdb", title: opts?.language === "de" && german ? german : c.title }));
  };
  const provider: MetadataProvider = {
    name: "tmdb",
    searchMovie: search("movie"),
    searchSeries: search("series"),
    details: async () => Promise.reject(new Error("not needed")),
    episodes: async (id) =>
      (list.find((c) => c.id === id)?.seasons ?? []).flatMap((n, i): EpisodeInfo[] =>
        Array.from({ length: n }, (_, e) => ({ season: i + 1, episode: e + 1, title: `T${e + 1}` })),
      ),
  };
  return { provider, asked };
}

const film = (id: string, title: string, y: number | undefined, votes?: number, german?: string): Entry => ({
  id,
  kind: "movie",
  title,
  year: y,
  votes,
  german,
});
const show = (id: string, title: string, y: number | undefined, votes?: number, seasons = [10, 10]): Entry => ({
  id,
  kind: "series",
  title,
  year: y,
  votes,
  seasons,
});

async function run(files: string[], list: Entry[], failing?: Parameters<typeof source>[1]) {
  const { provider, asked } = source(list, failing);
  const parsed = files.map((f) => parse(f));
  assignParts(parsed);
  const map = await matchAll(
    files.map((key, i) => ({ key, parsed: parsed[i]! })),
    provider,
    { language: "en-US" },
  );
  return { results: files.map((f) => map.get(f)!), asked };
}
const decision = (m: MatchResult) => [m.best?.id, classify(m.confidence)];
const only = async (file: string, list: Entry[]) => (await run([file], list)).results[0]!;

describe("bekannte Titel und ihre Namensvettern", () => {
  it("zwei bekannte Titel bleiben eine Frage, auch bei großem Abstand", async () => {
    const both = [show("big", "Skins", 2007, 30000), show("small", "Skins", 2011, 150)];
    expect(classify((await only("Skins.S01E05.1080p.mkv", both)).confidence)).toBe("suggest");
  });

  it.each([
    [0, 0],
    [1, 0],
    [2, 20],
    [3, 20],
  ])("eine Neuauflage von vor %s Jahren mit %s Stimmen bleibt eine Frage, mit Jahr im Namen nicht", async (age, votes) => {
    const both = [show("old", "Silo", 1990, 3000), show("new", "Silo", year - age, votes)];
    expect(classify((await only("Silo.S01E05.1080p.mkv", both)).confidence)).toBe("suggest");
    expect(decision(await only("Silo.1990.S01E05.1080p.mkv", both))).toEqual(["old", "auto"]);
    expect(decision(await only(`Silo.${year - age}.S01E05.1080p.mkv`, both))).toEqual(["new", "auto"]);
  });

  it("wer nach zwei Jahren noch keine Stimmen hat, ist keine Neuauflage, die jemand meint", async () => {
    const both = [show("old", "Sherlock", 2010, 6993), show("new", "SHErlock", year - 2, 4)];
    expect(decision(await only("Sherlock.S01E05.1080p.mkv", both))).toEqual(["old", "auto"]);
  });

  it.each([
    ["Mulan", 1998, 10917, 9, "auto"],
    ["Ballerina", 2025, 3232, 0, "auto"],
    ["Old School", 2003, 2281, 0, "auto"],
    ["Halbwegs", 2003, 900, 0, "suggest"],
    ["Zweifel", 2003, 5000, 60, "suggest"],
  ])("zwei Filme aus demselben Jahr, %s (%s) mit %s und %s Stimmen: %s", async (title, y, known, other, expected) => {
    const both = [film("other", title, y, other), film("known", title, y, known)];
    expect(decision(await only(`${title.replace(" ", ".")}.${y}.German.1080p.BluRay.x264-GRP.mkv`, both))).toEqual(["known", expected]);
  });

  it("hat nur der unbekannte Film das Jahr im Namen, hilft auch Berühmtheit nicht", async () => {
    const both = [film("short", "Fight or Flight", 2024, 0), film("known", "Fight or Flight", 2025, 90000)];
    expect(classify((await only("Fight.or.Flight.2024.1080p.WEB.H264-GRP.mkv", both)).confidence)).not.toBe("auto");
  });

  it("gegen das Jahr im Namen entscheiden Stimmen nie allein", async () => {
    const both = [film("unknown", "Heat", 1995, 0), film("known", "Heat", 1995, 700)];
    const undated = await only("Heat.German.1080p.BluRay.x264-GRP.mkv", both);
    expect(classify(undated.confidence)).not.toBe("auto");
    expect(undated.reasons).not.toContain(KNOWN_TITLE);
    const dated = await only("Heat.1995.German.1080p.BluRay.x264-GRP.mkv", both);
    // Both are of 1995: the known one is the proposal, the user decides.
    expect(decision(dated)).toEqual(["known", "suggest"]);
    expect(dated.reasons).toContain(KNOWN_TITLE);
    const series = [show("unknown", "Silo", 2015, 0), show("known", "Silo", 2015, 300)];
    expect(decision(await only("Silo.2015.S01E05.1080p.mkv", series))).toEqual(["known", "suggest"]);
  });

  it("passt das Jahr im Namen nur zum bekannten Titel, läuft er", async () => {
    const both = [film("unknown", "Heat", 1996, 0), film("known", "Heat", 1995, 7000)];
    expect(decision(await only("Heat.1995.German.1080p.BluRay.x264-GRP.mkv", both))).toEqual(["known", "auto"]);
  });

  it("die bekannte Serie muss die Folge haben", async () => {
    const both = [show("known", "Silo", 2015, 3000, [10]), show("unknown", "Silo", 2010, 1, [10, 10, 10])];
    expect(decision(await only("Silo.S01E05.1080p.mkv", both))).toEqual(["known", "auto"]);
    expect(classify((await only("Silo.S03E05.1080p.mkv", both)).confidence)).not.toBe("auto");
  });

  it("nennt der Name das Jahr der unbekannten Serie, läuft die bekannte nicht von selbst", async () => {
    const both = [show("known", "Silo", 2015, 3000), show("unknown", "Silo", 2014, 1)];
    expect(classify((await only("Silo.2014.S01E05.1080p.mkv", both)).confidence)).toBe("suggest");
  });

  it("Quellen ohne Stimmen fragen wie bisher", async () => {
    const both = [show("a", "Silo", 2015), show("b", "Silo", 2010)];
    const match = await only("Silo.S01E05.1080p.mkv", both);
    expect(classify(match.confidence)).toBe("suggest");
    expect(match.reasons).not.toContain(KNOWN_TITLE);
  });

  it("eine ganz neue Serie ohne Stimmen läuft, wenn es die Folge gibt; ein Film ohne Stimmen wartet", async () => {
    expect(decision(await only("Neuland.S01E05.1080p.mkv", [show("n", "Neuland", year, 0)]))).toEqual(["n", "auto"]);
    expect(decision(await only("Neuland.S01E15.1080p.mkv", [show("n", "Neuland", year, 0)]))).toEqual(["n", "suggest"]);
    expect(decision(await only(`Neuland.${year}.1080p.mkv`, [film("n", "Neuland", year, 0)]))).toEqual(["n", "suggest"]);
  });

  it("der Titel mit dem als Sprache gelesenen Wort bleibt im Rennen", async () => {
    const both = [show("lesson", "The Good", 2005, 5000), show("german", "The Good German", 2006, 10)];
    expect(decision(await only("The.Good.German.S01E05.1080p.mkv", both))).not.toEqual(["lesson", "auto"]);
  });
});

describe("Titel aus dem Release-Ordner", () => {
  const castle = show("castle", "The Man in the High Castle", 2015, undefined, [10, 10, 10]);
  const dune = film("dune", "Dune", 2021);

  it.each(["Downloads", "Filme 2021 1080p", "Neue Filme 2021 1080p", "Staffel 1", "Serien.S01.1080p", "Meine Sammlung"])(
    "der Ordner %s ist kein Titel",
    async (dir) => {
      const names = ["Downloads", "Filme", "Neue Filme", "Staffel", "Serien", "Meine Sammlung"];
      const { results, asked } = await run(
        [`${dir}/xyz-abc.s01e02.mkv`, `${dir}/xyz-film.mkv`],
        names.flatMap((n) => [film(`f-${n}`, n, 2021), show(`s-${n}`, n, 2021)]),
      );
      for (const r of results) expect(r.best).toBeUndefined();
      expect(asked.filter((a) => names.some((n) => a.endsWith(`: ${n}`)))).toEqual([]);
    },
  );

  it("zwei verschiedene Videos in einem Release-Ordner werden nicht beide der Film", async () => {
    const dir = "Dune.2021.German.1080p.BluRay.x264-GRP";
    for (const names of [
      ["a8f7d6b5c3.mkv", "b7e6c5d4a3.mkv"],
      ["grp-dune.mkv", "grp-dune2.mkv"],
      ["grp-dune.mkv", "grp-duneb.mkv"],
      ["grp-dune.720p.mkv", "grp-dune.1080p.mkv"],
    ]) {
      const { results } = await run(
        names.map((n) => `${dir}/${n}`),
        [dune],
      );
      for (const r of results) expect(classify(r.confidence)).not.toBe("auto");
      expect(results.some((r) => r.reasons.includes(FOLDER_SHARED))).toBe(true);
    }
    // The one with the full name stays sure.
    const { results } = await run([`${dir}/Dune.2021.1080p.mkv`, `${dir}/a8f7d6b5c3.mkv`], [dune]);
    expect(results.map((r) => classify(r.confidence))).toEqual(["auto", "suggest"]);
  });

  it.each([
    ["The.Devil.Wears.Prada.2006", "The Devil Wears Prada", "grp-tdwp-1080p.mkv", "grp-tdwp.bonusfilm-1080p.mkv"],
    ["Dune.2021", "Dune", "grp-dune.mkv", "Bonusfilm.mkv"],
  ])("%s: der genau so abgekürzte Hauptfilm bleibt sicher, der Bonusfilm daneben wartet", async (name, title, main, bonus) => {
    const dir = `${name}.German.1080p.BluRay.x264-GRP`;
    const { results } = await run([`${dir}/${main}`, `${dir}/${bonus}`], [film("m", title, Number(name.slice(-4)), 9000)]);
    expect(results.map(decision)).toEqual([
      ["m", "auto"],
      ["m", "suggest"],
    ]);
    expect(results.map((r) => r.reasons.includes(FOLDER_SHARED))).toEqual([false, true]);
  });

  it.each([
    ["Mein.Nachbar.Totoro.1988", "RSG", "rsg-totoro-1080p.mkv", "auto"],
    ["Lawrence.von.Arabien.1962", "DETAiLS", "d-lawrence-1080p.mkv", "auto"],
    ["The.Big.Short.2015", "UNFIrED", "unfired-bigshort-x265.mkv", "auto"],
    ["The.Big.Short.2015", "UNFIrED - example org", "unfired-bigshort-x265.mkv", "auto"],
    ["The.Big.Short.2015", "UNFIrED", "x-bigshort-x265.mkv", "suggest"],
    ["The.Big.Short.2015", "UNFIrED", "unfired-igshort-x265.mkv", "suggest"],
    ["The.Big.Short.2015", "UNFIrED", "unfired-bigshort2-x265.mkv", "suggest"],
    ["Das.grosse.Interview.2015", "GRP", "grp-interview.mkv", "suggest"],
  ])("Film %s-%s/%s: %s", async (name, group, file, expected) => {
    const title = name.slice(0, -5).replaceAll(".", " ");
    const movie = film("m", title, Number(name.slice(-4)), 9000);
    expect(decision(await only(`${name}.German.1080p.BluRay.x264-${group}/${file}`, [movie]))).toEqual(["m", expected]);
  });

  it.each(["S02E01", "S02"])("die Gruppe steht abgekürzt oder mit Punkt vor der Serie, Ordner mit %s", async (number) => {
    for (const [name, group, file] of [
      ["Hannibal", "RIPLEY", "r-hannibal.s02e01-1080p.mkv"],
      ["Shameless", "iNTENTiON", "itn-shameless.s02e01.1080p.mkv"],
      ["Der.Prinz.von.Bel.Air", "TVARCHiV", "tvarchiv.der.prinz.von.bel.air.s02e01-1080.mkv"],
      ["Brennende.Jungfrau.Herz", "4SJ - example org", "4sj-bjh-1080p-s02e01.mkv"],
    ] as const) {
      const path = `${name}.${number}.German.1080p.WEB.x264-${group}/${file}`;
      const match = await only(path, [show("s", name.replaceAll(".", " "), 2013, 900)]);
      expect([path, ...decision(match)]).toEqual([path, "s", "auto"]);
      expect(match.episodes[0]).toMatchObject({ season: 2, episode: 1 });
    }
  });

  it.each([
    ["Nur.noch.ein.einziges.Mal.2024", "GMA", "gma-itendswithus-1080p.mkv", "It Ends with Us", "auto"],
    ["Die.totale.Erinnerung.1990", "SPiCY", "spy-totalrecall1990-1080p.mkv", "Total Recall", "auto"],
    ["Brennpunkt.L.A.1989", "VideoStar", "vs-lethal.weapon.2.1080p.mkv", "Lethal Weapon 2", "auto"],
    ["Brennpunkt.L.A.1989", "VideoStar", "vs-lethal.weapon.1080p.mkv", "Lethal Weapon 2", "suggest"],
    ["Brennpunkt.L.A.1989", "VideoStar", "vs-lethal.weapon.3.1080p.mkv", "Lethal Weapon 2", "suggest"],
    ["Brennpunkt.L.A.1989", "VideoStar", "vs-lethal.weapon.2.alternativ.1080p.mkv", "Lethal Weapon 2", "suggest"],
  ])("der Ordner %s-%s ist deutsch, %s nennt den Film %s: %s", async (name, group, file, title, expected) => {
    const movie = film("m", title, Number(name.slice(-4)), 9000, name.slice(0, -5).replaceAll(".", " "));
    expect(decision(await only(`${name}.German.1080p.BluRay.x264-${group}/${file}`, [movie]))).toEqual(["m", expected]);
  });

  it.each([
    ["8.Mile.2002", "DEFUSED", "dfd-8mile-1080p.mkv", "auto"],
    ["Need.for.Speed.2014", "LeetHD", "lhd-needforspeed-1080.mkv", "auto"],
    ["28.Years.Later.The.Bone.Temple.2026", "WATCHABLE", "watchable-28yearslaterthebonetemple-1080-de.mkv", "auto"],
    ["28.Years.Later.2025", "WATCHABLE", "watchable-28weekslater-1080p.mkv", "suggest"],
    ["8.Mile.2002", "DEFUSED", "dfd-9mile-1080p.mkv", "suggest"],
    ["Need.for.Speed.2014", "LeetHD", "lhd-needforspeed2-1080.mkv", "suggest"],
  ])("Zahlen im Titel und eine Auflösung ohne p: %s-%s/%s: %s", async (name, group, file, expected) => {
    const movie = film("m", name.slice(0, -5).replaceAll(".", " "), Number(name.slice(-4)), 9000);
    expect(decision(await only(`${name}.German.1080p.BluRay.x264-${group}/${file}`, [movie]))).toEqual(["m", expected]);
  });

  it.each([
    ["Jack.Reacher", "RSG", "rsg-jackreacher-1080p.mkv", "Jack Reacher"],
    ["Iron.Sky.Wir.kommen.in.Frieden", "SONS", "sons-iron_sky-1080p.mkv", "Iron Sky Wir kommen in Frieden"],
    ["Jack.Reacher", "RSG", "a8f7d6b5c3.mkv", "Jack Reacher"],
  ])("ein Ordner ohne Jahr reicht nur für einen Vorschlag: %s-%s/%s", async (name, group, file, title) => {
    const match = await only(`${name}.German.DL.1080p.BluRay.x264-${group}/${file}`, [film("m", title, 2012, 9000)]);
    expect(decision(match)).toEqual(["m", "suggest"]);
    expect(match.reasons).toContain(TITLE_FROM_FOLDER);
  });

  it("zwei Dateien im Ordner: auch der richtige englische Titel wartet", async () => {
    const dir = "Die.totale.Erinnerung.1990.German.1080p.BluRay.x264-SPiCY";
    const movie = film("m", "Total Recall", 1990, 9000, "Die totale Erinnerung");
    const { results } = await run([`${dir}/spy-totalrecall.mkv`, `${dir}/spy-totalrecall1990.mkv`], [movie]);
    expect(results.map(decision)).toEqual([
      ["m", "suggest"],
      ["m", "suggest"],
    ]);
  });

  it.each([
    ["S14", "tvs-greys-anatomy-dd51-dl-18p-azhd-avc-1401.mkv", "14x1 auto"],
    ["S14E01", "tvs-greys-anatomy-dd51-dl-18p-azhd-avc-1401.mkv", "14x1 auto"],
    ["S14", "tvs-greys-anatomy-1412-1080p.mkv", "14x12 auto"],
    ["S14E02", "tvs-greys-anatomy-dd51-dl-18p-azhd-avc-1401.mkv", "14x2 suggest"],
    ["S14E02", "Ganz.Andere.Serie-1401.mkv", "14x2 suggest"],
    ["S13", "tvs-greys-anatomy-dd51-dl-18p-azhd-avc-1401.mkv", "- suggest"],
    ["S10", "tvs-greys-anatomy-1080.mkv", "- suggest"],
    ["S14", "tvs-greys-anatomy-1401-1402.mkv", "- suggest"],
  ])("vierstellige Nummer im Ordner %s: %s wird %s", async (number, file, expected) => {
    const list = [show("s", "Greys Anatomy", 2005, 9000, Array<number>(20).fill(90))];
    const match = await only(`Greys.Anatomy.${number}.German.DD51.DL.1080p.AmazonHD.AVC-TVS/${file}`, list);
    const episode = match.episodes.map((e) => `${e.season}x${e.episode}`).join() || "-";
    const how = classify(match.confidence) === "auto" ? "auto" : "suggest";
    expect(`${episode} ${how}`).toBe(expected);
  });

  it("nennt die Datei eine andere Serie, bestätigt dieselbe Folgennummer den Ordner nicht", async () => {
    const dir = "Show.Eins.S01E01.German.1080p.WEB.x264-GRP";
    const one = show("1", "Show Eins", 2015, 900);
    expect(decision(await only(`${dir}/Ganz.Andere.Serie.S01E01.mkv`, [one]))).toEqual(["1", "suggest"]);
    expect(decision(await only(`${dir}/grp-xyz-s01e01.mkv`, [one]))).toEqual(["1", "auto"]);
    const internal = "Show.Eins.S01E01.German.1080p.WEB.x264-iNTERNAL";
    expect(decision(await only(`${internal}/internal-xyz-101.mkv`, [one]))).toEqual(["1", "auto"]);
  });

  it("ohne Bestätigung durch die Datei bleibt der Titel des Ordners ein Vorschlag", async () => {
    const dir = "The.Man.in.the.High.Castle.S03.German.1080p.WEB.x264-TVS";
    expect(decision(await only(`${dir}/Ganz.Anderer.Name.S03E02.mkv`, [castle]))).toEqual(["castle", "suggest"]);
    const sure = await only(`${dir}/tvs-hohesschloss-s03e02.mkv`, [castle]);
    expect(decision(sure)).toEqual(["castle", "auto"]);
    expect(sure.reasons).toContain(TITLE_FROM_FOLDER);
    expect(decision(await only(`${dir}/tvs-hohesschloss-s02e02.mkv`, [castle]))).toEqual(["castle", "suggest"]);
  });

  it("ein Schreibfehler hinter dem Kürzel der Gruppe schadet nicht, eine andere Zahl schon", async () => {
    const movie = film("re", "Resident Evil Vendetta", 2017);
    const dir = "Resident.Evil.Vendetta.2017.1080p.BluRay.x264-GRP";
    expect(decision(await only(`${dir}/grp-residentevilvedetta-1080p.mkv`, [movie]))).toEqual(["re", "auto"]);
    expect(decision(await only(`${dir}/grp-residentevilvendetta2-1080p.mkv`, [movie]))).toEqual(["re", "suggest"]);
  });

  it("antwortet die Quelle bei der zweiten Suche nicht, wird später wieder gefragt", async () => {
    const file = "The.Man.in.the.High.Castle.S03.1080p.WEB.x264-TVS/tvs-hohesschloss-s03e02.mkv";
    const { results } = await run([file], [castle], (q) => q.includes("Castle"));
    expect(results[0]).toMatchObject({ sourceFailed: true });
  });
});

describe("Titel in der Sprache des Releases", () => {
  const prada = film("350", "The Devil Wears Prada", 2006, undefined, "Der Teufel trägt Prada");
  const file = "Der.Teufel.trägt.Prada.2006.German.DL.1080p.BluRay.x264-GRP.mkv";

  it("fällt die zusätzliche Anfrage aus, wartet die Datei nicht auf die Quelle", async () => {
    const { results } = await run([file], [prada], (_, language) => language === "de");
    expect(results[0]!.sourceFailed).toBeUndefined();
    expect(results[0]!.best?.id ?? "none").toMatch(/350|none/);
    expect(classify(results[0]!.confidence)).not.toBe("auto");
  });

  it("eine Anfrage mehr, und nur für Titel, die sonst niemand kennt", async () => {
    expect((await run([file], [prada])).asked).toEqual(["en-US: Der Teufel trägt Prada", "de: Der Teufel trägt Prada"]);
    expect((await run(["The.Devil.Wears.Prada.2006.German.1080p.mkv"], [prada])).asked).toHaveLength(1);
  });

  it("fällt die Suche mit Umlauten aus, wird später wieder gefragt", async () => {
    const umlauts = film("t", "Türkisch für Anfänger", 2012, 900);
    const { results } = await run(["Tuerkisch.fuer.Anfaenger.2012.German.1080p.mkv"], [umlauts], (q) => q.includes("ü"));
    expect(results[0]).toMatchObject({ sourceFailed: true });
  });

  it("fällt die Suche auf Deutsch aus, läuft ein nur fast gleich heißender Film nicht", async () => {
    const near = [film("near", "Das Geheimnis der Insel X", 2010, 300)];
    const file = "Das.Geheimnis.der.Insel.2010.German.1080p.mkv";
    expect(decision((await run([file], near)).results[0]!)).toEqual(["near", "auto"]);
    const { results } = await run([file], near, (_, language) => language === "de");
    expect(decision(results[0]!)).toEqual(["near", "suggest"]);
  });

  it("zwei Filme mit demselben deutschen Titel bleiben eine Frage", async () => {
    const both = [film("a", "The Heist", 2001, undefined, "Der Coup"), film("b", "The Score", 2001, undefined, "Der Coup")];
    expect(classify((await only("Der.Coup.2001.German.1080p.mkv", both)).confidence)).toBe("suggest");
  });
});

describe("geteilte Folgen", () => {
  const parts = (...files: string[]) => {
    const parsed = files.map((f) => parse(f));
    assignParts(parsed);
    return parsed.map((p) => p.part);
  };

  it.each([
    ["The.Hunger.Games.Mockingjay.Part.1.2014.1080p.mkv"],
    ["Dune.Part.Two.2024.1080p.mkv"],
    ["Harry.Potter.und.die.Heiligtuemer.des.Todes.Teil.1.2010.German.1080p.mkv"],
    ["Show.S01E05.Der.Fall.Teil.1.German.1080p.mkv"],
    ["Show - S01E05 - CD 1.mkv"],
    ["Show - S01E05 - Teil 1.mkv"],
  ])("%s ist keine Hälfte", (file) => expect(parts(file)).toEqual([undefined]));

  it.each(["DD5.1.German.1080p", "German.DD5.1.1080p", "5.1.German", "1080p.WEB.5.1.German", "1080p.Teil.1"])(
    "eine Ziffer aus der Tonspur oder hinter den Angaben zum Release ist kein Teil: %s",
    (tags) => expect(parts("Show.S01E05.Apollo.2.German.720p.mkv", `Show.S01E05.Apollo.${tags}.mkv`)).toEqual([undefined, undefined]),
  );

  it("ein Zweiteiler mit eigenen Nummern besteht aus zwei Folgen", () => {
    expect(parts("Show.S01E05.Der.Fall.Teil.1.German.mkv", "Show.S01E06.Der.Fall.Teil.2.German.mkv")).toEqual([undefined, undefined]);
  });

  it("die Titel der Filme bleiben ganz", () => {
    expect(parse("The.Hunger.Games.Mockingjay.Part.1.2014.1080p.mkv").title).toBe("The Hunger Games Mockingjay Part 1");
  });

  it.each([
    ["Show.1x05a.mkv", "Show.1x05b.mkv"],
    ["Show.S01E05.CD1.XviD.avi", "Show.S01E05.CD2.XviD.avi"],
    ["Show - S01E05 - CD 1.mkv", "Show - S01E05 - CD 2.mkv"],
    ["Дом.S01E05.Teil.1.mkv", "Дом.S01E05.Teil.2.mkv"],
  ])("%s und %s sind Hälften", (a, b) => expect(parts(a, b)).toEqual([1, 2]));

  it("mit jedem Format haben die Hälften eigene Ziele, und der neue Name wird wieder so gelesen", () => {
    const match = { provider: "tmdb", id: "1", kind: "series" as const, title: "Show", year: 2020 };
    const episodes = [{ season: 1, episode: 5, title: "Titel" }];
    for (const preset of Object.values(PRESETS)) {
      const targets = ["Show.S01E05a.mkv", "Show.S01E05b.mkv"].map((original) =>
        formatPath(preset.episode, { parsed: parse(original), match, episodes, original }),
      );
      expect(new Set(targets).size).toBe(2);
      expect(targets.map((t) => parse(t))).toMatchObject([
        { episodes: [5], part: 1 },
        { episodes: [5], part: 2 },
      ]);
    }
  });
});
