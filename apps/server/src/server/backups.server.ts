import * as fs from "node:fs/promises";
import * as path from "node:path";
import { cleanupEmptyDirs, isInside, isNewVersion, mapLimit, type Parsed, resolveInRoots } from "@namarr/core";
import {
  allowedRoots,
  type Db,
  deletionsOf,
  forgetBackup,
  getItem,
  getSettings,
  type LibraryFileRow,
  listLibraryFiles,
  listLibraryTitles,
  movedOn,
  type Operation,
  operationsSetAside,
  operationsWithBackup,
  replacedBy,
} from "@namarr/db";
import { isExtra } from "~/lib/library-copies";
import { isVideo } from "./job-common.server.ts";

export type Backup = {
  operationId: number;
  /** The file that took its place. */
  file: string;
  path: string;
  /** Subtitles namarr had fetched for the replaced file. */
  along: string[];
  size: number;
  at: Date;
  /** False: the replacement is gone, so this may be the last copy. namarr does not delete it. */
  replaced: boolean;
  /** Set aside because the user deleted it: nothing takes its place, and deleting it is what was wanted. */
  deleted: boolean;
  /** Moved aside by hand (a duplicate, a subtitle): namarr never deletes it on its own. */
  aside?: boolean;
};

const DAY = 24 * 3600 * 1000;
const NAME = /\.namarr-bak-\d+$/;

/** Only next to the backup itself. */
const alongOf = (op: Operation) => (op.along ?? []).filter((f) => NAME.test(f) && path.dirname(f) === path.dirname(op.backupPath!));

/** The ones a period of `days` would delete now. */
export const olderThan = (all: Backup[], days: number, now = Date.now()) =>
  all.filter((b) => b.replaced && !b.aside && b.at.getTime() <= now - days * DAY);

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

/** The file that stands in for the one `op` set aside: what replaced it, or what replaced that in turn. */
function standIn(db: Db, op: Operation): { now: string; last?: Operation; file: Operation } {
  const { path: now, last } = movedOn(db, op.toPath, op.id);
  let file = last ?? op;
  for (let next = replacedBy(db, now, file.id); next; next = replacedBy(db, now, file.id)) file = next;
  return { now, last, file };
}

/**
 * Whether deleting this file on purpose takes the older version's protection with it: it has to be the very file that
 * stands in for it, and be called what the older one was replaced by.
 */
function isThatFile(db: Db, op: Operation, file: Operation, deleted: { inode: number; size: number; title?: Operation["restore"] }) {
  if (deleted.inode !== file.inode || deleted.size !== file.size) return false;
  const match = op.jobItemId === null ? undefined : getItem(db, op.jobItemId)?.matchJson?.best;
  const title = deleted.title?.title;
  return !match || !title || (match.provider === title.provider && match.id === title.externalId && match.kind === title.kind);
}

/**
 * Older versions of these files that are still there (shown before they are deleted). `goes`: they are deleted
 * along with them when backups are deleted; otherwise they may be a last copy and stay.
 */
export async function olderBackups(
  db: Db,
  files: Map<string, { inode: number; size: number; title?: Operation["restore"] }>,
): Promise<{ path: string; size: number; goes: boolean; now: string }[]> {
  const out: { path: string; size: number; goes: boolean; now: string }[] = [];
  for (const op of operationsWithBackup(db)) {
    if (op.action === "delete") continue;
    const { now, last, file } = standIn(db, op);
    const deleted = files.get(now);
    if (!deleted) continue;
    const st = await fs.lstat(op.backupPath!).catch(() => undefined);
    if (!st || !NAME.test(op.backupPath!)) continue;
    const same = !last || isNewVersion(op.action) || sameTitle(db, op, last);
    out.push({ path: op.backupPath!, size: st.size, now, goes: same && isThatFile(db, op, file, deleted) });
  }
  return out;
}

/** What was replaced, deleted or moved aside and is still on disk, newest first. */
export async function listBackups(db: Db): Promise<Backup[]> {
  const roots = allowedRoots(getSettings(db));
  const titles = new Map(listLibraryTitles(db).map((t) => [`${t.provider}:${t.kind}:${t.externalId}`, t.id]));
  const [replaced, aside] = await Promise.all([
    mapLimit(operationsWithBackup(db), 8, (op) => check(db, op, roots)),
    mapLimit(operationsSetAside(db), 8, (op) => checkAside(db, op, roots, titles)),
  ]);
  return [...replaced, ...aside].filter((b): b is Backup => Boolean(b)).sort((a, b) => b.operationId - a.operationId);
}

type Episodes = Pick<LibraryFileRow, "season" | "episode" | "episodeEnd" | "episodes">;

const episodesIn = (f: Episodes): string[] => {
  if (f.episodes?.length) return f.episodes;
  if (f.season === null || f.episode === null) return [];
  return Array.from({ length: (f.episodeEnd ?? f.episode) - f.episode + 1 }, (_, i) => `${f.season}x${f.episode! + i}`);
};

/** What the file that was moved aside is: from its entry, or from the job that put it there. */
function asideOf(db: Db, op: Operation) {
  if (op.restore) {
    const { title, file } = op.restore;
    return { ...title, episodes: episodesIn(file), part: file.part, edition: file.edition };
  }
  const item = op.jobItemId === null ? undefined : getItem(db, op.jobItemId);
  const best = item?.matchJson?.best;
  if (!best) return undefined;
  const parsed = item.parsedJson as Parsed | null;
  const episodes = (item.matchJson?.episodes ?? []).map((e) => `${best.seasonsAsEntries ? (parsed?.season ?? 1) : e.season}x${e.episode}`);
  const edition = /\{edition-([^}]+)\}/i.exec(op.fromPath)?.[1] ?? parsed?.edition ?? null;
  return { provider: best.provider, kind: best.kind, externalId: best.id, episodes, part: parsed?.part ?? null, edition };
}

/**
 * Whether what a duplicate holds is still there in another file of the library. Where that cannot be told, the
 * duplicate counts as the last copy.
 */
async function hasOtherCopy(db: Db, op: Operation, titles: Map<string, number>): Promise<boolean> {
  const aside = asideOf(db, op);
  const titleId = aside && titles.get(`${aside.provider}:${aside.kind}:${aside.externalId}`);
  if (!aside || !titleId) return false;
  const series = aside.kind === "series";
  if (series && !aside.episodes.length) return false;
  const others = listLibraryFiles(db, titleId).filter(
    (f) =>
      f.path !== op.toPath &&
      (series || !isExtra(f.path)) &&
      (f.part === null || f.part === aside.part) &&
      (f.edition?.toLowerCase() ?? null) === (aside.edition?.toLowerCase() ?? null),
  );
  const covered = new Set<string>();
  let there = false;
  for (const f of others) {
    if (!(await isFilled(f.path))) continue;
    there = true;
    for (const e of episodesIn(f)) covered.add(e);
  }
  return series ? aside.episodes.every((e) => covered.has(e)) : there;
}

async function checkAside(db: Db, op: Operation, roots: string[], titles: Map<string, number>): Promise<Backup | undefined> {
  const file = op.toPath;
  if (!NAME.test(file)) return;
  try {
    await resolveInRoots(path.dirname(file), roots);
    const st = await fs.lstat(file);
    // The very file that was moved there
    if ((!st.isFile() && !st.isSymbolicLink()) || st.size !== op.size) return;
    // A subtitle was removed because it was not wanted; a duplicate only while the other copy is there
    const video = isVideo(op.fromPath);
    const replaced = !video || (await hasOtherCopy(db, op, titles));
    return {
      operationId: op.id,
      file: op.fromPath,
      path: file,
      along: [],
      size: st.size,
      at: op.executedAt,
      replaced,
      deleted: !video,
      aside: true,
    };
  } catch {
    return;
  }
}

async function check(db: Db, op: Operation, roots: string[]): Promise<Backup | undefined> {
  const file = op.backupPath!;
  if (!NAME.test(file)) return;
  try {
    await resolveInRoots(path.dirname(file), roots);
    const st = await fs.lstat(file);
    if (!st.isFile() && !st.isSymbolicLink()) return;
    const { now, last, file: standing } = standIn(db, op);
    const deleted = op.action === "delete";
    // A new version is the same content, whatever it is called later
    const same = !last || isNewVersion(op.action) || op.action === "retime" || sameTitle(db, op, last);
    // Its file was deleted on purpose later ("Can go"): then the older version is nobody's last copy either, and the
    // time to bring things back counts from that deletion
    const gone = deleted
      ? undefined
      : deletionsOf(db, now, standing.id).find((d) => isThatFile(db, op, standing, { inode: d.inode, size: d.size, title: d.restore }));
    const replaced = deleted || (same && (Boolean(gone) || (await isFilled(now))));
    const along = await Promise.all(alongOf(op).map((f) => fs.lstat(f).then((s) => s.size, () => 0))); // biome-ignore format: short
    const size = along.reduce((sum, n) => sum + n, st.size);
    const name = deleted ? op.fromPath : op.toPath;
    const at = gone && gone.executedAt > op.executedAt ? gone.executedAt : op.executedAt;
    return { operationId: op.id, file: name, path: file, along: alongOf(op), size, at, replaced, deleted };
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
    if ((ids && !ids.has(b.operationId)) || (before !== undefined && (b.aside || b.at.getTime() > before))) continue;
    try {
      if (!b.replaced) throw new Error("last copy");
      for (const f of b.along) await fs.rm(f, { force: true });
      await fs.unlink(b.path);
      // Moved aside by hand: the history has nothing to forget, the file is just gone
      if (!b.aside) forgetBackup(db, b.operationId);
      if (b.deleted) await tidyFolder(db, b.path);
      result.deleted++;
      result.bytes += b.size;
    } catch {
      result.kept++;
    }
  }
  return result;
}
