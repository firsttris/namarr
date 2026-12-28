import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  capabilities,
  checkHdr,
  encodeScene,
  measureSource,
  pictureFilters,
  readVideo,
  takePicture,
  type VideoSource,
} from "../src/convert/index.ts";
import { FFMPEG, FFPROBE, hasFfmpeg } from "./tracks-helpers.ts";

/** Real small videos: what the sample makes of them, and what it leaves as it was. */

const tools = { ffmpeg: FFMPEG, ffprobe: FFPROBE };
const can = hasFfmpeg ? await capabilities(FFMPEG) : { ffmpeg: false, h265: false, av1: false, toneMap: false };
const exec = promisify(execFile);
const ffmpeg = (args: string[]) => exec(FFMPEG, ["-v", "error", "-y", ...args], { env: { ...process.env, SVT_LOG: "1" } });

const sha = async (file: string) =>
  createHash("sha256")
    .update(await fs.readFile(file))
    .digest("hex");

/** How alike two pictures of the same size are, in dB; the same picture: infinite. */
async function psnr(a: string, b: string): Promise<number> {
  const { stderr } = await exec(FFMPEG, ["-hide_banner", "-i", a, "-i", b, "-lavfi", "psnr", "-f", "null", "-"]);
  const found = /average:(\S+)/.exec(stderr)![1]!;
  return found === "inf" ? Number.POSITIVE_INFINITY : Number(found);
}

const HDR10 =
  "hdr10=1:repeat-headers=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:" +
  "master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1):max-cll=1000,400";
const picture = (extra: string[] = [], seconds = 4, size = "160x90") => [
  ...["-f", "lavfi", "-i", `testsrc2=s=${size}:r=25:d=${seconds}`, ...extra],
];

describe.skipIf(!can.h265)("eine Probe mit echtem ffmpeg", () => {
  let dir: string;
  const at = (name: string) => path.join(dir, name);
  const source = async (file: string): Promise<VideoSource> => {
    const found = await readVideo(file, tools);
    if ("refused" in found) throw new Error(found.refused);
    return found;
  };
  const scene = { start: 1, length: 2 };

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-sample-"));
    await ffmpeg([
      ...picture(["-f", "lavfi", "-i", "sine=f=440:d=4"]),
      ...["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "ac3", at("film.mkv")],
    ]);
  }, 60_000);
  afterAll(() => fs.rm(dir, { recursive: true, force: true }));

  it("wandelt eine Szene um und zeigt dasselbe Bild alt und neu, ohne die Quelle zu ändern", async () => {
    const file = at("film.mkv");
    const before = { sha: await sha(file), stat: await fs.stat(file) };
    const video = await source(file);
    const from = await measureSource(video, scene, tools);
    expect(from.sourceFrames).toBe(50);
    expect(from.sourceBytes).toBeGreaterThan(0);
    // The sound of the two seconds
    expect(from.otherBytes).toBeGreaterThan(20_000);

    const made = await encodeScene(video, scene, { format: "h265", quality: "balanced" }, at("new.mkv"), {
      ...tools,
      threads: 2,
      maxBytes: 1e9,
    });
    expect(made.encodedFrames).toBe(50);
    expect(made.encodedBytes).toBeGreaterThan(0);
    expect(made.seconds).toBeGreaterThan(0);
    const converted = await source(at("new.mkv"));
    expect(converted.audio).toEqual(["ac3"]);

    const filters = pictureFilters(video, can.toneMap);
    await takePicture({ file, scene }, 20, filters, at("old.jpg"), tools);
    await takePicture({ file: at("new.mkv") }, 20, filters, at("new.jpg"), tools);
    await takePicture({ file, scene }, 21, filters, at("next.jpg"), tools);
    // The same frame is far closer than its neighbour: the picture moves
    expect(await psnr(at("old.jpg"), at("new.jpg"))).toBeGreaterThan((await psnr(at("old.jpg"), at("next.jpg"))) + 5);

    expect(await sha(file)).toBe(before.sha);
    expect((await fs.stat(file)).mtimeMs).toBe(before.stat.mtimeMs);
  }, 60_000);

  it("findet die Szene auch in einem Transportstrom, der nicht bei null beginnt", async () => {
    await ffmpeg(["-i", at("film.mkv"), "-c", "copy", "-output_ts_offset", "600", at("tv.ts")]);
    const video = await source(at("tv.ts"));
    expect(video.startTime).toBeGreaterThan(500);
    expect((await measureSource(video, scene, tools)).sourceFrames).toBe(50);
  }, 30_000);

  it("lehnt Halbbilder und eine abgeschnittene Datei ab", async () => {
    await ffmpeg([...picture(), ...["-vf", "setfield=tff", "-c:v", "mpeg2video", "-flags", "+ildct+ilme", at("dvd.mkv")]]);
    await expect(readVideo(at("dvd.mkv"), tools)).resolves.toMatchObject({ refused: expect.stringContaining("interlaced") });
    const whole = await fs.readFile(at("film.mkv"));
    await fs.writeFile(at("cut.mkv"), whole.subarray(0, whole.length / 2));
    await expect(readVideo(at("cut.mkv"), tools)).resolves.toMatchObject({ refused: expect.stringContaining("damaged") });
  }, 30_000);

  it("zeigt schmal gespeicherte Bilder (DVD) so breit, wie sie laufen", async () => {
    await ffmpeg([...picture(), ...["-vf", "setsar=2/1", "-c:v", "libx264", at("wide.mkv")]]);
    const video = await source(at("wide.mkv"));
    await takePicture({ file: video.file, scene }, 0, pictureFilters(video, can.toneMap), at("wide.jpg"), tools);
    const { stdout } = await exec(FFPROBE, ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", at("wide.jpg")]);
    expect(stdout.trim()).toBe("320,90");
  }, 30_000);

  for (const format of ["h265", "av1"] as const) {
    it.skipIf(format === "av1" && !can.av1)(
      `übernimmt HDR10-Angaben in die Probe (${format})`,
      async () => {
        const file = at("hdr.mkv");
        await ffmpeg([
          ...picture(),
          ...["-c:v", "libx265", "-pix_fmt", "yuv420p10le", "-x265-params", `log-level=error:${HDR10}`],
          ...["-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020nc", file],
        ]);
        const video = await source(file);
        expect(video.hdr).toBe("HDR10");
        const out = at(`hdr-${format}.mkv`);
        await encodeScene(video, scene, { format, quality: "small" }, out, { ...tools, threads: 2, maxBytes: 1e9 });
        await checkHdr(video, out, tools);
        const made = await source(out);
        expect(made.tenBit).toBe(true);
        expect(made.hdr).toBe("HDR10");
        expect(made.color).toMatchObject({ primaries: "bt2020", transfer: "smpte2084", matrix: "bt2020nc" });
        expect(made.contentLight).toEqual({ maxContent: 1000, maxAverage: 400 });
        expect(made.mastering!.maxLuminance).toBeCloseTo(1000, 0);
        expect(made.mastering!.green[1]).toBeCloseTo(0.69, 3);
        // Old and new are mapped the same way for the screen
        const filters = pictureFilters(video, can.toneMap);
        await takePicture({ file, scene }, 10, filters, at("hdr-old.jpg"), tools);
        await takePicture({ file: out }, 10, filters, at(`hdr-${format}.jpg`), tools);
        expect(await psnr(at("hdr-old.jpg"), at(`hdr-${format}.jpg`))).toBeGreaterThan(20);
      },
      60_000,
    );
  }

  it("merkt, wenn HDR-Angaben in der neuen Datei fehlen", async () => {
    const video = await source(at("hdr.mkv"));
    await expect(checkHdr(video, at("film.mkv"), tools)).rejects.toThrow("sample_error_hdrLost");
  }, 30_000);
});

describe.skipIf(!can.h265)("eine Probe mit ungewöhnlichem Material", () => {
  let dir: string;
  const at = (name: string) => path.join(dir, name);
  const source = async (file: string): Promise<VideoSource> => {
    const found = await readVideo(file, tools);
    if ("refused" in found) throw new Error(found.refused);
    return found;
  };
  const scene = { start: 1, length: 2 };
  const encode = (video: VideoSource, out: string) =>
    encodeScene(video, scene, { format: "h265", quality: "small" }, at(out), { ...tools, threads: 2, maxBytes: 1e9 });
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-sample-odd-"));
  });
  afterAll(() => fs.rm(dir, { recursive: true, force: true }));

  // AVI has no presentation times: ffprobe gives none for a part of the packets, or for none at all
  it.each([
    ["H.264", ["-c:v", "libx264"]],
    ["Xvid mit B-Bildern", ["-c:v", "mpeg4", "-vtag", "XVID", "-bf", "2", "-q:v", "3"]],
  ])(
    "misst in einem AVI jedes Bild der Szene (%s)",
    async (name, codec) => {
      const file = at(`${name}.avi`);
      await ffmpeg([...picture(), ...codec, file]);
      const from = await measureSource(await source(file), scene, tools);
      expect(from.sourceFrames).toBeGreaterThanOrEqual(48);
    },
    30_000,
  );

  it("erkennt Halbbilder auch, wenn die Datei mit ein paar Vollbildern anfängt (Senderlogo, Vorspann)", async () => {
    const x264 = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "25", "-bf", "0"];
    await ffmpeg([...picture([], 1, "320x180"), ...x264, at("p.ts")]);
    await ffmpeg([
      ...["-f", "lavfi", "-i", "testsrc2=s=320x180:r=50:d=20", "-vf", "interlace=scan=tff"],
      ...[...x264, "-flags", "+ildct+ilme", at("i.ts")],
    ]);
    await fs.writeFile(at("tv.ts"), Buffer.concat([await fs.readFile(at("p.ts")), await fs.readFile(at("i.ts"))]));
    await expect(readVideo(at("tv.ts"), tools)).resolves.toMatchObject({ refused: expect.stringContaining("interlaced") });
    // The same recording in Matroska, where only a short look is taken at each scene
    await ffmpeg(["-i", `concat:${at("p.ts")}|${at("i.ts")}`, "-c", "copy", at("tv.mkv")]);
    await expect(readVideo(at("tv.mkv"), tools)).resolves.toMatchObject({ refused: expect.stringContaining("interlaced") });
  }, 30_000);

  // ffprobe calls it bt470bg, older ffmpeg takes it only as gamma28
  it("wandelt PAL-Material mit seinen Farbangaben um", async () => {
    const file = at("pal.mkv");
    const tags = "setparams=color_primaries=bt470bg:color_trc=bt470bg:colorspace=bt470bg";
    await ffmpeg([...picture(), "-vf", tags, "-c:v", "mpeg2video", "-q:v", "3", file]);
    const video = await source(file);
    expect(video.color.transfer).toBe("bt470bg");
    expect((await encode(video, "pal-new.mkv")).encodedFrames).toBe(50);
  }, 30_000);

  it("lässt Video mit vollem Wertebereich so hell und so dunkel, wie es ist", async () => {
    const file = at("full.mkv");
    await ffmpeg([...picture(), "-vf", "scale=out_range=pc,format=yuvj420p", "-c:v", "libx264", "-crf", "10", file]);
    const video = await source(file);
    expect(video.color.range).toBe("pc");
    await encode(video, "full-new.mkv");
    const filters = pictureFilters(video, can.toneMap);
    await takePicture({ file, scene }, 20, filters, at("full-old.jpg"), tools);
    await takePicture({ file: at("full-new.mkv") }, 20, filters, at("full-new.jpg"), tools);
    expect(await psnr(at("full-old.jpg"), at("full-new.jpg"))).toBeGreaterThan(35);
  }, 30_000);

  it.each(["pcm_f32be", "adpcm_ima_qt"])(
    "nimmt auch Ton mit, den Matroska nicht fasst (%s)",
    async (codec) => {
      const file = at(`${codec}.mov`);
      await ffmpeg([...picture(["-f", "lavfi", "-i", "sine=f=440:d=4"]), "-c:v", "libx264", "-c:a", codec, file]);
      expect((await encode(await source(file), `${codec}.mkv`)).encodedFrames).toBe(50);
    },
    30_000,
  );
});
