import * as fs from "node:fs/promises";
import * as path from "node:path";
import { cleanupEmptyDirs, isInside, mapLimit, resolveInRoots } from "@namarr/core";
import {
  allowedRoots,
  type Db,
  forgetBackup,
  getItem,
  getSettings,
  movedOn,
  type Operation,
  operationsWithBackup,
  wasDeleted,
} from "@namarr/db";

export type Backup = {
  operationId: number;
  /** The file that took its place. */
  file: string;
  /** Where that file is now, after later renames. */
  now: string;
  path: string;
  /** Subtitles namarr had fetched for the replaced file. */
  along: string[];
  size: number;
  at: Date;
  /** False: the replacement is gone, so this may be the last copy. namarr does not delete it. */
  replaced: boolean;
  /** Set aside because the user deleted it: nothing takes its place, and deleting it is what was wanted. */
  deleted: boolean;
};

const DAY = 24 * 3600 * 1000;
const NAME = /\.namarr-bak-\d+$/;

/** Only next to the backup itself. */
const alongOf = (op: Operation) => (op.along ?? []).filter((f) => NAME.test(f) && path.dirname(f) === path.dirname(op.backupPath!));

/** The ones a period of `days` would delete now. */
export const olderThan = (all: Backup[], days: number, now = Date.now()) =>
  all.filter((b) => b.replaced && b.at.getTime() <= now - days * DAY);

/** A real file with content; a dead link, a folder or an empty file replaces nothing. */
const isFilled = (file: string) =>
  fs.stat(file).then(
    (st) => st.isFile() && st.size > 0,
    () => false,
  );

/**
 * Whether the replacement was only renamed. Corrected to another title (a wrong match), or named by hand or by
 * rules, it is no copy of what it replaced: the backup is then the last one.
 */
function sameTitle(db: Db, replaced: Operation, later: Operation): boolean {
  if (later.jobItemId === null) return true;
  const title = (id: number | null) => {
    const item = id === null ? undefined : getItem(db, id);
    const match = item?.matchJson;
    if (!match?.best || item?.overrideTarget) return undefined;
    return JSON.stringify([match.best.provider, match.best.kind, match.best.id, match.episodes.map((e) => [e.season, e.episode])]);
  };
  const now = title(later.jobItemId);
  return now !== undefined && now === title(replaced.jobItemId);
}

/** The replaced files that are still on disk, newest first. */
export async function listBackups(db: Db): Promise<Backup[]> {
  const roots = allowedRoots(getSettings(db));
  const found = await mapLimit(operationsWithBackup(db), 8, (op) => check(db, op, roots));
  return found.filter((b): b is Backup => Boolean(b));
}

async function check(db: Db, op: Operation, roots: string[]): Promise<Backup | undefined> {
  const file = op.backupPath!;
  if (!NAME.test(file)) return;
  try {
    await resolveInRoots(path.dirname(file), roots);
    const st = await fs.lstat(file);
    if (!st.isFile() && !st.isSymbolicLink()) return;
    const { path: now, last } = movedOn(db, op.toPath, op.id);
    const deleted = op.action === "delete";
    // Without tracks it is the same content, whatever it is called later
    // Its file was deleted on purpose later ("Can go"): then the older version is nobody's last copy either
    const replaced =
      deleted || wasDeleted(db, now, op.id) || ((!last || op.action === "tracks" || sameTitle(db, op, last)) && (await isFilled(now)));
    const along = await Promise.all(alongOf(op).map((f) => fs.lstat(f).then((s) => s.size, () => 0))); // biome-ignore format: short
    const size = along.reduce((sum, n) => sum + n, st.size);
    const name = deleted ? op.fromPath : op.toPath;
    return { operationId: op.id, file: name, now, path: file, along: alongOf(op), size, at: op.executedAt, replaced, deleted };
  } catch {
    return; // gone, or its folder is not namarr's any more
  }
}

/** The folder of a deleted file goes once nothing but junk is left in it, as after a rename. Never a library folder. */
async function tidyFolder(db: Db, file: string) {
  const roots = await Promise.all(allowedRoots(getSettings(db)).map((r) => fs.realpath(r).catch(() => r)));
  // The deepest one that holds the file: folders of the settings stay
  const root = roots.filter((r) => isInside(path.dirname(file), r)).sort((a, b) => b.length - a.length)[0];
  if (root) await cleanupEmptyDirs(path.dirname(file), root).catch(() => {});
}

/**
 * Deletes replaced files for good; undo then only puts the new file back. Runs in the file queue, never next
 * to an undo. A backup whose replacement is gone stays: it may be the last copy.
 */
export async function deleteBackups(db: Db, which: { operationIds?: number[]; olderThanDays?: number; upTo?: number }, now = Date.now()) {
  const ids = which.operationIds && new Set(which.operationIds);
  const before = which.olderThanDays === undefined ? undefined : now - which.olderThanDays * DAY;
  const result = { deleted: 0, bytes: 0, kept: 0 };
  if (!ids && before === undefined && which.upTo === undefined) return result;
  for (const b of await listBackups(db)) {
    if (which.upTo !== undefined && b.operationId > which.upTo) continue;
    if ((ids && !ids.has(b.operationId)) || (before !== undefined && b.at.getTime() > before)) continue;
    try {
      if (!b.replaced) throw new Error("last copy");
      for (const f of b.along) await fs.rm(f, { force: true });
      await fs.unlink(b.path);
      forgetBackup(db, b.operationId);
      if (b.deleted) await tidyFolder(db, b.path);
      result.deleted++;
      result.bytes += b.size;
    } catch {
      result.kept++;
    }
  }
  return result;
}
