import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RemoveOptions, removeTracks, scanTracks } from "../src/tracks/index.ts";
import { FFMPEG, FFPROBE, hasFfmpeg } from "./tracks-helpers.ts";
import { ffmpeg } from "./tracks-mkv.ts";

/**
 * Files as the real mkvmerge writes them, judged by mkvmerge, mkvextract and ffmpeg. mkvtoolnix is only for these
 * tests; without it they are skipped. Run with NAMARR_FFMPEG/NAMARR_FFPROBE of 9.1 too, as in the image.
 */
const hasMkvmerge = (() => {
  try {
    execFileSync("mkvmerge", ["--version"], { stdio: "ignore" });
    return hasFfmpeg;
  } catch {
    return false;
  }
})();
const tools = { ffprobe: FFPROBE };
let dir: string;
const at = (f: string) => path.join(dir, f);
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-review-remove2-"));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const X264 = ["libx264", "-pix_fmt", "yuv420p", "-g", "24"];
/** Picture, German and English sound of `seconds`; `more`: further arguments of mkvmerge, `before` ahead of the picture. */
function merged({
  seconds = 20,
  video = X264,
  before = [],
  more = [],
}: {
  seconds?: number;
  video?: string[];
  before?: string[];
  more?: string[];
} = {}) {
  const picture = at(video[0] === "libx265" ? "v.hevc" : "v.h264");
  ffmpeg("-f", "lavfi", "-i", `testsrc=d=${seconds}:s=160x120:r=24`, "-c:v", ...video, picture);
  ffmpeg("-f", "lavfi", "-i", `sine=f=300:d=${seconds}:r=48000`, "-c:a", "ac3", at("a.ac3"));
  const file = at("Film.mkv");
  const sound = ["--language", "0:de", at("a.ac3"), "--language", "0:en", at("a.ac3")];
  execFileSync("mkvmerge", ["-q", "-o", file, ...before, picture, ...sound, ...more]);
  return file;
}
async function remove(file: string, options: Partial<RemoveOptions> = {}) {
  const { seen } = await scanTracks(file, tools);
  return removeTracks(file, { remove: [2], seen, tools, ...options });
}
/** Every packet of every stream that stays, as ffmpeg reads it: stream, times, size, checksum. */
const packetsOf = (file: string, streams: number[], seek = 0) =>
  execFileSync(FFMPEG, [
    ...["-v", "error", "-xerror", ...(seek ? ["-ss", `${seek}`] : []), "-copyts", "-i", file],
    ...streams.flatMap((s) => ["-map", `0:${s}`]),
    ...["-c", "copy", "-f", "framecrc", "-"],
  ])
    .toString()
    .split("\n")
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => l.slice(l.indexOf(",")));

/** One shown and one cleared picture of 8 by 2 points, as on a Blu-ray. */
function pgs(from: number, to: number): Buffer {
  const part = (time: number, type: number, body: number[]) => {
    const head = Buffer.alloc(13);
    head.write("PG", "latin1");
    head.writeUInt32BE(time * 90_000, 2);
    head[10] = type;
    head.writeUInt16BE(body.length, 11);
    return Buffer.concat([head, Buffer.from(body)]);
  };
  const screen = (n: number, shown: number) => [0x07, 0x80, 0x04, 0x38, 0x10, 0, n, shown ? 0x80 : 0, 0, 0, shown];
  const window = [1, 0, 0, 100, 0, 100, 0, 8, 0, 2];
  const lines = [0, 0x88, 1, 0, 0, 0, 0x88, 1, 0, 0];
  return Buffer.concat([
    part(from, 0x16, [...screen(0, 1), 0, 0, 0, 0, 0, 100, 0, 100]),
    part(from, 0x17, window),
    part(from, 0x14, [0, 0, 1, 235, 128, 128, 255]),
    part(from, 0x15, [0, 0, 0, 0xc0, 0, 0, lines.length + 4, 0, 8, 0, 2, ...lines]),
    part(from, 0x80, []),
    part(to, 0x16, screen(1, 0)),
    part(to, 0x17, window),
    part(to, 0x80, []),
  ]);
}
const SRT = "1\n00:00:01,000 --> 00:00:02,000\nHallo, das ist ein Untertitel\n\n2\n00:00:12,000 --> 00:00:13,000\nUnd noch einer dazu\n";
const packets = (file: string) =>
  execFileSync(FFPROBE, ["-v", "quiet", "-select_streams", "v", "-count_packets", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", file]).toString().trim(); // biome-ignore format: one line
const extracted = (file: string, what: string) => execFileSync("mkvextract", [file, what]).toString();

describe.skipIf(!hasMkvmerge)("Stille Verluste", () => {
  it("ein beschädigtes Byte in einem gepackten Untertitel kostet nicht das Bild danach", { timeout: 30_000 }, async () => {
    await fs.writeFile(at("s.srt"), SRT);
    const file = merged({ more: ["--language", "0:de", "--compression", "0:zlib", at("s.srt")] });
    const data = await fs.readFile(file);
    // The second subtitle: a block of track 4 (0x84), two bytes of time, one of flags, then zlib (0x78)
    const blocks = [...data.toString("latin1").matchAll(/\xa1[\x80-\xff]\x84[\0-\xff]{2}\0\x78/g)].map((m) => m.index + 6);
    expect(blocks).toHaveLength(2);
    data[blocks[1]! + 4]! ^= 0xff;
    await fs.writeFile(file, data);
    // mkvmerge counted the pictures when it wrote them
    const written = /<Name>NUMBER_OF_FRAMES<\/Name>\s*<String>(\d+)/.exec(extracted(file, "tags"))![1];
    expect(written).toBe("480");
    await remove(file);
    expect(packets(file)).toBe("480");
  });

  it("die Kennung der Datei bleibt: ein Film mit verknüpften Teilen findet sie darüber", async () => {
    const file = merged({ seconds: 2, before: ["--segment-uid", "0123456789abcdef0123456789abcdef"] });
    const uid = () => identity(file);
    const before = uid();
    expect(before).toBe("0123456789abcdef0123456789abcdef");
    await remove(file);
    expect(uid()).toBe(before);
  });

  it("Titel der Datei und eigene Tags (ENCODER, DURATION) bleiben", async () => {
    const simple = (n: string, v: string) => `<Simple><Name>${n}</Name><String>${v}</String></Simple>`;
    const tags = [simple("TITLE", "Tag title"), simple("ENCODER", "made by hand"), simple("DURATION", "two hours")].join("");
    await fs.writeFile(at("t.xml"), `<?xml version="1.0"?><Tags><Tag><Targets/>${tags}</Tag></Tags>`);
    const file = merged({ seconds: 2, before: ["--title", "File title", "--global-tags", at("t.xml")] });
    await remove(file);
    const now = `${execFileSync("mkvmerge", ["-J", file])}${extracted(file, "tags")}`;
    expect(["File title", "Tag title", "made by hand", "two hours"].filter((s) => !now.includes(s))).toEqual([]);
  });

  it("die Markierung für beschreibenden Ton und ein einzelner MaxCLL-Wert bleiben", async () => {
    const file = merged({
      seconds: 2,
      before: ["--max-content-light", "0:1000"],
      more: ["--text-descriptions-flag", "0:1", "--language", "0:de", at("a.ac3")],
    });
    const said = () => JSON.stringify(JSON.parse(execFileSync("mkvmerge", ["-J", file]).toString()).tracks);
    expect(said()).toContain("max_content_light");
    expect(said()).toContain("flag_text_descriptions");
    await remove(file);
    expect(["max_content_light", "flag_text_descriptions"].filter((s) => !said().includes(s))).toEqual([]);
  });
});

const identity = (file: string) => JSON.parse(execFileSync("mkvmerge", ["-J", file]).toString()).container.properties.segment_uid as string;

describe.skipIf(!hasMkvmerge)("Gewöhnliche Dateien werden nicht abgelehnt", () => {
  it("Blu-ray-Untertitel, deren erster erst nach einer Weile kommt", { timeout: 30_000 }, async () => {
    await fs.writeFile(at("s.sup"), pgs(40, 42));
    const file = merged({ seconds: 60, more: ["--language", "0:de", at("s.sup")] });
    await expect(remove(file)).resolves.toMatchObject({ action: "tracks" });
  });
  it("eine Schrift mit dem Typ, den mkvmerge ihr gibt (font/ttf)", async () => {
    await fs.writeFile(at("font.ttf"), "not really a font");
    const file = merged({ seconds: 2, before: ["--attachment-mime-type", "font/ttf", "--attach-file", at("font.ttf")] });
    await expect(remove(file)).resolves.toMatchObject({ action: "tracks" });
  });
  it("HEVC, von mkvmerge geschrieben (mit ffmpeg 9.1)", async () => {
    const file = merged({ seconds: 2, video: ["libx265", "-pix_fmt", "yuv420p10le", "-x265-params", "log-level=none"] });
    await expect(remove(file)).resolves.toMatchObject({ action: "tracks" });
  });
  it("mit mkvmerge aus einer MP4 von ffmpeg gemacht", async () => {
    ffmpeg("-f", "lavfi", "-i", "testsrc=d=2:s=160x120:r=24", "-c:v", ...X264, at("v.mp4"));
    merged({ seconds: 2 });
    const file = at("from-mp4.mkv");
    execFileSync("mkvmerge", ["-q", "-o", file, at("v.mp4"), at("a.ac3"), at("a.ac3")]);
    await expect(remove(file)).resolves.toMatchObject({ action: "tracks" });
  });
});

describe.skipIf(!hasMkvmerge)("Die Kopie ist die Datei ohne die Spur", () => {
  it("Pakete und Sprünge wie vorher, Statistik und Kapitel von mkvmerge bleiben", { timeout: 60_000 }, async () => {
    await fs.writeFile(at("s.srt"), SRT);
    await fs.writeFile(at("c.txt"), "CHAPTER01=00:00:00.000\nCHAPTER01NAME=Eins\nCHAPTER02=00:00:10.000\nCHAPTER02NAME=Zwei\n");
    const file = merged({ before: ["--chapters", at("c.txt")], more: ["--language", "0:de", at("s.srt")] });
    const kept = [0, 1, 3];
    const before = [0, 3.5, 11, 18].map((s) => packetsOf(file, kept, s));
    const facts = (keep: number[]) => {
      const found = JSON.parse(execFileSync("mkvmerge", ["-J", file]).toString());
      const tracks = found.tracks.filter((t: { id: number }) => keep.includes(t.id));
      return [found.container, found.chapters, tracks.map((t: { properties: object }) => t.properties)];
    };
    const [container, chapters, tracks] = facts(kept);
    await remove(file);
    // The streams moved up: what was the fourth is the third now
    expect([0, 3.5, 11, 18].map((s) => packetsOf(file, [0, 1, 2], s))).toEqual(before);
    const [c, ch, t] = facts([0, 1, 2]);
    expect([c, ch]).toEqual([container, chapters]);
    const without = (list: object[]) => list.map((p) => ({ ...p, number: undefined }));
    expect(without(t as object[])).toEqual(without(tracks as object[]));
    execFileSync(FFMPEG, ["-v", "error", "-xerror", "-i", file, "-f", "null", "-"]);
  });
});
