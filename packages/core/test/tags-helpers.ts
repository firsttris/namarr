import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

export const FIXTURES = path.join(import.meta.dirname, "fixtures/tags");
export const fixture = (name: string) => fs.readFile(path.join(FIXTURES, name));
export const sha = async (file: string) =>
  createHash("sha256")
    .update(await fs.readFile(file))
    .digest("hex");

/** The size of an ID3v2 tag, seven bits a byte. */
export const syncsafe = (n: number) => Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);
const plain = (n: number) => {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(n);
  return out;
};

export const frame = (version: number, id: string, content: Buffer, flags = 0) =>
  Buffer.concat([Buffer.from(id), version === 4 ? syncsafe(content.length) : plain(content.length), Buffer.from([0, flags]), content]);
export const text = (version: number, id: string, value: string, flags = 0) =>
  frame(version, id, Buffer.from(`\0${value}`, "latin1"), flags);
export const tag = (version: number, flags: number, body: Buffer) =>
  Buffer.concat([Buffer.from([0x49, 0x44, 0x33, version, 0, flags]), syncsafe(body.length), body]);

/** Unsynchronisation: a zero goes behind every 0xFF that a player could take for the start of sound. */
export function unsynchronise(data: Buffer): Buffer {
  const out: number[] = [];
  for (const [i, byte] of data.entries()) {
    out.push(byte);
    const next = data[i + 1];
    if (byte === 0xff && (next === undefined || next === 0 || next >= 0xe0)) out.push(0);
  }
  return Buffer.from(out);
}

/** The sound of the fixture v24.mp3, without its tag. */
export async function mpegAudio(): Promise<Buffer> {
  const data = await fixture("v24.mp3");
  const size = data.subarray(6, 10).reduce((n, b) => (n << 7) | b, 0);
  return data.subarray(10 + size);
}

export function id3v1({ title = "", artist = "", album = "", year = "", comment = "", track = 0, genre = 255 }) {
  const out = Buffer.alloc(128);
  out.write("TAG", "latin1");
  out.write(title, 3, 30, "latin1");
  out.write(artist, 33, 30, "latin1");
  out.write(album, 63, 30, "latin1");
  out.write(year, 93, 4, "latin1");
  out.write(comment, 97, 28, "latin1");
  out[126] = track;
  out[127] = genre;
  return out;
}
