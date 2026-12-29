import type { Choice, ConvertQuality, Format } from "./options.ts";
import type { MasteringDisplay, VideoSource } from "./video.ts";

/**
 * The encoder settings for a choice, the same for the sample and for converting the whole file: what was seen in the
 * sample is what comes out. Constant quality (CRF), so a calm picture gets smaller by itself than a grainy one.
 */
const CRF: Record<Format, Record<ConvertQuality, number>> = {
  h265: { original: 19, balanced: 23, small: 28 },
  av1: { original: 24, balanced: 32, small: 40 },
};
/** Encoder presets: the middle ground of speed and size. */
const PRESET: Record<Format, string> = { h265: "medium", av1: "6" };
export const ENCODERS: Record<Format, string> = { h265: "libx265", av1: "libsvtav1" };

/** ffprobe's names that ffmpeg before 7 does not take back as they are. */
const TRANSFER_OPTION: Record<string, string> = { bt470bg: "gamma28", bt470m: "gamma22" };

/** x265 takes chromaticity in steps of 0.00002 and light in steps of 0.0001 cd/m². */
function x265Display({ red, green, blue, white, maxLuminance, minLuminance }: MasteringDisplay): string {
  const point = ([x, y]: [number, number]) => `(${Math.round(x * 50_000)},${Math.round(y * 50_000)})`;
  const light = `L(${Math.round(maxLuminance * 10_000)},${Math.round(minLuminance * 10_000)})`;
  return `G${point(green)}B${point(blue)}R${point(red)}WP${point(white)}${light}`;
}

/** SVT-AV1 takes both as plain numbers. */
function svtDisplay({ red, green, blue, white, maxLuminance, minLuminance }: MasteringDisplay): string {
  const n = (value: number) => Number(value.toFixed(5));
  const point = ([x, y]: [number, number]) => `(${n(x)},${n(y)})`;
  return `G${point(green)}B${point(blue)}R${point(red)}WP${point(white)}L(${n(maxLuminance)},${n(minLuminance)})`;
}

/** What goes after the inputs and maps, for the picture only. `threads`: how many the encoder may use. */
export function encodeArgs(video: VideoSource, { format, quality }: Choice, threads: number): string[] {
  const { color, mastering, contentLight } = video;
  const hdr10 = video.hdr === "HDR10";
  const pixels = video.tenBit ? "yuv420p10le" : "yuv420p";
  const params =
    format === "h265"
      ? [
          "log-level=error",
          `pools=${threads}`,
          ...(hdr10 ? ["hdr10=1", "hdr10-opt=1", "repeat-headers=1"] : []),
          ...(hdr10 && mastering ? [`master-display=${x265Display(mastering)}`] : []),
          ...(hdr10 && contentLight ? [`max-cll=${contentLight.maxContent},${contentLight.maxAverage}`] : []),
        ]
      : [
          // Up to 6: newer versions read it as a level of parallelism, older ones as a number of processors
          `lp=${Math.min(6, threads)}`,
          ...(hdr10 ? ["enable-hdr=1"] : []),
          ...(hdr10 && mastering ? [`mastering-display=${svtDisplay(mastering)}`] : []),
          ...(hdr10 && contentLight ? [`content-light=${contentLight.maxContent},${contentLight.maxAverage}`] : []),
        ];
  return [
    "-c:v",
    ENCODERS[format],
    "-preset",
    PRESET[format],
    "-crf",
    `${CRF[format][quality]}`,
    "-pix_fmt",
    pixels,
    // Older versions of ffmpeg squeeze a full value range into the limited one on the way, and still call it full
    ...(color.range === "pc" ? ["-vf", `scale=in_range=pc:out_range=pc,format=${pixels}`] : []),
    // Every frame stays, none twice: the pictures compared are the same ones
    "-fps_mode:v",
    "passthrough",
    // And keeps its time: otherwise times are rounded to the steps of one frame rate, which a variable one has not
    "-enc_time_base:v",
    "demux",
    // Off unless asked for: the captions would be gone without a word
    ...(video.captions && format === "h265" ? ["-a53cc", "1"] : []),
    ...(color.primaries ? ["-color_primaries", color.primaries] : []),
    ...(color.transfer ? ["-color_trc", TRANSFER_OPTION[color.transfer] ?? color.transfer] : []),
    // RGB (`gbr`) becomes YUV: the matrix of the source would be wrong for it
    ...(color.matrix && color.matrix !== "gbr" ? ["-colorspace", color.matrix] : []),
    ...(color.range ? ["-color_range", color.range] : []),
    format === "h265" ? "-x265-params" : "-svtav1-params",
    params.join(":"),
    // Apple devices take HEVC in MP4 only under this tag; in Matroska it does no harm
    ...(format === "h265" ? ["-tag:v", "hvc1"] : []),
  ];
}
