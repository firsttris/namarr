import type { Cue } from "./file.ts";

/**
 * When somebody speaks, and when subtitles are shown, as signals with one value per 20 ms. `activity` is how likely
 * speech (or a cue) is, `onsets` marks where it begins: a sharp mark to line up, where cues and speech differ in length.
 */

export const RATE = 50;
export type Signals = { activity: Float32Array; onsets: Float32Array };

export const PCM_RATE = 8000;
const FRAME = PCM_RATE / RATE;

/** Second-order filter (RBJ cookbook), Butterworth. */
function biquad(kind: "high" | "low", hz: number) {
  const w = (2 * Math.PI * hz) / PCM_RATE;
  const alpha = Math.sin(w) / Math.SQRT2;
  const cos = Math.cos(w);
  const b = kind === "high" ? (1 + cos) / 2 : (1 - cos) / 2;
  const [b0, b1, b2] = [b, kind === "high" ? -2 * b : 2 * b, b];
  const [a0, a1, a2] = [1 + alpha, -2 * cos, 1 - alpha];
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  return (x: number) => {
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    return y;
  };
}

/** Takes mono 16-bit PCM at `PCM_RATE` piece by piece; keeps only the loudness of the speech band per frame. */
export class Loudness {
  private readonly high = biquad("high", 250);
  private readonly low = biquad("low", 3000);
  private frames = new Float32Array(RATE * 600);
  private length = 0;
  private sum = 0;
  private samples = 0;
  private rest: number | undefined;

  push(chunk: Uint8Array): void {
    let i = 0;
    if (this.rest !== undefined && chunk.length) {
      this.sample(((this.rest | (chunk[0]! << 8)) << 16) >> 16);
      this.rest = undefined;
      i = 1;
    }
    for (; i + 1 < chunk.length; i += 2) this.sample(((chunk[i]! | (chunk[i + 1]! << 8)) << 16) >> 16);
    if (i < chunk.length) this.rest = chunk[i];
  }

  private sample(value: number) {
    const y = this.low(this.high(value));
    this.sum += y * y;
    if (++this.samples < FRAME) return;
    if (this.length === this.frames.length) {
      const more = new Float32Array(this.length * 2);
      more.set(this.frames);
      this.frames = more;
    }
    this.frames[this.length++] = 10 * Math.log10(this.sum / FRAME + 1);
    this.sum = 0;
    this.samples = 0;
  }

  /** dB per frame. */
  result(): Float32Array {
    return this.frames.subarray(0, this.length);
  }
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** The quiet of the surroundings: the 10th percentile of 10 s pieces, each with its neighbours. */
function floorOf(db: Float32Array): Float32Array {
  const block = 10 * RATE;
  const count = Math.max(1, Math.ceil(db.length / block));
  const levels = Array.from({ length: count }, (_, i) => {
    const around = db.slice(Math.max(0, (i - 1) * block), (i + 2) * block).sort();
    return around[Math.floor(around.length * 0.1)] ?? 0;
  });
  return Float32Array.from(db, (_, t) => {
    const at = t / block - 0.5;
    const i = Math.max(0, Math.min(count - 1, Math.floor(at)));
    const j = Math.min(count - 1, i + 1);
    const part = Math.max(0, Math.min(1, at - i));
    return levels[i]! * (1 - part) + levels[j]! * part;
  });
}

/**
 * Speech is well above the quiet around it and goes up and down with its syllables; steady noise and held music do
 * not.
 */
export function speechSignals(db: Float32Array): Signals {
  const n = db.length;
  const floor = floorOf(db);
  const sums = new Float64Array(n + 1);
  const squares = new Float64Array(n + 1);
  for (let t = 0; t < n; t++) {
    sums[t + 1] = sums[t]! + db[t]!;
    squares[t + 1] = squares[t]! + db[t]! ** 2;
  }
  const half = Math.round(0.4 * RATE);
  const activity = new Float32Array(n);
  for (let t = 0; t < n; t++) {
    const from = Math.max(0, t - half);
    const to = Math.min(n, t + half + 1);
    const mean = (sums[to]! - sums[from]!) / (to - from);
    const spread = Math.sqrt(Math.max(0, (squares[to]! - squares[from]!) / (to - from) - mean * mean));
    activity[t] = sigmoid((db[t]! - floor[t]! - 9) / 3) * sigmoid((spread - 5) / 1.5);
  }
  return { activity, onsets: onsetsOf(activity) };
}

/** Where activity rises after a quiet moment. */
function onsetsOf(activity: Float32Array): Float32Array {
  const n = activity.length;
  const sums = new Float64Array(n + 1);
  for (let t = 0; t < n; t++) sums[t + 1] = sums[t]! + activity[t]!;
  const span = Math.round(0.4 * RATE);
  const rise = new Float32Array(n);
  for (let t = 0; t < n; t++) {
    const before = (sums[t]! - sums[Math.max(0, t - span)]!) / span;
    const after = (sums[Math.min(n, t + span)]! - sums[t]!) / span;
    rise[t] = Math.max(0, after - before);
  }
  return rise;
}

/** Longer than somebody speaks in one go: signs and notes that stay on screen. */
const LONGEST_MS = 7000;

/** Cues that say nobody speaks: `[Music]`, `(sighs)`, `♪ … ♪`. */
export const isSpoken = (text: string) =>
  text.replace(/\[[^[\]]*\]|\([^()]*\)/g, "").replace(/[\s\-–—.!?:]+/g, "") !== "" && !text.includes("♪");

export function spokenCues(cues: Cue[]): Cue[] {
  // Where nearly every line is placed (closed captions turned into ASS), a place says nothing
  const signs = cues.filter((c) => c.sign).length <= 0.8 * cues.length;
  return cues.filter((c) => c.end > c.start && !(signs && c.sign) && isSpoken(c.text));
}

/** 12 hours: whatever a file says, no more memory is taken. */
const LONGEST_SIGNAL = 12 * 3600 * RATE;

/** The same two signals for cues, shown `scale` times as late. */
export function cueSignals(cues: Cue[], scale = 1): Signals {
  const at = (ms: number) => Math.round((ms * scale * RATE) / 1000);
  const last = cues.reduce((max, c) => Math.max(max, at(Math.min(c.end, c.start + LONGEST_MS))), 0);
  const length = Math.min(last, LONGEST_SIGNAL) + 1;
  const activity = new Float32Array(length);
  const onsets = new Float32Array(length);
  for (const cue of cues) {
    const from = at(cue.start);
    activity.fill(1, from, at(Math.min(cue.end, cue.start + LONGEST_MS)));
    for (let d = -10; d <= 10; d++) {
      const t = from + d;
      if (t >= 0 && t < length) onsets[t] = Math.max(onsets[t]!, 1 - Math.abs(d) / 11);
    }
  }
  return { activity, onsets };
}
