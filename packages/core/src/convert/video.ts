import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import { msg } from "../i18n.ts";
import { isTruncated } from "../scanner/inspect.ts";
import { pickScenes } from "./scenes.ts";

/** What a video has to say before it is converted, and why some are left alone. */

export type MasteringDisplay = {
  red: [number, number];
  green: [number, number];
  blue: [number, number];
  white: [number, number];
  maxLuminance: number;
  minLuminance: number;
};

export type VideoSource = {
  file: string;
  /** Seconds. */
  duration: number;
  /** The time of the first packet: a transport stream does not begin at zero. */
  startTime: number;
  width: number;
  height: number;
  /** Width of a pixel to its height: DVDs are stored narrower than they are shown. */
  pixelAspect: number;
  tenBit: boolean;
  /** More colour resolution than 4:2:0, which is what comes out. */
  reducedColor: boolean;
  hdr?: "HDR10" | "HLG";
  /** Closed captions inside the picture (CEA-608/708), often the only subtitles of a broadcast or a DVD. */
  captions?: boolean;
  mastering?: MasteringDisplay;
  contentLight?: { maxContent: number; maxAverage: number };
  color: { primaries?: string; transfer?: string; matrix?: string; range?: string };
  /** The index of the picture among all streams, and the codecs of the sound tracks in their order. */
  videoIndex: number;
  audio: string[];
};

/** `retry`: a call failed, which says nothing about the file for good. */
export type Refused = { refused: string; retry?: boolean };

type SideData = Record<string, unknown> & { side_data_type?: string };
type ProbeStream = {
  index?: number;
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  field_order?: string;
  sample_aspect_ratio?: string;
  color_primaries?: string;
  color_transfer?: string;
  color_space?: string;
  color_range?: string;
  disposition?: { attached_pic?: number };
  side_data_list?: SideData[];
};

export type ProbeJson = {
  format?: { duration?: string; start_time?: string; format_name?: string };
  streams?: ProbeStream[];
  /** Frames from the start and from every scene: HDR data and interlacing often show only there. */
  frames?: { interlaced_frame?: number; side_data_list?: SideData[] }[];
};

const HDR10_PLUS = /hdr10(?:\+|plus)/i;
const INTERLACED = new Set(["tt", "bb", "tb", "bt"]);

const rational = (value: unknown): number => {
  const [a, b] = String(value).split("/");
  return Number(a) / (b === undefined ? 1 : Number(b));
};

/** A name ffmpeg takes back as a setting; "unknown" and "reserved" are none. */
const named = (value: string | undefined) =>
  value && /^[a-z0-9-]+$/.test(value) && !/^(unknown|reserved)/.test(value) ? value : undefined;

function mastering(data: SideData | undefined): MasteringDisplay | undefined {
  if (!data) return undefined;
  const point = (name: string): [number, number] => [rational(data[`${name}_x`]), rational(data[`${name}_y`])];
  const found = {
    red: point("red"),
    green: point("green"),
    blue: point("blue"),
    white: point("white_point"),
    maxLuminance: rational(data.max_luminance),
    minLuminance: rational(data.min_luminance),
  };
  return Object.values(found).flat().every(Number.isFinite) ? found : undefined;
}

export function videoFrom(json: ProbeJson, file: string): VideoSource | Refused {
  const streams = json.streams ?? [];
  const video = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  if (!video) return { refused: msg("sample_refused_noVideo") };
  const duration = Number(json.format?.duration);
  if (!(duration > 0)) return { refused: msg("sample_refused_duration") };
  if (!video.width || !video.height) return { refused: msg("sample_refused_resolution") };
  const side = [...(video.side_data_list ?? []), ...(json.frames ?? []).flatMap((f) => f.side_data_list ?? [])];
  const has = (pattern: RegExp) => side.some((d) => pattern.test(d.side_data_type ?? ""));
  if (has(/dovi|dolby vision/i)) return { refused: msg("sample_refused_dolbyVision") };
  if (has(/2094-40|hdr10\+/i) || HDR10_PLUS.test(file)) return { refused: msg("sample_refused_hdr10plus") };
  if (INTERLACED.has(video.field_order ?? "") || json.frames?.some((f) => f.interlaced_frame)) {
    return { refused: msg("sample_refused_interlaced") };
  }
  const light = side.find((d) => d.side_data_type === "Content light level metadata");
  const aspect = rational((video.sample_aspect_ratio ?? "1:1").replace(":", "/"));
  return {
    file,
    duration,
    startTime: Number(json.format?.start_time) || 0,
    width: video.width,
    height: video.height,
    pixelAspect: aspect > 0 && Number.isFinite(aspect) ? aspect : 1,
    tenBit: /(?:10|12|16)(?:le|be)$/.test(video.pix_fmt ?? ""),
    reducedColor: /422|444|440|rgb|bgr|gbr/.test(video.pix_fmt ?? ""),
    ...(has(/a53|closed captions/i) ? { captions: true } : {}),
    hdr: video.color_transfer === "smpte2084" ? "HDR10" : video.color_transfer === "arib-std-b67" ? "HLG" : undefined,
    mastering: mastering(side.find((d) => d.side_data_type === "Mastering display metadata")),
    contentLight: light ? { maxContent: Number(light.max_content) || 0, maxAverage: Number(light.max_average) || 0 } : undefined,
    color: {
      primaries: named(video.color_primaries),
      transfer: named(video.color_transfer),
      matrix: named(video.color_space),
      range: named(video.color_range),
    },
    videoIndex: video.index ?? 0,
    audio: streams.filter((s) => s.codec_type === "audio").map((s) => s.codec_name ?? ""),
  };
}

/** `file:` and the whitelist: a path or a playlist in disguise is read as nothing but a file. */
export const inputArgs = (file: string) => ["-protocol_whitelist", "file", "-i", `file:${file}`];

export function ffprobeJson<T>(ffprobe: string, args: string[], file: string, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    execFile(
      ffprobe,
      ["-v", "error", "-of", "json", ...args, ...inputArgs(file)],
      { timeout: 5 * 60_000, maxBuffer: 64 * 1024 * 1024, signal },
      (err, stdout) => {
        if (err) return reject(err);
        try {
          resolve(JSON.parse(stdout) as T);
        } catch (e) {
          reject(e);
        }
      },
    );
  });
}

/** Reads the file, and nothing but reads it. */
export async function readVideo(file: string, { ffprobe }: { ffprobe: string }): Promise<VideoSource | Refused> {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) return { refused: msg("sample_refused_missing"), retry: true };
    if (await isTruncated(file, stat.size)) return { refused: msg("sample_refused_damaged") };
  } catch {
    return { refused: msg("sample_refused_missing"), retry: true };
  }
  try {
    const all = await ffprobeJson<ProbeJson>(ffprobe, ["-show_streams", "-show_format"], file);
    // A broadcast can begin with full frames (a logo, the opening) and go on in half ones: look at every scene too
    const duration = Number(all.format?.duration);
    const from = Number(all.format?.start_time) || 0;
    // A quarter of a second of each is enough: in most containers a jump lands on a whole picture. In a transport
    // stream it lands anywhere, and nothing is decoded before the next one; broadcasts in half frames are those, up
    // to 1080 lines. A time, not a number of packets, and one thread: otherwise the decoder holds them all back
    const height = all.streams?.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic)?.height ?? 0;
    const look = /^mpeg(ts)?$/.test(all.format?.format_name ?? "") && height <= 1088 ? 1 : 0.25;
    const places = duration > 0 ? pickScenes(duration).map((s) => `${from + s.start}%+${look}`) : [];
    const seen = await ffprobeJson<ProbeJson>(
      ffprobe,
      ["-threads", "1", "-select_streams", "V:0", "-read_intervals", ["%+#5", ...places].join(","), "-show_frames"],
      file,
    );
    return videoFrom({ ...all, frames: seen.frames }, file);
  } catch (e) {
    // A missing program has a text as its code, a file ffprobe cannot read a number
    const code = (e as { code?: unknown }).code;
    return { refused: msg(code === "ENOENT" ? "tracks_error_noFfprobe" : "sample_refused_damaged"), retry: true };
  }
}
