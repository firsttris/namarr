import { describe, expect, it } from "vitest";
import { runningTimeCandidates, type SeasonFile, seasonDoubts, wordsOf } from "../src/matcher/doubts.ts";
import { namesAnother } from "../src/matcher/index.ts";

const MIN = 60;
/** A file of one episode, 42 minutes like the source says, unless said otherwise. */
const file = (n: number, over: Partial<SeasonFile> = {}): SeasonFile => ({
  name: `Harbor.Lights.S01E${String(n).padStart(2, "0")}.720p.mkv`,
  numbers: String(n),
  count: 1,
  duration: 42 * MIN,
  expected: 42 * MIN,
  ...over,
});
const season = (n: number, over: (i: number) => Partial<SeasonFile> = () => ({})) =>
  Array.from({ length: n }, (_, i) => file(i + 1, over(i)));
const causes = (files: SeasonFile[]) => seasonDoubts(files).files.map((d) => d?.cause);

describe("Laufzeit gegen die Quelle", () => {
  it("doppelt so lange Dateien sind zwei Folgen, auch wenn die ganze Staffel so lang ist", () => {
    const found = seasonDoubts(season(13, () => ({ duration: 84 * MIN })));
    expect(found.files.every((d) => d?.cause === "long" && d.times === 2)).toBe(true);
    expect(found.season).toEqual({ cause: "long", n: 13, total: 13, times: 2 });
  });
  it("eine einzelne doppelt so lange Datei wartet allein", () => {
    const found = seasonDoubts(season(13, (i) => (i === 0 ? { duration: 84 * MIN } : {})));
    expect(found.files[0]).toEqual({ cause: "long", times: 2 });
    expect(found.files.slice(1).every((d) => !d)).toBe(true);
    expect(found.season).toBeUndefined();
  });
  it.each([
    ["ein langer Pilot, den die Quelle selbst so lang nennt", 84, 84],
    ["eine grobe Angabe der Quelle: 45 statt 42", 42, 45],
    ["30 mit Werbung für 21", 21, 30],
    ["30 mit Werbung für 25", 25, 30],
    ["etwas länger, aber nicht doppelt", 60, 42],
  ])("%s ist kein Zweifel", (_, minutes, source) => {
    const files = season(8, (i) => (i === 0 ? { duration: minutes * MIN, expected: source * MIN } : {}));
    expect(causes(files)[0]).toBeUndefined();
  });
  it("Werbezeit in der Quelle: zwei Folgen fallen neben den anderen Dateien auf", () => {
    const files = season(8, (i) => ({ expected: 30 * MIN, duration: (i === 0 ? 42 : 21) * MIN }));
    expect(causes(files)[0]).toBe("long");
  });
  it("sagt die Quelle durchweg zu wenig, zählt nur, was auch aus der Staffel herausfällt", () => {
    const files = season(8, (i) => ({ expected: 25 * MIN, duration: (i === 0 ? 45 : 40) * MIN }));
    expect(causes(files).every((c) => !c)).toBe(true);
  });
  it("ohne Laufzeit der Datei oder der Quelle wird nichts gesagt", () => {
    expect(causes(season(8, () => ({ duration: undefined })))).toEqual(Array(8).fill(undefined));
    expect(causes(season(8, () => ({ duration: 84 * MIN, expected: undefined })))).toEqual(Array(8).fill(undefined));
  });
  it("eine Doppelfolge darf doppelt so lang sein", () => {
    expect(causes([file(1, { numbers: "1,2", count: 2, duration: 84 * MIN, expected: 84 * MIN })])).toEqual([undefined]);
  });
});

describe("Teile", () => {
  const part = (n: number, p: number, minutes: number, over: Partial<SeasonFile> = {}) =>
    file(n, { name: `Harbor.Lights.S01E0${n}.cd${p}.mkv`, part: p, duration: minutes * MIN, ...over });

  it("ganze Folgen auf einer Nummer sind keine Teile", () => {
    expect(causes([part(1, 1, 42), part(1, 2, 41)])).toEqual(["parts", "parts"]);
  });
  it("echte Teile, jeder deutlich kürzer, bleiben", () => {
    expect(causes([part(1, 1, 22), part(1, 2, 20)])).toEqual([undefined, undefined]);
    // A double length episode in two files
    expect(causes([part(1, 1, 43, { expected: 84 * MIN }), part(1, 2, 41, { expected: 84 * MIN })])).toEqual([undefined, undefined]);
    // The source counts the ads: 30 for two halves of 21
    expect(causes([part(1, 1, 11, { expected: 30 * MIN }), part(1, 2, 10, { expected: 30 * MIN })])).toEqual([undefined, undefined]);
  });
  it("eine ganze Folge als Teil wartet auch allein, etwa wenn die Dateien einzeln ankommen", () => {
    expect(causes([part(1, 2, 42)])).toEqual(["parts"]);
  });
  it("ohne Laufzeiten entscheidet der Name", () => {
    const silent = (p: number, name: string) => file(1, { name, part: p, duration: undefined });
    expect(causes([silent(1, "Harbor.Lights.S01E01.cd1.720p.mkv"), silent(2, "Harbor.Lights.S01E01.cd2.1080p.mkv")])).toEqual([
      undefined,
      undefined,
    ]);
    expect(causes([silent(1, "Harbor.Lights.S01E01a.mkv"), silent(2, "Harbor.Lights.S01E01b.mkv")])).toEqual([undefined, undefined]);
    expect(
      causes([silent(1, "Harbor.Lights.S01E01.The.Anchor.Part.1.mkv"), silent(2, "Harbor.Lights.S01E01.Red.Tide.Part.2.mkv")]),
    ).toEqual(["names", "names"]);
    expect(causes([silent(1, "Harbor.Lights.101.S01E01.cd1.mkv"), silent(2, "Harbor.Lights.102.S01E01.cd2.mkv")])).toEqual([
      "names",
      "names",
    ]);
  });
  it("eine bloße Zahl vor der Sprache ist der Teil, kein anderer Titel", () => {
    const silent = (p: number) => file(2, { name: `Harbor.Lights.S01E02.Title.${p}.GERMAN.mkv`, part: p, duration: undefined });
    expect(causes([silent(1), silent(2)])).toEqual([undefined, undefined]);
  });
  it("Prüfsumme, Gruppe und Qualität sind kein anderer Titel", () => {
    expect(wordsOf("[abc] Harbor Lights S01E01 Part 1 [1A2B3C4D].mkv", "abc")).toEqual(
      wordsOf("Harbor.Lights.S01E01.Part.2.German.1080p.WEB-DL.DDP5.1-xyz.mkv", "xyz"),
    );
  });
});

describe("die ganze Staffel", () => {
  it("ab zwei Dateien und einem Viertel der Staffel wartet alles", () => {
    const long = (n: number, total: number) => seasonDoubts(season(total, (i) => (i < n ? { duration: 84 * MIN } : {}))).season;
    expect(long(1, 4)).toBeUndefined();
    expect(long(2, 13)).toBeUndefined();
    expect(long(2, 8)).toEqual({ cause: "long", n: 2, total: 8, times: 2 });
    expect(long(4, 13)?.n).toBe(4);
  });
  it("Nummern, die die Quelle nicht hat, und Titel anderer Folgen zählen mit", () => {
    expect(seasonDoubts(season(8, (i) => (i < 3 ? { unlisted: true } : {}))).season?.cause).toBe("numbers");
    expect(seasonDoubts(season(8, (i) => (i < 3 ? { otherTitle: true } : {}))).season?.cause).toBe("titles");
    expect(seasonDoubts(season(8, (i) => (i < 1 ? { otherTitle: true } : {}))).season).toBeUndefined();
  });
});

describe("was gelesen werden muss", () => {
  const sizes = (n: number, size = (_: number) => 100) =>
    Array.from({ length: n }, (_, i) => ({ size: size(i), expected: 42 * MIN, part: undefined as number | undefined }));
  it("bei einer großen Staffel nur eine Stichprobe und auffällig große Dateien", () => {
    const files = sizes(500, (i) => (i === 77 ? 210 : 100));
    const asked = runningTimeCandidates(files);
    expect(asked).toContain(77);
    expect(asked.length).toBeLessThanOrEqual(5);
  });
  it("eine kleine Staffel ganz, Teile immer, ohne Laufzeit der Quelle nichts", () => {
    expect(runningTimeCandidates(sizes(5))).toEqual([0, 1, 2, 3, 4]);
    expect(runningTimeCandidates(sizes(40).map((f, i) => ({ ...f, part: i === 9 ? 2 : undefined })))).toContain(9);
    expect(runningTimeCandidates(sizes(40).map((f) => ({ ...f, expected: undefined })))).toEqual([]);
  });
  it("nach einem langen Fund alle", () => {
    const files = sizes(40).map((f, i) => ({ ...f, duration: i === 0 ? 84 * MIN : undefined }));
    expect(runningTimeCandidates(files)).toHaveLength(40);
  });
});

describe("Titel im Namen", () => {
  const list = [
    { season: 1, episode: 1, title: "The Broken Anchor" },
    { season: 1, episode: 2, title: "Red Tide Rising" },
    { season: 1, episode: 3, title: "Home" },
  ];
  it("der Titel einer anderen Folge hinter der Nummer widerspricht der Quelle", () => {
    expect(namesAnother("/x/Harbor.Lights.S01E01.Red.Tide.Rising.720p.mkv", [list[0]!], list)).toBe(true);
    expect(namesAnother("/x/Harbor Lights - 1x02 - The Broken Anchor.mkv", [list[1]!], list)).toBe(true);
  });
  it.each([
    "Harbor.Lights.S01E01.The.Broken.Anchor.mkv",
    "Harbor.Lights.S01E01.720p.mkv",
    // Too short to say something: a word of the release
    "Harbor.Lights.S01E01.Home.mkv",
    // Before the number it is the name of the show
    "Red.Tide.Rising.S01E01.mkv",
  ])("%s nicht", (name) => {
    expect(namesAnother(name, [list[0]!], list)).toBe(false);
  });
});

describe("Fehlalarme", () => {
  const holds = (files: SeasonFile[], size = files.length) => Boolean(seasonDoubts(files, size).season);

  it("ein doppelter Pilot oder ein doppeltes Finale hält nie die ganze Staffel an", () => {
    const short = season(4, (i) => (i === 0 || i === 3 ? { duration: 84 * MIN } : {}));
    expect(holds(short)).toBe(false);
    expect(causes(short)).toEqual(["long", undefined, undefined, "long"]);
    // Zwei in der Mitte sind etwas anderes
    expect(holds(season(4, (i) => (i === 1 || i === 2 ? { duration: 84 * MIN } : {})))).toBe(true);
  });

  it("bei einem Mittelwert der Quelle fällt eine Doppelfolge zwischen gleich langen Dateien auf", () => {
    const lengths = [41, 88, 46, 44, 50, 43, 45, 47];
    const files = season(8, (i) => ({ duration: lengths[i]! * MIN, expected: 45 * MIN }));
    expect(causes(files)[1]).toBe("long");
  });

  /** Seeded, so that a failure comes back. */
  const random = (seed: number) => () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const between = (next: () => number, from: number, to: number) => Math.round(from + next() * (to - from));
  type Kind = (next: () => number) => SeasonFile[];
  const of = (n: number, runs: (i: number) => number, says: (i: number) => number) =>
    Array.from({ length: n }, (_, i) => file(i + 1, { duration: runs(i) * MIN, expected: says(i) * MIN }));
  const kinds: [string, Kind][] = [
    [
      "Drama mit genauen Zeiten",
      (r) => {
        const n = between(r, 3, 16);
        const times = Array.from({ length: n }, () => between(r, 40, 65));
        return of(
          n,
          (i) => times[i]!,
          (i) => times[i]!,
        );
      },
    ],
    [
      "Sitcom",
      (r) =>
        of(
          between(r, 6, 24),
          () => between(r, 20, 24),
          () => 22,
        ),
    ],
    [
      "Anime",
      (r) =>
        of(
          between(r, 10, 26),
          () => between(r, 23, 25),
          () => 24,
        ),
    ],
    [
      "30 mit Werbung für 21",
      (r) =>
        of(
          between(r, 6, 24),
          () => between(r, 20, 23),
          () => 30,
        ),
    ],
    [
      "kurze Staffel mit doppeltem Pilot oder Finale und einem Mittelwert",
      (r) => {
        const n = between(r, 3, 6);
        const both = r() < 0.5;
        return of(
          n,
          (i) => (i === 0 || (both && i === n - 1) ? between(r, 82, 90) : between(r, 40, 45)),
          () => 43,
        );
      },
    ],
    [
      "längere Staffel mit doppeltem Pilot und Finale und einem Mittelwert",
      (r) => {
        const n = between(r, 7, 13);
        return of(
          n,
          (i) => (i === 0 || i === n - 1 ? between(r, 82, 90) : between(r, 40, 45)),
          () => 43,
        );
      },
    ],
    [
      "Streaming mit 35 bis 140 Minuten und einem Mittelwert",
      (r) => {
        const n = between(r, 6, 10);
        return of(
          n,
          () => between(r, 35, 140),
          () => 60,
        );
      },
    ],
  ];
  it.each(kinds)("%s: unter 5 %% der Staffeln werden angehalten", (_, kind) => {
    const next = random(4711);
    const held = Array.from({ length: 400 }, () => holds(kind(next))).filter(Boolean).length;
    expect(held).toBeLessThan(20);
  });
});
