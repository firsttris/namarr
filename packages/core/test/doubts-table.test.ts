import { describe, expect, it } from "vitest";
import { runningTimeCandidates, type SeasonFile, seasonDoubts } from "../src/matcher/doubts.ts";

// Both sides of the length rules over random seasons, as limits: a change shows what it costs and what it finds.

/** Seeded, so that a failure comes back. */
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
  return { next, between: (from: number, to: number) => Math.round(from + next() * (to - from)) };
}
type Random = ReturnType<typeof random>;
/** A file: minutes it runs, minutes the source says for its episode, and whether it holds two. */
type Entry = { runs: number; says: number; double?: boolean };
type Kind = (r: Random) => Entry[];
const SEASONS = 4000;

const many = (n: number, entry: (i: number) => Entry) => Array.from({ length: n }, (_, i) => entry(i));
const files = (entries: Entry[]): SeasonFile[] =>
  entries.map((e, i) => ({ name: `x.S01E${i + 1}.mkv`, numbers: String(i + 1), count: 1, duration: e.runs * 60, expected: e.says * 60 }));
/** As the server reads them: a few, by size, then again with what those told. A file is as large as it is long. */
function sampled(all: SeasonFile[], r: Random): SeasonFile[] {
  const sizes = all.map((f) => (f.duration! * r.between(80, 120)) / 100);
  const read = all.map((f) => ({ ...f, duration: undefined as number | undefined }));
  for (let round = 0; round < 2; round++)
    for (const i of runningTimeCandidates(read.map((f, k) => ({ ...f, size: sizes[k]! })))) read[i]!.duration = all[i]!.duration;
  return read;
}

/** As many files as there are, out of a season the source lists longer: no exact fit. */
const listed = (entries: Entry[]) => entries.length + entries.filter((e) => e.double).length;

/** `length` of one episode; the source says `says`, or each episode's own length. */
const plain =
  (n: [number, number], length: [number, number], says?: number): Kind =>
  (r) =>
    many(r.between(...n), () => {
      const runs = r.between(...length);
      return { runs, says: says ?? runs };
    });

/** `doubles` picks the files that hold two episodes. */
const withDoubles =
  (n: [number, number], length: [number, number], says: number | undefined, doubles: (r: Random, n: number) => number): Kind =>
  (r) => {
    const count = r.between(...n);
    const two = doubles(r, count);
    return many(count, (i) => {
      const one = r.between(...length);
      // Spread over the season, not only at its ends
      const double = two >= count || Math.floor(((i + 1) * two) / count) > Math.floor((i * two) / count);
      return { runs: double ? one + r.between(...length) : one, says: says ?? one, double };
    });
  };
const half = (_: Random, n: number) => Math.round(n / 2);

/** Kind, and the share of seasons held without cause, in percent. */
const single: [string, Kind, number][] = [
  ["Drama 42", plain([6, 13], [40, 44], 42), 1],
  ["Drama mit Zeiten je Folge", plain([6, 13], [40, 65]), 1],
  ["Sitcom 22", plain([8, 24], [20, 24], 22), 1],
  ["Werbung: 30 für 21", plain([8, 24], [20, 23], 30), 1],
  ["Werbung: 66 für 42", plain([8, 24], [40, 44], 66), 1],
  ["Anime 24", plain([10, 26], [23, 25], 24), 1],
  [
    "Drama mit doppeltem Pilot und Finale, Mittelwert",
    (r) => {
      const n = r.between(3, 13);
      return many(n, (i) => ({ runs: i === 0 || i === n - 1 ? r.between(82, 90) : r.between(40, 45), says: 43 }));
    },
    1,
  ],
  [
    // Three or four of twelve are a quarter of the season: then it is held, whatever makes them long
    "Sitcom mit einer bis vier langen Folgen",
    (r) => {
      const n = r.between(12, 24);
      const long = r.between(1, 4);
      return many(n, (i) => ({ runs: i > 0 && i <= long ? r.between(40, 45) : r.between(20, 23), says: 22 }));
    },
    10,
  ],
  ["Dokumentation 30 bis 100, Mittelwert", plain([6, 13], [30, 100], 65), 10],
  [
    "Streaming 40 bis 60, einzelne 70 bis 140, Mittelwert",
    (r) => many(r.between(6, 13), () => ({ runs: r.next() < 0.15 ? r.between(70, 140) : r.between(40, 60), says: 57 })),
    9,
  ],
  // Short seasons of anything between 35 and 140 minutes fall into two groups by chance (12 % from eight files on)
  ["Streaming 35 bis 140, Mittelwert", plain([6, 10], [35, 140], 60), 21],
  ["Dokumentation 40 bis 100, Vorgabe 45", plain([6, 13], [40, 100], 45), 18],
];

/** Kind, and the share of files with two episodes that do not ask, in percent. */
const double: [string, Kind, number][] = [
  ["Sitcom, zur Hälfte doppelt", withDoubles([8, 20], [20, 23], 22, half), 0.5],
  ["Drama, zur Hälfte doppelt", withDoubles([8, 13], [40, 44], 42, half), 0.5],
  ["Sitcom, eine oder zwei doppelt", withDoubles([8, 20], [20, 23], 22, (r) => r.between(1, 2)), 0.5],
  ["Drama, ganz doppelt", withDoubles([6, 13], [40, 44], 42, (_, n) => n), 0.5],
  ["verschieden lang (38 bis 60) um 48, zur Hälfte doppelt", withDoubles([8, 13], [38, 60], 48, half), 11],
  ["verschieden lang (38 bis 60) um 48, zwei doppelt", withDoubles([8, 13], [38, 60], 48, () => 2), 15],
  ["verschieden lang (38 bis 60) um 48, eine doppelt", withDoubles([8, 13], [38, 60], 48, () => 1), 18],
];

describe("Tabelle der Staffelarten", () => {
  it.each(single)("%s: ohne Grund angehalten höchstens %s", (_, kind, limit) => {
    const r = random(4711);
    let held = 0;
    for (let i = 0; i < SEASONS; i++) {
      const entries = kind(r);
      if (seasonDoubts(files(entries), entries.length).season) held++;
    }
    expect((100 * held) / SEASONS).toBeLessThanOrEqual(limit);
  });

  it.each(double)("%s, durch die Stichprobe: Doppelfolgen, die nicht fragen, höchstens %s", (_, kind, limit) => {
    const r = random(815);
    let all = 0;
    let missed = 0;
    for (let i = 0; i < SEASONS; i++) {
      const entries = kind(r);
      const found = seasonDoubts(sampled(files(entries), r), listed(entries));
      entries.forEach((e, k) => {
        if (!e.double) return;
        all++;
        if (!found.season && !found.files[k]) missed++;
      });
    }
    expect((100 * missed) / all).toBeLessThanOrEqual(limit);
  });
});
