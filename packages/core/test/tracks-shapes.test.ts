import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeTracks, scanTracks } from "../src/tracks/index.ts";
import { FFPROBE, hasFfmpeg, probeAll } from "./tracks-helpers.ts";
import { type El, editMkv, ffmpeg, id, master, text, uint } from "./tracks-mkv.ts";

/** Ordinary files must not be refused: the checks are strict about anything unknown. */

const tools = { ffprobe: FFPROBE };
let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-tracks-shapes-"));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const CHAPTERS = `;FFMETADATA1
title=Film (2020)
[CHAPTER]
TIMEBASE=1/1000
START=0
END=1500
title=Chapter 01
[CHAPTER]
TIMEBASE=1/1000
START=1500
END=3000
title=Chapter 02
`;

type Made = { video?: string[]; audio?: string[]; more?: string[] };

/** A film of three seconds: picture, German, English and French sound, two German and English subtitles, chapters. */
async function film({ video = ["libx264"], audio = ["eac3", "eac3", "eac3"], more = [] }: Made = {}) {
  const at = (f: string) => path.join(dir, f);
  await fs.writeFile(at("s.srt"), "1\n00:00:00,500 --> 00:00:01,500\nHallo\n\n2\n00:00:02,000 --> 00:00:02,500\nBis dann\n");
  await fs.writeFile(at("c.txt"), CHAPTERS);
  const file = at("Film (2020).mkv");
  ffmpeg(
    ...["-f", "lavfi", "-i", "testsrc=d=3:s=160x120:r=24000/1001"],
    ...[300, 400, 500].flatMap((hz) => ["-f", "lavfi", "-i", `sine=f=${hz}:d=3:r=48000`]),
    ...["-i", at("s.srt"), "-i", at("s.srt"), "-i", at("c.txt")],
    ...[0, 1, 2, 3, 4, 5].flatMap((i) => ["-map", `${i}`]),
    ...["-map_metadata", "6", "-map_chapters", "6", "-c:v", ...video, "-c:s", "srt", "-strict", "-2"],
    ...audio.flatMap((codec, i) => [`-c:a:${i}`, codec]),
    ...["ger", "eng", "fre"].flatMap((l, i) => [`-metadata:s:a:${i}`, `language=${l}`]),
    ...["-metadata:s:s:0", "language=ger", "-metadata:s:s:1", "language=eng", "-disposition:a:0", "default"],
    ...more,
    file,
  );
  await fs.rm(at("s.srt"));
  await fs.rm(at("c.txt"));
  return file;
}

const entries = (find: (id: number) => El) => find(0x1654ae6b).kids!.filter((k) => k.id === 0xae);
const value = (e: El, element: number) => e.kids!.find((k) => k.id === element)?.data;
const CLUSTER = 0x1f43b675;

/** As mkvmerge and MakeMKV write it: the precise language, statistics tags and details of the chapters. */
function asMkvmerge(file: string) {
  editMkv(file, (find, segment) => {
    const tags: El[] = [];
    for (const entry of entries(find)) {
      const language = value(entry, 0x22b59c)?.toString() ?? "und";
      const precise = { ger: "de", eng: "en", fre: "fr" }[language] ?? "und";
      entry.kids = [
        ...entry.kids!.filter((k) => ![0x22b59d, 0x9c, 0x55ee].includes(k.id)),
        text(0x22b59d, precise),
        uint(0x9c, 1),
        uint(0x55ee, 0),
      ];
      const stat = (name: string, said: string) =>
        master(0x67c8, text(0x45a3, name), text(0x447a, "eng"), text(0x447b, "en"), text(0x4487, said));
      tags.push(
        master(
          0x7373,
          master(0x63c0, uint(0x68ca, 50), id(0x63c5, value(entry, 0x73c5)!)),
          stat("BPS", "128000"),
          stat("DURATION", "00:00:03.000000000"),
          stat("NUMBER_OF_FRAMES", "72"),
          stat("NUMBER_OF_BYTES", "48000"),
          stat("SOURCE_ID", "001100"),
          stat("_STATISTICS_WRITING_APP", "mkvmerge v80.0"),
          stat("_STATISTICS_WRITING_DATE_UTC", "2024-01-01 00:00:00"),
          stat("_STATISTICS_TAGS", "BPS DURATION NUMBER_OF_FRAMES NUMBER_OF_BYTES SOURCE_ID"),
        ),
      );
    }
    segment.kids = segment.kids!.filter((k) => k.id !== 0x1254c367);
    segment.kids.push(master(0x1254c367, ...tags));
    const edition = find(0x1043a770).kids!.find((k) => k.id === 0x45b9)!;
    edition.kids = [uint(0x45bd, 0), uint(0x45db, 1), ...edition.kids!.filter((k) => ![0x45bd, 0x45db].includes(k.id))];
    for (const atom of edition.kids.filter((k) => k.id === 0xb6)) {
      atom.kids = [...atom.kids!.filter((k) => ![0x98, 0x4598].includes(k.id)), uint(0x98, 0), uint(0x4598, 1)];
      for (const display of atom.kids.filter((k) => k.id === 0x80))
        display.kids = [...display.kids!.filter((k) => k.id !== 0x437c), text(0x437c, "eng"), text(0x437d, "en")];
    }
  });
  return file;
}

/** Blocks of one track: the number of the track in one byte, two of time, one of flags, then the frame. */
const blockOf = (k: El, track: number) => k.id === 0xa3 && k.data![0] === 0x80 + track;

/** Several frames in one block (Xiph lacing), as mkvmerge does with sound. */
function laced(file: string, track: number, frameNanos: number) {
  let joinedFrames = 0;
  editMkv(file, (find, segment) => {
    const entry = entries(find)[track - 1]!;
    entry.kids = [...entry.kids!.filter((k) => k.id !== 0x23e383), uint(0x23e383, frameNanos)];
    for (const cluster of segment.kids!.filter((k) => k.id === CLUSTER)) {
      const own = cluster.kids!.filter((k) => blockOf(k, track));
      const joined = new Map<El, El | undefined>();
      for (let i = 0; i < own.length; i += 8) {
        const group = own.slice(i, i + 8);
        const frames = group.map((k) => k.data!.subarray(4));
        const sizes = frames.slice(0, -1).flatMap((f) => [...Array(Math.floor(f.length / 255)).fill(255), f.length % 255]);
        const head = Buffer.from(group[0]!.data!.subarray(0, 4));
        head[3] = head[3]! | 0x02;
        joined.set(group[0]!, { id: 0xa3, data: Buffer.concat([head, Buffer.from([frames.length - 1, ...sizes]), ...frames]) });
        for (const k of group.slice(1)) joined.set(k, undefined);
        joinedFrames += group.length - 1;
      }
      cluster.kids = cluster.kids!.flatMap((k) => (joined.has(k) ? (joined.get(k) ?? []) : k));
    }
  });
  expect(joinedFrames).toBeGreaterThan(50);
}

/** The frames without the bytes all of them begin with (header stripping), or packed with zlib. */
function encoded(file: string, track: number, how: "stripped" | "zlib") {
  editMkv(file, (find, segment) => {
    const compression =
      how === "zlib" ? master(0x5034, uint(0x4254, 0)) : master(0x5034, uint(0x4254, 3), id(0x4255, Buffer.from([0x0b, 0x77])));
    entries(find)[track - 1]!.kids!.push(master(0x6d80, master(0x6240, compression)));
    const change = (data: Buffer) => {
      const frame = data.subarray(4);
      return Buffer.concat([data.subarray(0, 4), how === "zlib" ? deflateSync(frame) : frame.subarray(2)]);
    };
    for (const cluster of segment.kids!.filter((k) => k.id === CLUSTER))
      for (const k of cluster.kids!) {
        if (blockOf(k, track)) k.data = change(k.data!);
        if (k.id === 0xa0) for (const b of k.kids!) if (b.id === 0xa1 && b.data![0] === 0x80 + track) b.data = change(b.data!);
      }
  });
}

const x265 = [
  "libx265",
  ...["-pix_fmt", "yuv420p10le", "-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020nc"],
  "-x265-params",
  "log-level=none:hdr10=1:master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1):max-cll=1000,400",
];
const cover = async (file: string) => {
  const jpg = path.join(dir, "cover.jpg");
  ffmpeg("-f", "lavfi", "-i", "color=c=red:s=16x16", "-frames:v", "1", jpg);
  const out = path.join(dir, "with.mkv");
  ffmpeg(...["-i", file, "-map", "0", "-c", "copy", "-attach", jpg, "-metadata:s:t", "mimetype=image/jpeg", "-metadata:s:t", "filename=cover.jpg", out]); // biome-ignore format: one line
  await fs.rm(jpg);
  await fs.rename(out, file);
};

const SHAPES: [string, () => Promise<string>][] = [
  ["Web-Release (H.264, E-AC-3, SRT)", () => film()],
  ["Web-Release mit AAC", () => film({ audio: ["aac", "aac", "aac"] })],
  ["Web-Release mit Opus", () => film({ audio: ["libopus", "libopus", "libopus"] })],
  ["Web-Release HDR10 (HEVC 10 Bit)", () => film({ video: x265 })],
  ["Anime (ASS, Schrift als Anhang)", async () => {
    const font = path.join(dir, "font.ttf");
    await fs.writeFile(font, "not really a font");
    return film({ more: ["-c:s", "ass", "-attach", font, "-metadata:s:t", "mimetype=application/x-truetype-font", "-metadata:s:t", "filename=font.ttf"] }); // biome-ignore format: one line
  }],
  ["Remux wie von mkvmerge (DTS, TrueHD, AC-3)", async () => asMkvmerge(await film({ video: x265, audio: ["dca", "truehd", "ac3"] }))],
  ["Remux wie von mkvmerge mit FLAC, PCM und Cover", async () => {
    const file = await film({ audio: ["flac", "pcm_s24le", "ac3"] });
    await cover(file);
    return asMkvmerge(file);
  }],
  ["mehrere Tonbilder je Block, gekürzte und gepackte Blöcke", async () => {
    const file = asMkvmerge(await film({ audio: ["ac3", "ac3", "ac3"] }));
    encoded(file, 3, "stripped");
    encoded(file, 5, "zlib");
    laced(file, 2, 32_000_000);
    return file;
  }],
]; // biome-ignore format: a table

describe.skipIf(!hasFfmpeg)("gewöhnliche Dateien werden nicht abgelehnt", () => {
  it.each(SHAPES)("%s", async (_, make) => {
    const file = await make();
    const { seen } = await scanTracks(file, tools);
    await removeTracks(file, { remove: [3], seen, tools });
    const after = await probeAll(file);
    expect(after.streams.filter((s) => s.codec_type === "audio").map((s) => s.tags?.language)).toEqual(["ger", "eng"]);
    expect(after.chapters).toHaveLength(2);
  });
});
