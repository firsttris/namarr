/**
 * Which stretches of sound two episodes share, and what the season as a whole says about each of them. Every shift of
 * one episode against the other is tried: a theme comes at another time in every episode with a cold open.
 */
import { CENTRE, type Fingerprint, STEP } from "./fingerprint.ts";

/** Bits of 32 that may differ, on average over `SMOOTH` words, for two stretches to count as the same sound. */
const SAME = 10.5;
/** Words the average runs over (2 s). */
const SMOOTH = 16;
/** Words a shared stretch may break off for (1 s). */
const GAP = 8;
/** Shared stretches shorter than this are not noted (10 s). */
const SHORTEST = 10;
/** Said of a silent word: as different as two unrelated ones. Silence in both is nothing they share. */
const UNRELATED = 16;

const ONES = Uint8Array.from({ length: 1 << 16 }, (_, n) => {
  let count = 0;
  for (let rest = n; rest; rest &= rest - 1) count++;
  return count;
});

export type Span = [start: number, end: number];
/** A stretch of `a` and one of `b` that sound the same; `bits`: differing ones per word. */
export type Shared = { a: Span; b: Span; bits: number };

/** The shift `d` (word `i` of a against `i + d` of b): the runs of words that match. */
function runs(a: Fingerprint, b: Fingerprint, d: number, errors: Uint8Array, out: Shared[]) {
  const from = Math.max(0, -d);
  const to = Math.min(a.words.length, b.words.length - d);
  const length = to - from;
  const shortest = SHORTEST / STEP;
  if (length < shortest) return;
  let sum = 0;
  let start = -1;
  let last = -1;
  const limit = SAME * SMOOTH;
  for (let i = 0; i < length; i++) {
    const at = from + i;
    const x = a.words[at]! ^ b.words[at + d]!;
    const e = a.silent[at] || b.silent[at + d] ? UNRELATED : ONES[x & 0xffff]! + ONES[x >>> 16]!;
    errors[i] = e;
    sum += e;
    if (i >= SMOOTH) sum -= errors[i - SMOOTH]!;
    if (i >= SMOOTH - 1 && sum <= limit) {
      const first = i - SMOOTH + 1;
      if (start < 0 || first > last + GAP) {
        if (start >= 0 && last - start >= shortest) note(a, b, d, from, errors, start, last, out);
        start = first;
      }
      last = i;
    }
  }
  if (start >= 0 && last - start >= shortest) note(a, b, d, from, errors, start, last, out);
}

/** The run without the edges that only the average carried along. */
function note(a: Fingerprint, b: Fingerprint, d: number, from: number, errors: Uint8Array, start: number, last: number, out: Shared[]) {
  const near = (i: number) => (errors[i]! + errors[i + 1]! + errors[i + 2]! + errors[i + 3]!) / 4;
  let [first, end] = [start, last];
  while (first < end - 3 && near(first) > SAME) first++;
  while (end > first + 3 && near(end - 3) > SAME) end--;
  if ((end - first) * STEP < SHORTEST) return;
  let bits = 0;
  for (let i = first; i <= end; i++) bits += errors[i]!;
  const at = (i: number, length: number): number => Math.min(length, Math.max(0, i * STEP + CENTRE));
  const [sa, ea] = [from + first, from + end + 1];
  out.push({
    a: [at(sa, a.words.length * STEP), at(ea, a.words.length * STEP)],
    b: [at(sa + d, b.words.length * STEP), at(ea + d, b.words.length * STEP)],
    bits: bits / (end - first + 1),
  });
}

const overlap = (x: Span, y: Span) => Math.max(0, Math.min(x[1], y[1]) - Math.max(x[0], y[0]));
const length = (x: Span) => x[1] - x[0];

/** All shared stretches, the longest first; one that lies in a longer one on both sides is left out. */
export async function shared(a: Fingerprint, b: Fingerprint, breathe: () => Promise<void> = async () => {}): Promise<Shared[]> {
  const errors = new Uint8Array(Math.max(a.words.length, 1));
  const found: Shared[] = [];
  for (let d = -a.words.length + 1; d < b.words.length; d++) {
    if ((d & 255) === 0) await breathe();
    runs(a, b, d, errors, found);
  }
  found.sort((x, y) => length(y.a) - length(x.a) || x.bits - y.bits);
  const kept: Shared[] = [];
  for (const s of found) {
    if (kept.some((k) => overlap(k.a, s.a) > 0.8 * length(s.a) && overlap(k.b, s.b) > 0.8 * length(s.b))) continue;
    kept.push(s);
    // A looping tune matches itself at every turn: these are enough
    if (kept.length >= 40) break;
  }
  return kept;
}

export type Limits = { shortest: number; longest: number };
/** `partners`: how many other episodes have this stretch, of `compared`. */
export type SegmentVerdict = {
  start: number;
  end: number;
  sure: boolean;
  partners: number;
  compared: number;
  /** A second stretch that about as many share: either could be meant. */
  other?: Span;
};

/** A stretch of an episode as one other episode sees it. */
export type Sighting = {
  partner: number;
  span: Span;
  bits: number;
  /** It runs up to where one of the two was listened to: it may go on. */
  cut?: boolean;
};

/** How far two sightings may differ and still be the same stretch. */
const SPREAD = 2.5;
/** At the very beginning, something this short is a studio's logo as easily as an opening. */
const LOGO = 25;
/** A second stretch counts as much as the first if this share of its partners has it. */
const RIVAL = 0.6;
/** Anything shorter is as easily a piece of score that comes back in several episodes. */
const SURE_LENGTH = 20;

const median = (values: number[]) => {
  const sorted = [...values].sort((x, y) => x - y);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2;
};

type Group = { members: Sighting[]; score: number; start: number; end: number };

/** The sightings of one stretch that most partners and most seconds stand behind. */
function strongest(sightings: Sighting[]): Group | undefined {
  let best: Group | undefined;
  for (const seed of sightings) {
    const members = new Map<number, Sighting>();
    for (const s of sightings) {
      const both = overlap(seed.span, s.span);
      if (both < 0.7 * (length(seed.span) + length(s.span) - both)) continue;
      const before = members.get(s.partner);
      if (!before || both > overlap(seed.span, before.span)) members.set(s.partner, s);
    }
    const found = [...members.values()];
    const start = median(found.map((s) => s.span[0]));
    const end = median(found.map((s) => s.span[1]));
    const score = found.length * (end - start);
    if (!best || score > best.score) best = { members: found, score, start, end };
  }
  return best;
}

/**
 * The stretch of one episode that the season agrees on, or nothing. `compared`: episodes it was compared with. It is
 * sure when enough of them see it at the same place and it sounds nearly the same; one other episode never is enough,
 * and in a longer season it is no sign at all: the same piece of music under two scenes. Never sure when it may go on
 * beyond what was listened to (`edge`: the side where that ends), or when a second stretch speaks for itself.
 */
export function verdict(
  sightings: Sighting[],
  compared: number,
  { shortest, longest }: Limits,
  edge: "start" | "end" = "end",
): SegmentVerdict | undefined {
  const usable = sightings.filter((s) => length(s.span) >= shortest * 0.8 && length(s.span) <= longest * 1.1);
  const best = strongest(usable);
  if (!best) return undefined;
  const { members } = best;
  // Where one was cut off says nothing about that side of the stretch: the others do, if there are any
  const whole = members.filter((s) => !s.cut);
  const side = (at: 0 | 1, all: number) => (whole.length && (edge === "end") === (at === 1) ? median(whole.map((s) => s.span[at])) : all);
  const from = side(0, best.start);
  const end = side(1, best.end);
  const start = from < 3 ? 0 : from;
  const partners = members.length;
  if (end - start < shortest || end - start > longest) return undefined;
  if (partners < 2 && compared >= 4) return undefined;
  const near = members.filter((s) => Math.abs(s.span[0] - from) <= SPREAD && Math.abs(s.span[1] - end) <= SPREAD).length;
  const open = members.some((s) => s.cut && (edge === "end" ? s.span[1] >= end - SPREAD : s.span[0] <= from + SPREAD));
  // Elsewhere in the episode: another piece that is shared
  const apart = usable.filter((s) => overlap(s.span, [from, end]) < 0.3 * Math.min(length(s.span), end - from));
  const rival = strongest(apart);
  const other: Span | undefined =
    rival && rival.members.length >= Math.max(compared < 4 ? 1 : 2, Math.ceil(RIVAL * partners)) && rival.end - rival.start >= shortest
      ? [rival.start < 3 ? 0 : rival.start, rival.end]
      : undefined;
  const sure =
    !open &&
    !other &&
    partners >= Math.max(compared < 4 ? 2 : 3, Math.ceil(0.4 * compared)) &&
    end - start >= SURE_LENGTH &&
    near >= Math.ceil(0.7 * partners) &&
    median(members.map((s) => s.bits)) <= 8 &&
    !(start === 0 && end - start < LOGO);
  return { start, end, sure, partners, compared, ...(other ? { other } : {}) };
}

/** Partners per episode in a long season: the nearest ones, so that 50 episodes do not take four times as long as 25. */
const MOST_PARTNERS = 16;

/** The pairs of a season to compare, by index, in the order of the episodes. */
export function pairs(count: number): [number, number][] {
  const reach = count > MOST_PARTNERS + 1 ? MOST_PARTNERS / 2 : count;
  const out: [number, number][] = [];
  for (let i = 0; i < count; i++) for (let j = i + 1; j < count && j - i <= reach; j++) out.push([i, j]);
  return out;
}

export type SeasonOptions = {
  limits: Limits;
  signal?: AbortSignal;
  onPair?: (done: number, of: number) => void;
  /** The side on which the prints are a part of the file and not its end: the end of a beginning, the start of an end. */
  edge?: "start" | "end";
  /** An episode in which a shared stretch runs up to that side. */
  onCut?: (episode: number) => void;
};

/** So close to where listening stopped, a stretch may well go on. */
const EDGE = 3;

/** For each print (undefined: could not be read) what the season says about it. */
export async function compareSeason(
  prints: (Fingerprint | undefined)[],
  { limits, signal, onPair, edge, onCut }: SeasonOptions,
): Promise<(SegmentVerdict | undefined)[]> {
  const sightings: Sighting[][] = prints.map(() => []);
  const compared = prints.map(() => 0);
  const list = pairs(prints.length);
  let last = Date.now();
  const breathe = async () => {
    signal?.throwIfAborted();
    if (Date.now() - last < 30) return;
    // The server answers requests in the same thread
    await new Promise((resolve) => setImmediate(resolve));
    last = Date.now();
    signal?.throwIfAborted();
  };
  for (const [n, [i, j]] of list.entries()) {
    const [a, b] = [prints[i], prints[j]];
    if (a && b) {
      compared[i]!++;
      compared[j]!++;
      const reaches = (print: Fingerprint, [start, end]: Span) =>
        edge === "end" ? end >= print.words.length * STEP - EDGE : edge === "start" && start <= EDGE;
      for (const s of await shared(a, b, breathe)) {
        const cut = reaches(a, s.a) || reaches(b, s.b);
        if (cut && length(s.a) >= limits.shortest * 0.8) {
          onCut?.(i);
          onCut?.(j);
        }
        sightings[i]!.push({ partner: j, span: s.a, bits: s.bits, cut });
        sightings[j]!.push({ partner: i, span: s.b, bits: s.bits, cut });
      }
    }
    onPair?.(n + 1, list.length);
    await breathe();
  }
  return prints.map((print, i) => (print ? verdict(sightings[i]!, compared[i]!, limits, edge) : undefined));
}
