import * as fs from "node:fs/promises";
import { crc32 } from "node:zlib";
import { FileOpError } from "../fileops/index.ts";
import { msg } from "../i18n.ts";

/**
 * Matroska as elements (EBML, RFC 8794 and RFC 9559): where the parts of a file lie, what its tracks, tags and index
 * say, and what stands in the way of leaving a track out. Read for the copy in `copy.ts`; `verify.ts` reads on its own.
 */

export const ID = {
  header: 0x1a45dfa3,
  segment: 0x18538067,
  seekHead: 0x114d9b74,
  info: 0x1549a966,
  tracks: 0x1654ae6b,
  chapters: 0x1043a770,
  cluster: 0x1f43b675,
  cues: 0x1c53bb6b,
  attachments: 0x1941a469,
  tags: 0x1254c367,
  void: 0xec,
  crc: 0xbf,
  trackEntry: 0xae,
  trackNumber: 0xd7,
  trackUid: 0x73c5,
  trackType: 0x83,
  flagDefault: 0x88,
  language: 0x22b59c,
  languageBcp47: 0x22b59d,
  timestamp: 0xe7,
  position: 0xa7,
  prevSize: 0xab,
  silentTracks: 0x5854,
  simpleBlock: 0xa3,
  blockGroup: 0xa0,
  block: 0xa1,
  encryptedBlock: 0xaf,
  seek: 0x4dbb,
  seekId: 0x53ab,
  seekPosition: 0x53ac,
  cuePoint: 0xbb,
  cueTrackPositions: 0xb7,
  cueTrack: 0xf7,
  cueClusterPosition: 0xf1,
  cueRelativePosition: 0xf0,
  cueBlockNumber: 0x5378,
  cueCodecState: 0xea,
  cueReference: 0xdb,
  cueRefCluster: 0x97,
  tag: 0x7373,
  targets: 0x63c0,
  tagTrackUid: 0x63c5,
} as const;

/** The elements a segment is made of. */
const PARTS = new Set<number>([
  ID.seekHead,
  ID.info,
  ID.tracks,
  ID.chapters,
  ID.cluster,
  ID.cues,
  ID.attachments,
  ID.tags,
  ID.void,
  ID.crc,
]);
/** Where a cluster of unknown length ends: at the next part of the segment, or at another file glued on. */
export const endsCluster = (id: number) => (PARTS.has(id) && id !== ID.void && id !== ID.crc) || id === ID.header || id === ID.segment;

/** More than a film of a day has clusters; more than any index or tag list is long. */
const MAX_PARTS = 500_000;
const MAX_PART = 64 * 1024 * 1024;

export const damaged = () => new FileOpError(msg("tracks_refused_unreadable"));
export const refused = (what: string) => new FileOpError(msg("tracks_refused_matroska", { what }));
export const hex = (id: number) => `0x${id.toString(16).toUpperCase()}`;

/** A window over the file; what is returned holds until the next `load`. */
export class Reader {
  private readonly buffer: Buffer;
  private start = 0;
  private length = 0;

  constructor(
    private readonly handle: fs.FileHandle,
    readonly size: number,
    private readonly signal?: AbortSignal,
    capacity = 64 * 1024,
    private readonly onLoad?: () => void,
  ) {
    this.buffer = Buffer.allocUnsafe(capacity);
  }

  get capacity() {
    return this.buffer.length;
  }

  cached(at: number, length: number): Buffer | undefined {
    const from = at - this.start;
    return from >= 0 && from + length <= this.length ? this.buffer.subarray(from, from + length) : undefined;
  }

  /** `length` bytes at `at`, at most as many as the window holds. */
  async load(at: number, length: number): Promise<Buffer> {
    this.signal?.throwIfAborted();
    if (at + length > this.size || length > this.buffer.length) throw damaged();
    this.start = at;
    this.length = 0;
    while (this.length < length) {
      const want = Math.min(this.buffer.length, this.size - at) - this.length;
      const { bytesRead } = await this.handle.read(this.buffer, this.length, want, at + this.length);
      if (!bytesRead) throw damaged();
      this.length += bytesRead;
      this.onLoad?.();
    }
    return this.buffer.subarray(0, length);
  }

  async bytes(at: number, length: number): Promise<Buffer> {
    return this.cached(at, length) ?? (await this.load(at, length));
  }
}

/** `size` is -1 where the length is unknown; `start`: where the data begins. */
export type Head = { id: number; at: number; start: number; size: number; width: number };

export async function head(reader: Reader, at: number): Promise<Head> {
  const most = Math.min(12, reader.size - at);
  if (most < 2) throw damaged();
  const b = reader.cached(at, most) ?? (await reader.load(at, most));
  const idLength = Math.clz32(b[0]!) - 23;
  if (idLength > 4 || idLength >= most) throw damaged();
  const width = Math.clz32(b[idLength]!) - 23;
  if (width > 8 || idLength + width > most) throw damaged();
  const marker = 0xff >> width;
  let size = b[idLength]! & marker;
  let unknown = size === marker;
  for (let i = 1; i < width; i++) {
    size = size * 256 + b[idLength + i]!;
    unknown &&= b[idLength + i] === 0xff;
  }
  if (!unknown && !Number.isSafeInteger(size)) throw damaged();
  return { id: b.readUIntBE(0, idLength), at, start: at + idLength + width, size: unknown ? -1 : size, width };
}

/** A size written as wide as it was, so that nothing around it moves. */
export function sizeBytes(size: number, width: number): Buffer {
  if (size >= 2 ** (7 * width) - 1) throw damaged();
  const out = unsigned(size, width);
  out[0]! |= 0x80 >> (width - 1);
  return out;
}

/** A number as wide as it was. */
export function unsigned(value: number, width: number): Buffer {
  const out = Buffer.alloc(width);
  let rest = value;
  for (let i = width - 1; i >= 0; i--) {
    out[i] = rest % 256;
    rest = Math.floor(rest / 256);
  }
  if (rest) throw damaged();
  return out;
}

// ---------- Elements read whole ----------

/** `raw`: the id as it stands. A master has `kids`, everything else only `data`. */
export type Node = { id: number; raw: Buffer; width: number; data: Buffer; kids?: Node[] };

/** Which elements hold others, among those that are read whole. */
const MASTERS = new Set<number>([
  ID.trackEntry,
  0xe2, // TrackOperation
  0xe3, // TrackCombinePlanes
  0xe4, // TrackPlane
  0xe9, // TrackJoinBlocks
  0x6d80, // ContentEncodings
  0x6240,
  0x45b9, // EditionEntry
  0x4520, // EditionDisplay
  0xb6, // ChapterAtom
  0x8f, // ChapterTrack
  0x80, // ChapterDisplay
  0x6944, // ChapProcess
  0x6911,
  ID.seek,
  ID.cuePoint,
  ID.cueTrackPositions,
  ID.cueReference,
  ID.tag,
  ID.targets,
]);

export function parse(data: Buffer, budget = { left: 2_000_000 }, depth = 0): Node[] {
  if (depth > 32) throw damaged();
  const nodes: Node[] = [];
  for (let at = 0; at < data.length; ) {
    const idLength = Math.clz32(data[at]!) - 23;
    if (idLength > 4 || at + idLength >= data.length) throw damaged();
    const width = Math.clz32(data[at + idLength]!) - 23;
    const start = at + idLength + width;
    if (width > 8 || start > data.length) throw damaged();
    if (--budget.left < 0) throw damaged();
    let size = data[at + idLength]! & (0xff >> width);
    for (let i = 1; i < width; i++) size = size * 256 + data[at + idLength + i]!;
    if (start + size > data.length) throw damaged();
    const node: Node = {
      id: data.readUIntBE(at, idLength),
      raw: data.subarray(at, at + idLength),
      width,
      data: data.subarray(start, start + size),
    };
    if (MASTERS.has(node.id)) node.kids = master(node.data, budget, depth + 1);
    nodes.push(node);
    at = start + size;
  }
  return nodes;
}

/** The elements inside, their checksum checked. */
export function master(data: Buffer, budget = { left: 2_000_000 }, depth = 0): Node[] {
  const kids = parse(data, budget, depth);
  if (kids.some((k, i) => k.id === ID.crc && i > 0)) throw refused("CRC-32");
  const [first] = kids;
  if (first?.id === ID.crc) {
    const end = first.raw.length + first.width + first.data.length;
    if (first.data.length !== 4 || first.data.readUInt32LE() !== crc32(data.subarray(end))) throw damaged();
  }
  return kids;
}

/** The element as bytes again, with a fresh checksum where it has one. Unchanged elements come out as they were. */
export function serialize(node: Node): Buffer {
  let body = node.data;
  if (node.kids) {
    const kids = node.kids.map(serialize);
    if (node.kids[0]?.id === ID.crc) {
      const sum = Buffer.from(kids[0]!);
      sum.writeUInt32LE(crc32(Buffer.concat(kids.slice(1))), sum.length - 4);
      kids[0] = sum;
    }
    body = Buffer.concat(kids);
  }
  // As wide as it was, or wider where it grew beyond that
  let width = node.width;
  while (body.length >= 2 ** (7 * width) - 1) width++;
  return Buffer.concat([node.raw, sizeBytes(body.length, width), body]);
}

export const child = (node: Node, id: number) => node.kids?.find((k) => k.id === id);
export const children = (node: Node, id: number) => node.kids?.filter((k) => k.id === id) ?? [];
export function number(data: Buffer | undefined, fallback = 0): number {
  if (!data?.length) return fallback;
  let value = 0;
  for (const byte of data) value = value * 256 + byte;
  return value;
}
/** UIDs have 64 bits: more than a number holds exactly. */
export const uidOf = (data: Buffer) => `${data.length ? BigInt(`0x${data.toString("hex")}`) : 0n}`;
const string = (data: Buffer) => data.toString("utf8").split("\0")[0]!;

// ---------- The file ----------

export type Part = { id: number; at: number; end: number };

/** A track entry; `language`: Matroska means English when it says nothing. */
export type MatroskaTrack = { number: number; uid: string; type: number; language: string; bcp47?: string; node: Node };

export type Matroska = {
  size: number;
  segment: Head;
  parts: Part[];
  /** Tracks, tags, index, seek tables and chapters, read whole, by where they begin. */
  meta: Map<number, Node>;
  tracks: MatroskaTrack[];
};

/** Where the cluster ends that says no length: its elements are gone through. */
async function endOfCluster(reader: Reader, cluster: Head, limit: number): Promise<number> {
  let at = cluster.start;
  while (at < limit) {
    const e = await head(reader, at);
    if (endsCluster(e.id)) break;
    if (e.size < 0 || e.start + e.size > limit) throw damaged();
    at = e.start + e.size;
  }
  return at;
}

const READ_WHOLE = new Set<number>([ID.seekHead, ID.tracks, ID.chapters, ID.cues, ID.tags]);

/** Known inside a track entry that stays: something else could name another track. */
const IN_TRACK = new Set<number>([
  0xd7, 0x73c5, 0x83, 0xb9, 0x88, 0x55aa, 0x55ab, 0x55ac, 0x55ad, 0x55ae, 0x55af, 0x9c, 0x6de7, 0x6df8, 0x23e383, 0x234e7a, 0x23314f,
  0x537f, 0x55ee, 0x41e4, 0x536e, 0x22b59c, 0x22b59d, 0x86, 0x63a2, 0x7446, 0x258688, 0x3a9697, 0x3b4040, 0x26b240, 0xaa, 0x6fab, 0x56aa,
  0x56bb, 0x6624, 0x66fc, 0x66bf, 0x66a5, 0xe0, 0xe1, 0xe2, 0x6d80, 0xc0, 0xc1, 0xc6, 0xc7, 0xc8, 0xc4, ID.void, ID.crc,
]); // biome-ignore format: a list

function trackOf(node: Node): MatroskaTrack {
  const value = (id: number) => child(node, id)?.data;
  const track = number(value(ID.trackNumber));
  const uid = value(ID.trackUid);
  const bcp47 = value(ID.languageBcp47);
  if (!track || !uid?.length || uidOf(uid) === "0") throw refused("TrackNumber");
  const encodings = child(node, 0x6d80);
  for (const encoding of encodings ? children(encodings, 0x6240) : [])
    if (child(encoding, 0x5035) || number(child(encoding, 0x5033)?.data) === 1) throw refused("encryption");
  return {
    number: track,
    uid: uidOf(uid),
    type: number(value(ID.trackType)),
    language: string(value(ID.language) ?? Buffer.from("eng")),
    ...(bcp47 ? { bcp47: string(bcp47) } : {}),
    node,
  };
}

/**
 * The parts of the file and its tracks. `quick`: enough for the preview, without going through a recording whose
 * clusters say no length.
 */
export async function readMatroska(
  file: string,
  { signal, quick, onLoad }: { signal?: AbortSignal; quick?: boolean; onLoad?: () => void } = {},
): Promise<Matroska> {
  const handle = await fs.open(file, "r");
  try {
    const reader = new Reader(handle, (await handle.stat()).size, signal, undefined, onLoad);
    const header = await head(reader, 0);
    if (header.id !== ID.header || header.size < 0) throw damaged();
    const segment = await head(reader, header.start + header.size);
    if (segment.id !== ID.segment) throw damaged();
    const end = segment.size < 0 ? reader.size : segment.start + segment.size;
    if (end > reader.size) throw new FileOpError(msg("tracks_refused_truncated"));
    // Another segment or rubbish behind it: nobody knows what that is
    if (end < reader.size) throw refused("data after the segment");

    const parts: Part[] = [];
    const budget = { left: 2_000_000 };
    const meta = new Map<number, Node>();
    const tracks: MatroskaTrack[] = [];
    let found = false;
    for (let at = segment.start; at < end; ) {
      const part = await head(reader, at);
      if (!PARTS.has(part.id)) throw refused(`element ${hex(part.id)}`);
      // Over the whole segment, so it would have to be made anew from all of it
      if (part.id === ID.crc) throw refused("CRC-32 over the whole segment");
      if (parts.length >= MAX_PARTS) throw damaged();
      let next: number;
      if (part.size < 0) {
        if (part.id !== ID.cluster) throw damaged();
        if (quick && found) break;
        next = await endOfCluster(reader, part, end);
      } else next = part.start + part.size;
      if (next > end) throw new FileOpError(msg("tracks_refused_truncated"));
      parts.push({ id: part.id, at, end: next });
      at = next;
      if (!READ_WHOLE.has(part.id)) continue;
      if (part.size > MAX_PART) throw damaged();
      const whole = Buffer.alloc(next - part.at);
      for (let done = 0; done < whole.length; ) {
        const length = Math.min(whole.length - done, reader.capacity);
        (await reader.bytes(part.at + done, length)).copy(whole, done);
        done += length;
      }
      const data = whole.subarray(part.start - part.at);
      const raw = whole.subarray(0, part.start - part.at - part.width);
      const node: Node = { id: part.id, raw, width: part.width, data, kids: master(data, budget) };
      meta.set(part.at, node);
      if (part.id !== ID.tracks) continue;
      if (found) throw refused("two track lists");
      found = true;
      for (const entry of node.kids!) {
        if (entry.id === ID.trackEntry) tracks.push(trackOf(entry));
        else if (entry.id !== ID.void && entry.id !== ID.crc) throw refused(`element ${hex(entry.id)}`);
      }
    }
    if (!found) throw damaged();
    if (new Set(tracks.map((t) => t.number)).size < tracks.length || new Set(tracks.map((t) => t.uid)).size < tracks.length)
      throw refused("two tracks with one number");
    return { size: reader.size, segment, parts, meta, tracks };
  } finally {
    await handle.close();
  }
}

const inside = (node: Node): Node[] => [node, ...(node.kids ?? []).flatMap(inside)];

/** Refuses when something that stays needs a track that goes. */
export function checkKept(m: Matroska, gone: MatroskaTrack[]): void {
  const uids = new Set(gone.map((t) => t.uid));
  const numbers = new Set(gone.map((t) => t.number));
  for (const track of m.tracks.filter((t) => !gone.includes(t))) {
    for (const element of track.node.kids ?? []) if (!IN_TRACK.has(element.id)) throw refused(`element ${hex(element.id)}`);
    for (const e of inside(track.node)) {
      // TrackPlaneUID and TrackJoinUID: 3D or a track made of several
      if ((e.id === 0xe5 || e.id === 0xed) && uids.has(uidOf(e.data))) throw refused("TrackOperation");
      if (e.id === 0x6fab && numbers.has(number(e.data))) throw refused("TrackOverlay");
    }
  }
  for (const part of m.meta.values()) {
    if (part.id !== ID.chapters) continue;
    // ChapterTrackUID (in ChapterTrack): a chapter for certain tracks
    for (const e of inside(part)) if (e.id === 0x89 && uids.has(uidOf(e.data))) throw refused("chapters of a track");
  }
}
