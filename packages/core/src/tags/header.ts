/**
 * The tags of a music file without reading it whole, for looking through a collection: FLAC's metadata blocks, the
 * ID3 tag of an MP3, the `moov` box of an MP4 (the audio is stepped over), the first pages of an Ogg stream. Whether
 * the audio behind them is sound stays unknown. Writing goes on reading the whole file (`writeTags`).
 */
import * as fs from "node:fs/promises";
import { clean, notMusic, unreadable, unsupported } from "./format.ts";
import { readId3, syncsafe } from "./id3.ts";
import { readMoov } from "./mp4.ts";
import { crc } from "./ogg.ts";
import { TagError, type TagFormat, type TagValues } from "./types.ts";
import { parseComments, readComments } from "./vorbis.ts";

export type Header = { format: TagFormat; tags: TagValues; picture: boolean };

/** More than this of one tag is not held in memory. */
const MAX_TAG = 64 * 1024 ** 2;
const MAX_BLOCKS = 2000;

type Reader = { size: number; read: (at: number, length: number) => Promise<Buffer> };

/** The bytes asked for, all of them. */
async function exactly({ size, read }: Reader, at: number, length: number): Promise<Buffer> {
  if (length > MAX_TAG) throw unsupported("tag over 64 MB");
  if (at + length > size) throw unreadable("the file is cut off");
  const data = await read(at, length);
  if (data.length !== length) throw unreadable("the file is cut off");
  return data;
}

const PICTURE_COMMENT = /^(METADATA_BLOCK_PICTURE|COVERART)$/;

function vorbis(data: Buffer, from: number) {
  const comments = parseComments(data, from);
  return { tags: readComments(data, comments), picture: comments.list.some((c) => PICTURE_COMMENT.test(c.key)), end: comments.end };
}

async function flac(file: Reader, start: number): Promise<Header> {
  let at = start + 4;
  let tags: TagValues = {};
  let picture = false;
  let type = -1;
  for (let last = false, i = 0; !last; i++) {
    if (i >= MAX_BLOCKS) throw unreadable("endless FLAC metadata");
    const head = await exactly(file, at, 4);
    last = Boolean(head[0]! & 0x80);
    type = head[0]! & 0x7f;
    const length = head.readUIntBE(1, 3);
    if (type === 127 || (i === 0 && type !== 0)) throw unreadable("no FLAC stream information");
    if (at + 4 + length > file.size) throw unreadable("FLAC metadata is cut off");
    if (type === 4) {
      const found = vorbis(await exactly(file, at + 4, length), 0);
      tags = found.tags;
      picture ||= found.picture;
    } else if (type === 6) picture = true;
    at += 4 + length;
  }
  const frame = await exactly(file, at, 2);
  if (frame[0] !== 0xff || (frame[1]! & 0xfc) !== 0xf8) throw unreadable("no FLAC audio frame");
  return { format: "flac", tags, picture };
}

async function mp3(file: Reader, end: number): Promise<Header> {
  const tag = end ? await exactly(file, 0, end) : Buffer.alloc(0);
  const tail = !end && file.size >= 128 ? await exactly(file, file.size - 128, 128) : Buffer.alloc(0);
  const head = await file.read(end, 65536);
  if (!head.some((b, i) => b === 0xff && (head[i + 1]! & 0xe0) === 0xe0 && (head[i + 1]! & 0x06) !== 0)) throw unreadable("no MPEG audio");
  return { format: "mp3", ...readId3(tag, tail) };
}

async function mp4(file: Reader): Promise<Header> {
  let moov: { at: number; length: number } | undefined;
  let audio = false;
  for (let at = 0, i = 0; at < file.size; i++) {
    if (i >= MAX_BLOCKS) throw unreadable("endless MP4 boxes");
    const head = await exactly(file, at, Math.min(16, file.size - at));
    if (head.length < 8) throw unreadable("MP4 box is cut off");
    const type = head.toString("latin1", 4, 8);
    let length = head.readUInt32BE(0);
    if (length === 1 && head.length === 16) length = Number(head.readBigUInt64BE(8));
    else if (length === 0) length = file.size - at;
    if (length < 8 || at + length > file.size) throw unreadable("MP4 box is cut off");
    if (type === "moov") {
      if (moov) throw unsupported("two moov boxes");
      moov = { at, length };
    } else if (type === "moof") throw unsupported("fragmented MP4");
    else if (type === "mdat") audio = true;
    at += length;
  }
  if (!moov) throw unreadable("no moov box");
  if (!audio) throw unreadable("no audio data");
  return { format: "mp4", ...readMoov(await exactly(file, moov.at, moov.length)) };
}

/** The packets at the start of the stream, page by page, until the comment header is whole. */
async function ogg(file: Reader): Promise<Header> {
  let at = 0;
  let serial: number | undefined;
  let opus = false;
  const comment: Buffer[] = [];
  let held = 0;
  for (let page = 0; ; page++) {
    const head = await exactly(file, at, 27);
    if (head.toString("latin1", 0, 4) !== "OggS" || head[4] !== 0) throw unreadable("broken Ogg page");
    const segments = await exactly(file, at + 27, head[26]!);
    const length = segments.reduce((sum, s) => sum + s, 0);
    const body = await exactly(file, at + 27 + segments.length, length);
    const sum = crc(crc(crc(crc(0, head.subarray(0, 22)), Buffer.alloc(4)), head.subarray(26)), Buffer.concat([segments, body]));
    if (sum !== head.readUInt32LE(22)) throw unreadable("Ogg page with a wrong checksum");
    serial ??= head.readUInt32LE(14);
    if (head.readUInt32LE(14) !== serial) throw unsupported("more than one stream in one Ogg file");
    at += 27 + segments.length + length;
    if (page === 0) {
      const start = body.toString("latin1", 0, 8);
      opus = start === "OpusHead";
      if (!opus && !start.startsWith("\x01vorbis")) throw unsupported("neither Vorbis nor Opus");
      continue;
    }
    let from = 0;
    for (const segment of segments) {
      comment.push(body.subarray(from, from + segment));
      from += segment;
      held += segment;
      if (held > MAX_TAG) throw unsupported("tag over 64 MB");
      if (segment === 255) continue;
      const packet = Buffer.concat(comment);
      const magic = opus ? "OpusTags" : "\x03vorbis";
      if (packet.toString("latin1", 0, magic.length) !== magic) throw unreadable("no comment header");
      const { tags, picture } = vorbis(packet, magic.length);
      return { format: opus ? "opus" : "ogg", tags: clean(tags), picture };
    }
  }
}

/** `onRead`: told the size of every read, for tests. */
export async function readHeader(path: string, onRead?: (bytes: number) => void): Promise<Header> {
  const stat = await fs.lstat(path);
  if (!stat.isFile()) throw new TagError("not-a-file", `Not a regular file: ${path}`);
  const handle = await fs.open(path, "r");
  try {
    const file: Reader = {
      size: stat.size,
      read: async (at, length) => {
        const buffer = Buffer.alloc(Math.max(0, Math.min(length, stat.size - at)));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, at);
        onRead?.(bytesRead);
        return buffer.subarray(0, bytesRead);
      },
    };
    const head = await file.read(0, 12);
    const id3 = head.length > 10 && head.toString("latin1", 0, 3) === "ID3";
    const start = id3 ? Math.min(10 + syncsafe(head, 6), file.size) : 0;
    const magic = (start ? await file.read(start, 4) : head.subarray(0, 4)).toString("latin1");
    if (magic === "fLaC") return await flac(file, start);
    if (magic === "OggS" && !id3) return await ogg(file);
    if (head.toString("latin1", 4, 8) === "ftyp") return await mp4(file);
    if (id3 || (head[0] === 0xff && (head[1]! & 0xe0) === 0xe0 && (head[1]! & 0x06) !== 0)) return await mp3(file, start);
    throw notMusic();
  } catch (e) {
    if (e instanceof RangeError) throw unreadable(e.message);
    throw e;
  } finally {
    await handle.close();
  }
}
