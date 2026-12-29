import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { partialOf, undoOperation } from "../src/fileops/index.ts";
import { isSpecial, type RemoveOptions, removeTracks, scanTracks, suggestRemoval, type Track } from "../src/tracks/index.ts";
import { checkKept, readMatroska } from "../src/tracks/matroska.ts";
import { FFPROBE, hasFfmpeg, makeVideo, probeAll } from "./tracks-helpers.ts";

const tools = { ffprobe: FFPROBE };
let dir: string;
let work: string;

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-tracks-test-")));
  work = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-tracks-tools-"));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
  await fs.rm(work, { recursive: true, force: true });
});

const listing = async () => (await fs.readdir(dir)).sort();

/** Removes the French track (stream 3) of a video made by `makeVideo`. */
async function remove(file: string, options: Partial<RemoveOptions> = {}, streams = [3]) {
  const { seen } = await scanTracks(file, tools);
  return removeTracks(file, { remove: streams, seen, tools, ...options });
}

/**
 * Nothing happened: the same bytes under the same name, and nothing next to them. `work` starts only here: after
 * the file is read, and with nothing between it and whoever awaits its failure.
 */
async function untouched(file: string, work: () => Promise<unknown>, reason: string) {
  const before = await fs.readFile(file);
  await expect(work()).rejects.toThrow(reason);
  expect((await fs.readFile(file)).equals(before)).toBe(true);
  expect(await listing()).toEqual([path.basename(file)]);
}

const sound = async (file: string) =>
  (await probeAll(file)).streams.filter((s) => s.codec_type === "audio").map((s) => [s.tags?.language, s.disposition.default]);

const track = (index: number, language: string | undefined, extra: Partial<Track> = {}): Track => ({
  index,
  type: "audio",
  codec: "aac",
  language,
  ...extra,
});

describe("Vorschlag", () => {
  const tracks = [
    track(1, "de"),
    track(2, "en"),
    track(3, undefined),
    track(4, "fr"),
    track(5, "fr", { commentary: true }),
    track(8, "fr", { title: "Audiodeskription" }),
    track(6, "en", { type: "subtitle" }),
    track(7, "en", { type: "subtitle", forced: true }),
  ];

  it("nur bekannte andere Sprachen ohne Besonderheit", () => {
    expect(suggestRemoval(tracks, ["de", "en"])).toEqual([4]);
    expect(suggestRemoval(tracks, ["de"])).toEqual([2, 4]);
  });

  it("die als Original markierte Sprache bleibt", () => {
    expect(suggestRemoval([track(1, "de"), track(2, "en"), track(3, "en", { original: true }), track(4, "fr")], ["de"])).toEqual([4]);
  });

  it("nichts ohne Einstellung und nichts, wenn keine gewünschte Tonspur bleibt", () => {
    expect(suggestRemoval(tracks, [])).toEqual([]);
    expect(suggestRemoval(tracks, ["ja"])).toEqual([]);
  });
});

/** A Matroska file of elements alone: what ffmpeg cannot make. */
const el = (id: number, ...data: (Buffer | number)[]) => {
  const body = Buffer.concat(data.map((d) => (typeof d === "number" ? Buffer.from([d]) : d)));
  const hex = id.toString(16);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length + 0x10000000);
  return Buffer.concat([Buffer.from(hex.length % 2 ? `0${hex}` : hex, "hex"), size, body]);
};
const text = (s: string) => Buffer.from(s);

describe("Was der Kopie im Weg steht", () => {
  const trackEntry = (number: number, ...more: Buffer[]) => el(0xae, el(0xd7, number), el(0x73c5, number), el(0x83, 2), ...more);
  /** Two tracks and whatever else; the second one is to go. */
  const why = async ({ first = [] as Buffer[], beside = [] as Buffer[] }) => {
    const file = path.join(dir, "a.mkv");
    const tracks = el(0x1654ae6b, trackEntry(1, ...first), trackEntry(2));
    await fs.writeFile(file, Buffer.concat([el(0x1a45dfa3), el(0x18538067, tracks, ...beside, el(0x1f43b675, el(0xe7, 0)))]));
    try {
      const m = await readMatroska(file);
      checkKept(m, [m.tracks[1]!]);
      return undefined;
    } catch (e) {
      return (e as Error).message;
    }
  };
  const chapters = (...inside: Buffer[]) => el(0x1043a770, el(0x45b9, el(0xb6, ...inside)));

  it.each([
    ["ein unbekanntes Element in der Spur", { first: [el(0x4dbc)] }, "0x4DBC"],
    ["ein unbekannter Teil", { beside: [el(0x1fffffff)] }, "0x1FFFFFFF"],
    ["Verschlüsselung", { first: [el(0x6d80, el(0x6240, el(0x5035)))] }, "encryption"],
    ["3D aus zwei Spuren", { first: [el(0xe2, el(0xe3, el(0xe4, el(0xe5, 2))))] }, "TrackOperation"],
    ["eine zusammengesetzte Spur", { first: [el(0xe2, el(0xe9, el(0xed, 2)))] }, "TrackOperation"],
    ["eine Überblendung", { first: [el(0x6fab, 2)] }, "TrackOverlay"],
    ["Kapitel für die entfernte Spur", { beside: [chapters(el(0x8f, el(0x89, 2)))] }, "chapters of a track"],
    ["eine Prüfsumme über das ganze Segment", { beside: [el(0xbf, 1, 2, 3, 4)] }, "CRC-32"],
  ])("%s", async (_, parts, what) => {
    expect(await why(parts)).toContain(what);
  });

  it("was nur andere Spuren oder gar keine betrifft, stört nicht", async () => {
    const more = [el(0x55ee, 4), el(0x41e4, el(0x41e7, text("hvcE"))), el(0xb9, 0), el(0xe0, el(0x54aa, 8))];
    const editions = el(0x1043a770, el(0x45b9, el(0x45dd, 1), el(0xb6, el(0x8f, el(0x89, 1)))), el(0x45b9, el(0xb6, el(0x6e67))));
    expect(await why({ first: more, beside: [editions, el(0x1549a966, el(0x3eb923, 1, 2))] })).toBeUndefined();
  });

  it("was sich nicht durchgehen lässt, gilt nicht als heil", async () => {
    const file = path.join(dir, "a.mkv");
    await fs.writeFile(file, "no video at all");
    await expect(readMatroska(file)).rejects.toThrow("tracks_refused_unreadable");
  });
});

describe.skipIf(!hasFfmpeg)("Spuren entfernen", () => {
  it("alles andere bleibt, die alte Datei wird zur Sicherung", async () => {
    const file = await makeVideo(dir, "Film (2020).mkv");
    await fs.chmod(file, 0o640);
    await fs.utimes(file, new Date("2020-01-01"), new Date("2020-01-02"));
    const original = await fs.readFile(file);
    const before = await probeAll(file);
    const progress: number[] = [];
    const record = await remove(file, { onProgress: (p) => progress.push(p) });

    expect((await fs.readFile(record.backup!)).equals(original)).toBe(true);
    expect(await listing()).toEqual([path.basename(file), path.basename(record.backup!)]);
    const after = await probeAll(file);
    expect(await sound(file)).toEqual([["ger", 1], ["eng", 0]]); // biome-ignore format: pairs
    expect(after.chapters.map((c) => c.tags?.title)).toEqual(["Eins", "Zwei"]);
    expect(after.format.tags?.title).toBe("Film");
    const others = (p: typeof after) =>
      p.streams.filter((s) => s.codec_type !== "audio" && s.codec_type !== "data").map((s) => `${s.codec_type} ${s.codec_name} ${s.disposition.attached_pic}`).sort(); // biome-ignore format: one line
    expect(others(after)).toEqual(others(before));
    const stat = await fs.stat(file);
    expect([stat.mode & 0o777, stat.mtime.getUTCFullYear()]).toEqual([0o640, 2020]);
    expect(progress.at(-1)).toBe(1);

    expect(await undoOperation(record)).toEqual({ status: "undone" });
    expect((await fs.readFile(file)).equals(original)).toBe(true);
    expect(await listing()).toEqual([path.basename(file)]);
  });

  it("geht die Standard-Tonspur, wird eine verbleibende zur Standardspur, nicht der Kommentar", async () => {
    const file = await makeVideo(dir, "a.mkv");
    await remove(file, {}, [1]);
    expect(await sound(file)).toEqual([["eng", 0], ["fre", 1]]); // biome-ignore format: pairs
  });

  it("entfernt auch Untertitel", async () => {
    const file = await makeVideo(dir, "a.mkv");
    await remove(file, {}, [4]);
    expect((await probeAll(file)).streams.filter((s) => s.codec_type === "subtitle")).toEqual([]);
  });

  it.each(["-i.mkv", "a:b %d [1].mkv", "pipe:1.mkv", 'Film\'s "Cut".mkv'])("ein Name wie %s ist nur ein Name", async (name) => {
    const file = await makeVideo(dir, name);
    const record = await remove(file);
    expect(await sound(record.to)).toHaveLength(2);
  });

  it("die Vorschau nennt die Spuren und merkt sich einen zweiten Namen der Datei", async () => {
    const file = await makeVideo(dir, "a.mkv");
    const scan = await scanTracks(file, tools);
    expect(scan.tracks.map((t) => [t.index, t.type, t.language, isSpecial(t)])).toEqual([
      [1, "audio", "de", false],
      [2, "audio", "en", true],
      [3, "audio", "fr", false],
      [4, "subtitle", "de", false],
    ]);
    expect(scan.hardlinked).toBe(false);
    await fs.link(file, path.join(work, "seeding.mkv"));
    expect((await scanTracks(file, tools)).hardlinked).toBe(true);
  });

  it.each([
    ["die letzte Tonspur", [1, 2, 3], "tracks_refused_lastAudio"],
    ["die Bildspur", [0], "tracks_refused_choice"],
    ["eine Spur, die es nicht gibt", [99], "tracks_refused_choice"],
    ["gar nichts", [], "tracks_refused_choice"],
  ])("lehnt ab: %s", async (_, streams, reason) => {
    const file = await makeVideo(dir, "a.mkv");
    await untouched(file, () => remove(file, {}, streams), reason);
  });

  it("lehnt ab, was seit der Vorschau geändert wurde", async () => {
    const file = await makeVideo(dir, "a.mkv");
    const { seen } = await scanTracks(file, tools);
    await fs.utimes(file, new Date(), new Date("2001-01-01"));
    await untouched(file, () => removeTracks(file, { remove: [3], seen, tools }), "tracks_refused_changed");
  });

  it("lehnt andere Container, abgeschnittene Dateien, Links und Unlesbares ab", async () => {
    const file = await makeVideo(dir, "a.mkv");
    for (const other of ["a.avi", "a.mp4", "a.m4v", "a.webm"]) {
      await fs.copyFile(file, path.join(work, other));
      await expect(scanTracks(path.join(work, other), tools)).rejects.toThrow("tracks_refused_container");
    }
    const long = path.join(work, `${"x".repeat(240)}.mkv`);
    await fs.copyFile(file, long);
    await expect(scanTracks(long, tools)).rejects.toThrow("tracks_refused_longName");
    const cut = path.join(work, "cut.mkv");
    await fs.writeFile(cut, (await fs.readFile(file)).subarray(0, 4000));
    await expect(scanTracks(cut, tools)).rejects.toThrow("tracks_refused_truncated");
    await fs.symlink(file, path.join(work, "link.mkv"));
    await expect(scanTracks(path.join(work, "link.mkv"), tools)).rejects.toThrow("tracks_refused_symlink");
    const playlist = path.join(work, "list.mkv");
    await fs.writeFile(playlist, `#EXTM3U\n#EXTINF:2,\n${file}\n`);
    await expect(scanTracks(playlist, tools)).rejects.toThrow("tracks_refused_unreadable");
  });

  it.each(["fr-CA", "ja-JP"])("eine genauere Sprache als die alte (%s) bleibt Byte für Byte, und sie gilt", async (tag) => {
    const file = await makeVideo(dir, "a.mkv", { regions: { "a:2": tag } });
    const before = (await scanTracks(file, tools)).tracks[2]!.language;
    expect(before).toBe(tag.split("-")[0]);
    await remove(file, {}, [2]);
    expect((await fs.readFile(file)).includes(tag)).toBe(true);
    expect((await scanTracks(file, tools)).tracks[1]!.language).toBe(before);
  });

  it.each([
    ["kein Platz", { freeSpace: async () => 10 }, "tracks_error_noSpace"],
    ["ffprobe fehlt", { tools: { ffprobe: "/nonexistent/ffprobe" } }, "tracks_error_noFfprobe"],
  ])("%s", async (_, options, reason) => {
    const file = await makeVideo(dir, "a.mkv");
    const { seen } = await scanTracks(file, tools);
    await untouched(file, () => removeTracks(file, { remove: [3], seen, tools, ...options }), reason);
  });

  it("findet ffprobe in der neuen Datei etwas anderes, bleibt die alte", async () => {
    const file = await makeVideo(dir, "a.mkv");
    // A file of the same name as the partial one gets a stream less in the answer
    const ffprobe = path.join(work, "ffprobe");
    const script = `#!/bin/bash\ncase "\${@: -1}" in *.part) "${FFPROBE}" "$@" | sed 's/"ger"/"deu"/';; *) exec "${FFPROBE}" "$@";; esac\n`;
    await fs.writeFile(ffprobe, script, { mode: 0o755 });
    const { seen } = await scanTracks(file, tools);
    await untouched(file, () => removeTracks(file, { remove: [3], seen, tools: { ffprobe } }), "tracks_error_differs");
  });

  it("merkt sich vorher, was es schreibt und was es tauscht", async () => {
    const file = await makeVideo(dir, "a.mkv");
    const steps: unknown[] = [];
    await remove(file, { now: () => 7, onPart: (p) => steps.push(p), onStep: (s) => steps.push(s) });
    expect(steps).toEqual([partialOf(file), { file, part: partialOf(file), backup: `${file}.namarr-bak-7`, size: expect.any(Number) }]);
  });
});
