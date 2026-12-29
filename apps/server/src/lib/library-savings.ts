import type { MediaInfo } from "@namarr/core";
import type { Choice, ConvertQuality, Format } from "@namarr/core/convert/options";

/**
 * Video bit rate, in Mbit/s, that H.265 needs for a "balanced" picture; anything far above it is worth converting.
 * With sound, 90 minutes of 4K come to about 12 GB, of 1080p to about 4.5 GB.
 */
const VIDEO_MBIT: Record<string, number> = {
  "2160p": 17,
  "1080p": 6,
  "720p": 3,
  "576p": 1.8,
  "480p": 1.5,
};

/** Sound stays as it is, so it is added to the estimate: per track, lossless ones are several times as large. */
const TRACK_MBIT = 0.5;
const LOSSLESS_MBIT = 3.5;
const isLossless = (a: MediaInfo["audio"][number]) => /^(?:truehd|flac|pcm_)/.test(a.codec) || Boolean(a.profile?.includes("HD MA"));

/** Converting always costs some quality: not for less than this share of a file, nor for less than this many bytes. */
const MIN_SHARE = 0.3;
const MIN_BYTES = 500 * 1024 ** 2;
/** Scarcely smaller as H.265 (XviD also stands for DivX 4 and later), or as new as it or newer. */
const SKIPPED = new Set(["AV1", "VVC", "XviD", "MSMPEG4V3"]);
/** No video has more, not even from a 4K disc: the running time of such a file is wrong. */
const MAX_MBIT = 200;

/** Bit/s the estimate keeps for these sound tracks. */
export const soundRate = (tracks: MediaInfo["audio"]) =>
  tracks.reduce((sum, a) => sum + (isLossless(a) ? LOSSLESS_MBIT : TRACK_MBIT), 0) * 1e6;

/**
 * What a choice takes next to H.265 "balanced", from the encoder settings of `convert/args.ts`. Measured on two short
 * clips (1280×720 and 640×272) and checked against the rule of FFmpeg's encoding guide that six steps of CRF halve or
 * double the size (https://trac.ffmpeg.org/wiki/Encode/H.264).
 */
const CHOICE_FACTOR: Record<Format, Record<ConvertQuality, number>> = {
  h265: { original: 1.65, balanced: 1, small: 0.55 },
  av1: { original: 1.35, balanced: 0.85, small: 0.55 },
};

/**
 * How many times the bit rate of "balanced" H.265 a codec needs for the same picture: H.264 about 60 % more, AV1 as
 * much less as the AV1 setting above takes. What is not here is not judged.
 */
const CODEC_NEED: Record<string, number> = { "H.264": 1.6, "H.265": 1, VP9: 1.1, AV1: CHOICE_FACTOR.av1.balanced };

export const codecNeed = (codec: string | undefined): number | undefined => CODEC_NEED[codec ?? ""];

/** Video bit rate, in bit/s, a usual picture of this resolution and codec has. Undefined where nothing can be said. */
export function usualVideoRate(resolution: string | undefined, codec: string | undefined): number | undefined {
  const video = VIDEO_MBIT[resolution ?? ""];
  const need = CODEC_NEED[codec ?? ""];
  return video && need ? video * need * 1e6 : undefined;
}

type Sized = { size: number; path: string; media: MediaInfo | null };

/** What says that a file is not to be estimated or converted at all, from what the library knows of it. */
export function convertRefusal({
  path,
  media,
}: Pick<Sized, "path" | "media">): "unread" | "damaged" | "dolbyVision" | "hdr10plus" | "duration" | undefined {
  if (!media) return "unread";
  if (media.problem) return "damaged";
  // Their extra picture data would get lost. ffprobe reads HDR10+ as HDR10, only the name tells them apart
  if (media.hdr === "DV") return "dolbyVision";
  if (/hdr10(?:\+|plus)/i.test(path)) return "hdr10plus";
  if (!media.duration) return "duration";
  return undefined;
}

/**
 * About what a file would take after converting it, never more than it takes now; undefined where that cannot be
 * told. Whatever shows a size after converting takes it from here, so that the same file has the same number everywhere.
 */
export function convertedSize(file: Sized, { format, quality }: Choice): number | undefined {
  const { media } = file;
  if (convertRefusal(file) || !media?.duration) return undefined;
  if ((file.size * 8) / media.duration > MAX_MBIT * 1e6) return undefined;
  const video = VIDEO_MBIT[media.resolution ?? ""];
  if (!video) return undefined;
  const picture = video * 1e6 * CHOICE_FACTOR[format][quality];
  return Math.min(file.size, Math.round(((picture + soundRate(media.audio)) * media.duration) / 8));
}

/** Why a file gets no estimate, whatever its size and the format converted to. */
export const LEFT_OUT = ["dv", "hdr10plus", "unread", "damaged", "unknown", "format"] as const;
export type LeftOut = (typeof LEFT_OUT)[number];

export function leftOut(file: Sized): LeftOut | undefined {
  const refusal = convertRefusal(file);
  if (refusal) return refusal === "dolbyVision" ? "dv" : refusal === "duration" ? "unknown" : refusal;
  const codec = file.media!.videoCodec;
  if (codec && SKIPPED.has(codec)) return "format";
  return codec && convertedSize(file, { format: "h265", quality: "balanced" }) !== undefined ? undefined : "unknown";
}

/** What a file would take as `format`; undefined where converting it is not to be suggested. */
export function estimatedSize(file: Sized, format: Format = "h265"): number | undefined {
  if (leftOut(file)) return undefined;
  const estimate = convertedSize(file, { format, quality: "balanced" })!;
  const saved = file.size - estimate;
  return saved >= MIN_BYTES && saved >= file.size * MIN_SHARE ? estimate : undefined;
}

/** ffprobe's own names, where the scanner has none. */
const NAMES: Record<string, string> = {
  MPEG1VIDEO: "MPEG-1",
  MPEG2VIDEO: "MPEG-2",
  VC1: "VC-1",
  WMV3: "WMV",
  MSMPEG4V3: "DivX",
};
export const formatName = (codec: string) => NAMES[codec] ?? codec;
