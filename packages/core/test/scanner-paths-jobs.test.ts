import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mapLimit } from "../src/concurrency.ts";
import { msg } from "../src/i18n.ts";
import { buildPreview, buildPreviewPaced, type PreviewInput } from "../src/jobs/index.ts";
import { type MatchResult, matchAll, NO_MATCH } from "../src/matcher/index.ts";
import { parse } from "../src/parser/index.ts";
import { isInside, PathOutsideRootError, resolveInRoots } from "../src/paths.ts";
import { hasFfprobe, parseFfprobe, prober, scan } from "../src/scanner/index.ts";
import { FakeProvider, severance, severanceEpisodes } from "./helpers.ts";

let tmp: string;
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-scan-")));
});
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

async function touch(...rels: string[]) {
  for (const rel of rels) {
    await fs.mkdir(path.dirname(path.join(tmp, rel)), { recursive: true });
    await fs.writeFile(path.join(tmp, rel), rel);
  }
}

describe("Scanner", () => {
  it("hängt Begleitdateien an die Hauptdatei", async () => {
    await touch(
      "tv/Show.S01E01.mkv",
      "tv/Show.S01E01.de.srt",
      "tv/Show.S01E01.en.forced.srt",
      "tv/Show.S01E01.nfo",
      "tv/Show.S01E01-poster.jpg",
      "tv/Show.S01E02.mkv",
      "tv/Show.S01E02.idx",
      "tv/Show.S01E02.sub",
      "tv/random.srt",
    );
    const { files, orphans } = await scan(tmp);
    expect(files.map((f) => f.relative)).toEqual(["tv/Show.S01E01.mkv", "tv/Show.S01E02.mkv"]);
    expect(files[0]!.companions.map((c) => c.suffix).sort()).toEqual(["-poster.jpg", ".de.srt", ".en.forced.srt", ".nfo"]);
    expect(files[1]!.companions.map((c) => c.suffix).sort()).toEqual([".idx", ".sub"]);
    expect(orphans.map((o) => path.basename(o))).toEqual(["random.srt"]);
  });

  it("generische Poster gehören zum einzigen Film im Ordner", async () => {
    await touch("Movie (2010)/Movie.2010.mkv", "Movie (2010)/folder.jpg", "Movie (2010)/movie.nfo");
    const { files } = await scan(tmp);
    expect(files[0]!.companions.map((c) => c.suffix).sort()).toEqual(["-poster.jpg", ".nfo"]);
  });

  it("Glob-Include/Exclude und Temp-Dateien", async () => {
    await touch("a/x.mkv", "a/sample/x.sample.mkv", "b/y.mp4", "c/z.mkv.part", "c/.hidden.mkv", "@eaDir/t.mkv");
    const { files } = await scan(tmp, { include: ["**/*.mkv"], exclude: ["!**/sample/**"] });
    expect(files.map((f) => f.relative)).toEqual(["a/x.mkv"]);
  });

  it("flach statt rekursiv", async () => {
    await touch("top.mkv", "sub/deep.mkv");
    const { files } = await scan(tmp, { recursive: false });
    expect(files.map((f) => f.relative)).toEqual(["top.mkv"]);
  });

  it("Regel-Modus: alle Dateien einzeln", async () => {
    await touch("photos/IMG_1.jpg", "photos/IMG_1.xmp", "photos/notes.txt");
    const { files } = await scan(path.join(tmp, "photos"), { mode: "all" });
    expect(files.map((f) => f.relative)).toEqual(["IMG_1.jpg", "IMG_1.xmp", "notes.txt"]);
  });

  it("natürliche Sortierung", async () => {
    await touch("e10.mkv", "e2.mkv", "e1.mkv");
    expect((await scan(tmp)).files.map((f) => f.relative)).toEqual(["e1.mkv", "e2.mkv", "e10.mkv"]);
  });

  it("ffprobe-Ausgabe", () => {
    expect(
      parseFfprobe({
        streams: [
          { codec_type: "video", codec_name: "hevc", width: 3840, height: 1600 },
          { codec_type: "audio", codec_name: "eac3", channels: 6, tags: { language: "ger" } },
        ],
        format: { duration: "3600.5" },
      }),
    ).toEqual({
      resolution: "2160p",
      width: 3840,
      height: 1600,
      videoCodec: "H.265",
      audio: [{ codec: "eac3", channels: 6, language: "ger" }],
      duration: 3600.5,
    });
  });
});

describe("Begleitdateien finden", () => {
  const suffixes = (files: { companions: { path: string; suffix: string }[] }[]) =>
    files.map((f) => Object.fromEntries(f.companions.map((c) => [path.basename(c.path), c.suffix])));

  it("Groß- und Kleinschreibung ist egal, der längste Name gewinnt", async () => {
    await touch("Movie.2019.mkv", "movie.2019.DE.srt", "Movie.2019.Extended.mkv", "Movie.2019.Extended.en.srt", "Movie.2019-poster.jpg");
    const { files, orphans } = await scan(tmp);
    expect(files.map((f) => f.relative)).toEqual(["Movie.2019.Extended.mkv", "Movie.2019.mkv"]);
    expect(suffixes(files)).toEqual([
      { "Movie.2019.Extended.en.srt": ".en.srt" },
      { "movie.2019.DE.srt": ".DE.srt", "Movie.2019-poster.jpg": "-poster.jpg" },
    ]);
    expect(orphans).toEqual([]);
  });

  it("Untertitel im Ordner Subs, mit Sprache und ohne dass einer den anderen verdrängt", async () => {
    await touch(
      "M/Movie.2019.mkv",
      "M/movie-sample.mkv",
      "M/Subs/2_German.srt",
      "M/Subs/3_English.srt",
      "M/Subs/4_English.srt",
      "M/Subs/5_German.forced.srt",
      "M/Subs/Movie.idx",
      "M/Subs/Movie.sub",
    );
    const { files } = await scan(tmp);
    const movie = files.find((f) => f.relative === "M/Movie.2019.mkv")!;
    expect(suffixes([movie])[0]).toEqual({
      "2_German.srt": ".de.srt",
      "3_English.srt": ".en.srt",
      "4_English.srt": ".2.en.srt",
      "5_German.forced.srt": ".de.forced.srt",
      "Movie.idx": ".idx",
      "Movie.sub": ".sub",
    });
    expect(files.find((f) => f !== movie)!.companions).toEqual([]);
  });

  it("bei mehreren Folgen entscheidet der Name; was keinen nennt, bleibt übrig", async () => {
    await touch(
      "S/Show.S01E01.mkv",
      "S/Show.S01E02.mkv",
      "S/Subs/Show.S01E01/2_English.srt",
      "S/Subs/Show.S01E02.de.srt",
      "S/Subs/English.srt",
    );
    const { files, orphans } = await scan(tmp);
    expect(suffixes(files)).toEqual([{ "2_English.srt": ".en.srt" }, { "Show.S01E02.de.srt": ".de.srt" }]);
    expect(orphans.map((o) => path.basename(o))).toEqual(["English.srt"]);
  });

  it("eine einzelne Datei bringt ihre Begleiter mit, aber keine anderen Videos und nicht deren Untertitel", async () => {
    await touch(
      "Show.S01E01.mkv",
      "Show.S01E01.de.srt",
      "Show.S01E01.Extended.mkv",
      "Show.S01E01.Extended.de.srt",
      "Subs/Show.S01E01/2_English.srt",
      "fremd.srt",
    );
    const { files, orphans } = await scan(path.join(tmp, "Show.S01E01.mkv"));
    expect(files.map((f) => path.basename(f.path))).toEqual(["Show.S01E01.mkv"]);
    expect(suffixes(files)).toEqual([{ "Show.S01E01.de.srt": ".de.srt", "2_English.srt": ".en.srt" }]);
    expect(orphans).toEqual([]);
  });

  it("ein Ordner mit Tausenden Dateien braucht keine quadratische Zeit", async () => {
    const names = Array.from({ length: 1500 }, (_, i) => `Show.S01E${String(i).padStart(4, "0")}`);
    await touch(...names.flatMap((n) => [`${n}.mkv`, `${n}.de.srt`, `${n}.nfo`]));
    const start = performance.now();
    const { files } = await scan(tmp);
    expect(files.every((f) => f.companions.length === 2)).toBe(true);
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

describe("ffprobe: HDR und Tonspur-Profil", () => {
  const video = (extra: object) =>
    parseFfprobe({ streams: [{ codec_type: "video", codec_name: "hevc", width: 3840, height: 2160, ...extra }] });
  it("erkennt Dolby Vision, HDR10 und HLG", () => {
    expect(video({ color_transfer: "smpte2084", side_data_list: [{ side_data_type: "DOVI configuration record" }] }).hdr).toBe("DV");
    expect(video({ color_transfer: "smpte2084" }).hdr).toBe("HDR10");
    expect(video({ color_transfer: "arib-std-b67" }).hdr).toBe("HLG");
    expect(video({ color_transfer: "bt709" }).hdr).toBeUndefined();
  });
  it("behält das Audio-Profil (DTS-HD MA)", () => {
    expect(parseFfprobe({ streams: [{ codec_type: "audio", codec_name: "dts", profile: "DTS-HD MA", channels: 8 }] }).audio).toEqual([
      { codec: "dts", profile: "DTS-HD MA", channels: 8, language: undefined },
    ]);
  });
});

describe("Wurzelpfad-Prüfung", () => {
  it("erlaubt Pfade in der Wurzel, auch noch nicht existierende", async () => {
    await touch("data/a.mkv");
    const root = path.join(tmp, "data");
    expect(await resolveInRoots(path.join(root, "a.mkv"), [root])).toBe(path.join(root, "a.mkv"));
    expect(await resolveInRoots("new/b.mkv", [root])).toBe(path.join(root, "new/b.mkv"));
  });

  it("blockiert Path Traversal", async () => {
    const root = path.join(tmp, "data");
    await fs.mkdir(root);
    await expect(resolveInRoots("../etc/passwd", [root])).rejects.toBeInstanceOf(PathOutsideRootError);
    await expect(resolveInRoots("/etc/passwd", [root])).rejects.toBeInstanceOf(PathOutsideRootError);
    await expect(resolveInRoots(`${root}-evil/x`, [root])).rejects.toBeInstanceOf(PathOutsideRootError);
    await expect(resolveInRoots("a\0b", [root])).rejects.toBeInstanceOf(PathOutsideRootError);
    await expect(resolveInRoots("x", [])).rejects.toBeInstanceOf(PathOutsideRootError);
  });

  it("übergeht eine Wurzel, die sich nicht auflösen lässt, statt an ihr zu scheitern", async () => {
    await touch("data/a.mkv", "other/b.mkv");
    // Stands for a dead mount (ENOTCONN, EIO): realpath fails with something other than ENOENT
    const dead = path.join(tmp, "dead");
    await fs.symlink(dead, dead);
    const root = path.join(tmp, "data");
    expect(await resolveInRoots(path.join(root, "a.mkv"), [dead, root])).toBe(path.join(root, "a.mkv"));
    await expect(resolveInRoots(path.join(tmp, "other/b.mkv"), [dead, root])).rejects.toBeInstanceOf(PathOutsideRootError);
    await expect(resolveInRoots(path.join(dead, "x"), [dead, root])).rejects.toThrow();
  });

  it("blockiert Ausbruch über Symlinks", async () => {
    const root = path.join(tmp, "data");
    await fs.mkdir(root);
    await fs.mkdir(path.join(tmp, "secret"));
    await fs.symlink(path.join(tmp, "secret"), path.join(root, "link"));
    await expect(resolveInRoots(path.join(root, "link/x"), [root])).rejects.toBeInstanceOf(PathOutsideRootError);
  });

  it("isInside", () => {
    expect(isInside("/data/a", "/data")).toBe(true);
    expect(isInside("/data", "/data")).toBe(true);
    expect(isInside("/database", "/data")).toBe(false);
    // A name may begin with dots without leading out
    expect(isInside("/data/...denn sie wissen nicht, was sie tun (1955)/a.mkv", "/data")).toBe(true);
    expect(isInside("/data/..a", "/data")).toBe(true);
    expect(isInside("/data/../a", "/data")).toBe(false);
    expect(isInside("/", "/data")).toBe(false);
  });
});

describe("Vorschau (Workbench-Szenario aus dem Design)", () => {
  const names = [
    "Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv",
    "Severance.S02E02.German.DL.1080p.WEB.h264-GRP.mkv",
    "severance.204-205.720p.mkv",
    "Severance.S02E01.sample.mkv",
    "video_2024_final_v2.mp4",
  ];

  async function inputs(): Promise<PreviewInput[]> {
    await touch(...names.map((n) => `tv/${n}`), "tv/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.de.srt");
    const { files } = await scan(path.join(tmp, "tv"));
    const provider = new FakeProvider({ series: [severance], episodes: { "95396": severanceEpisodes } });
    const parsed = files.map((f) => ({ key: f.path, parsed: parse(f.relative) }));
    const matches = await matchAll(parsed, provider);
    return files.map((file, i) => ({ file, parsed: parsed[i]!.parsed, match: matches.get(file.path) }));
  }

  it("legt Filme und Serien in ihre Mediathek; ohne Mediathek bleibt die Datei, wo sie ist", async () => {
    await touch("dl/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv", "dl/Inception.2010.1080p.BluRay.x264.mkv");
    const { files } = await scan(path.join(tmp, "dl"));
    const inception = { provider: "tmdb", id: "27205", kind: "movie" as const, title: "Inception", year: 2010 };
    const matchFor = (f: (typeof files)[number]) =>
      f.relative.startsWith("Inception")
        ? { best: inception, episodes: [], alternatives: [], confidence: 0.98, reasons: [] }
        : { best: severance, episodes: [severanceEpisodes[0]!], alternatives: [], confidence: 0.98, reasons: [] };
    const input = files.map((file) => ({ file, parsed: parse(file.relative), match: matchFor(file) }));
    const target = (items: ReturnType<typeof buildPreview>, start: string) => items.find((i) => path.basename(i.source).startsWith(start))!;

    const both = buildPreview(input, { mode: "media", targets: { movie: "/movies", series: "/tvshows" } });
    expect(target(both, "Inception").target).toBe("/movies/Inception (2010)/Inception (2010).mkv");
    expect(target(both, "Severance").target).toMatch(/^\/tvshows\/Severance \(2022\)\//);

    // A folder chosen for the whole job wins over the library.
    const fixed = buildPreview(input, { mode: "media", targetRoot: "/media", targets: { movie: "/movies", series: "/tvshows" } });
    expect(target(fixed, "Inception").target).toMatch(/^\/media\/Inception/);

    const moviesOnly = buildPreview(input, { mode: "media", targets: { movie: "/movies" } });
    const episode = target(moviesOnly, "Severance");
    expect(episode.target).toMatch(new RegExp(`^${path.join(tmp, "dl")}/Severance \\(2022\\)/`));
    expect(episode.reasons).toContain(msg("jobs_reason_noSeriesLibrary"));
    expect(target(moviesOnly, "Inception").reasons).not.toContain(msg("jobs_reason_noMovieLibrary"));
  });

  it.each([
    ["dl", "Severance (2022)/Season 01/N"],
    ["dl/Severance (2022)", "Season 01/N"],
    ["dl/Severance (2022)/Season 01", "N"],
    // Another folder in between, or only a similar name
    ["dl/Severance (2022)/neu", "Severance (2022)/Season 01/N"],
    ["dl/Alt Severance (2022)", "Severance (2022)/Season 01/N"],
  ])("am Ort umbenannt, bleibt eine Datei in Ordnern, die schon richtig heißen: %s", async (dir, expected) => {
    await touch(`${dir}/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv`);
    const [file] = (await scan(path.join(tmp, "dl"))).files;
    const match = { best: severance, episodes: [severanceEpisodes[0]!], alternatives: [], confidence: 0.98, reasons: [] };
    const input = [{ file: file!, parsed: parse(file!.relative), match }];
    const [item] = buildPreview(input, { mode: "media", preset: "jellyfin", targets: {} });
    expect(path.relative(path.join(tmp, dir), path.dirname(item!.target!)) || ".").toBe(path.dirname(expected));
    // A library is taken as it is
    const [other] = buildPreview(input, { mode: "media", preset: "jellyfin", targets: { series: path.join(tmp, dir) } });
    expect(path.relative(path.join(tmp, dir), path.dirname(other!.target!))).toBe("Severance (2022)/Season 01");
  });

  it("berechnet Ziele, Zustände und Zusammenfassung", async () => {
    const items = buildPreview(await inputs(), { mode: "media", preset: "jellyfin", targetRoot: "/media/tv" });
    const bySource = (n: string) => items.find((i) => i.source.endsWith(`/${n}`))!;

    const e1 = bySource(names[0]!);
    expect(e1.state).toBe("ready");
    expect(e1.target).toBe("/media/tv/Severance (2022)/Season 02/Severance (2022) - S02E01 - Hallo, Frau Cobel.mkv");
    expect(e1.companions).toEqual([
      {
        from: path.join(tmp, "tv/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.de.srt"),
        to: "/media/tv/Severance (2022)/Season 02/Severance (2022) - S02E01 - Hallo, Frau Cobel.de.srt",
      },
    ]);
    expect(bySource(names[2]!).state).toBe("needs_review");
    expect(bySource(names[3]!)).toMatchObject({ state: "skipped", reasons: [msg("jobs_reason_sample")] });
    expect(bySource(names[4]!)).toMatchObject({ state: "needs_review", reasons: [NO_MATCH] });
    expect(bySource(names[4]!).target).toBeUndefined();
  });

  it("Media plus Regeln: Regeln wirken nach dem Template auf den Dateinamen", async () => {
    const items = buildPreview(await inputs(), {
      mode: "both",
      preset: "jellyfin",
      targetRoot: "/media/tv",
      rules: [{ type: "replace", find: ", ", replace: " - " }, { type: "transliterate" }],
    });
    expect(items.find((i) => i.source.endsWith(names[0]!))!.target).toBe(
      "/media/tv/Severance (2022)/Season 02/Severance (2022) - S02E01 - Hallo - Frau Cobel.mkv",
    );
  });

  it("mit Pausen für andere Anfragen kommt dasselbe heraus", async () => {
    const list = await inputs();
    const config = { mode: "both" as const, targetRoot: "/media/tv", rules: [{ type: "transliterate" as const }] };
    expect(await buildPreviewPaced(list, config)).toEqual(buildPreview(list, config));
  });

  it("Regel-Modus benennt am Ort um", async () => {
    await touch("photos/IMG_1.JPG");
    const { files } = await scan(path.join(tmp, "photos"), { mode: "all" });
    const items = buildPreview(
      files.map((file) => ({ file, parsed: parse(file.relative) })),
      {
        mode: "rules",
        rules: [
          { type: "extension", case: "lower" },
          { type: "insert", text: "Urlaub ", position: "start" },
        ],
      },
    );
    expect(items[0]).toMatchObject({ state: "ready", target: path.join(tmp, "photos/Urlaub IMG_1.jpg") });
  });

  it("doppelte Ziele werden markiert", async () => {
    const base = (await inputs()).filter((i) => i.file.path.endsWith(names[0]!) || i.file.path.endsWith(names[1]!));
    const dup = { ...base[0]!, file: { ...base[0]!.file, path: `${base[0]!.file.path}.copy.mkv`, companions: [] } };
    const items = buildPreview([base[0]!, dup], { mode: "media", targetRoot: "/media/tv" });
    expect(items.every((i) => i.conflict === "duplicate")).toBe(true);
  });

  it("von mehreren Dateien mit demselben Ziel ist keine bereit, außer genau einer gewählten", async () => {
    const base = (await inputs()).find((i) => i.file.path.endsWith(names[0]!))!;
    const copy = (n: number, extra: Partial<PreviewInput> = {}) => ({
      ...base,
      ...extra,
      file: { ...base.file, path: `${base.file.path}.${n}.mkv`, companions: [] },
    });
    const states = (list: PreviewInput[]) => buildPreview(list, { mode: "media", targetRoot: "/media/tv" }).map((i) => i.state);
    expect(states([copy(1), copy(2), copy(3)])).toEqual(["needs_review", "needs_review", "needs_review"]);
    expect(states([copy(1), copy(2, { approved: true })])).toEqual(["needs_review", "ready"]);
    expect(states([copy(1, { approved: true }), copy(2, { approved: true })])).toEqual(["needs_review", "needs_review"]);
  });

  it("Trailer und Extras werden übersprungen, ein Ziel von Hand gilt trotzdem", async () => {
    await touch("m/Inception (2010).mkv", "m/Inception (2010)-trailer.mkv");
    const { files } = await scan(path.join(tmp, "m"));
    const best = { provider: "tmdb", id: "27205", kind: "movie" as const, title: "Inception", year: 2010 };
    const input = files.map((file) => ({
      file,
      parsed: parse(file.relative),
      match: { best, episodes: [], alternatives: [], confidence: 1, reasons: [] },
    }));
    const config = { mode: "media" as const, targetRoot: "/m" };
    const trailer = (list: PreviewInput[]) => buildPreview(list, config).find((i) => i.source.includes("trailer"))!;
    expect(trailer(input)).toMatchObject({ state: "skipped", reasons: [msg("jobs_reason_extra")] });
    expect(buildPreview(input, config).find((i) => !i.source.includes("trailer"))!.state).toBe("ready");
    expect(trailer(input.map((i) => ({ ...i, targetOverride: i.file.relative })))).toMatchObject({ state: "ready" });
  });

  it("manuelles Ziel und Ausschluss", async () => {
    const base = (await inputs()).filter((i) => i.file.path.endsWith(names[0]!) || i.file.path.endsWith(names[1]!));
    const items = buildPreview(
      [
        { ...base[0]!, targetOverride: "Custom/Name.mkv" },
        { ...base[1]!, excluded: true },
      ],
      { mode: "media", targetRoot: "/media/tv" },
    );
    expect(items[0]).toMatchObject({ state: "ready", target: "/media/tv/Custom/Name.mkv" });
    expect(items[1]).toMatchObject({ state: "skipped" });
  });

  it("eigenes Template statt Preset", async () => {
    const items = buildPreview(await inputs(), {
      mode: "media",
      template: { episode: "{n}/{s00e00}" },
      targetRoot: "/m",
    });
    expect(items.find((i) => i.source.endsWith(names[0]!))!.target).toBe("/m/Severance/S02E01.mkv");
  });
});

describe("ffprobe", () => {
  it("fragt einmal, ob ffprobe da ist; ohne läuft keine Datei", async () => {
    const available = vi.fn(async () => false);
    const probeFile = prober("ffprobe-does-not-exist", available);
    expect(await probeFile("/a.mkv")).toBeUndefined();
    expect(await probeFile("/b.mkv")).toBeUndefined();
    expect(available).toHaveBeenCalledTimes(1);
    expect(await hasFfprobe("ffprobe-does-not-exist")).toBe(false);
  });
});

describe("mapLimit", () => {
  it("Reihenfolge bleibt, höchstens limit gleichzeitig", async () => {
    let active = 0;
    let most = 0;
    const out = await mapLimit([5, 1, 4, 2, 3], 2, async (n) => {
      most = Math.max(most, ++active);
      await new Promise((r) => setTimeout(r, n));
      active--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30]);
    expect(most).toBe(2);
    expect(await mapLimit([], 3, async () => 1)).toEqual([]);
  });
});

describe("Angaben, die noch fehlen", () => {
  const preview = (relative: string, template: string, match: Partial<MatchResult> = {}) =>
    buildPreview(
      [
        {
          file: { path: `/dl/${relative}`, relative, size: 1, mtime: new Date(0), birthtime: new Date(0), inode: 1, companions: [] },
          parsed: parse(relative),
          match: {
            best: { provider: "tmdb", id: "603", kind: "movie", title: "The Matrix", year: 1999 },
            episodes: [],
            alternatives: [],
            confidence: 1,
            reasons: [],
            ...match,
          },
          approved: true,
        },
      ],
      { mode: "media", template: { movie: template }, targetRoot: "/m" },
    )[0]!;

  it("die ID aus dem Ordnernamen reicht, sonst gibt es keinen Namen", () => {
    expect(preview("The Matrix (1999) [imdbid-tt0133093]/matrix.mkv", "{n} [{imdb}]")).toMatchObject({
      state: "ready",
      target: "/m/The Matrix [tt0133093].mkv",
    });
    const without = preview("The Matrix (1999)/matrix.mkv", "{n} [{imdb}]");
    expect(without).toMatchObject({ state: "needs_review", reasons: [expect.stringContaining("jobs_reason_detailsFailed")] });
    expect(without.target).toBeUndefined();
  });
});
