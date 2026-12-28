import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { promisify } from "node:util";
import { type Fingerprint, Fingerprinter, RATE } from "../src/intro/fingerprint.ts";
import { FFMPEG } from "./tracks-helpers.ts";

/**
 * Sound that stands for an episode: melodies and speech-like noise from a seed, so that two seeds share nothing and one
 * seed always sounds the same.
 */

export type Random = () => number;
export function seeded(seed: number): Random {
  let state = (seed * 2654435761 + 12345) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Notes of changing pitch with overtones: a theme, or the music under a scene. */
export function music(seed: number, seconds: number): Float32Array {
  const random = seeded(seed);
  const out = new Float32Array(Math.round(seconds * RATE));
  for (let at = 0; at < out.length; ) {
    const length = Math.round((0.15 + random() * 0.45) * RATE);
    const voices = Array.from({ length: 2 + Math.floor(random() * 3) }, () => 220 * 2 ** (random() * 3.6));
    for (let i = 0; i < length && at + i < out.length; i++) {
      const fade = Math.min(1, i / 200, (length - i) / 400);
      let x = 0;
      for (const [v, hz] of voices.entries())
        x += Math.sin((2 * Math.PI * hz * i) / RATE) + 0.4 * Math.sin((4 * Math.PI * hz * i) / RATE + v);
      out[at + i] = (0.18 * fade * x) / voices.length;
    }
    at += length;
  }
  return out;
}

/** Noise through two resonances that move, with syllables and pauses: dialogue and effects. */
export function talk(seed: number, seconds: number): Float32Array {
  const random = seeded(seed + 77_000);
  const out = new Float32Array(Math.round(seconds * RATE));
  const resonance = () => {
    let [y1, y2] = [0, 0];
    return (x: number, hz: number) => {
      const r = 0.97;
      const y = x + 2 * r * Math.cos((2 * Math.PI * hz) / RATE) * y1 - r * r * y2;
      [y2, y1] = [y1, y];
      return y * (1 - r);
    };
  };
  const [one, two] = [resonance(), resonance()];
  for (let at = 0; at < out.length; ) {
    const length = Math.round((0.08 + random() * 0.3) * RATE);
    const [f1, f2] = [300 + random() * 700, 900 + random() * 1800];
    const loud = random() < 0.15 ? 0 : 0.2 + random() * 0.8;
    for (let i = 0; i < length && at + i < out.length; i++) {
      const x = (random() - 0.5) * loud * Math.sin((Math.PI * i) / length);
      out[at + i] = 1.6 * (one(x, f1) + two(x, f2));
    }
    at += length;
  }
  return out;
}

export const join = (...parts: Float32Array[]) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** Another volume, and noise on top (`noise`: amplitude). */
export function changed(sound: Float32Array, { gain = 1, noise = 0, seed = 1 } = {}): Float32Array {
  const random = seeded(seed + 5);
  return sound.map((x) => x * gain + (random() - 0.5) * 2 * noise);
}

export const pcm = (sound: Float32Array) => Int16Array.from(sound, (x) => Math.max(-1, Math.min(1, x)) * 32767);

export function print(sound: Float32Array): Fingerprint {
  const printer = new Fingerprinter();
  printer.push(pcm(sound));
  return printer.done();
}

export const hasEncoder = (name: string) => {
  try {
    return execFileSync(FFMPEG, ["-v", "quiet", "-encoders"]).toString().includes(name);
  } catch {
    return false;
  }
};

/** The sound as an MKV file, in the codec and at the rate asked for. */
export async function toFile(file: string, sound: Float32Array, { codec = "aac", rate = 48000 } = {}): Promise<string> {
  const raw = `${file}.raw`;
  await fs.writeFile(raw, Buffer.from(pcm(sound).buffer));
  await promisify(execFile)(FFMPEG, [
    ...["-v", "error", "-y", "-f", "s16le", "-ar", String(RATE), "-ac", "1", "-i", raw],
    ...["-ar", String(rate), "-ac", "2", "-c:a", codec, "-b:a", "96k", "-f", "matroska", file],
  ]);
  await fs.rm(raw);
  return file;
}
