import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { align, type TimingVerdict } from "../src/subsync/align.ts";
import { cueSignals, Loudness, speechSignals, spokenCues } from "../src/subsync/signal.ts";
import { babble, type Kind, makeFilm, random } from "./subsync-film.ts";

const film = (kind: Kind, seed: number) => makeFilm(babble(random(99)), kind, random(seed), 20);

function sound(pcm: Int16Array) {
  const loudness = new Loudness();
  // In uneven pieces, as a pipe hands them over
  const all = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  for (let at = 0; at < all.length; at += 65_537) loudness.push(all.subarray(at, at + 65_537));
  return speechSignals(loudness.result());
}

const SURE: TimingVerdict[] = ["fits", "offset", "drift"];

describe("Untertitel gegen den Ton", () => {
  it.each(["shifted", "stretched", "rough"] as const)(
    "findet die Verschiebung (%s)",
    async (kind) => {
      const f = film(kind, 3);
      const found = await align(sound(f.pcm), f.cues);
      expect(SURE).toContain(found.verdict);
      expect(f.fits(found.shift)).toBe(true);
    },
    30_000,
  );

  it.each(["other", "silent", "forced"] as const)(
    "behauptet nichts (%s)",
    async (kind) => {
      for (const seed of [1, 2]) {
        const f = film(kind, seed);
        expect(SURE).not.toContain((await align(sound(f.pcm), f.cues)).verdict);
      }
    },
    30_000,
  );

  it("reicht der Untertitel im Video nur über den Anfang, sagt es nichts über den Rest", async () => {
    for (const seed of [1, 3, 4]) {
      const f = makeFilm(babble(random(99)), "cut", random(seed), 40);
      // The track stops half way; the file runs on, with a cut the track says nothing about
      const half = f.inside.at(-1)!.end / 2;
      const inside = spokenCues(f.inside.filter((c) => c.end < half));
      expect(SURE).not.toContain((await align(cueSignals(inside), f.cues, { subtitle: true })).verdict);
    }
  }, 60_000);

  it("eine einzige verirrte Zeile weit hinter dem Ende hält den Server nicht auf", async () => {
    const f = film("shifted", 3);
    const signals = sound(f.pcm);
    // A placeholder or credit at 99:59:50, as many files have one
    const cues = [...f.cues, { start: 359_990_000, end: 359_999_000, text: "Credits" }];
    const start = performance.now();
    const found = await align(signals, cues, { signal: AbortSignal.timeout(15_000) });
    expect(performance.now() - start).toBeLessThan(10_000);
    expect(f.fits(found.shift)).toBe(true);
  }, 200_000);

  it("echter Film mit durchgehend gleichem Versatz: sagt nicht, dass er sich ändert", async () => {
    // "His Girl Friday" (1940, public domain, Wikimedia Commons), minutes 34 to 58: loudness per 20 ms in steps of 2 dB,
    // and the times of its French subtitles. They run 11 s late from the first to the last minute.
    const kept = JSON.parse(readFileSync(new URL("fixtures/subsync-his-girl-friday.json", import.meta.url), "utf8"));
    const db = Float32Array.from(gunzipSync(Buffer.from(kept.db, "base64")), (v) => v * 2);
    const cues = Array.from({ length: kept.cues.length / 2 }, (_, i) => ({
      start: kept.cues[2 * i],
      end: kept.cues[2 * i + 1],
      text: "x",
    }));
    const found = await align(speechSignals(db), cues);
    expect(Math.abs(found.shift.offsetMs + 10_950)).toBeLessThan(300);
    expect(found.verdict).toBe("offset");
  }, 60_000);

  it("sagt, ab wo sich die Verschiebung ändert", async () => {
    const f = film("cut", 4);
    const found = await align(sound(f.pcm), f.cues);
    expect(found.verdict).toBe("varies");
    expect(found.changeAtMs).toBeGreaterThan(0);
  });
});

describe("Untertitel gegen einen Untertitel im Video", () => {
  const against = async (kind: Kind, seed: number) => {
    const f = film(kind, seed);
    return { f, found: await align(cueSignals(spokenCues(f.inside)), f.cues, { subtitle: true }) };
  };

  it("findet auch eine andere Bildrate", async () => {
    const { f, found } = await against("stretched", 5);
    expect(found.verdict).toBe("drift");
    expect(f.fits(found.shift)).toBe(true);
  });

  it("sagt bei einem anderen Film, dass er nicht dazu gehört", async () => {
    expect((await against("other", 6)).found.verdict).toBe("different");
  });

  it("hört auf, wenn abgebrochen wird", async () => {
    const f = film("shifted", 1);
    const abort = AbortSignal.abort(new Error("abgebrochen"));
    await expect(align(cueSignals(f.inside), f.cues, { subtitle: true, signal: abort })).rejects.toThrow("abgebrochen");
  });
});
