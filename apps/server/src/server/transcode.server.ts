import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import type { MediaInfo } from "@namarr/core";
import type { Logger } from "pino";

/**
 * Live audio conversion for the browser preview: the video stream is copied unchanged, one audio
 * track becomes stereo AAC, and ffmpeg writes fragmented MP4 to stdout. Video is never re-encoded.
 */

/** Audio codecs (as ffprobe names them) browsers play; everything else is converted. */
const BROWSER_AUDIO = new Set(["aac", "mp3", "opus", "flac", "vorbis"]);

/** A conversion costs little CPU but reads a whole film from the disk. */
const MAX_CONVERSIONS = 3;

export type PlaybackPlan =
  /** The file as it is; `silent`: its audio codec will likely not be heard, and namarr cannot convert it. */
  { convert: false; silent?: string } | { convert: true; codec: string; duration: number };

/** Decides by the first audio track, the one that is converted. Without probe data the file is played as it is. */
export function playbackPlan(media: Pick<MediaInfo, "audio" | "duration" | "videoCodec"> | undefined, ffmpeg: boolean): PlaybackPlan {
  const codec = media?.audio[0]?.codec;
  if (!codec || codec === "unknown" || BROWSER_AUDIO.has(codec)) return { convert: false };
  // Without a video stream there is nothing to copy, without a duration no time line
  if (!ffmpeg || !media.videoCodec || !media.duration) return { convert: false, silent: codec };
  return { convert: true, codec, duration: media.duration };
}

/** The `start` query parameter in seconds; undefined when it is not a plain number. */
export function parseStart(value: string | null): number | undefined {
  if (value === null) return 0;
  return /^\d{1,6}(\.\d{1,3})?$/.test(value) ? Number(value) : undefined;
}

/**
 * The input side, the same for the stream and for asking where it starts. `-noaccurate_seek` keeps
 * the audio from the keyframe the copied video starts at: without it the audio is cut exactly at the
 * start position and runs ahead by up to a whole keyframe interval. The `file:` prefix and the
 * whitelist keep a path (or a playlist disguised as a video) from being read as anything but a file.
 */
function input(file: string, start: number): string[] {
  return [
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "error",
    "-noaccurate_seek",
    "-ss",
    start.toFixed(3),
    "-protocol_whitelist",
    "file",
    "-i",
    `file:${file}`,
    "-map",
    "0:V:0",
  ];
}

export function conversionArgs(file: string, start: number, hevc: boolean): string[] {
  return [
    ...input(file, start),
    "-map",
    "0:a:0",
    "-sn",
    "-dn",
    "-map_metadata",
    "-1",
    "-map_chapters",
    "-1",
    "-c:v",
    "copy",
    // Safari takes HEVC in MP4 only under this tag
    ...(hevc ? ["-tag:v", "hvc1"] : []),
    "-c:a",
    "aac",
    "-ac",
    "2",
    "-b:a",
    "192k",
    // Both streams keep their distance, from zero on
    "-avoid_negative_ts",
    "make_zero",
    // delay_moov writes the edit lists an empty moov lacks: without them B-frames shift the picture
    "-movflags",
    "frag_keyframe+empty_moov+delay_moov+default_base_moof",
    // A file with hardly any keyframes, or hardly any sound, would otherwise pile up in memory
    "-frag_size",
    "16000000",
    "-max_interleave_delta",
    "1000000",
    "-f",
    "mp4",
    "pipe:1",
  ];
}

/**
 * Where picture and sound of the conversion would start, with their times in the file. Both count: a
 * jump in MPEG-TS lands between keyframes, so the sound sets in before the copied picture does.
 */
export function positionArgs(file: string, start: number): string[] {
  return ["-copyts", "-start_at_zero", ...input(file, start), "-map", "0:a:0", "-c", "copy", "-frames:v", "1", "-f", "framecrc", "pipe:1"];
}

/** The earliest time in `framecrc` output (`#tb 0: 1/1000`, then `stream, dts, pts, …`): the zero of the converted stream. */
export function parsePosition(output: string): number | undefined {
  const bases = new Map([...output.matchAll(/^#tb (\d+): (\d+)\/(\d+)/gm)].map((m) => [m[1], Number(m[2]) / Number(m[3])]));
  const times = [...output.matchAll(/^(\d+),\s*-?\d+,\s*(-?\d+),/gm)].map((m) => Number(m[2]) * (bases.get(m[1]) ?? Number.NaN));
  return times.length && times.every(Number.isFinite) ? Math.max(0, Math.min(...times)) : undefined;
}

type Running = { viewer?: string; stop: () => void };

export class Transcoder {
  private readonly running = new Set<Running>();
  private found = false;
  private stopped = false;

  constructor(
    private readonly ffmpeg: string,
    private readonly log: Pick<Logger, "warn">,
    private readonly limit = MAX_CONVERSIONS,
  ) {}

  /** Whether ffmpeg runs; asked again until it does, so a later installation counts. */
  async available(): Promise<boolean> {
    this.found ||= await new Promise<boolean>((resolve) =>
      execFile(this.ffmpeg, ["-version"], { timeout: 10_000 }, (err) => resolve(!err)),
    );
    return this.found;
  }

  get active(): number {
    return this.running.size;
  }

  /** Whether this viewer could start one now; their own running one is replaced, so it does not count. */
  hasRoom(viewer?: string): boolean {
    let others = 0;
    for (const run of this.running) if (!viewer || run.viewer !== viewer) others++;
    return others < this.limit;
  }

  /**
   * Where a conversion asked to start at `start` really begins: at a keyframe, mostly before it. With
   * `after` (a jump forward), later start positions are tried until the keyframe lies beyond it.
   */
  async position(file: string, start: number, after?: number): Promise<{ start: number; position: number }> {
    let best = { start: 0, position: 0 };
    if (start <= 0) return best;
    for (const step of [0, 5, 15, 35]) {
      // Milliseconds, as the route takes it
      const at = Math.round((start + step) * 1000) / 1000;
      const output = await new Promise<string>((resolve) =>
        execFile(this.ffmpeg, positionArgs(file, at), { timeout: 30_000, killSignal: "SIGKILL" }, (err, stdout) =>
          resolve(err ? "" : stdout),
        ),
      );
      const position = parsePosition(output);
      // Past the last keyframe or not readable: what was found before, or the wish itself
      if (position === undefined) return step ? best : { start: at, position: at };
      best = { start: at, position };
      if (after === undefined || position > after + 0.5) break;
    }
    return best;
  }

  /** Kills all conversions; no new ones start (shutdown). */
  stop(): void {
    this.stopped = true;
    for (const run of this.running) run.stop();
  }

  /**
   * The converted file from `start` on. ffmpeg only writes as fast as the client reads, and dies with
   * the request, with the next one of the same viewer (a seek) and with the server.
   */
  async stream(file: string, opts: { start: number; hevc: boolean; viewer?: string; signal: AbortSignal }): Promise<Response> {
    for (const run of this.running) if (opts.viewer && run.viewer === opts.viewer) run.stop();
    if (this.stopped) return new Response("namarr is stopping", { status: 503 });
    if (this.running.size >= this.limit) {
      return new Response("Too many conversions are running, close another preview first", {
        status: 429,
        headers: { "retry-after": "10" },
      });
    }
    if (opts.signal.aborted) return new Response(null, { status: 499 });

    const child = spawn(this.ffmpeg, conversionArgs(file, opts.start, opts.hevc), { stdio: ["ignore", "pipe", "pipe"] });
    let errors = "";
    let killed = false;
    const run: Running = {
      viewer: opts.viewer,
      stop: () => {
        killed = true;
        this.running.delete(run);
        child.kill("SIGKILL");
        child.stdout.destroy();
      },
    };
    this.running.add(run);
    opts.signal.addEventListener("abort", run.stop, { once: true });
    // Read all of it, or a chatty ffmpeg blocks; the end of it explains a failure
    child.stderr.on("data", (data: Buffer) => {
      errors = (errors + data.toString()).slice(-2000);
    });
    let spawnError: Error | undefined;
    /** The exit code; a number other than 0 or a signal is a failure. */
    const exited = new Promise<number | string>((resolve) => {
      child.once("error", (err) => {
        spawnError = err;
        resolve("error");
      });
      child.once("exit", (code, signal) => resolve(code ?? signal ?? "error"));
    }).then((code) => {
      this.running.delete(run);
      opts.signal.removeEventListener("abort", run.stop);
      if (code !== 0 && !killed) this.log.warn({ file, code, error: spawnError?.message, stderr: errors }, "ffmpeg failed");
      return code;
    });

    const chunks = child.stdout[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
    const read = () => chunks.next().catch(() => ({ done: true as const, value: undefined }));
    // Wait for the first bytes: until then a failure can still be answered with a status
    let first: IteratorResult<Buffer> | undefined = await read();
    if (first.done) {
      await exited;
      return spawnError
        ? new Response("ffmpeg is not available", { status: 503 })
        : new Response("The conversion failed, see the log", { status: 500 });
    }
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          const next = first ?? (await read());
          first = undefined;
          if (!next.done) return controller.enqueue(next.value);
          // A failure is an error, not an end: the browser must not take a broken stream for the whole
          // film. A conversion namarr killed itself has no reader left who minds.
          if ((await exited) === 0 || killed) controller.close();
          else controller.error(new Error("The conversion was cut off"));
        },
        cancel: () => run.stop(),
      },
      { highWaterMark: 0 },
    );
    return new Response(body, { headers: CONVERTED_HEADERS });
  }
}

export const CONVERTED_HEADERS = { "content-type": "video/mp4", "accept-ranges": "none", "cache-control": "private, no-store" };

/** The stored look into the file, or a new one when the file changed since (or none is stored yet). */
export async function mediaOf(
  row: { path: string; media: MediaInfo | null },
  inspect: (file: string) => Promise<MediaInfo | undefined>,
): Promise<MediaInfo | undefined> {
  const stat = await fs.stat(row.path).catch(() => undefined);
  if (!stat?.isFile()) return undefined;
  if (row.media && row.media.size === stat.size && row.media.mtime === Math.round(stat.mtimeMs)) return row.media;
  return inspect(row.path);
}
