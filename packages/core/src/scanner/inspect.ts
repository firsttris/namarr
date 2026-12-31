import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { MEDIA_VERSION } from "../types.ts";
import { type AudioTrack, type ProbeInfo, parseFfprobe, type SubtitleTrack } from "./index.ts";
import { trackLanguage } from "./subtitles.ts";

/** Why a video cannot be played, or not to its end. */
export type MediaProblem = "unreadable" | "truncated";

/** What the library keeps about a video file; `size` and `mtime` tell whether it still is the same one. */
export type MediaInfo = {
  size: number;
  mtime: number;
  /** Unset: read before there was one. */
  version?: number;
  problem?: MediaProblem;
  resolution?: string;
  videoCodec?: string;
  hdr?: string;
  width?: number;
  height?: number;
  bitDepth?: number;
  frameRate?: number;
  videoBitRate?: number;
  interlaced?: boolean;
  pixelAspect?: number;
  dvProfile?: number;
  captions?: boolean;
  chapters?: number;
  segmentChapters?: ProbeInfo["segmentChapters"];
  fonts?: number;
  otherBytes?: number;
  otherUnsized?: boolean;
  /** Set where it was looked for, which is only done to compare two files. */
  hdr10plus?: boolean;
  /** Languages as `de`, `en`; unset: the track does not say. */
  audio: AudioTrack[];
  subtitles: SubtitleTrack[];
  /** Seconds. */
  duration?: number;
};

/** `undefined`: nobody could tell (no ffprobe, drive gone, timeout), which is no verdict on the file. */
export type ProbeVerdict = { info: ProbeInfo } | { unreadable: true } | undefined;

/** ffprobe, telling a file it cannot read from a run that did not work out. */
export function probeVerdict(file: string, ffprobe = "ffprobe"): Promise<ProbeVerdict> {
  return new Promise((resolve) => {
    execFile(
      ffprobe,
      ["-v", "quiet", "-print_format", "json", "-show_streams", "-show_format", "-show_chapters", "-i", file],
      { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        // A number is ffprobe's own exit code; a missing program has a text there, a timeout a signal
        if (err) return resolve(typeof err.code === "number" && !err.killed ? { unreadable: true } : undefined);
        try {
          resolve({ info: parseFfprobe(JSON.parse(stdout)) });
        } catch {
          resolve(undefined);
        }
      },
    );
  });
}

/** More tracks than any real video has; the result is kept in the database. */
const MAX_TRACKS = 100;

/**
 * Reads what a video holds. Undefined when that says nothing about the file: it is gone, its drive does not answer, it
 * is still being written, or there is no ffprobe.
 */
export async function inspectVideo(
  file: string,
  probe: (file: string) => Promise<ProbeVerdict> = probeVerdict,
): Promise<MediaInfo | undefined> {
  try {
    const before = await fs.stat(file);
    const found = await probe(file);
    if (!found) return undefined;
    const cut = await isTruncated(file, before.size);
    // Read to its end only now: a drive that went away meanwhile throws here, and the file is not to blame
    const after = await fs.stat(file);
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) return undefined;
    const base = { size: after.size, mtime: Math.round(after.mtimeMs), version: MEDIA_VERSION };
    // Sound or subtitles alone are no video, though ffprobe reads them
    if ("unreadable" in found || !(found.info.videoCodec || found.info.resolution))
      return { ...base, problem: cut ? "truncated" : "unreadable", audio: [], subtitles: [] };
    const { info } = found;
    return {
      ...base,
      ...(cut ? { problem: "truncated" as const } : {}),
      resolution: info.resolution,
      videoCodec: info.videoCodec,
      hdr: info.hdr,
      width: info.width,
      height: info.height,
      bitDepth: info.bitDepth,
      frameRate: info.frameRate,
      videoBitRate: info.videoBitRate,
      interlaced: info.interlaced,
      pixelAspect: info.pixelAspect,
      dvProfile: info.dvProfile,
      captions: info.captions,
      chapters: info.chapters,
      segmentChapters: info.segmentChapters,
      fonts: info.fonts,
      otherBytes: info.otherBytes,
      otherUnsized: info.otherUnsized,
      audio: info.audio.slice(0, MAX_TRACKS).map((a) => ({ ...a, language: trackLanguage(a.language) })),
      subtitles: (info.subtitles ?? []).slice(0, MAX_TRACKS).map((s) => ({ ...s, language: trackLanguage(s.language) })),
      duration: Number.isFinite(info.duration) ? info.duration : undefined,
    };
  } catch {
    return undefined;
  }
}

/**
 * Whether the file ends before its container does: a download or a copy that stopped. The container says at its start
 * how long it is, so this reads only a few bytes; ffprobe does not notice, it takes the running time from there too.
 * False also where the container does not say.
 */
export async function isTruncated(file: string, size: number): Promise<boolean> {
  const handle = await fs.open(file, "r");
  try {
    const read = async (at: number, length: number) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, at);
      return buffer.subarray(0, bytesRead);
    };
    const head = await read(0, 64);
    if (head.length >= 4 && head.readUInt32BE(0) === EBML) return await matroskaCut(read, size);
    if (head.length >= 12 && head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 11) === "AVI") {
      return head.readUInt32LE(4) + 8 > size;
    }
    if (head.length >= 8 && BOX_FIRST.test(head.toString("latin1", 4, 8)) && MP4.test(path.extname(file))) return await mp4Cut(read, size);
    return false;
  } finally {
    await handle.close();
  }
}

type Read = (at: number, length: number) => Promise<Buffer>;

const EBML = 0x1a45dfa3;
const SEGMENT = 0x18538067;

/** An EBML size: the leading zeros of the first byte say how many bytes it takes. All ones: unknown (a live recording). */
export function vint(b: Buffer, at: number): { value: number; length: number; unknown: boolean } | undefined {
  const first = b[at];
  if (!first) return undefined;
  const length = Math.clz32(first) - 23;
  if (at + length > b.length) return undefined;
  let value = first & (0xff >> length);
  let unknown = value === 0xff >> length;
  for (let i = 1; i < length; i++) {
    value = value * 256 + b[at + i]!;
    unknown &&= b[at + i] === 0xff;
  }
  return { value, length, unknown };
}

/** Matroska and WebM: the EBML header, then one segment with everything else (RFC 8794, RFC 9559). */
async function matroskaCut(read: Read, size: number): Promise<boolean> {
  const header = vint(await read(4, 8), 0);
  if (!header || header.unknown) return false;
  const at = 4 + header.length + header.value;
  const segment = await read(at, 12);
  if (segment.length < 4 || segment.readUInt32BE(0) !== SEGMENT) return false;
  const length = vint(segment, 4);
  return Boolean(length && !length.unknown && at + 4 + length.length + length.value > size);
}

const MP4 = /^\.(?:mp4|m4v|mov)$/i;
const BOX_FIRST = /^(?:ftyp|moov|mdat|free|skip|wide)$/;
const BOX = /^[\x20-\x7e\xa9]{4}$/;

/** MP4 and MOV: boxes one after another, each with its length in front (ISO/IEC 14496-12). */
async function mp4Cut(read: Read, size: number): Promise<boolean> {
  let at = 0;
  // Recordings in fragments have thousands of boxes; the first ones do then
  for (let i = 0; i < 200 && at + 8 <= size; i++) {
    const box = await read(at, 16);
    if (box.length < 8 || !BOX.test(box.toString("latin1", 4, 8))) return false;
    let length = box.readUInt32BE(0);
    // Up to the end of the file, whatever that is
    if (length === 0) return false;
    if (length === 1) {
      if (box.length < 16) return true;
      length = Number(box.readBigUInt64BE(8));
    }
    if (length < 8) return false;
    at += length;
    if (at > size) return true;
  }
  return false;
}
