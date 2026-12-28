/** Made-up films for tests and the fuzz run: when somebody speaks is known, so is where every subtitle belongs. */
import type { Cue, Shift } from "../src/subsync/file.ts";
import { PCM_RATE } from "../src/subsync/signal.ts";

export type Random = () => number;
export function random(seed: number): Random {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SENTENCES = [
  "I never said that he would come back tonight.",
  "Where were you when the lights went out?",
  "Listen to me, we do not have much time.",
  "That is the best idea you had all week.",
  "Open the door, please.",
  "No.",
  "What do you mean, the money is gone?",
  "She told me everything about the accident last summer.",
  "Run!",
  "I think we should go home before it gets dark.",
  "Nobody has ever asked me that question before.",
  "Coffee? Yes, with a little milk.",
];
const VOICES = ["kal", "slt", "rms", "awb"];

/** Speech by ffmpeg's flite voices; `run`: ffmpeg with these arguments, its output. */
export function voices(run: (args: string[]) => Buffer): Int16Array[] {
  return SENTENCES.map((text, i) => {
    const source = `flite=text='${text.replace(/[',:?!.]/g, " ")}':voice=${VOICES[i % VOICES.length]}`;
    const raw = run(["-v", "error", "-f", "lavfi", "-i", source, "-ac", "1", "-ar", `${PCM_RATE}`, "-f", "s16le", "pipe:1"]);
    return new Int16Array(raw.buffer, raw.byteOffset, raw.length >> 1).slice();
  });
}

/** Bursts of noise in the rhythm of syllables, where there is no flite. */
export function babble(rand: Random): Int16Array[] {
  return Array.from({ length: 8 }, () => {
    const out = new Int16Array(Math.round(PCM_RATE * (0.6 + rand() * 2.4)));
    const syllable = 0.14 + rand() * 0.1;
    let last = 0;
    for (let i = 0; i < out.length; i++) {
      last = 0.6 * last + 0.4 * (rand() * 2 - 1);
      const envelope = Math.max(0, Math.sin((Math.PI * i) / (syllable * PCM_RATE))) ** 2;
      out[i] = last * envelope * 14_000;
    }
    return out;
  });
}

export const scenarios = [
  "shifted",
  "stretched",
  "rough",
  "noisy",
  "other",
  "cut",
  "silent",
  "forced",
  "smallcut",
  "latecut",
  "oddrate",
  // As hard as real films are: uneven speech, lines nobody says, speech nobody wrote down, effects, more music
  "real",
  "realcut",
  "reallatecut",
] as const;
export type Kind = (typeof scenarios)[number];

export type Film = {
  pcm: Int16Array;
  /** The subtitle file as it is. */
  cues: Cue[];
  /** A subtitle inside the video that fits, split and timed differently. */
  inside: Cue[];
  truth: Shift;
  /** Whether this change of the times puts the file where it belongs. */
  fits: (shift: Shift) => boolean;
};

type Line = { start: number; end: number; clip: Int16Array };

/** Scenes of talk and scenes without. */
function timeline(rand: Random, bank: Int16Array[], minutes: number): Line[] {
  const lines: Line[] = [];
  let at = 5000 + rand() * 30_000;
  while (at < minutes * 60_000) {
    const clip = bank[Math.floor(rand() * bank.length)]!;
    const length = (clip.length / PCM_RATE) * 1000;
    lines.push({ start: at, end: at + length, clip });
    const pause = rand() < 0.04 ? 20_000 + rand() * 60_000 : rand() < 0.2 ? 4000 + rand() * 6000 : 200 + rand() * 2000;
    at += length + pause;
  }
  return lines;
}

const jitter = (rand: Random, ms: number) => (rand() + rand() - 1) * ms;

/** As a subtitler would: starts about with the voice, stays a while, leaves lines out. */
function subtitles(rand: Random, lines: Line[], missing: number, rough: number): Cue[] {
  const out: Cue[] = [];
  for (const [i, l] of lines.entries()) {
    if (rand() < missing) continue;
    const start = Math.max(0, l.start + jitter(rand, rough));
    const next = lines[i + 1]?.start ?? l.end + 3000;
    const end = Math.max(start + 700, Math.min(next - 80, l.end + rand() * 1200 + jitter(rand, rough)));
    out.push({ start: Math.round(start), end: Math.round(end), text: `line ${i}` });
  }
  return out;
}

/** Held chords with a beat now and then, and hiss; `loud`: how loud against speech. */
function background(rand: Random, pcm: Int16Array, loud: { music: number; noise: number }, musicShare: number) {
  let playing = rand() < musicShare;
  let until = 0;
  let chord = [220, 277, 330];
  let beat = 0;
  for (let i = 0; i < pcm.length; i++) {
    if (i >= until) {
      playing = rand() < musicShare;
      until = i + PCM_RATE * (2 + rand() * 20);
    }
    if (i % (PCM_RATE * 2) === 0) chord = [1, 1.26, 1.5].map((f) => f * (180 + Math.floor(rand() * 6) * 40));
    let v = (rand() * 2 - 1) * loud.noise;
    if (playing) {
      for (const f of chord) v += Math.sin((2 * Math.PI * f * i) / PCM_RATE) * (loud.music / 3);
      if (i % Math.round(PCM_RATE * 0.5) === 0) beat = loud.music;
      v += (rand() * 2 - 1) * beat;
      beat *= 0.9985;
    }
    pcm[i] = Math.max(-32768, Math.min(32767, pcm[i]! + v));
  }
}

export function makeFilm(bank: Int16Array[], kind: Kind, rand: Random, minutes = 12 + Math.floor(rand() * 30)): Film {
  const lines = timeline(rand, bank, minutes);
  const pcm = new Int16Array(Math.ceil((lines.at(-1)!.end / 1000 + 20) * PCM_RATE));
  const volume = 0.4 + rand() * 0.6;
  const real = kind.startsWith("real");
  if (kind !== "silent")
    for (const l of lines) {
      // Whispered or drowned: written down, but hardly to be heard
      const own = !real ? volume : rand() < 0.2 ? 0 : volume * (0.1 + rand() * 0.9);
      const from = Math.round((l.start / 1000) * PCM_RATE);
      for (let i = 0; i < l.clip.length && from + i < pcm.length; i++) pcm[from + i] = l.clip[i]! * own;
    }
  // Talk in the crowd and effects that come in bursts like syllables: chance peaks far from the truth
  if (real) {
    const bursts = babble(rand);
    for (const l of timeline(rand, bursts, minutes)) {
      if (rand() < 0.5) continue;
      const from = Math.round((l.start / 1000) * PCM_RATE);
      const loud = 0.2 + rand() * 0.6;
      for (let i = 0; i < l.clip.length && from + i < pcm.length; i++)
        pcm[from + i] = Math.max(-32768, Math.min(32767, pcm[from + i]! + l.clip[i]! * loud));
    }
  }
  const noisy = kind === "noisy";
  const loud = { music: noisy ? 3000 + rand() * 5000 : 400 + rand() * 2000, noise: noisy ? 300 + rand() * 1500 : 20 + rand() * 200 };
  background(rand, pcm, kind === "silent" ? { music: 6000, noise: 100 } : loud, kind === "silent" ? 0.9 : noisy || real ? 0.6 : 0.3);

  const rough = kind === "rough" ? 700 : real ? 450 : 250;
  const missing = kind === "rough" || real ? 0.3 + rand() * 0.2 : rand() * 0.1;
  const inside = subtitles(rand, lines, rand() * 0.15, 200);
  let cues = subtitles(rand, kind === "other" ? timeline(rand, bank, minutes) : lines, missing, rough);
  if (kind === "forced") cues = cues.filter(() => rand() < 0.08).slice(0, 30);

  // A frame rate namarr does not try: nothing must fit
  const scale = kind === "stretched" ? RATIOS_USED[Math.floor(rand() * RATIOS_USED.length)]! : kind === "oddrate" ? 1.012 : 1;
  const offsetMs = Math.round(rand() < 0.15 ? jitter(rand, 250) : jitter(rand, kind === "rough" ? 90_000 : 60_000));
  const truth = { scale, offsetMs };
  // The file is made so that `truth` brings it back
  const off = (ms: number) => Math.round((ms - offsetMs) / scale);
  const late = kind === "latecut" || kind === "reallatecut";
  const cutAt = lines[Math.floor(lines.length * (late ? 0.86 + rand() * 0.08 : 0.3 + rand() * 0.4))]!.start;
  const cutBy = (rand() < 0.5 ? -1 : 1) * (kind === "smallcut" ? 1500 + rand() * 1500 : 3000 + rand() * 40_000);
  const isCut = kind === "cut" || late || kind === "smallcut" || kind === "realcut";
  cues = cues
    .map((c) => {
      const more = isCut && c.start >= cutAt ? cutBy : 0;
      return { ...c, start: off(c.start) + more, end: off(c.end) + more };
    })
    .filter((c) => c.start >= 0);
  const end = lines.at(-1)!.end;
  const fits = (s: Shift) => {
    if (kind === "other" || isCut || kind === "oddrate" || kind === "silent" || kind === "forced") return false;
    // Within half a second from start to end
    return [0, end / 2, end].every((t) => Math.abs(off(t) * s.scale + s.offsetMs - t) <= 500);
  };
  return { pcm, cues, inside, truth, fits };
}

const RATIOS_USED = [25 / 24, 24 / 25, 25 / (24000 / 1001), 24000 / 1001 / 25, 24 / (24000 / 1001), 24000 / 1001 / 24];
