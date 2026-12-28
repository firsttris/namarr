import type { Range, SampleVerdict } from "./options.ts";

/** What one scene measured: the picture in the source and converted, and how long converting took. */
export type Measure = {
  sourceBytes: number;
  sourceFrames: number;
  encodedBytes: number;
  encodedFrames: number;
  /** Seconds of video. */
  length: number;
  /** Seconds it took to convert. */
  seconds: number;
};

export type Estimate = { size: Range; time: Range; verdict: SampleVerdict };

/** Even scenes that agree are only a few seconds of a whole film. */
const MARGIN = 0.1;
/** With fewer than three there is no telling how much scenes differ. */
const MARGIN_FEW = 0.25;
/** The saving of the middle from which it is worth it, as on the storage page; below the second, not at all. */
const WORTH = 0.3;
const LITTLE = 0.1;
/** Scenes so different that the low end comes near nothing: no figure to give. */
const UNSURE = 0.75;

/**
 * The whole file: its picture shrinks as the picture of the scenes did against the same scenes of the source (a calm
 * scene is small before and after, so it does not deceive); every other track stays as it is.
 */
export function estimate(file: { size: number; duration: number; otherBytesPerSecond: number }, measures: Measure[]): Estimate {
  const other = Math.min(file.size, file.otherBytesPerSecond * file.duration);
  const video = file.size - other;
  // Per frame: a scene may come out a frame longer or shorter
  const encoded = measures.map((m) => (m.encodedBytes * m.sourceFrames) / m.encodedFrames);
  const ratio = encoded.reduce((a, b) => a + b, 0) / measures.reduce((a, m) => a + m.sourceBytes, 0);
  const ratios = measures.map((m, i) => encoded[i]! / m.sourceBytes);
  const n = ratios.length;
  const mean = ratios.reduce((a, b) => a + b, 0) / n;
  const error = n > 1 ? Math.sqrt(ratios.reduce((a, r) => a + (r - mean) ** 2, 0) / (n - 1) / n) : 0;
  const margin = Math.max(n < 3 ? MARGIN_FEW : MARGIN, (1.5 * error) / ratio);
  const size = {
    low: Math.round(other + video * ratio * Math.max(0, 1 - margin)),
    high: Math.round(other + video * ratio * (1 + margin)),
  };
  const saving = 1 - (other + video * ratio) / file.size;
  const paces = measures.map((m) => m.seconds / m.length);
  return {
    size,
    time: { low: file.duration * Math.min(...paces) * 0.9, high: file.duration * Math.max(...paces) * 1.2 },
    verdict: margin >= UNSURE ? "unsure" : saving >= WORTH ? "worth" : saving >= LITTLE ? "little" : "no",
  };
}
