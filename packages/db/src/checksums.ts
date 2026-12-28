import { statSync } from "node:fs";
import { originalOf } from "@namarr/core/fileops";
import { and, between, eq, gt, inArray, isNotNull, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import type * as schema from "./schema.ts";
import { fileChecksums, libraryFiles, type operations } from "./schema.ts";

type AnyDb = BunSQLiteDatabase<typeof schema>;

export type ChecksumRow = typeof fileChecksums.$inferSelect;

export const getChecksum = (db: AnyDb, path: string): ChecksumRow | undefined =>
  db.select().from(fileChecksums).where(eq(fileChecksums.path, path)).get();

export function saveChecksum(db: AnyDb, path: string, values: Partial<Omit<ChecksumRow, "path">>): void {
  db.insert(fileChecksums)
    .values({ path, ...values })
    .onConflictDoUpdate({ target: fileChecksums.path, set: { path, ...values } })
    .run();
}

export const deleteChecksum = (db: AnyDb, path: string): void => void db.delete(fileChecksums).where(eq(fileChecksums.path, path)).run();

/** By path, only for the paths that have one. A title has at most some thousand files. */
export function checksumsOf(db: AnyDb, paths: string[]): Map<string, ChecksumRow> {
  const out = new Map<string, ChecksumRow>();
  for (let i = 0; i < paths.length; i += 500) {
    const rows = db
      .select()
      .from(fileChecksums)
      .where(inArray(fileChecksums.path, paths.slice(i, i + 500)))
      .all();
    for (const r of rows) out.set(r.path, r);
  }
  return out;
}

/** The files that are broken for sure; a shaky read is not. */
export const brokenFiles = (db: AnyDb): Set<string> =>
  new Set(
    db
      .select({ path: fileChecksums.path })
      .from(fileChecksums)
      .where(inArray(fileChecksums.state, ["damaged", "unreadable"]))
      .all()
      .map((r) => r.path),
  );

/** Under none of these folders. A range, not LIKE: `%`, `_` and the case of a name count. */
const outside = (folders: string[]) =>
  folders.map((f) => {
    const prefix = f.endsWith("/") ? f : `${f}/`;
    return sql`NOT (${libraryFiles.path} >= ${prefix} AND ${libraryFiles.path} < ${`${prefix.slice(0, -1)}0`})`;
  });

/** When it was last tried; a time in the future comes from a clock that was wrong, and counts as never. */
const tried = (now: Date) =>
  sql`CASE WHEN coalesce(${fileChecksums.triedAt}, ${fileChecksums.readAt}, 0) > ${now.getTime()} THEN 0
    ELSE coalesce(${fileChecksums.triedAt}, ${fileChecksums.readAt}, 0) END`;

type Night = { since: Date; now: Date; skip?: string[] };

/** Broken files of the library that this night did not try yet: they are looked at first once something changed. */
export const brokenDue = (db: AnyDb, { since, now, skip = [] }: Night): ChecksumRow[] =>
  db
    .select({ row: fileChecksums })
    .from(fileChecksums)
    .innerJoin(libraryFiles, eq(fileChecksums.path, libraryFiles.path))
    .where(and(inArray(fileChecksums.state, ["damaged", "unreadable"]), sql`${tried(now)} < ${since.getTime()}`, ...outside(skip)))
    .all()
    .map((r) => r.row);

/**
 * The next files of a night, none that was tried since `since`: the longest not tried first (never tried before all).
 * `offset` passes files that are not there, which are not marked. `begun` asks instead for those read in part, which a
 * night finishes before anything else, until they are done or what was read of them is thrown away.
 */
export function nextDue(
  db: AnyDb,
  { since, now, skip = [], limit = 1, offset = 0, begun = false }: Night & { limit?: number; offset?: number; begun?: boolean },
) {
  const at = tried(now);
  const due = begun ? isNotNull(fileChecksums.partial) : sql`${at} < ${since.getTime()}`;
  return db
    .select({ id: libraryFiles.id, path: libraryFiles.path })
    .from(libraryFiles)
    .leftJoin(fileChecksums, eq(fileChecksums.path, libraryFiles.path))
    .where(and(due, ...outside(skip)))
    .orderBy(at, libraryFiles.id)
    .limit(limit)
    .offset(offset)
    .all();
}

/** A row is known by more than its path: it may be renamed while its finding is being sent. */
const rowid = sql<number>`${fileChecksums}.rowid`;

/** Findings of the nights that no notification has told yet. */
export const untoldChecksums = (db: AnyDb): { id: number; path: string; state: NonNullable<ChecksumRow["state"]> }[] =>
  db
    .select({ id: rowid, path: fileChecksums.path, state: fileChecksums.state })
    .from(fileChecksums)
    .innerJoin(libraryFiles, eq(fileChecksums.path, libraryFiles.path))
    .where(and(eq(fileChecksums.untold, true), isNotNull(fileChecksums.state)))
    .orderBy(libraryFiles.path)
    .all() as { id: number; path: string; state: NonNullable<ChecksumRow["state"]> }[];

export function markTold(db: AnyDb, ids: number[]): void {
  for (let i = 0; i < ids.length; i += 500)
    db.update(fileChecksums)
      .set({ untold: false })
      .where(inArray(rowid, ids.slice(i, i + 500)))
      .run();
}

/**
 * Notes which rows have left the library since the last look, and returns those that have been gone since before
 * `before`. A file that came back starts over.
 */
export function forgottenChecksums(db: AnyDb, now: Date, before: Date): string[] {
  const inLibrary = db.select({ path: libraryFiles.path }).from(libraryFiles);
  db.update(fileChecksums)
    .set({ goneAt: null })
    .where(and(isNotNull(fileChecksums.goneAt), inArray(fileChecksums.path, inLibrary)))
    .run();
  db.update(fileChecksums)
    .set({ goneAt: now })
    // A time in the future comes from a clock that was wrong
    .where(and(or(isNull(fileChecksums.goneAt), gt(fileChecksums.goneAt, now)), notInArray(fileChecksums.path, inLibrary)))
    .run();
  return db
    .select({ path: fileChecksums.path })
    .from(fileChecksums)
    .where(lt(fileChecksums.goneAt, before))
    .all()
    .map((r) => r.path);
}

/** How much of the library was found as it should be since `since`, in bytes and files, and what is broken. */
export function checksumCoverage(db: AnyDb, since: Date, now: Date) {
  const all = db
    .select({ files: sql<number>`count(*)`, bytes: sql<number>`coalesce(sum(${libraryFiles.size}), 0)` })
    .from(libraryFiles)
    .get()!;
  const covered = db
    .select({ files: sql<number>`count(*)`, bytes: sql<number>`coalesce(sum(${libraryFiles.size}), 0)` })
    .from(libraryFiles)
    .innerJoin(fileChecksums, eq(fileChecksums.path, libraryFiles.path))
    .where(and(isNotNull(fileChecksums.value), isNull(fileChecksums.state), between(fileChecksums.checkedAt, since, now)))
    .get()!;
  const found = db
    .select({ state: fileChecksums.state, files: sql<number>`count(*)` })
    .from(fileChecksums)
    .innerJoin(libraryFiles, eq(fileChecksums.path, libraryFiles.path))
    .where(isNotNull(fileChecksums.state))
    .groupBy(fileChecksums.state)
    .all();
  return { ...all, covered, found: Object.fromEntries(found.map((f) => [f.state!, f.files])) };
}

// ---------- the checksum goes with the file ----------

type Followed = Pick<typeof operations.$inferInsert, "action" | "fromPath" | "toPath" | "backupPath">;

const statOf = (file: string) => {
  try {
    return statSync(file);
  } catch {
    return undefined;
  }
};

/**
 * What namarr wrote at a new place was compared with its source: the same content, whose time the file system there may
 * keep less exactly. Undefined while the file is where it was.
 */
function atNewPlace(known: ChecksumRow, file: string) {
  const st = statOf(file);
  if (!st || st.ino === known.inode) return undefined;
  const mtime = Math.floor(st.mtimeMs);
  const close = st.size === known.size && Math.abs(mtime - known.mtime) < 2000;
  return { inode: st.ino, mtime: close ? mtime : known.mtime };
}

/** What was at `to` is not there any more. */
function move(db: AnyDb, from: string, to: string): void {
  if (from === to) return;
  deleteChecksum(db, to);
  const known = getChecksum(db, from);
  if (!known) return;
  const there = atNewPlace(known, to);
  // Another drive: it was never read there
  const unread = there && { readAt: null, triedAt: null, partial: null, ...(known.state ? {} : { checkedAt: null }) };
  db.update(fileChecksums)
    .set({ path: to, goneAt: null, ...there, ...unread })
    .where(eq(fileChecksums.path, from))
    .run();
}

/** After namarr changed files: what is known of each goes to where it is now. */
export function followOperation(db: AnyDb, { action, fromPath, toPath, backupPath }: Followed): void {
  if (action === "test" || action === "download" || action === "hardlink" || action === "symlink") return;
  // Moved aside ("Can go"): the target is the backup
  if (action === "delete") {
    move(db, fromPath, toPath);
    return;
  }
  // The replaced file, or the old version of a rewritten one, goes aside with what is known of it. A wish may
  // replace a file of another name (`.avi` by `.mkv`): the backup says which it was
  if (backupPath) move(db, originalOf(backupPath), backupPath);
  if (action === "move" || action === "rename") {
    move(db, fromPath, toPath);
    return;
  }
  // Written anew: a new checksum is taken. A copy is compared with what the original held, but was never read itself
  deleteChecksum(db, toPath);
  if (action !== "copy") return;
  const source = getChecksum(db, fromPath);
  if (!source?.value) return;
  const { algorithm, value, size, mtime, inode } = source;
  const content = { algorithm, value, size, mtime, inode };
  saveChecksum(db, toPath, { ...content, ...atNewPlace(source, toPath) });
}

export function followUndo(db: AnyDb, { action, fromPath, toPath, backupPath }: Followed): void {
  if (action === "test" || action === "download" || action === "hardlink" || action === "symlink") return;
  if (action === "delete") {
    move(db, toPath, fromPath);
    return;
  }
  if (action === "move" || action === "rename") move(db, toPath, fromPath);
  else deleteChecksum(db, toPath);
  if (backupPath) move(db, backupPath, originalOf(backupPath));
}
