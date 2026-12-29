import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { explainName } from "../src/formatter/explain.ts";
import { type FormatInput, formatPath, PRESETS } from "../src/formatter/index.ts";
import { FILTERS, parseTemplate, scanTemplate, TemplateError, TOKEN_NAMES } from "../src/formatter/template.ts";
import { parse } from "../src/parser/index.ts";

const series = (original: string, extra: Partial<FormatInput> = {}): FormatInput => ({
  parsed: parse(original),
  match: { provider: "tvdb", id: "433631", kind: "series", title: "A Knight of the Seven Kingdoms", year: 2026 },
  episodes: [{ season: 1, episode: 6, title: "Der Morgen" }],
  original,
  ...extra,
});
const KNIGHT = "A.Knight.of.the.Seven.Kingdoms.S01E06.German.DL.720p.BluRay.x264-AIDA.mkv";

const row = (template: string, input: FormatInput, name: string, path?: string) => {
  const found = explainName(template, input, path).rows.find((r) => r.type === "token" && r.name === name);
  if (found?.type !== "token") throw new Error(`keine Zeile für ${name}`);
  return found;
};

const PIECES = [
  "{",
  "}",
  "{/}",
  "?",
  "!",
  "|",
  ":",
  "'",
  "/",
  "\\",
  " ",
  " - ",
  ".",
  "-",
  "_",
  "(",
  ")",
  "[",
  "]",
  ",",
  "S",
  "ü",
  "ü",
  "?*",
  "..",
];
const template = fc
  .array(
    fc.oneof(
      fc.constantFrom(...TOKEN_NAMES).map((t) => `{${t}}`),
      fc.tuple(fc.constantFrom(...TOKEN_NAMES), fc.constantFrom(...Object.keys(FILTERS))).map(([t, f]) => `{${t}|${f}}`),
      fc.tuple(fc.constantFrom("?", "!"), fc.constantFrom(...TOKEN_NAMES)).map(([c, t]) => `{${c}${t}}`),
      fc.constant("{/}"),
      fc.constantFrom(...PIECES),
    ),
    { maxLength: 24 },
  )
  .map((parts) => parts.join(""));
const words = fc.string({
  unit: fc.constantFrom("a", "B", "ü", "̈", " ", ".", ":", "?", "/", "\\", "(", ")", "[", "]", ",", "-", '"', "😀"),
  maxLength: 40,
});
const input = fc.record({
  title: words,
  episode: words,
  suffix: fc.constantFrom(".mkv", ".de.forced.srt", ""),
  release: fc.constantFrom("S01E02.1080p.WEB-DL.DDP5.1.x265-GRP", "S01E01E02", "2019.Final.Cut.German.DL", "", "[tvdbid-12]"),
  stem: words,
});

describe("Erklärung eines Namens", () => {
  it("die Stücke ergeben zusammen genau das, was formatPath liefert", () => {
    let checked = 0;
    fc.assert(
      fc.property(template, input, fc.boolean(), (t, x, posix) => {
        try {
          parseTemplate(t);
        } catch (e) {
          if (e instanceof TemplateError) return;
          throw e;
        }
        const original = `${x.stem.replace(/[\\/]/g, "")} ${x.release}${x.suffix}`;
        const file = series(original, {
          match: { provider: "tvdb", id: "1", kind: "series", title: x.title, year: 2020 },
          episodes: [{ season: 1, episode: 2, title: x.episode }],
        });
        const options = { target: posix ? ("posix" as const) : ("windows" as const), maxSegmentBytes: posix ? 255 : 24 };
        const explained = explainName(t, file, `/data/${x.title}/${original}`, options);
        const expected = formatPath(t, file, options);
        expect(explained.pieces.map((p) => p.text).join("")).toBe(expected);
        expect(explained.path).toBe(expected);
        checked++;
      }),
      { numRuns: 3000 },
    );
    expect(checked).toBeGreaterThan(500);
  });

  it("jedes Stück kennt seine Stelle im Format", () => {
    const t = "{n} ({y})/{s00e00}{?t} - {t}{/}";
    const out = explainName(t, series(KNIGHT));
    expect(out.pieces.map((p) => [p.text, p.start, p.token])).toEqual([
      ["A Knight of the Seven Kingdoms", 0, "n"],
      [" (", 3, undefined],
      ["2026", 5, "y"],
      [")/", 8, undefined],
      ["S01E06", 10, "s00e00"],
      [" - ", 22, undefined],
      ["Der Morgen", 25, "t"],
      [".mkv", -1, undefined],
    ]);
  });

  it("nennt die Metadaten-Quelle und womit sie gefunden wurde", () => {
    expect(row("{n}", series(KNIGHT), "n")).toMatchObject({
      source: { from: "source", provider: "tvdb" },
      foundBy: "A.Knight.of.the.Seven.Kingdoms",
    });
  });

  it.each([
    ["s00e00", "S01E06"],
    ["vf", "720p"],
    ["vc", "x264"],
    ["source", "BluRay"],
    ["group", "-AIDA"],
    ["lang", "German.DL"],
  ])("{%s} steht im Dateinamen als %s", (token, quote) => {
    expect(row(`{${token}}`, series(KNIGHT), token).source).toEqual({ from: "name", quote });
  });

  it("nennt den Ordner, wenn nur er den Wert sagt", () => {
    const path = "/data/Moorland.S03.2160p.WEB-DL/s03e04.mkv";
    const file: FormatInput = { parsed: parse("Moorland.S03.2160p.WEB-DL/s03e04.mkv"), original: "s03e04.mkv" };
    expect(row("{vf}", file, "vf", path).source).toEqual({ from: "folder", quote: "2160p" });
  });

  it("nennt die Datei selbst, was aus den Medieninfos kommt", () => {
    const parsed = parse("Film.2021.mkv");
    parsed.release.resolution = "2160p";
    expect(row("{vf}", { parsed, original: "Film.2021.mkv" }, "vf").source).toEqual({ from: "media" });
  });

  it("nennt den Ersatzwert aus dem Format und fehlende Werte", () => {
    const file = series("moorland.s03e04.mkv");
    expect(row("{vf|default:'SD'}", file, "vf")).toMatchObject({ value: "SD", source: { from: "fallback" }, filters: ["default"] });
    expect(row("{hdr}", file, "hdr")).toMatchObject({ value: "", source: undefined });
  });

  it("sagt, wenn ein Wert für den Dateinamen geändert wurde", () => {
    const file = series(KNIGHT, { episodes: [{ season: 1, episode: 6, title: "Wer: ist der Lotse?" }] });
    expect(row("{t}", file, "t")).toMatchObject({ value: "Wer - ist der Lotse", changed: "characters" });
    expect(row("{n}", series(KNIGHT), "n").changed).toBeUndefined();
    const long = explainName("{n}", series(KNIGHT), undefined, { maxSegmentBytes: 16 });
    expect(long.rows[0]).toMatchObject({ changed: "shortened" });
  });

  it("Bedingungen: was nicht gilt, ist als unbenutzt markiert", () => {
    const t = "{n}{?hdr} {hdr}{/}{!hdr} SDR{/}";
    const out = explainName(t, series(KNIGHT));
    expect(out.rows.filter((r) => r.type === "if")).toMatchObject([
      { name: "hdr", negate: false, used: false },
      { name: "hdr", negate: true, used: true },
    ]);
    expect(out.unused).toEqual([{ start: 3, end: 18 }]);
    expect(out.rows.some((r) => r.type === "token" && r.name === "hdr")).toBe(false);
  });

  it("markiert im alten Dateinamen, was verstanden wurde", () => {
    const out = explainName("{n}", series(KNIGHT));
    expect(out.marks.map((m) => [m.field, KNIGHT.slice(m.start, m.end)])).toContainEqual(["title", "A.Knight.of.the.Seven.Kingdoms"]);
    expect(out.marks.map((m) => [m.field, KNIGHT.slice(m.start, m.end)])).toContainEqual(["resolution", "720p"]);
  });

  it("die eingebauten Formate erklären sich für jede Datei", () => {
    for (const preset of Object.values(PRESETS))
      expect(explainName(preset.episode, series(KNIGHT)).path).toBe(formatPath(preset.episode, series(KNIGHT)));
  });
});

describe("Fehler im Format", () => {
  const problems = (t: string) =>
    scanTemplate(t).problems.map(({ code, start, end, value, suggestion }) => ({ code, start, end, value, suggestion }));

  it.each([
    ["{n", "missingClose", 0, 1],
    ["n}", "unexpectedClose", 1, 2],
    ["x{/}", "endWithoutBlock", 1, 4],
    ["{?t} x", "unclosedBlock", 0, 4],
    ["{n|nope}", "unknownFilter", 0, 8],
  ])("%s: %s", (t, code, start, end) => {
    expect(problems(t)[0]).toMatchObject({ code, start, end });
  });

  it("ein unbekannter Baustein ist nur eine Warnung, mit Vorschlag", () => {
    expect(problems("{n} {tt}")).toEqual([{ code: "unknownToken", start: 4, end: 8, value: "tt", suggestion: "t" }]);
    expect(() => parseTemplate("{n} {tt}")).not.toThrow();
    expect(formatPath("{n}{tt}", series(KNIGHT))).toBe("A Knight of the Seven Kingdoms.mkv");
  });

  it("auch in Bedingungen", () => {
    expect(problems("{?editon}x{/}")).toMatchObject([{ code: "unknownToken", value: "editon", suggestion: "edition" }]);
  });
});
