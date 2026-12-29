/**
 * ID3v2.3 and 2.4 (https://id3.org/id3v2.3.0, https://id3.org/id3v2.4.0-structure). A tag keeps its version. Frames
 * that hold none of the changed fields are taken over byte by byte; an ID3v1 or APE tag at the end is left alone.
 */
import { clean, numberPair, type Parsed, unreadable, unsupported } from "./format.ts";
import { type Piece, sha256, span } from "./pieces.ts";
import type { Field, TagValues } from "./types.ts";

const UFID_OWNER = "http://musicbrainz.org";
const TEXT: Partial<Record<Field, string>> = { artist: "TPE1", albumArtist: "TPE2", album: "TALB", title: "TIT2" };
/** The descriptions of TXXX frames, as Picard writes them. */
const FREE: Partial<Record<Field, string>> = {
  releaseTrackId: "MusicBrainz Release Track Id",
  releaseId: "MusicBrainz Album Id",
  releaseGroupId: "MusicBrainz Release Group Id",
  artistIds: "MusicBrainz Artist Id",
  albumArtistIds: "MusicBrainz Album Artist Id",
};
const LISTS = new Set<Field>(["artist", "albumArtist", "artistIds", "albumArtistIds"]);
const PADDING = 1024;

/** The format flags of a frame: unsynchronised, and its length before that or compression in front (2.4). */
const UNSYNCHRONISED = 0x02;
const LENGTH_GIVEN = 0x01;
/** Grouping, compression and encryption (2.4): such a frame is kept as it is and never read. */
const OPAQUE_24 = 0x4c;

type Frame = {
  id: string;
  /** Format flags still to be applied to `content`: 0 means it can be read. */
  flags: number;
  content: Buffer;
  /** Header and content as they are without unsynchronisation: what is compared after writing. */
  whole: Buffer;
  /** What is written where the frame is kept. */
  piece: Piece;
};

export const syncsafe = (data: Buffer, at: number) => {
  const bytes = data.subarray(at, at + 4);
  if (bytes.length < 4 || bytes.some((b) => b > 0x7f)) throw unreadable("invalid ID3 size");
  return (bytes[0]! << 21) | (bytes[1]! << 14) | (bytes[2]! << 7) | bytes[3]!;
};

const size = (version: number, length: number) => {
  const out = Buffer.alloc(4);
  if (version === 3) out.writeUInt32BE(length);
  else for (let i = 0; i < 4; i++) out[i] = (length >>> (21 - 7 * i)) & 0x7f;
  return out;
};

/** Takes out the zero that unsynchronisation puts behind 0xFF. What looks like the start of sound was never done. */
function resynchronise(data: Buffer): Buffer {
  const out = Buffer.alloc(data.length);
  let length = 0;
  for (let i = 0; i < data.length; i++) {
    out[length++] = data[i]!;
    if (data[i] !== 0xff) continue;
    if (data[i + 1]! >= 0xe0) throw unsupported("tag marked as unsynchronised that is not");
    if (data[i + 1] === 0) i++;
  }
  return out.subarray(0, length);
}

const frameOf = (version: number, id: string, flags: number, content: Buffer, status = 0) =>
  Buffer.concat([Buffer.from(id, "latin1"), size(version, content.length), Buffer.from([status, flags]), content]);

/** The tag at the start of the file. `framesEnd`: where its padding starts in the file. */
function parseTag(data: Buffer) {
  if (data.toString("latin1", 0, 3) !== "ID3") return { version: 4, frames: [] as Frame[], end: 0, framesEnd: 0 };
  const version = data[3]!;
  if (version !== 3 && version !== 4) throw unsupported(`ID3v2.${version}`);
  // An extended header or a footer are rare, and each changes how the frames are to be written
  if (data[5]! & 0x7f) throw unsupported("ID3 tag with an extended header, a footer or another flag");
  const unsynchronised = Boolean(data[5]! & 0x80);
  const end = 10 + syncsafe(data, 6);
  if (end > data.length) throw unreadable("ID3 tag is cut off");
  // 2.3 unsynchronises the tag as a whole, 2.4 each frame by itself
  const whole23 = unsynchronised && version === 3;
  const body = whole23 ? resynchronise(data.subarray(10, end)) : data.subarray(10, end);
  const frames: Frame[] = [];
  let at = 0;
  while (at + 10 <= body.length && body[at] !== 0) {
    const id = body.toString("latin1", at, at + 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) throw unreadable("invalid ID3 frame");
    const length = version === 4 ? syncsafe(body, at + 4) : body.readUInt32BE(at + 4);
    if (at + 10 + length > body.length) throw unreadable("ID3 frame is cut off");
    const [status, format] = [body[at + 8]!, body[at + 9]!];
    let content = body.subarray(at + 10, at + 10 + length);
    let flags = format;
    if (version === 4) {
      if (unsynchronised && !(format & UNSYNCHRONISED)) throw unsupported("tag and frames disagree about unsynchronisation");
      if (format & UNSYNCHRONISED) {
        content = resynchronise(content);
        flags &= ~UNSYNCHRONISED;
      }
      if (flags & LENGTH_GIVEN && !(flags & OPAQUE_24)) {
        if (content.length < 4 || syncsafe(content, 0) !== content.length - 4) throw unreadable("ID3 frame with a wrong length");
        content = content.subarray(4);
        flags &= ~LENGTH_GIVEN;
      }
    }
    const canonical = flags === format ? body.subarray(at, at + 10 + length) : frameOf(version, id, flags, content, status);
    frames.push({ id, flags, content, whole: canonical, piece: unsynchronised ? canonical : span(10 + at, 10 + at + 10 + length) });
    at += 10 + length;
  }
  if (body.subarray(at).some((b) => b !== 0)) throw unreadable("data between the ID3 frames");
  return { version, frames, end, framesEnd: unsynchronised ? end : 10 + at };
}

/** Another tag than the one at the start would keep the old values, and some players would show those. */
function checkOtherTags(data: Buffer, end: number) {
  let at = end;
  while (data[at] === 0) at++;
  if (data.toString("latin1", at, at + 3) === "ID3" && data[at + 3]! < 5) throw unsupported("a second ID3 tag");
  for (const back of [10, 138])
    if (data.length > back && data.toString("latin1", data.length - back, data.length - back + 3) === "3DI")
      throw unsupported("an ID3v2 tag at the end of the file");
}

/**
 * What an ID3v1 tag holds, as ID3v2.4 frames: a player reads a v2 tag first, so a new one has to take over what v1
 * says, or it would vanish from view. The v1 block itself stays.
 */
function framesOfV1(data: Buffer): Frame[] {
  const tag = data.subarray(-128);
  if (data.length < 128 || tag.toString("latin1", 0, 3) !== "TAG") return [];
  const field = (from: number, to: number) => tag.toString("latin1", from, to).split("\0")[0]!.trimEnd();
  const utf8 = (text: string) => Buffer.concat([Buffer.from([3]), Buffer.from(text, "utf8")]);
  // v1.1: a zero and then the track number in the last two bytes of the comment
  const track = tag[125] === 0 ? tag[126]! : 0;
  const year = field(93, 97);
  const comment = field(97, track ? 125 : 127);
  const found: [string, Buffer | undefined][] = [
    ["TIT2", field(3, 33) ? utf8(field(3, 33)) : undefined],
    ["TPE1", field(33, 63) ? utf8(field(33, 63)) : undefined],
    ["TALB", field(63, 93) ? utf8(field(63, 93)) : undefined],
    ["TDRC", /^\d{4}$/.test(year) ? utf8(year) : undefined],
    ["TRCK", track ? utf8(String(track)) : undefined],
    // 2.4 takes the v1 genre by its number
    ["TCON", tag[127] === 255 ? undefined : utf8(String(tag[127]))],
    ["COMM", comment ? Buffer.concat([Buffer.from("\x03XXX\0", "latin1"), Buffer.from(comment, "utf8")]) : undefined],
  ];
  return found.flatMap(([id, content]) => {
    if (!content) return [];
    const whole = frameOf(4, id, 0, content);
    return [{ id, flags: 0, content, whole, piece: whole }];
  });
}

/** Where the string at `from` ends, and where the next one begins. */
function terminator(body: Buffer, from: number, wide: boolean): [number, number] {
  if (!wide) {
    const zero = body.indexOf(0, from);
    return zero < 0 ? [body.length, body.length] : [zero, zero + 1];
  }
  for (let i = from; i + 1 < body.length; i += 2) if (body[i] === 0 && body[i + 1] === 0) return [i, i + 2];
  return [body.length, body.length];
}

function decode(bytes: Buffer, encoding: number): string {
  if (encoding === 0) return bytes.toString("latin1");
  if (encoding === 3) return bytes.toString("utf8");
  const bom = bytes.length >= 2 ? (bytes.readUInt16BE(0) === 0xfffe ? "le" : bytes.readUInt16BE(0) === 0xfeff ? "be" : "") : "";
  const rest = Buffer.from(bytes.subarray(bom ? 2 : 0, (bom ? 2 : 0) + ((bytes.length - (bom ? 2 : 0)) & ~1)));
  const little = bom ? bom === "le" : encoding === 1;
  return (little ? rest : rest.swap16()).toString("utf16le");
}

/** The strings of a text frame's body (encoding byte first). */
function strings(body: Buffer): string[] {
  const encoding = body[0] ?? 0;
  const out: string[] = [];
  for (let at = 1; at < body.length; ) {
    const [end, next] = terminator(body, at, encoding === 1 || encoding === 2);
    out.push(decode(body.subarray(at, end), encoding));
    at = next;
  }
  while (out.length && !out.at(-1)) out.pop();
  return out;
}

/** Which field a frame holds. */
const fieldsOf = (f: Frame): Field[] => {
  if (f.id === "TXXX") {
    // Unreadable, it is none that could be told: see `check`
    if (f.flags) return [];
    const description = strings(f.content)[0]?.toLowerCase();
    return (Object.keys(FREE) as Field[]).filter((field) => FREE[field]!.toLowerCase() === description);
  }
  if (f.id === "UFID") return !f.flags && f.content.toString("latin1").startsWith(`${UFID_OWNER}\0`) ? ["recordingId"] : [];
  if (f.id === "TRCK") return ["track", "trackTotal"];
  if (f.id === "TPOS") return ["disc", "discTotal"];
  if (f.id === "TDRC" || f.id === "TYER" || f.id === "TDAT") return ["date"];
  return (Object.keys(TEXT) as Field[]).filter((field) => TEXT[field] === f.id);
};
function tagsOfFrames(version: number, frames: Frame[]): TagValues {
  // A compressed or encrypted frame cannot be read: its value is unknown
  const readable = frames.filter((f) => f.flags === 0);
  const textOf = (id: string) => readable.filter((f) => f.id === id).map((f) => strings(f.content))[0] ?? [];
  const values: Record<string, unknown> = {};
  for (const [field, id] of Object.entries(TEXT)) {
    const all = textOf(id);
    values[field] = LISTS.has(field as Field) ? all : all[0];
  }
  for (const field of Object.keys(FREE) as Field[]) {
    const frame = readable.find((f) => f.id === "TXXX" && fieldsOf(f).includes(field));
    // ID3v2.3 has no list: Picard joins with a slash, which no ID holds
    let all = frame ? strings(frame.content).slice(1) : [];
    if (version === 3) all = all.flatMap((v) => v.split("/"));
    values[field] = LISTS.has(field) ? all : all[0];
  }
  const ufid = readable.find((f) => f.id === "UFID" && fieldsOf(f).length);
  values.recordingId = ufid && ufid.content.toString("latin1", UFID_OWNER.length + 1);
  [values.track, values.trackTotal] = numberPair(textOf("TRCK")[0]);
  [values.disc, values.discTotal] = numberPair(textOf("TPOS")[0]);
  let date = textOf("TDRC")[0]?.slice(0, 10);
  const year = textOf("TYER")[0];
  if (!date && year) {
    const day = /^(\d\d)(\d\d)$/.exec(textOf("TDAT")[0] ?? "");
    date = day ? `${year}-${day[2]}-${day[1]}` : year;
  }
  values.date = date;
  return clean(values as TagValues);
}

/**
 * The tags of a tag that was read on its own: `tag` is the whole ID3v2 tag, or empty, then `tail` (the last 128 bytes)
 * may hold ID3v1. `picture`: an attached picture is among the frames.
 */
export function readId3(tag: Buffer, tail: Buffer): { tags: TagValues; picture: boolean } {
  const found = parseTag(tag);
  const frames = found.end ? found.frames : framesOfV1(tail);
  return { tags: tagsOfFrames(found.version, frames), picture: frames.some((f) => f.id === "APIC") };
}

export function parseMp3(data: Buffer): Parsed {
  const found = parseTag(data);
  const { version, end, framesEnd } = found;
  checkOtherTags(data, end);
  const frames = end ? found.frames : framesOfV1(data);
  // Junk or zeros may stand before the first frame, not a whole other file
  const head = data.subarray(end, end + 65536);
  if (!head.some((b, i) => b === 0xff && (head[i + 1]! & 0xe0) === 0xe0 && (head[i + 1]! & 0x06) !== 0)) throw unreadable("no MPEG audio");

  /** The fields a frame that cannot be read may hold. */
  const hidden = (f: Frame): Field[] =>
    f.id === "TXXX" ? (Object.keys(FREE) as Field[]) : f.id === "UFID" ? ["recordingId"] : fieldsOf(f);

  const frame = (id: string, content: Buffer) => frameOf(version, id, 0, content);

  const textFrame = (id: string, texts: string[], description?: string) => {
    const all = description === undefined ? texts : [description, ...texts];
    if (version === 4) return frame(id, Buffer.concat([Buffer.from([3]), Buffer.from(all.join("\0"), "utf8")]));
    const joined = description === undefined ? [texts.join("/")] : [description, texts.join("/")];
    const latin = joined.every((t) => [...t].every((c) => c.codePointAt(0)! < 256));
    const parts = joined.map((t) => (latin ? Buffer.from(t, "latin1") : Buffer.from(`\ufeff${t}`, "utf16le")));
    const zero = Buffer.alloc(latin ? 1 : 2);
    return frame(id, Buffer.concat([Buffer.from([latin ? 0 : 1]), ...parts.flatMap((part, i) => (i ? [zero, part] : [part]))]));
  };

  /** The new frames for one field (or a pair). */
  const made = (values: TagValues, field: Field): [string, Buffer[]] => {
    const value = values[field];
    const list = value === undefined ? [] : Array.isArray(value) ? value : [String(value)];
    const pair = (id: string, n?: number, total?: number) => (n ? [textFrame(id, [total ? `${n}/${total}` : String(n)])] : []);
    if (field === "track" || field === "trackTotal") return ["TRCK", pair("TRCK", values.track, values.trackTotal)];
    if (field === "disc" || field === "discTotal") return ["TPOS", pair("TPOS", values.disc, values.discTotal)];
    if (field === "recordingId") return [field, list.map((id) => frame("UFID", Buffer.from(`${UFID_OWNER}\0${id}`, "latin1")))];
    if (field === "date") {
      if (!values.date) return [field, []];
      if (version === 4) return [field, [textFrame("TDRC", [values.date])]];
      const [year, month, day] = values.date.split("-");
      return [field, [textFrame("TYER", [year!]), ...(day ? [textFrame("TDAT", [`${day}${month}`])] : [])]];
    }
    if (FREE[field]) return [field, list.length ? [textFrame("TXXX", list, FREE[field])] : []];
    return [field, list.length ? [textFrame(TEXT[field]!, list)] : []];
  };

  return {
    format: "mp3",
    tags: tagsOfFrames(version, frames),
    check(fields) {
      if (frames.some((f) => f.flags && hidden(f).some((field) => fields.has(field))))
        throw unsupported("a tag to be changed sits in a compressed or encrypted frame");
    },
    stored(values) {
      const out = { ...values };
      // The number and its total share a frame
      if (!out.track) out.trackTotal = undefined;
      if (!out.disc) out.discTotal = undefined;
      if (version === 3) {
        if (out.artist) out.artist = [out.artist.join("/")];
        if (out.albumArtist) out.albumArtist = [out.albumArtist.join("/")];
        // TYER and TDAT: a year, or a whole day
        if (out.date?.length === 7) out.date = out.date.slice(0, 4);
      }
      return clean(out);
    },
    write(values, fields) {
      const added = new Map<string, Buffer[]>();
      for (const field of fields) {
        const [slot, buffers] = made(values, field);
        added.set(slot, buffers);
      }
      const slotOf = (field: Field) =>
        field === "track" || field === "trackTotal" ? "TRCK" : field === "disc" || field === "discTotal" ? "TPOS" : field;
      const list: Piece[] = [];
      const add = (slot: string) => {
        list.push(...(added.get(slot) ?? []));
        added.delete(slot);
      };
      for (const f of frames) {
        const changed = fieldsOf(f).find((field) => fields.has(field));
        if (changed) add(slotOf(changed));
        else list.push(f.piece);
      }
      for (const slot of [...added.keys()]) add(slot);
      const length = list.reduce((sum, piece) => sum + piece.length, 0);
      // The old room is kept where the frames fit: nothing behind the tag moves
      const room = end && length <= end - 10 ? end - 10 : length + PADDING;
      if (room >= 1 << 28) throw unsupported("tag too large for ID3");
      const header = Buffer.from([0x49, 0x44, 0x33, version, 0, 0, ...size(4, room)]);
      const spare = Math.min(room - length, Math.max(end - framesEnd, 0));
      return [
        header,
        ...list,
        ...(spare ? [span(framesEnd, framesEnd + spare)] : []),
        Buffer.alloc(room - length - spare),
        span(end, data.length),
      ];
    },
    kept: (fields) => [
      `2.${version}`,
      ...frames.filter((f) => !fieldsOf(f).some((field) => fields.has(field))).map((f) => sha256(f.whole)),
    ],
    audio: () => sha256(data.subarray(end)),
  };
}
