import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ConvertOptions, conversionPartOf, convertVideo, Pause } from "../src/convert/index.ts";
import { backupNameOf, type ReplaceStep, recoverReplace, undoOperation } from "../src/fileops/index.ts";
import { canEncode, FFMPEG, FFPROBE, makeFfmpeg, makeLarge, probeFile, run, tracksOf } from "./convert-helpers.ts";
import { editMkv, text } from "./tracks-mkv.ts";

let tmp: string;
let dir: string;
let stub: Awaited<ReturnType<typeof makeFfmpeg>>;

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-convert-")));
  dir = path.join(tmp, "movies");
  await fs.mkdir(dir);
  stub = await makeFfmpeg(tmp);
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

const film = (name = "Film.mkv") => path.join(dir, name);
const listing = async () => (await fs.readdir(dir)).sort();
const options = (more: Partial<ConvertOptions> = {}): ConvertOptions => ({
  choice: { format: "h265", quality: "balanced" },
  tools: { ffmpeg: stub.ffmpeg, ffprobe: FFPROBE },
  threads: 2,
  now: () => 1,
  pollMs: 50,
  ...more,
});
const converted = async (file: string, more: Partial<ConvertOptions> = {}) => {
  const result = await convertVideo(file, options(more));
  if (result.kept) throw new Error("kept");
  return result;
};
/** The file is as it was and nothing else is there. */
const untouched = async (before: Buffer, name = "Film.mkv") => {
  expect(await listing()).toEqual([name]);
  expect((await fs.readFile(film(name))).equals(before)).toBe(true);
};

describe.skipIf(!canEncode || process.platform === "win32")("Eine ganze Datei umwandeln", () => {
  it("behält alle Spuren, Sprachen, Kennzeichen, Kapitel und Anhänge; das Original bleibt als Sicherung", async () => {
    await makeLarge(film());
    const before = await fs.readFile(film());
    const tracks = await tracksOf(film());
    const steps: ReplaceStep[] = [];
    const shares: number[] = [];
    const result = await converted(film(), { onStep: (s) => steps.push(s), onProgress: (p) => shares.push(p) });
    expect(await tracksOf(film())).toEqual(tracks.map((t) => t.replace("video|h264", "video|hevc")));
    const after = await probeFile(film());
    expect(after.chapters.map((c) => c.tags?.title)).toEqual(["Eins", "Zwei"]);
    expect(after.streams[0]).toMatchObject({ width: 320, height: 180, avg_frame_rate: "25/1" });
    const backup = backupNameOf(film(), 1);
    expect((await fs.readFile(backup)).equals(before)).toBe(true);
    expect(await listing()).toEqual(["Film.mkv", path.basename(backup)]);
    expect(result.record).toMatchObject({ action: "convert", from: film(), to: film(), backup, removed: { size: before.length } });
    expect(result.record.size).toBeLessThan(before.length * 0.9);
    expect(result.seconds).toBeGreaterThan(0);
    expect(result.pixels).toBe(50 * 320 * 180);
    expect(steps).toHaveLength(1);
    expect(shares.at(-1)).toBe(1);

    expect(await undoOperation(result.record)).toEqual({ status: "undone" });
    await untouched(before);
  }, 60_000);

  it("macht aus MP4 eine MKV, mit Untertiteln, und Rückgängig stellt die MP4 wieder her", async () => {
    await makeLarge(film("Film.mp4"));
    const before = await fs.readFile(film("Film.mp4"));
    const result = await converted(film("Film.mp4"));
    expect(result.record).toMatchObject({ from: film("Film.mp4"), to: film() });
    expect(await listing()).toEqual(["Film.mkv", path.basename(backupNameOf(film("Film.mp4"), 1))]);
    expect((await tracksOf(film())).filter((t) => t.startsWith("subtitle"))).toEqual([expect.stringContaining("subrip|ger")]);
    expect(await undoOperation(result.record)).toEqual({ status: "undone" });
    await untouched(before, "Film.mp4");
  }, 60_000);

  it("schreibt AV1", async () => {
    await makeLarge(film());
    await converted(film(), { choice: { format: "av1", quality: "small" } });
    expect((await probeFile(film())).streams[0]!.codec_name).toBe("av1");
  }, 60_000);

  it("nimmt HDR10 mit", async () => {
    await run([
      ...["-f", "lavfi", "-i", "testsrc2=d=1:s=320x180:r=25", "-pix_fmt", "yuv420p10le", "-c:v", "libx265", "-x265-params"],
      "log-level=error:lossless=1:hdr10=1:repeat-headers=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:" +
        "master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1):max-cll=1000,400",
      film(),
    ]);
    await converted(film());
    const [video] = (await probeFile(film())).streams as unknown as { color_transfer?: string; pix_fmt?: string }[];
    expect(video).toMatchObject({ color_transfer: "smpte2084", pix_fmt: "yuv420p10le" });
  }, 60_000);

  it("lässt das Original, wenn die neue Datei kaum kleiner wird", async () => {
    // Already encoded harder than "like the original" would do it
    await makeLarge(film(), { picture: ["-c:v", "libx265", "-crf", "45", "-x265-params", "log-level=error"] });
    const before = await fs.readFile(film());
    expect(await convertVideo(film(), options({ choice: { format: "h265", quality: "original" } }))).toMatchObject({
      kept: true,
      reason: expect.stringContaining("convert_kept"),
    });
    await untouched(before);
  }, 60_000);

  it("hört auf, sobald die neue Datei zu groß ist, ohne ffmpeg zu Ende laufen zu lassen", async () => {
    await makeLarge(film());
    const before = await fs.readFile(film());
    expect(before.length).toBeLessThan(4_000_000 / 0.9);
    await stub.mode("grow");
    const began = Date.now();
    expect(await convertVideo(film(), options({ freeSpace: async () => 1e12 }))).toMatchObject({ kept: true });
    expect(Date.now() - began).toBeLessThan(10_000);
    await untouched(before);
  }, 60_000);

  for (const [mode, expected] of [
    ["fail", "Conversion failed!"],
    ["killed", "sample_error_ffmpeg"],
    ["short", "tracks_error_differs|sample_error_ffmpeg"],
    ["nosubs", "number%20of%20subtitle|number of subtitle"],
  ] as const) {
    it(`lässt das Original, wenn etwas schiefgeht (${mode})`, async () => {
      await makeLarge(film());
      const before = await fs.readFile(film());
      await stub.mode(mode);
      await expect(convertVideo(film(), options())).rejects.toThrow(new RegExp(expected));
      await untouched(before);
    }, 60_000);
  }

  it("tauscht nicht, wenn sich die Datei währenddessen geändert hat", async () => {
    await makeLarge(film());
    await stub.mode("change");
    await expect(convertVideo(film(), options())).rejects.toThrow("tracks_refused_changed");
    expect(await listing()).toEqual(["Film.mkv"]);
    expect((await fs.readFile(film(), "latin1")).endsWith("more\n")).toBe(true);
  }, 60_000);

  it("ersetzt keine MKV, die neben der MP4 liegt oder währenddessen auftaucht", async () => {
    await makeLarge(film("Film.mp4"));
    const before = await fs.readFile(film("Film.mp4"));
    await fs.writeFile(film(), "another");
    await expect(convertVideo(film("Film.mp4"), options())).rejects.toThrow("fileops_error_targetExistsAt");
    await fs.rm(film());
    await stub.mode("taken");
    await expect(convertVideo(film("Film.mp4"), options())).rejects.toThrow("fileops_error_targetExistsAt");
    expect(await listing()).toEqual(["Film.mkv", "Film.mp4"]);
    expect(await fs.readFile(film(), "utf8")).toBe("another\n");
    expect((await fs.readFile(film("Film.mp4"))).equals(before)).toBe(true);
  }, 60_000);

  it("fängt ohne genug Platz gar nicht an", async () => {
    await makeLarge(film());
    const before = await fs.readFile(film());
    await expect(convertVideo(film(), options({ freeSpace: async () => 100 * 1024 ** 2 }))).rejects.toThrow("tracks_error_noSpace");
    await untouched(before);
  });

  it("bricht ab, wenn der Platz währenddessen auf 200 MB fällt", async () => {
    await makeLarge(film());
    const before = await fs.readFile(film());
    await stub.mode("hang");
    let free = 10e9;
    const work = convertVideo(film(), options({ freeSpace: async () => free }));
    await expect
      .poll(() =>
        fs.stat(path.join(tmp, "pid")).then(
          () => true,
          () => false,
        ),
      )
      .toBe(true);
    free = 150 * 1024 ** 2;
    await expect(work).rejects.toThrow("tracks_error_noSpace");
    await untouched(before);
  }, 60_000);

  it("lässt nach dem Abbrechen nichts zurück", async () => {
    await makeLarge(film());
    const before = await fs.readFile(film());
    await stub.mode("hang");
    const stop = new AbortController();
    const work = convertVideo(film(), options({ signal: stop.signal, pause: new Pause() }));
    await expect
      .poll(() =>
        fs.stat(path.join(tmp, "pid")).then(
          () => true,
          () => false,
        ),
      )
      .toBe(true);
    stop.abort(new Error("cancelled"));
    await expect(work).rejects.toThrow("cancelled");
    await untouched(before);
  }, 60_000);

  it("hält ffmpeg an und lässt es weiterlaufen", async () => {
    await makeLarge(film());
    const pause = new Pause();
    pause.set(true);
    let done = false;
    const work = convertVideo(film(), options({ pause, stallMs: 2000, tools: { ffmpeg: FFMPEG, ffprobe: FFPROBE } })).then(() => {
      done = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(done).toBe(false);
    pause.set(false);
    await work;
    expect(done).toBe(true);
  }, 60_000);

  it("fasst Spuren mit genauerer Sprache als dem alten Feld nicht an, mit gleicher schon", async () => {
    for (const [precise, refused] of [
      ["pt-BR", true],
      ["de", false],
    ] as const) {
      await makeLarge(film());
      editMkv(film(), (find) => {
        const sound = find(0x1654ae6b).kids!.filter((k) => k.id === 0xae)[1]!;
        sound.kids = [...sound.kids!.filter((k) => k.id !== 0x22b59d), text(0x22b59d, precise)];
      });
      const work = convertVideo(film(), options());
      if (refused) await expect(work).rejects.toThrow("convert_refused_languages");
      else expect(await work).toMatchObject({ kept: false });
      for (const name of await listing()) await fs.rm(film(name));
    }
  }, 60_000);

  it("fasst Verknüpfungen, unlesbare und verschachtelte Bilder nicht an", async () => {
    await makeLarge(film("Echt.mkv"));
    await fs.symlink(film("Echt.mkv"), film());
    await expect(convertVideo(film(), options())).rejects.toThrow("tracks_refused_symlink");
    await fs.rm(film());
    await fs.writeFile(film(), "not a video at all");
    await expect(convertVideo(film(), options())).rejects.toThrow("sample_refused_damaged");
    await run([
      "-f",
      "lavfi",
      "-i",
      "testsrc2=d=1:s=320x180:r=25",
      "-c:v",
      "mpeg2video",
      "-flags",
      "+ilme+ildct",
      "-field_order",
      "tt",
      film(),
    ]);
    await expect(convertVideo(film(), options())).rejects.toThrow("sample_refused_interlaced");
    await run(["-f", "lavfi", "-i", "testsrc2=d=1:s=320x180:r=25", "-c:v", "libx264", film("HDR10+ Film.mkv")]);
    await expect(convertVideo(film("HDR10+ Film.mkv"), options())).rejects.toThrow("sample_refused_hdr10plus");
  }, 60_000);
});

describe("Absturz beim Tausch mit neuem Namen", () => {
  const old = () => film("Film.mp4");
  const part = () => conversionPartOf(old());
  const backup = () => backupNameOf(old(), 1);
  const step = () => ({ file: old(), part: part(), backup: backup(), size: 3, to: film() });
  const recover = () => recoverReplace(step());

  it("nur notiert: die halbe Datei verschwindet", async () => {
    await fs.writeFile(old(), "the old one");
    await fs.writeFile(part(), "new");
    expect(await recover()).toEqual({ done: true });
    expect(await listing()).toEqual(["Film.mp4"]);
  });

  it("die Sicherung ist verknüpft, die neue Datei noch nicht benannt: es bleibt beim Alten", async () => {
    await fs.writeFile(old(), "the old one");
    await fs.writeFile(part(), "new");
    await fs.link(old(), backup());
    expect(await recover()).toEqual({ done: true });
    expect(await listing()).toEqual(["Film.mp4"]);
  });

  it("die neue Datei ist benannt, der alte Name noch da: fertig", async () => {
    await fs.writeFile(old(), "the old one");
    await fs.writeFile(film(), "new");
    await fs.link(old(), backup());
    expect((await recover()).record).toMatchObject({ from: old(), to: film(), backup: backup(), size: 3 });
    expect(await listing()).toEqual(["Film.mkv", path.basename(backup())]);
  });

  it("beiseite gelegt, aber noch nicht benannt: der alte Name kommt zurück", async () => {
    await fs.writeFile(backup(), "the old one");
    await fs.writeFile(part(), "new");
    expect(await recover()).toEqual({ done: true });
    expect(await listing()).toEqual(["Film.mp4"]);
  });

  it("unter dem neuen Namen liegt eine andere Datei: sie bleibt, das Original auch", async () => {
    await fs.writeFile(old(), "the old one");
    await fs.writeFile(film(), "somebody else's");
    await fs.link(old(), backup());
    await recover();
    expect(await listing()).toEqual(["Film.mkv", "Film.mp4"]);
  });

  it("nichts zu finden (Laufwerk fehlt): später noch einmal", async () => {
    expect(await recover()).toEqual({ done: false });
  });
});
