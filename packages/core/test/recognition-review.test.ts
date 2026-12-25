import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { formatPath, presetTemplate } from "../src/formatter/index.ts";
import { matchAll } from "../src/matcher/index.ts";
import { parseAlbumFolder, parseTrack, parseTrackName } from "../src/music/hints.ts";
import { matchAlbum } from "../src/music/match.ts";
import { parse } from "../src/parser/index.ts";
import { scan } from "../src/scanner/index.ts";
import type { EpisodeInfo, MediaCandidate, MetadataProvider } from "../src/types.ts";

type Show = Partial<MediaCandidate> & { id: string; title: string; list?: EpisodeInfo[] };
const eps = (...counts: number[]) => {
  const out: EpisodeInfo[] = [];
  counts.forEach((n, s) => {
    for (let e = 1; e <= n; e++) out.push({ season: s + 1, episode: e, absolute: out.length + 1 });
  });
  return out;
};
function source(shows: Show[], kind: "series" | "movie" = "series"): MetadataProvider {
  const c = shows.map(({ list: _, ...s }) => ({ provider: "tmdb", kind, ...s }) as MediaCandidate);
  return {
    name: "tmdb",
    searchMovie: async () => (kind === "movie" ? c : []),
    searchSeries: async () => (kind === "series" ? c : []),
    details: async (_k, id) => ({ ...c.find((x) => x.id === id)!, ...(shows.find((x) => x.id === id) as { full?: object }).full }),
    episodes: async (id, o) => (shows.find((x) => x.id === id)!.list ?? []).filter((e) => o?.season === undefined || e.season === o.season),
  };
}
const match = async (name: string, p: MetadataProvider) => (await matchAll([{ key: name, parsed: parse(name) }], p)).get(name)!;
const se = (r: { episodes: EpisodeInfo[] }) => r.episodes.map((e) => [e.season, e.episode]);

const tmp: string[] = [];
async function tree(...files: string[]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "recognition-"));
  tmp.push(root);
  for (const f of files) {
    await fs.mkdir(path.dirname(path.join(root, f)), { recursive: true });
    await fs.writeFile(path.join(root, f), f);
  }
  return root;
}
afterAll(async () => {
  for (const d of tmp) await fs.rm(d, { recursive: true, force: true });
});
const companions = async (root: string, video: string) =>
  Object.fromEntries(
    (await scan(root)).files.find((f) => f.relative === video)!.companions.map((c) => [path.relative(root, c.path), c.suffix]),
  );

describe("falsche Namen ohne Rückfrage", () => {
  it("deutsches Sendedatum hinter SxxEyy ersetzt die Folgennummer nicht", async () => {
    const list = eps(12).map((e) => ({ ...e, airDate: e.episode === 9 ? "2024-03-17" : `2023-01-${String(e.episode).padStart(2, "0")}` }));
    const r = await match("Show.S01E05.17.03.2024.German.720p.mkv", source([{ id: "1", title: "Show", year: 2023, list }]));
    expect(se(r)).toEqual([[1, 5]]);
  });
  it("Zahl im Serientitel wird durch den Staffelordner nicht zur sicheren Folge", async () => {
    const p = source([{ id: "room", title: "Room", year: 2019, list: eps(12, 12) }]);
    const r = await match("Room.104.S01.1080p.WEB.x264-GRP/room.104.105.1080p.mkv", p);
    expect(r.confidence).toBeLessThan(0.9);
  });
  it("AniDB: das Jahr des nachgerückten Eintrags wird auch geprüft", async () => {
    const entry = (id: string, year: number) => ({ id, title: "Kanon", seasonsAsEntries: true, list: eps(13), full: { year } });
    const r = await match("Kanon.2018.S01E05.mkv", source([entry("a", 2002), entry("b", 2006)]));
    expect(r.confidence).toBeLessThan(0.9);
  });
  it("Folgentitel '2nd Season' überstimmt den Staffelordner nicht", () => {
    expect(parse("Dark/Staffel 1/05 - The 2nd Season.mkv")).toMatchObject({ season: 1, episodes: [5] });
  });
  it("'24/Season 01/24 05' ist Folge 5", () => {
    expect(parse("24/Season 01/24 05.mkv").episodes).toEqual([5]);
    expect(parse("30 Rock/Season 1/30 Rock 05.mkv").episodes).toEqual([5]);
  });
  it("'Staffel 1/01-02' ist eine Doppelfolge", () => {
    expect(parse("Dark/Staffel 1/01-02.mkv").episodes).toEqual([1, 2]);
  });
});

describe("Zahlen und Wörter, die zum Titel gehören", () => {
  it.each([
    "Dark/Staffel 1/06 - Das Blind-Interview.mkv",
    "Dark - 1x06 - Das Blind-Interview.mkv",
    "Dark/Staffel 1/Folge 6 - Das Blind-Interview.mkv",
  ])("Folge mit Titel auf '-Interview' ist kein Extra: %s", (name) => {
    const p = parse(name);
    expect([p.extra, p.season, p.episodes]).toEqual([undefined, 1, [6]]);
  });
  it.each(["Movie.2019.1080p.BluRay.x264-SCENE.mkv", "The-Big-Short.mkv", "The-Interview.mkv"])(
    "Film mit Bindestrich vor Short/Interview/Scene ist kein Extra: %s",
    (name) => expect(parse(name).extra).toBeUndefined(),
  );
  it.each([
    "Interview with the Vampire (1994)/Interview with the Vampire - The Vampire Chronicles.mkv",
    "Trailer Park Boys The Movie (2006)/Trailer Park Boys.mkv",
  ])("Titelwort, das der Ordner auch hat, macht den Film nicht zum Extra: %s", (name) => expect(parse(name).extra).toBeUndefined());
  it.each(["Proof/Proof.2005.1080p.BluRay.mkv", "Proof/Proof.S01E01.mkv"])("Ordner 'Proof' ist hier der Titel: %s", (name) =>
    expect(parse(name).sample).toBeUndefined(),
  );
  it.each(["[YTS] Apollo 13 (1995) [1080p].mkv", "[TGx] Oceans 11 (2001) [1080p].mkv"])("Zahl vor dem Jahr bleibt Titel: %s", (name) => {
    const p = parse(name);
    expect([p.kind.value, p.year !== undefined, p.absolute]).toEqual(["movie", true, undefined]);
  });
  it("Jahr in Klammern direkt hinter SxxEyy trennt gleichnamige Serien", async () => {
    const p = source([
      { id: "old", title: "Fruits Basket", year: 2001, list: eps(26) },
      { id: "new", title: "Fruits Basket", year: 2019, list: eps(25) },
    ]);
    const r = await match("Fruits Basket S01E05 (2019) [1080p].mkv", p);
    expect([r.best?.id, r.confidence >= 0.9]).toEqual(["new", true]);
  });
});

describe("Extras und Titelwörter", () => {
  it.each([
    ["Shorts/Bao.mkv", undefined],
    ["Movies/Shorts/Bao.mkv", undefined],
    ["Up (2009)/Shorts/Bao.mkv", true],
    ["(2019) The Making Of.mkv", undefined],
    ["Movie.2019.1080p-trailer.mkv", true],
    ["Trailer Park Boys The Movie (2006)/Trailer Park Boys The Movie (2006)-trailer.mkv", true],
    ["Dark/Staffel 1/06-interview.mkv", true],
    ["Dark.S01E06-interview.mkv", true],
  ])("%s: Extra %s", (name, extra) => expect(parse(name).extra).toBe(extra));
  it.each([
    ["Fear_Street_-_1666_2021_1080p.mkv", "movie", 2021, undefined, []],
    ["Dark/Season 01/Dark - 05 - 2nd Season.mkv", "episode", undefined, 1, [5]],
    ["Room 104/Staffel 1/Folge 5.mkv", "episode", undefined, 1, [5]],
    ["Staffel 3/heute-show vom 17.03.2024.mkv", "episode", undefined, 3, []],
  ])("%s", (name, kind, year, season, episodes) => {
    const p = parse(name);
    expect([p.kind.value, p.year, p.season, p.episodes]).toEqual([kind, year, season, episodes]);
  });
  it("ein Jahr ohne Klammern hinter der Folge entscheidet nur zwischen gleichnamigen Serien", async () => {
    const list = eps(12);
    const two = source([
      { id: "a", title: "Dark Matter", year: 2015, list },
      { id: "b", title: "Dark Matter", year: 2024, list },
    ]);
    const r = await match("Dark.Matter.S01E01.2024.1080p.WEB.mkv", two);
    expect([r.best?.id, r.confidence >= 0.9]).toEqual(["b", true]);
    const title = await match("Dark.S01E05.1984.1080p.mkv", source([{ id: "dark", title: "Dark", year: 2017, list }]));
    expect([title.best?.id, title.confidence >= 0.9]).toEqual(["dark", true]);
  });
});

describe("Gruppen", () => {
  it("'Show.German.S01E02' ohne Jahr gehört weiter zur Serie mit Jahr im selben Job", async () => {
    const p = source([
      { id: "a", title: "Dark Matter", year: 2015, list: eps(13) },
      { id: "b", title: "Dark Matter", year: 2024, list: eps(9) },
    ]);
    const names = ["Dark.Matter.2024.S01E01.1080p.WEB.mkv", "Dark.Matter.German.S01E02.1080p.WEB.mkv"];
    const r = await matchAll(
      names.map((n) => ({ key: n, parsed: parse(n) })),
      p,
    );
    expect(names.map((n) => [r.get(n)!.best?.id, r.get(n)!.confidence >= 0.9])).toEqual([
      ["b", true],
      ["b", true],
    ]);
  });
});

describe("Begleitdateien", () => {
  it("Untertitel einer anderen Folge gehört nicht zum einzigen Video", async () => {
    const root = await tree("Show.S01E01.mkv", "Subs/Show.S01E01.srt", "Subs/Show.S01E02.srt");
    expect(Object.keys(await companions(root, "Show.S01E01.mkv"))).toEqual(["Subs/Show.S01E01.srt"]);
  });
  it("Untertitel eines Videos außerhalb des Filters gehört nicht zum anderen", async () => {
    const root = await tree("M.mkv", "N.mkv", "Subs/N.en.srt");
    expect((await scan(root, { include: ["M.mkv"] })).files[0]!.companions).toEqual([]);
  });
  it("Sprache kommt nicht aus dem Filmtitel", async () => {
    const root = await tree("The.Italian.Job.2003.mkv", "Subs/The.Italian.Job.2003.de.srt");
    expect(await companions(root, "The.Italian.Job.2003.mkv")).toEqual({ "Subs/The.Italian.Job.2003.de.srt": ".de.srt" });
  });
  it("ohne Sprachangabe keine erfundene", async () => {
    const root = await tree("The.Danish.Girl.2015.mkv", "Subs/The.Danish.Girl.2015.srt");
    expect(await companions(root, "The.Danish.Girl.2015.mkv")).toEqual({ "Subs/The.Danish.Girl.2015.srt": ".srt" });
  });
  it("zwei Untertitel, die sich nur in der Schreibung unterscheiden, haben zwei Ziele", async () => {
    const root = await tree("Movie.mkv", "Movie.de.srt", "movie.de.srt");
    const s = Object.values(await companions(root, "Movie.mkv")).map((x) => x.toLowerCase());
    expect(new Set(s).size).toBe(s.length);
  });
  it("folder.jpg und poster.jpg haben nicht dasselbe Ziel", async () => {
    const root = await tree("Movie.mkv", "folder.jpg", "poster.jpg");
    const s = Object.values(await companions(root, "Movie.mkv"));
    expect(new Set(s).size).toBe(s.length);
  });
  it("idx und sub bleiben ein Paar", async () => {
    const root = await tree("Movie.mkv", "Subs/1_English.sub", "Subs/2_English.idx", "Subs/2_English.sub");
    const c = await companions(root, "Movie.mkv");
    expect(c["Subs/2_English.idx"]!.replace(/idx$/, "")).toBe(c["Subs/2_English.sub"]!.replace(/sub$/, ""));
  });
});

describe("Sprache mit Region", () => {
  it("pt-br bleibt pt-br", async () => {
    const root = await tree("M.mkv", "Subs/pt-br.srt", "Subs/Portuguese.srt");
    expect(await companions(root, "M.mkv")).toEqual({ "Subs/pt-br.srt": ".pt-br.srt", "Subs/Portuguese.srt": ".pt.srt" });
  });
});

describe("Musik", () => {
  it("'Pink Floyd - 10 Eclipse' ist Titel 10 wie 'Pink Floyd - 09 …' Titel 9", () => {
    expect(parseTrackName("Pink Floyd - 09 Brain Damage")).toMatchObject({ track: 9, title: "Brain Damage" });
    expect(parseTrackName("Pink Floyd - 10 Eclipse")).toMatchObject({ track: 10, title: "Eclipse" });
  });
  it("das Album ohne Tags: Titel 10 wird gefunden", async () => {
    const titles = [
      "Speak",
      "Breathe",
      "On the Run",
      "Time",
      "Great Gig",
      "Money",
      "Us and Them",
      "Any Colour",
      "Brain Damage",
      "Eclipse",
      "Echoes",
      "Fearless",
    ];
    const album: MediaCandidate = {
      provider: "mb",
      id: "x",
      kind: "album",
      title: "Best",
      artist: "Pink Floyd",
      year: 1973,
      trackCount: 12,
      discCount: 1,
      tracks: titles.map((title, i) => ({ disc: 1, position: i + 1, title })),
    };
    const files = titles.map((t, i) => {
      const key = `Pink Floyd - Best (1973)/Pink Floyd - ${String(i + 1).padStart(2, "0")} ${t}.flac`;
      return { key, music: parseTrack(key).music! };
    });
    const m = await matchAlbum(files, {
      name: "mb",
      searchAlbum: async () => [album],
      searchTrack: async () => [],
      album: async () => album,
    });
    expect(m.assignments.filter((a) => a.extra || a.fit < 0.9 || !a.file.key.includes(a.track.title)).map((a) => a.file.key)).toEqual([]);
  });
  it.each([
    ["Prince - 1999 - Deluxe Edition", "1999"],
    ["Taylor Swift - 1989 - Deluxe", "1989"],
  ])("Album mit Jahreszahl als Titel und Fassung dahinter: %s", (folder, title) => expect(parseAlbumFolder(folder).album).toContain(title));
  it("Album '( )' von Sigur Rós behält seinen Ordner", () => {
    const match = {
      provider: "mb",
      id: "x",
      kind: "album",
      title: "( )",
      artist: "Sigur Rós",
      year: 2002,
      trackCount: 8,
      discCount: 1,
    } as MediaCandidate;
    const out = formatPath(presetTemplate("plex", "track"), {
      parsed: parseTrack("a/01 - Vaka.flac"),
      match,
      track: { disc: 1, position: 1, title: "Vaka" },
      original: "01 - Vaka.flac",
    });
    expect(out).toBe("Sigur Rós/( ) (2002)/01 - Vaka.flac");
  });
});

describe("Zahlen, Extras und Sprachen, zweite Runde", () => {
  it("'Staffel 1/1-05' ist Folge 5, nicht Folge 1 bis 5", async () => {
    const r = await match("Dark/Staffel 1/1-05 - Titel.mkv", source([{ id: "d", title: "Dark", list: eps(10) }]));
    expect([se(r), r.confidence >= 0.9]).not.toEqual([
      [
        [1, 1],
        [1, 2],
        [1, 3],
        [1, 4],
        [1, 5],
      ],
      true,
    ]);
  });
  it("Zahl am Anfang eines anderssprachigen Serientitels ist keine Folge", async () => {
    const p = source([{ id: "13", title: "Tote Mädchen lügen nicht", originalTitle: "13 Reasons Why", year: 2017, list: eps(13) }]);
    const r = await match("Tote Mädchen lügen nicht/Staffel 1/13 Reasons Why - 05.mkv", p);
    expect(se(r)).toEqual([[1, 5]]);
  });
  it.each(["Inception.2010.1080p.BluRay.Making-Of.mkv", "Inception (2010)/Inception (2010) - Behind-the-Scenes.mkv"])(
    "mit Bindestrich geschriebenes Extra bleibt eins: %s",
    (n) => expect(parse(n).extra).toBe(true),
  );
  it.each([
    ["Der.italienische.Job.2003.mkv", "The.Italian.Job.2003.de.srt", ".de.srt"],
    ["Es.2017.German.mkv", "It.2017.srt", ".srt"],
  ])("Sprache nicht aus dem Titel in einer anderen Sprache: %s", async (v, s, want) => {
    const root = await tree(v, `Subs/${s}`);
    expect(await companions(root, v)).toEqual({ [`Subs/${s}`]: want });
  });
  it("zweites Poster in anderer Schreibung bleibt ein Poster oder liegen", async () => {
    const root = await tree("Movie.mkv", "Movie-poster.jpg", "movie-poster.jpg");
    for (const x of Object.values(await companions(root, "Movie.mkv"))) expect(x).toContain("poster");
  });
  it("Folgentitel 'Staffel 3' überstimmt den Staffelordner nicht", () =>
    expect(parse("Dark/Staffel 1/Folge 5 - Staffel 3.mkv")).toMatchObject({ season: 1, episodes: [5] }));
  it("Ordner 'Trailer (2011)'-Film: 'Trailer/Trailer 2011.mkv' ist der Film", () =>
    expect(parse("Movies/Trailer/Trailer 2011.mkv").extra).toBeUndefined());
  it("ein Untertitel mit richtigem Namen gehört zum einzigen Video, auch wenn dieses verschlüsselt heißt", async () => {
    const root = await tree("Show.S01E05.1080p.WEB-GRP/abc123def456.mkv", "Show.S01E05.1080p.WEB-GRP/Subs/Show.S01E05.German.srt");
    expect(Object.values(await companions(root, "Show.S01E05.1080p.WEB-GRP/abc123def456.mkv"))).toEqual([".de.srt"]);
  });
  it.each([
    ["Dark/Staffel 1/05 Titel ohne Strich.mkv", 1, [5]],
    ["Dark/Staffel 2/2-05.mkv", 2, [5]],
    ["Tote Mädchen lügen nicht/Staffel 1/13 Reasons Why 05.mkv", 1, [5]],
    ["Dark/Staffel 2/03-04.mkv", 2, [3, 4]],
  ])("%s ist Staffel %s, Folge %s", (name, season, episodes) => expect(parse(name)).toMatchObject({ season, episodes }));
});
