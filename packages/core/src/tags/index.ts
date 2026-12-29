/**
 * Reads and writes the tags of music files. A file is never changed in place: the new one is written beside it, read
 * back and compared, and only then takes its place, the old one kept as backup (`replaceFile`). So other names of the
 * file (the hard link of a seeding torrent) keep the old content.
 */
import type { Stats } from "node:fs";
import * as fs from "node:fs/promises";
import { backupNameOf, exists, type OperationRecord, partialOf, type ReplaceStep, replaceFile } from "../fileops/index.ts";
import { parseFlac } from "./flac.ts";
import { type Parsed, unreadable, unsupported } from "./format.ts";
import { parseMp3, syncsafe } from "./id3.ts";
import { parseMp4 } from "./mp4.ts";
import { parseOgg } from "./ogg.ts";
import { chunks, lengthOf, type Piece, piecesOf, type Reverse, reverseOf, sha256 } from "./pieces.ts";
import { FIELDS, type Field, type TagChange, type TagDiff, TagError, type TagFormat, type TagValues } from "./types.ts";

export * from "./types.ts";

/** A music file is read as a whole; no sensible one is larger. */
const MAX_SIZE = 512 * 1024 ** 2;

const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One file at a time: old and new one are both in memory, and a folder of large files must not need gigabytes. It
 * also keeps two writers of one file apart. On globalThis: server.ts and the Start bundle each carry a copy.
 */
const holder = globalThis as { [key: symbol]: { last: Promise<unknown> } | undefined };
const WRITING = Symbol.for("namarr.tagWrites");
holder[WRITING] ??= { last: Promise.resolve() };
const writing = holder[WRITING];

function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const next = writing.last.then(run);
  writing.last = next.catch(() => {});
  return next;
}

/** What `restoreTags` needs, small enough for the history: only the bytes that changed. */
export type TagUndo = {
  version: 1;
  before: { size: number; sha256: string };
  after: { size: number; sha256: string };
  pieces: Reverse;
  changes: TagDiff[];
};

export type WriteOptions = {
  now?: () => number;
  /** Right before the new file takes the old one's place, for `recoverReplace`. */
  onStep?: (step: ReplaceStep, undo?: TagUndo) => void;
};

export type WriteResult =
  | { status: "unchanged" }
  /** `record`: what `undoOperation` takes to put the backup back. */
  | { status: "written"; record: OperationRecord; diff: TagDiff[]; undo: TagUndo };

/** By what the file holds, never by its name. */
function parse(data: Buffer): Parsed {
  const id3 = data.toString("latin1", 0, 3) === "ID3" && data.length > 10;
  const start = id3 ? Math.min(10 + syncsafe(data, 6), data.length) : 0;
  const magic = data.toString("latin1", start, start + 4);
  if (magic === "fLaC") return parseFlac(data, start);
  if (magic === "OggS" && !id3) return parseOgg(data);
  if (data.toString("latin1", 4, 8) === "ftyp") return parseMp4(data);
  if (id3 || (data[0] === 0xff && (data[1]! & 0xe0) === 0xe0 && (data[1]! & 0x06) !== 0)) return parseMp3(data);
  throw unsupported("no MP3, FLAC, MP4, Ogg Vorbis or Opus");
}

/** A damaged file must end in a `TagError`, not in a reading past its end. */
function parseFile(data: Buffer): Parsed {
  try {
    return parse(data);
  } catch (e) {
    if (e instanceof RangeError) throw unreadable(e.message);
    throw e;
  }
}

async function load(file: string): Promise<{ stat: Stats; data: Buffer }> {
  const stat = await fs.lstat(file);
  if (!stat.isFile()) throw new TagError("not-a-file", `Not a regular file: ${file}`);
  if (stat.size > MAX_SIZE) throw unsupported("file over 512 MB");
  return { stat, data: await fs.readFile(file) };
}

const equal = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const invalid = (field: string) => new TagError("value", `Not a value for the tag ${field}`);

/** The values the file is to hold: the present ones with the change over them. */
function wanted(tags: TagValues, change: TagChange): TagValues {
  const out: Record<string, unknown> = { ...tags };
  for (const field of FIELDS) {
    const value = change[field];
    if (value === undefined) continue;
    const empty = value === null || value === "" || (Array.isArray(value) && value.length === 0);
    if (!empty) {
      const texts = Array.isArray(value) ? value : [value];
      const number = ["track", "trackTotal", "disc", "discTotal"].includes(field);
      const fits = number
        ? Number.isInteger(value) && (value as number) > 0 && (value as number) <= 0xffff
        : texts.every((t) => typeof t === "string" && t !== "" && !t.includes("\0"));
      // MusicBrainz IDs are UUIDs; ID3 stores one of them as plain bytes
      if (/Ids?$/.test(field) && !texts.every((t) => MBID.test(String(t)))) throw invalid(field);
      if (!fits || (field === "date" && !/^\d{4}(-\d\d(-\d\d)?)?$/.test(value as string))) throw invalid(field);
    }
    out[field] = empty ? undefined : value;
  }
  return out as TagValues;
}

const PAIRS = [
  ["track", "trackTotal"],
  ["disc", "discTotal"],
] as const;

/** `fields`: those the change makes different, with the number and total that are written together. */
function compare(parsed: Parsed, change: TagChange) {
  const asked = new Set<Field>(FIELDS.filter((field) => change[field] !== undefined));
  for (const pair of PAIRS) if (pair.some((field) => asked.has(field))) for (const field of pair) asked.add(field);
  parsed.check?.(asked);
  const stored = parsed.stored(wanted(parsed.tags, change));
  const fields = new Set<Field>(FIELDS.filter((field) => change[field] !== undefined && !equal(parsed.tags[field], stored[field])));
  for (const pair of PAIRS) if (pair.some((field) => fields.has(field))) for (const field of pair) fields.add(field);
  // Every other field stays as the file has it, even where namarr would write it differently
  const values: Record<string, unknown> = { ...parsed.tags };
  for (const field of fields) values[field] = stored[field];
  const diff: TagDiff[] = FIELDS.filter((field) => !equal(parsed.tags[field], values[field])).map((field) => ({
    field,
    from: parsed.tags[field] ?? null,
    to: (values[field] ?? null) as TagDiff["to"],
  }));
  return { values: values as TagValues, fields, diff };
}

export async function readTags(file: string): Promise<{ format: TagFormat; tags: TagValues }> {
  const { format, tags } = parseFile((await load(file)).data);
  return { format, tags };
}

/** Old and new per tag, as `writeTags` would change them; nothing is written. */
export async function planTags(file: string, change: TagChange): Promise<{ format: TagFormat; diff: TagDiff[] }> {
  const parsed = parseFile((await load(file)).data);
  return { format: parsed.format, diff: compare(parsed, change).diff };
}

/**
 * Writes `pieces` beside the file, checks what stands on the disk and swaps it in. Whatever fails, the file stays as
 * it was and nothing is left behind.
 */
async function swap(
  file: string,
  { stat, data }: { stat: Stats; data: Buffer },
  pieces: Piece[],
  check: (made: Buffer) => void,
  options: WriteOptions,
  undoOf?: (made: Buffer) => TagUndo,
): Promise<{ record: OperationRecord; made: Buffer; undo?: TagUndo }> {
  const part = partialOf(file);
  await fs.rm(part, { force: true });
  try {
    const handle = await fs.open(part, "wx", (stat.mode & 0o666) | 0o600);
    try {
      for (const chunk of chunks(data, pieces)) await handle.writeFile(chunk);
      // The rights of the old one; not every file system takes them
      await handle.chown(stat.uid, stat.gid).catch(() => {});
      await handle.chmod(stat.mode & 0o7777).catch(() => {});
      await handle.sync();
    } finally {
      await handle.close();
    }
    const made = await fs.readFile(part);
    if (made.length !== lengthOf(pieces)) throw new TagError("verify", "Verification failed: the new file has another size");
    check(made);
    const undo = undoOf?.(made);
    const onStep = options.onStep && ((step: ReplaceStep) => options.onStep!(step, undo));
    // The backup is named by the time, and a write and its undo can fall into one millisecond
    let at = (options.now ?? Date.now)();
    while (await exists(backupNameOf(file, at))) at++;
    const replaced = await replaceFile(file, part, { now: () => at, onStep, expected: stat });
    return { record: { ...replaced, action: "tags" }, made, undo };
  } catch (e) {
    await fs.rm(part, { force: true });
    throw e;
  }
}

export const writeTags = (file: string, change: TagChange, options: WriteOptions = {}): Promise<WriteResult> =>
  inTurn(() => write(file, change, options));

async function write(file: string, change: TagChange, options: WriteOptions): Promise<WriteResult> {
  const loaded = await load(file);
  const parsed = parseFile(loaded.data);
  const { values, fields, diff } = compare(parsed, change);
  if (!diff.length) return { status: "unchanged" };
  const pieces = parsed.write(values, fields);

  const check = (made: Buffer) => {
    const fail = (what: string) => new TagError("verify", `Verification failed: ${what}`);
    let now: Parsed;
    try {
      now = parseFile(made);
    } catch (e) {
      throw fail((e as Error).message);
    }
    if (now.format !== parsed.format) throw fail("another format");
    for (const field of FIELDS) if (!equal(now.tags[field], values[field])) throw fail(`tag ${field} reads differently`);
    if (!equal(now.kept(fields), parsed.kept(fields))) throw fail("something else changed");
    if (now.audio() !== parsed.audio()) throw fail("the audio data differs");
  };
  const undoOf = (made: Buffer): TagUndo => ({
    version: 1,
    before: { size: loaded.data.length, sha256: sha256(loaded.data) },
    after: { size: made.length, sha256: sha256(made) },
    pieces: reverseOf(loaded.data, pieces),
    changes: diff,
  });
  const { record, undo } = await swap(file, loaded, pieces, check, options, undoOf);
  return { status: "written", record, diff, undo: undo! };
}

/** Gives the file its old tags back, bit for bit; only while it is as `writeTags` left it. */
export const restoreTags = (file: string, undo: TagUndo, options: WriteOptions = {}): Promise<{ record: OperationRecord }> =>
  inTurn(() => restore(file, undo, options));

async function restore(file: string, undo: TagUndo, options: WriteOptions): Promise<{ record: OperationRecord }> {
  const loaded = await load(file);
  if (loaded.data.length !== undo.after.size || sha256(loaded.data) !== undo.after.sha256)
    throw new TagError("changed", "The file was changed since its tags were written");
  const check = (made: Buffer) => {
    if (sha256(made) !== undo.before.sha256) throw new TagError("verify", "Verification failed: not the old file");
  };
  const { record } = await swap(file, loaded, piecesOf(undo.pieces), check, options);
  return { record };
}

export * from "./picture.ts";
