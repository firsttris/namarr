import * as fs from "node:fs/promises";
import * as path from "node:path";
import { mapLimit, resolveInRoots } from "@namarr/core";
import { allowedRoots, type Db, forgetBackup, getSettings, movedOn, type Operation, operationsWithBackup } from "@namarr/db";

export type Backup = {
  operationId: number;
  /** The file that took its place. */
  file: string;
  path: string;
  size: number;
  at: Date;
  /** False: the replacement is gone, so this may be the last copy. namarr does not delete it. */
  replaced: boolean;
};

const DAY = 24 * 3600 * 1000;
const NAME = /\.namarr-bak-\d+$/;

/** The ones a period of `days` would delete now. */
export const olderThan = (all: Backup[], days: number, now = Date.now()) =>
  all.filter((b) => b.replaced && b.at.getTime() <= now - days * DAY);

/** A real file with content; a dead link, a folder or an empty file replaces nothing. */
const isFilled = (file: string) =>
  fs.stat(file).then(
    (st) => st.isFile() && st.size > 0,
    () => false,
  );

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
    const replaced = await isFilled(movedOn(db, op.toPath, op.id));
    return { operationId: op.id, file: op.toPath, path: file, size: st.size, at: op.executedAt, replaced };
  } catch {
    return; // gone, or its folder is not namarr's any more
  }
}

/**
 * Deletes replaced files for good; undo then only puts the new file back. Runs in the file queue, never next
 * to an undo. A backup whose replacement is gone stays: it may be the last copy.
 */
export async function deleteBackups(db: Db, which: { operationIds?: number[]; olderThanDays?: number }, now = Date.now()) {
  const ids = which.operationIds && new Set(which.operationIds);
  const before = which.olderThanDays === undefined ? undefined : now - which.olderThanDays * DAY;
  const result = { deleted: 0, bytes: 0, kept: 0 };
  if (!ids && before === undefined) return result;
  for (const b of await listBackups(db)) {
    if ((ids && !ids.has(b.operationId)) || (before !== undefined && b.at.getTime() > before)) continue;
    try {
      if (!b.replaced) throw new Error("last copy");
      await fs.unlink(b.path);
      forgetBackup(db, b.operationId);
      result.deleted++;
      result.bytes += b.size;
    } catch {
      result.kept++;
    }
  }
  return result;
}
