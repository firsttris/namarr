import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";

/** Tiny real videos, made by the ffmpeg of the machine; without one the tests that need them are skipped. */
export const FFMPEG = process.env.NAMARR_FFMPEG ?? "ffmpeg";
export const FFPROBE = process.env.NAMARR_FFPROBE ?? "ffprobe";
export const hasFfmpeg = (() => {
  try {
    execFileSync(FFMPEG, ["-version"], { stdio: "ignore" });
    execFileSync(FFPROBE, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const ffmpeg = (args: string[]) => promisify(execFile)(FFMPEG, ["-v", "error", "-y", ...args]);

const META = `;FFMETADATA1
title=Film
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
 * Picture, three sound tracks (German as the default, an English commentary, French) and German subtitles, with
 * chapters and a cover; MKV also carries a font.
 */
export async function makeVideo(
  dir: string,
  name: string,
  { cover = true, regions = {} }: { cover?: boolean; regions?: Partial<Record<"a:0" | "a:1" | "a:2" | "s:0", string>> } = {},
): Promise<string> {
  const at = (f: string) => path.join(dir, f);
  await fs.writeFile(at("subs.srt"), "1\n00:00:00,000 --> 00:00:01,000\nHallo\n");
  await fs.writeFile(at("meta.txt"), META);
  await fs.writeFile(at("font.ttf"), "not really a font");
  await ffmpeg(["-f", "lavfi", "-i", "color=c=red:s=16x16", "-frames:v", "1", at("cover.jpg")]);
  const mp4 = /\.(?:mp4|m4v)$/.test(name);
  const sound = (hz: number) => ["-f", "lavfi", "-i", `sine=f=${hz}:d=2`];
  const out = at(`made${path.extname(name)}`);
  await ffmpeg([
    ...["-f", "lavfi", "-i", "testsrc=d=2:s=160x120:r=25", ...sound(300), ...sound(400), ...sound(500)],
    ...["-i", at("subs.srt"), "-i", at("meta.txt")],
    ...(cover && mp4 ? ["-i", at("cover.jpg")] : []),
    ...["-map", "0", "-map", "1", "-map", "2", "-map", "3", "-map", "4", ...(cover && mp4 ? ["-map", "6"] : [])],
    ...[
      "-map_metadata",
      "5",
      "-map_chapters",
      "5",
      "-c:v:0",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-c:s",
      mp4 ? "mov_text" : "srt",
    ],
    ...(cover && mp4 ? ["-c:v:1", "copy", "-disposition:v:1", "attached_pic"] : []),
    ...["-metadata:s:a:0", "language=ger", "-metadata:s:a:1", "language=eng", "-metadata:s:a:2", "language=fre"],
    ...["-metadata:s:s:0", "language=ger", "-disposition:a:0", "default", "-disposition:a:1", "comment", "-disposition:a:2", "0"],
    ...(mp4
      ? []
      : [
          ...["-metadata:s:a:1", "title=Director's commentary"],
          ...["-attach", at("font.ttf"), "-metadata:s:t:0", "mimetype=application/x-truetype-font", "-metadata:s:t:0", "filename=font.ttf"],
          ...(cover ? ["-attach", at("cover.jpg"), "-metadata:s:t:1", "mimetype=image/jpeg", "-metadata:s:t:1", "filename=cover.jpg"] : []),
        ]),
    // A name one byte longer than the tag makes room for it (see `tagged`); without checksums it can be patched
    ...Object.entries(regions).flatMap(([stream, tag], i) => [`-metadata:s:${stream}`, `title=${placeholder(i, tag)}`]),
    ...(mp4 ? [] : ["-write_crc32", "0"]),
    out,
  ]);
  const file = at(name);
  await fs.rename(out, file);
  if (Object.keys(regions).length) await tagged(file, Object.values(regions));
  for (const f of ["subs.srt", "meta.txt", "font.ttf", "cover.jpg"]) await fs.rm(at(f));
  return file;
}

const placeholder = (i: number, tag: string) => String.fromCharCode(90 - i).repeat(tag.length + 1);

/** The `LanguageBCP47` mkvmerge writes, which ffmpeg cannot: in place of the track name, byte for byte as long. */
async function tagged(file: string, tags: string[]) {
  const data = await fs.readFile(file);
  for (const [i, tag] of tags.entries()) {
    const name = placeholder(i, tag);
    const old = Buffer.concat([Buffer.from([0x53, 0x6e, 0x80 + name.length]), Buffer.from(name)]);
    const at = data.indexOf(old);
    if (at < 0) throw new Error(`no track name to replace for ${tag}`);
    Buffer.concat([Buffer.from([0x22, 0xb5, 0x9d, 0x80 + tag.length]), Buffer.from(tag)]).copy(data, at);
  }
  await fs.writeFile(file, data);
}

export type Probed = {
  streams: { codec_type: string; codec_name?: string; tags?: Record<string, string>; disposition: Record<string, number> }[];
  chapters: { tags?: { title?: string } }[];
  format: { tags?: Record<string, string> };
};

export const probeAll = async (file: string): Promise<Probed> =>
  JSON.parse(
    (
      await promisify(execFile)(FFPROBE, [
        ...["-v", "error", "-show_streams", "-show_format", "-show_chapters", "-of", "json"],
        `file:${file}`,
      ])
    ).stdout,
  );
