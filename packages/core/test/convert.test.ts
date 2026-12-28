import { readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  encodeArgs,
  estimate,
  type ProbeJson,
  pickScenes,
  readVideo,
  runFfmpeg,
  type VideoSource,
  videoFrom,
} from "../src/convert/index.ts";

/** What ffprobe says of a plain 1080p film; `stream` and `frame` change what a test is about. */
function probeJson(stream: Record<string, unknown> = {}, frame: Record<string, unknown> = {}): ProbeJson {
  return {
    format: { duration: "5400.000000", start_time: "0.000000" },
    streams: [
      {
        index: 0,
        codec_type: "video",
        codec_name: "h264",
        width: 1920,
        height: 1080,
        pix_fmt: "yuv420p",
        field_order: "progressive",
        ...stream,
      },
    ],
    frames: [{ interlaced_frame: 0, ...frame }],
  };
}

const source = (json: ProbeJson, file = "/film.mkv"): VideoSource => {
  const found = videoFrom(json, file);
  if ("refused" in found) throw new Error(found.refused);
  return found;
};

const HDR10_FRAME = {
  side_data_list: [
    {
      side_data_type: "Mastering display metadata",
      red_x: "34000/50000",
      red_y: "16000/50000",
      green_x: "13250/50000",
      green_y: "34500/50000",
      blue_x: "7500/50000",
      blue_y: "3000/50000",
      white_point_x: "15635/50000",
      white_point_y: "16450/50000",
      min_luminance: "1/10000",
      max_luminance: "10000000/10000",
    },
    { side_data_type: "Content light level metadata", max_content: 1000, max_average: 400 },
  ],
};
const HDR10_STREAM = {
  codec_name: "hevc",
  pix_fmt: "yuv420p10le",
  color_space: "bt2020nc",
  color_transfer: "smpte2084",
  color_primaries: "bt2020",
  color_range: "tv",
};

describe("Szenen für die Probe", () => {
  it("nimmt für dieselbe Datei immer dieselben Stücke, weder Vorspann noch Abspann", () => {
    const scenes = pickScenes(5400);
    expect(scenes).toEqual(pickScenes(5400));
    expect(scenes.length).toBeGreaterThanOrEqual(4);
    expect(scenes.length).toBeLessThanOrEqual(6);
    for (const scene of scenes) {
      expect(scene.start).toBeGreaterThanOrEqual(5400 * 0.08);
      expect(scene.start + scene.length).toBeLessThanOrEqual(5400 * 0.88);
    }
    // Spread over the film, never over each other
    for (let i = 1; i < scenes.length; i++) expect(scenes[i]!.start).toBeGreaterThan(scenes[i - 1]!.start + scenes[i - 1]!.length);
  });

  it("nimmt von einem sehr kurzen Video weniger Stücke, nie über sein Ende hinaus", () => {
    for (const duration of [3, 12, 30]) {
      const scenes = pickScenes(duration);
      expect(scenes.length).toBeGreaterThanOrEqual(1);
      for (const scene of scenes) expect(scene.start + scene.length).toBeLessThanOrEqual(duration + 0.001);
    }
    expect(pickScenes(3)).toEqual([{ start: 0, length: 3 }]);
  });
});

describe("Was die Probe nicht anfasst", () => {
  const refused = (json: ProbeJson, file = "/film.mkv") => {
    const found = videoFrom(json, file);
    return "refused" in found ? found.refused : "";
  };

  it("lässt Dolby Vision aus, ob am Stream oder am Bild erkannt", () => {
    expect(refused(probeJson({ ...HDR10_STREAM, side_data_list: [{ side_data_type: "DOVI configuration record" }] }))).toContain(
      "sample_refused_dolbyVision",
    );
    expect(refused(probeJson(HDR10_STREAM, { side_data_list: [{ side_data_type: "Dolby Vision RPU Data" }] }))).toContain(
      "sample_refused_dolbyVision",
    );
  });

  it("lässt HDR10+ aus, ob am Bild oder am Namen erkannt", () => {
    const dynamic = { side_data_list: [{ side_data_type: "HDR Dynamic Metadata SMPTE2094-40 (HDR10+)" }] };
    expect(refused(probeJson(HDR10_STREAM, dynamic))).toContain("sample_refused_hdr10plus");
    expect(refused(probeJson(HDR10_STREAM), "/Film.2020.2160p.HDR10+.mkv")).toContain("sample_refused_hdr10plus");
    expect(refused(probeJson(HDR10_STREAM), "/Film.2020.2160p.HDR10Plus.mkv")).toContain("sample_refused_hdr10plus");
  });

  it("lässt Halbbilder (interlaced) aus, ob am Stream oder am Bild erkannt", () => {
    for (const field_order of ["tt", "bb", "tb", "bt"]) expect(refused(probeJson({ field_order }))).toContain("sample_refused_interlaced");
    expect(refused(probeJson({ field_order: "unknown" }, { interlaced_frame: 1 }))).toContain("sample_refused_interlaced");
  });

  it("lässt Dateien ohne Laufzeit, Auflösung oder Bild aus", () => {
    expect(refused({ ...probeJson(), format: {} })).toContain("sample_refused_duration");
    expect(refused(probeJson({ width: 0, height: 0 }))).toContain("sample_refused_resolution");
    expect(refused({ format: { duration: "10" }, streams: [] })).toContain("sample_refused_noVideo");
    // A cover picture is no film
    expect(refused(probeJson({ disposition: { attached_pic: 1 } }))).toContain("sample_refused_noVideo");
  });
});

describe("Was sich beim Umwandeln ändert", () => {
  it("merkt sich, wenn die Quelle mehr Farbauflösung hat, als herauskommt", () => {
    for (const pix_fmt of ["yuv422p10le", "yuv444p", "gbrp"]) expect(source(probeJson({ pix_fmt })).reducedColor).toBe(true);
    for (const pix_fmt of ["yuv420p", "yuv420p10le", "yuvj420p"]) expect(source(probeJson({ pix_fmt })).reducedColor).toBe(false);
  });
});

describe("Die Einstellungen für ffmpeg", () => {
  const after = (args: string[], name: string) => args[args.indexOf(name) + 1];

  it("kleiner heißt höherer CRF, bei beiden Formaten", () => {
    const video = source(probeJson());
    for (const format of ["h265", "av1"] as const) {
      const crf = (["original", "balanced", "small"] as const).map((quality) =>
        Number(after(encodeArgs(video, { format, quality }, 4), "-crf")),
      );
      expect(crf[0]).toBeLessThan(crf[1]!);
      expect(crf[1]).toBeLessThan(crf[2]!);
    }
    expect(after(encodeArgs(video, { format: "h265", quality: "balanced" }, 4), "-c:v")).toBe("libx265");
    expect(after(encodeArgs(video, { format: "av1", quality: "balanced" }, 4), "-c:v")).toBe("libsvtav1");
  });

  it("bleibt bei 10 Bit, wenn die Quelle 10 Bit hat, sonst bei 8", () => {
    const choice = { format: "h265", quality: "balanced" } as const;
    expect(after(encodeArgs(source(probeJson({ pix_fmt: "yuv420p10le" })), choice, 4), "-pix_fmt")).toBe("yuv420p10le");
    expect(after(encodeArgs(source(probeJson()), choice, 4), "-pix_fmt")).toBe("yuv420p");
  });

  it("gibt HDR10-Angaben an beide Encoder weiter", () => {
    const video = source(probeJson(HDR10_STREAM, HDR10_FRAME));
    const x265 = after(encodeArgs(video, { format: "h265", quality: "balanced" }, 4), "-x265-params")!;
    expect(x265).toContain("master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1)");
    expect(x265).toContain("max-cll=1000,400");
    const svt = after(encodeArgs(video, { format: "av1", quality: "balanced" }, 4), "-svtav1-params")!;
    expect(svt).toContain("mastering-display=G(0.265,0.69)B(0.15,0.06)R(0.68,0.32)WP(0.3127,0.329)L(1000,0.0001)");
    expect(svt).toContain("content-light=1000,400");
    for (const format of ["h265", "av1"] as const) {
      const args = encodeArgs(video, { format, quality: "balanced" }, 4);
      expect(after(args, "-color_trc")).toBe("smpte2084");
      expect(after(args, "-color_primaries")).toBe("bt2020");
      expect(after(args, "-colorspace")).toBe("bt2020nc");
    }
  });
});

describe("Die Schätzung für die ganze Datei", () => {
  /** Ten minutes: 600 MB of picture and 60 MB of everything else. */
  const file = { size: 660e6, duration: 600, otherBytesPerSecond: 100_000 };
  const scene = (sourceBytes: number, encodedBytes: number, seconds = 1) => ({
    sourceBytes,
    encodedBytes,
    sourceFrames: 100,
    encodedFrames: 100,
    length: 4,
    seconds,
  });

  it("rechnet mit dem Verhältnis der Szenen zu denselben Szenen der Quelle und lässt die anderen Spuren, wie sie sind", () => {
    // Calm scenes: small in the source too, so they do not make the film look smaller than it gets
    const found = estimate(file, [scene(400_000, 200_000), scene(400_000, 200_000), scene(8_000_000, 4_000_000)]);
    const middle = (found.size.low + found.size.high) / 2;
    expect(middle).toBeCloseTo(360e6, -6);
    expect(found.size.low).toBeLessThan(middle);
    expect(found.size.high).toBeGreaterThan(middle);
    expect(found.verdict).toBe("worth");
  });

  it("macht die Spanne weiter, wenn die Szenen sehr verschieden ausfallen", () => {
    const same = estimate(file, [scene(1e6, 5e5), scene(1e6, 5e5), scene(1e6, 5e5)]);
    const mixed = estimate(file, [scene(1e6, 2e5), scene(1e6, 9e5), scene(1e6, 4e5)]);
    expect(mixed.size.high - mixed.size.low).toBeGreaterThan(same.size.high - same.size.low);
  });

  it("sagt, dass sich nichts schätzen lässt, wenn die Szenen zu verschieden ausfallen", () => {
    expect(estimate(file, [scene(1e6, 1e4), scene(1e6, 1e4), scene(1e6, 9e5)]).verdict).toBe("unsure");
  });

  it("sagt, wenn es sich kaum oder gar nicht lohnt", () => {
    expect(estimate(file, [scene(1e6, 8e5)]).verdict).toBe("little");
    expect(estimate(file, [scene(1e6, 98e4)]).verdict).toBe("no");
    expect(estimate(file, [scene(1e6, 2e6)]).verdict).toBe("no");
  });

  it("schätzt die Zeit als Spanne aus der Dauer der Szenen", () => {
    // 4 s of video in 8 and in 12 seconds: two to three times the running time
    const found = estimate(file, [scene(1e6, 5e5, 8), scene(1e6, 5e5, 12)]);
    expect(found.time.low).toBeLessThanOrEqual(1200);
    expect(found.time.low).toBeGreaterThan(900);
    expect(found.time.high).toBeGreaterThanOrEqual(1800);
    expect(found.time.high).toBeLessThan(2400);
  });
});

/** A stand-in for ffmpeg: a shell with a child of its own, both of which would run for a long time. */
const HANGING = `#!/bin/sh
sleep 30 &
echo $! > "$0.child"
wait
`;

/** A process that has ended but that nobody has collected yet (a zombie) is not running. */
const alive = (pid: number) => {
  try {
    return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }
};

describe.skipIf(process.platform === "win32")("ffmpeg laufen lassen", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-convert-"));
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  async function script(body: string) {
    const file = path.join(dir, "ffmpeg");
    await fs.writeFile(file, body, { mode: 0o755 });
    return file;
  }
  const childOf = async (file: string) => {
    for (let i = 0; i < 200; i++) {
      const pid = Number(await fs.readFile(`${file}.child`, "utf8").catch(() => ""));
      if (pid) return pid;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("the stand-in did not start");
  };

  it("beendet beim Abbrechen ffmpeg samt seinen Kindern", async () => {
    const ffmpeg = await script(HANGING);
    const controller = new AbortController();
    const done = runFfmpeg([], { ffmpeg, signal: controller.signal });
    const failed = expect(done).rejects.toThrow("stopped");
    const child = await childOf(ffmpeg);
    controller.abort(new Error("stopped"));
    await failed;
    await expect.poll(() => alive(child)).toBe(false);
  });

  it("beendet ein ffmpeg, das nichts mehr von sich hören lässt", async () => {
    const ffmpeg = await script(HANGING);
    await expect(runFfmpeg([], { ffmpeg, stallMs: 100 })).rejects.toThrow("sample_error_stalled");
    await expect.poll(async () => alive(await childOf(ffmpeg))).toBe(false);
  });

  it("sagt, woran ein Lauf gescheitert ist, und dass ffmpeg fehlt", async () => {
    const ffmpeg = await script("#!/bin/sh\necho 'No space left on device' >&2\nexit 1\n");
    await expect(runFfmpeg([], { ffmpeg })).rejects.toThrow("No space left on device");
    await expect(runFfmpeg([], { ffmpeg: path.join(dir, "missing") })).rejects.toThrow("sample_error_noFfmpeg");
  });

  it("meldet, wie weit ffmpeg ist", async () => {
    const ffmpeg = await script("#!/bin/sh\nprintf 'out_time_us=1500000\\nprogress=continue\\nout_time_us=3000000\\nprogress=end\\n'\n");
    const seen: number[] = [];
    await runFfmpeg([], { ffmpeg, onTime: (s) => seen.push(s) });
    expect(seen).toEqual([1.5, 3]);
  });
});

describe("Eine Datei nur lesen", () => {
  it("antwortet auf eine fehlende Datei mit einem Grund statt mit einem Absturz", async () => {
    await expect(readVideo("/nowhere/film.mkv", { ffprobe: "ffprobe" })).resolves.toMatchObject({ refused: expect.any(String) });
  });
});
