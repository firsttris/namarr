/**
 * Random films against a plain reference written from the rules in the docs alone: the same reasons, the same order,
 * in both directions, and only what the reference does not protect is listed.
 */
import { describe, expect, it } from "vitest";
import {
  compareItems,
  DEFAULT_SORT,
  type Film,
  genreBars,
  isProtected,
  type ReasonKind,
  reasonsOf,
  type SortSettings,
  type Watch,
} from "~/lib/sortout";

/** `SORTOUT_SEEDS=2000` for a long run. */
const SEEDS = Number(process.env.SORTOUT_SEEDS) || 300;
const NOW = Date.parse("2026-12-01T00:00:00Z");
const YEAR = 365.25 * 86_400_000;

/** mulberry32 */
const random = (seed: number) => {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    int: (from: number, to: number) => from + Math.floor(next() * (to - from + 1)),
    pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!,
  };
};
type Random = ReturnType<typeof random>;

/** Ages in years: clear of every limit, so that no rounding decides. */
const AGES = [0.1, 0.4, 0.7, 0.9, 1.5, 2.5, 4, 8];
const ago = (years: number) => NOW - years * YEAR;
const date = (r: Random) => ago(r.pick(AGES));

function watchOf(r: Random): Watch | undefined {
  if (r.chance(0.15)) return undefined;
  const touched = r.chance(0.6);
  const seenByAnyone = touched && r.chance(0.7);
  const undated = touched && r.chance(0.15);
  return {
    unsure: r.chance(0.1),
    favorite: r.chance(0.05),
    started: touched && r.chance(0.2),
    touched,
    seen: seenByAnyone && r.chance(0.7),
    seenByAnyone,
    undated,
    lastPlayed: touched && (!undated || r.chance(0.5)) ? date(r) : undefined,
    added: r.chance(0.9) ? date(r) : undefined,
    plays: touched && r.chance(0.8) ? r.pick([1, 1, 2, 5]) : undefined,
    once: r.chance(0.7),
    unfinished: r.chance(0.7),
    dateless: r.chance(0.08),
    since: r.chance(0.85) ? date(r) : undefined,
  };
}

const LANGUAGES = ["de", "en", "fr", "ja", undefined];
const filmOf = (r: Random): Film => ({
  rating: r.chance(0.85) ? { rating: r.int(20, 80) / 10, votes: r.pick([10, 900, 1000, 5000, 90_000]) } : undefined,
  genres: [...new Set(Array.from({ length: r.int(0, 2) }, () => r.pick(["Horror", "Comedy", "Drama"])))],
  files: Array.from({ length: r.chance(0.9) ? 1 : 2 }, () => ({
    quality: r.chance(0.3) ? r.pick(["480p", "1080p"]) : null,
    sidecars: r.chance(0.2) ? [r.pick(["de", "fr", "und"])] : null,
    media: r.chance(0.8)
      ? {
          mtime: date(r),
          resolution: r.pick(["480p", "576p", "720p", "1080p", undefined]),
          audio: Array.from({ length: r.chance(0.95) ? r.int(1, 2) : 0 }, () => ({ language: r.pick(LANGUAGES) })),
          subtitles: r.chance(0.3) ? [{ language: r.pick(LANGUAGES), forced: r.chance(0.3) }] : [],
        }
      : null,
  })),
  watch: watchOf(r),
  critics: r.chance(0.6)
    ? {
        percent: r.chance(0.8) ? r.pick([5, 30, 39, 40, 55, 90]) : undefined,
        metascore: r.chance(0.4) ? r.pick([10, 39, 40, 75]) : undefined,
      }
    : undefined,
});

// The reference: every rule spelled out again, without anything of the module under test

const newest = (film: Film) => {
  let out: number | undefined;
  for (const d of [film.watch?.added, ...film.files.map((f) => f.media?.mtime)])
    if (d !== undefined && (out === undefined || d > out)) out = d;
  return out;
};

function protectedByRules(film: Film): boolean {
  const added = newest(film);
  if (added !== undefined && NOW - added < 0.5 * YEAR) return true;
  const w = film.watch;
  if (!w) return false;
  const lately = w.lastPlayed !== undefined && NOW - w.lastPlayed < 0.5 * YEAR;
  return w.favorite || (w.started && w.undated) || (w.touched && lately);
}

function lowerQuarter(films: Film[], genre: string, minVotes: number): number | undefined {
  const all: number[] = [];
  for (const f of films) if (f.rating && f.rating.votes >= minVotes && f.genres.includes(genre)) all.push(f.rating.rating);
  if (all.length < 20) return undefined;
  all.sort((a, b) => a - b);
  let i = 0;
  while ((i + 1) * 4 <= all.length - 1) i++;
  return all[i];
}

function criticsWeakByRules(film: Film, s: SortSettings) {
  const c = film.critics;
  if (c?.percent === undefined && c?.metascore === undefined) return false;
  return !(c.percent !== undefined && c.percent >= s.criticBelow) && !(c.metascore !== undefined && c.metascore >= s.metaBelow);
}

function reasonsByRules(film: Film, all: Film[], s: SortSettings): { kind: ReasonKind; strong: boolean; agreed?: boolean }[] {
  const out: { kind: ReasonKind; strong: boolean; agreed?: boolean }[] = [];
  const on = (kind: ReasonKind) => !s.off.includes(kind);
  const r = film.rating;
  if (on("rating") && r && r.votes >= s.minVotes && r.rating < s.minRating) {
    const bars = film.genres.map((g) => lowerQuarter(all, g, s.minVotes)).filter((b): b is number => b !== undefined);
    out.push({
      kind: "rating",
      strong: !bars.length || r.rating < Math.min(...bars),
      agreed: on("critics") && criticsWeakByRules(film, s),
    });
  }
  const badlyRated = out.length > 0;
  if (on("critics") && !badlyRated && r && r.votes >= s.minVotes && r.rating < s.goodRating && criticsWeakByRules(film, s))
    out.push({ kind: "critics", strong: false });
  const w = film.watch;
  const added = newest(film);
  if (w && !w.unsure) {
    const older = (d: number | undefined, years: number) => d !== undefined && NOW - d > years * YEAR;
    if (w.touched && !w.undated && !w.seenByAnyone && w.unfinished && older(w.lastPlayed, 0.5) && on("givenUp"))
      out.push({ kind: "givenUp", strong: true });
    if (!w.touched && older(w.since, s.neverYears) && older(added, s.neverYears) && on("never")) out.push({ kind: "never", strong: false });
    const often = w.plays !== undefined && w.plays >= 2;
    if (w.seen && w.seenByAnyone && w.touched && !w.undated && !w.started && !w.dateless && !often)
      if (older(w.lastPlayed, s.seenYears) && older(added, s.seenYears) && on("long")) out.push({ kind: "long", strong: false });
  }
  if (on("language") && s.languages?.length) {
    const understood = film.files.some((f) => {
      if (!f.media?.audio.length) return true;
      const tracks = [
        ...f.media.audio.map((a) => a.language),
        ...f.media.subtitles.filter((t) => !t.forced).map((t) => t.language),
        ...(f.sidecars ?? []),
      ];
      return tracks.some((l) => l === undefined || l === "und" || s.languages!.includes(l));
    });
    if (!understood) out.push({ kind: "language", strong: true });
  }
  if (on("quality") && film.files.every((f) => ["480p", "576p", "360p"].includes(f.media?.resolution ?? f.quality ?? "")) && out.length)
    out.push({ kind: "quality", strong: false });
  return out;
}

const settingsOf = (r: Random): SortSettings => ({
  ...DEFAULT_SORT,
  minRating: r.pick([4, 5.5, 7]),
  minVotes: r.pick([0, 1000, 5000]),
  criticBelow: r.pick([30, 40, 60]),
  metaBelow: r.pick([40, 60]),
  goodRating: r.pick([5, 6.5, 8]),
  seenYears: r.pick([0.5, 1, 3]),
  neverYears: r.pick([1, 2, 5]),
  off: r.chance(0.3) ? [r.pick(["rating", "critics", "never", "long", "givenUp", "language", "quality"] as const)] : [],
  languages: r.chance(0.8) ? ["de", ...(r.chance(0.5) ? ["en"] : [])] : undefined,
});

describe("Aussortieren gegen eine Nachrechnung", () => {
  it("nennt dieselben Gründe und schützt dasselbe", () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= SEEDS; seed++) {
      const r = random(seed);
      const s = settingsOf(r);
      const films = Array.from({ length: r.int(1, 80) }, () => filmOf(r));
      const bars = genreBars(films, s.minVotes);
      for (const [n, film] of films.entries()) {
        expect(isProtected(film, NOW), `seed ${seed} film ${n}`).toBe(protectedByRules(film));
        const got = reasonsOf(film, s, bars, NOW).map((x) => x.kind);
        const want = reasonsByRules(film, films, s).map((x) => x.kind);
        expect([...got].sort(), `seed ${seed} film ${n}`).toEqual([...want].sort());
        const agreed = reasonsOf(film, s, bars, NOW).some((x) => x.kind === "rating" && x.critics);
        expect(agreed, `seed ${seed} film ${n}`).toBe(reasonsByRules(film, films, s).some((x) => x.agreed));
        for (const kind of got) seen.add(kind);
      }
    }
    // Every reason came up, so none was agreed on only by saying nothing
    expect(seen.size).toBe(7);
  });

  it("ordnet wie die Nachrechnung: starke und mehrere Gründe, dann Größe, oder nach Wertung oder Größe", () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const r = random(seed);
      const s = settingsOf(r);
      const films = Array.from({ length: r.int(2, 60) }, () => filmOf(r));
      const bars = genreBars(films, s.minVotes);
      const items = films.map((f, i) => ({
        key: String(i).padStart(3, "0"),
        title: r.pick(["A", "B", "C"]),
        size: r.int(1, 5),
        rating: f.rating?.rating,
        unsure: r.chance(0.2),
        reasons: reasonsOf(f, s, bars, NOW),
      }));
      const weight = new Map(
        films.map((f, i) => {
          const want = reasonsByRules(f, films, s);
          return [items[i]!.key, [want.filter((x) => x.strong).length, want.length, Number(want.some((x) => x.agreed))]] as const;
        }),
      );
      for (const sort of ["reasons", "rating", "size"] as const) {
        const sorted = [...items].sort(compareItems(sort));
        for (let i = 1; i < sorted.length; i++) {
          const [a, b] = [sorted[i - 1]!, sorted[i]!];
          const [x, y] = [weight.get(a.key)!, weight.get(b.key)!];
          const first = sort === "size" ? [b.size, a.size] : sort === "rating" ? [a.rating ?? 11, b.rating ?? 11] : ([0, 0] as number[]);
          const rank = [first, [Number(a.unsure), Number(b.unsure)], [y[0]!, x[0]!], [y[1]!, x[1]!], [y[2]!, x[2]!], [b.size, a.size]];
          // The first difference says which comes first
          const decided = rank.find(([p, q]) => p !== q);
          if (decided) expect(decided[0]! < decided[1]!, `seed ${seed} ${sort} ${a.key} ${b.key}`).toBe(true);
          else expect(a.title < b.title || (a.title === b.title && a.key < b.key)).toBe(true);
        }
      }
    }
  });
});
