import { statSync } from "node:fs";
import { and, between, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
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

/** So many nights a file that was begun goes before all others; after that it takes its turn like them. */
const FIRST_MS = 7 * 86_400_000;

/**
 * The next files of a night, none that was tried since `since`: one begun not long ago, then the longest not tried
 * (never first). `offset` passes files that are not there, which are not marked.
 */
export function nextDue(db: AnyDb, { since, now, skip = [], limit = 1, offset = 0 }: Night & { limit?: number; offset?: number }) {
  const at = tried(now);
  return db
    .select({ id: libraryFiles.id, path: libraryFiles.path })
    .from(libraryFiles)
    .leftJoin(fileChecksums, eq(fileChecksums.path, libraryFiles.path))
    .where(and(or(isNotNull(fileChecksums.partial), sql`${at} < ${since.getTime()}`), ...outside(skip)))
    .orderBy(
      sql`CASE WHEN abs(${since.getTime()} - json_extract(${fileChecksums.partial}, '$.since')) < ${FIRST_MS} THEN 0 ELSE 1 END`,
      at,
      libraryFiles.id,
    )
    .limit(limit)
    .offset(offset)
    .all();
}

/** Findings of the nights that no notification has told yet. */
export const untoldChecksums = (db: AnyDb): { path: string; state: NonNullable<ChecksumRow["state"]> }[] =>
  db
    .select({ path: fileChecksums.path, state: fileChecksums.state })
    .from(fileChecksums)
    .innerJoin(libraryFiles, eq(fileChecksums.path, libraryFiles.path))
    .where(and(eq(fileChecksums.untold, true), isNotNull(fileChecksums.state)))
    .orderBy(libraryFiles.path)
    .all() as { path: string; state: NonNullable<ChecksumRow["state"]> }[];

export function markTold(db: AnyDb, paths: string[]): void {
  for (let i = 0; i < paths.length; i += 500)
    db.update(fileChecksums)
      .set({ untold: false })
      .where(inArray(fileChecksums.path, paths.slice(i, i + 500)))
      .run();
}

/** Rows of files that are not in the library and were not looked at since `before`. */
export const forgottenChecksums = (db: AnyDb, before: Date): string[] =>
  db
    .select({ path: fileChecksums.path })
    .from(fileChecksums)
    .leftJoin(libraryFiles, eq(fileChecksums.path, libraryFiles.path))
    .where(
      and(
        isNull(libraryFiles.id),
        sql`coalesce(${fileChecksums.triedAt}, ${fileChecksums.readAt}, ${fileChecksums.checkedAt}, ${fileChecksums.firstAt}, 0) < ${before.getTime()}`,
      ),
    )
    .all()
    .map((r) => r.path);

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
    .set({ path: to, ...there, ...unread })
    .where(eq(fileChecksums.path, from))
    .run();
}

/** After namarr changed files: what is known of each goes to where it is now. */
export function followOperation(db: AnyDb, { action, fromPath, toPath, backupPath }: Followed): void {
  if (action === "test" || action === "download" || action === "hardlink" || action === "symlink") return;
  // The replaced file, or the old version of a rewritten one, goes aside with what is known of it
  if (backupPath) move(db, toPath, backupPath);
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
  if (action === "move" || action === "rename") move(db, toPath, fromPath);
  else deleteChecksum(db, toPath);
  if (backupPath) move(db, backupPath, toPath);
}
