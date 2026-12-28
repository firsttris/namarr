import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { msg } from "../src/i18n.ts";
import { compareSeason, pairs, shared, verdict } from "../src/intro/compare.ts";
import { findSegments, fingerprintFile, INTRO_LIMITS } from "../src/intro/index.ts";
import { scanChapters, writeChapters } from "../src/tracks/index.ts";
import { changed, join, music, print, talk, toFile } from "./intro-sound.ts";
import { FFMPEG, FFPROBE, hasFfmpeg, probeAll } from "./tracks-helpers.ts";

const THEME = music(1, 30);
/** An episode: `before` seconds of its own, the theme, then more of its own. */
const episode = (n: number, before: number, theme = THEME, after = 60) =>
  join(talk(100 + n, before), theme, talk(200 + n, after / 2), music(300 + n, after / 2));

const season = (sounds: Float32Array[]) => compareSeason(sounds.map(print), { limits: INTRO_LIMITS });

function near(found: { start: number; end: number } | undefined, start: number, end: number) {
  expect(found).toBeDefined();
  expect(Math.abs(found!.start - start)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(found!.end - end)).toBeLessThanOrEqual(1.5);
}

describe("Vorspann im Vergleich der Folgen einer Staffel", { timeout: 30_000 }, () => {
  it("findet ihn auch, wenn er in jeder Folge zu anderer Zeit beginnt (Cold Open)", async () => {
    const before = [0, 12, 37, 61, 25];
    const found = await season(before.map((b, n) => episode(n, b)));
    for (const [n, f] of found.entries()) {
      near(f, before[n]!, before[n]! + 30);
      expect(f!.sure).toBe(true);
    }
  });

  it("bleibt bei anderer Lautstärke und Rauschen dabei", async () => {
    const found = await season([
      episode(0, 10),
      changed(episode(1, 30), { gain: 0.25, seed: 1 }),
      changed(episode(2, 20), { noise: 0.02, seed: 2 }),
      changed(episode(3, 5), { gain: 1.7, noise: 0.01, seed: 3 }),
    ]);
    for (const [n, start] of [10, 30, 20, 5].entries()) near(found[n], start, start + 30);
  });

  it("meldet für eine Folge ohne Vorspann nichts", async () => {
    const found = await season([episode(0, 10), episode(1, 30), episode(2, 0), join(talk(900, 60), music(901, 40)), episode(4, 15)]);
    expect(found[3]).toBeUndefined();
    near(found[0], 10, 40);
  });

  it("findet nichts, wo die Folgen nichts teilen", async () => {
    const found = await season([0, 1, 2, 3, 4].map((n) => join(talk(n, 40), music(n + 10, 40), talk(n + 20, 20))));
    expect(found).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it("hält ein kurzes Studio-Logo nicht für den Vorspann", async () => {
    const logo = music(50, 8);
    const found = await season([0, 1, 2, 3].map((n) => join(logo, talk(n, 50), music(n + 10, 30))));
    expect(found).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("ist bei einem langen Stück ganz am Anfang nicht sicher: es kann ein Logo sein", async () => {
    const logo = music(51, 19);
    const found = await season([0, 1, 2, 3].map((n) => join(logo, talk(n, 50), music(n + 10, 30))));
    for (const f of found) expect(f?.sure ?? false).toBe(false);
  });

  it("erkennt beide Vorspanne, wenn er mitten in der Staffel wechselt", async () => {
    const other = music(2, 25);
    const found = await season([0, 1, 2, 3, 4, 5, 6, 7].map((n) => episode(n, 10 + n * 3, n < 4 ? THEME : other)));
    for (const [n, f] of found.entries()) near(f, 10 + n * 3, 10 + n * 3 + (n < 4 ? 30 : 25));
  });

  it("ist bei nur zwei Folgen nie sicher", async () => {
    const found = await season([episode(0, 10), episode(1, 20)]);
    near(found[0], 10, 40);
    expect(found.map((f) => f!.sure)).toEqual([false, false]);
  });

  it("meldet nichts, wo nur eine von vielen Folgen dasselbe Stück hat", async () => {
    const found = await season([episode(0, 10), episode(1, 20), ...[2, 3, 4, 5].map((n) => join(talk(n, 90), music(n + 40, 30)))]);
    expect(found).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
  });

  it("macht aus zwei gleichen Dateien keinen Vorspann", async () => {
    const same = episode(0, 40, THEME, 200);
    const found = await season([same, same]);
    expect(found).toEqual([undefined, undefined]);
  });

  it("vergleicht Stille nicht mit Stille", async () => {
    const quiet = new Float32Array(8000 * 40);
    const found = await shared(print(join(quiet, talk(1, 30))), print(join(quiet, talk(2, 30))));
    expect(found).toEqual([]);
  });

  it("hört beim Abbrechen auf", async () => {
    const stop = new AbortController();
    const going = compareSeason([episode(0, 10), episode(1, 20), episode(2, 5)].map(print), {
      limits: INTRO_LIMITS,
      signal: stop.signal,
      onPair: () => stop.abort(),
    });
    await expect(going).rejects.toThrow();
  });

  it("vergleicht in einer langen Staffel nur die Nachbarn", () => {
    expect(pairs(10)).toHaveLength(45);
    expect(pairs(60).length).toBeLessThan(60 * 9);
  });

  it("nimmt ein Stück nicht, das länger ist, als ein Vorspann sein kann", () => {
    const sightings = [1, 2, 3].map((partner) => ({ partner, span: [0, 400] as [number, number], bits: 1 }));
    expect(verdict(sightings, 3, INTRO_LIMITS)).toBeUndefined();
  });
});

describe.skipIf(!hasFfmpeg)("aus echten Dateien", { timeout: 60_000 }, () => {
  let dir: string;
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-intro-"));
  });
  afterAll(() => fs.rm(dir, { recursive: true, force: true }));

  const end = music(3, 30);
  const full = (n: number, before: number) => join(episode(n, before, THEME, 90), talk(400 + n, 10), end);

  it("findet Vorspann und Abspann über verschiedene Codecs hinweg", { timeout: 60_000 }, async () => {
    const codecs = [
      { codec: "aac", rate: 48000 },
      { codec: "libopus", rate: 48000 },
      { codec: "libmp3lame", rate: 44100 },
      { codec: "ac3", rate: 48000 },
    ];
    const before = [8, 22, 0, 40];
    const files = await Promise.all(
      codecs.map((c, n) => toFile(path.join(dir, `e${n}.mkv`), changed(full(n, before[n]!), { gain: n === 1 ? 0.4 : 1 }), c)),
    );
    const shares: number[] = [];
    const found = await findSegments(files, { ffmpeg: FFMPEG, ffprobe: FFPROBE, onProgress: (s) => shares.push(s) });
    for (const [n, f] of found.entries()) {
      near(f.intro, before[n]!, before[n]! + 30);
      // Theme, own scenes, the end music up to the end
      near(f.credits, before[n]! + 30 + 100, before[n]! + 160);
      expect(f.credits!.end).toBe(f.duration && Math.round(f.duration * 10) / 10);
    }
    expect(shares).toEqual([...shares].sort((a, b) => a - b));
    expect(shares.at(-1)).toBeCloseTo(1);
  });

  it("sagt je Datei, was sich nicht anhören ließ, und findet den Rest", { timeout: 60_000 }, async () => {
    const files = await Promise.all([0, 1, 2].map((n) => toFile(path.join(dir, `b${n}.mkv`), episode(n, 10 + n))));
    await fs.writeFile(path.join(dir, "kaputt.mkv"), "no video");
    const found = await findSegments([...files, path.join(dir, "kaputt.mkv")], { ffmpeg: FFMPEG, ffprobe: FFPROBE });
    expect(found[3]!.error).toBeDefined();
    near(found[0]!.intro, 10, 40);
  });

  it("sagt, dass ffmpeg fehlt", async () => {
    const file = await toFile(path.join(dir, "c.mkv"), episode(1, 3));
    await expect(fingerprintFile(file, { seconds: 10, ffmpeg: path.join(dir, "no-ffmpeg") })).rejects.toThrow(/intro_error_noFfmpeg/);
  });

  it("bricht das Dekodieren ab", async () => {
    const file = await toFile(path.join(dir, "d.mkv"), episode(1, 3));
    const stop = new AbortController();
    const going = fingerprintFile(file, { seconds: 90, ffmpeg: FFMPEG, signal: stop.signal });
    stop.abort();
    await expect(going).rejects.toThrow();
  });
});

describe.skipIf(!hasFfmpeg)("sicher nur, wenn nichts dagegen spricht", { timeout: 120_000 }, () => {
  let dir: string;
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-intro-sure-"));
  });
  afterAll(() => fs.rm(dir, { recursive: true, force: true }));
  const find = async (name: string, sounds: Float32Array[]) =>
    findSegments(await Promise.all(sounds.map((s, n) => toFile(path.join(dir, `${name}${n}.mkv`), s))), {
      ffmpeg: FFMPEG,
      ffprobe: FFPROBE,
    });

  it("hält den Abspann kurzer Folgen nicht für den Vorspann", async () => {
    const end = music(3, 25);
    const found = await find(
      "k",
      [0, 1, 2, 3].map((n) => join(talk(100 + n, 70 + 5 * n), music(300 + n, 50), end)),
    );
    expect(found.map((f) => f.intro)).toEqual([undefined, undefined, undefined, undefined]);
    for (const f of found) expect(f.credits).toBeDefined();
  });

  it("nennt den Abspann einer Folge von gut drei Minuten nicht Vorspann", async () => {
    const found = await find(
      "d",
      [0, 1, 2, 3].map((n) => join(talk(100 + n, 90 + 3 * n), music(300 + n, 60), music(3, 45))),
    );
    expect(found.map((f) => f.intro)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("hört weiter, wenn der Vorspann über das angehörte Stück hinausgeht", async () => {
    const before = [10, 25, 40, 150];
    const found = await find(
      "w",
      before.map((b, n) => join(talk(100 + n, b), music(1, 60), talk(200 + n, 440 - b))),
    );
    for (const [n, { intro }] of found.entries()) {
      near(intro, before[n]!, before[n]! + 60);
      expect(intro!.sure).toBe(true);
    }
  });

  it("ist nicht sicher, wenn auch weiteres Hören das Ende nicht zeigt", async () => {
    // 300 s long, so never more than 150 s from the start: the last opening runs from 120 to 180
    const before = [10, 25, 40, 120];
    const found = await find(
      "h",
      before.map((b, n) => join(talk(100 + n, b), music(1, 60), talk(200 + n, 240 - b))),
    );
    expect(found[3]!.intro?.sure ?? false).toBe(false);
    for (const [n, { intro }] of found.entries()) if (intro?.sure) expect(Math.abs(intro.end - (before[n]! + 60))).toBeLessThan(2);
  });

  it("ist beim Abspann nicht sicher, wenn nach dem gemeinsamen Stück noch über eine Minute Handlung kommt", async () => {
    const found = await find(
      "s",
      [0, 1, 2, 3, 4].map((n) => join(talk(100 + n, 300 + 9 * n), music(3, 60), talk(200 + n, 80))),
    );
    for (const { credits } of found) expect(credits?.sure ?? false).toBe(false);
  });

  it("ist nicht sicher, wenn die Folgen zwei verschiedene Stücke teilen, und nennt beide", async () => {
    const found = await find(
      "z",
      [0, 1, 2, 3, 4].map((n) => join(music(1, 30), talk(100 + n, 30 + 9 * n), talk(50, 45), talk(200 + n, 300))),
    );
    for (const [n, { intro }] of found.entries()) {
      expect(intro!.sure).toBe(false);
      const both = [intro!, intro!.other!].sort((a, b) => a.start - b.start);
      near(both[0], 0, 30);
      near(both[1], 60 + 9 * n, 105 + 9 * n);
    }
  });
});

describe.skipIf(!hasFfmpeg)("Zeiten des Players", { timeout: 120_000 }, () => {
  let dir: string;
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-intro-clock-"));
  });
  afterAll(() => fs.rm(dir, { recursive: true, force: true }));
  const at = [10, 25, 40];
  const ff = (...args: string[]) => execFileSync(FFMPEG, ["-v", "error", "-y", ...args]);
  /** Three episodes of 140 s with picture; `audioAt`: the sound begins later, `gap`: 6 s are missing after 5 s. */
  async function season(name: string, { more = [] as string[], audioAt = 0, gap = false } = {}) {
    const files: string[] = [];
    for (const [n, before] of at.entries()) {
      const sound = join(talk(100 + n, before), music(1, 30), talk(200 + n, 60), music(300 + n, 40));
      const plain = await toFile(path.join(dir, `${name}-p${n}.mkv`), sound);
      const file = path.join(dir, `${name}${n}.mkv`);
      ff(
        ...["-f", "lavfi", "-i", "testsrc=d=140:s=64x48:r=5", "-itsoffset", String(audioAt), "-i", plain, "-map", "0", "-map", "1"],
        ...["-c:v", "libx264", "-pix_fmt", "yuv420p"],
        ...(gap ? ["-af", "asetpts=PTS+if(gte(T\\,5)\\,6/TB\\,0)", "-c:a", "aac"] : ["-c:a", "copy"]),
        ...more,
        file,
      );
      files.push(file);
    }
    return { files, found: await findSegments(files, { ffmpeg: FFMPEG, ffprobe: FFPROBE }) };
  }
  const starts = (found: { intro?: { start: number } }[], later: number) => {
    for (const [n, f] of found.entries()) expect(Math.abs(f.intro!.start - (at[n]! + later)), `${n}: ${f.intro!.start}`).toBeLessThan(2);
  };

  it("rechnet mit, dass der Ton später beginnt als das Bild", async () => {
    starts((await season("late", { audioAt: 4 })).found, 4);
  });

  it("rechnet mit, dass im Ton ein Stück fehlt", async () => {
    starts((await season("gap", { gap: true })).found, 6);
  });

  it("nennt die Zeiten des Players, wenn die Uhr der Datei nicht bei null beginnt, und schreibt die der Datei", async () => {
    const { files, found } = await season("off", { more: ["-output_ts_offset", "20", "-avoid_negative_ts", "disabled"] });
    starts(found, 0);
    // The sound is the longest stream: 140, 155 and 170 s
    for (const [n, f] of found.entries()) expect(Math.abs(f.duration! - (140 + 15 * n))).toBeLessThan(1);
    const { seen, duration } = await scanChapters(files[0]!, { ffprobe: FFPROBE });
    expect(Math.abs(duration! - 140)).toBeLessThan(1);
    await writeChapters(files[0]!, { intro: found[0]!.intro, credits: { start: 110, end: 140 }, seen, tools: { ffprobe: FFPROBE } });
    const chapters = (await probeAll(files[0]!)).chapters as unknown as { start_time: string; tags: { title: string } }[];
    const startOf = (title: string) => Number(chapters.find((c) => c.tags.title === title)!.start_time);
    expect(Math.abs(startOf("Opening") - (20 + found[0]!.intro!.start))).toBeLessThan(0.2);
    expect(Math.abs(startOf("Ending") - 130)).toBeLessThan(0.2);
    expect((await scanChapters(files[0]!, { ffprobe: FFPROBE })).starts.at(-1)).toBeCloseTo(110, 0);
  });

  it("sagt bei einer Datei ohne Angabe der Laufzeit genau das", async () => {
    const file = path.join(dir, "open.mkv");
    await fs.writeFile(file, execFileSync(FFMPEG, ["-v", "error", "-f", "lavfi", "-i", "sine=d=30", "-c:a", "aac", "-f", "matroska", "-"]));
    const [found] = await findSegments([file], { ffmpeg: FFMPEG, ffprobe: FFPROBE });
    expect(found!.error).toBe(msg("intro_error_noDuration"));
    await expect(scanChapters(file, { ffprobe: FFPROBE })).rejects.toThrow(msg("intro_error_noDuration"));
  });
});
