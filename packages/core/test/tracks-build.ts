import { crc32 } from "node:zlib";

/**
 * Small Matroska files made from a plain model, with everything the format leaves open chosen at random: widths of
 * sizes and numbers, unknown lengths, checksums, padding, block groups, the order of the parts. `build` with tracks
 * left out is what a copy without them must be, byte for byte.
 */

export type El = { id: number; width: number; data?: Buffer; kids?: El[]; crc?: boolean; unknown?: boolean };

const idBytes = (id: number) => Buffer.from(id.toString(16).padStart(Math.ceil(id.toString(16).length / 2) * 2, "0"), "hex");
export function uint(value: number | bigint, width: number): Buffer {
  return Buffer.from(
    BigInt(value)
      .toString(16)
      .padStart(width * 2, "0"),
    "hex",
  ).subarray(-width);
}
export function vint(value: number, width: number): Buffer {
  return uint((1n << BigInt(7 * width)) | BigInt(value), width);
}

const CRC = 0xbf;
export function write(e: El): Buffer {
  let body = e.data ?? Buffer.alloc(0);
  if (e.kids) {
    const kids = Buffer.concat(e.kids.map(write));
    body = e.crc ? Buffer.concat([write({ id: CRC, width: 1, data: Buffer.alloc(4) }), kids]) : kids;
    if (e.crc) body.writeUInt32LE(crc32(kids), 2);
  }
  const size = e.unknown ? uint((1n << BigInt(7 * e.width + 1)) - 1n, e.width) : vint(body.length, e.width);
  return Buffer.concat([idBytes(e.id), size, body]);
}

export type Random = () => number;
export function seeded(seed: number): Random {
  let state = seed * 2654435761 + 1;
  return () => {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 3266489917) >>> 0;
    return state / 2 ** 32;
  };
}

export type Block = {
  track: number;
  time: number;
  flags: number;
  payload: Buffer;
  group?: { duration?: number; additions?: Buffer };
  width: number;
};
export type Cluster = {
  time: number;
  blocks: Block[];
  crc: boolean;
  unknown: boolean;
  position: boolean;
  prevSize: boolean;
  width: number;
  void?: number;
};
export type Model = {
  tracks: { number: number; uid: bigint; type: number; defaultFlag?: number; width: number }[];
  clusters: Cluster[];
  /** A block that the index names, by cluster and place in it. */
  cues: { cluster: number; block: number }[];
  /** The tracks each tag is for; `chapter`: also for a chapter. */
  tags: { tracks: number[]; chapter?: boolean; name: string }[];
  crc: boolean;
  segment: { unknown: boolean };
  cuesFirst: boolean;
  secondSeekHead: boolean;
  padding: number;
  widths: number;
  relative: boolean;
  numbered: boolean;
};

export function model(seed: number): Model {
  const random = seeded(seed);
  const int = (from: number, to: number) => from + Math.floor(random() * (to - from + 1));
  const bool = (share = 0.5) => random() < share;
  const bytes = (length: number) => Buffer.from(Array.from({ length }, () => int(0, 255)));
  const count = int(2, 5);
  const tracks = Array.from({ length: count }, (_, i) => ({
    number: i === 1 && bool() ? int(128, 4000) : i + 1,
    uid: (BigInt(int(1, 2 ** 31)) << 32n) | BigInt(i + 1),
    type: i === 0 ? 1 : bool(0.7) ? 2 : 17,
    defaultFlag: bool() ? int(0, 1) : undefined,
    width: int(1, 8),
  }));
  let time = 0;
  const clusters = Array.from({ length: int(1, 6) }, (): Cluster => {
    time += int(1, 2000);
    return {
      time,
      crc: bool(0.4),
      unknown: bool(0.15),
      position: bool(),
      prevSize: bool(),
      width: int(4, 8),
      void: bool(0.2) ? int(0, 20) : undefined,
      blocks: Array.from({ length: int(0, 8) }, () => {
        const group = bool(0.3)
          ? { duration: bool() ? int(1, 500) : undefined, additions: bool() ? bytes(int(1, 30)) : undefined }
          : undefined;
        return {
          track: tracks[int(0, count - 1)]!.number,
          time: int(-200, 2000),
          flags: int(0, 255),
          payload: bytes(bool(0.05) ? int(70_000, 200_000) : int(1, 300)),
          group,
          width: int(3, 8),
        };
      }),
    };
  });
  const cues = clusters.flatMap((c, cluster) => c.blocks.flatMap((_, block) => (bool(0.3) ? [{ cluster, block }] : [])));
  const tags = Array.from({ length: int(0, 3) }, (_, i) => ({
    tracks: tracks.filter(() => bool(0.35)).map((t) => t.number),
    chapter: bool(0.2),
    name: `TAG${i}`,
  }));
  return {
    tracks,
    clusters,
    cues,
    tags,
    crc: bool(),
    segment: { unknown: bool(0.15) },
    cuesFirst: bool(),
    secondSeekHead: bool(),
    padding: int(0, 50),
    widths: int(4, 8),
    relative: bool(0.8),
    numbered: bool(0.3),
  };
}

const el = (id: number, data: Buffer, width = 1): El => ({ id, data, width: Math.max(width, data.length > 120 ? 4 : 1) });
const master = (id: number, kids: El[], options: Partial<El> = {}): El => ({ id, width: 8, kids, ...options });

/** The file of the model without the tracks `gone`; `heir`: whose default flag is set. */
export function build(m: Model, gone = new Set<number>(), heir?: number): Buffer {
  const header = write(master(0x1a45dfa3, [el(0x4282, Buffer.from("matroska"))]));
  const uids = new Set(m.tracks.filter((t) => gone.has(t.number)).map((t) => t.uid));
  const tracks = master(
    0x1654ae6b,
    m.tracks
      .filter((t) => !gone.has(t.number))
      .map((t) =>
        master(
          0xae,
          [
            el(0xd7, uint(t.number, 2)),
            el(0x73c5, uint(t.uid, 8)),
            el(0x83, uint(t.type, 1)),
            ...(t.defaultFlag === undefined ? [] : [el(0x88, uint(t.number === heir ? 1 : t.defaultFlag, 1))]),
            el(0x86, Buffer.from("A_TEST")),
          ],
          { width: t.width },
        ),
      ),
    { crc: m.crc },
  );
  const tags = m.tags.flatMap((tag): El[] => {
    const all = tag.tracks.map((n) => m.tracks.find((t) => t.number === n)!.uid);
    const left = all.filter((u) => !uids.has(u));
    if (all.length && !left.length) return [];
    const targets = [...left.map((u) => el(0x63c5, uint(u, 8))), ...(tag.chapter ? [el(0x63c4, uint(7, 1))] : [])];
    const simple = master(0x67c8, [el(0x45a3, Buffer.from(tag.name)), el(0x4487, Buffer.from("value"))]);
    return [master(0x7373, [master(0x63c0, targets), simple])];
  });
  const hasTags = m.tags.length > 0 && tags.length > 0;

  const clusters: El[] = [];
  /** Per cluster: where each block of the model lies in it, and which number it has. */
  const blocks: Map<number, { rel: number; nth: number }>[] = [];
  for (const c of m.clusters) {
    const kids: El[] = [el(0xe7, uint(c.time, 4))];
    if (c.position) kids.push(el(0xa7, uint(0, 6)));
    if (c.prevSize && clusters.length) kids.push(el(0xab, uint(write(clusters.at(-1)!).length, 6)));
    const where = new Map<number, { rel: number; nth: number }>();
    let nth = 0;
    let rel = (c.crc ? 6 : 0) + kids.reduce((sum, k) => sum + write(k).length, 0);
    for (const [at, b] of c.blocks.entries()) {
      // Padding between the blocks
      if (at === 1 && c.void !== undefined) {
        const padding = el(0xec, Buffer.alloc(c.void));
        kids.push(padding);
        rel += write(padding).length;
      }
      if (gone.has(b.track)) continue;
      const head = Buffer.concat([vint(b.track, b.track > 126 ? 2 : 1), Buffer.alloc(3)]);
      head.writeInt16BE(b.time, head.length - 3);
      head[head.length - 1] = b.flags;
      const block = el(b.group ? 0xa1 : 0xa3, Buffer.concat([head, b.payload]), Math.max(b.width, 3));
      const element = b.group
        ? master(
            0xa0,
            [
              block,
              ...(b.group.additions ? [master(0x75a1, [el(0xa6, b.group.additions)])] : []),
              ...(b.group.duration ? [el(0x9b, uint(b.group.duration, 2))] : []),
            ],
            { width: b.width },
          )
        : block;
      where.set(at, { rel, nth: ++nth });
      kids.push(element);
      rel += write(element).length;
    }
    blocks.push(where);
    clusters.push(master(0x1f43b675, kids, { crc: c.crc, unknown: c.unknown, width: c.width }));
  }

  const w = m.widths;
  const points = m.cues.filter((c) => !gone.has(m.clusters[c.cluster]!.blocks[c.block]!.track));
  const cues = (position: (cluster: number) => number) =>
    master(
      0x1c53bb6b,
      points.map((c) => {
        const block = m.clusters[c.cluster]!.blocks[c.block]!;
        const spot = blocks[c.cluster]!.get(c.block)!;
        const to = [el(0xf7, uint(block.track, 2)), el(0xf1, uint(position(c.cluster), w))];
        if (m.relative) to.push(el(0xf0, uint(spot.rel, w)));
        if (m.numbered) to.push(el(0x5378, uint(spot.nth, 2)));
        return master(0xbb, [el(0xb3, uint(m.clusters[c.cluster]!.time + block.time + 500, 4)), master(0xb7, to)]);
      }),
      { crc: m.crc },
    );
  const hasCues = points.length > 0;

  const info = master(0x1549a966, [el(0x2ad7b1, uint(1_000_000, 3)), el(0x73a4, Buffer.alloc(16, 9))], { crc: m.crc });
  const seekHead = (entries: [number, number][]) =>
    master(
      0x114d9b74,
      entries.map(([id, at]) => master(0x4dbb, [el(0x53ab, idBytes(id)), el(0x53ac, uint(at, w))])),
      { crc: m.crc },
    );
  /** The parts in order, with what a seek table says about them filled in once the places are known. */
  const lay = (places: Map<string, number>) => {
    const at = (name: string) => places.get(name) ?? 0;
    const index: [string, El][] = hasCues ? [["cues", cues((i) => at(`cluster${i}`))]] : [];
    const named: [number, string][] = [[0x1549a966, "info"], [0x1654ae6b, "tracks"]]; // biome-ignore format: pairs
    if (hasTags) named.push([0x1254c367, "tags"]);
    if (hasCues) named.push([0x1c53bb6b, "cues"]);
    const listed = named.map(([id, name]): [number, number] => [id, at(name)]);
    if (m.secondSeekHead) listed.push([0x114d9b74, at("second")]);
    const second: [string, El][] = m.secondSeekHead ? [["second", seekHead([[0x1f43b675, at("cluster0")]])]] : [];
    return [
      ["first", seekHead(listed)],
      ["padding", el(0xec, Buffer.alloc(m.padding))],
      ["info", info],
      ["tracks", tracks],
      ...(m.cuesFirst ? index : []),
      ...clusters.map((c, i): [string, El] => [`cluster${i}`, c]),
      ...(m.cuesFirst ? [] : index),
      ...(hasTags ? ([["tags", master(0x1254c367, tags, { crc: m.crc })]] as [string, El][]) : []),
      ...second,
    ] as [string, El][];
  };
  const places = new Map<string, number>();
  let offset = 0;
  for (const [name, part] of lay(places)) {
    places.set(name, offset);
    offset += write(part).length;
  }
  // The clusters say where they lie
  m.clusters.forEach((c, i) => {
    const position = clusters[i]!.kids!.find((k) => k.id === 0xa7);
    if (c.position && position) position.data = uint(places.get(`cluster${i}`)!, 6);
  });
  const segment = master(
    0x18538067,
    lay(places).map(([, part]) => part),
    { unknown: m.segment.unknown },
  );
  return Buffer.concat([header, write(segment)]);
}
