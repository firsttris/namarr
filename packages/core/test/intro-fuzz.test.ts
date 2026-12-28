import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { compareSeason } from "../src/intro/compare.ts";
import { findSegments, INTRO_LIMITS, type Segment } from "../src/intro/index.ts";
import { changed, join, music, print, seeded, talk, toFile } from "./intro-sound.ts";
import { FFMPEG, FFPROBE, hasFfmpeg } from "./tracks-helpers.ts";

/** More of them by hand (`INTRO_SEEDS=16`): each one is much sound to make, and in CI other tests wait for it. */
const SEEDS = Number(process.env.INTRO_SEEDS) || 4;

/**
 * Seasons made at random: openings of any length at any time, episodes without one, logos, a sting before a recap, a
 * piece of score that comes back, noise and other volumes. The seeds are fixed.
 */
function season(seed: number) {
  const random = seeded(seed * 7 + 3);
  const int = (from: number, to: number) => from + Math.floor(random() * (to - from + 1));
  const count = int(3, 10);
  const length = int(18, 80);
  const theme = music(seed * 100 + 1, length);
  const hasTheme = random() > 0.15;
  const logo = random() < 0.3 ? music(seed * 100 + 2, int(4, 12)) : undefined;
  const sting = random() < 0.3 ? music(seed * 100 + 3, int(3, 8)) : undefined;
  const score = music(seed * 100 + 4, int(8, 22));
  const cold = random() < 0.6;
  const noise = random() < 0.5 ? random() * 0.02 : 0;
  const truth: ([number, number] | undefined)[] = [];
  const sounds = Array.from({ length: count }, (_, e) => {
    const parts: Float32Array[] = [];
    let at = 0;
    const add = (part: Float32Array) => {
      parts.push(part);
      at += part.length / 8000;
    };
    const own = seed * 1000 + e * 9;
    if (logo) add(logo);
    if (sting) {
      add(sting);
      add(talk(own + 1, int(10, 30)));
    }
    if (cold) add(talk(own + 2, int(0, 90)));
    if (hasTheme && random() >= 0.12) {
      truth.push([at, at + length]);
      add(theme);
    } else truth.push(undefined);
    add(talk(own + 3, int(20, 40)));
    if (random() < 0.3) add(score);
    add(music(own + 4, int(15, 30)));
    add(talk(own + 5, int(20, 40)));
    return changed(join(...parts), { gain: 0.4 + random(), noise, seed: seed + e });
  });
  // A logo right before the opening is part of what is skipped
  return { sounds, truth, logo: logo && !cold && !sting ? logo.length / 8000 : 0 };
}

describe("Zufällige Staffeln", () => {
  it("findet fast jeden Vorspann und ist nie bei einem falschen sicher", { timeout: 180_000 }, async () => {
    let [with_, hit, sure, wrongSure] = [0, 0, 0, 0];
    for (let seed = 100; seed < 100 + SEEDS; seed++) {
      const { sounds, truth, logo } = season(seed);
      const found = await compareSeason(sounds.map(print), { limits: INTRO_LIMITS });
      for (const [e, f] of found.entries()) {
        const want = truth[e];
        const ok = f && want && Math.abs(f.end - want[1]) <= 2 && f.start <= want[0] + 2 && f.start >= want[0] - 2 - logo;
        if (want) with_++;
        if (ok) hit++;
        if (ok && f.sure) sure++;
        if (!ok && f?.sure) wrongSure++;
      }
    }
    expect(wrongSure).toBe(0);
    expect(hit / with_).toBeGreaterThanOrEqual(0.97);
    expect(sure / with_).toBeGreaterThanOrEqual(0.6);
  });
});

/**
 * Seasons as files, hard in the ways that once made a wrong "sure": short episodes (the end credits lie within reach
 * of the beginning), cold opens longer than what is listened to at first, a second clip that all episodes share, sound
 * that starts later than the picture, and a clock that does not start at zero. What is right is known from how each
 * file was put together, in seconds from its start.
 */
function hardSeason(seed: number) {
  const random = seeded(seed * 13 + 1);
  const int = (from: number, to: number) => from + Math.floor(random() * (to - from + 1));
  const count = int(3, 5);
  const short = random() < 0.5;
  const theme = music(seed * 100 + 1, int(20, short ? 45 : 70));
  const hasTheme = random() > 0.2;
  const clip = hasTheme && random() < 0.35 ? talk(seed * 100 + 2, int(20, 50)) : undefined;
  const ending = random() < 0.6 ? music(seed * 100 + 3, int(20, 40)) : undefined;
  const late = random() < 0.3 ? int(2, 8) : 0;
  const clock = !late && random() < 0.3 ? int(5, 90) : 0;
  const episodes = Array.from({ length: count }, (_, e) => {
    const parts: Float32Array[] = [];
    let at = 0;
    const add = (part: Float32Array) => {
      parts.push(part);
      const from = at + late;
      at += part.length / 8000;
      return [from, at + late] as const;
    };
    const own = seed * 1000 + e * 9;
    add(talk(own + 1, short ? int(5, 90) : int(5, 230)));
    const intro = hasTheme ? add(theme) : undefined;
    add(talk(own + 2, int(10, 20)));
    const shared = clip ? add(clip) : undefined;
    add(talk(own + 3, short ? int(20, 60) : int(150, 260)));
    const credits = ending ? add(ending) : undefined;
    return { sound: join(...parts), intro, credits, clip: shared, length: at + late };
  });
  return { episodes, late, clock };
}

const right = (found: { start: number; end: number } | undefined, want: readonly [number, number] | undefined) =>
  Boolean(found && want && Math.abs(found.start - want[0]) <= 2 && Math.abs(found.end - want[1]) <= 2);

describe.skipIf(!hasFfmpeg)("Zufällige Staffeln als Dateien, schwerer", () => {
  it("ist nie bei einem falschen Vorspann oder Abspann sicher", { timeout: 600_000 }, async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-intro-hard-"));
    const count = { intros: 0, found: 0, sure: 0, credits: 0, sureCredits: 0 };
    const wrong: string[] = [];
    const missed: string[] = [];
    try {
      for (let seed = 500; seed < 500 + SEEDS; seed++) {
        const { episodes, late, clock } = hardSeason(seed);
        const files = await Promise.all(
          episodes.map(async ({ sound, length }, e) => {
            const plain = await toFile(path.join(dir, `${seed}-${e}-p.mkv`), sound);
            if (!late && !clock) return plain;
            const file = path.join(dir, `${seed}-${e}.mkv`);
            execFileSync(FFMPEG, [
              ...["-v", "error", "-y"],
              ...(late
                ? [
                    "-f",
                    "lavfi",
                    "-i",
                    `testsrc=d=${Math.round(length)}:s=64x48:r=5`,
                    "-itsoffset",
                    String(late),
                    "-i",
                    plain,
                    "-map",
                    "0",
                    "-map",
                    "1",
                  ]
                : ["-i", plain]),
              ...(late ? ["-c:v", "libx264", "-pix_fmt", "yuv420p"] : []),
              ...["-c:a", "copy", ...(clock ? ["-output_ts_offset", String(clock), "-avoid_negative_ts", "disabled"] : []), file],
            ]);
            return file;
          }),
        );
        const found = await findSegments(files, { ffmpeg: FFMPEG, ffprobe: FFPROBE });
        for (const [e, f] of found.entries()) {
          const want = episodes[e]!;
          const check = (kind: "intro" | "credits", got: Segment | undefined) => {
            // Without credits of their own, a clip they share close to the end cannot be told from them (docs)
            const asCredits = kind === "credits" && !want.credits && got && got.end > want.length - 47 && right(got, want.clip);
            if (got?.sure && !right(got, want[kind]) && !asCredits)
              wrong.push(`${seed}/${e} ${kind} ${got.start}-${got.end}, not ${want[kind]}`);
          };
          check("intro", f.intro);
          check("credits", f.credits);
          // In the second half it is never taken for an opening
          if (want.intro && want.intro[1] <= want.length / 2) {
            count.intros++;
            if (right(f.intro, want.intro) || right(f.intro?.other, want.intro)) count.found++;
            else missed.push(`${seed}/${e} ${f.intro?.start}-${f.intro?.end}, not ${want.intro} of ${want.length}`);
            if (f.intro?.sure) count.sure++;
          }
          if (want.credits) count.credits++;
          if (f.credits?.sure) count.sureCredits++;
        }
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
    if (process.env.INTRO_SEEDS) console.log(count, missed);
    expect(wrong).toEqual([]);
    // It still says something: most are found, and a good part of them surely
    expect(count.found / count.intros).toBeGreaterThanOrEqual(0.7);
    expect(count.sure / count.intros).toBeGreaterThanOrEqual(0.4);
    expect(count.sureCredits / count.credits).toBeGreaterThanOrEqual(0.5);
  });
});
