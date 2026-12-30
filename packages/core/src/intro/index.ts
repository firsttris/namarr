/**
 * Finds the opening and the end credits of the episodes of a season by the sound they share. Only reads the files.
 */
import { execFile, spawn } from "node:child_process";
import * as path from "node:path";
import { mapLimit } from "../concurrency.ts";
import { FileOpError } from "../fileops/index.ts";
import { msg } from "../i18n.ts";
import type { Stretch } from "../tracks/chapters.ts";
import { type Timeline, timeline } from "../tracks/timeline.ts";
import { compareSeason, type Limits, type SegmentVerdict, type Span } from "./compare.ts";
import { type Fingerprint, Fingerprinter, RATE } from "./fingerprint.ts";

export * from "./compare.ts";
export { type Fingerprint, Fingerprinter } from "./fingerprint.ts";
export * from "./skip-times.ts";

export const INTRO_LIMITS: Limits = { shortest: 15, longest: 150 };
export const CREDITS_LIMITS: Limits = { shortest: 15, longest: 450 };

export type MediaTools = { ffmpeg?: string; ffprobe?: string };

/** A decoder that says nothing for so long hangs: a drive that does not answer. */
const STALL_MS = 120_000;

/** A name is never an option or a protocol, and the file is read as the Matroska it has to be. */
const input = (file: string) => ["-protocol_whitelist", "file", "-f", "matroska", "-i", `file:${path.resolve(file)}`];

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

export async function timelineOf(file: string, ffprobe = "ffprobe", signal?: AbortSignal): Promise<Timeline & { length: number }> {
  const args = ["-v", "error", "-show_entries", "format=start_time,duration", "-of", "json", ...input(file)];
  const stated = await new Promise<{ start_time?: string; duration?: string }>((resolve, reject) => {
    execFile(ffprobe, args, { timeout: STALL_MS, signal }, (err, stdout) => {
      if (err) return reject(new FileOpError(missing(err) ? msg("tracks_error_noFfprobe") : msg("tracks_refused_unreadable")));
      try {
        resolve(JSON.parse(stdout).format ?? {});
      } catch {
        reject(new FileOpError(msg("tracks_refused_unreadable")));
      }
    });
  });
  const { start, length } = await timeline(file, stated, ffprobe, signal);
  if (!length) throw new FileOpError(msg("intro_error_noDuration"));
  return { start, length };
}

/**
 * `seconds` of the first sound track from `from`, streamed through the fingerprinter. Silence is put where the track
 * starts late or has a gap, so that a place in the sound is the same place in the film.
 */
export function fingerprintFile(
  file: string,
  { from = 0, seconds, ffmpeg = "ffmpeg", signal }: { from?: number; seconds: number; ffmpeg?: string; signal?: AbortSignal },
): Promise<Fingerprint> {
  const args = [
    ...["-v", "error", "-nostdin", ...(from ? ["-ss", from.toFixed(3)] : []), "-t", seconds.toFixed(3)],
    ...input(file),
    ...[
      "-map",
      "0:a:0",
      "-vn",
      "-sn",
      "-dn",
      "-af",
      "aresample=async=1:first_pts=0",
      "-ac",
      "1",
      "-ar",
      String(RATE),
      "-f",
      "s16le",
      "pipe:1",
    ],
  ];
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn(ffmpeg, args, { stdio: ["ignore", "pipe", "ignore"] });
    const printer = new Fingerprinter();
    let odd: Buffer | undefined;
    let failed: Error | undefined;
    let timer: NodeJS.Timeout;
    const stop = (why: Error) => {
      failed ??= why;
      child.kill("SIGKILL");
      // A process in uninterruptible sleep never says it is gone
      child.stdout.destroy();
      reject(failed);
    };
    const moved = () => {
      clearTimeout(timer);
      timer = setTimeout(() => stop(new FileOpError(msg("tracks_error_stalled"))), STALL_MS);
    };
    const abort = () => stop(new FileOpError(msg("tracks_error_cancelled")));
    signal?.addEventListener("abort", abort, { once: true });
    moved();
    child.stdout.on("data", (chunk: Buffer) => {
      moved();
      const data = odd ? Buffer.concat([odd, chunk]) : chunk;
      const samples = data.length >> 1;
      odd = data.length % 2 ? Buffer.from(data.subarray(data.length - 1)) : undefined;
      // A copy: the samples must lie at an even address
      printer.push(new Int16Array(Uint8Array.prototype.slice.call(data, 0, samples * 2).buffer));
    });
    child.on("error", (e) => stop(missing(e) ? new FileOpError(msg("intro_error_noFfmpeg")) : e));
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (failed || code !== 0) reject(failed ?? new FileOpError(msg("intro_error_noSound")));
      else resolve(printer.done());
    });
  });
}

/**
 * How much of the beginning and of the end of an episode is listened to. Never more than half: what lies in the second
 * half is no opening, and the credits of a short episode must not be taken for one.
 */
export const introWindow = (duration: number) => Math.min(duration / 2, 600, Math.max(180, duration * 0.35));
export const creditsWindow = (duration: number) => Math.min(duration / 2, CREDITS_LIMITS.longest + 30, Math.max(120, duration * 0.25));

/** More of the episode after them than a preview or a last gag: not sure that these are credits. */
const AFTER_CREDITS = 45;

export type Segment = Stretch & {
  sure: boolean;
  /** Another stretch that the episodes share as well: either could be meant. */
  other?: Stretch;
};

export type EpisodeFinding = {
  duration?: number;
  intro?: Segment;
  credits?: Segment;
  /** Why it could not be listened to. */
  error?: string;
};

/** The beginning or the end of an episode as it was listened to. */
type Part = { seconds: number; print: Fingerprint };
type Listened = { duration: number; head: Part; tail: Part };

export type FindOptions = MediaTools & { signal?: AbortSignal; onProgress?: (share: number) => void };

/** Share of the progress that is listening; the rest is comparing. */
const LISTENING = 0.6;

const round = (n: number) => Math.round(n * 10) / 10;

/** The files of one season, in the order of the episodes. */
export async function findSegments(files: string[], options: FindOptions = {}): Promise<EpisodeFinding[]> {
  const { signal, onProgress, ffmpeg, ffprobe } = options;
  const found: EpisodeFinding[] = files.map(() => ({}));
  let shown = 0;
  // Listening further goes over ground again: the bar never goes back
  const progress = (share: number) => {
    shown = Math.max(shown, share);
    onProgress?.(shown);
  };
  const hear = async (file: string, duration: number, side: "head" | "tail", seconds: number): Promise<Part> => ({
    seconds,
    print: await fingerprintFile(file, { from: side === "head" ? 0 : duration - seconds, seconds, ffmpeg, signal }),
  });
  let heard = 0;
  const listened = await mapLimit(files, 2, async (file, i): Promise<Listened | undefined> => {
    try {
      signal?.throwIfAborted();
      const { length: duration } = await timelineOf(file, ffprobe, signal);
      found[i]!.duration = duration;
      const head = await hear(file, duration, "head", introWindow(duration));
      const tail = await hear(file, duration, "tail", creditsWindow(duration));
      return { duration, head, tail };
    } catch (e) {
      signal?.throwIfAborted();
      found[i]!.error = (e as Error).message;
      return undefined;
    } finally {
      heard++;
      progress((LISTENING * heard) / files.length);
    }
  });
  signal?.throwIfAborted();

  /**
   * What the season says of one side. Where a shared stretch runs out of what was listened to, those episodes are
   * listened to further, once; what still runs out is not sure.
   */
  const search = async (side: "head" | "tail", limits: Limits, part: number) => {
    const cut = new Set<number>();
    // This side's share of the bar; a part of it is left for going over ground again
    const at = (share: number) => progress(LISTENING + ((1 - LISTENING) * (part + share)) / 2);
    const compare = (from: number, to: number) =>
      compareSeason(
        listened.map((l) => l?.[side].print),
        {
          limits,
          signal,
          edge: side === "head" ? "end" : "start",
          onCut: (i) => cut.add(i),
          onPair: (done, of) => at(from + ((to - from) * done) / of),
        },
      );
    const first = await compare(0, 0.6);
    if (!cut.size) {
      at(1);
      return first;
    }
    let further = false;
    let done = 0;
    // Also those with nothing: what they share may begin just beyond
    await mapLimit(files, 2, async (file, i) => {
      const l = listened[i];
      if (!l || (!cut.has(i) && first[i])) return;
      const seconds = Math.min(l.duration / 2, l[side].seconds + limits.longest + 30);
      if (seconds <= l[side].seconds + 1) return at(0.6 + (0.2 * ++done) / files.length);
      try {
        l[side] = await hear(file, l.duration, side, seconds);
        further = true;
      } catch {
        // What was heard stays, and stays cut off
        signal?.throwIfAborted();
      }
      at(0.6 + (0.2 * ++done) / files.length);
    });
    signal?.throwIfAborted();
    const found = further ? await compare(0.8, 1) : first;
    at(1);
    return found;
  };
  const intros = await search("head", INTRO_LIMITS, 0);
  const credits = await search("tail", CREDITS_LIMITS, 1);

  for (const [i, l] of listened.entries()) {
    if (!l) continue;
    const segment = (v: SegmentVerdict, shift: number, snap: (end: number) => number = (end) => end): Segment => {
      const at = ([start, end]: Span) => ({ start: round(start + shift), end: snap(round(end + shift)) });
      return { ...at([v.start, v.end]), sure: v.sure, ...(v.other ? { other: at(v.other) } : {}) };
    };
    const intro = intros[i];
    if (intro) found[i]!.intro = segment(intro, 0);
    const end = credits[i];
    if (!end) continue;
    // Music up to the last seconds runs to the end
    const at = segment(end, l.duration - l.tail.seconds, (to) => (to > l.duration - 5 ? round(l.duration) : to));
    at.sure &&= l.duration - at.end <= AFTER_CREDITS;
    if (!found[i]!.intro || at.start >= found[i]!.intro!.end) found[i]!.credits = at;
  }
  return found;
}
