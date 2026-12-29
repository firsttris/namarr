/**
 * MP4 boxes (ISO/IEC 14496-12) with iTunes metadata in moov/udta/meta/ilst, names as Picard writes them. When `moov`
 * grows and the audio follows it, the chunk offsets (stco, co64) move with it.
 */
import { clean, type Parsed, uint32, unreadable, unsupported } from "./format.ts";
import { type Piece, sha256, sha256Of, span } from "./pieces.ts";
import type { Field, TagValues } from "./types.ts";

const TEXT: Partial<Record<Field, string>> = {
  artist: "\xa9ART",
  albumArtist: "aART",
  album: "\xa9alb",
  title: "\xa9nam",
  date: "\xa9day",
};
const MEAN = "com.apple.iTunes";
const FREE: Partial<Record<Field, string>> = {
  recordingId: "MusicBrainz Track Id",
  releaseTrackId: "MusicBrainz Release Track Id",
  releaseId: "MusicBrainz Album Id",
  releaseGroupId: "MusicBrainz Release Group Id",
  artistIds: "MusicBrainz Artist Id",
  albumArtistIds: "MusicBrainz Album Artist Id",
};
const LISTS = new Set<Field>(["artist", "albumArtist", "artistIds", "albumArtistIds"]);
const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl", "udta", "edts", "dinf"]);

type Box = { at: number; end: number; type: string; head: number };

function boxes(data: Buffer, from: number, to: number, top = false): Box[] {
  const out: Box[] = [];
  let at = from;
  while (at + 8 <= to) {
    let length = data.readUInt32BE(at);
    let head = 8;
    if (length === 1 && at + 16 <= to) {
      length = Number(data.readBigUInt64BE(at + 8));
      head = 16;
    } else if (length === 0 && top) length = to - at;
    if (length < head || at + length > to) throw unreadable("MP4 box is cut off");
    out.push({ at, end: at + length, type: data.toString("latin1", at + 4, at + 8), head });
    at += length;
  }
  // QuickTime may end a list with four zeros
  if (data.subarray(at, to).some((b) => b !== 0) || (top && at !== to)) throw unreadable("MP4 box is cut off");
  return out;
}

const box = (type: string, ...content: Buffer[]) => {
  const body = Buffer.concat(content);
  return Buffer.concat([uint32(body.length + 8), Buffer.from(type, "latin1"), body]);
};

/** `meta` starts with four bytes of version in MP4, without them in QuickTime. */
const inMeta = (data: Buffer, meta: Box) => meta.at + meta.head + (data.toString("latin1", meta.at + 12, meta.at + 16) === "hdlr" ? 0 : 4);

const childrenOf = (data: Buffer, parent: Box) =>
  boxes(data, parent.type === "meta" ? inMeta(data, parent) : parent.at + parent.head, parent.end);

/** What the items of an `ilst` say. */
function readItems(data: Buffer, items: Box[]) {
  const nameOf = (item: Box) => {
    if (item.type !== "----") return undefined;
    const parts = childrenOf(data, item);
    const text = (type: string) => {
      const found = parts.find((p) => p.type === type);
      return found && data.toString("utf8", found.at + found.head + 4, found.end);
    };
    return text("mean") === MEAN ? text("name")?.toLowerCase() : undefined;
  };
  const fieldsOf = (item: Box): Field[] => {
    if (item.type === "trkn") return ["track", "trackTotal"];
    if (item.type === "disk") return ["disc", "discTotal"];
    const name = nameOf(item);
    if (name !== undefined) return (Object.keys(FREE) as Field[]).filter((f) => FREE[f]!.toLowerCase() === name);
    return (Object.keys(TEXT) as Field[]).filter((f) => TEXT[f] === item.type);
  };
  const datasOf = (item: Box) =>
    childrenOf(data, item)
      .filter((b) => b.type === "data")
      .map((b) => data.subarray(b.at + b.head + 8, b.end));

  const read = (): TagValues => {
    const values: Record<string, unknown> = {};
    for (const field of [...Object.keys(TEXT), ...Object.keys(FREE)] as Field[]) {
      const item = items.find((i) => fieldsOf(i).includes(field));
      const all = item ? datasOf(item).map((d) => d.toString("utf8")) : [];
      values[field] = LISTS.has(field) ? all.filter(Boolean) : all[0];
    }
    for (const [type, number, total] of [
      ["trkn", "track", "trackTotal"],
      ["disk", "disc", "discTotal"],
    ] as const) {
      const item = items.find((i) => i.type === type);
      const value = item && datasOf(item)[0];
      if (!value || value.length < 6) continue;
      values[number] = value.readUInt16BE(2) || undefined;
      values[total] = value.readUInt16BE(4) || undefined;
    }
    return clean(values as TagValues);
  };
  return { fieldsOf, tags: read() };
}

/** The tags and whether there is a cover, of a `moov` box read on its own. */
export function readMoov(data: Buffer): { tags: TagValues; picture: boolean } {
  const [moov] = boxes(data, 0, data.length);
  const child = (parent: Box | undefined, type: string) => (parent ? childrenOf(data, parent).find((b) => b.type === type) : undefined);
  const meta = child(child(moov, "udta"), "meta");
  const ilst = child(meta, "ilst");
  const items = ilst ? childrenOf(data, ilst) : [];
  const handler = child(meta, "hdlr");
  if (handler && data.toString("latin1", handler.at + 16, handler.at + 20) !== "mdir") throw unsupported("metadata of another kind");
  return { tags: readItems(data, items).tags, picture: items.some((i) => i.type === "covr") };
}

export function parseMp4(data: Buffer): Parsed {
  const top = boxes(data, 0, data.length, true);
  const moovs = top.filter((b) => b.type === "moov");
  const moov = moovs[0];
  if (!moov) throw unreadable("no moov box");
  if (moovs.length > 1) throw unsupported("two moov boxes");
  if (top.some((b) => b.type === "moof")) throw unsupported("fragmented MP4");
  const media = top.filter((b) => b.type === "mdat");
  if (!media.length) throw unreadable("no audio data");

  const child = (parent: Box | undefined, type: string) => (parent ? childrenOf(data, parent).find((b) => b.type === type) : undefined);
  const udta = child(moov, "udta");
  const meta = child(udta, "meta");
  const ilst = child(meta, "ilst");
  const items = ilst ? childrenOf(data, ilst) : [];
  // "mdir" is iTunes metadata; QuickTime's "mdta" numbers its items by a list of keys
  const handler = child(meta, "hdlr");
  if (handler && data.toString("latin1", handler.at + 16, handler.at + 20) !== "mdir") throw unsupported("metadata of another kind");

  /** The tables of where each chunk of sound lies in the file. */
  const tables: { at: number; wide: boolean; count: number }[] = [];
  const offsetAt = (t: { at: number; wide: boolean }, i: number) =>
    t.wide ? Number(data.readBigUInt64BE(t.at + i * 8)) : data.readUInt32BE(t.at + i * 4);
  const stable: string[] = [];
  let sample = false;
  const walk = (parent: Box) => {
    for (const b of childrenOf(data, parent)) {
      if (CONTAINERS.has(b.type)) {
        stable.push(b.type);
        walk(b);
      } else if (b.type === "stco" || b.type === "co64") {
        const wide = b.type === "co64";
        const count = data.readUInt32BE(b.at + b.head + 4);
        const at = b.at + b.head + 8;
        if (at + count * (wide ? 8 : 4) > b.end) throw unreadable("chunk table is cut off");
        tables.push({ at, wide, count });
      } else {
        if (b.type === "saio") sample = true;
        if (b.type !== "free" && b.type !== "meta") stable.push(`${b.type} ${sha256(data.subarray(b.at, b.end))}`);
      }
    }
  };
  walk(moov);
  for (const table of tables)
    for (let i = 0; i < table.count; i++) {
      const offset = offsetAt(table, i);
      if (!media.some((m) => offset >= m.at + m.head && offset < m.end)) throw unreadable("a chunk of audio lies outside the data");
    }

  const { fieldsOf, tags } = readItems(data, items);

  /** 1: UTF-8, 0: bytes of its own format. */
  const value = (type: number, content: Buffer) => box("data", uint32(type), Buffer.alloc(4), content);

  const made = (values: TagValues, field: Field): [string, Buffer[]] => {
    for (const [type, number, total] of [
      ["trkn", "track", "trackTotal"],
      ["disk", "disc", "discTotal"],
    ] as const) {
      if (field !== number && field !== total) continue;
      if (!values[number] && !values[total]) return [type, []];
      const content = Buffer.alloc(type === "trkn" ? 8 : 6);
      content.writeUInt16BE(values[number] ?? 0, 2);
      content.writeUInt16BE(values[total] ?? 0, 4);
      return [type, [box(type, value(0, content))]];
    }
    const given = values[field];
    if (given === undefined) return [field, []];
    const datas = (Array.isArray(given) ? given : [String(given)]).map((t) => value(1, Buffer.from(t, "utf8")));
    if (TEXT[field]) return [field, [box(TEXT[field]!, ...datas)]];
    const part = (type: string, text: string) => box(type, Buffer.alloc(4), Buffer.from(text, "utf8"));
    return [field, [box("----", part("mean", MEAN), part("name", FREE[field]!), ...datas)]];
  };

  const slotOf = (field: Field) =>
    field === "track" || field === "trackTotal" ? "trkn" : field === "disc" || field === "discTotal" ? "disk" : field;

  const write = (values: TagValues, fields: ReadonlySet<Field>): Piece[] => {
    const added = new Map<string, Buffer[]>();
    for (const field of fields) {
      const [slot, buffers] = made(values, field);
      added.set(slot, buffers);
    }
    const list: Piece[] = [];
    const add = (slot: string) => {
      list.push(...(added.get(slot) ?? []));
      added.delete(slot);
    };
    for (const item of items) {
      const changed = fieldsOf(item).find((field) => fields.has(field));
      if (changed) add(slotOf(changed));
      else list.push(span(item.at, item.end));
    }
    for (const slot of [...added.keys()]) add(slot);
    const length = list.reduce((sum, piece) => sum + piece.length, 0);

    /** A range of the old file, replaced by pieces. */
    const edits: { at: number; end: number; pieces: Piece[] }[] = [];
    const resize = (b: Box, by: number) => {
      if (!by) return;
      if (b.head === 16) {
        const size = Buffer.alloc(8);
        size.writeBigUInt64BE(BigInt(b.end - b.at + by));
        edits.push({ at: b.at + 8, end: b.at + 16, pieces: [size] });
      } else {
        // Size 0 ("to the end") gets its true size
        edits.push({ at: b.at, end: b.at + 4, pieces: [uint32(b.end - b.at + by)] });
      }
    };
    const free = (size: number) => box("free", Buffer.alloc(size - 8));

    let delta: number;
    let outer: Box[];
    if (ilst) {
      if (ilst.head !== 8) throw unsupported("ilst with a 64-bit size");
      delta = length - (ilst.end - ilst.at - 8);
      edits.push({ at: ilst.at, end: ilst.end, pieces: [uint32(length + 8), Buffer.from("ilst", "latin1"), ...list] });
      outer = [meta!, udta!, moov];
      // Free room right behind the list takes up the difference; a shrunk list leaves room of its own
      const spare = childrenOf(data, meta!).find((b) => b.at === ilst.end && b.type === "free" && b.head === 8);
      const room = spare ? spare.end - spare.at - delta : -delta;
      if (delta && (room >= 8 || (spare && room === 0))) {
        const pieces = room ? [free(room)] : [];
        edits.push({ at: ilst.end, end: spare ? spare.end : ilst.end, pieces });
        delta = 0;
      }
    } else {
      const bytes = Buffer.concat(list.map((p) => p as Buffer));
      const fresh = box("ilst", bytes);
      const newHandler = box("hdlr", Buffer.alloc(8), Buffer.from("mdirappl", "latin1"), Buffer.alloc(9));
      const parent = meta ?? udta ?? moov;
      const addition = meta
        ? fresh
        : udta
          ? box("meta", Buffer.alloc(4), newHandler, fresh)
          : box("udta", box("meta", Buffer.alloc(4), newHandler, fresh));
      const last = childrenOf(data, parent).at(-1);
      const at = last ? last.end : parent.type === "meta" ? inMeta(data, parent) : parent.at + parent.head;
      edits.push({ at, end: at, pieces: [addition] });
      delta = addition.length;
      outer = meta ? [meta, udta!, moov] : udta ? [udta, moov] : [moov];
    }
    // Or free room right behind moov
    const next = top[top.indexOf(moov) + 1];
    let shift = delta;
    if (delta && next?.type === "free" && next.head === 8) {
      const room = next.end - next.at - delta;
      if (room >= 8 || room === 0) {
        edits.push({ at: next.at, end: next.end, pieces: room ? [free(room)] : [] });
        shift = 0;
      }
    }
    for (const b of outer) resize(b, delta);

    if (shift) {
      for (const table of tables) {
        const width = table.wide ? 8 : 4;
        const moved = Buffer.alloc(table.count * width);
        let any = false;
        for (let i = 0; i < table.count; i++) {
          const old = offsetAt(table, i);
          const now = old >= moov.end ? old + shift : old;
          any ||= now !== old;
          if (table.wide) moved.writeBigUInt64BE(BigInt(now), i * 8);
          else if (now > 0xffffffff) throw unsupported("audio beyond 4 GB");
          else moved.writeUInt32BE(now, i * 4);
        }
        if (any) edits.push({ at: table.at, end: table.at + table.count * width, pieces: [moved] });
      }
      // Other boxes that hold places in the file
      if (sample || top.some((b) => b.type === "meta")) throw unsupported("boxes with file offsets namarr does not move");
    }

    edits.sort((a, b) => a.at - b.at || a.end - b.end);
    const out: Piece[] = [];
    let done = 0;
    for (const edit of edits) {
      out.push(span(done, edit.at), ...edit.pieces);
      done = edit.end;
    }
    out.push(span(done, data.length));
    return out;
  };

  return {
    format: "mp4",
    tags,
    stored: (values) => values,
    write,
    kept: (fields) => [
      ...top.filter((b) => b.type !== "moov" && b.type !== "free").map((b) => `${b.type} ${sha256(data.subarray(b.at, b.end))}`),
      // A missing udta is made: the containers are told apart by what they hold
      ...stable.filter((s) => s !== "udta"),
      ...(meta
        ? childrenOf(data, meta)
            // The handler is checked when reading, and made with a new meta
            .filter((b) => b.type !== "ilst" && b.type !== "free" && b.type !== "hdlr")
            .map((b) => `meta/${b.type} ${sha256(data.subarray(b.at, b.end))}`)
        : []),
      ...items.filter((i) => !fieldsOf(i).some((f) => fields.has(f))).map((i) => `ilst ${sha256(data.subarray(i.at, i.end))}`),
    ],
    // Each chunk where its table says it is: a table that was not moved along points at other bytes
    audio: () =>
      sha256Of([
        ...media.map((m) => data.subarray(m.at + m.head, m.end)),
        ...tables.flatMap((t) => Array.from({ length: t.count }, (_, i) => data.subarray(offsetAt(t, i), offsetAt(t, i) + 32))),
      ]),
  };
}
