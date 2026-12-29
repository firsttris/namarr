import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { backupNameOf, exists, FileOpError, flushed, type OperationRecord, type ReplaceStep, replaceFile } from "../fileops/index.ts";
import { msg } from "../i18n.ts";
import { chaptersOf } from "../tracks/chapters.ts";
import { mainLanguage } from "../tracks/index.ts";
import { readMatroska } from "../tracks/matroska.ts";
import { encodeArgs } from "./args.ts";
import type { Choice } from "./options.ts";
import { ConvertError, type Pause, runFfmpeg } from "./run.ts";
import { checkHdr, UNPACKABLE } from "./sample.ts";
import { ffprobeJson, inputArgs, readVideo, type VideoSource } from "./video.ts";

/**
 * Converts a whole video: the picture is encoded, every other track, the chapters and the attachments are copied into
 * a new Matroska file next to it. Only a new file that passed every check takes the place of the old one
 * (`replaceFile`), which stays as a backup. Anything else leaves the old file as it was.
 */

/** Never written into: what is left free of the disk. */
export const SPARE_BYTES = 200 * 1024 ** 2;
/** A new file has to be smaller than this share of the old one, or the old one stays. */
const WORTH_SHARE = 0.9;
const POLL_MS = 2000;

/** Where the new version goes: always Matroska. */
export function targetOf(file: string): string {
  const ext = path.extname(file);
  return ext.toLowerCase() === ".mkv" ? file : `${file.slice(0, file.length - ext.length)}.mkv`;
}

const idOf = (file: string) => createHash("sha256").update(path.basename(file)).digest("hex").slice(0, 16);

/**
 * The file being written: hidden from scans and media servers, and another name than a copy or a removal of tracks
 * uses, so that neither takes the other's.
 */
export const conversionPartOf = (file: string) => path.join(path.dirname(file), `.namarr-${idOf(file)}.conv.part`);
const coverPartOf = (file: string, n: number) => path.join(path.dirname(file), `.namarr-${idOf(file)}.cover${n}.part`);

/** What a conversion of this file may have left behind. */
export async function removeConversionLeftovers(file: string): Promise<void> {
  await fs.rm(conversionPartOf(file), { force: true });
  for (let n = 0; n < 16; n++) await fs.rm(coverPartOf(file, n), { force: true });
}

/**
 * Ends an ffmpeg that still writes the file of a conversion of this one: after namarr was killed it goes on by itself,
 * next to the one that starts anew. Linux only; elsewhere there is nothing to look in.
 */
export async function endOrphanedConversion(file: string): Promise<void> {
  const writes = `file:${conversionPartOf(file)}`;
  for (const pid of await fs.readdir("/proc").catch(() => [])) {
    if (!/^\d+$/.test(pid) || Number(pid) === process.pid) continue;
    const args = await fs.readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "");
    const list = args.split("\0");
    if (!list.includes(writes) || !list.includes("matroska")) continue;
    try {
      process.kill(Number(pid), "SIGKILL");
    } catch {
      // gone by itself
    }
  }
}

export type ConvertOptions = {
  choice: Choice;
  tools: { ffmpeg: string; ffprobe: string };
  /** How many threads the encoder may use. */
  threads: number;
  signal?: AbortSignal;
  pause?: Pause;
  /** 0 to 1. */
  onProgress?: (share: number) => void;
  /** Before the partial file is written, for after a crash. */
  onPart?: (part: string) => void;
  /** Before the new file takes the place of the old one. */
  onStep?: (step: ReplaceStep) => void;
  /** Runs the exchange where nothing else moves files. */
  swap?: (work: () => Promise<OperationRecord>) => Promise<OperationRecord>;
  /** The expected size of the new file, for the room it needs. */
  expected?: number;
  freeSpace?: (dir: string) => Promise<number | undefined>;
  pollMs?: number;
  stallMs?: number;
  now?: () => number;
};

export type Converted =
  /** The old file stays: the new one was not worth it. */
  | { kept: true; reason: string }
  | {
      kept: false;
      record: OperationRecord;
      /** For the speed of this machine: seconds of encoding, and the pixels of all frames. */
      seconds: number;
      pixels: number;
    };

type Stream = {
  index: number;
  codec_type?: string;
  codec_name?: string;
  channels?: number;
  sample_rate?: string;
  width?: number;
  height?: number;
  sample_aspect_ratio?: string;
  pix_fmt?: string;
  color_transfer?: string;
  color_primaries?: string;
  color_space?: string;
  color_range?: string;
  avg_frame_rate?: string;
  disposition?: Record<string, number>;
  tags?: Record<string, string>;
  side_data_list?: { rotation?: number }[];
};
type Chapter = { start_time: string; end_time: string; tags?: Record<string, string> };
type Probe = { streams: Stream[]; chapters: Chapter[]; format: { duration?: string; start_time?: string; format_name?: string } };

const probe = async (file: string, ffprobe: string, signal?: AbortSignal): Promise<Probe> => {
  const found = await ffprobeJson<Partial<Probe>>(ffprobe, ["-show_streams", "-show_format", "-show_chapters"], file, signal);
  return { streams: found.streams ?? [], chapters: found.chapters ?? [], format: found.format ?? {} };
};

const tag = (s: { tags?: Record<string, string> }, name: string) =>
  Object.entries(s.tags ?? {}).find(([k]) => k.toLowerCase() === name)?.[1];
const isCover = (s: Stream) => s.codec_type === "video" && s.disposition?.attached_pic === 1;
const of = (p: Probe, type: string) => p.streams.filter((s) => s.codec_type === type && !isCover(s));

export const freeBytes = async (dir: string): Promise<number | undefined> => {
  const found = await fs.statfs(dir).catch(() => undefined);
  return found && found.blocks > 0 ? found.bavail * found.bsize : undefined;
};

type Packets = { counts: Map<number, number> /** When the pictures are shown, where the file says. */; times: number[] };

/** Packets per stream, read from the whole file: that it can be read to its end is part of what this shows. */
function countPackets(
  file: string,
  ffprobe: string,
  picture: number,
  signal?: AbortSignal,
  /** The picture has tiny stand-ins between its frames (MPEG-4 in AVI), no pictures of their own. */
  padded = false,
): Promise<Packets> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffprobe,
      ["-v", "error", "-show_entries", "packet=stream_index,pts_time,size", "-of", "csv=p=0", ...inputArgs(file)],
      { stdio: ["ignore", "pipe", "pipe"], signal, killSignal: "SIGKILL" },
    );
    const counts = new Map<number, number>();
    const times: number[] = [];
    let rest = "";
    let errors = "";
    const take = (line: string) => {
      const [index, time, size] = line.split(",");
      if (!index) return;
      const stream = Number(index);
      if (stream === picture && padded && !(Number(size) > 8)) return;
      counts.set(stream, (counts.get(stream) ?? 0) + 1);
      if (stream === picture) times.push(Number.parseFloat(time ?? ""));
    };
    child.stdout.on("data", (chunk: Buffer) => {
      const lines = (rest + chunk.toString()).split("\n");
      rest = lines.pop()!;
      for (const line of lines) take(line);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      errors = (errors + chunk.toString()).slice(-500);
    });
    child.once("error", reject);
    child.once("close", (code) => {
      take(rest);
      if (code === 0) resolve({ counts, times });
      else reject(new ConvertError(msg("sample_error_ffmpeg", { why: errors.trim() })));
    });
  });
}

const differs = (what: string) => new FileOpError(msg("tracks_error_differs", { what }));

/** The flags Matroska can hold. */
const FLAGS = ["default", "forced", "original", "comment", "hearing_impaired", "visual_impaired", "descriptions", "dub"];
const language = (s: Stream) => {
  const found = tag(s, "language");
  return found === "und" ? undefined : found;
};
const rate = (value: string | undefined) => {
  const [a, b] = (value ?? "").split("/");
  return Number(a) / Number(b ?? 1);
};
const bits = (s: Stream) => (/(?:10|12|16)(?:le|be)$/.test(s.pix_fmt ?? "") ? 10 : 8);
const known = (value: unknown) => value !== undefined && value !== "unknown" && value !== "N/A" && value !== "0:1";

/** ffprobe finds every track, chapter and attachment in the new file as it was in the old one. */
function compare(before: Probe, after: Probe, video: VideoSource): void {
  const picture = before.streams[video.videoIndex]!;
  const made = of(after, "video");
  if (made.length !== 1) throw differs("number of videos");
  const [now] = made as [Stream];
  if (now.width !== picture.width || now.height !== picture.height) throw differs("resolution");
  for (const key of ["sample_aspect_ratio", "color_transfer", "color_primaries", "color_space", "color_range"] as const) {
    // RGB becomes YUV, with a matrix of its own
    if (key === "color_space" && picture.color_space === "gbr") continue;
    if (known(picture[key]) && picture[key] !== now[key]) throw differs(key);
  }
  if (bits(now) < bits(picture)) throw differs("bit depth");
  const [was, is] = [rate(picture.avg_frame_rate), rate(now.avg_frame_rate)];
  if (was > 0 && !(Math.abs(is - was) <= was * 0.01)) throw differs("frame rate");

  for (const type of ["video", "audio", "subtitle"]) {
    const old = type === "video" ? [picture] : of(before, type);
    const fresh = of(after, type);
    if (old.length !== fresh.length) throw differs(`number of ${type} tracks`);
    old.forEach((o, i) => {
      const n = fresh[i]!;
      const where = `${type} ${i + 1}`;
      for (const flag of FLAGS) if ((o.disposition?.[flag] ?? 0) !== (n.disposition?.[flag] ?? 0)) throw differs(`${where} ${flag}`);
      if (language(o) !== language(n)) throw differs(`${where} language`);
      if (tag(o, "title") !== tag(n, "title")) throw differs(`${where} title`);
      if (type === "video") return;
      const codec = UNPACKABLE.has(o.codec_name ?? "") ? "flac" : o.codec_name === "mov_text" ? "subrip" : o.codec_name;
      if (n.codec_name !== codec) throw differs(`${where} format`);
      if (o.channels !== n.channels || o.sample_rate !== n.sample_rate) throw differs(`${where} channels`);
    });
  }

  const files = (p: Probe) =>
    p.streams
      .filter((s) => s.codec_type === "attachment" || isCover(s))
      .map((s) => `${isCover(s) ? "cover" : "file"} ${tag(s, "filename") ?? ""}`)
      .sort();
  // A cover of an MP4 has no name of its own
  const [kept, found] = [files(before), files(after)];
  if (kept.length !== found.length || !kept.every((name, i) => name === "cover " || name === found[i])) throw differs("attachments");

  if (before.chapters.length !== after.chapters.length) throw differs("chapters");
  // Times are counted from the start of the file, which in the new one is zero
  const offset = (p: Probe) => Number(p.format.start_time) || 0;
  before.chapters.forEach((o, i) => {
    const n = after.chapters[i]!;
    const moved = Math.abs(Number(o.start_time) - offset(before) - (Number(n.start_time) - offset(after)));
    if (moved > 0.1 || (o.tags?.title ?? "") !== (n.tags?.title ?? "")) throw differs("chapters");
  });

  const [length, length2] = [Number(before.format.duration), Number(after.format.duration)];
  if (!(Math.abs(length - length2) <= Math.max(1, length * 0.002))) throw differs("running time");
}

/** Rounding to the steps of a container, and no more. */
const TIME_SLACK = 0.005;

/** Each picture is shown when it was: the same count at the same average rate can still be another rhythm. */
function compareTimes(old: number[], fresh: number[]): void {
  if (!old.every(Number.isFinite) || !fresh.every(Number.isFinite)) return;
  const sorted = (times: number[]) => times.toSorted((a, b) => a - b);
  const [a, b] = [sorted(old), sorted(fresh)];
  const distinct = (times: number[]) => new Set(times.map((t) => Math.round(t * 1000))).size;
  if (distinct(b) < distinct(a) - Math.max(2, a.length * 0.001)) throw differs("times of the pictures");
  if (a.length !== b.length) return;
  if (a.some((t, i) => Math.abs(t - a[0]! - (b[i]! - b[0]!)) > TIME_SLACK)) throw differs("times of the pictures");
}

/** Every track has all it had: a source ffmpeg could not read in places comes out with less. */
function comparePackets(before: Probe, after: Probe, video: VideoSource, old: Packets, fresh: Packets): void {
  const check = (a: number | undefined, b: number | undefined, spare: number, what: string) => {
    if (Math.abs((a ?? 0) - (b ?? 0)) > spare) throw differs(what);
  };
  const frames = old.counts.get(video.videoIndex) ?? 0;
  check(frames, fresh.counts.get(of(after, "video")[0]!.index), Math.max(2, frames * 0.001), "number of pictures");
  compareTimes(old.times, fresh.times);
  for (const type of ["audio", "subtitle"]) {
    of(before, type).forEach((o, i) => {
      // Written anew in another format, the packets are others
      if (UNPACKABLE.has(o.codec_name ?? "") || o.codec_name === "mov_text") return;
      const n = old.counts.get(o.index) ?? 0;
      check(n, fresh.counts.get(of(after, type)[i]!.index), Math.max(2, n * 0.002), `${type} ${i + 1}`);
    });
  }
}

type Looked = { video: VideoSource; before: Probe; stat: Awaited<ReturnType<typeof fs.lstat>>; to: string };

/** The file as it is now; throws with the reason when it is not to be converted. */
export async function lookToConvert(file: string, choice: Choice, ffprobe: string, signal?: AbortSignal): Promise<Looked> {
  const stat = await fs.lstat(file).catch(() => undefined);
  if (!stat) throw new FileOpError(msg("sample_refused_missing"));
  if (stat.isSymbolicLink()) throw new FileOpError(msg("tracks_refused_symlink"));
  if (!stat.isFile()) throw new FileOpError(msg("fileops_error_notAFile", { path: file }));
  const to = targetOf(file);
  if (Buffer.byteLength(path.basename(backupNameOf(file, Date.now()))) > 255) throw new FileOpError(msg("tracks_refused_longName"));
  if (to !== file && (await exists(to))) throw new FileOpError(msg("fileops_error_targetExistsAt", { path: to }));
  const video = await readVideo(file, { ffprobe });
  if ("refused" in video) throw new FileOpError(video.refused);
  // 4:2:0 has one colour for two by two pixels, and x265 takes no half ones
  if (choice.format === "h265" && (video.width % 2 || video.height % 2)) throw new FileOpError(msg("sample_error_oddSize"));
  const before = await probe(file, ffprobe, signal);
  const pictures = of(before, "video");
  if (pictures.length !== 1) throw new FileOpError(msg("convert_refused_videos"));
  if (video.captions && choice.format === "av1") throw new FileOpError(msg("convert_refused_captions"));
  // ffmpeg would turn the picture, and the new file could not say that it is to be turned
  const rotation = pictures[0]!.side_data_list?.find((d) => d.rotation)?.rotation ?? Number(tag(pictures[0]!, "rotate") ?? 0);
  if (rotation % 360) throw new FileOpError(msg("convert_refused_rotated"));
  // By what it is, not by its name: a WebM is Matroska too
  if (before.format.format_name?.includes("matroska")) {
    try {
      const matroska = await readMatroska(file, { signal, quick: true });
      // ffmpeg knows only the old language field: "pt-BR" would be plain Portuguese, and a corrected language wrong
      const finer = matroska.tracks.some((t) => t.bcp47 && (t.bcp47.includes("-") || mainLanguage(t.bcp47) !== mainLanguage(t.language)));
      if (finer) throw new FileOpError(msg("convert_refused_languages"));
      chaptersOf(matroska);
    } catch (e) {
      // Chapters in an order of their own, or several sets of them: copying them would play something else
      if ((e as Error).message.includes("intro_refused_chapters")) throw new FileOpError(msg("convert_refused_chapters"));
      throw e;
    }
  }
  return { video, before, stat, to };
}

/** The pictures kept as attachments (covers): ffmpeg would make video tracks of them, so they are attached anew. */
async function takeCovers(file: string, before: Probe, options: ConvertOptions, signal: AbortSignal): Promise<string[]> {
  const args: string[] = [];
  const attached = before.streams.filter((s) => s.codec_type === "attachment").length;
  for (const [n, s] of before.streams.filter(isCover).entries()) {
    const out = coverPartOf(file, n);
    await runFfmpeg(
      ["-y", ...inputArgs(file), "-map", `0:${s.index}`, "-c", "copy", "-frames:v", "1", "-f", "image2", "-update", "1", `file:${out}`],
      { ffmpeg: options.tools.ffmpeg, signal },
    );
    const png = s.codec_name === "png";
    args.push(
      "-attach",
      out,
      `-metadata:s:t:${attached + n}`,
      `mimetype=${tag(s, "mimetype") ?? (png ? "image/png" : "image/jpeg")}`,
      `-metadata:s:t:${attached + n}`,
      `filename=${tag(s, "filename") ?? `cover${n ? n + 1 : ""}.${png ? "png" : "jpg"}`}`,
    );
  }
  return args;
}

/** Statistics mkvmerge writes about a track: of the old picture, they would be wrong about the new one. */
const STATISTICS = ["BPS", "NUMBER_OF_BYTES", "NUMBER_OF_FRAMES", "DURATION", "_STATISTICS_TAGS", "_STATISTICS_WRITING_APP"];

function encodingArgs(video: VideoSource, before: Probe, covers: string[], options: ConvertOptions, limit: number, part: string) {
  const picture = before.streams[video.videoIndex]!;
  const stale = Object.keys(picture.tags ?? {}).filter((k) => STATISTICS.some((s) => k === s || k.startsWith(`${s}-`)));
  return [
    "-y",
    ...inputArgs(video.file),
    ...["-map", "0:V:0", "-map", "0:a?", "-map", "0:s?", "-map", "0:t?"],
    ...["-map_metadata", "0", "-map_chapters", "0", "-dn", "-c", "copy"],
    ...encodeArgs(video, options.choice, options.threads),
    ...of(before, "audio").flatMap((s, i) => (UNPACKABLE.has(s.codec_name ?? "") ? [`-c:a:${i}`, "flac"] : [])),
    ...of(before, "subtitle").flatMap((s, i) => (s.codec_name === "mov_text" ? [`-c:s:${i}`, "srt"] : [])),
    ...stale.flatMap((k) => ["-metadata:s:v:0", `${k}=`]),
    ...covers,
    // The flags as they are: no track becomes the default one by this
    ...["-default_mode", "passthrough", "-max_muxing_queue_size", "4096", "-fs", `${limit}`, "-f", "matroska", `file:${part}`],
  ];
}

class NotWorthIt extends Error {}

export async function convertVideo(file: string, options: ConvertOptions): Promise<Converted> {
  const { choice, tools, signal } = options;
  const { video, before, stat, to } = await lookToConvert(file, choice, tools.ffprobe, signal);
  const size = Number(stat.size);
  const room = options.freeSpace ?? freeBytes;
  const dir = path.dirname(file);
  // Never more than would still be worth keeping
  const most = size * WORTH_SHARE;
  const need = Math.min(most, options.expected ? options.expected * 1.5 : most) + SPARE_BYTES;
  const free = await room(dir);
  if (free !== undefined && free < need) throw new FileOpError(msg("tracks_error_noSpace"));

  const part = conversionPartOf(file);
  const noSpace = () => new FileOpError(msg("tracks_error_noSpace"));
  const notSmaller = () => new NotWorthIt();
  let swapping = false;
  try {
    options.onPart?.(part);
    await removeConversionLeftovers(file);
    const stop = new AbortController();
    const aborted = () => stop.abort(signal!.reason);
    signal?.addEventListener("abort", aborted, { once: true });
    if (signal?.aborted) aborted();
    let checking = false;
    const watch = setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        const written = (await fs.stat(part).catch(() => undefined))?.size ?? 0;
        const left = await room(dir);
        // A file only grows: once it is this large it will never be worth it
        if (written > most) stop.abort(notSmaller());
        else if (left !== undefined && left < SPARE_BYTES) stop.abort(noSpace());
      } finally {
        checking = false;
      }
    }, options.pollMs ?? POLL_MS);
    const limit = Math.floor(Math.min(size, free === undefined ? size : free - SPARE_BYTES));
    let seconds = 0;
    try {
      const covers = await takeCovers(file, before, options, stop.signal);
      let since = performance.now();
      const unwatch = options.pause?.watch((held) => {
        if (held) seconds += (performance.now() - since) / 1000;
        else since = performance.now();
      });
      try {
        await runFfmpeg(encodingArgs(video, before, covers, options, limit, part), {
          ffmpeg: tools.ffmpeg,
          signal: stop.signal,
          pause: options.pause,
          stallMs: options.stallMs,
          onTime: (at) => options.onProgress?.(Math.min(0.9, (at / video.duration) * 0.9)),
        });
      } finally {
        unwatch?.();
      }
      seconds += (performance.now() - since) / 1000;
      stop.signal.throwIfAborted();
    } finally {
      clearInterval(watch);
      signal?.removeEventListener("abort", aborted);
      for (let n = 0; n < before.streams.filter(isCover).length; n++) await fs.rm(coverPartOf(file, n), { force: true });
    }

    const written = (await fs.stat(part)).size;
    // ffmpeg stops at the limit and says nothing: the file would be cut off
    if (written >= limit * 0.999) {
      if (limit < size) throw noSpace();
      throw notSmaller();
    }
    if (written > most) throw notSmaller();

    const after = await probe(part, tools.ffprobe, signal);
    compare(before, after, video);
    const padded = before.streams[video.videoIndex]!.codec_name === "mpeg4";
    const old = await countPackets(file, tools.ffprobe, video.videoIndex, signal, padded);
    const fresh = await countPackets(part, tools.ffprobe, of(after, "video")[0]!.index, signal);
    comparePackets(before, after, video, old, fresh);
    await checkHdr(video, part, { ...tools, signal });
    if (video.captions) {
      const made = await readVideo(part, { ffprobe: tools.ffprobe });
      if ("refused" in made || !made.captions) throw differs("closed captions");
    }
    // Every picture decoded once: what only reads well may still not play, and the old file's backup may go. The sound
    // is the old one byte for byte, faults and all: it was counted
    // Times as they are: rounded to a frame rate they would collide, and that is complained about too
    const asTimed = ["-fps_mode:v", "passthrough", "-enc_time_base:v", "demux"];
    await runFfmpeg(["-xerror", ...inputArgs(part), "-map", "0:V", ...asTimed, "-f", "null", "-"], {
      strict: true,
      ffmpeg: tools.ffmpeg,
      signal,
      pause: options.pause,
      stallMs: options.stallMs,
      onTime: (at) => options.onProgress?.(0.9 + Math.min(0.09, (at / video.duration) * 0.09)),
    });
    options.onProgress?.(0.99);

    await flushed(part);
    const exchange = async () => {
      // Played, moved or written meanwhile: then this is not the file that was converted
      const still = await fs.lstat(file).catch(() => undefined);
      if (!still || still.size !== stat.size || still.mtimeMs !== stat.mtimeMs || still.ino !== stat.ino)
        throw new FileOpError(msg("tracks_refused_changed"));
      signal?.throwIfAborted();
      // A NAS may refuse any of these; the file is complete without them
      await fs.chown(part, Number(stat.uid), Number(stat.gid)).catch(() => {});
      await fs.chmod(part, Number(stat.mode) & 0o7777).catch(() => {});
      await fs.utimes(part, stat.atime as Date, stat.mtime as Date).catch(() => {});
      return replaceFile(file, part, {
        to,
        now: options.now,
        expected: still,
        onStep: (step) => {
          swapping = true;
          options.onStep?.(step);
        },
      });
    };
    const record = await (options.swap ?? ((work) => work()))(exchange);
    options.onProgress?.(1);
    return {
      kept: false,
      record: { ...record, action: "convert", removed: { audio: 0, subtitles: 0, size } },
      seconds,
      pixels: (old.counts.get(video.videoIndex) ?? 0) * video.width * video.height,
    };
  } catch (e) {
    // Once the exchange began and the name is empty, the new file may be all there is: `recoverReplace` decides
    if (!swapping || (await exists(file).catch(() => false))) await fs.rm(part, { force: true }).catch(() => {});
    if (e instanceof NotWorthIt) return { kept: true, reason: msg("convert_kept") };
    if ((e as NodeJS.ErrnoException).code === "ENOSPC" || /No space left/i.test((e as Error).message)) throw noSpace();
    throw e;
  }
}
