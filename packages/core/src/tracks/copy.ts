import * as fs from "node:fs/promises";
import { crc32 } from "node:zlib";
import {
  child,
  children,
  damaged,
  endsCluster,
  head,
  hex,
  ID,
  type Matroska,
  type MatroskaTrack,
  type Node,
  number,
  type Part,
  Reader,
  refused,
  serialize,
  sizeBytes,
  uidOf,
  unsigned,
} from "./matroska.ts";

/**
 * The file again, element by element and byte for byte, leaving out what belongs to the removed tracks. Every element
 * keeps the width of its size and of its numbers, so only values change: sizes, positions, checksums and one flag.
 * Memory does not grow with the length of the film: blocks pass through, only the index and the list of clusters are
 * held.
 */

const CHUNK = 4 * 1024 * 1024;

/** Appends to the new file; anything written can be written again. */
class Output {
  private readonly buffer = Buffer.allocUnsafe(CHUNK);
  private filled = 0;
  private written = 0;

  constructor(
    private readonly handle: fs.FileHandle,
    private readonly signal?: AbortSignal,
  ) {}

  get at() {
    return this.written + this.filled;
  }

  /** False: more than the buffer has room for, `write` it. */
  fits(length: number) {
    return this.filled + length <= CHUNK;
  }

  add(data: Buffer) {
    data.copy(this.buffer, this.filled);
    this.filled += data.length;
  }

  private async put(data: Buffer, at: number) {
    for (let done = 0; done < data.length; ) {
      this.signal?.throwIfAborted();
      const { bytesWritten } = await this.handle.write(data, done, data.length - done, at + done);
      done += bytesWritten;
    }
  }

  async flush() {
    await this.put(this.buffer.subarray(0, this.filled), this.written);
    this.written += this.filled;
    this.filled = 0;
  }

  async write(data: Buffer) {
    for (let done = 0; done < data.length; ) {
      if (this.filled === CHUNK) await this.flush();
      const length = Math.min(data.length - done, CHUNK - this.filled);
      this.add(data.subarray(done, done + length));
      done += length;
    }
  }

  async patch(at: number, data: Buffer) {
    if (at >= this.written) data.copy(this.buffer, at - this.written);
    else {
      // Never half in the file and half in the buffer
      await this.flush();
      await this.put(data, at);
    }
  }
}

/** Where what the index names lies in the new cluster: by position in it, and by number of the block. */
type Cued = { rel: Map<number, number | undefined>; block: Map<number, number | undefined> };

type Context = {
  reader: Reader;
  out: Output;
  onRead?: (at: number) => void;
};

/** `from` to `to` of the old file into the new one; returns the checksum continued over it. */
async function pass({ reader, out, onRead }: Context, from: number, to: number, sum?: number): Promise<number | undefined> {
  for (let at = from; at < to; ) {
    const length = Math.min(to - at, reader.capacity);
    const data = reader.cached(at, length) ?? (await reader.load(at, length));
    if (sum !== undefined) sum = crc32(data, sum);
    if (out.fits(length)) out.add(data);
    else await out.write(data);
    at += length;
    onRead?.(at);
  }
  return sum;
}

/** The checksum of `from` to `to` continued. */
async function summed(reader: Reader, from: number, to: number, sum: number): Promise<number> {
  for (let at = from; at < to; ) {
    const length = Math.min(to - at, reader.capacity);
    sum = crc32(reader.cached(at, length) ?? (await reader.load(at, length)), sum);
    at += length;
  }
  return sum;
}

/** The track number at the start of a block. */
async function trackNumber(reader: Reader, at: number, size: number): Promise<number> {
  if (size < 4) throw damaged();
  const length = Math.min(8, size);
  const b = reader.cached(at, length) ?? (await reader.load(at, length));
  const width = Math.clz32(b[0]!) - 23;
  if (width > 6 || width + 3 > size) throw damaged();
  let value = b[0]! & (0xff >> width);
  for (let i = 1; i < width; i++) value = value * 256 + b[i]!;
  return value;
}

/** The track of a block group: that of its one block. */
async function groupTrack(reader: Reader, from: number, to: number): Promise<number> {
  let track: number | undefined;
  let count = 0;
  for (let at = from; at < to; ) {
    // A real group has a handful
    if (++count > 10_000) throw refused("block group");
    const e = await head(reader, at);
    if (e.size < 0 || e.start + e.size > to) throw damaged();
    if (e.id === ID.block) {
      if (track !== undefined) throw refused("two blocks in one group");
      track = await trackNumber(reader, e.start, e.size);
    }
    at = e.start + e.size;
  }
  if (track === undefined) throw damaged();
  return track;
}

type Tracks = { all: Set<number>; gone: Set<number> };
type Previous = { old: number; new: number };

async function copyCluster(c: Context, part: Part, segment: number, tracks: Tracks, cued?: Cued, previous?: Previous): Promise<Previous> {
  const { reader, out } = c;
  const cluster = await head(reader, part.at);
  const headerAt = out.at;
  await pass(c, part.at, cluster.start);
  const start = out.at;
  /** Checksums of the old and the new content, and where the new one is to be written. */
  let check: { at: number; wanted: number; old: number; new: number } | undefined;
  let blocks = 0;
  let kept = 0;
  for (let at = cluster.start; at < part.end; ) {
    const e = await head(reader, at);
    const end = e.start + e.size;
    if (e.size < 0 || end > part.end || (cluster.size < 0 && endsCluster(e.id))) throw damaged();
    if (e.id === ID.crc) {
      if (at !== cluster.start || e.size !== 4) throw refused("CRC-32");
      const wanted = (await reader.bytes(e.start, 4)).readUInt32LE();
      await pass(c, at, end);
      check = { at: out.at - 4, wanted, old: 0, new: 0 };
      at = end;
      continue;
    }
    const block = e.id === ID.simpleBlock || e.id === ID.blockGroup;
    let drop = false;
    if (block) {
      const track = e.id === ID.simpleBlock ? await trackNumber(reader, e.start, e.size) : await groupTrack(reader, e.start, end);
      if (!tracks.all.has(track)) throw damaged();
      drop = tracks.gone.has(track);
      blocks++;
    } else if (e.id === ID.encryptedBlock) throw refused("encryption");
    else if (e.id === ID.silentTracks) {
      const silent = Buffer.from(await reader.bytes(e.start, e.size));
      // SilentTrackNumber: two bytes of id, one of size, then the number
      for (let i = 0; i < silent.length; i += 3 + (silent[i + 2]! & 0x7f))
        if (tracks.gone.has(number(silent.subarray(i + 3, i + 3 + (silent[i + 2]! & 0x7f))))) throw refused("SilentTracks");
    } else if (e.id !== ID.timestamp && e.id !== ID.position && e.id !== ID.prevSize && e.id !== ID.void) {
      throw refused(`element ${hex(e.id)}`);
    }
    if (cued) {
      if (cued.rel.has(at - cluster.start)) cued.rel.set(at - cluster.start, drop ? undefined : out.at - start);
      if (block && cued.block.has(blocks)) cued.block.set(blocks, drop ? undefined : kept + 1);
    }
    if (drop) {
      if (check) check.old = await summed(reader, at, end, check.old);
      c.onRead?.(end);
    } else {
      if (block) kept++;
      // Where the cluster says where it lies, or how long the one before is, that stays true
      let value: number | undefined;
      if (e.id === ID.position || e.id === ID.prevSize) {
        const was = number(await reader.bytes(e.start, e.size));
        if (e.id === ID.position && was === part.at - segment) value = headerAt - segment;
        if (e.id === ID.prevSize && previous && was === previous.old) value = previous.new;
      }
      if (value === undefined) {
        if (!check) await pass(c, at, end);
        else {
          check.old = await summed(reader, at, end, check.old);
          check.new = (await pass(c, at, end, check.new))!;
        }
      } else {
        const header = Buffer.from(await reader.bytes(at, e.start - at));
        const data = unsigned(value, e.size);
        if (check) {
          check.old = await summed(reader, at, end, check.old);
          check.new = crc32(data, crc32(header, check.new));
        }
        await out.write(header);
        await out.write(data);
      }
    }
    at = end;
  }
  if (cluster.size >= 0) await out.patch(start - cluster.width, sizeBytes(out.at - start, cluster.width));
  if (check) {
    if (check.old !== check.wanted) throw damaged();
    const sum = Buffer.alloc(4);
    sum.writeUInt32LE(check.new);
    await out.patch(check.at, sum);
  }
  return { old: part.end - part.at, new: out.at - headerAt };
}

/** A part that stays as it is; its checksum, if it has one, is looked at on the way. */
async function copyVerbatim(c: Context, part: Part) {
  const e = await head(c.reader, part.at);
  let sumAt: number | undefined;
  if (e.id !== ID.void && e.size >= 6) {
    const first = await head(c.reader, e.start);
    if (first.id === ID.crc && first.size === 4) sumAt = first.start;
  }
  if (sumAt === undefined) return void (await pass(c, part.at, part.end));
  const wanted = (await c.reader.bytes(sumAt, 4)).readUInt32LE();
  await pass(c, part.at, sumAt + 4);
  if ((await pass(c, sumAt + 4, part.end, 0)) !== wanted) throw damaged();
}

/** Without the tags that only belong to removed tracks; undefined where nothing is left of it. */
function prunedTags(tags: Node, uids: Set<string>): Node | undefined {
  const kids = tags.kids!.flatMap((tag): Node[] => {
    if (tag.id !== ID.tag) return [tag];
    const targets = child(tag, ID.targets);
    const tracks = targets ? children(targets, ID.tagTrackUid) : [];
    const gone = tracks.filter((t) => uids.has(uidOf(t.data)));
    if (!gone.length) return [tag];
    // Without any track it would be a tag for the whole file
    if (gone.length === tracks.length) return [];
    const less = { ...targets!, kids: targets!.kids!.filter((k) => !gone.includes(k)) };
    return [{ ...tag, kids: tag.kids!.map((k) => (k === targets ? less : k)) }];
  });
  const emptied = !kids.some((k) => k.id === ID.tag) && tags.kids!.some((k) => k.id === ID.tag);
  return emptied ? undefined : { ...tags, kids };
}

function prunedCues(cues: Node, gone: Set<number>): Node | undefined {
  const kids = cues.kids!.flatMap((point): Node[] => {
    if (point.id !== ID.cuePoint) return [point];
    const kept = point.kids!.filter((k) => k.id !== ID.cueTrackPositions || !gone.has(number(child(k, ID.cueTrack)?.data)));
    if (kept.length === point.kids!.length) return [point];
    return kept.some((k) => k.id === ID.cueTrackPositions) ? [{ ...point, kids: kept }] : [];
  });
  const emptied = !kids.some((k) => k.id === ID.cuePoint) && cues.kids!.some((k) => k.id === ID.cuePoint);
  return emptied ? undefined : { ...cues, kids };
}

function prunedTracks(tracks: Node, gone: MatroskaTrack[], heir?: MatroskaTrack): Node {
  const removed = new Set(gone.map((t) => t.node));
  const kids = tracks
    .kids!.filter((k) => !removed.has(k))
    .map((k) => {
      if (k !== heir?.node) return k;
      // Unset means default already, so the heir says no in so many words
      return { ...k, kids: k.kids!.map((f) => (f.id === ID.flagDefault ? { ...f, data: unsigned(1, f.data.length) } : f)) };
    });
  return { ...tracks, kids };
}

const positions = (cues: Node) => cues.kids!.flatMap((p) => (p.id === ID.cuePoint ? children(p, ID.cueTrackPositions) : []));

/** The node with the value of one child set, as wide as it was. */
const withNumber = (node: Node, id: number, value: (was: number) => number): Node => ({
  ...node,
  kids: node.kids!.map((k) => (k.id === id ? { ...k, data: unsigned(value(number(k.data)), k.data.length) } : k)),
});

export type CopyOptions = {
  gone: MatroskaTrack[];
  /** The chapters element the copy gets, in place of the one of the file or newly before the first cluster. */
  chapters?: Node;
  /** Gets the default flag of a removed track. */
  heir?: MatroskaTrack;
  signal?: AbortSignal;
  /** How far the old file is read, in bytes. */
  onRead?: (at: number) => void;
};

/** Where a chapters element goes that the file does not have yet. */
const NEW = -1;

const CHAPTERS_ID = Buffer.from([0x10, 0x43, 0xa7, 0x70]);
const isChapters = (seek: Node) => number(child(seek, ID.seekId)?.data) === ID.chapters;

/** A position that stays true however far the parts after the new chapters move. */
function roomy(node: Node, id: number, more: number): Node {
  return {
    ...node,
    kids: node.kids!.map((k) => {
      if (k.id !== id) return k;
      const was = number(k.data);
      let width = Math.max(1, k.data.length);
      while (was + more >= 2 ** (8 * width)) width++;
      return width === k.data.length ? k : { ...k, data: unsigned(was, width) };
    }),
  };
}

/** Every position of seek tables and index wide enough; a seek table without the chapters gets them. */
function prepared(changed: Map<number, Node | undefined>, m: Matroska, chapters: Node) {
  const nodes = [...m.meta.values()];
  const count = nodes.reduce((n, node) => n + (node.id === ID.cues ? positions(node).length : (node.kids?.length ?? 0)), 0);
  const more = serialize(chapters).length + 64 * 1024 + 16 * count;
  const tables = [...m.meta].filter(([, node]) => node.id === ID.seekHead).map(([at]) => at);
  let listed = tables.some((at) => m.meta.get(at)!.kids!.some((k) => k.id === ID.seek && isChapters(k)));
  for (const at of tables) {
    const node = changed.get(at)!;
    let kids = node.kids!.map((k) => (k.id === ID.seek ? roomy(k, ID.seekPosition, more) : k));
    if (!listed) {
      const entry: Node = {
        id: ID.seek,
        raw: Buffer.from([0x4d, 0xbb]),
        width: 1,
        data: Buffer.alloc(0),
        kids: [
          { id: ID.seekId, raw: Buffer.from([0x53, 0xab]), width: 1, data: CHAPTERS_ID },
          { id: ID.seekPosition, raw: Buffer.from([0x53, 0xac]), width: 1, data: Buffer.alloc(8) },
        ],
      };
      kids = [...kids, entry];
      listed = true;
    }
    changed.set(at, { ...node, kids });
  }
  for (const [at, node] of changed) {
    if (node?.id !== ID.cues) continue;
    const kids = node.kids!.map((point) =>
      point.id !== ID.cuePoint
        ? point
        : { ...point, kids: point.kids!.map((p) => (p.id === ID.cueTrackPositions ? roomy(p, ID.cueClusterPosition, more) : p)) },
    );
    changed.set(at, { ...node, kids });
  }
}

/** Writes `source` without the removed tracks to `target`, which must not exist. */
export async function copyWithout(
  source: string,
  target: string,
  m: Matroska,
  { gone, heir, chapters, signal, onRead }: CopyOptions,
): Promise<void> {
  const tracks: Tracks = { all: new Set(m.tracks.map((t) => t.number)), gone: new Set(gone.map((t) => t.number)) };
  const uids = new Set(gone.map((t) => t.uid));
  const segment = m.segment.start;
  const partAt = new Map(m.parts.map((p) => [p.at, p]));

  // What becomes of the parts that are read whole
  const changed = new Map<number, Node | undefined>();
  const cued = new Map<number, Cued>();
  for (const [at, node] of m.meta) {
    if (node.id === ID.tracks) changed.set(at, prunedTracks(node, gone, heir));
    if (node.id === ID.tags) changed.set(at, prunedTags(node, uids));
    if (node.id !== ID.cues) continue;
    const cues = prunedCues(node, tracks.gone);
    changed.set(at, cues);
    for (const p of cues ? positions(cues) : []) {
      if (number(child(p, ID.cueCodecState)?.data)) throw refused("CueCodecState");
      if (children(p, ID.cueReference).some((r) => child(r, ID.cueRefCluster))) throw refused("CueRefCluster");
      const where = number(child(p, ID.cueClusterPosition)?.data, -1);
      if (partAt.get(segment + where)?.id !== ID.cluster) throw refused("index");
      let found = cued.get(segment + where);
      if (!found) {
        found = { rel: new Map(), block: new Map() };
        cued.set(segment + where, found);
      }
      const rel = child(p, ID.cueRelativePosition);
      if (rel) found.rel.set(number(rel.data), undefined);
      const block = child(p, ID.cueBlockNumber);
      if (block) found.block.set(number(block.data), undefined);
    }
  }
  // Seek tables lose what points at a part that is gone
  const vanished = new Set([...changed].filter(([, node]) => !node).map(([at]) => at));
  for (const [at, node] of m.meta) {
    if (node.id !== ID.seekHead) continue;
    const kids = node.kids!.filter((seek) => {
      if (seek.id !== ID.seek) return true;
      const to = partAt.get(segment + number(child(seek, ID.seekPosition)?.data, -1));
      if (!to || to.id !== number(child(seek, ID.seekId)?.data)) throw refused("index");
      return !vanished.has(to.at);
    });
    changed.set(at, { ...node, kids });
  }

  let parts = m.parts;
  let chaptersAt = NEW;
  if (chapters) {
    const old = parts.filter((p) => p.id === ID.chapters);
    if (old.length > 1) throw refused("two chapter lists");
    if (old[0]) chaptersAt = old[0].at;
    else {
      // Before the first cluster: a player that reads from the front has them in time
      const cluster = parts.findIndex((p) => p.id === ID.cluster);
      const at = cluster < 0 ? parts.length : cluster;
      parts = [...parts.slice(0, at), { id: ID.chapters, at: NEW, end: NEW }, ...parts.slice(at)];
    }
    changed.set(chaptersAt, chapters);
    prepared(changed, m, chapters);
  }

  const from = await fs.open(source, "r");
  try {
    const to = await fs.open(target, "wx");
    try {
      const reader = new Reader(from, m.size, signal, CHUNK);
      const out = new Output(to, signal);
      const c: Context = { reader, out, onRead };
      await pass(c, 0, segment);
      const moved = new Map<number, number>();
      let previous: Previous | undefined;
      for (const part of parts) {
        moved.set(part.at, out.at);
        if (part.id === ID.cluster) previous = await copyCluster(c, part, segment, tracks, cued.get(part.at), previous);
        else if (changed.has(part.at)) {
          const node = changed.get(part.at);
          // Seek tables and index first stand with the old positions; they are as long either way
          if (node) await out.write(serialize(node));
        } else await copyVerbatim(c, part);
      }

      const newPosition = (was: number) => moved.get(segment + was)! - segment;
      for (const [at, node] of changed) {
        if (node?.id === ID.seekHead) {
          const kids = node.kids!.map((k) => {
            if (k.id !== ID.seek) return k;
            const where = chapters && isChapters(k) ? () => moved.get(chaptersAt)! - segment : newPosition;
            return withNumber(k, ID.seekPosition, where);
          });
          await out.patch(moved.get(at)!, serialize({ ...node, kids }));
        }
        if (node?.id !== ID.cues) continue;
        const kids = node.kids!.map((point) => {
          if (point.id !== ID.cuePoint) return point;
          const moveTo = (p: Node) => {
            if (p.id !== ID.cueTrackPositions) return p;
            const cluster = cued.get(segment + number(child(p, ID.cueClusterPosition)?.data))!;
            const mapped = (map: Map<number, number | undefined>) => (was: number) => {
              const now = map.get(was);
              if (now === undefined) throw refused("index");
              return now;
            };
            const next = withNumber(p, ID.cueClusterPosition, newPosition);
            return withNumber(withNumber(next, ID.cueRelativePosition, mapped(cluster.rel)), ID.cueBlockNumber, mapped(cluster.block));
          };
          return { ...point, kids: point.kids!.map(moveTo) };
        });
        await out.patch(moved.get(at)!, serialize({ ...node, kids }));
      }
      if (m.segment.size >= 0) await out.patch(segment - m.segment.width, sizeBytes(out.at - segment, m.segment.width));
      await out.flush();
    } finally {
      await to.close();
    }
  } finally {
    await from.close();
  }
}
