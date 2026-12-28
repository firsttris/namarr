import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { crc32 } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyWithout } from "../src/tracks/copy.ts";
import { removeTracks, scanTracks } from "../src/tracks/index.ts";
import { readMatroska } from "../src/tracks/matroska.ts";
import { verifyCopy } from "../src/tracks/verify.ts";
import { build, type Model, vint } from "./tracks-build.ts";
import { FFPROBE, hasFfmpeg } from "./tracks-helpers.ts";
import { ffmpeg } from "./tracks-mkv.ts";

/** A drive that delivers this many bytes a millisecond, without ever pausing. */
const drive = vi.hoisted(() => ({ speed: 0 }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    open: async (file: string, ...rest: [string?]) => {
      const handle = await real.open(file, ...rest);
      if (!drive.speed || rest[0] !== "r") return handle;
      const read = handle.read.bind(handle) as unknown as (...args: unknown[]) => Promise<{ bytesRead: number }>;
      handle.read = (async (...args: unknown[]) => {
        const found = await read(...args);
        await new Promise((resolve) => setTimeout(resolve, found.bytesRead / drive.speed));
        return found;
      }) as unknown as typeof handle.read;
      return handle;
    },
  };
});

let dir: string;
const at = (name: string) => path.join(dir, name);
beforeEach(async () => {
  drive.speed = 0;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-review3-"));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const small = (): Model => ({
  tracks: [1, 2, 3].map((number) => ({ number, uid: BigInt(number * 1000), type: number === 1 ? 1 : 2, defaultFlag: 0, width: 8 })),
  clusters: [
    {
      time: 0,
      crc: false,
      unknown: false,
      position: false,
      prevSize: false,
      width: 8,
      blocks: [1, 2, 3].map((track) => ({ track, time: 0, flags: 0x80, payload: Buffer.alloc(40, track), width: 4 })),
    },
  ],
  cues: [],
  tags: [],
  crc: false,
  segment: { unknown: true },
  cuesFirst: false,
  secondSeekHead: false,
  padding: 0,
  widths: 4,
  relative: true,
  numbered: false,
});

describe("Prüfung auf einem Laufwerk, das langsam, aber stetig liest", () => {
  // Clusters of 1.1 MB are what mkvmerge writes for a remux (1.5 MB on average at 60 Mbit/s)
  it.skipIf(!hasFfmpeg)("wird nicht als stehen geblieben aufgegeben", { timeout: 60_000 }, async () => {
    const sound = (hz: number) => ["-f", "lavfi", "-i", `sine=f=${hz}:d=3`];
    ffmpeg(
      ...["-f", "lavfi", "-i", "color=gray:s=864x856:r=25:d=2.4", ...sound(300), ...sound(400), "-map", "0", "-map", "1", "-map", "2"],
      ...["-c:v", "rawvideo", "-pix_fmt", "yuv420p", "-c:a", "aac", at("film.mkv")],
    );
    const tools = { ffprobe: FFPROBE, stallMs: 1500 };
    const { seen } = await scanTracks(at("film.mkv"), tools);
    // 20 MB/s: the largest single read (4 MB) takes 200 ms
    drive.speed = 20_000;
    await expect(removeTracks(at("film.mkv"), { remove: [2], seen, tools })).resolves.toMatchObject({ action: "tracks" });
  });
});

describe("Eine präparierte Datei", () => {
  const withPart = async (id: string, body: Buffer) =>
    fs.writeFile(at("a.mkv"), Buffer.concat([build(small()), Buffer.from(id, "hex"), vint(body.length, 8), body]));

  it("mit 40 MB leeren Tags belegt keine Gigabyte", { timeout: 60_000 }, async () => {
    const body = Buffer.alloc(40_000_000);
    for (let i = 0; i < body.length; i += 2) body.writeUInt16BE(0xec80, i);
    await withPart("1254c367", body);
    const before = process.memoryUsage().rss;
    const found = await readMatroska(at("a.mkv")).catch(() => undefined);
    const grown = Math.round((process.memoryUsage().rss - before) / 1e6);
    expect(found === undefined || found.tracks.length === 3).toBe(true);
    expect(grown).toBeLessThan(1000);
  });

  it("mit Millionen leerer Teile in einer Blockgruppe wird abgelehnt, vom Schreiber wie vom Prüfer", { timeout: 60_000 }, async () => {
    const body = Buffer.alloc(6_000_000);
    for (let i = 0; i < body.length; i += 2) body.writeUInt16BE(0xec80, i);
    const block = Buffer.from("a1858100000001", "hex");
    const group = Buffer.concat([Buffer.from("a0", "hex"), vint(block.length + body.length, 8), block, body]);
    const inside = Buffer.concat([Buffer.from("e78100", "hex"), group]);
    await withPart("1f43b675", inside);
    expect(await verifyCopy(at("a.mkv"), at("a.mkv"), { numbers: new Set([3]), uids: new Set(["3000"]) })).toBe("too many elements");
    const matroska = await readMatroska(at("a.mkv"));
    await expect(copyWithout(at("a.mkv"), at("b.mkv"), matroska, { gone: [matroska.tracks[2]!] })).rejects.toThrow("block group");
  });

  it("mit tausendfach verschachtelten Kapiteln und Prüfsummen hält den Server nicht an", { timeout: 60_000 }, async () => {
    let inner = Buffer.concat([Buffer.from("ec", "hex"), vint(40_000_000, 8), Buffer.alloc(40_000_000)]);
    const heads: Buffer[] = [];
    let length = inner.length;
    let sum = crc32(inner);
    // The checksum of the whole, continued from the front, is only known by going over it each time
    for (let depth = 0; depth < 1500; depth++) {
      const head = Buffer.concat([Buffer.from("b6", "hex"), vint(length + 6, 8), Buffer.from("bf84", "hex"), Buffer.alloc(4)]);
      head.writeUInt32LE(sum, head.length - 4);
      heads.unshift(head);
      length += head.length;
      sum = crc32(inner, crc32(Buffer.concat(heads)));
    }
    inner = Buffer.concat([...heads, inner]);
    await withPart("1043a770", inner);
    let longest = 0;
    let last = performance.now();
    const beat = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 10);
    await readMatroska(at("a.mkv")).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 30));
    clearInterval(beat);
    expect(longest).toBeLessThan(1000);
  });
});

it("ein Tag für alle Spuren (TagTrackUID 0) geht nicht mit einer Spur verloren, deren Kennung 0 ist", async () => {
  const m = small();
  m.tracks[1]!.uid = 0n;
  // Written as TagTrackUID 0, which RFC 9559 defines as every track of the segment
  m.tags = [{ tracks: [2], name: "FOR_ALL" }];
  await fs.writeFile(at("a.mkv"), build(m));
  const lost = async () => {
    const read = await readMatroska(at("a.mkv"));
    const gone = read.tracks.filter((t) => t.number === 2);
    await copyWithout(at("a.mkv"), at("b.mkv"), read, { gone });
    if (await verifyCopy(at("a.mkv"), at("b.mkv"), { numbers: new Set([2]), uids: new Set(gone.map((t) => t.uid)) })) return "noticed";
    return (await fs.readFile(at("b.mkv"))).includes("FOR_ALL") ? "kept" : "lost without a word";
  };
  expect(await lost().catch(() => "refused")).not.toBe("lost without a word");
});
