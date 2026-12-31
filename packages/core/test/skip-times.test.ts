import { describe, expect, it } from "vitest";
import { type IntroDbRow, parseFfprobe, type SkipInput, skipTimes } from "../src/index.ts";

const row = (segment: string, start: number, end: number | null): IntroDbRow => ({ segment, start, end });
/** An episode of 50 minutes. */
const times = (input: Omit<SkipInput, "duration">, duration = 3000) => skipTimes({ duration, ...input });
const nothing = { intro: null, recap: null, credits: null, afterCredits: false };

describe("Zeiten für Vorspann, Rückblick und Abspann", () => {
  it("nimmt Kapitel vor dem Tonvergleich und den vor IntroDB, je Abschnitt einzeln", () => {
    const found = times({
      marks: [{ kind: "intro", start: 60, end: 90 }],
      heard: { intro: { start: 61, end: 91, sure: true }, credits: { start: 2900, end: 3000, sure: false } },
      introdb: [row("intro", 62, 92), row("recap", 0, 40), row("outro", 2800, 3000)],
    });
    expect(found).toEqual({
      intro: { start: 60, end: 90, source: "chapters", sure: true },
      recap: { start: 0, end: 40, source: "introdb", sure: true },
      credits: { start: 2900, end: 3000, source: "sound", sure: false },
      afterCredits: false,
    });
  });

  it("hält IntroDB für sicher, wenn der Abspann dort 8 s vor bis 20 s nach dem Dateiende endet", () => {
    const sure = (end: number) => times({ introdb: [row("intro", 100, 130), row("outro", 2900, end)] }).intro!.sure;
    expect([2992, 3000, 3020].map(sure)).toEqual([true, true, true]);
    expect([2991.9, 3020.1].map(sure)).toEqual([false, false]);
    expect(times({ introdb: [row("intro", 100, 130)] }).intro).toEqual({ start: 100, end: 130, source: "introdb", sure: false });
    expect(times({ introdb: [row("outro", 2900, null)] }).credits).toEqual({ start: 2900, end: 3000, source: "introdb", sure: false });
  });

  it("gibt nichts aus, was länger als die Datei ist", () => {
    expect(times({ introdb: [row("outro", 2900, 3015)] }).credits).toMatchObject({ end: 3000, sure: true });
  });

  it("verwirft Unsinn", () => {
    for (const [start, end] of [
      [100, 104.9],
      [100, 400.1],
      [1500.1, 1530],
    ]) {
      const found = times({ introdb: [row("intro", start!, end!), row("recap", start!, end!)] });
      expect(found, `${start}-${end}`).toEqual(nothing);
    }
    expect(times({ introdb: [row("intro", 100, null)] })).toEqual(nothing);
    expect(times({ introdb: [row("outro", 1499, 3000)] })).toEqual(nothing);
    expect(times({ introdb: [row("outro", 3000, 3010)] })).toEqual(nothing);
    // A film may call its first scene "Opening"
    expect(times({ marks: [{ kind: "intro", start: 0, end: 600 }] })).toEqual(nothing);
  });

  it("sagt, ob nach dem Abspann noch etwas kommt", () => {
    expect(times({ marks: [{ kind: "credits", start: 2800, end: 2950 }] }).afterCredits).toBe(true);
    expect(times({ marks: [{ kind: "credits", start: 2800, end: 2996 }] }).afterCredits).toBe(false);
    expect(times({ introdb: [row("outro", 2900, 3000), row("post-credits", 2990, 3000)] }).afterCredits).toBe(true);
    expect(times({ introdb: [row("preview", 2990, 3000)] })).toEqual(nothing);
  });

  it("gibt ohne bekannte Länge nur Vorspann und Rückblick aus, und nicht als sicher", () => {
    const found = skipTimes({ introdb: [row("intro", 100, 130), row("outro", 2900, 3000)] });
    expect(found).toEqual({ ...nothing, intro: { start: 100, end: 130, source: "introdb", sure: false } });
  });

  it("erkennt die Kapitel an ihrem Namen, in der Zeit ab dem Dateianfang", () => {
    const chapter = (start: number, end: number, title: string) => ({ start_time: String(start), end_time: String(end), tags: { title } });
    const info = parseFfprobe({
      format: { start_time: "10.000000", duration: "3000" },
      chapters: [
        chapter(10, 50, "Previously on Show"),
        chapter(50, 80, "Introduction"),
        chapter(80, 110, "Opening"),
        chapter(110, 2910, "Episode"),
        chapter(2910, 3010, "End Credits"),
      ],
    });
    expect(info.segmentChapters).toEqual([
      { kind: "recap", start: 0, end: 40 },
      { kind: "intro", start: 70, end: 100 },
      { kind: "credits", start: 2900, end: 3000 },
    ]);
  });

  it("liest aus einem Kapitel für die Szene nach dem Abspann, dass noch etwas kommt", () => {
    for (const title of ["Post-Credits", "After Credits", "Mid-Credits Scene", "Post Credits Scene 2", "Nach dem Abspann"]) {
      const info = parseFfprobe({ chapters: [{ start_time: "2900", end_time: "3000", tags: { title } }] });
      expect(times({ marks: info.segmentChapters }), title).toEqual({ ...nothing, afterCredits: true });
    }
  });

  const named = (title: string) =>
    parseFfprobe({ chapters: [{ start_time: "100", end_time: "250", tags: { title } }] }).segmentChapters?.[0]?.kind;

  it("liest nur Kapitel, deren ganzer Name es sagt", () => {
    // A scene that only contains one of the words; writing is generous, reading is not
    for (const title of ["The Opening Night", "Closing Time", "A Never Ending Story"]) expect(named(title), title).toBeUndefined();
    for (const title of ["Intro", "02. Opening", "OP1", "Opening Credits", "Vorspann", "Main Title"])
      expect(named(title), title).toBe("intro");
    for (const title of ["Credits", "End Credits", "Ending", "ED", "Outro", "Closing Credits", "Abspann"])
      expect(named(title), title).toBe("credits");
    for (const title of ["Recap", "Previously", "Rückblick", "Was bisher geschah"]) expect(named(title), title).toBe("recap");
  });
});
