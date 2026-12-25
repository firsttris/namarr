import { describe, expect, it } from "vitest";
import { missingLanguages, subtitleLanguage } from "../src/scanner/subtitles.ts";

const video = "Film (2006).mkv";
const missing = (names: string[], wanted = ["de", "en"], embedded: { language?: string; forced: boolean }[] = []) =>
  missingLanguages(video, names, embedded, wanted);

describe("welche Untertitel fehlen", () => {
  it("ohne Untertitel alle gewünschten", () => expect(missing([video])).toEqual(["de", "en"]));

  it("erkennt die Sprache, wie auch immer sie geschrieben ist", () => {
    for (const tag of ["de", "DE", "ger", "deu", "de-DE", "de.sdh", "de.hi", "default.de"])
      expect(missing([`Film (2006).${tag}.srt`]), tag).toEqual(["en"]);
    expect(missing(["Film (2006).en.ass", "film (2006).DE.sub"])).toEqual([]);
  });

  it("erzwungene, ohne Sprache und die eines anderen Films zählen nicht", () => {
    expect(missing(["Film (2006).de.forced.srt", "Film (2006).srt", "Film (2006) 2.de.srt", "Film (2006).de.nfo"])).toEqual(["de", "en"]);
  });

  it("eingebettete zählen, erzwungene nicht", () => {
    expect(
      missing([], ["de", "en", "fr"], [{ language: "ger", forced: false }, { language: "eng", forced: true }, { forced: false }]),
    ).toEqual(["en", "fr"]);
  });

  it("eine Sprache ohne Land reicht für ihre Länder, ein anderes Land nicht", () => {
    expect(missing(["Film (2006).pt.srt"], ["pt-br", "pt-pt"])).toEqual([]);
    expect(missing(["Film (2006).pt-pt.srt"], ["pt-br", "pt-pt"])).toEqual(["pt-br"]);
  });
});

it("liest die Sprache einer Kennung", () => {
  expect([".de.srt", ".ger.forced.srt", ".pt-BR.srt", ".srt", ".hi.srt"].map(subtitleLanguage)).toEqual([
    "de",
    undefined,
    "pt-br",
    undefined,
    undefined,
  ]);
});
