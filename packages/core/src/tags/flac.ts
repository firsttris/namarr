/** FLAC metadata blocks, https://xiph.org/flac/format.html (RFC 9639). Only the comment block and padding change. */
import { type Parsed, uint32, unreadable, unsupported } from "./format.ts";
import { lengthOf, type Piece, sha256, span } from "./pieces.ts";
import { emptyComments, keptComments, parseComments, readComments, writeComments } from "./vorbis.ts";

const STREAMINFO = 0;
const PADDING = 1;
const COMMENT = 4;
/** What the 24 bits of a block's length hold. */
const MAX_BLOCK = 0xffffff;

type Block = { at: number; type: number; length: number; last: boolean };

const header = (type: number, length: number, last: boolean) => {
  const out = uint32(length);
  out[0] = type | (last ? 0x80 : 0);
  return out;
};

/** `start`: of "fLaC"; some files have an ID3 tag before it, which stays as it is. */
export function parseFlac(data: Buffer, start: number): Parsed {
  const blocks: Block[] = [];
  let at = start + 4;
  for (let last = false; !last; ) {
    if (at + 4 > data.length) throw unreadable("FLAC metadata is cut off");
    last = Boolean(data[at]! & 0x80);
    const block = { at, type: data[at]! & 0x7f, length: data.readUIntBE(at + 1, 3), last };
    if (block.type === 127) throw unreadable("invalid FLAC block");
    at += 4 + block.length;
    if (at > data.length) throw unreadable("FLAC metadata is cut off");
    blocks.push(block);
  }
  const frames = at;
  if (blocks[0]?.type !== STREAMINFO) throw unreadable("no FLAC stream information");
  // A frame starts with 14 set bits
  if (data[frames] !== 0xff || (data[frames + 1]! & 0xfc) !== 0xf8) throw unreadable("no FLAC audio frame");
  const found = blocks.filter((b) => b.type === COMMENT);
  if (found.length > 1) throw unsupported("two comment blocks");
  const body = (b: Block) => data.subarray(b.at + 4, b.at + 4 + b.length);
  const own = found[0] ? body(found[0]) : emptyComments();
  const comments = parseComments(own, 0);
  if (comments.end !== own.length) throw unsupported("bytes after the last comment");

  return {
    format: "flac",
    tags: readComments(own, comments),
    stored: (values) => values,
    write(values, fields) {
      const offset = found[0] ? found[0].at + 4 : undefined;
      // Without a block, the empty one is new bytes
      const slice = (from: number, end: number): Piece[] =>
        offset === undefined ? [own.subarray(from, end)] : [span(offset + from, offset + end)];
      const written = writeComments(0, comments, values, fields, slice);
      const length = lengthOf(written);
      if (length > MAX_BLOCK) throw unsupported("comments too long for FLAC");
      const delta = length - (found[0]?.length ?? -4);
      // Padding takes up the difference, so that the file keeps its size where it can
      const padding = blocks.find((b) => b.type === PADDING && b.length - delta >= 0 && b.length - delta <= MAX_BLOCK);
      const out: Piece[] = [span(0, start + 4)];
      for (const b of blocks) {
        const end = b.at + 4 + b.length;
        if (b === found[0]) out.push(header(COMMENT, length, b.last), ...written);
        else if (b === padding) {
          const left = b.length - delta;
          out.push(header(PADDING, left, b.last), span(b.at + 4, b.at + 4 + Math.min(left, b.length)));
          if (left > b.length) out.push(Buffer.alloc(left - b.length));
        } else if (b === blocks[0] && !found[0]) {
          // The new block goes right behind the stream information
          out.push(header(STREAMINFO, b.length, false), span(b.at + 4, end), header(COMMENT, length, b.last), ...written);
        } else out.push(span(b.at, end));
      }
      out.push(span(frames, data.length));
      return out;
    },
    kept: (fields) => [
      sha256(data.subarray(0, start + 4)),
      ...blocks.filter((b) => b.type !== PADDING && b.type !== COMMENT).map((b) => `${b.type} ${sha256(body(b))}`),
      // The empty comments of a file that had none are the same as the ones written for it
      ...keptComments(own, 0, comments, fields),
    ],
    audio: () => sha256(data.subarray(frames)),
  };
}
