/**
 * An acoustic fingerprint of our own: one 32 bit word per 128 ms, a bit saying whether the difference between two
 * neighbouring frequency bands rose or fell since the frame before (Haitsma and Kalker, "A Highly Robust Audio
 * Fingerprinting System", ISMIR 2002). Loudness cancels out, a codec or some noise flips only a few bits, and two
 * different sounds differ in about half of them.
 */

export const RATE = 8000;
const FRAME = 4096;
export const HOP = 1024;
/** Seconds between two words. */
export const STEP = HOP / RATE;
/** From which point of the frame its word speaks. */
export const CENTRE = FRAME / 2 / RATE;

const BANDS = 33;
const LOW = 300;
const HIGH = 3000;
/** Mean square of the samples (full scale 1) below which a frame is silence: about -55 dBFS. */
const SILENCE = 3e-6;

export type Fingerprint = { words: Uint32Array; silent: Uint8Array };

const hann = Float64Array.from({ length: FRAME }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1)));
/** The samples are real: a transform of half the size, on them taken two at a time, is enough. */
const HALF = FRAME / 2;
const cos = Float64Array.from({ length: HALF }, (_, i) => Math.cos((-2 * Math.PI * i) / FRAME));
const sin = Float64Array.from({ length: HALF }, (_, i) => Math.sin((-2 * Math.PI * i) / FRAME));
const reversed = Uint16Array.from({ length: HALF }, (_, i) => {
  let out = 0;
  for (let bit = 1, mirror = HALF >> 1; mirror; bit <<= 1, mirror >>= 1) if (i & bit) out |= mirror;
  return out;
});
/** First FFT bin of every band, and the end of the last one. */
const edges = Array.from({ length: BANDS + 1 }, (_, i) => Math.round((LOW * (HIGH / LOW) ** (i / BANDS) * FRAME) / RATE));

/** In place, radix 2, `HALF` points given in reversed order. */
function fft(re: Float64Array, im: Float64Array) {
  for (let size = 2; size <= HALF; size <<= 1) {
    const half = size >> 1;
    const stride = FRAME / size;
    for (let i = 0; i < half; i++) {
      const wr = cos[i * stride]!;
      const wi = sin[i * stride]!;
      for (let a = i; a < HALF; a += size) {
        const b = a + half;
        const tr = re[b]! * wr - im[b]! * wi;
        const ti = re[b]! * wi + im[b]! * wr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
      }
    }
  }
}

/** Energy at bin `k` of the real signal, from the transform of its halves. */
function power(re: Float64Array, im: Float64Array, k: number): number {
  const j = HALF - k;
  const evenRe = re[k]! + re[j]!;
  const evenIm = im[k]! - im[j]!;
  const oddRe = im[k]! + im[j]!;
  const oddIm = re[j]! - re[k]!;
  const x = evenRe + cos[k]! * oddRe - sin[k]! * oddIm;
  const y = evenIm + cos[k]! * oddIm + sin[k]! * oddRe;
  return (x * x + y * y) / 4;
}

/** Takes the sound as it comes (mono, 16 bit, `RATE`); holds one frame of it, and four bytes per 128 ms. */
export class Fingerprinter {
  private readonly window = new Float64Array(FRAME);
  private filled = 0;
  private readonly re = new Float64Array(HALF);
  private readonly im = new Float64Array(HALF);
  private readonly before = new Float64Array(BANDS - 1);
  private first = true;
  private words = new Uint32Array(1024);
  private silent = new Uint8Array(1024);
  private count = 0;

  push(samples: Int16Array) {
    for (let at = 0; at < samples.length; ) {
      const take = Math.min(FRAME - this.filled, samples.length - at);
      for (let i = 0; i < take; i++) this.window[this.filled + i] = samples[at + i]! / 32768;
      this.filled += take;
      at += take;
      if (this.filled < FRAME) continue;
      this.frame();
      this.window.copyWithin(0, HOP);
      this.filled = FRAME - HOP;
    }
  }

  private frame() {
    let total = 0;
    for (let i = 0; i < HALF; i++) {
      const x = this.window[2 * i]!;
      const y = this.window[2 * i + 1]!;
      total += x * x + y * y;
      const to = reversed[i]!;
      this.re[to] = x * hann[2 * i]!;
      this.im[to] = y * hann[2 * i + 1]!;
    }
    fft(this.re, this.im);
    let word = 0;
    let lower = 0;
    for (let band = 0; band < BANDS; band++) {
      let energy = 0;
      for (let k = edges[band]!; k < edges[band + 1]!; k++) energy += power(this.re, this.im, k);
      if (band) {
        const difference = lower - energy;
        if (difference > this.before[band - 1]!) word |= 1 << (band - 1);
        this.before[band - 1] = difference;
      }
      lower = energy;
    }
    if (this.count === this.words.length) {
      const [words, silent] = [new Uint32Array(this.count * 2), new Uint8Array(this.count * 2)];
      words.set(this.words);
      silent.set(this.silent);
      [this.words, this.silent] = [words, silent];
    }
    this.words[this.count] = word >>> 0;
    // The first word has nothing to be compared with
    this.silent[this.count] = this.first || total / FRAME < SILENCE ? 1 : 0;
    this.first = false;
    this.count++;
  }

  done(): Fingerprint {
    return { words: this.words.slice(0, this.count), silent: this.silent.slice(0, this.count) };
  }
}
