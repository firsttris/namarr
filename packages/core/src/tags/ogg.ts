/**
 * Ogg pages (https://xiph.org/ogg/doc/framing.html) with Vorbis (https://xiph.org/vorbis/doc/Vorbis_I_spec.html) or
 * Opus (RFC 7845). The comment packet is written anew; when it then takes another number of pages, the later pages get
 * new numbers and checksums, their content stays.
 */
import { type Parsed, unreadable, unsupported } from "./format.ts";
import { bytesOf, lengthOf, type Piece, sha256, sha256Of, span } from "./pieces.ts";
import { keptComments, parseComments, readComments, writeComments } from "./vorbis.ts";

const CRC = new Uint32Array(256).map((_, i) => {
  let r = i << 24;
  for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
  return r >>> 0;
});

export function crc(crcSoFar: number, data: Uint8Array): number {
  let c = crcSoFar;
  for (let i = 0; i < data.length; i++) c = ((c << 8) ^ CRC[(c >>> 24) ^ data[i]!]!) >>> 0;
  return c;
}

type Page = { at: number; flags: number; segments: number[]; body: number; end: number; serial: number; sequence: number };

const ZERO = Buffer.alloc(4);

function parsePages(data: Buffer): Page[] {
  const pages: Page[] = [];
  for (let at = 0; at < data.length; ) {
    if (at + 27 > data.length || data.toString("latin1", at, at + 4) !== "OggS" || data[at + 4] !== 0) throw unreadable("broken Ogg page");
    const count = data[at + 26]!;
    const body = at + 27 + count;
    if (body > data.length) throw unreadable("Ogg page is cut off");
    const segments = [...data.subarray(at + 27, body)];
    const end = body + segments.reduce((a, b) => a + b, 0);
    if (end > data.length) throw unreadable("Ogg page is cut off");
    const sum = crc(crc(crc(0, data.subarray(at, at + 22)), ZERO), data.subarray(at + 26, end));
    // Checked here: writing new checksums must not make a damaged page look sound
    if (sum !== data.readUInt32LE(at + 22)) throw unreadable("Ogg page with a wrong checksum");
    pages.push({
      at,
      flags: data[at + 5]!,
      segments,
      body,
      end,
      serial: data.readUInt32LE(at + 14),
      sequence: data.readUInt32LE(at + 18),
    });
    at = end;
  }
  return pages;
}

/** A packet as the spans of the file it lies in. */
type Packet = { spans: { at: number; end: number }[]; data: Buffer };

/** Where bytes of a packet lie in the file. */
const slicer = (packet: Packet) => (from: number, to: number) => {
  const out: Piece[] = [];
  let start = 0;
  for (const { at, end } of packet.spans) {
    const length = end - at;
    const [a, b] = [Math.max(from - start, 0), Math.min(to - start, length)];
    if (a < b) out.push(span(at + a, at + b));
    start += length;
  }
  return out;
};

/** Cuts the pieces after `length` bytes; `pieces` keeps the rest. */
function take(pieces: Piece[], length: number): Piece[] {
  const out: Piece[] = [];
  for (let left = length; left > 0; ) {
    const piece = pieces.shift()!;
    if (piece.length <= left) {
      out.push(piece);
      left -= piece.length;
      continue;
    }
    if (piece instanceof Uint8Array) {
      out.push(piece.subarray(0, left));
      pieces.unshift(piece.subarray(left));
    } else {
      out.push({ at: piece.at, length: left });
      pieces.unshift({ at: piece.at + left, length: piece.length - left });
    }
    left = 0;
  }
  return out;
}

/** Packets as new pages, from sequence number 1 on. */
function paginate(data: Buffer, serial: number, packets: Piece[][]): Piece[][] {
  const rest = packets.flat();
  const segments = packets.flatMap((packet) => {
    const length = lengthOf(packet);
    return [...Array<number>(Math.floor(length / 255)).fill(255), length % 255];
  });
  const pages: Piece[][] = [];
  for (let first = 0; first < segments.length; first += 255) {
    const own = segments.slice(first, first + 255);
    const body = take(
      rest,
      own.reduce((a, b) => a + b, 0),
    );
    const header = Buffer.alloc(27 + own.length);
    header.write("OggS", 0, "latin1");
    header[5] = first > 0 && segments[first - 1] === 255 ? 1 : 0;
    // No packet ends on the page: no position
    if (own.every((s) => s === 255)) header.fill(0xff, 6, 14);
    header.writeUInt32LE(serial, 14);
    header.writeUInt32LE(pages.length + 1, 18);
    header[26] = own.length;
    header.set(own, 27);
    header.writeUInt32LE(
      body.reduce((sum, piece) => crc(sum, bytesOf(data, piece)), crc(0, header)),
      22,
    );
    pages.push([header, ...body]);
  }
  return pages;
}

export function parseOgg(data: Buffer): Parsed {
  const pages = parsePages(data);
  const head = pages[0];
  if (!head) throw unreadable("empty file");
  for (const [i, page] of pages.entries()) {
    if (page.serial !== head.serial || (i > 0 && page.flags & 2)) throw unsupported("more than one stream in one Ogg file");
    if (page.sequence !== head.sequence + i) throw unreadable("Ogg pages are missing");
  }
  if (!(pages.at(-1)!.flags & 4)) throw unreadable("the Ogg stream has no end");
  const start = data.toString("latin1", head.body, head.body + 8);
  const opus = start === "OpusHead";
  if (!opus && !start.startsWith("\x01vorbis")) throw unsupported("neither Vorbis nor Opus");
  if (head.sequence !== 0 || head.segments.at(-1) === 255) throw unsupported("unusual first Ogg page");

  const wanted = opus ? 1 : 2;
  const packets: Packet[] = [];
  let open: { at: number; end: number }[] = [];
  let index = 1;
  for (; packets.length < wanted; index++) {
    const page = pages[index];
    if (!page) throw unreadable("Ogg headers are cut off");
    let at = page.body;
    for (const [s, length] of page.segments.entries()) {
      open.push({ at, end: at + length });
      at += length;
      if (length === 255) continue;
      packets.push({ spans: open, data: Buffer.concat(open.map((o) => data.subarray(o.at, o.end))) });
      open = [];
      // The audio starts on a page of its own, says each specification
      if (packets.length === wanted && s !== page.segments.length - 1) throw unsupported("audio on the header page");
    }
  }
  const audioPages = pages.slice(index);
  const [packet, setup] = packets as [Packet, Packet?];
  const magic = opus ? "OpusTags" : "\x03vorbis";
  if (packet.data.toString("latin1", 0, magic.length) !== magic) throw unreadable("no comment header");
  const comments = parseComments(packet.data, magic.length);
  if (!opus && !(packet.data[comments.end]! & 1)) throw unreadable("Vorbis comment header without its end mark");

  return {
    format: opus ? "opus" : "ogg",
    tags: readComments(packet.data, comments),
    stored: (values) => values,
    write(values, fields) {
      const slice = slicer(packet);
      const comment = [
        ...slice(0, magic.length),
        ...writeComments(magic.length, comments, values, fields, slice),
        ...slice(comments.end, packet.data.length),
      ];
      const made = paginate(data, head.serial, [comment, ...(setup ? [slicer(setup)(0, setup.data.length)] : [])]);
      const shift = made.length - (index - 1);
      const out: Piece[] = [span(0, head.end), ...made.flat()];
      for (const page of audioPages) {
        if (!shift) {
          out.push(span(page.at, page.end));
          continue;
        }
        const sequence = Buffer.alloc(8);
        sequence.writeUInt32LE((page.sequence + shift) >>> 0, 0);
        const rest = data.subarray(page.at + 26, page.end);
        sequence.writeUInt32LE(crc(crc(crc(crc(0, data.subarray(page.at, page.at + 18)), sequence.subarray(0, 4)), ZERO), rest), 4);
        out.push(span(page.at, page.at + 18), sequence, span(page.at + 26, page.end));
      }
      return out;
    },
    kept: (fields) => [
      sha256(data.subarray(0, head.end)),
      ...(setup ? [sha256(setup.data)] : []),
      sha256(packet.data.subarray(comments.end)),
      ...keptComments(packet.data, magic.length, comments, fields),
    ],
    // What each page says of its sound: where it stands, how it is cut, and its bytes
    audio: () => sha256Of(audioPages.flatMap((p) => [data.subarray(p.at + 4, p.at + 18), data.subarray(p.at + 26, p.end)])),
  };
}
