import { describe, expect, it } from "vitest";
import { clockText, draftOf, episodeCode, isSplit, overlapsCredits, parseClock, pickOf } from "~/lib/intro";
import type { IntroRow } from "~/server/intro.server";

const row = (more: Partial<IntroRow> = {}): IntroRow => ({
  fileId: 1,
  file: "a.mkv",
  season: 1,
  episode: 1,
  duration: 1500,
  intro: { start: 62.4, end: 92, sure: true },
  credits: { start: 1400, end: 1500, sure: false },
  scan: { seen: "x", size: 1, hardlinked: false, starts: [], keptIntro: false, keptCredits: false },
  ...more,
});
const picks = (r: IntroRow) => pickOf(r, (kind) => draftOf(r, kind));

describe("Zeiten", () => {
  it.each([
    [0, "0:00"],
    [62.4, "1:02.4"],
    [3600.04, "1:00:00"],
  ])("schreibt %s als %s", (s, text) => expect(clockText(s)).toBe(text));

  it.each([
    ["1:02.4", 62.4],
    ["1:02,4", 62.4],
    ["62", 62],
    ["1:00:05", 3605],
    ["1:75", undefined],
    ["", undefined],
    ["abc", undefined],
  ])("liest „%s“", (text, s) => expect(parseClock(text)).toBe(s));
});

describe("Was angehakt ist", () => {
  it("nur das Sichere ist vorab angehakt", () => {
    expect(picks(row())).toEqual({ fileId: 1, intro: { start: 62.4, end: 92 } });
  });

  it("nichts bei einer Datei, die nicht geschrieben werden kann oder den Vorspann schon hat", () => {
    expect(picks(row({ refused: "x" }))).toBeUndefined();
    expect(picks(row({ scan: { ...row().scan!, keptIntro: true } }))).toBeUndefined();
    expect(picks(row({ intro: undefined }))).toBeUndefined();
  });

  it("nichts bei Zeiten, die nicht in die Folge passen", () => {
    expect(pickOf(row(), () => ({ from: "1:00", to: "99:00", ticked: true }))).toBeUndefined();
    expect(pickOf(row(), () => ({ from: "2:00", to: "1:00", ticked: true }))).toBeUndefined();
  });
});

describe("Vorspann, der in den Abspann reicht", () => {
  const draft = (to: string, ticked: boolean) => (kind: "intro" | "credits") =>
    kind === "intro" ? { from: "1:00", to, ticked: true } : { from: "20:00", to: "25:00", ticked };

  it("lässt sich nicht anhaken", () => {
    expect(overlapsCredits(row(), draft("21:00", true))).toBe(true);
    expect(pickOf(row(), draft("21:00", true))).toEqual({ fileId: 1, credits: { start: 1200, end: 1500 } });
  });

  it("geht, solange der Abspann nicht geschrieben wird oder die Datei ihn schon hat", () => {
    expect(overlapsCredits(row(), draft("21:00", false))).toBe(false);
    expect(overlapsCredits(row({ scan: { ...row().scan!, keptCredits: true } }), draft("21:00", true))).toBe(false);
    expect(overlapsCredits(row(), draft("2:00", true))).toBe(false);
  });
});

it("nennt eine Folge mit beiden Nummern, wenn die Datei zwei hat", () => {
  expect(episodeCode(row())).toBe("S01E01");
  expect(episodeCode(row({ episodeEnd: 2 }))).toBe("S01E01E02");
});

it("merkt, wenn ein Kapitel der Datei mitten im Vorspann beginnt", () => {
  expect(isSplit([0, 15], 5, 25)).toBe(true);
  expect(isSplit([0, 5.4, 25.2], 5, 25)).toBe(false);
});
