/** Vorbis comments (https://xiph.org/vorbis/doc/v-comment.html), as FLAC, Ogg Vorbis and Opus carry them. */
import { clean, numberPair, unreadable } from "./format.ts";
import { type Piece, sha256 } from "./pieces.ts";
import type { Field, TagValues } from "./types.ts";

/** The first is read and written; the others are written with it and removed with it. */
const KEYS: Record<Field, readonly string[]> = {
  artist: ["ARTIST"],
  albumArtist: ["ALBUMARTIST"],
  album: ["ALBUM"],
  title: ["TITLE"],
  track: ["TRACKNUMBER"],
  trackTotal: ["TRACKTOTAL", "TOTALTRACKS"],
  disc: ["DISCNUMBER"],
  discTotal: ["DISCTOTAL", "TOTALDISCS"],
  date: ["DATE"],
  recordingId: ["MUSICBRAINZ_TRACKID"],
  releaseTrackId: ["MUSICBRAINZ_RELEASETRACKID"],
  releaseId: ["MUSICBRAINZ_ALBUMID"],
  releaseGroupId: ["MUSICBRAINZ_RELEASEGROUPID"],
  artistIds: ["MUSICBRAINZ_ARTISTID"],
  albumArtistIds: ["MUSICBRAINZ_ALBUMARTISTID"],
};
const MANY = new Set<Field>(["artist", "albumArtist", "artistIds", "albumArtistIds"]);

type Comment = { at: number; end: number; key: string };
export type Comments = {
  /** The end of the vendor string: the number of comments stands here. */
  vendorEnd: number;
  list: Comment[];
  /** The end of the last comment: what follows is not part of the list. */
  end: number;
};

/** `data` from `from`: vendor, count, comments. */
export function parseComments(data: Buffer, from: number): Comments {
  const lengthAt = (at: number) => {
    if (at + 4 > data.length) throw unreadable("Vorbis comments are cut off");
    const length = data.readUInt32LE(at);
    if (at + 4 + length > data.length) throw unreadable("Vorbis comments are cut off");
    return length;
  };
  const vendorEnd = from + 4 + lengthAt(from);
  if (vendorEnd + 4 > data.length) throw unreadable("Vorbis comments are cut off");
  const count = data.readUInt32LE(vendorEnd);
  const list: Comment[] = [];
  let at = vendorEnd + 4;
  for (let i = 0; i < count; i++) {
    const end = at + 4 + lengthAt(at);
    const equals = data.subarray(at + 4, end).indexOf("=");
    list.push({ at, end, key: equals < 0 ? "" : data.toString("latin1", at + 4, at + 4 + equals).toUpperCase() });
    at = end;
  }
  return { vendorEnd, list, end: at };
}

const textOf = (data: Buffer, c: Comment) => data.toString("utf8", c.at + 4 + c.key.length + 1, c.end);

export function readComments(data: Buffer, comments: Comments): TagValues {
  const all = (key: string) => comments.list.filter((c) => c.key === key).map((c) => textOf(data, c));
  const first = (field: Field) => KEYS[field].flatMap(all).find((v) => v !== "");
  const text = (field: Field) => (MANY.has(field) ? all(KEYS[field][0]!).filter(Boolean) : first(field));
  const [track, trackTotal] = numberPair(first("track"));
  const [disc, discTotal] = numberPair(first("disc"));
  return clean({
    ...Object.fromEntries((Object.keys(KEYS) as Field[]).map((field) => [field, text(field)])),
    track,
    trackTotal: numberPair(first("trackTotal"))[0] ?? trackTotal,
    disc,
    discTotal: numberPair(first("discTotal"))[0] ?? discTotal,
  });
}

const comment = (text: string) => {
  const bytes = Buffer.from(text, "utf8");
  const length = Buffer.alloc(4);
  length.writeUInt32LE(bytes.length);
  return Buffer.concat([length, bytes]);
};

/**
 * Vendor, count and comments anew, `fields` as in `values`, at the place where each stood. `slice` says where bytes of
 * `data` are in the file.
 */
export function writeComments(
  from: number,
  comments: Comments,
  values: TagValues,
  fields: ReadonlySet<Field>,
  slice: (at: number, end: number) => Piece[],
): Piece[] {
  const added = new Map<Field, Buffer[]>();
  const fieldOf = new Map<string, Field>();
  for (const field of fields) {
    for (const key of KEYS[field]) fieldOf.set(key, field);
    const value = values[field];
    const each = value === undefined ? [] : Array.isArray(value) ? value : [String(value)];
    added.set(
      field,
      KEYS[field].flatMap((key) => each.map((v) => comment(`${key}=${v}`))),
    );
  }
  const list: Piece[] = [];
  let count = 0;
  const add = (field: Field) => {
    const made = added.get(field) ?? [];
    list.push(...made);
    count += made.length;
    added.delete(field);
  };
  for (const c of comments.list) {
    const field = fieldOf.get(c.key);
    if (field) add(field);
    else {
      list.push(...slice(c.at, c.end));
      count++;
    }
  }
  for (const field of [...added.keys()]) add(field);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(count);
  return [...slice(from, comments.vendorEnd), length, ...list];
}

export function keptComments(data: Buffer, from: number, comments: Comments, fields: ReadonlySet<Field>): string[] {
  const taken = new Set([...fields].flatMap((field) => KEYS[field]));
  return [
    sha256(data.subarray(from, comments.vendorEnd)),
    ...comments.list.filter((c) => !taken.has(c.key)).map((c) => sha256(data.subarray(c.at, c.end))),
  ];
}

/** Comments for a file that has none yet. */
export const emptyComments = () => Buffer.concat([comment("namarr"), Buffer.alloc(4)]);
