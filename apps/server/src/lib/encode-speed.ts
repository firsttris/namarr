import type { MediaInfo } from "@namarr/core";
import type { Choice, ConvertQuality, Format } from "@namarr/core/convert/options";

/** How long converting takes on this machine, from what it has measured (`encode_speeds`). */

export type Speed = {
  format: string;
  quality: string;
  resolution: number;
  pixelsPerSecond: number;
  source: "benchmark" | "sample" | "conversion";
};

/** The heights a speed is kept for: pictures of a class take about as long per pixel. */
const CLASSES = [576, 720, 1080, 2160] as const;
export const resolutionClass = (width: number, height: number): number =>
  // A film in cinema format is lower than its class
  CLASSES.find((c) => height <= c && width <= (c * 16) / 9 + 16) ?? 2160;

/** Against "balanced": how fast the other qualities encode. Used only until the choice itself was measured. */
const QUALITY_SPEED: Record<ConvertQuality, number> = { original: 0.75, balanced: 1, small: 1.2 };

/** Pixels per second for a choice; undefined while nothing was measured for its format. */
export function speedFor(speeds: Speed[], { format, quality }: Choice, resolution: number): number | undefined {
  const own = speeds.filter((s) => s.format === (format satisfies Format));
  const nearest = (list: Speed[]) =>
    // Real work before the benchmark, then the closest resolution
    list.sort(
      (a, b) =>
        Number(a.source === "benchmark") - Number(b.source === "benchmark") ||
        Math.abs(a.resolution - resolution) - Math.abs(b.resolution - resolution),
    )[0];
  const exact = nearest(own.filter((s) => s.quality === quality));
  const balanced = nearest(own.filter((s) => s.quality === "balanced"));
  if (exact && !(exact.source === "benchmark" && balanced && balanced.source !== "benchmark")) return exact.pixelsPerSecond;
  const other = balanced ?? nearest(own);
  if (!other) return undefined;
  return (other.pixelsPerSecond * QUALITY_SPEED[quality]) / QUALITY_SPEED[other.quality as ConvertQuality];
}

const SIZES: Record<string, [number, number]> = {
  "2160p": [3840, 2160],
  "1080p": [1920, 1080],
  "720p": [1280, 720],
  "576p": [1024, 576],
  "480p": [854, 480],
};
/** Where the file does not say. */
const FRAME_RATE = 24;

export const sizeOfPicture = (media: MediaInfo): [number, number] | undefined =>
  media.width && media.height ? [media.width, media.height] : SIZES[media.resolution ?? ""];

/** About the seconds converting takes; undefined while the speed is not known. */
export function convertSeconds(media: MediaInfo | null, choice: Choice, speeds: Speed[]): number | undefined {
  const size = media && sizeOfPicture(media);
  if (!media?.duration || !size) return undefined;
  const speed = speedFor(speeds, choice, resolutionClass(...size));
  return speed ? Math.round((media.duration * (media.frameRate || FRAME_RATE) * size[0] * size[1]) / speed) : undefined;
}
