import { describe, expect, it } from "vitest";
import { type FormatInput, formatPath, PRESETS } from "../src/formatter/index.ts";
import { parse } from "../src/parser/index.ts";

const film = (release: string, title = "Film"): FormatInput => ({
  parsed: parse(release),
  match: { provider: "tmdb", id: "1", kind: "movie", title, year: 2026 },
  original: release,
});

// Resolution 720p, no HDR, no audio codec.
const HD = film("Film.2026.720p.mkv");
// Audio DTS, no resolution, no HDR.
const DTS = film("Film.2026.DTS.mkv");
const BOTH = film("Film.2026.1080p.DTS.mkv");
const NONE = film("Film.2026.mkv");

const name = (template: string, input: FormatInput) => formatPath(template, input).replace(/\.mkv$/, "");

describe("fehlende Werte in Klammern nehmen ihr Trennzeichen mit", () => {
  it("der gemeldete Name", () => {
    const original = "A.Knight.of.the.Seven.Kingdoms.S01E06.720p.mkv";
    const out = formatPath("{n} {s00e00} {t} - [{vf}, {hdr}]", {
      parsed: parse(original),
      match: { provider: "tmdb", id: "1", kind: "series", title: "A Knight of the Seven Kingdoms" },
      episodes: [{ season: 1, episode: 6, title: "Der Morgen" }],
      original,
    });
    expect(out).toBe("A Knight of the Seven Kingdoms S01E06 Der Morgen - [720p].mkv");
  });

  it.each([
    ["[{vf}, {hdr}]", HD, "[720p]"],
    ["[{hdr}, {ac}]", DTS, "[DTS]"],
    ["[{vf}, {hdr}, {ac}]", BOTH, "[1080p, DTS]"],
    ["[{hdr}, {vf}, {source}]", HD, "[720p]"],
    ["({vf}; {hdr})", HD, "(720p)"],
    ["[{vf} | {hdr}]", HD, "[720p]"],
    ["[{hdr} · {vf}]", HD, "[720p]"],
    ["[{vf} + {hdr}]", HD, "[720p]"],
    ["[{vf} - {hdr}]", HD, "[720p]"],
    ["[{vf} – {hdr}]", HD, "[720p]"],
    ["[{vf} {hdr}]", HD, "[720p]"],
    ["[{vf}-{hdr}]", HD, "[720p]"],
    ["[{hdr}_{vf}]", HD, "[720p]"],
    ["[{vf}.{hdr}]", HD, "[720p]"],
    ["[{vf} {hdr}-{group}]", HD, "[720p]"],
    ["[DE, {hdr}]", HD, "[DE]"],
    ["[HDR {hdr}, {vf}]", HD, "[HDR, 720p]"],
    ["[{vf}, {hdr}]", DTS, ""],
    ["[, {hdr}]", HD, ""],
    ["[{vf}, ({hdr})]", HD, "[720p]"],
    ["({y} [{vf}, {hdr}])", HD, "(2026 [720p])"],
    ["({y}, [{hdr}])", HD, "(2026)"],
    ["[{vf} ({hdr}, {ac}), {source}]", BOTH, "[1080p (DTS)]"],
    ["\\{x\\} [{vf}, {hdr}]", HD, "{x} [720p]"],
    ["[{vf}, {hdr|default:''}]", HD, "[720p]"],
    ["[{vf}{?y}, {hdr}{/}]", HD, "[720p]"],
  ])("%s", (template, input, expected) => {
    expect(name(`Film ${template}`, input)).toBe(`Film ${expected}`.trim());
  });

  it("über mehrere Ordner", () => {
    expect(name("{n} [{vf}, {hdr}]/{n} ({hdr}, {y})", HD)).toBe("Film [720p]/Film (2026)");
  });

  it.each([
    // Text of a value stays as it is.
    ["[{n}, {hdr}]", film("Film.2026.mkv", "Ja, Nein,"), "[Ja, Nein,]"],
    ["[{n}{hdr}]", film("Film.2026.mkv", "Ja -"), "[Ja -]"],
    ["{n}", film("Film.2026.mkv", "[A, ] ( )"), "[A, ] ( )"],
    ["[{n}, {hdr}]", film("Film.2026.mkv", "A (, B"), "[A (, B]"],
    // No value is missing: the user's text stays.
    ["[DC, ]", NONE, "[DC, ]"],
    ["[{vf}, ]", HD, "[720p, ]"],
    // A label belongs to its value: as before.
    ["[tvdbid-{tvdb}]", NONE, "[tvdbid-]"],
    ["[imdbid-{imdb}]", NONE, "[imdbid-]"],
    ["[imdbid-{imdb}, {hdr}]", NONE, "[imdbid-]"],
    ["[tvdbid-{tvdb} {vf}]", HD, "[tvdbid- 720p]"],
    ["\\{tmdb-{imdb}\\}", NONE, "{tmdb-}"],
    ["[{af}ch, {vf}]", HD, "[ch, 720p]"],
  ])("lässt %s stehen", (template, input, expected) => {
    expect(name(template, input)).toBe(expected);
  });

  it("die eingebauten Formate bleiben, wie sie waren", () => {
    expect(formatPath(PRESETS.jellyfin!.movie, HD)).toBe("Film (2026)/Film (2026).mkv");
  });
});

describe("eine leere Klammer lässt kein Trennzeichen davor stehen", () => {
  const moorland = (title?: string): FormatInput => ({
    parsed: parse("moorland.s03e04.mkv"),
    match: { provider: "tmdb", id: "1", kind: "series", title: "Moorland" },
    episodes: [{ season: 3, episode: 4, title }],
    original: "moorland.s03e04.mkv",
  });

  it.each([
    ["{n} {s00e00} - [{vf}, {ac}]", "Moorland S03E04"],
    ["{n} {s00e00} – [{vf}]", "Moorland S03E04"],
    ["{n} {s00e00}, ({vf})", "Moorland S03E04"],
    ["{n} {s00e00}-[{vf}]", "Moorland S03E04"],
    ["{n} {s00e00} . [{vf}]", "Moorland S03E04"],
    ["{n} {s00e00} - [{vf}] [{ac}]", "Moorland S03E04"],
    ["{n} {s00e00} - {t} - [{vf}]", "Moorland S03E04"],
    // Text follows: one separator stays.
    ["{n} - [{vf}] - {s00e00}", "Moorland - S03E04"],
    ["{n} - [{vf}] {s00e00}", "Moorland - S03E04"],
    ["{n} [{vf}] - {s00e00}", "Moorland - S03E04"],
    ["{n} - [{vf}]/{s00e00}", "Moorland/S03E04"],
    // Not a separator: text of the format that belongs to the word before.
    ["{n} Disney+ [{vf}]", "Moorland Disney+"],
    ["{n} {s00e00} - x[{vf}]", "Moorland S03E04 - x"],
  ])("%s", (template, expected) => {
    expect(name(template, moorland())).toBe(expected);
  });

  it("nimmt nie etwas vom Titel", () => {
    const input = film("Film.2026.mkv", "Ja -");
    expect(name("{n} [{vf}]", input)).toBe("Ja -");
    expect(name("{n}, [{vf}]", input)).toBe("Ja -");
  });
});

describe("eine leere Klammer nimmt nie das Letzte aus einem Teil des Pfads", () => {
  const untitled: FormatInput = {
    parsed: parse("moorland.s03e04.mkv"),
    match: { provider: "tmdb", id: "1", kind: "series", title: "Moorland" },
    episodes: [{ season: 3, episode: 4 }],
    original: "moorland.s03e04.mkv",
  };

  it.each([
    ["{t} - [{vf}]", "-"],
    ["{n}/{t} - [{vf}]", "Moorland/-"],
    ["{t} - [{vf}]/{n}", "-/Moorland"],
    ["{n}/ - [{vf}]", "Moorland/-"],
  ])("%s", (template, expected) => {
    expect(name(template, untitled)).toBe(expected);
  });
});
