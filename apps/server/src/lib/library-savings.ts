import type { MediaInfo } from "@namarr/core";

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
/** Scarcely smaller as H.265 (XviD also stands for DivX 4 and later), or newer than it. */
const SKIPPED = new Set(["AV1", "VVC", "XviD", "MSMPEG4V3"]);
/** No video has more, not even from a 4K disc: the running time of such a file is wrong. */
const MAX_MBIT = 200;

/** Bit/s the estimate keeps for these sound tracks. */
export const soundRate = (tracks: MediaInfo["audio"]) =>
  tracks.reduce((sum, a) => sum + (isLossless(a) ? LOSSLESS_MBIT : TRACK_MBIT), 0) * 1e6;

/** What a file would take as H.265; undefined where converting it is not to be suggested. */
export function estimatedSize(file: { size: number; path: string; media: MediaInfo | null }): number | undefined {
  const { media } = file;
  if (!media?.duration || media.problem || !media.videoCodec || SKIPPED.has(media.videoCodec)) return undefined;
  if ((file.size * 8) / media.duration > MAX_MBIT * 1e6) return undefined;
  // Their extra picture data would get lost. ffprobe reads HDR10+ as HDR10, only the name tells them apart
  if (media.hdr === "DV" || /hdr10(?:\+|plus)/i.test(file.path)) return undefined;
  const video = VIDEO_MBIT[media.resolution ?? ""];
  if (!video) return undefined;
  const estimate = Math.round(((video * 1e6 + soundRate(media.audio)) * media.duration) / 8);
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
