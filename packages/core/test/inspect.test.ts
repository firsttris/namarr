import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  hasFfprobe,
  inspectVideo,
  isTruncated,
  MEDIA_VERSION,
  type ProbeVerdict,
  probeVerdict,
  sidecarLanguages,
  trackLanguage,
} from "../src/index.ts";

const probes = await hasFfprobe();
let tmp: string;
beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-inspect-"));
});
afterAll(() => fs.rm(tmp, { recursive: true, force: true }));

async function file(name: string, ...parts: (Buffer | number[])[]) {
  const to = path.join(tmp, name);
  const bytes = Buffer.concat(parts.map((p) => Buffer.from(p)));
  await fs.writeFile(to, bytes);
  return { to, size: bytes.length };
}
const cut = async (name: string, ...parts: (Buffer | number[])[]) => {
  const { to, size } = await file(name, ...parts);
  return isTruncated(to, size);
};

const EBML = [0x1a, 0x45, 0xdf, 0xa3, 0x84, 0x42, 0x86, 0x81, 0x01];
const SEGMENT = [0x18, 0x53, 0x80, 0x67];
const box = (type: string, length: number, body: number) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(length);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, Buffer.alloc(body)]);
};

describe("Abgeschnittene Videos", () => {
  it("MKV: das Segment ist länger als die Datei", async () => {
    // 8 Byte Länge: 100
    const segment = [...SEGMENT, 0x01, 0, 0, 0, 0, 0, 0, 100];
    expect(await cut("ganz.mkv", EBML, segment, Buffer.alloc(100))).toBe(false);
    expect(await cut("halb.mkv", EBML, segment, Buffer.alloc(99))).toBe(true);
  });

  it("MKV: eine Aufnahme ohne Längenangabe ist nicht abgeschnitten", async () => {
    expect(await cut("live.mkv", EBML, SEGMENT, [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], Buffer.alloc(5))).toBe(false);
    expect(await cut("live2.mkv", EBML, SEGMENT, [0xff], Buffer.alloc(5))).toBe(false);
  });

  it("MP4: der letzte Kasten reicht über das Ende, auch mit 64-Bit-Länge", async () => {
    expect(await cut("ganz.mp4", box("ftyp", 16, 8), box("moov", 28, 20), box("mdat", 48, 40))).toBe(false);
    expect(await cut("halb.mp4", box("ftyp", 16, 8), box("moov", 28, 20), box("mdat", 48, 39))).toBe(true);
    const large = Buffer.alloc(16);
    large.writeUInt32BE(1);
    large.write("mdat", 4, "latin1");
    large.writeBigUInt64BE(5_000_000_000n, 8);
    expect(await cut("gross.mp4", box("ftyp", 16, 8), large, Buffer.alloc(50))).toBe(true);
    expect(await cut("bis-ende.mp4", box("ftyp", 16, 8), box("mdat", 0, 40))).toBe(false);
  });

  it("AVI: kürzer als der RIFF-Kopf sagt", async () => {
    const riff = (n: number) => Buffer.concat([Buffer.from("RIFF"), Buffer.from([n, 0, 0, 0]), Buffer.from("AVI ")]);
    expect(await cut("ganz.avi", riff(24), Buffer.alloc(20))).toBe(false);
    expect(await cut("halb.avi", riff(24), Buffer.alloc(19))).toBe(true);
  });

  it("urteilt nicht über Fremdes und Leeres", async () => {
    expect(await cut("leer.mkv")).toBe(false);
    expect(await cut("text.mp4", Buffer.from("das ist kein Video, nur Text"))).toBe(false);
  });
});

describe("Ein Video untersuchen", () => {
  const info: ProbeVerdict = {
    info: {
      resolution: "1080p",
      videoCodec: "H.265",
      audio: [
        { codec: "eac3", channels: 6, language: "ger" },
        { codec: "aac", language: "und" },
      ],
      subtitles: [{ language: "eng", forced: true }],
      duration: 3000,
    },
  };

  it("merkt sich Sprachen einheitlich und ohne Angabe als keine", async () => {
    const { to, size } = await file("a.mkv", Buffer.from("x"));
    expect(await inspectVideo(to, async () => info)).toMatchObject({
      size,
      version: MEDIA_VERSION,
      resolution: "1080p",
      audio: [{ language: "de" }, { language: undefined }],
      subtitles: [{ language: "en", forced: true }],
      duration: 3000,
    });
  });

  it("nennt eine Datei nur unlesbar, wenn ffprobe das sagt, nicht wenn es selbst scheitert", async () => {
    const { to } = await file("b.mkv", Buffer.from("x"));
    expect(await inspectVideo(to, async () => ({ unreadable: true }))).toMatchObject({ problem: "unreadable" });
    expect(await inspectVideo(to, async () => undefined)).toBeUndefined();
    expect(await probeVerdict(to, "/gibt/es/nicht")).toBeUndefined();
  });

  it.skipIf(!probes)("eine Datei ohne Bild ist nicht lesbar", async () => {
    const { to } = await file("nur-ton.mkv");
    execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=d=2", "-c:a", "aac", to]);
    expect(await inspectVideo(to)).toMatchObject({ problem: "unreadable" });
  });

  it("urteilt nicht über eine Datei, die verschwindet oder noch geschrieben wird", async () => {
    const { to } = await file("c.mkv", Buffer.from("x"));
    const grows = async (): Promise<ProbeVerdict> => {
      await fs.appendFile(to, "mehr");
      return { unreadable: true };
    };
    const goes = async (): Promise<ProbeVerdict> => {
      await fs.rm(to);
      return { unreadable: true };
    };
    expect(await inspectVideo(to, grows)).toBeUndefined();
    expect(await inspectVideo(to, goes)).toBeUndefined();
    expect(await inspectVideo(to, async () => info)).toBeUndefined();
  });
});

it("eine Sprachangabe, die keine ist, wird nicht gespeichert, und Spuren gibt es nicht beliebig viele", async () => {
  expect(["x".repeat(3_000_000), "<b>", "a b!"].map(trackLanguage)).toEqual([undefined, undefined, undefined]);
  const { to } = await file("viele.mkv", Buffer.from("x"));
  const audio = Array.from({ length: 3000 }, () => ({ codec: "aac" }));
  expect((await inspectVideo(to, async () => ({ info: { videoCodec: "H.264", audio } })))?.audio).toHaveLength(100);
});

it("Sprachen von Spuren und Untertiteldateien", () => {
  expect(["ger", "deu", "de-DE", "GER", "hin", "und", "", undefined].map(trackLanguage)).toEqual([
    "de",
    "de",
    "de",
    "de",
    "hin",
    undefined,
    undefined,
    undefined,
  ]);
  const names = ["Film.mkv", "Film.de.srt", "Film.en.forced.srt", "Film.srt", "Film 2.fr.srt", "Film.nfo"];
  expect(sidecarLanguages("/x/Film.mkv", names)).toEqual(["de", "und"]);
});

it("Hebräisch und andere Sprachen sind dieselben, ob im Video (ISO 639-2) oder als Datei daneben (ISO 639-1)", () => {
  for (const [track, sidecar] of [
    ["heb", "he"],
    ["tha", "th"],
    ["hrv", "hr"],
  ])
    expect(trackLanguage(track)).toBe(sidecarLanguages("/x/Film.mkv", [`Film.${sidecar}.srt`])[0]);
});
