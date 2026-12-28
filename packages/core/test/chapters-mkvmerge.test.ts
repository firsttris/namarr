import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scanChapters, writeChapters } from "../src/tracks/index.ts";
import { FFMPEG, FFPROBE, hasFfmpeg, probeAll } from "./tracks-helpers.ts";
import { ffmpeg } from "./tracks-mkv.ts";

/** Files as the real mkvmerge writes them, judged by mkvextract, mkvmerge and ffmpeg; skipped without mkvtoolnix. */
const has = (() => {
  try {
    execFileSync("mkvmerge", ["--version"], { stdio: "ignore" });
    execFileSync("mkvextract", ["--version"], { stdio: "ignore" });
    execFileSync("mkvinfo", ["--version"], { stdio: "ignore" });
    return hasFfmpeg;
  } catch {
    return false;
  }
})();
let dir: string;
const at = (f: string) => path.join(dir, f);
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-chapters-mkvmerge-"));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

async function merged(more: string[] = []) {
  ffmpeg("-f", "lavfi", "-i", "testsrc=d=90:s=160x120:r=24", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "24", at("v.h264"));
  ffmpeg("-f", "lavfi", "-i", "sine=f=300:d=90:r=48000", "-c:a", "ac3", at("a.ac3"));
  const file = at("Film.mkv");
  execFileSync("mkvmerge", ["-q", "-o", file, ...more, at("v.h264"), "--language", "0:de", at("a.ac3")]);
  return file;
}
const frames = (file: string, seek = 0) =>
  execFileSync(FFMPEG, [
    ...["-v", "error", "-xerror", ...(seek ? ["-ss", `${seek}`] : []), "-copyts", "-i", file, "-map", "0", "-c", "copy"],
    ...["-f", "framecrc", "-"],
  ])
    .toString()
    .split("\n")
    .filter((l) => !l.startsWith("#"))
    .join("\n");
const chapters = (file: string) => execFileSync("mkvextract", [file, "chapters", "-s", "-"]).toString();

async function write(file: string) {
  const { seen } = await scanChapters(file, { ffprobe: FFPROBE });
  return writeChapters(file, { intro: { start: 10, end: 40 }, credits: { start: 75, end: 90 }, seen, tools: { ffprobe: FFPROBE } });
}

describe.skipIf(!has)("Kapitel in Dateien von mkvmerge", { timeout: 60_000 }, () => {
  it.each([
    ["ohne Kapitel", []],
    ["mit Kapiteln", ["--chapters", "given.txt"]],
    ["mit Kapiteln am Ende und ohne Platz vorn", ["--no-cues", "--chapters", "given.txt"]],
  ])("%s: mkvextract liest sie, und Bild, Ton und Sprünge bleiben", async (_, more) => {
    await fs.writeFile(
      at("given.txt"),
      "CHAPTER01=00:00:00.000\nCHAPTER01NAME=Teil eins\nCHAPTER02=00:01:00.000\nCHAPTER02NAME=Teil zwei\n",
    );
    const file = await merged(more.map((a) => (a === "given.txt" ? at(a) : a)));
    const before = { all: frames(file), jumped: frames(file, 70) };
    await write(file);
    expect({ all: frames(file), jumped: frames(file, 70) }).toEqual(before);
    const written = chapters(file);
    expect(written).toContain("CHAPTER01");
    for (const name of ["Opening", "Ending", ...(more.length ? ["Teil eins", "Teil zwei"] : ["Cold Open"])])
      expect(written).toContain(name);
    // mkvmerge takes the file whole
    execFileSync("mkvmerge", ["-q", "-o", at("again.mkv"), file]);
    expect(chapters(at("again.mkv"))).toContain("Opening");
  });

  it("setzt nie zwei Kapitel an denselben Anfang: mkvinfo und ffmpeg sehen alle", async () => {
    await fs.writeFile(
      at("given.txt"),
      "CHAPTER01=00:00:00.000\nCHAPTER01NAME=Teil eins\nCHAPTER02=00:00:10.000\nCHAPTER02NAME=Teil zwei\n",
    );
    const file = await merged(["--chapters", at("given.txt")]);
    const { seen } = await scanChapters(file, { ffprobe: FFPROBE });
    await writeChapters(file, { intro: { start: 10.4, end: 40 }, seen, tools: { ffprobe: FFPROBE } });
    const info = execFileSync("mkvinfo", [file]).toString();
    const starts = [...info.matchAll(/Chapter time start: (\S+)/g)].map((m) => m[1]);
    expect(starts).toHaveLength(4);
    expect(new Set(starts).size).toBe(4);
    const names = (await probeAll(file)).chapters.map((c) => c.tags?.title);
    expect(names).toEqual(["Teil eins", "Teil zwei", "Opening", "Episode"]);
  });
});
