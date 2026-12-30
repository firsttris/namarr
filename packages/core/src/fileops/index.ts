import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, type Stats } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { msg } from "../i18n.ts";
import { splitExtension } from "../parser/index.ts";
import type { UnpackSource } from "../unpack/index.ts";
import { onDisk } from "../unpack/names.ts";
import { compareQuality, type Quality } from "./quality.ts";

export const ACTIONS = ["move", "copy", "rename", "test"] as const;
export const CONFLICT_POLICIES = ["skip", "overwrite", "suffix", "keep-better"] as const;

export type Action = (typeof ACTIONS)[number];

/** What a watch folder does with a finished download: move it, or copy it and leave the download. */
export const WATCH_ACTIONS = ["move", "copy"] as const satisfies readonly Action[];
export type WatchAction = (typeof WATCH_ACTIONS)[number];

/**
 * `delete`: the file was moved aside (`to` is its backup); undo gives it its name back.
 * `unpack`: the file came out of an archive, which stays where it is, whatever the job's action was.
 * Earlier versions also linked files; those operations can still be undone. `download`: see `saveDownload`.
 * `retime`: a subtitle file with other times (`replaceFile`), the old one kept as backup.
 * `nfo`: an info file written where there was none; `nfo-renew`: our own one written anew, the old one the backup.
 * `tags`: a music file with new tags (`writeTags`), the old one the backup. `cover`: a picture fetched for an album,
 * written where there was none, like a download.
 */
export type RecordedAction =
  | Action
  | "unpack"
  | "download"
  | "hardlink"
  | "symlink"
  | "tracks"
  /** A video converted to another format, the old one kept as backup. */
  | "convert"
  | "chapters"
  | "delete"
  | "retime"
  | "nfo"
  | "nfo-renew"
  | "tags"
  | "cover";

/**
 * The file was written anew under its name (tracks removed, chapters added), the old one is the backup: the same video,
 * not a rename.
 */
export const isNewVersion = (action: string) => action === "tracks" || action === "chapters" || action === "convert" || action === "tags";

/** An info file written or written anew: no renaming. */
export const isNfoWrite = (action: string) => action === "nfo" || action === "nfo-renew";
export type ConflictPolicy = (typeof CONFLICT_POLICIES)[number];

/** Skip reason when the target exists. */
export const TARGET_EXISTS = msg("fileops_error_targetExists");

export type PlannedOperation = { from: string; to: string; action: Action };

export type OperationRecord = {
  action: RecordedAction;
  from: string;
  to: string;
  size: number;
  inode: number;
  /** Of the file at `to`: tells later whether it still is the one put there. */
  mtime?: number;
  /** How many tracks a new version (`tracks`) left out. */
  removed?: RemovedTracks;
  /** An existing target moved aside by `overwrite` / `keep-better`, restored on undo. */
  backup?: string;
  /** The names other files have in the backup that went aside with the replaced one; undo brings them back too. */
  along?: string[];
  /** Folders this operation created, removed again on undo when empty. */
  createdDirs: string[];
  /** SHA-256 of a downloaded or rewritten subtitle: a text edited in place can keep its size and inode. */
  digest?: string;
  /** How the times of a subtitle were changed (`retime`, or a download corrected before it was written). */
  shift?: {
    offsetMs: number;
    scale: number;
    before?: { size: number; inode: number | null; mtime: number | null; digest?: string | null };
  };
};

export type OperationResult =
  /** `note`: why keep-better replaced the existing file. */
  | { status: "done"; record: OperationRecord; note?: string }
  | { status: "tested"; to: string; conflict: boolean }
  | { status: "skipped"; reason: string; to: string }
  | { status: "failed"; error: string };

export type ExecuteOptions = {
  conflict?: ConflictPolicy;
  /**
   * What `keep-better` compares: resolution, source, HDR, codecs, then size (see compareQuality).
   * Without it only the size is known.
   */
  quality?: (file: string, role: "incoming" | "existing") => Quality | undefined | Promise<Quality | undefined>;
  /** Unchanged downloads made for the file being replaced (`file`): they go into the backup with it. */
  along?: (file: string) => Promise<string[]>;
  /** Clock for backup names, injectable for tests. */
  now?: () => number;
  /**
   * Bytes of this file written so far. Called while a copy runs (copy, and move across file
   * systems), once with the full size when a rename was enough.
   */
  onBytes?: (done: number, total: number) => void;
  /**
   * Stops a running copy: the partial target is removed, the source stays, the operation fails.
   * A rename is too short to stop. Not the batch's `signal`, which only stops between files.
   */
  abort?: AbortSignal;
  /** Called right before the first change on the disk, for `recoverStep`. */
  onStep?: (step: OperationStep) => void;
  /** `from` lies in an archive: written from there instead of moved or copied. */
  unpack?: UnpackSource;
  /**
   * The file the new one takes the place of, as it was when somebody compared the two. It may end differently than
   * `to`; it goes into the backup either way, and undo brings it back under its own name. Another file by now, or gone:
   * nothing happens. Needs `conflict: "overwrite"` when it is at `to` itself.
   */
  replaces?: SeenFile;
};

/** A file as it was seen. `mtime` in whole milliseconds. */
export type SeenFile = { file: string; size: number; mtime: number; inode: number };

type CopyOptions = Pick<ExecuteOptions, "onBytes" | "abort" | "unpack"> & { part?: string };

/** Between the name of a replaced file and the time it was moved aside. */
const BACKUP_MARK = ".namarr-bak-";

/** The name a replaced file had before it went aside. */
export const originalOf = (backup: string) => backup.replace(/\.namarr-bak-\d+$/, "");

/** Large reads keep a copy between two disks as fast as `copyFile`, and the callbacks few. */
const COPY_CHUNK = 4 * 1024 * 1024;

export class FileOpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FileOpError";
  }
}

async function lstatOrUndefined(p: string): Promise<Stats | undefined> {
  try {
    return await fs.lstat(p);
  } catch (e) {
    // ENOTDIR: below a file, as for the path of a file in an archive
    if (["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw e;
  }
}

export const exists = async (p: string) => (await lstatOrUndefined(p)) !== undefined;

/** `mkdir -p` that reports which folders it created, outermost first. */
export async function ensureDir(dir: string): Promise<string[]> {
  const missing: string[] = [];
  let cur = path.resolve(dir);
  while (!(await exists(cur))) {
    missing.unshift(cur);
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  for (const d of missing) {
    try {
      await fs.mkdir(d);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
  return missing;
}

/** `name.ext` → `name (1).ext`, `name (2).ext`, … until free. */
export async function freeName(target: string): Promise<string> {
  const dir = path.dirname(target);
  const base = path.basename(target);
  // "Mr. Robot - S01E01.de.srt" → "Mr. Robot - S01E01 (1).de.srt"
  let { stem, suffix: ext } = splitExtension(base);
  if (!ext) {
    const dot = base.lastIndexOf(".");
    if (dot > 0) [stem, ext] = [base.slice(0, dot), base.slice(dot)];
  }
  for (let i = 1; i < 10_000; i++) {
    const end = ` (${i})${ext}`;
    // A name holds 255 bytes at most
    while (stem && Buffer.byteLength(stem + end) > 255) stem = [...stem].slice(0, -1).join("");
    const candidate = path.join(dir, stem + end);
    if (!(await exists(candidate))) return candidate;
  }
  throw new FileOpError(msg("fileops_error_noFreeName", { path: target }));
}

/**
 * Name of a copy while it is being written: next to its target, so the final rename is instant, hidden from
 * media servers and scans, and short, because the target's own name may use all 255 bytes. The same target
 * always gets the same name, so what a crash left behind is found again.
 */
export function partialOf(to: string): string {
  const id = createHash("sha256").update(path.basename(to)).digest("hex").slice(0, 16);
  return path.join(path.dirname(to), `.namarr-${id}.part`);
}

/** Removes what an interrupted copy left behind, but only while the source is there: else it may be the last copy. */
export async function removePartial(from: string, to: string): Promise<boolean> {
  const part = partialOf(to);
  if (!(await exists(part)) || !(await exists(from))) return false;
  await fs.rm(part, { force: true });
  return true;
}

/**
 * A crash while a file was replaced: the old file lies moved aside, and no history knows it. Puts the newest
 * such backup back, but only while its place is empty and the new file still at its source.
 * `recorded`: whether a backup is in the history; that one belongs to a finished operation and stays.
 */
export async function restoreInterrupted(from: string, to: string, recorded: (backup: string) => boolean): Promise<string | undefined> {
  if ((await exists(to)) || !(await exists(from))) return undefined;
  const dir = path.dirname(to);
  const prefix = `${path.basename(to)}${BACKUP_MARK}`;
  const stamp = (name: string) => name.slice(prefix.length);
  const backup = (await fs.readdir(dir).catch(() => [] as string[]))
    .filter((n) => n.startsWith(prefix) && /^\d+$/.test(stamp(n)))
    .sort((a, b) => Number(stamp(b)) - Number(stamp(a)))
    .map((n) => path.join(dir, n))
    .find((b) => !recorded(b));
  if (!backup) return undefined;
  await fs.rename(backup, to);
  return backup;
}

/** What an operation is about to do, noted before it does it: a start after a crash knows exactly where it stood. */
export type OperationStep = {
  action: RecordedAction;
  from: string;
  to: string;
  size: number;
  part: string;
  backup?: string;
  along?: string[];
};

/** Only the old file of the library, when the source cannot be reached: nothing else is decided yet. */
export async function putBack({ backup, along }: OperationStep): Promise<boolean> {
  if (!backup || (await exists(originalOf(backup))) || !(await exists(backup))) return false;
  await fs.rename(backup, originalOf(backup));
  await bringBack(along);
  return true;
}

/**
 * After a crash inside an operation: either it was complete, then this returns the record the history misses,
 * or everything is put back as it was before. A move between two drives may have stopped before its source was
 * deleted; that is made up for only when both files are the same, byte by byte.
 */
export async function recoverStep(step: OperationStep): Promise<OperationRecord | undefined> {
  const { action, from, to, size, part, backup } = step;
  if (action === "unpack") return recoverUnpack(step);
  const source = await lstatOrUndefined(from);
  // Without the source it may be the last copy
  if (source) await fs.rm(part, { force: true });
  const target = await lstatOrUndefined(to);
  const aside = backup !== undefined && (await exists(backup));
  if (!target) {
    await putBack(step);
    return undefined;
  }
  // Still the old file, or it is back already
  if (backup && !aside) {
    await bringBack(step.along);
    return undefined;
  }
  if (!target.isFile() || target.size !== size) {
    // Somebody else's file took the new name: an old file of another name still goes back to its own
    await putBack(step);
    return undefined;
  }
  const along: string[] = [];
  for (const name of step.along ?? []) if (await exists(name)) along.push(name);
  const record = { from, to, size, inode: target.ino, mtime: target.mtimeMs, backup, ...(along.length ? { along } : {}), createdDirs: [] };
  if (source) {
    if (source.ino === target.ino && source.dev === target.dev) return undefined;
    if (!(await sameContent(from, to))) {
      // The source is a new file by now: it stays. The old file must not be left aside without an owner
      return aside ? { action: "copy", ...record } : undefined;
    }
    if (action !== "copy") await fs.rm(from, { force: true });
  }
  return { action, ...record };
}

/**
 * The archive is still there, so half a file is worth nothing: it goes. The name is only ever given to a complete one.
 * With the archive gone, a partial file of full length is the last copy: it gets its name.
 */
async function recoverUnpack({ from, to, size, part, backup, along }: OperationStep): Promise<OperationRecord | undefined> {
  const [half, target] = [await lstatOrUndefined(part), await lstatOrUndefined(to)];
  const linked = half !== undefined && half.ino === target?.ino && half.dev === target.dev;
  if (half?.isFile() && half.size === size && !linked && !(await exists(onDisk(from)))) {
    const free = target ? await freeName(to) : to;
    await fs.rename(part, free);
    const moved = !target && backup !== undefined && (await exists(backup));
    return {
      action: "unpack",
      from,
      to: free,
      size,
      inode: half.ino,
      mtime: half.mtimeMs,
      ...(moved ? { backup, along } : {}),
      createdDirs: [],
    };
  }
  await fs.rm(part, { force: true });
  const aside = backup !== undefined && (await exists(backup));
  if (!target) {
    if (aside) {
      await fs.rename(backup, to);
      await bringBack(along);
    }
    return undefined;
  }
  if (backup && !aside) {
    await bringBack(along);
    return undefined;
  }
  // Stopped between the two names of the finished file, or right after; else somebody else's file took the name
  const ours = half ? linked : target.isFile() && target.size === size;
  return ours ? { action: "unpack", from, to, size, inode: target.ino, mtime: target.mtimeMs, backup, along, createdDirs: [] } : undefined;
}

async function sameContent(a: string, b: string): Promise<boolean> {
  const [one, two] = [await fs.open(a, "r"), await fs.open(b, "r").catch(() => undefined)];
  try {
    if (!two) return false;
    const [x, y] = [Buffer.alloc(COPY_CHUNK), Buffer.alloc(COPY_CHUNK)];
    for (let at = 0; ; ) {
      const [{ bytesRead }, other] = await Promise.all([fill(one, x, at), fill(two, y, at)]);
      if (bytesRead !== other.bytesRead || !x.subarray(0, bytesRead).equals(y.subarray(0, bytesRead))) return false;
      if (!bytesRead) return true;
      at += bytesRead;
    }
  } finally {
    await one.close();
    await two?.close();
  }
}

/** A read may bring less than asked for, before the end too. */
async function fill(file: fs.FileHandle, into: Buffer, at: number): Promise<{ bytesRead: number }> {
  let bytesRead = 0;
  while (bytesRead < into.length) {
    const got = (await file.read(into, bytesRead, into.length - bytesRead, at + bytesRead)).bytesRead;
    if (!got) break;
    bytesRead += got;
  }
  return { bytesRead };
}

/** The written bytes on the disk, before a move deletes the source. Not every file system can. */
export async function flushed(file: string): Promise<void> {
  const handle = await fs.open(file, "r+").catch(() => undefined);
  try {
    await handle?.sync().catch(() => {});
  } finally {
    await handle?.close();
  }
}

/** `size`: of the old file. */
export type RemovedTracks = { audio: number; subtitles: number; size?: number };

/** What `replaceFile` is about to do, noted before it does it (`recoverReplace`). */
export type ReplaceStep = { file: string; part: string; backup: string; size: number; retimed?: Retimed; to?: string };
/** What makes the new version a subtitle with other times. */
export type Retimed = Pick<OperationRecord, "digest" | "shift">;

/**
 * Size and time too: inode numbers above 2^53 are rounded, and two files could seem to be one.
 */
const sameFile = (a: Stats | undefined, b: Stats | undefined) =>
  Boolean(a && b && a.ino === b.ino && a.dev === b.dev && a.size === b.size && a.mtimeMs === b.mtimeMs);

/** The name the replaced version of a file gets. */
export const backupNameOf = (file: string, now: number) => `${file}${BACKUP_MARK}${now}`;

/**
 * Puts a new version of a file, written next to it, in its place. The old one stays as a backup, so undo brings it
 * back. With hard links the name is never empty; without them it is for the moment between two renames.
 * `to`: the new version has another name (another container); nothing that has that name is ever replaced.
 */
export async function replaceFile(
  file: string,
  part: string,
  {
    now = Date.now,
    onStep,
    expected,
    retimed,
    changedMessage = msg("tracks_refused_changed"),
    to = file,
  }: {
    now?: () => number;
    onStep?: (step: ReplaceStep) => void;
    expected?: Stats;
    retimed?: Retimed;
    changedMessage?: string;
    to?: string;
  } = {},
): Promise<OperationRecord> {
  const backup = backupNameOf(file, now());
  if (await exists(backup)) throw new FileOpError(msg("fileops_error_targetExistsAt", { path: backup }));
  const renamed = to !== file;
  if (renamed && (await lstatOrUndefined(to))) throw new FileOpError(msg("fileops_error_targetExistsAt", { path: to }));
  // The version the new one was made from: writing that to the disk took a while
  const was = expected ?? (await fs.lstat(file));
  const asExpected = async (at: string) => sameFile(await lstatOrUndefined(at), was);
  const changed = () => new FileOpError(changedMessage);
  const { size } = await fs.stat(part);
  // New times are made on this very file: the history says which, so that no other of the name is ever taken for it
  if (retimed?.shift) {
    const before = { size: was.size, inode: was.ino, mtime: Math.floor(was.mtimeMs), digest: digestOf(await fs.readFile(file)) };
    retimed = { ...retimed, shift: { ...retimed.shift, before } };
  }
  onStep?.({ file, part, backup, size, ...(retimed ? { retimed } : {}), ...(renamed ? { to } : {}) });
  // No hard links (exFAT, some SMB and FUSE mounts): aside first
  const linked = await fs.link(file, backup).then(
    () => true,
    () => fs.rename(file, backup).then(() => false),
  );
  try {
    if (!(await asExpected(backup))) throw changed();
    if (linked) {
      if (!(await asExpected(file))) throw changed();
    } else if (await lstatOrUndefined(file)) {
      // rename() would replace it, and there is no other way here
      throw new FileOpError(msg("tracks_error_nameTaken", { path: backup }));
    }
    if (!renamed) await fs.rename(part, file);
    else {
      const made = await fs.lstat(part);
      try {
        await publish(part, to);
        // The old version lives on as the backup: its own name goes
        if (linked) await fs.rm(file);
      } catch (e) {
        // A call can do its work and still fail: what got the name is taken back, as long as the old file is there
        if (sameFile(await lstatOrUndefined(to), made) && ((await exists(file)) || (await exists(backup)))) {
          await fs.rm(to, { force: true });
        }
        throw e;
      }
    }
  } catch (e) {
    const [there, aside] = [await lstatOrUndefined(file), await lstatOrUndefined(backup)];
    if (sameFile(there, aside)) await fs.rm(backup, { force: true });
    else if (!there) await fs.rename(backup, file);
    throw e;
  }
  await syncDir(path.dirname(file));
  const after = await fs.lstat(to);
  const action = retimed ? "retime" : "tracks";
  return { action, ...retimed, from: file, to, size, inode: after.ino, mtime: after.mtimeMs, backup, createdDirs: [] };
}

/** The new names on the disk; not every file system can. */
async function syncDir(dir: string): Promise<void> {
  const handle = await fs.open(dir, "r").catch(() => undefined);
  try {
    await handle?.sync().catch(() => {});
  } finally {
    await handle?.close();
  }
}

/**
 * After a crash in the middle of a new version (`backup` and `size` once it was about to take the old one's place):
 * the old file is back where it was, or the new one is complete and the history misses it (`record`). `done` false:
 * nothing of it can be found, perhaps the drive is not there; ask again.
 */
export async function recoverReplace({
  file,
  part,
  backup,
  size,
  retimed,
  to,
}: Omit<ReplaceStep, "backup" | "size"> & Partial<ReplaceStep>): Promise<{ done: boolean; record?: OperationRecord }> {
  if (to && to !== file) return recoverRenamed({ file, part, backup, size, to });
  const [there, half] = [await lstatOrUndefined(file), await lstatOrUndefined(part)];
  const aside = backup ? await lstatOrUndefined(backup) : undefined;
  if (!there) {
    if (aside) await fs.rename(backup!, file);
    else if (!half) return { done: false };
    else if (size !== undefined) {
      // Neither the old file nor a backup: the finished new one is the last copy, and takes the name
      if (half.size !== size) return { done: false };
      await fs.rename(part, file);
      return { done: true };
    }
    await fs.rm(part, { force: true });
    return { done: true };
  }
  await fs.rm(part, { force: true });
  if (!aside) return { done: true };
  if (sameFile(there, aside)) {
    await fs.rm(backup!, { force: true });
    return { done: true };
  }
  // Another file of that name by now: the backup stays where it is
  if (half || there.size !== size) return { done: true };
  // A text rewritten by hand meanwhile can have the same size
  if (retimed?.digest && !(await isUnchanged(file, retimed.digest))) return { done: true };
  const record: OperationRecord = {
    action: retimed ? "retime" : "tracks",
    ...retimed,
    from: file,
    to: file,
    size: there.size,
    inode: there.ino,
    mtime: there.mtimeMs,
    backup,
    createdDirs: [],
  };
  return { done: true, record };
}

/** `recoverReplace` for a new version with another name: the old name goes only once the new one is complete. */
async function recoverRenamed({
  file,
  part,
  backup,
  size,
  to,
}: {
  file: string;
  part: string;
  backup?: string;
  size?: number;
  to: string;
}): Promise<{ done: boolean; record?: OperationRecord }> {
  const [old, half, made] = [await lstatOrUndefined(file), await lstatOrUndefined(part), await lstatOrUndefined(to)];
  const aside = backup ? await lstatOrUndefined(backup) : undefined;
  // Ours: the size that was noted, and no other file than the partial one where that is still there
  const complete = made && made.size === size && (!half || sameFile(made, half));
  if (complete && aside && (!old || sameFile(old, aside))) {
    await fs.rm(part, { force: true });
    if (old) await fs.rm(file, { force: true });
    const record: OperationRecord = {
      action: "tracks",
      from: file,
      to,
      size: made.size,
      inode: made.ino,
      mtime: made.mtimeMs,
      backup,
      createdDirs: [],
    };
    return { done: true, record };
  }
  if (!old) {
    if (!aside) return { done: false };
    await fs.rename(backup!, file);
  } else if (sameFile(old, aside)) await fs.rm(backup!, { force: true });
  await fs.rm(part, { force: true });
  return { done: true };
}

/** Gives a finished copy its name without ever replacing a file that appeared meanwhile. */
async function publish(part: string, to: string): Promise<void> {
  const taken = () => new FileOpError(msg("fileops_error_targetExistsAt", { path: to }));
  try {
    // link() refuses an existing name in one step; rename() would replace it.
    await fs.link(part, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw taken();
    // No hardlinks here (exFAT, some SMB and FUSE mounts)
    if (await exists(to)) throw taken();
    await fs.rename(part, to);
    return;
  }
  await fs.rm(part, { force: true });
}

/** What the new name holds, known before it is given: right after that the drive may be gone. */
type Placed = { ino: number; mtimeMs: number };

/**
 * Copies without ever replacing, then checks the size. The copy gets its name only when it is complete:
 * neither a crash nor a scan of the media server meets half a file. Streams instead of `copyFile` so the
 * progress of a large file is known and a copy can be stopped; a stopped or failed copy leaves nothing
 * behind, unless the source is gone and the copy is the last one.
 * `part`: the partial name; `executeOperation` derives it from the planned target, which is all a start
 * after a crash knows (`suffix` picks another final name).
 */
async function copyVerified(from: string, to: string, { onBytes, abort, part = partialOf(to) }: CopyOptions = {}): Promise<Placed> {
  const before = await fs.stat(from);
  if (await exists(to)) throw new FileOpError(msg("fileops_error_targetExistsAt", { path: to }));
  const total = before.size;
  await fs.rm(part, { force: true });
  let done = 0;
  const count = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      done += chunk.length;
      onBytes?.(done, total);
      callback(null, chunk);
    },
  });
  let complete = false;
  try {
    await pipeline(createReadStream(from, { highWaterMark: COPY_CHUNK }), count, createWriteStream(part, { flags: "wx" }), {
      signal: abort,
    });
    // A source that vanished meanwhile (a download client cleans up) was read to its end: the copy stays.
    const gone = (e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return before;
      throw e;
    };
    const [a, b] = await Promise.all([fs.stat(from).catch(gone), fs.stat(part)]);
    if ((a === before ? done : a.size) !== b.size) throw new FileOpError(msg("fileops_error_incompleteCopy", { path: to }));
    complete = true;
    await fs.utimes(part, a.atime, a.mtime).catch(ignoreRefusedTimes);
    await flushed(part);
    const placed = await fs.lstat(part);
    await publish(part, to);
    return placed;
  } catch (e) {
    if (complete && !(await exists(from))) {
      // The last copy, and its name is taken: a free name next to it, where the user can find it.
      const kept = await freeName(to);
      await publish(part, kept);
      throw new FileOpError(msg("fileops_error_keptAs", { path: to, kept }));
    }
    await fs.rm(part, { force: true });
    throw e;
  }
}

/** Unpacks under the partial name; the final one is only given to a complete file. */
async function unpackVerified(source: UnpackSource, to: string, { onBytes, abort, part = partialOf(to) }: CopyOptions): Promise<Placed> {
  if (await exists(to)) throw new FileOpError(msg("fileops_error_targetExistsAt", { path: to }));
  await fs.rm(part, { force: true });
  try {
    await source.write(part, { onBytes, abort });
    if ((await fs.stat(part)).size !== source.size) throw new FileOpError(msg("fileops_error_incompleteCopy", { path: to }));
    await flushed(part);
    const placed = await fs.lstat(part);
    await publish(part, to);
    return placed;
  } catch (e) {
    await fs.rm(part, { force: true });
    throw e;
  }
}

/** A NAS (ZFS ACLs, NFS with squashed users, SMB) may refuse to set times; the copy itself is complete. */
const TIMES_REFUSED = new Set(["EPERM", "EACCES", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);
function ignoreRefusedTimes(e: NodeJS.ErrnoException): void {
  if (!TIMES_REFUSED.has(e.code ?? "")) throw e;
}

/** rename() when possible; across file systems copy + verify + delete. */
async function moveFile(from: string, to: string, options: CopyOptions = {}): Promise<Placed> {
  let placed: Placed;
  try {
    placed = await fs.lstat(from);
    if (await exists(to)) throw new FileOpError(msg("fileops_error_targetExistsAt", { path: to }));
    await fs.rename(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    placed = await copyVerified(from, to, options);
    try {
      await fs.rm(from, { force: true });
    } catch (e) {
      // The source stays (read-only folder): the move failed, so its copy goes and a backup can come back.
      if (await exists(from)) await fs.rm(to, { force: true });
      throw e;
    }
    return placed;
  }
  try {
    const { size } = await fs.stat(to);
    options.onBytes?.(size, size);
  } catch {
    // The file is moved: a failing report must not make the caller undo it.
  }
  return placed;
}

async function perform(action: Action, from: string, to: string, options: CopyOptions): Promise<Placed | undefined> {
  if (options.unpack && action !== "test") return unpackVerified(options.unpack, to, options);
  switch (action) {
    case "move":
    case "rename":
      return moveFile(from, to, options);
    case "copy":
      return copyVerified(from, to, options);
    case "test":
      return undefined;
  }
}

/** Executes one planned operation with the conflict policy. Never deletes an existing file. */
export async function executeOperation(op: PlannedOperation, options: ExecuteOptions = {}): Promise<OperationResult> {
  const policy = options.conflict ?? "skip";
  // The path in an archive is none on the disk
  const from = options.unpack ? op.from : path.resolve(op.from);
  let to = path.resolve(op.to);
  try {
    const { unpack } = options;
    const source = unpack ? { size: unpack.size, ino: undefined, dev: undefined, isFile: () => true } : await fs.stat(from);
    const action = unpack ? "unpack" : op.action;
    if (!source.isFile()) return { status: "failed", error: msg("fileops_error_notAFile", { path: from }) };
    if (from === to) return { status: "skipped", reason: msg("fileops_skip_nameUnchanged"), to };

    const existing = await lstatOrUndefined(to);
    if (op.action === "test") return { status: "tested", to, conflict: existing !== undefined };
    // Stopped before this file began: nothing is moved aside or written.
    options.abort?.throwIfAborted();

    let backup: string | undefined;
    let note: string | undefined;
    const old = options.replaces && path.resolve(options.replaces.file);
    if (old) {
      const found = await lstatOrUndefined(old);
      const { size, mtime, inode } = options.replaces!;
      if (!found?.isFile() || found.size !== size || found.ino !== inode || Math.floor(found.mtimeMs) !== mtime) {
        return { status: "failed", error: msg("fileops_error_replacedChanged", { path: old }) };
      }
      // The new name belongs to a third file, which nobody compared
      if (old !== to) {
        if (existing) return { status: "skipped", reason: TARGET_EXISTS, to };
        backup = `${old}${BACKUP_MARK}${(options.now ?? Date.now)()}`;
      }
    }
    if (existing) {
      // Same file under another name (a hardlink, a case-only rename on macOS).
      if (existing.ino === source.ino && existing.dev === source.dev && op.action !== "rename") {
        return { status: "skipped", reason: msg("fileops_skip_sameFile"), to };
      }
      if (policy === "skip") return { status: "skipped", reason: TARGET_EXISTS, to };
      if (policy === "suffix") to = await freeName(to);
      else {
        if (policy === "keep-better") {
          const [mine, theirs] = await Promise.all([options.quality?.(from, "incoming"), options.quality?.(to, "existing")]);
          const theirSize = existing.isSymbolicLink() ? ((await fs.stat(to).catch(() => undefined))?.size ?? 0) : existing.size;
          const { result, reason } = compareQuality({ ...mine, size: source.size }, { ...theirs, size: theirSize });
          if (result <= 0) {
            const why = reason ? ` (${reason})` : "";
            return {
              status: "skipped",
              reason: result < 0 ? `${msg("fileops_conflict_existingBetter")}${why}` : msg("fileops_conflict_sameQuality"),
              to,
            };
          }
          note = `${msg("fileops_conflict_replacedWorse")} (${reason})`;
        }
        backup = `${to}${BACKUP_MARK}${(options.now ?? Date.now)()}`;
      }
    }

    const part = partialOf(path.resolve(op.to));
    const home = backup && originalOf(backup);
    const mark = backup?.slice(home!.length);
    let along = mark ? ((await options.along?.(home!).catch(() => [])) ?? []).map((f) => f + mark) : [];
    options.onStep?.({ action, from, to, size: source.size, part, ...(backup ? { backup, along } : {}) });
    if (backup) await fs.rename(home!, backup);
    along = await setAside(along);
    const createdDirs = await ensureDir(path.dirname(to));
    let placed: Placed | undefined;
    try {
      placed = await perform(op.action, from, to, { onBytes: options.onBytes, abort: options.abort, unpack, part });
    } catch (e) {
      // Never over a file that appeared meanwhile: then the backup stays next to it.
      if (backup && !(await exists(home!))) await fs.rename(backup, home!).catch(() => {});
      await bringBack(along);
      await removeEmptyDirs(createdDirs);
      throw e;
    }
    // It is done: a drive that goes away now must not turn it into a failure that the history does not know
    const after = await fs.lstat(to).catch(async (e) => {
      // A copy that somebody deleted at once is none; its source is still there to be copied again
      const deleted = action === "copy" && !backup && (await exists(path.dirname(to)));
      if (placed && !deleted) return placed;
      throw e;
    });
    return {
      status: "done",
      record: {
        action,
        from,
        to,
        size: source.size,
        inode: after.ino,
        mtime: after.mtimeMs,
        backup,
        ...(along.length ? { along } : {}),
        createdDirs,
      },
      ...(note ? { note } : {}),
    };
  } catch (e) {
    return { status: "failed", error: (e as Error).message };
  }
}

/** What `saveDownload` is about to write, for `recoverDownload`. */
export type DownloadStep = { from: string; to: string; digest: string; shift?: OperationRecord["shift"] };

const digestOf = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

/**
 * Writes a file that was downloaded for the library: whole or not at all, never over an existing one, and only into a
 * folder that is there. `from` says where it came from; it is no path.
 */
export async function saveDownload(
  from: string,
  target: string,
  data: Uint8Array,
  onStep?: (step: DownloadStep) => void,
): Promise<OperationResult> {
  const to = path.resolve(target);
  const part = partialOf(to);
  const digest = digestOf(data);
  try {
    if (await exists(to)) return { status: "skipped", reason: TARGET_EXISTS, to };
    onStep?.({ from, to, digest });
    await fs.rm(part, { force: true });
    try {
      await fs.writeFile(part, data, { flag: "wx", flush: true });
      await publish(part, to);
    } catch (e) {
      await fs.rm(part, { force: true });
      throw e;
    }
    const { ino, mtimeMs } = await fs.lstat(to);
    return {
      status: "done",
      record: { action: "download", from, to, size: data.byteLength, inode: ino, mtime: mtimeMs, createdDirs: [], digest },
    };
  } catch (e) {
    return { status: "failed", error: (e as Error).message };
  }
}

/** A file as `writeNfo` recorded it, or the reason why nothing was written. */
export type NfoResult = { status: "done"; record: OperationRecord } | { status: "failed"; error: string };

/** A full disk and a read-only folder, said so that they are understood. */
function nfoError(e: unknown, file: string): string {
  const text = e instanceof Error ? `${(e as NodeJS.ErrnoException).code ?? ""} ${e.message}` : String(e);
  if (/ENOSPC|EDQUOT/.test(text)) return msg("nfo_error_full");
  if (/EACCES|EPERM|EROFS/.test(text)) return msg("nfo_error_readOnly", { path: path.dirname(file) });
  return (e as Error).message;
}

/**
 * Writes an info file: whole or not at all. Without `over` only where nothing is (a symbolic link is something). With
 * `over`, the digest of our own file that is there, that one is replaced and kept as a backup; another content by now,
 * or a link, and nothing happens. `onStep`: right before the first change, with the name of the backup.
 */
export async function writeNfo(file: string, content: string, over?: string, onStep?: (backup?: string) => void): Promise<NfoResult> {
  const data = Buffer.from(content, "utf8");
  const to = path.resolve(file);
  if (over === undefined) {
    const result = await saveDownload(to, to, data, () => onStep?.());
    if (result.status === "done") return { status: "done", record: { ...result.record, action: "nfo" } };
    const why = result.status === "failed" ? result.error : result.status === "skipped" ? result.reason : "";
    return { status: "failed", error: nfoError(new Error(why), to) };
  }
  const part = partialOf(to);
  try {
    const before = await fs.lstat(to);
    if (!(await isOwn(to, over))) throw new FileOpError(msg("nfo_error_changed"));
    const backup = await freeBackup(to);
    // Noted before anything of it is on the disk, the partial file included
    onStep?.(backup);
    // The new one is complete next to it before the old one is touched: a full disk changes nothing
    await fs.rm(part, { force: true });
    await fs.writeFile(part, data, { flag: "wx", flush: true });
    // Not every file system takes them
    await fs.chmod(part, before.mode & 0o7777).catch(() => {});
    await fs.chown(part, before.uid, before.gid).catch(() => {});
    // Aside first and compared there: what is saved under the name from now on is another file, which stays
    await fs.rename(to, backup);
    try {
      if (!(await isOwn(backup, over))) throw new FileOpError(msg("nfo_error_changed"));
      await publish(part, to);
    } catch (e) {
      if (!(await exists(to))) await fs.rename(backup, to);
      throw e;
    }
    // A program that held the old one open has written into the backup meanwhile: that goes back to its name
    if (!(await isOwn(backup, over))) {
      await fs.rename(backup, to);
      throw new FileOpError(msg("nfo_error_changed"));
    }
    const { size, ino, mtimeMs } = await fs.lstat(to);
    const record: OperationRecord = {
      action: "nfo-renew",
      from: to,
      to,
      size,
      inode: ino,
      mtime: mtimeMs,
      backup,
      createdDirs: [],
      digest: digestOf(data),
    };
    return { status: "done", record };
  } catch (e) {
    await fs.rm(part, { force: true }).catch(() => {});
    return { status: "failed", error: nfoError(e, to) };
  }
}

/** A real file with this content. */
const isOwn = async (file: string, digest: string) => Boolean((await lstatOrUndefined(file))?.isFile()) && isUnchanged(file, digest);

/** A backup name nobody has yet. */
async function freeBackup(file: string): Promise<string> {
  let at = Date.now();
  while (await exists(backupNameOf(file, at))) at++;
  return backupNameOf(file, at);
}

const isContent = async (file: string, digest?: string) => digestOf(await fs.readFile(file)) === digest;

/** Whether a downloaded file still is as it was written. */
export const isUnchanged = (file: string, digest: string): Promise<boolean> => isContent(file, digest).catch(() => false);

/** After a crash inside `saveDownload`: the record the history misses, if the file got its name. */
export async function recoverDownload({ from, to, digest, shift }: DownloadStep): Promise<OperationRecord | undefined> {
  await fs.rm(partialOf(to), { force: true });
  const st = await lstatOrUndefined(to);
  if (!st?.isFile() || !(await isUnchanged(to, digest))) return undefined;
  return {
    action: "download",
    from,
    to,
    size: st.size,
    inode: st.ino,
    mtime: st.mtimeMs,
    createdDirs: [],
    digest,
    ...(shift ? { shift } : {}),
  };
}

/** Moves files to their names in the backup. One that cannot go stays: it must not stop the others. */
async function setAside(names: string[]): Promise<string[]> {
  const gone: string[] = [];
  for (const name of names)
    await fs.rename(replacedName(name), name).then(
      () => gone.push(name),
      () => {},
    );
  return gone;
}

/**
 * Undoes `setAside`, never over a file that is there by now. What finds its place taken goes: it can be made again
 * (see `along`), and nobody would find it under its name in the backup.
 */
async function bringBack(names: string[] = []): Promise<void> {
  for (const name of names)
    await ((await exists(replacedName(name))) ? fs.rm(name, { force: true }) : fs.rename(name, replacedName(name))).catch(() => {});
}

const replacedName = (backup: string) => backup.slice(0, backup.lastIndexOf(BACKUP_MARK));

export type UndoResult = { status: "undone" } | { status: "failed"; reason: string };

/**
 * Reverts one operation, but only if the target is still the file we created. An unpacked file is deleted if the
 * archive still gives the very same file (`compare` throws if not, and so does the check it returns once the archive
 * is not the one it read); without that it is the last copy and stays.
 * `whenBack`: the file is back, and what else went aside with a replaced one is not yet.
 */
export async function undoOperation(
  record: OperationRecord,
  compare?: (packed: string, copy: string) => Promise<() => Promise<void>>,
  whenBack?: () => Promise<void>,
): Promise<UndoResult> {
  try {
    if (record.action === "test") return { status: "undone" };
    const current = await lstatOrUndefined(record.to);
    if (isNfoWrite(record.action)) return await undoNfo(record, current);
    // Nothing is lost: it can be downloaded again
    if (!current && (record.action === "download" || record.action === "cover") && (await exists(path.dirname(record.to))))
      return { status: "undone" };
    if (!current) return { status: "failed", reason: msg("fileops_undo_targetMissing", { path: record.to }) };
    // A replaced file of another name goes back there: nothing may have taken it meanwhile
    const home = record.backup && originalOf(record.backup);
    if (home && home !== record.to && (await exists(record.backup!)) && (await exists(home)))
      return { status: "failed", reason: msg("fileops_undo_sourceExists", { path: home }) };

    if (record.action === "symlink") {
      if (!current.isSymbolicLink() || (await fs.readlink(record.to)) !== path.resolve(record.from)) {
        return { status: "failed", reason: msg("fileops_undo_symlinkChanged") };
      }
      await fs.unlink(record.to);
    } else {
      // Noted before it was written, and stopped right after: its number is not known (0), its content below tells
      const noted = record.action === "download" && record.inode === 0;
      if (current.size !== record.size || (current.ino !== record.inode && !noted)) {
        return {
          status: "failed",
          reason: msg("fileops_undo_targetChanged"),
        };
      }
      if (record.action === "download" || record.action === "cover") {
        if (!(await isContent(record.to, record.digest))) {
          return { status: "failed", reason: msg("fileops_undo_targetChanged") };
        }
        await fs.unlink(record.to);
      } else if (record.action === "move" || record.action === "rename" || record.action === "delete") {
        if (await exists(record.from)) return { status: "failed", reason: msg("fileops_undo_sourceExists", { path: record.from }) };
        await ensureDir(path.dirname(record.from));
        await moveFile(record.to, record.from);
      } else if (record.action === "retime") {
        if (!record.backup || !(await exists(record.backup))) return { status: "failed", reason: msg("fileops_undo_noBackup") };
        if (!(await isContent(record.to, record.digest))) return { status: "failed", reason: msg("fileops_undo_targetChanged") };
        await fs.rename(record.backup, record.to);
      } else if (isNewVersion(record.action)) {
        // Stopped between giving the old file its name back and removing the new one: only the second is left to do
        const halfBack =
          home !== record.to &&
          Boolean(record.backup) &&
          !(await exists(record.backup!)) &&
          (await lstatOrUndefined(home!))?.size === record.removed?.size;
        // Without the old version there is nothing to go back to: the new one must not be deleted
        if (!halfBack && (!record.backup || !(await exists(record.backup))))
          return { status: "failed", reason: msg("fileops_undo_noBackup") };
        // Changed without changing its size (mkvpropedit): the backup does not have that
        if (record.mtime !== undefined && Math.floor(current.mtimeMs) !== Math.floor(record.mtime))
          return { status: "failed", reason: msg("fileops_undo_targetChanged") };
        if (home === record.to) {
          // In one step: the name is never empty
          await fs.rename(record.backup!, record.to);
        } else {
          // Another container: the old file gets its name back before the new one goes
          if (!halfBack) await fs.rename(record.backup!, home!);
          await fs.unlink(record.to);
        }
      } else if (record.action === "unpack") {
        const gone = (e: unknown) => ({
          status: "failed" as const,
          reason: msg("fileops_undo_archiveGone", { why: (e as Error).message }),
        });
        let unchanged: () => Promise<void>;
        try {
          if (!compare) throw new Error(record.from);
          unchanged = await compare(record.from, record.to);
        } catch (e) {
          return gone(e);
        }
        // That can take minutes
        const now = await lstatOrUndefined(record.to);
        if (now?.ino !== current.ino || now.size !== current.size || now.mtimeMs !== current.mtimeMs)
          return { status: "failed", reason: msg("fileops_undo_targetChanged") };
        try {
          await unchanged();
        } catch (e) {
          return gone(e);
        }
        await fs.unlink(record.to);
      } else {
        // copy and hardlink: drop the target, unless the source is gone and this is the last copy.
        if (!(await exists(record.from))) {
          return {
            status: "failed",
            reason: msg("fileops_undo_lastCopy"),
          };
        }
        await fs.unlink(record.to);
      }
    }
    // A backup deleted by hand is gone either way; the file itself is back.
    if (record.backup && (await exists(record.backup))) await fs.rename(record.backup, home!);
    await whenBack?.();
    await bringBack(record.along);
    await removeEmptyDirs([...record.createdDirs].reverse());
    return { status: "undone" };
  } catch (e) {
    return { status: "failed", reason: (e as Error).message };
  }
}

/**
 * An info file goes, or gets its former content back, only while it is as it was written. Its content is what tells: it
 * may have been moved to another drive and back since. It is moved aside and compared there, so that nothing saved in
 * the last moment is deleted with it. One that is gone already needs nothing but that content.
 */
async function undoNfo({ action, to, digest = "", backup }: OperationRecord, current: Stats | undefined): Promise<UndoResult> {
  const failed = (reason: string): UndoResult => ({ status: "failed", reason });
  const former = action === "nfo-renew";
  if (!current && !(await exists(path.dirname(to)))) return failed(msg("fileops_undo_targetMissing", { path: to }));
  if (current && !(await isOwn(to, digest))) return failed(msg("fileops_undo_targetChanged"));
  if (former && !(backup && (await exists(backup)))) return failed(msg("fileops_undo_noBackup"));
  const aside = current ? await freeBackup(to) : undefined;
  if (aside) {
    await fs.rename(to, aside);
    if (!(await isOwn(aside, digest))) {
      if (!(await exists(to))) await fs.rename(aside, to);
      return failed(msg("fileops_undo_targetChanged"));
    }
  }
  if (former) {
    try {
      await publish(backup!, to);
    } catch (e) {
      // It stays under its name, not under one nobody knows
      if (aside && !(await exists(to))) await fs.rename(aside, to);
      throw e;
    }
    // As of now: a media server reads only what is newer than what it has
    await fs.utimes(to, new Date(), new Date()).catch(ignoreRefusedTimes);
  }
  if (aside) await fs.rm(aside, { force: true });
  return { status: "undone" };
}

/** Removes the given folders if empty, innermost first as passed. */
async function removeEmptyDirs(dirs: string[]): Promise<void> {
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) {
    try {
      await fs.rmdir(d);
    } catch {
      // not empty or already gone
    }
  }
}

/** Files left behind by downloaders. Deliberately narrow: a user's own notes are never junk. */
export const DEFAULT_JUNK = [/^thumbs\.db$/i, /^\.ds_store$/i, /^desktop\.ini$/i, /\.(url|nzb|sfv|par2)$/i, /^rarbg.*\.(txt|exe)$/i];

/**
 * Walks up from `start` to `root` (exclusive) and removes folders that are empty
 * or only hold junk. Returns the removed folders.
 */
export async function cleanupEmptyDirs(start: string, root: string, junk: RegExp[] = DEFAULT_JUNK): Promise<string[]> {
  const removed: string[] = [];
  const stop = path.resolve(root);
  let dir = path.resolve(start);
  while (dir !== stop && dir.startsWith(stop + path.sep)) {
    let entries: string[];
    try {
      entries = await fs.readdir(dir);
    } catch {
      break;
    }
    const keep = [];
    for (const name of entries) {
      const st = await fs.lstat(path.join(dir, name));
      if (st.isDirectory() || !junk.some((j) => j.test(name))) keep.push(name);
    }
    if (keep.length) break;
    await fs.rm(dir, { recursive: true });
    removed.push(dir);
    dir = path.dirname(dir);
  }
  return removed;
}
