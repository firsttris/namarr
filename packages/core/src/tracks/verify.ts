import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { crc32 } from "node:zlib";

/**
 * The second opinion on a copy without some tracks. It shares no code with the writer (`copy.ts`) and its reader
 * (`matroska.ts`), so that one mistake cannot hide in both: own numbers, own walk, front to back only. Each file is
 * turned into what it says, with positions replaced by what lies there and checksums by whether they hold. The old
 * file is described without the removed tracks, the new one as it is; the two must be the same.
 */

const SEGMENT = 0x18538067;
const SEEK_HEAD = 0x114d9b74;
const TRACKS = 0x1654ae6b;
const TAGS = 0x1254c367;
const CHAPTERS = 0x1043a770;
const CUES = 0x1c53bb6b;
const CLUSTER = 0x1f43b675;
const PARTS = [SEEK_HEAD, 0x1549a966, TRACKS, 0x1043a770, CLUSTER, CUES, 0x1941a469, TAGS, 0x1a45dfa3, SEGMENT];
/** Seek, CuePoint, CueTrackPositions, CueReference, Tag, Targets, TrackEntry. */
const HOLDS = new Set([0x4dbb, 0xbb, 0xb7, 0xdb, 0x7373, 0x63c0, 0xae]);

class Fault extends Error {}
const fault = (what: string): never => {
  throw new Fault(what);
};

/** Reads once, from the front. */
class Stream {
  /** Used again and again: what is handed out holds until more is read. */
  private readonly window = Buffer.allocUnsafe(1024 * 1024);
  private buffer = this.window.subarray(0, 0);
  private offset = 0;
  at = 0;

  constructor(
    private readonly handle: fs.FileHandle,
    readonly size: number,
    private readonly onRead?: (bytes: number) => void,
    private readonly signal?: AbortSignal,
    private readonly onLoad?: () => void,
  ) {}

  private async fill(length: number) {
    this.signal?.throwIfAborted();
    const rest = this.buffer.subarray(this.offset);
    const next = length > this.window.length ? Buffer.allocUnsafe(length) : this.window;
    rest.copy(next);
    let have = rest.length;
    while (have < length) {
      const { bytesRead } = await this.handle.read(next, have, next.length - have, this.at + have);
      if (!bytesRead) fault("cut off");
      have += bytesRead;
      this.onLoad?.();
    }
    this.buffer = next.subarray(0, have);
    this.offset = 0;
  }

  /** What is there without reading, or after reading. */
  ready(length: number): Buffer | undefined {
    return this.buffer.length - this.offset >= length ? this.buffer.subarray(this.offset, this.offset + length) : undefined;
  }

  async peek(length: number): Promise<Buffer> {
    const there = this.ready(length);
    if (there) return there;
    await this.fill(length);
    return this.buffer.subarray(this.offset, this.offset + length);
  }

  async take(length: number): Promise<Buffer> {
    const data = this.ready(length) ?? (await this.peek(length));
    this.skip(length);
    return data;
  }

  /** Passes over, without reading what is not there yet. */
  skip(length: number) {
    if (this.buffer.length - this.offset >= length) this.offset += length;
    else {
      this.buffer = this.window.subarray(0, 0);
      this.offset = 0;
    }
    this.at += length;
    this.onRead?.(length);
  }

  async chunks(length: number, each: (data: Buffer) => void) {
    for (let left = length; left > 0; ) {
      const size = Math.min(left, 1024 * 1024);
      each(await this.take(size));
      left -= size;
    }
  }
}

function vint(b: Buffer, at: number) {
  let length = 1;
  while (length <= 8 && !(b[at]! & (0x100 >> length))) length++;
  if (length > 8 || at + length > b.length) fault("number");
  let value = b[at]! - (0x100 >> length);
  let ones = value === (0x100 >> length) - 1;
  for (let i = 1; i < length; i++) {
    value = value * 256 + b[at + i]!;
    ones &&= b[at + i] === 0xff;
  }
  return { value, length, unknown: ones };
}

type Header = { id: number; raw: Buffer; size: number; unknown: boolean };

function headerIn(b: Buffer, at: number): Header {
  const id = vint(b, at);
  if (id.length > 4) fault("id");
  const size = vint(b, at + id.length);
  const raw = b.subarray(at, at + id.length + size.length);
  return { id: b.readUIntBE(at, id.length), raw, size: size.value, unknown: size.unknown };
}

async function header(s: Stream): Promise<Header> {
  const length = Math.min(12, s.size - s.at);
  const found = headerIn(s.ready(length) ?? (await s.peek(length)), 0);
  const raw = Buffer.from(found.raw);
  s.skip(raw.length);
  return { ...found, raw };
}

const value = (data: Buffer | undefined) => (data?.length ? BigInt(`0x${data.toString("hex")}`) : 0n);

type Element = { id: number; data: Buffer; kids: Element[]; crc?: boolean };

/** The elements of `data`; a checksum is checked and not listed. */
function elements(data: Buffer, budget = { left: 2_000_000 }): { kids: Element[]; crc: boolean } {
  const kids: Element[] = [];
  let crc = false;
  for (let at = 0; at < data.length; ) {
    if (--budget.left < 0) fault("too many elements");
    const h = headerIn(data, at);
    const start = at + h.raw.length;
    const end = start + h.size;
    if (h.unknown || end > data.length) fault("length");
    const inside = data.subarray(start, end);
    if (h.id === 0xbf) {
      if (at || h.size !== 4 || inside.readUInt32LE() !== crc32(data.subarray(end))) fault("checksum");
      crc = true;
    } else {
      const element: Element = { id: h.id, data: inside, kids: [] };
      if (HOLDS.has(h.id)) Object.assign(element, elements(inside, budget));
      kids.push(element);
    }
    at = end;
  }
  return { kids, crc };
}

const one = (e: Element, id: number) => e.kids.find((k) => k.id === id);

/** sha256, fed in larger pieces: a film has millions of blocks, each a few small things to take in. */
class Digest {
  private readonly hash = createHash("sha256");
  private readonly buffer: Buffer;
  private filled = 0;

  constructor(size = 1024) {
    this.buffer = Buffer.allocUnsafe(size);
  }

  private flush() {
    this.hash.update(this.buffer.subarray(0, this.filled));
    this.filled = 0;
  }

  update(data: Buffer) {
    if (this.filled + data.length > this.buffer.length) this.flush();
    if (data.length > this.buffer.length) this.hash.update(data);
    else {
      data.copy(this.buffer, this.filled);
      this.filled += data.length;
    }
  }

  /** `text` in front of its length, without a buffer of its own. */
  text(text: string) {
    if (this.filled + text.length * 3 + 16 > this.buffer.length) this.flush();
    this.filled += this.buffer.write(`${text.length}:${text}`, this.filled);
  }

  hex() {
    this.flush();
    return this.hash.digest("hex");
  }
}

function write(hash: Digest, ...parts: (string | number | bigint | Buffer)[]) {
  for (const part of parts) {
    if (!Buffer.isBuffer(part)) hash.text(String(part));
    else {
      hash.text(String(part.length));
      hash.update(part);
    }
  }
}

export type Removed = { numbers: Set<number>; uids: Set<string>; heir?: number };

export type Description = {
  /** Each part of the segment in order, as name and digest. */
  parts: string[];
  /** Per track: how many blocks, and their times, flags and payloads. */
  tracks: Map<number, string>;
};

type Seen = { blocks: number; hash: Digest };
type Spot = { rel: Map<number, string>; block: Map<number, string> };
/** Read at once; a real one holds a picture and what belongs to it. */
const MAX_GROUP = 64 * 1024 * 1024;

type Segment = { start: number; end: number };

async function walkFile<T>(
  file: string,
  { signal, onRead, onLoad }: { signal?: AbortSignal; onRead?: (bytes: number) => void; onLoad?: () => void },
  work: (s: Stream, segment: Segment, front: string) => Promise<T>,
): Promise<T> {
  const handle = await fs.open(file, "r");
  try {
    const s = new Stream(handle, (await handle.stat()).size, onRead, signal, onLoad);
    const first = await header(s);
    const front = new Digest();
    write(front, first.raw, Buffer.from(await s.take(first.size)));
    const segment = await header(s);
    if (segment.id !== SEGMENT) fault("segment");
    const end = segment.unknown ? s.size : s.at + segment.size;
    if (end !== s.size) fault("segment length");
    write(front, segment.raw.length, String(segment.unknown));
    return await work(s, { start: s.at, end }, front.hex());
  } finally {
    await handle.close();
  }
}

/** The elements of a cluster, as they come; for one of unknown length up to the next part. */
async function eachInCluster(s: Stream, cluster: Header, end: number, each: (h: Header, at: number) => Promise<void> | void) {
  const stop = cluster.unknown ? end : s.at + cluster.size;
  if (stop > end) fault("cluster length");
  while (s.at < stop) {
    const length = Math.min(12, stop - s.at);
    if (cluster.unknown && PARTS.includes(headerIn(s.ready(length) ?? (await s.peek(length)), 0).id)) break;
    const at = s.at;
    const found = await header(s);
    if (found.unknown || s.at + found.size > stop) fault("length");
    await each(found, at);
  }
}

/** First time through: where the parts lie, and which blocks the index names. */
async function lookAhead(file: string, removed: Removed, signal?: AbortSignal, onLoad?: () => void) {
  return walkFile(file, { signal, onLoad }, async (s, segment) => {
    const at = new Map<number, { id: number; cluster: number }>();
    const whole = new Map<number, Buffer>();
    const spots = new Map<number, Spot>();
    let clusters = 0;
    while (s.at < segment.end) {
      const start = s.at - segment.start;
      const h = await header(s);
      at.set(start, { id: h.id, cluster: h.id === CLUSTER ? clusters++ : -1 });
      if (h.id === CLUSTER && h.unknown) await eachInCluster(s, h, segment.end, (e) => s.skip(e.size));
      else if (h.unknown) fault("length");
      else if (h.id === CUES || h.id === TAGS) whole.set(start, Buffer.from(await s.take(h.size)));
      else s.skip(h.size);
    }
    for (const [start, data] of whole) {
      if (at.get(start)!.id !== CUES) continue;
      for (const point of elements(data).kids.filter((k) => k.id === 0xbb))
        for (const p of point.kids.filter((k) => k.id === 0xb7)) {
          if (removed.numbers.has(Number(value(one(p, 0xf7)?.data)))) continue;
          const cluster = Number(value(one(p, 0xf1)?.data));
          let spot = spots.get(cluster);
          if (!spot) {
            spot = { rel: new Map(), block: new Map() };
            spots.set(cluster, spot);
          }
          const rel = one(p, 0xf0);
          const block = one(p, 0x5378);
          if (rel) spot.rel.set(Number(value(rel.data)), "nothing");
          if (block) spot.block.set(Number(value(block.data)), "nothing");
        }
    }
    return { at, whole, spots };
  });
}

/** The tags without those of removed tracks alone, and without the removed tracks in the others. */
function tagsWithout(kids: Element[], removed: Removed): Element[] {
  return kids.flatMap((tag): Element[] => {
    if (tag.id !== 0x7373) return [tag];
    const targets = tag.kids.filter((k) => k.id === 0x63c0).flatMap((t) => t.kids);
    const tracks = targets.filter((k) => k.id === 0x63c5);
    const gone = new Set(tracks.filter((k) => removed.uids.has(`${value(k.data)}`)).map((k) => k.data));
    if (!gone.size) return [tag];
    if (gone.size === tracks.length) return [];
    return [{ ...tag, kids: tag.kids.map((k) => (k.id === 0x63c0 ? { ...k, kids: k.kids.filter((t) => !gone.has(t.data)) } : k)) }];
  });
}

const trackOfCue = (p: Element) => Number(value(one(p, 0xf7)?.data));

/** What a file says, without the removed tracks. */
export async function describe(
  file: string,
  removed: Removed,
  options: { signal?: AbortSignal; onRead?: (bytes: number) => void; onLoad?: () => void; chapters?: boolean } = {},
): Promise<Description> {
  const { at, whole, spots } = await lookAhead(file, removed, options.signal, options.onLoad);
  /** Parts that hold nothing but what is removed. */
  const vanished = new Set<number>();
  const tags = new Map<number, Element[]>();
  for (const [start, data] of whole) {
    const { kids } = elements(data);
    if (at.get(start)!.id === TAGS) {
      const left = tagsWithout(kids, removed);
      tags.set(start, left);
      if (kids.some((k) => k.id === 0x7373) && !left.some((k) => k.id === 0x7373)) vanished.add(start);
    } else {
      const points = kids.filter((k) => k.id === 0xbb);
      const stays = (p: Element) => p.kids.some((k) => k.id === 0xb7 && !removed.numbers.has(trackOfCue(k)));
      if (points.length && !points.some(stays)) vanished.add(start);
    }
  }
  /** Left out of the comparison: the chapters are looked at on their own (`verifyChapters`). */
  const aside = (id: number) => Boolean(options.chapters) && id === CHAPTERS;
  const listed = [...at].filter(([start, part]) => !vanished.has(start) && !aside(part.id));
  const ordinal = new Map(listed.map(([start], i) => [start, i]));

  return walkFile(file, options, async (s, segment, front) => {
    // A digest is closed with its part; only tables and index wait, for all clusters to be read
    const parts: (string | (() => string))[] = [];
    const tracks = new Map<number, Seen>();
    let previous: number | undefined;
    while (s.at < segment.end) {
      const begin = s.at;
      const start = begin - segment.start;
      const h = await header(s);
      const hash = new Digest(h.id === CLUSTER ? 16 * 1024 : 1024);
      const name = `0x${h.id.toString(16)}`;
      let later: (() => void) | undefined;
      if (h.id === CLUSTER) {
        write(hash, h.raw.length, String(h.unknown));
        const spot = spots.get(start);
        let time: number | undefined;
        let sum: number | undefined;
        let wanted: number | undefined;
        let blocks = 0;
        let kept = 0;
        let first: number | undefined;
        await eachInCluster(s, h, segment.end, async (e, where) => {
          first ??= where;
          const rel = where - first;
          if (e.id === 0xbf) {
            if (rel || e.size !== 4) fault("checksum");
            wanted = (await s.take(4)).readUInt32LE();
            sum = 0;
            write(hash, "crc");
            return;
          }
          if (sum !== undefined) sum = crc32(e.raw, sum);
          if (e.id === 0xa3 || e.id === 0xa0) {
            // The block itself: the start of a SimpleBlock, or somewhere in a group
            let group: Buffer | undefined;
            let head: Buffer;
            if (e.id === 0xa0) {
              if (e.size > MAX_GROUP) fault("block group");
              group = Buffer.from(await s.take(e.size));
              const block = elements(group).kids.filter((k) => k.id === 0xa1);
              if (block.length !== 1) fault("block group");
              head = block[0]!.data;
            } else head = s.ready(Math.min(16, e.size)) ?? (await s.peek(Math.min(16, e.size)));
            const number = vint(head, 0);
            if (time === undefined) fault("cluster time");
            const when = time! + head.readInt16BE(number.length);
            const flags = head[number.length + 2]!;
            const gone = removed.numbers.has(number.value);
            blocks++;
            if (!gone) kept++;
            const name = gone ? "removed" : `${number.value}@${when}#${kept}`;
            if (spot?.rel.has(rel)) spot.rel.set(rel, name);
            if (spot?.block.has(blocks)) spot.block.set(blocks, name);
            // A removed block still counts for the checksum of the old cluster
            let payload = 0;
            const take = (data: Buffer) => {
              if (sum !== undefined) sum = crc32(data, sum);
              if (gone) return;
              payload = crc32(data, payload);
              hash.update(data);
            };
            if (!gone) write(hash, e.raw);
            if (group) take(group);
            else await s.chunks(e.size, take);
            if (gone) return;
            let track = tracks.get(number.value);
            if (!track) {
              track = { blocks: 0, hash: new Digest(64 * 1024) };
              tracks.set(number.value, track);
            }
            track.blocks++;
            track.hash.text(`${when},${flags},${e.size},${payload}`);
            return;
          }
          const data = Buffer.from(await s.take(e.size));
          if (sum !== undefined) sum = crc32(data, sum);
          if (e.id === 0xe7) time = Number(value(data));
          if (e.id === 0xa7 && value(data) === BigInt(start)) write(hash, e.raw, "here");
          else if (e.id === 0xab && previous !== undefined && value(data) === BigInt(previous)) write(hash, e.raw, "previous");
          else write(hash, e.raw, data);
        });
        if (wanted !== undefined && wanted !== sum) fault("checksum of a cluster");
        previous = s.at - begin;
      } else if (vanished.has(start) || aside(h.id)) {
        s.skip(h.size);
        continue;
      } else if (h.id === TRACKS) {
        const { kids, crc } = elements(Buffer.from(await s.take(h.size)));
        write(hash, "crc", String(crc));
        for (const entry of kids) {
          if (entry.id === 0xae) {
            const number = Number(value(one(entry, 0xd7)?.data));
            if (removed.numbers.has(number)) continue;
            write(hash, "entry", String(entry.crc));
            for (const field of entry.kids) {
              const given = field.id === 0x88 && number === removed.heir;
              write(hash, field.id, given ? "1".padStart(field.data.length * 2, "0") : field.data.toString("hex"));
            }
          } else write(hash, entry.id, entry.data);
        }
      } else if (h.id === TAGS || h.id === SEEK_HEAD || h.id === CUES) {
        const { kids, crc } = elements(Buffer.from(await s.take(h.size)));
        write(hash, "crc", String(crc));
        const tree = (e: Element): void => {
          write(hash, "(", e.id, String(e.crc ?? false));
          if (HOLDS.has(e.id)) e.kids.forEach(tree);
          else write(hash, e.data);
          write(hash, ")");
        };
        if (h.id === TAGS) tags.get(start)!.forEach(tree);
        // Positions are resolved once all clusters are read
        else if (h.id === SEEK_HEAD) {
          later = () => {
            for (const seek of kids) {
              if (seek.id !== 0x4dbb) {
                tree(seek);
                continue;
              }
              const to = Number(value(one(seek, 0x53ac)?.data));
              if (vanished.has(to)) continue;
              if (options.chapters && value(one(seek, 0x53ab)?.data) === BigInt(CHAPTERS)) {
                if (at.get(to)?.id !== CHAPTERS) fault("seek position");
                continue;
              }
              const found = at.get(to);
              if (!found || BigInt(found.id) !== value(one(seek, 0x53ab)?.data)) fault("seek position");
              write(hash, "seek", String(seek.crc), found!.id, ordinal.get(to)!);
            }
          };
        } else {
          later = () => {
            for (const point of kids) {
              if (point.id !== 0xbb) {
                tree(point);
                continue;
              }
              const all = point.kids.filter((k) => k.id === 0xb7);
              const left = all.filter((p) => !removed.numbers.has(trackOfCue(p)));
              if (all.length && !left.length) continue;
              write(hash, "point", String(point.crc));
              for (const e of point.kids) {
                if (e.id !== 0xb7) tree(e);
                else if (left.includes(e)) {
                  const cluster = Number(value(one(e, 0xf1)?.data));
                  const found = at.get(cluster);
                  if (!found || found.id !== CLUSTER) fault("cue cluster position");
                  const spot = spots.get(cluster)!;
                  write(hash, "(");
                  for (const field of e.kids) {
                    if (field.id === 0xf1) write(hash, "cluster", found!.cluster);
                    else if (field.id === 0xf0) write(hash, "at", spot.rel.get(Number(value(field.data)))!);
                    else if (field.id === 0x5378) write(hash, "nth", spot.block.get(Number(value(field.data)))!);
                    else tree(field);
                  }
                }
              }
            }
          };
        }
      } else {
        write(hash, h.raw);
        await s.chunks(h.size, (data) => hash.update(data));
      }
      const close = () => `${name} ${hash.hex()}`;
      const resolve = later;
      parts.push(
        resolve
          ? () => {
              resolve();
              return close();
            }
          : close(),
      );
    }
    return {
      parts: [`header ${front}`, ...parts.map((p) => (typeof p === "string" ? p : p()))],
      tracks: new Map([...tracks].map(([number, t]) => [number, `${t.blocks} ${t.hash.hex()}`])),
    };
  });
}

/** What differs between the old file without these tracks and the copy; undefined: nothing does. */
export async function verifyCopy(
  original: string,
  copy: string,
  removed: Removed,
  options: { signal?: AbortSignal; onRead?: (bytes: number) => void; onLoad?: () => void; chapters?: boolean } = {},
): Promise<string | undefined> {
  const nothing: Removed = { numbers: new Set(), uids: new Set() };
  try {
    const before = await describe(original, removed, options);
    const after = await describe(copy, nothing, options);
    for (const number of new Set([...before.tracks.keys(), ...after.tracks.keys()]))
      if (before.tracks.get(number) !== after.tracks.get(number)) return `blocks of track ${number}`;
    const at = before.parts.findIndex((p, i) => p !== after.parts[i]);
    if (at >= 0) return `part ${at} (${before.parts[at]!.split(" ")[0]})`;
    return before.parts.length === after.parts.length ? undefined : "number of parts";
  } catch (e) {
    if (e instanceof Fault) return e.message;
    if (e instanceof RangeError || e instanceof TypeError) return "structure";
    throw e;
  }
}

/** A chapter that was to be added: in nanoseconds as the file says them. */
export type Added = { uid: Buffer; start: number; end?: number; name: string; skipType?: number };

/** The chapters elements of a file, their bytes. */
async function chapterLists(file: string, options: { signal?: AbortSignal }): Promise<Buffer[]> {
  return walkFile(file, options, async (s, segment) => {
    const found: Buffer[] = [];
    while (s.at < segment.end) {
      const h = await header(s);
      if (h.id === CLUSTER && h.unknown) await eachInCluster(s, h, segment.end, (e) => s.skip(e.size));
      else if (h.unknown) fault("length");
      else if (h.id === CHAPTERS) found.push(Buffer.from(await s.take(h.size)));
      else s.skip(h.size);
    }
    return found;
  });
}

const same = (a: Element, b: Element) => a.id === b.id && a.data.equals(b.data);

function isAdded(atom: Element, wanted: Added): boolean {
  const kids = elements(atom.data).kids;
  const of = (id: number) => kids.find((k) => k.id === id);
  const display = kids.filter((k) => k.id === 0x80).flatMap((d) => elements(d.data).kids.filter((k) => k.id === 0x85));
  return (
    value(of(0x91)?.data) === BigInt(wanted.start) &&
    (wanted.end === undefined ? !of(0x92) : value(of(0x92)?.data) === BigInt(wanted.end)) &&
    value(of(0x4588)?.data) === BigInt(wanted.skipType ?? 0) &&
    display.length === 1 &&
    display[0]!.data.toString("utf8") === wanted.name
  );
}

/**
 * Whether the chapters of the copy are those of the original with exactly these more; undefined: they are. Elements are
 * compared whole, so a chapter that was there cannot have changed in anything.
 */
export async function verifyChapters(
  original: string,
  copy: string,
  added: Added[],
  options: { signal?: AbortSignal } = {},
): Promise<string | undefined> {
  try {
    const [before, after] = [await chapterLists(original, options), await chapterLists(copy, options)];
    if (before.length > 1 || after.length !== 1) return "number of chapter lists";
    const open = new Map(added.map((a) => [`${value(a.uid)}`, a]));
    const old = before[0] ? elements(before[0]).kids : [];
    const now = elements(after[0]!).kids;
    const oldEdition = old.filter((k) => k.id === 0x45b9);
    const nowEdition = now.filter((k) => k.id === 0x45b9);
    if (oldEdition.length > 1 || nowEdition.length !== 1) return "editions";
    const rest = now.filter((k) => k.id !== 0x45b9);
    const oldRest = old.filter((k) => k.id !== 0x45b9);
    if (rest.length !== oldRest.length || !rest.every((k, i) => same(k, oldRest[i]!))) return "chapter list";
    const left = elements(nowEdition[0]!.data).kids.filter((k) => {
      if (k.id !== 0xb6) return true;
      const uid = `${value(elements(k.data).kids.find((f) => f.id === 0x73c4)?.data)}`;
      const wanted = open.get(uid);
      if (!wanted || !isAdded(k, wanted)) return true;
      open.delete(uid);
      return false;
    });
    if (open.size) return "a chapter is missing";
    if (!oldEdition[0]) return left.every((k) => k.id === 0x45bc || k.id === 0x45db) ? undefined : "chapters";
    const kept = elements(oldEdition[0].data).kids;
    return left.length === kept.length && left.every((k, i) => same(k, kept[i]!)) ? undefined : "a chapter has changed";
  } catch (e) {
    if (e instanceof Fault) return e.message;
    if (e instanceof RangeError || e instanceof TypeError) return "structure";
    throw e;
  }
}
