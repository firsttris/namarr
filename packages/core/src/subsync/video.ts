import { execFile, spawn } from "node:child_process";
import { msg } from "../i18n.ts";
import type { MediaInfo } from "../scanner/inspect.ts";
import { trackLanguage } from "../scanner/subtitles.ts";
import { type Alignment, align, latestStart } from "./align.ts";
import { type Cue, MAX_SUBTITLE_BYTES, readCues } from "./file.ts";
import { cueSignals, Loudness, PCM_RATE, type Signals, speechSignals, spokenCues } from "./signal.ts";

/** What a video says about when somebody speaks: its own text subtitles, or its sound. Both read with ffmpeg only. */

/** A drive that hangs: ffmpeg that gives nothing for this long is stopped. */
const STALL_MS = 120_000;
/** Subtitle tracks ffmpeg can turn into SRT; pictures (PGS, VobSub) are not text. */
const TEXT_CODECS = new Set(["subrip", "srt", "ass", "ssa", "mov_text", "webvtt", "text"]);
/** Centre channel: in surround sound that is where the dialogue is. */
const WITH_CENTRE = /^(?:3\.0|3\.1|4\.0|4\.1|5\.0|5\.1|6\.0|6\.1|7\.0|7\.1)/;

export const hasFfmpeg = (ffmpeg: string) =>
  new Promise<boolean>((resolve) => execFile(ffmpeg, ["-version"], { timeout: 30_000 }, (err) => resolve(!err)));

export class VideoReadError extends Error {
  override name = "VideoReadError";
}

/** Runs ffmpeg on the video and hands its output on piece by piece: a film never lies in memory. */
function stream(ffmpeg: string, file: string, output: string[], onData: (chunk: Buffer) => void, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  // `file:` and the whitelist: a path or a playlist in disguise is read as nothing but a file
  const args = ["-nostdin", "-hide_banner", "-loglevel", "error", "-protocol_whitelist", "file", "-i", `file:${file}`, ...output, "pipe:1"];
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"] });
    let errors = "";
    let failed: Error | undefined;
    const stop = (why: Error) => {
      failed ??= why;
      child.kill("SIGKILL");
    };
    const stalled = () => stop(new VideoReadError(msg("subsync_error_stalled")));
    let timer = setTimeout(stalled, STALL_MS);
    const abort = () => stop(signal!.reason as Error);
    signal?.addEventListener("abort", abort, { once: true });
    child.stderr.on("data", (d: Buffer) => {
      errors = (errors + d.toString()).slice(-1000);
    });
    child.stdout.on("data", (chunk: Buffer) => {
      clearTimeout(timer);
      timer = setTimeout(stalled, STALL_MS);
      try {
        onData(chunk);
      } catch (e) {
        stop(e as Error);
      }
    });
    const done = (code: number | null, error?: Error) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (failed) reject(failed);
      else if (error || code !== 0)
        reject(new VideoReadError(msg("subsync_error_read", { why: error?.message ?? errors.trim().split("\n").at(-1) ?? "" })));
      else resolve();
    };
    child.once("error", (e) => done(null, e));
    child.once("close", (code) => done(code));
  });
}

/** The audio track closest to the language of the subtitle, never a commentary. */
function audioTrack(media: MediaInfo, language?: string): number {
  const usable = media.audio.map((a, i) => ({ a, i })).filter(({ a }) => !a.commentary && !a.descriptions && !a.visualImpaired);
  const found = usable.find(({ a }) => language && a.language === language) ?? usable.find(({ a }) => a.default) ?? usable[0];
  return found?.i ?? 0;
}

/** Text tracks worth a look, the language of the subtitle first; forced ones hold only a few lines. */
function textTracks(media: MediaInfo, language?: string): number[] {
  return media.subtitles
    .map((s, i) => ({ s, i }))
    .filter(({ s }) => !s.forced && TEXT_CODECS.has(s.codec ?? ""))
    .sort((a, b) => Number(b.s.language === language) - Number(a.s.language === language))
    .map(({ i }) => i)
    .slice(0, 2);
}

/** Keeps the time of the sound: a late start or a gap in the track is silence, as a player has it. */
const KEEP_TIME = "aresample=async=1:first_pts=0";
/** Loudness in dB under which there is nothing to hear. */
const SILENT_DB = 20;

export type Reference = { kind: "audio" } | { kind: "none" } | { kind: "subtitle"; language?: string };

export type Found = Alignment & { reference: Reference };

const sure = (a: Alignment) => a.verdict === "fits" || a.verdict === "offset" || a.verdict === "drift";

/** One video; what was read from it serves all its subtitle files. */
export class VideoSpeech {
  private audio = new Map<number, Promise<Signals>>();
  private text = new Map<number, Promise<Cue[]>>();

  constructor(
    private readonly ffmpeg: string,
    readonly file: string,
    private readonly media: MediaInfo,
    private readonly signal?: AbortSignal,
    /** Share of the video read so far. */
    private readonly onProgress?: (share: number) => void,
  ) {}

  private async sound(track: number): Promise<Signals> {
    const layout = this.media.audio[track]?.channelLayout ?? "";
    const read = async (centre: boolean) => {
      const loudness = new Loudness();
      let bytes = 0;
      const total = (this.media.duration ?? 0) * PCM_RATE * 2;
      await stream(
        this.ffmpeg,
        this.file,
        ["-map", `0:a:${track}`, "-vn", "-sn", "-dn", "-af", centre ? `pan=mono|c0=FC,${KEEP_TIME}` : KEEP_TIME, "-ac", "1", "-ar", `${PCM_RATE}`, "-f", "s16le"], // biome-ignore format: one command
        (chunk) => {
          loudness.push(chunk);
          bytes += chunk.length;
          if (total) this.onProgress?.(Math.min(1, bytes / total));
        },
        this.signal,
      );
      const db = loudness.result();
      // A surround track with nothing in the centre
      if (centre && !db.some((v) => v > SILENT_DB)) throw new VideoReadError("silent centre");
      return speechSignals(db);
    };
    if (!WITH_CENTRE.test(layout)) return read(false);
    return read(true).catch((e) => {
      if (this.signal?.aborted) throw e;
      return read(false);
    });
  }

  private async extract(track: number): Promise<Cue[]> {
    const parts: Buffer[] = [];
    let bytes = 0;
    await stream(
      this.ffmpeg,
      this.file,
      ["-map", `0:s:${track}`, "-f", "srt"],
      (chunk) => {
        bytes += chunk.length;
        if (bytes > MAX_SUBTITLE_BYTES) throw new VideoReadError(msg("subsync_error_read", { why: "subtitle too large" }));
        parts.push(chunk);
      },
      this.signal,
    );
    return readCues("x.srt", Buffer.concat(parts)) ?? [];
  }

  private cached<T>(map: Map<number, Promise<T>>, track: number, read: () => Promise<T>): Promise<T> {
    const found = map.get(track) ?? read();
    map.set(track, found);
    return found;
  }

  /** A fitting text subtitle inside the video is the better reference, also one in another language; else the sound. */
  async compare(cues: Cue[], language?: string): Promise<Found> {
    language = trackLanguage(language);
    let inside: Found | undefined;
    for (const track of textTracks(this.media, language)) {
      const reference = await this.cached(this.text, track, () => this.extract(track)).catch((e) => {
        if (this.signal?.aborted) throw e;
        return [] as Cue[];
      });
      const limit = latestStart(this.media.duration ?? Number.POSITIVE_INFINITY);
      const spoken = spokenCues(reference).filter((c) => c.start <= limit);
      const found = await align(cueSignals(spoken), cues, { subtitle: true, duration: this.media.duration, signal: this.signal });
      const result: Found = { ...found, reference: { kind: "subtitle", language: this.media.subtitles[track]?.language } };
      if (sure(found) || found.verdict === "varies") return result;
      if (!inside || found.verdict === "different") inside = result;
    }
    if (!this.media.audio.length)
      return inside ?? { ...(await align(speechSignals(new Float32Array()), cues)), reference: { kind: "none" } };
    const track = audioTrack(this.media, language);
    const signals = await this.cached(this.audio, track, () => this.sound(track));
    const found: Found = { ...(await align(signals, cues, { signal: this.signal })), reference: { kind: "audio" } };
    return !sure(found) && found.verdict !== "varies" && inside?.verdict === "different" ? inside : found;
  }
}
