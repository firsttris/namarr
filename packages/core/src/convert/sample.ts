import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import { msg } from "../i18n.ts";
import { ENCODERS, encodeArgs } from "./args.ts";
import type { Measure } from "./estimate.ts";
import type { Choice } from "./options.ts";
import { ConvertError, runFfmpeg } from "./run.ts";
import type { Scene } from "./scenes.ts";
import { ffprobeJson, inputArgs, readVideo, type VideoSource } from "./video.ts";

/** Converts one scene of a video into a file of its own, and takes still pictures to compare. Writes only there. */

export type Capabilities = { ffmpeg: boolean; h265: boolean; av1: boolean; toneMap: boolean };

export async function capabilities(ffmpeg: string): Promise<Capabilities> {
  const run = (arg: string) =>
    new Promise<string | undefined>((resolve) =>
      execFile(ffmpeg, ["-hide_banner", arg], { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) =>
        resolve(err ? undefined : stdout),
      ),
    );
  const [encoders, filters] = [await run("-encoders"), await run("-filters")];
  const listed = (list: string | undefined, name: string) => Boolean(list && new RegExp(`\\s${name}\\s`).test(list));
  return {
    ffmpeg: encoders !== undefined,
    h265: listed(encoders, ENCODERS.h265),
    av1: listed(encoders, ENCODERS.av1),
    toneMap: listed(filters, "zscale") && listed(filters, "tonemap"),
  };
}

export type ConvertTools = { ffmpeg: string; ffprobe: string; signal?: AbortSignal; stallMs?: number };

/** The source within one scene: the picture to compare with, and what all other tracks take. */
export type SourceScene = { sourceBytes: number; sourceFrames: number; otherBytes: number };

/** Seconds read before a scene. */
const SEEK_SLACK = 10;

type Packets = { packets?: { stream_index?: number; pts_time?: string; dts_time?: string; size?: string }[] };

export async function measureSource(video: VideoSource, scene: Scene, { ffprobe, signal }: ConvertTools): Promise<SourceScene> {
  const from = video.startTime + scene.start;
  const to = from + scene.length;
  // A jump in a transport stream lands only roughly, and packets come in the order of decoding, some of the scene
  // after its end: read well around it and take what lies inside
  const found = await ffprobeJson<Packets>(
    ffprobe,
    ["-read_intervals", `${Math.max(0, from - SEEK_SLACK)}%${to + 2}`, "-show_entries", "packet=stream_index,pts_time,dts_time,size"],
    video.file,
    signal,
  );
  const result = { sourceBytes: 0, sourceFrames: 0, otherBytes: 0 };
  const packets = found.packets ?? [];
  // AVI has no presentation times, or only for some packets: then the picture is taken by decoding times throughout
  const byDecoding = packets.some((p) => p.stream_index === video.videoIndex && p.pts_time === undefined);
  for (const p of packets) {
    const at = Number(p.stream_index === video.videoIndex && byDecoding ? p.dts_time : (p.pts_time ?? p.dts_time));
    if (!(at >= from - 0.0005 && at < to - 0.0005)) continue;
    if (p.stream_index === video.videoIndex) {
      result.sourceBytes += Number(p.size);
      result.sourceFrames++;
    } else result.otherBytes += Number(p.size);
  }
  if (!result.sourceFrames || !result.sourceBytes) throw new ConvertError(msg("sample_error_noPicture"));
  return result;
}

/** Sound that Matroska cannot hold as it is. */
export const UNPACKABLE = new Set(["pcm_bluray", "pcm_dvd", "pcm_s8", "pcm_f32be", "pcm_f64be", "adpcm_ima_qt"]);

export type Encoded = Pick<Measure, "encodedBytes" | "encodedFrames" | "seconds">;

export async function encodeScene(
  video: VideoSource,
  scene: Scene,
  choice: Choice,
  out: string,
  tools: ConvertTools & {
    threads: number;
    /** ffmpeg stops writing there; reaching it is a failure, the scene would be cut. */
    maxBytes: number;
    onTime?: (seconds: number) => void;
  },
): Promise<Encoded> {
  const began = performance.now();
  await runFfmpeg(
    [
      "-y",
      "-ss",
      `${scene.start}`,
      "-t",
      `${scene.length}`,
      ...inputArgs(video.file),
      "-map",
      "0:V:0",
      "-map",
      "0:a?",
      "-sn",
      "-dn",
      "-map_chapters",
      "-1",
      ...encodeArgs(video, choice, tools.threads),
      "-c:a",
      "copy",
      ...video.audio.flatMap((codec, i) => (UNPACKABLE.has(codec) ? [`-c:a:${i}`, "flac"] : [])),
      "-fs",
      `${Math.max(1, Math.floor(tools.maxBytes))}`,
      "-f",
      "matroska",
      `file:${out}`,
    ],
    tools,
  );
  const seconds = (performance.now() - began) / 1000;
  if ((await fs.stat(out)).size >= tools.maxBytes) throw new ConvertError(msg("sample_error_tooLarge"));
  const found = await ffprobeJson<Packets>(tools.ffprobe, ["-select_streams", "V:0", "-show_entries", "packet=size"], out, tools.signal);
  const packets = found.packets ?? [];
  const encodedBytes = packets.reduce((sum, p) => sum + Number(p.size), 0);
  if (!packets.length) throw new ConvertError(msg("sample_error_noPicture"));
  return { encodedBytes, encodedFrames: packets.length, seconds };
}

/** The HDR data must have made it into the new file; otherwise it would look wrong on the television. */
export async function checkHdr(video: VideoSource, sample: string, { ffprobe }: ConvertTools): Promise<void> {
  if (!video.hdr) return;
  const found = await readVideo(sample, { ffprobe });
  if (
    "refused" in found ||
    found.hdr !== video.hdr ||
    (video.mastering && !found.mastering) ||
    (video.contentLight && !found.contentLight)
  ) {
    throw new ConvertError(msg("sample_error_hdrLost"));
  }
}

/**
 * The filters that make a frame into a picture a browser shows, the same for old and new. HDR is mapped to what an
 * ordinary screen shows; without the filters for that it stays as it is and looks flat.
 */
export function pictureFilters(video: VideoSource, toneMap: boolean): string[] {
  const square = Math.abs(video.pixelAspect - 1) > 0.001 ? [`scale=trunc(iw*${video.pixelAspect}/2)*2:ih`, "setsar=1"] : [];
  // What a JPEG is read as
  const toJpeg = (matrix: string, range: string) =>
    `scale=in_color_matrix=${matrix}:out_color_matrix=bt601:in_range=${range}:out_range=pc,format=yuvj444p`;
  if (video.hdr && toneMap) {
    const { primaries = "bt2020", transfer = "smpte2084", matrix = "bt2020nc", range = "tv" } = video.color;
    return [
      ...square,
      `zscale=tin=${transfer}:min=${matrix}:pin=${primaries}:rin=${range}:t=linear:npl=100`,
      "format=gbrpf32le",
      "zscale=p=bt709",
      "tonemap=tonemap=hable:desat=0",
      "zscale=t=bt709:m=bt709:r=tv",
      "format=yuv420p",
      toJpeg("bt709", "tv"),
    ];
  }
  const named = video.color.matrix;
  const matrix = named?.startsWith("bt2020") ? "bt2020" : named === "bt709" || (!named && video.height >= 720) ? "bt709" : "bt601";
  return [...square, toJpeg(matrix, video.color.range ?? "tv")];
}

/** Frame `frame` of a scene. For the source with the same seek as when it was converted: the very same frame. */
export async function takePicture(
  input: { file: string; scene?: Scene },
  frame: number,
  filters: string[],
  out: string,
  tools: ConvertTools,
): Promise<void> {
  await runFfmpeg(
    [
      "-y",
      ...(input.scene ? ["-ss", `${input.scene.start}`, "-t", `${input.scene.length}`] : []),
      ...inputArgs(input.file),
      "-map",
      "0:V:0",
      "-vf",
      [`select=eq(n\\,${frame})`, ...filters].join(","),
      "-frames:v",
      "1",
      "-q:v",
      "1",
      "-f",
      "image2",
      "-update",
      "1",
      `file:${out}`,
    ],
    tools,
  );
  if (!(await fs.stat(out).catch(() => undefined))?.size) throw new ConvertError(msg("sample_error_noPicture"));
}
