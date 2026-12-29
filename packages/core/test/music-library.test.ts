import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { albumStats, albumUnits, songsOf, wrongName } from "../src/music/library.ts";
import { embeddedPicture } from "../src/tags/index.ts";
import type { MediaCandidate } from "../src/types.ts";

const file = (name: string, tags: object = {}) => ({ path: `/m/Band/Album/${name}`, tags: { album: "Album", artist: ["Band"], ...tags } });

const release: MediaCandidate = {
  provider: "musicbrainz",
  id: "x",
  kind: "album",
  title: "Album",
  artist: "Band",
  year: 2000,
  tracks: [
    { disc: 1, position: 1, title: "One" },
    { disc: 1, position: 2, title: "Two" },
    { disc: 1, position: 3, title: "Three" },
  ],
};

describe("Alben einer Musiksammlung", () => {
  it("zählt Dateien mit gleicher Nummer und gleichem Titel als ein Lied", () => {
    const songs = songsOf([
      file("01.flac", { title: "One", track: 1 }),
      file("01.mp3", { title: "one", track: 1 }),
      file("02.flac", { title: "Two", track: 2 }),
    ]);
    expect(songs.map((s) => s.length)).toEqual([2, 1]);
  });

  it("nimmt eine fremde Datei nicht für ein fehlendes Lied", () => {
    const stats = albumStats(
      [file("01.flac", { title: "One", track: 1 }), file("x.flac", { title: "Completely else", track: 7 })],
      release,
    );
    expect(stats).toMatchObject({ songs: 1, total: 3, missing: 2 });
  });

  it("trennt zwei Alben in einem Ordner nach ihrem Albumtag", () => {
    const units = albumUnits(
      "/m/pile",
      [file("a.flac", { album: "A" }), file("b.flac", { album: "B" }), file("c.flac", { album: "B" })],
      "/m",
    );
    expect(units.map((u) => u.files.length).sort()).toEqual([1, 2]);
  });

  it("schlägt den Namen nach dem Albumformat vor und schweigt, wenn er stimmt", () => {
    const template = "{albumartist}/{album}/{track} - {title}";
    const place = { disc: 1, position: 1 };
    const right = file("01 - One.flac", { title: "One", track: 1 });
    expect(wrongName({ ...right, path: "/m/Band/Album/01 - One.flac" }, place, release, template, "/m")).toBeUndefined();
    expect(wrongName(file("eins.flac"), place, release, template, "/m")).toBe("/m/Band/Album/01 - One.flac");
  });
});

describe("Eingebettetes Cover", () => {
  let dir: string;
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const u32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  async function write(name: string, ...parts: Buffer[]) {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-picture-"));
    const at = path.join(dir, name);
    await fs.writeFile(at, Buffer.concat(parts));
    return at;
  }

  it("findet es in FLAC und gibt genau seine Bytes an", async () => {
    const mime = Buffer.from("image/jpeg");
    const block = Buffer.concat([u32(3), u32(mime.length), mime, u32(0), u32(1), u32(1), u32(24), u32(0), u32(jpeg.length), jpeg]);
    const header = Buffer.from([0x86, 0, 0, block.length]);
    const at = await write("a.flac", Buffer.from("fLaC"), header, block);
    const found = await embeddedPicture(at);
    expect(found).toEqual({ type: "image/jpeg", start: 8 + block.length - jpeg.length, length: jpeg.length });
  });

  it("findet es im APIC-Frame einer MP3", async () => {
    const body = Buffer.concat([Buffer.from([0]), Buffer.from("image/jpeg\0"), Buffer.from([3, 0]), jpeg]);
    const frame = Buffer.concat([Buffer.from("APIC"), u32(body.length), Buffer.from([0, 0]), body]);
    const id3 = Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, frame.length]), frame]);
    const at = await write("a.mp3", id3, Buffer.from([0xff, 0xfb, 0, 0]));
    expect(await embeddedPicture(at)).toMatchObject({ type: "image/jpeg", length: jpeg.length });
  });

  it("nimmt nichts für ein Bild, was keines ist", async () => {
    const body = Buffer.concat([Buffer.from([0]), Buffer.from("image/jpeg\0"), Buffer.from([3, 0]), Buffer.from("<svg/>")]);
    const frame = Buffer.concat([Buffer.from("APIC"), u32(body.length), Buffer.from([0, 0]), body]);
    const id3 = Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, frame.length]), frame]);
    expect(await embeddedPicture(await write("a.mp3", id3))).toBeUndefined();
  });
});
