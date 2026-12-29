import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";
import { FFMPEG, FFPROBE, hasFfmpeg } from "./tracks-helpers.ts";

export { FFMPEG, FFPROBE };

/** Converting needs both encoders; without them the tests that encode are skipped. */
export const canEncode =
  hasFfmpeg && execFileSync(FFMPEG, ["-hide_banner", "-encoders"], { stdio: ["ignore", "pipe", "ignore"] }).includes("libx265");

export const run = async (args: string[]) => void (await promisify(execFile)(FFMPEG, ["-v", "error", "-y", ...args]));

const META = `;FFMETADATA1
[CHAPTER]
TIMEBASE=1/1000
START=0
END=1000
title=Eins
[CHAPTER]
TIMEBASE=1/1000
START=1000
END=2000
title=Zwei
`;

/**
 * Two seconds of a video that shrinks well (its picture is stored without loss): German sound as the default, an
 * English commentary, forced German subtitles and chapters; MKV also carries a font and a cover.
 */
export async function makeLarge(file: string, { extras = true, picture = ["-c:v", "libx264", "-qp", "0"] } = {}): Promise<string> {
  const dir = await fs.mkdtemp(path.join(path.dirname(path.dirname(file)), "make-"));
  const at = (name: string) => path.join(dir, name);
  const mp4 = /\.(mp4|m4v)$/i.test(file);
  await fs.writeFile(at("subs.srt"), "1\n00:00:00,000 --> 00:00:01,000\nHallo\n");
  await fs.writeFile(at("meta.txt"), META);
  await fs.writeFile(at("font.ttf"), "not really a font");
  await run(["-f", "lavfi", "-i", "color=c=red:s=16x16", "-frames:v", "1", at("cover.jpg")]);
  const attach = extras && !mp4;
  await run([
    ...["-f", "lavfi", "-i", "testsrc2=d=2:s=320x180:r=25", "-f", "lavfi", "-i", "sine=f=300:d=2", "-f", "lavfi", "-i", "sine=f=400:d=2"],
    ...["-i", at("subs.srt"), "-i", at("meta.txt")],
    ...["-map", "0", "-map", "1", "-map", "2", "-map", "3", "-map_metadata", "4", "-map_chapters", "4"],
    ...picture,
    ...["-pix_fmt", "yuv420p", "-c:a", "aac", "-c:s", mp4 ? "mov_text" : "srt"],
    ...["-metadata:s:a:0", "language=ger", "-metadata:s:a:0", "title=Kinoton", "-metadata:s:a:1", "language=eng"],
    ...["-metadata:s:s:0", "language=ger", "-disposition:a:0", "default", "-disposition:a:1", "comment"],
    ...["-disposition:s:0", "forced"],
    ...(attach
      ? ["-attach", at("font.ttf"), "-metadata:s:t:0", "mimetype=font/ttf"].concat([
          ...["-attach", at("cover.jpg"), "-metadata:s:t:1", "mimetype=image/jpeg"],
        ])
      : []),
    ...(mp4 ? [] : ["-default_mode", "passthrough"]),
    at(`made${path.extname(file)}`),
  ]);
  await fs.rename(at(`made${path.extname(file)}`), file);
  await fs.rm(dir, { recursive: true });
  return file;
}

export type Track = {
  codec_type: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  disposition: Record<string, number>;
  tags?: Record<string, string>;
};

export async function probeFile(file: string) {
  const { stdout } = await promisify(execFile)(FFPROBE, [
    ...["-v", "error", "-of", "json", "-show_streams", "-show_chapters", "-show_format"],
    file,
  ]);
  const found = JSON.parse(stdout) as { streams: Track[]; chapters: { tags?: { title?: string } }[] };
  return found;
}

/** What matters about each track, comparable before and after. */
export const tracksOf = async (file: string) =>
  (await probeFile(file)).streams.map((s) => {
    const flags = ["default", "forced", "comment", "attached_pic"].filter((f) => s.disposition[f]).join("+");
    const tags = s.tags ?? {};
    return [s.codec_type, s.codec_name, tags.language ?? "", tags.title ?? "", tags.filename ?? "", flags].join("|");
  });

/**
 * A stand-in that runs the real ffmpeg and then does harm, as the file `mode` next to it says. Encoding runs are
 * the ones that write Matroska.
 */
export async function makeFfmpeg(dir: string): Promise<{ ffmpeg: string; mode: (mode: string) => Promise<void> }> {
  const ffmpeg = path.join(dir, "ffmpeg.sh");
  await fs.writeFile(
    ffmpeg,
    `#!/bin/sh
mode="$(cat '${dir}/mode' 2>/dev/null)"
case "$*" in *"-f matroska"*) ;; *) exec ${FFMPEG} "$@" ;; esac
for last; do :; done
out="\${last#file:}"
case "$mode" in
  fail) echo "Conversion failed!" >&2; echo half > "$out"; exit 1 ;;
  killed) echo half > "$out"; kill -9 $$ ;;
  hang) echo half > "$out"; echo $$ > '${dir}/pid'; exec sleep 30 ;;
  grow) head -c 4000000 /dev/zero > "$out"; exec sleep 30 ;;
esac
input=""
prev=""
for a; do [ "$prev" = "-i" ] && [ -z "$input" ] && input="\${a#file:}"; prev="$a"; done
case "$mode" in
  nosubs)
    n=$#
    while [ $n -gt 0 ]; do a="$1"; shift; [ "$a" = "-default_mode" ] && set -- "$@" -sn; set -- "$@" "$a"; n=$((n-1)); done
    exec ${FFMPEG} "$@" ;;
  short) ${FFMPEG} "$@" || exit 1; head -c $(($(stat -c %s "$out") / 2)) "$out" > "$out.cut"; mv "$out.cut" "$out"; exit 0 ;;
  change) ${FFMPEG} "$@" || exit 1; echo more >> "$input"; exit 0 ;;
  taken) ${FFMPEG} "$@" || exit 1; echo another > "\${input%.*}.mkv"; exit 0 ;;
  *) exec ${FFMPEG} "$@" ;;
esac
`,
    { mode: 0o755 },
  );
  const mode = (value: string) => fs.writeFile(path.join(dir, "mode"), value);
  await mode("");
  return { ffmpeg, mode };
}
