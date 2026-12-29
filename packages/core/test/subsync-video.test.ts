import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inspectVideo, type MediaInfo, probeVerdict } from "../src/scanner/inspect.ts";
import { PCM_RATE } from "../src/subsync/signal.ts";
import { VideoSpeech } from "../src/subsync/video.ts";
import { type Film, makeFilm, random, voices } from "./subsync-film.ts";

const has = (program: string, args: string[]) => {
  try {
    return execFileSync(program, args, { stdio: "pipe" }).toString();
  } catch {
    return "";
  }
};
// Speech needs ffmpeg's flite voices; not every build has them
const able = has("ffmpeg", ["-hide_banner", "-filters"]).includes("flite") && has("ffprobe", ["-version"]) !== "";

const srtTime = (ms: number) => new Date(ms).toISOString().slice(11, 23).replace(".", ",");
const srt = (cues: Film["cues"]) => cues.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join("\n");

describe.skipIf(!able)("Untertitel zu einer echten Videodatei", () => {
  let dir: string;
  let film: Film;
  let soundOnly: MediaInfo;
  let subtitled: MediaInfo;
  const file = (name: string) => path.join(dir, name);

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-subsync-"));
    const run = (args: string[]) => execFileSync("ffmpeg", args, { maxBuffer: 1 << 28, stdio: "pipe" });
    film = makeFilm(voices(run), "shifted", random(8), 8);
    await fs.writeFile(file("sound.raw"), new Uint8Array(film.pcm.buffer));
    await fs.writeFile(file("inside.srt"), srt(film.inside));
    const input = ["-f", "s16le", "-ar", `${PCM_RATE}`, "-ac", "1", "-i", file("sound.raw")];
    const picture = ["-f", "lavfi", "-i", "color=black:s=32x32:r=1", "-shortest", "-c:v", "libx264", "-c:a", "ac3"];
    run(["-v", "error", ...input, ...picture, file("sound.mkv")]);
    run(["-v", "error", "-i", file("sound.mkv"), "-i", file("inside.srt"), "-map", "0", "-map", "1", "-c", "copy", "-metadata:s:s:0", "language=eng", file("subtitled.mkv")]); // biome-ignore format: one command
    const media = async (name: string) => (await inspectVideo(file(name), (f) => probeVerdict(f)))!;
    soundOnly = await media("sound.mkv");
    subtitled = await media("subtitled.mkv");
  }, 120_000);
  afterAll(() => fs.rm(dir, { recursive: true, force: true }));

  it("hört auf die Tonspur", async () => {
    const found = await new VideoSpeech("ffmpeg", file("sound.mkv"), soundOnly).compare(film.cues, "de");
    expect(found.reference).toEqual({ kind: "audio" });
    expect(["fits", "offset"]).toContain(found.verdict);
    expect(film.fits(found.shift)).toBe(true);
  }, 60_000);

  it("beginnt die Tonspur später als das Bild, zählt das mit", async () => {
    // The sound starts 5 s after the picture, as in many recordings and remuxes; the subtitle belongs 5 s later too
    const run = (args: string[]) => execFileSync("ffmpeg", args, { stdio: "pipe" });
    run(["-v", "error", "-f", "lavfi", "-i", "color=black:s=32x32:r=25:d=600", "-c:v", "libx264", file("picture.mkv")]);
    run(["-v", "error", "-i", file("picture.mkv"), "-itsoffset", "5", "-i", file("sound.mkv"), "-map", "0:v", "-map", "1:a", "-c", "copy", file("delayed.mkv")]); // biome-ignore format: one command
    const media = (await inspectVideo(file("delayed.mkv"), (f) => probeVerdict(f)))!;
    const fitting = film.cues.map((c) => ({ ...c, start: c.start + film.truth.offsetMs + 5000, end: c.end + film.truth.offsetMs + 5000 }));
    const found = await new VideoSpeech("ffmpeg", file("delayed.mkv"), media).compare(fitting, "de");
    expect(found).toMatchObject({ verdict: "fits", shift: { offsetMs: 0 } });
  }, 60_000);

  it("hört eine Lücke in der Tonspur mit", async () => {
    // 20 s in the middle without any audio packets: players keep the time, so must the check
    const run = (args: string[]) => execFileSync("ffmpeg", args, { stdio: "pipe" });
    const half = Math.round(film.cues[Math.floor(film.cues.length / 2)]!.start / 1000);
    run(["-v", "error", "-i", file("sound.mkv"), "-c:v", "copy", "-bsf:a", `noise=drop='gt(pts*tb,${half})*lt(pts*tb,${half + 20})'`, "-c:a", "copy", file("gap.mkv")]); // biome-ignore format: one command
    const media = (await inspectVideo(file("gap.mkv"), (f) => probeVerdict(f)))!;
    const found = await new VideoSpeech("ffmpeg", file("gap.mkv"), media).compare(film.cues, "de");
    expect(["fits", "offset"]).toContain(found.verdict);
    expect(film.fits(found.shift)).toBe(true);
  }, 60_000);

  it("ist in 5.1 der mittlere Kanal stumm, hört es auf alle", async () => {
    const run = (args: string[]) => execFileSync("ffmpeg", args, { stdio: "pipe" });
    const layout = "pan=5.1|FL=c0|FR=c0|FC=0*c0|LFE=0*c0|BL=c0|BR=c0";
    // Matroska does not say the layout: ffprobe has to decode a packet of the sound, and looks for one in the first 5 s only.
    // While the sound is encoded slowly, ffmpeg otherwise writes more than that of the copied picture ahead of it.
    run(["-v", "error", "-i", file("sound.mkv"), "-c:v", "copy", "-af", layout, "-c:a", "ac3", "-max_interleave_delta", "0", file("surround.mkv")]); // biome-ignore format: one command
    const media = (await inspectVideo(file("surround.mkv"), (f) => probeVerdict(f)))!;
    expect(media.audio[0]!.channelLayout).toMatch(/^5\.1/);
    const found = await new VideoSpeech("ffmpeg", file("surround.mkv"), media).compare(film.cues, "de");
    expect(film.fits(found.shift)).toBe(true);
  }, 60_000);

  it("sagt, dass ein Video keinen Ton hat", async () => {
    const found = await new VideoSpeech("ffmpeg", file("sound.mkv"), { ...soundOnly, audio: [] }).compare(film.cues);
    expect(found).toMatchObject({ verdict: "unknown", reference: { kind: "none" } });
  });

  it("nimmt einen passenden Untertitel im Video, auch in anderer Sprache", async () => {
    const found = await new VideoSpeech("ffmpeg", file("subtitled.mkv"), subtitled).compare(film.cues, "de");
    expect(found.reference).toEqual({ kind: "subtitle", language: "en" });
    expect(film.fits(found.shift)).toBe(true);
  }, 60_000);

  it("sagt, dass ffmpeg die Datei nicht lesen konnte", async () => {
    await fs.writeFile(file("kaputt.mkv"), "kein Video");
    const speech = new VideoSpeech("ffmpeg", file("kaputt.mkv"), soundOnly);
    await expect(speech.compare(film.cues)).rejects.toThrow("subsync_error_read");
  });
});
