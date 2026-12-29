/**
 * Where a picture lies inside a FLAC or MP3 file, found by walking the headers: the rest of the file is not read.
 * FLAC: the PICTURE block, https://xiph.org/flac/format.html#metadata_block_picture. MP3: the `APIC` (`PIC`) frame of
 * ID3v2, https://id3.org/id3v2.4.0-frames. Other formats and unusual layouts (unsynchronised or compressed frames)
 * count as without a picture.
 */
import * as fs from "node:fs/promises";

export type EmbeddedPicture = { type: "image/jpeg" | "image/png" | "image/webp" | "image/gif"; start: number; length: number };

/** By what it holds: a name or a declared type is nothing to go by. */
export function pictureType(head: Buffer): EmbeddedPicture["type"] | undefined {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.toString("latin1", 0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (/^GIF8[79]a/.test(head.toString("latin1", 0, 6))) return "image/gif";
  return undefined;
}

/** How far a frame's own fields (names, description) may reach before the picture begins. */
const PREFIX = 4096;
const MAX_BLOCKS = 500;

type Read = (at: number, length: number) => Promise<Buffer>;

const syncsafe = (b: Buffer, at: number) =>
  ((b[at]! & 0x7f) << 21) | ((b[at + 1]! & 0x7f) << 14) | ((b[at + 2]! & 0x7f) << 7) | (b[at + 3]! & 0x7f);

async function found(read: Read, start: number, length: number): Promise<EmbeddedPicture | undefined> {
  if (length <= 0) return undefined;
  const type = pictureType(await read(start, Math.min(12, length)));
  return type && { type, start, length };
}

async function inFlac(read: Read, from: number): Promise<EmbeddedPicture | undefined> {
  let at = from + 4;
  for (let i = 0; i < MAX_BLOCKS; i++) {
    const header = await read(at, 4);
    if (header.length < 4) return undefined;
    const size = header.readUIntBE(1, 3);
    if ((header[0]! & 0x7f) === 6) {
      const head = await read(at + 4, Math.min(size, PREFIX));
      if (head.length < 8) return undefined;
      const mime = head.readUInt32BE(4);
      if (8 + mime + 4 > head.length) return undefined;
      const description = head.readUInt32BE(8 + mime);
      const data = 8 + mime + 4 + description + 16;
      if (data + 4 > head.length) return undefined;
      const length = head.readUInt32BE(data);
      return data + 4 + length <= size ? found(read, at + 4 + data + 4, length) : undefined;
    }
    if (header[0]! & 0x80) return undefined;
    at += 4 + size;
  }
  return undefined;
}

async function inId3(read: Read, header: Buffer): Promise<EmbeddedPicture | undefined> {
  const version = header[3]!;
  const flags = header[5]!;
  if (version < 2 || version > 4 || flags & 0x80) return undefined;
  const end = 10 + syncsafe(header, 6);
  let at = 10;
  if (version >= 3 && flags & 0x40) {
    const extended = await read(at, 4);
    if (extended.length < 4) return undefined;
    at += version === 4 ? syncsafe(extended, 0) : 4 + extended.readUInt32BE(0);
  }
  const headerSize = version === 2 ? 6 : 10;
  for (let i = 0; i < MAX_BLOCKS && at + headerSize <= end; i++) {
    const frame = await read(at, headerSize);
    if (frame.length < headerSize || frame[0] === 0) return undefined;
    const id = frame.toString("latin1", 0, version === 2 ? 3 : 4);
    const size = version === 2 ? frame.readUIntBE(3, 3) : version === 4 ? syncsafe(frame, 4) : frame.readUInt32BE(4);
    // Compressed, encrypted or unsynchronised frames are not looked into
    const plain = version === 2 || (frame[9]! & (version === 4 ? 0x0f : 0xc0)) === 0;
    if ((id === "APIC" || id === "PIC") && plain) {
      const head = await read(at + headerSize, Math.min(size, PREFIX));
      const encoding = head[0]!;
      // MIME type (v2.2: three letters), picture type, description, data
      const mimeEnd = version === 2 ? 4 : head.indexOf(0, 1) + 1;
      if (mimeEnd <= 0) return undefined;
      let data = mimeEnd + 1;
      if (encoding === 1 || encoding === 2) {
        while (data + 1 < head.length && !(head[data] === 0 && head[data + 1] === 0)) data += 2;
        data += 2;
      } else {
        const zero = head.indexOf(0, data);
        if (zero < 0) return undefined;
        data = zero + 1;
      }
      return data < head.length ? found(read, at + headerSize + data, size - data) : undefined;
    }
    at += headerSize + size;
  }
  return undefined;
}

export async function embeddedPicture(file: string): Promise<EmbeddedPicture | undefined> {
  const handle = await fs.open(file, "r");
  try {
    const read: Read = async (at, length) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, at);
      return buffer.subarray(0, bytesRead);
    };
    const head = await read(0, 10);
    const id3 = head.length === 10 && head.toString("latin1", 0, 3) === "ID3";
    const start = id3 ? 10 + syncsafe(head, 6) : 0;
    if ((await read(start, 4)).toString("latin1") === "fLaC") return await inFlac(read, start);
    return id3 ? await inId3(read, head) : undefined;
  } finally {
    await handle.close();
  }
}
