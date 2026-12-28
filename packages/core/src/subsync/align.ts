import { fft, twoSpectra } from "./fft.ts";
import type { Cue, Shift } from "./file.ts";
import { cueSignals, RATE, type Signals, spokenCues } from "./signal.ts";

/**
 * Finds `scale` and `offset` that lay the cues onto the reference (speech in the audio, or cues of a subtitle known to
 * fit), and says how sure that is. A wrong "sure" is the worst answer, so it takes more than a high peak: pieces of
 * the file, each searched on their own, must arrive at the same place.
 */

const PAL = 25;
const NTSC = 24000 / 1001;
/** 1 first: it wins a tie. */
export const RATIOS = [1, PAL / 24, 24 / PAL, PAL / NTSC, NTSC / PAL, 24 / NTSC, NTSC / 24];

/** Further off than any real shift. */
const MAX_OFFSET = 300 * RATE;
/** Fewer spoken lines say nothing: forced subtitles, signs only. */
export const MIN_CUES = 50;
/** Peaks this far apart are different answers. */
const APART = 2 * RATE;
/** Blocks that are this close agree. */
const NEAR = Math.round(0.6 * RATE);
/** What still counts as fitting: listening is less exact than reading. */
const FITS_MS = { audio: 600, subtitle: 400 };
/** No reference or cue past this is looked at: it bounds the memory. */
const MAX_FRAMES = 8 * 3600 * RATE;
const ONSET_WEIGHT = 0.5;
const STRAY_CUES = 16;
const STRAY_STEP = 8;
const LONE_REACH = 60 * RATE;

/** Set by the fuzz run (`scripts/subsync-fuzz.ts`), with room to spare. */
export const THRESHOLDS = {
  /** Correlation at the best place, at least; a subtitle as reference lines up far better than sound. */
  peak: { audio: 0.12, subtitle: 0.3 },
  /** How much better the best place is than the next one, as a share of it. */
  contrast: { audio: 0.25, subtitle: 0.3 },
  /** Share of the blocks that agree. */
  agree: 0.75,
  /** A block of its own says something from this correlation on. */
  block: 0.2,
  /**
   * A few lines that lie elsewhere, by this much better than in their place: two neighbouring groups that name the
   * same place, or a single group that is much better there and not far off. Chance peaks do neither.
   */
  stray: 0.3,
  lone: 0.6,
};

export type TimingVerdict = "fits" | "offset" | "drift" | "varies" | "different" | "unknown";

export type Alignment = {
  verdict: TimingVerdict;
  /** The best place; for anything but `fits`, `offset` and `drift` it is only a starting point for the hand. */
  shift: Shift;
  /** `varies`: from here on (in the file's own time) the shift is another one. */
  changeAtMs?: number;
  /** What the verdict rests on. */
  peak: number;
  contrast: number;
  agreeing: number;
  blocks: number;
};

const unknown: Alignment = { verdict: "unknown", shift: { offsetMs: 0, scale: 1 }, peak: 0, contrast: 0, agreeing: 0, blocks: 0 };

const pow2 = (n: number) => 2 ** Math.ceil(Math.log2(Math.max(2, n)));

/** Mean taken off and the length of what is left. */
function centred(a: Float32Array): { values: Float64Array; norm: number } {
  let sum = 0;
  for (const v of a) sum += v;
  const mean = a.length ? sum / a.length : 0;
  const values = new Float64Array(a.length);
  let squares = 0;
  for (let i = 0; i < a.length; i++) {
    values[i] = a[i]! - mean;
    squares += values[i]! ** 2;
  }
  return { values, norm: Math.sqrt(squares) };
}

type Centred = ReturnType<typeof centred>;
type Reference = { activity: Centred; onsets: Centred };

/** For every lag from `-lags` to `lags`: how well the piece, moved by it, lies on the reference. */
function correlate(reference: Reference, piece: Signals, lags: number, local: boolean): Float64Array {
  const sub = { activity: centred(piece.activity), onsets: centred(piece.onsets) };
  const length = piece.activity.length;
  const n = reference.activity.values.length;
  const size = pow2(Math.max(n, length) + lags + 1);
  const r = twoSpectra(reference.activity.values, reference.onsets.values, size);
  const s = twoSpectra(sub.activity.values, sub.onsets.values, size);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const parts = [
    [r.first, s.first, (1 - ONSET_WEIGHT) / (sub.activity.norm || 1) / (local ? 1 : reference.activity.norm || 1)],
    [r.second, s.second, ONSET_WEIGHT / (sub.onsets.norm || 1) / (local ? 1 : reference.onsets.norm || 1)],
  ] as const;
  for (const [a, b, weight] of parts)
    for (let k = 0; k < size; k++) {
      re[k] = re[k]! + weight * (a.re[k]! * b.re[k]! + a.im[k]! * b.im[k]!);
      im[k] = im[k]! + weight * (a.im[k]! * b.re[k]! - a.re[k]! * b.im[k]!);
    }
  fft(re, im, true);
  const out = new Float64Array(2 * lags + 1);
  // A piece is compared with just the stretch of the reference it lies on, so a loud part does not draw it
  const energy = local ? windowNorms(reference, length) : undefined;
  for (let lag = -lags; lag <= lags; lag++) out[lag + lags] = re[(lag + size) % size]! / (energy ? energy(lag) : 1);
  return out;
}

/** The length of the reference under a piece moved by `lag`, never near zero in a silent stretch. */
function windowNorms(reference: Reference, length: number) {
  const prefix = (a: Float64Array) => {
    const sums = new Float64Array(a.length + 1);
    for (let i = 0; i < a.length; i++) sums[i + 1] = sums[i]! + a[i]! ** 2;
    return sums;
  };
  const activity = prefix(reference.activity.values);
  const n = reference.activity.values.length;
  const floor = (0.25 * activity[n]! * length) / Math.max(1, n);
  return (lag: number) => {
    const from = Math.max(0, Math.min(n, lag));
    const to = Math.max(0, Math.min(n, lag + length));
    return Math.sqrt(Math.max(floor, activity[to]! - activity[from]!)) || 1;
  };
}

type Peak = { lag: number; value: number };

function peakOf(values: Float64Array, lags: number, but?: number): Peak {
  let best = { lag: 0, value: Number.NEGATIVE_INFINITY };
  for (let i = 0; i < values.length; i++) {
    const lag = i - lags;
    if (values[i]! > best.value && (but === undefined || Math.abs(lag - but) > APART)) best = { lag, value: values[i]! };
  }
  return best;
}

/** Between two samples: the top of the parabola through the peak and its neighbours. */
function refined(values: Float64Array, lags: number, { lag }: Peak): number {
  const [a, b, c] = [values[lag + lags - 1], values[lag + lags], values[lag + lags + 1]];
  if (a === undefined || b === undefined || c === undefined) return lag;
  const bend = a - 2 * b + c;
  return bend < 0 ? lag + Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / bend)) : lag;
}

type Block = { from: number; lag: number; atGlobal: boolean; clear: boolean; gain: number };

/** The most of the blocks that agree on one lag. */
function cluster(blocks: Block[]): { lag: number; size: number } {
  let best = { lag: 0, size: 0 };
  for (const b of blocks) {
    const size = blocks.filter((o) => Math.abs(o.lag - b.lag) <= NEAR).length;
    if (size > best.size) best = { lag: b.lag, size };
  }
  return best;
}

/** Two groups of blocks, one after the other, each clearly on a place of its own. */
function change(blocks: Block[]): number | undefined {
  let found: { from: number; agreeing: number } | undefined;
  for (let cut = 2; cut <= blocks.length - 2; cut++) {
    const [before, after] = [blocks.slice(0, cut), blocks.slice(cut)];
    const [a, b] = [cluster(before), cluster(after)];
    const good = (group: Block[], c: { lag: number; size: number }) =>
      c.size >= Math.max(2, Math.ceil(group.length * THRESHOLDS.agree)) &&
      group.filter((o) => o.clear && Math.abs(o.lag - c.lag) <= NEAR).length >= 2;
    if (Math.abs(a.lag - b.lag) <= RATE || !good(before, a) || !good(after, b)) continue;
    if (!found || a.size + b.size > found.agreeing) found = { from: after[0]!.from, agreeing: a.size + b.size };
  }
  return found?.from;
}

/** One stretch of cues, searched on its own. */
function blockOf(reference: Signals, part: Cue[], scale: number, global: number): Block {
  const start = part[0]!.start;
  const at = Math.round((start * scale * RATE) / 1000);
  const piece = cueSignals(
    part.map((c) => ({ ...c, start: c.start - start, end: c.end - start })),
    scale,
  );
  // Searched around where its own start would lie
  const lags = MAX_OFFSET;
  const from = Math.max(0, at - lags);
  const to = Math.min(reference.activity.length, at + piece.activity.length + lags);
  const window: Reference = {
    activity: centred(reference.activity.subarray(from, Math.max(from, to))),
    onsets: centred(reference.onsets.subarray(from, Math.max(from, to))),
  };
  const reach = lags + Math.abs(at - from);
  const values = correlate(window, piece, reach, true);
  // `values` counts from the start of the window; a lag is counted like the one of the whole file
  const moved = new Float64Array(2 * lags + 1);
  for (let lag = -lags; lag <= lags; lag++) moved[lag + lags] = values[lag + at - from + reach] ?? 0;
  const peak = peakOf(moved, lags);
  const second = peakOf(moved, lags, peak.lag).value;
  let here = Number.NEGATIVE_INFINITY;
  for (let lag = global - NEAR; lag <= global + NEAR; lag++) here = Math.max(here, moved[lag + lags] ?? here);
  const near = Math.abs(peak.lag - global) <= NEAR;
  return {
    from: start,
    lag: peak.lag,
    atGlobal: peak.value > 0 && (near || here >= 0.95 * peak.value),
    clear: peak.value > THRESHOLDS.block && second < 0.8 * peak.value,
    // How much better the other place is than the one of the whole file
    gain: peak.value > 0 ? 1 - Math.max(0, here) / peak.value : 0,
  };
}

/** A few lines at a time, overlapping: where they clearly lie elsewhere, the shift is not the same everywhere. */
async function strays(reference: Signals, cues: Cue[], scale: number, global: number, signal?: AbortSignal): Promise<number | undefined> {
  /** The two groups before, where they lie elsewhere. */
  let before: (Block | undefined)[] = [];
  for (let from = 0; from < cues.length; from += STRAY_STEP) {
    await breathe(signal);
    // The last one reaches back to be full
    const part = cues.slice(Math.min(from, cues.length - STRAY_CUES), from + STRAY_CUES);
    const block = blockOf(reference, part, scale, global);
    const elsewhere = !block.atGlobal && block.clear && block.gain >= THRESHOLDS.stray ? block : undefined;
    if (elsewhere) {
      if (elsewhere.gain >= THRESHOLDS.lone && Math.abs(elsewhere.lag - global) <= LONE_REACH) return elsewhere.from;
      const other = before.find((o) => o && Math.abs(o.lag - elsewhere.lag) <= NEAR);
      if (other) return other.from;
    }
    before = [elsewhere, before[0]];
  }
  return undefined;
}

/** In ms: a cue that starts later than this cannot belong to something of `seconds`, also at another frame rate. */
export const latestStart = (seconds: number) => seconds * 1050 + 5 * 60_000;

export type AlignOptions = {
  /** The reference is a subtitle that belongs to the video, not the sound. */
  subtitle?: boolean;
  /** Length of the video in seconds. A subtitle as reference may stop early and says nothing about it. */
  duration?: number;
  signal?: AbortSignal;
};

/** Lets the server answer in between: one FFT of a long film takes a moment. */
async function breathe(signal?: AbortSignal) {
  await new Promise((resolve) => setImmediate(resolve));
  signal?.throwIfAborted();
}

export async function align(reference: Signals, cues: Cue[], { subtitle, duration, signal }: AlignOptions = {}): Promise<Alignment> {
  reference = { activity: reference.activity.subarray(0, MAX_FRAMES), onsets: reference.onsets.subarray(0, MAX_FRAMES) };
  // A credit or placeholder hours behind the end has no say (it still moves with the rest)
  const seconds = duration ?? (subtitle ? Number.POSITIVE_INFINITY : reference.activity.length / RATE);
  const limit = latestStart(seconds);
  const spoken = spokenCues(cues).filter((c) => c.start <= limit);
  if (spoken.length < MIN_CUES || reference.activity.length < 60 * RATE) return unknown;
  const ref: Reference = { activity: centred(reference.activity), onsets: centred(reference.onsets) };
  // A reference with next to nothing in it (silence) answers nothing
  if (ref.activity.norm < 1) return unknown;

  const found: { scale: number; peak: Peak; next: number; lag: number; lags: number }[] = [];
  for (const scale of RATIOS) {
    await breathe(signal);
    const piece = cueSignals(spoken, scale);
    const lags = Math.min(MAX_OFFSET, Math.max(piece.activity.length, reference.activity.length));
    const values = correlate(ref, piece, lags, false);
    const peak = peakOf(values, lags);
    found.push({ scale, peak, next: peakOf(values, lags, peak.lag).value, lag: refined(values, lags, peak), lags });
  }
  const best = found.reduce((a, b) => (b.peak.value > a.peak.value ? b : a));
  const { scale } = best;

  // A second place under the same ratio, or the same file stretched otherwise: both put the doubt on the best one
  const contrast = 1 - Math.max(best.next, 0) / Math.max(best.peak.value, 1e-9);

  const count = Math.max(4, Math.min(10, Math.floor(spoken.length / 20)));
  const blocks: Block[] = [];
  for (let i = 0; i < count; i++) {
    await breathe(signal);
    const part = spoken.slice(Math.floor((i * spoken.length) / count), Math.floor(((i + 1) * spoken.length) / count));
    blocks.push(blockOf(reference, part, scale, best.peak.lag));
  }

  const offsetMs = Math.round((best.lag * 1000) / RATE);
  const agreeing = blocks.filter((b) => b.atGlobal).length;
  const result = {
    shift: { offsetMs, scale },
    peak: best.peak.value,
    contrast,
    agreeing,
    blocks: blocks.length,
  };
  const kind = subtitle ? "subtitle" : "audio";
  const strong = best.peak.value >= THRESHOLDS.peak[kind] && contrast >= THRESHOLDS.contrast[kind];
  // A stretch that clearly lies elsewhere is a cut, however much the rest agrees
  const agreed = agreeing >= Math.ceil(blocks.length * THRESHOLDS.agree) && !blocks.some((b) => b.clear && !b.atGlobal);
  // Stretched only when that is clearly better than not stretched
  const stretched = scale === 1 || best.peak.value >= 1.08 * found[0]!.peak.value;
  if (strong && agreed && stretched && Math.abs(best.peak.lag) < MAX_OFFSET - RATE) {
    // A short stretch at the start or the end can lie elsewhere without any large block noticing
    const elsewhere = await strays(reference, spoken, scale, best.peak.lag, signal);
    if (elsewhere !== undefined) return { ...result, verdict: "varies", changeAtMs: elsewhere };
    const last = spoken.at(-1)!.end;
    const moved = Math.max(Math.abs(offsetMs), Math.abs(last * scale + offsetMs - last));
    if (moved <= FITS_MS[kind]) return { ...result, verdict: "fits", shift: { offsetMs: 0, scale: 1 } };
    return { ...result, verdict: scale === 1 ? "offset" : "drift" };
  }
  const changeAtMs = change(blocks);
  if (changeAtMs !== undefined) return { ...result, verdict: "varies", changeAtMs };
  // Only a subtitle of the video is reliable enough to say that this one is of another: sound may just be hard to read
  const nowhere = subtitle && best.peak.value < THRESHOLDS.peak.subtitle * 0.7 && cluster(blocks).size <= blocks.length / 2;
  return { ...result, verdict: nowhere ? "different" : "unknown" };
}
