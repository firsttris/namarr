/**
 * Hit rate and false "sure" answers of the subtitle matching, on made-up films: speech from ffmpeg's flite voices with
 * music and noise around it, as ffmpeg would hand it over, and subtitles that are off in known ways.
 *
 *   bun scripts/subsync-fuzz.ts [films] [first seed]
 */
import { execFileSync } from "node:child_process";
import { align, type Cue, cueSignals, Loudness, PCM_RATE, RATIOS, speechSignals, spokenCues } from "../packages/core/src/subsync/index.ts";
import { type Film, type Kind, makeFilm, random, scenarios, voices } from "../packages/core/test/subsync-film.ts";

const films = Number(process.argv[2] ?? 30);
const first = Number(process.argv[3] ?? 1);
const bank = voices((args) => execFileSync(process.env.NAMARR_FFMPEG ?? "ffmpeg", args, { maxBuffer: 1 << 28 }));

type Row = { kind: Kind; ref: string; sure: number; right: number; wrong: number; total: number; verdicts: Record<string, number> };
const rows = new Map<string, Row>();
const peaks: string[] = [];

for (let seed = first; seed < first + films; seed++) {
  for (const kind of scenarios.filter((k) => !process.env.ONLY || process.env.ONLY.split(",").includes(k))) {
    const film: Film = makeFilm(bank, kind, random(seed * 100 + scenarios.indexOf(kind)));
    const loudness = new Loudness();
    loudness.push(new Uint8Array(film.pcm.buffer, film.pcm.byteOffset, film.pcm.byteLength));
    const references = [
      ["audio", speechSignals(loudness.result()), false],
      ["subtitle", cueSignals(spokenCues(film.inside)), true],
    ] as const;
    for (const [ref, signals, subtitle] of references) {
      // Music says nothing about where a subtitle of the video lies
      if (kind === "silent" && subtitle) continue;
      const found = await align(signals, film.cues, { subtitle });
      const key = `${kind} ${ref}`;
      const row = rows.get(key) ?? { kind, ref, sure: 0, right: 0, wrong: 0, total: 0, verdicts: {} };
      rows.set(key, row);
      row.total++;
      row.verdicts[found.verdict] = (row.verdicts[found.verdict] ?? 0) + 1;
      if (["fits", "offset", "drift"].includes(found.verdict)) {
        row.sure++;
        if (film.fits(found.shift)) row.right++;
        else {
          row.wrong++;
          peaks.push(`WRONG seed ${seed} ${key} ${JSON.stringify(found)} truth ${JSON.stringify(film.truth)}`);
        }
      }
      if (process.env.VERBOSE) console.log(seed, key, found.verdict, found.peak.toFixed(2), found.contrast.toFixed(2), `${found.agreeing}/${found.blocks}`, found.shift, film.truth); // biome-ignore format: one line
    }
  }
}

console.log("scenario".padEnd(24), "n   sure  right wrong  verdicts");
for (const [key, r] of rows)
  console.log(key.padEnd(24), String(r.total).padEnd(3), String(r.sure).padEnd(5), String(r.right).padEnd(5), String(r.wrong).padEnd(5), JSON.stringify(r.verdicts)); // biome-ignore format: one line
console.log(peaks.join("\n"));
console.log(`ratios ${RATIOS.length}, rate ${PCM_RATE}, films ${films}`);

export type { Cue };
