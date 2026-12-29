import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readTags, restoreTags, type TagChange, writeTags } from "../src/tags/index.ts";
import { fixture, sha } from "./tags-helpers.ts";
import { FFMPEG, hasFfmpeg } from "./tracks-helpers.ts";

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-tags-"));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const made = async (name: string, ...parts: Uint8Array[]) => {
  const file = path.join(dir, name);
  await fs.writeFile(file, Buffer.concat(parts));
  return file;
};
async function refused(file: string, change: TagChange, reason: RegExp, code = "unsupported") {
  const before = await sha(file);
  await expect(writeTags(file, change)).rejects.toMatchObject({ code, message: expect.stringMatching(reason) });
  expect(await sha(file)).toBe(before);
  expect(await fs.readdir(dir)).toEqual([path.basename(file)]);
}
async function writtenAndBack(file: string, change: TagChange) {
  const before = await sha(file);
  const result = await writeTags(file, change);
  if (result.status !== "written") throw new Error(result.status);
  const after = await fs.readFile(file);
  await restoreTags(file, result.undo);
  expect(await sha(file)).toBe(before);
  await fs.writeFile(file, after);
  return after;
}
const audioMd5 = (file: string) =>
  execFileSync(FFMPEG, ["-v", "error", "-i", file, "-map", "0:a", "-c", "copy", "-f", "md5", "-"]).toString();

const box = (type: string, ...content: Buffer[]) => {
  const head = Buffer.alloc(8);
  const body = Buffer.concat(content);
  head.writeUInt32BE(body.length + 8);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body]);
};
const LONG = "lang ".repeat(2000);

describe("MP4", () => {
  /** Where the first chunk of each track starts, by its 32- or 64-bit table. */
  const firstChunks = (data: Buffer, type: "stco" | "co64") => {
    const out: number[] = [];
    for (let at = data.indexOf(type); at >= 0; at = data.indexOf(type, at + 1))
      out.push(type === "stco" ? data.readUInt32BE(at + 12) : Number(data.readBigUInt64BE(at + 12)));
    return out;
  };

  it("verschiebt die Positionen der Tondaten, wenn moov davor wächst", async () => {
    const file = await made("a.m4a", await fixture("faststart.m4a"));
    const before = await fs.readFile(file);
    const after = await writtenAndBack(file, { title: LONG });
    const grown = after.length - before.length;
    expect(grown).toBeGreaterThan(9000);
    expect(firstChunks(after, "stco")).toEqual(firstChunks(before, "stco").map((at) => at + grown));
  });

  /** The fixture with its chunk tables in 64 bits, as large files have them. */
  async function wide() {
    let data = await fixture("faststart.m4a");
    for (let at = data.indexOf("stco"); at >= 0; at = data.indexOf("stco")) {
      const start = at - 4;
      const count = data.readUInt32BE(at + 8);
      const offsets = Array.from({ length: count }, (_, i) => data.readUInt32BE(at + 12 + i * 4));
      const table = Buffer.alloc(8 + count * 8);
      table.writeUInt32BE(count, 4);
      const added = count * 4;
      // Each box around the table grows by as much; the audio behind moov moves too
      const parents = ["moov", "trak", "mdia", "minf", "stbl"].map((type) => data.lastIndexOf(type, at) - 4);
      const copy = Buffer.from(data);
      for (const parent of parents) copy.writeUInt32BE(copy.readUInt32BE(parent) + added, parent);
      for (const [i, offset] of offsets.entries()) table.writeBigUInt64BE(BigInt(offset), 8 + i * 8);
      data = Buffer.concat([copy.subarray(0, start), box("co64", table), copy.subarray(start + copy.readUInt32BE(start))]);
      for (let other = 0; ; ) {
        other = data.indexOf("stco", other + 1);
        if (other < 0) break;
        for (let i = 0; i < data.readUInt32BE(other + 8); i++)
          data.writeUInt32BE(data.readUInt32BE(other + 12 + i * 4) + added, other + 12 + i * 4);
      }
      for (let other = data.indexOf("co64"); other >= 0; other = data.indexOf("co64", other + 1))
        for (let i = 0; i < data.readUInt32BE(other + 8); i++)
          data.writeBigUInt64BE(data.readBigUInt64BE(other + 12 + i * 8) + BigInt(added), other + 12 + i * 8);
    }
    return data;
  }

  it("verschiebt auch 64-Bit-Tabellen (co64)", async () => {
    const file = await made("a.m4a", await wide());
    const before = await fs.readFile(file);
    const after = await writtenAndBack(file, { title: LONG });
    const grown = after.length - before.length;
    expect(firstChunks(after, "co64")).toEqual(firstChunks(before, "co64").map((at) => at + grown));
    if (hasFfmpeg) expect(() => audioMd5(file)).not.toThrow();
  });

  it("nutzt freien Platz hinter moov, statt die Tondaten zu verschieben", async () => {
    const data = await fixture("faststart.m4a");
    const moov = data.indexOf("moov") - 4;
    const end = moov + data.readUInt32BE(moov);
    // The free box of the fixture grows, and the audio moves once to where it then stays
    const room = box("free", Buffer.alloc(20_000));
    const grown = Buffer.concat([data.subarray(0, end), room, data.subarray(end)]);
    for (let at = grown.indexOf("stco"); at >= 0; at = grown.indexOf("stco", at + 1))
      for (let i = 0; i < grown.readUInt32BE(at + 8); i++)
        grown.writeUInt32BE(grown.readUInt32BE(at + 12 + i * 4) + room.length, at + 12 + i * 4);
    const file = await made("a.m4a", grown);
    const after = await writtenAndBack(file, { title: LONG });
    expect(after.length).toBe(grown.length);
    expect(firstChunks(after, "stco")).toEqual(firstChunks(grown, "stco"));
  });

  it("weist eine fragmentierte Datei zurück", async () => {
    const file = await made("a.m4a", await fixture("tail.m4a"), box("moof", box("mfhd", Buffer.alloc(8))));
    await refused(file, { title: "Neu" }, /fragmented/);
  });

  it("weist eine Tabelle zurück, die mehr Einträge nennt, als sie hat", async () => {
    const data = await fixture("tail.m4a");
    data.writeUInt32BE(0xffffffff, data.indexOf("stco") + 8);
    await refused(await made("a.m4a", data), { title: "Neu" }, /cut off/, "unreadable");
  });
});

const CRC = new Uint32Array(256).map((_, i) => {
  let r = i << 24;
  for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
  return r >>> 0;
});
const crc = (data: Uint8Array) => {
  let c = 0;
  for (const byte of data) c = ((c << 8) ^ CRC[(c >>> 24) ^ byte]!) >>> 0;
  return c;
};

/** The pages of an Ogg file, with whether each checksum holds. */
function pages(data: Buffer) {
  const out: { flags: number; granule: bigint; serial: number; sequence: number; sound: boolean; body: Buffer }[] = [];
  for (let at = 0; at < data.length; ) {
    const count = data[at + 26]!;
    const end = at + 27 + count + data.subarray(at + 27, at + 27 + count).reduce((a, b) => a + b, 0);
    const page = Buffer.from(data.subarray(at, end));
    const sum = page.readUInt32LE(22);
    page.writeUInt32LE(0, 22);
    out.push({
      flags: page[5]!,
      granule: page.readBigInt64LE(6),
      serial: page.readUInt32LE(14),
      sequence: page.readUInt32LE(18),
      sound: crc(page) === sum,
      body: page.subarray(27 + count),
    });
    at = end;
  }
  return out;
}

describe.each(["rich.ogg", "rich.opus"])("Ogg: %s", (name) => {
  it("zählt die Seiten neu, mit gültigen Prüfsummen und unveränderten Positionen", async () => {
    const file = await made(name, await fixture(name));
    const before = pages(await fs.readFile(file));
    const after = pages(await writtenAndBack(file, { title: "x".repeat(200_000) }));
    const added = after.length - before.length;
    expect(added).toBeGreaterThanOrEqual(3);
    expect(after.every((p) => p.sound)).toBe(true);
    expect(after.map((p) => p.sequence)).toEqual(after.map((_, i) => i));
    // Header pages that end no packet have no position, the others stand at zero
    const headers = after.slice(1, after.length - before.length + 2);
    expect(headers.every((p) => p.granule === 0n || p.granule === -1n)).toBe(true);
    // The pages of sound keep position, flags and content
    const sound = (list: ReturnType<typeof pages>, from: number) => list.slice(from).map((p) => [p.granule, p.flags, p.body]);
    const audio = before.findIndex((p) => p.granule > 0n);
    expect(sound(after, audio + added)).toEqual(sound(before, audio));
  });

  it("weist verkettete und verschachtelte Ströme zurück", async () => {
    const data = await fixture(name);
    const other = await fixture(name === "rich.ogg" ? "rich.opus" : "rich.ogg");
    await refused(await made(name, data, other), { title: "Neu" }, /more than one stream/);
    await fs.rm(path.join(dir, name));
    // Multiplexed: the first page of the second stream stands right behind that of the first
    const first = (b: Buffer) => 27 + b[26]! + b.subarray(27, 27 + b[26]!).reduce((a, n) => a + n, 0);
    const mixed = await made(name, data.subarray(0, first(data)), other.subarray(0, first(other)), data.subarray(first(data)));
    await refused(mixed, { title: "Neu" }, /more than one stream/);
  });
});

describe("Ogg mit sehr vielen Seiten", () => {
  it("wird geschrieben wie jede andere", { timeout: 60_000 }, async () => {
    const data = await fixture("rich.opus");
    const all = pages(data);
    const serial = all[0]!.serial;
    let headers = 0;
    for (let i = 0; i < 2; i++)
      headers += 27 + data[headers + 26]! + data.subarray(headers + 27, headers + 27 + data[headers + 26]!).reduce((a, b) => a + b, 0);
    const count = 400_000;
    const sound = Array.from({ length: count }, (_, i) => {
      const page = Buffer.alloc(29);
      page.write("OggS", 0, "latin1");
      page[5] = i === count - 1 ? 4 : 0;
      page.writeBigInt64LE(BigInt(i + 1) * 960n, 6);
      page.writeUInt32LE(serial, 14);
      page.writeUInt32LE(i + 2, 18);
      page[26] = 1;
      page[27] = 1;
      page.writeUInt32LE(crc(page), 22);
      return page;
    });
    const file = await made("many.opus", data.subarray(0, headers), ...sound);
    expect(await writeTags(file, { title: "Neu" })).toMatchObject({ status: "written" });
    expect((await readTags(file)).tags.title).toBe("Neu");
  });
});
