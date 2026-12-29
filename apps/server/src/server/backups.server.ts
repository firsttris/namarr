import type { Stats } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { cleanupEmptyDirs, isInside, isNewVersion, mapLimit, originalOf, type Parsed, resolveInRoots } from "@namarr/core";
import {
  allowedRoots,
  brokenFiles,
  type Db,
  deletionsOf,
  forgetBackup,
  getChecksum,
  getItem,
  getLibraryFileByPath,
  getSettings,
  listConversions,
  listLibraryEpisodes,
  listLibraryFiles,
  listLibraryTitles,
  liveOperations,
  movedOn,
  type Operation,
  operationsSetAside,
  operationsWithBackup,
  replacedBy,
  setOperation,
  symlinksTo,
} from "@namarr/db";
import { episodeKey, isSpare } from "~/lib/library-copies";
import { isVideo } from "./job-common.server.ts";
import { longFiles } from "./library-health.server.ts";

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
  /** Why it is not `replaced`: it stays. */
  why?: StayReason;
  /** What deleting it frees; nothing where another name (a hard link) holds the file too. */
  frees: number;
};

/** Why a file of the trash stays. */
export type StayReason = "lastCopy" | "noCopy" | "damaged" | "linked" | "busy" | "changed";

const DAY = 24 * 3600 * 1000;
const NAME = /\.namarr-bak-\d+$/;

/** Only next to the backup itself. */
const alongOf = (op: Operation) => (op.along ?? []).filter((f) => NAME.test(f) && path.dirname(f) === path.dirname(op.backupPath!));

/** The ones a period of `days` would delete now. */
export const olderThan = (all: Backup[], days: number, now = Date.now()) =>
  all.filter((b) => b.replaced && !b.aside && b.at.getTime() <= now - days * DAY);

/** A file put there before the operation is not written after it; the clock of a NAS may be a little off. */
const CLOCK_SLACK_MS = 5 * 60_000;

/** What is looked up once for a list, and again for every single deletion. */
function context(db: Db) {
  const dirs = new Map<string, Promise<"straight" | "linked" | undefined>>();
  const roots = allowedRoots(getSettings(db));
  return {
    titles: new Map(listLibraryTitles(db).map((t) => [`${t.provider}:${t.kind}:${t.externalId}`, t.id])),
    broken: brokenFiles(db),
    converting: listConversions(db).filter((c) => c.state === "running" || c.step),
    /**
     * "straight": inside a folder of the settings and reached without a link below it. "linked": a link below it leads
     * to a place inside them; shown, never deleted. Undefined: none of namarr's.
     */
    known(dir: string): Promise<"straight" | "linked" | undefined> {
      const known =
        dirs.get(dir) ??
        isKnownDir(dir, roots).then(async (straight) =>
          straight
            ? "straight"
            : await resolveInRoots(dir, roots).then(
                () => "linked" as const,
                () => undefined,
              ),
        );
      dirs.set(dir, known);
      return known;
    },
  };
}
type Context = ReturnType<typeof context>;

async function isKnownDir(dir: string, roots: string[]): Promise<boolean> {
  try {
    const real = await fs.realpath(dir);
    for (const root of roots) {
      const at = await fs.realpath(root).catch(() => undefined);
      // As the settings name the folder, or as it really is: below it every step is what it says
      for (const top of at ? [root, at] : []) {
        const below = path.relative(top, dir);
        if (!below.startsWith("..") && !path.isAbsolute(below) && real === path.join(at!, below)) return true;
      }
    }
  } catch {
    // gone, or not to be read
  }
  return false;
}

/** Whether it is the file namarr put there, as far as the history says what that was. */
function isAsRecorded(db: Db, op: Operation, st: Stats): boolean {
  // Moved aside as it was: size, inode and time are those of the file itself
  if (op.action === "delete" || !op.backupPath)
    return st.size === op.size && (!op.inode || st.ino === op.inode) && (op.mtime === null || Math.abs(st.mtimeMs - op.mtime) <= 1);
  // Of a replaced file the history knows less: its size where it was noted, what the file check read, and that it
  // was there before the operation
  if (op.removed?.size !== undefined && st.size !== op.removed.size) return false;
  const read = getChecksum(db, op.backupPath);
  if (read?.value && read.size !== null && read.size !== st.size) return false;
  // Records that noted a time are those of a real run. The latest of its two times: of the file it put there, which
  // goes by the clock of the drive, and of the operation itself
  return op.mtime === null || st.mtimeMs <= Math.max(op.mtime, op.executedAt.getTime()) + CLOCK_SLACK_MS;
}

/**
 * A real file that stands for itself: no link, not the file in the trash under another name, with content, readable and
 * not known to be damaged.
 */
async function isOtherFile(ctx: Context, file: string, than: Stats): Promise<boolean> {
  try {
    const st = await fs.lstat(file);
    if (!st.isFile() || st.size === 0 || NAME.test(file)) return false;
    if (st.dev === than.dev && st.ino === than.ino) return false;
    if (ctx.broken.has(file)) return false;
    await fs.access(file, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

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
    // Of an album the track tells the files apart. An extra track has its own numbering, so like a file without a track
    // it is never known to be the same one
    const track = match.best.kind === "album" ? (match.extraTrack ? undefined : match.track) : null;
    if (track === undefined) return undefined;
    return JSON.stringify([
      match.best.provider,
      match.best.kind,
      match.best.id,
      match.episodes.map((e) => [e.season, e.episode]),
      track && [track.disc, track.position],
    ]);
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

/** What the file that was moved aside is: from its entry, or from the job that put it there. */
function asideOf(db: Db, op: Operation) {
  if (op.restore) {
    const { title, file } = op.restore;
    return { ...title, file };
  }
  const item = op.jobItemId === null ? undefined : getItem(db, op.jobItemId);
  const best = item?.matchJson?.best;
  if (!best) return undefined;
  const parsed = item.parsedJson as Parsed | null;
  const eps = best.kind === "series" ? (item.matchJson?.episodes ?? []) : [];
  const season = (n: number) => (best.seasonsAsEntries ? (parsed?.season ?? 1) : n);
  const [first, last] = [eps[0], eps.at(-1)];
  const file = {
    season: first ? season(first.season) : null,
    episode: first?.episode ?? null,
    episodeEnd: first && last && last.episode > first.episode ? last.episode : null,
    episodes: eps.length > 1 ? eps.map((e) => episodeKey(season(e.season), e.episode)) : null,
    part: parsed?.part ?? null,
    edition: /\{edition-([^}]+)\}/i.exec(op.fromPath)?.[1] ?? parsed?.edition ?? null,
  };
  return { provider: best.provider, kind: best.kind, externalId: best.id, file };
}

/**
 * Whether what a duplicate holds is still there in other files of the library, by the rule that let it be set aside:
 * a damaged file stands in for nothing, nor one that may hold something else. Where that cannot be told, the duplicate
 * counts as the last copy.
 */
async function hasOtherCopy(db: Db, ctx: Context, op: Operation, than: Stats): Promise<boolean> {
  const aside = asideOf(db, op);
  const titleId = aside && ctx.titles.get(`${aside.provider}:${aside.kind}:${aside.externalId}`);
  if (!aside || !titleId || (aside.kind === "series" && aside.file.episode === null)) return false;
  const known = listLibraryFiles(db, titleId);
  const real = await Promise.all(known.map((f) => isOtherFile(ctx, f.path, than)));
  // What ffprobe could make nothing of, `isSpare` leaves out itself
  const files = known.filter((_, i) => real[i]);
  const long = [...longFiles(files, listLibraryEpisodes(db, titleId))].map((f) => f.id);
  const { season, episode, episodeEnd, episodes, part, edition } = aside.file;
  // No row of the library any more: an id no file has
  const set = { id: 0, path: op.fromPath, season, episode, episodeEnd, episodes, part, edition, media: null };
  return isSpare(set, files, long);
}

/**
 * Whether this link is the one namarr made for this replacement, wherever renaming has put it since, and still leads
 * where it did. Another link may lead to another film.
 */
async function isOwnLink(db: Db, op: Operation, link: string): Promise<boolean> {
  const target = path.resolve(path.dirname(link), await fs.readlink(link));
  return symlinksTo(db, target).some((s) => s.id >= op.id && movedOn(db, s.toPath, s.id).path === link);
}

/**
 * What is wrong with the file that took the place of a replaced one; undefined: nothing. It may be a link (the action
 * "symlink") if that leads to a real file outside the trash, and not to the very file in question.
 */
async function replacementFault(
  db: Db,
  ctx: Context,
  op: Operation,
  file: string,
  than: Stats,
): Promise<"lastCopy" | "damaged" | undefined> {
  const lost = "lastCopy" as const;
  try {
    const link = (await fs.lstat(file)).isSymbolicLink();
    if (link && !(await isOwnLink(db, op, file))) return lost;
    const real = link ? await fs.realpath(file) : file;
    const st = await fs.lstat(real);
    if (!st.isFile() || NAME.test(real) || (st.dev === than.dev && st.ino === than.ino)) return lost;
    const filed = getLibraryFileByPath(db, file);
    return !filed?.media?.problem && !ctx.broken.has(file) && (await isOtherFile(ctx, real, than)) ? undefined : "damaged";
  } catch {
    return lost; // missing, or a link that leads nowhere
  }
}

/** Why a replaced file has to stay; undefined: another real file of its title took its place. */
async function replacedStays(db: Db, ctx: Context, op: Operation, than: Stats): Promise<StayReason | undefined> {
  const { now, last, file: standing } = standIn(db, op);
  // A new version is the same content, whatever it is called later
  const same = !last || isNewVersion(op.action) || op.action === "retime" || sameTitle(db, op, last);
  if (!same) return "lastCopy";
  // Its file was deleted on purpose later ("Can go"): then the older version is nobody's last copy either
  if (deletedLater(db, op, now, standing)) return undefined;
  return replacementFault(db, ctx, op, now, than);
}

const deletedLater = (db: Db, op: Operation, now: string, standing: Operation) =>
  deletionsOf(db, now, standing.id).find((d) => isThatFile(db, op, standing, { inode: d.inode, size: d.size, title: d.restore }));

/**
 * What the trash holds of one operation, and whether it may be deleted: `replaced` is the one "yes", and only that
 * deletes. Asked for the list, and again on fresh facts right before each file goes. Undefined: nothing of namarr's
 * is there.
 */
async function inspect(db: Db, ctx: Context, op: Operation): Promise<Backup | undefined> {
  const aside = !op.backupPath;
  const file = op.backupPath ?? op.toPath;
  if (!NAME.test(file)) return;
  try {
    const st = await fs.lstat(file);
    if (!st.isFile() && !st.isSymbolicLink()) return;
    const folder = await ctx.known(path.dirname(file));
    if (!folder) return;
    // Removed on purpose: nothing has to take its place
    const deleted = op.action === "delete" || (aside && !isVideo(op.fromPath));
    let why: StayReason | undefined;
    if (folder === "linked") why = "linked";
    else if (!isAsRecorded(db, op, st)) why = "changed";
    else if (ctx.converting.some((c) => c.path === originalOf(file) || c.path === op.toPath || c.step?.backup === file)) why = "busy";
    else if (!deleted && aside) why = (await hasOtherCopy(db, ctx, op, st)) ? undefined : "noCopy";
    else if (!deleted) why = await replacedStays(db, ctx, op, st);
    const along = aside ? [] : alongOf(op);
    const extra = await Promise.all(along.map((f) => fs.lstat(f).catch(() => undefined)));
    const all = [st, ...extra.filter((x) => x !== undefined)];
    const gone = deleted ? undefined : deletedLater(db, op, standIn(db, op).now, standIn(db, op).file);
    return {
      operationId: op.id,
      file: deleted || aside ? op.fromPath : op.toPath,
      path: file,
      along,
      size: all.reduce((n, x) => n + x.size, 0),
      frees: all.reduce((n, x) => n + (x.nlink > 1 ? 0 : x.size), 0),
      // The time to bring things back counts from the later deletion
      at: gone && gone.executedAt > op.executedAt ? gone.executedAt : op.executedAt,
      replaced: !why,
      why,
      deleted,
      ...(aside ? { aside: true } : {}),
    };
  } catch {
    return; // gone, or not to be read
  }
}

/** Every operation that may hold a file in the trash, the newest first. */
const holding = (db: Db) => [...operationsWithBackup(db), ...operationsSetAside(db)].sort((a, b) => b.id - a.id);

/** What was replaced, deleted or moved aside and is still on disk, newest first; `newest`: of that many operations. */
export async function listBackups(db: Db, newest?: number): Promise<Backup[]> {
  const ctx = context(db);
  const found = await mapLimit(holding(db).slice(0, newest), 8, (op) => inspect(db, ctx, op));
  return found.filter((b): b is Backup => Boolean(b));
}

/** The folder of a deleted file goes once nothing but junk is left in it, as after a rename. Never a library folder. */
async function tidyFolder(db: Db, file: string) {
  const roots = await Promise.all(allowedRoots(getSettings(db)).map((r) => fs.realpath(r).catch(() => r)));
  // The deepest one that holds the file: folders of the settings stay
  const root = roots.filter((r) => isInside(path.dirname(file), r)).sort((a, b) => b.length - a.length)[0];
  if (root) await cleanupEmptyDirs(path.dirname(file), root).catch(() => {});
}

/**
 * Deletes files of the trash for good; undo then only puts the new file back. Runs in the file queue, never next to a
 * rename or an undo. Each file is asked about right before it goes (`inspect`); what gets no yes stays, and why is told.
 */
export async function deleteBackups(db: Db, which: { operationIds?: number[]; olderThanDays?: number; upTo?: number }, now = Date.now()) {
  const ids = which.operationIds && new Set(which.operationIds);
  const before = which.olderThanDays === undefined ? undefined : now - which.olderThanDays * DAY;
  const result: { deleted: number; bytes: number; kept: number; stayed?: { name: string; why: StayReason }[] } = {
    deleted: 0,
    bytes: 0,
    kept: 0,
  };
  if (!ids && before === undefined && which.upTo === undefined) return result;
  const stays = (name: string, why: StayReason) => {
    result.kept++;
    result.stayed ??= [];
    result.stayed.push({ name, why });
  };
  // The oldest first: forgetting an older one changes nothing about what stands in for a newer one
  const asked = holding(db)
    .reverse()
    .filter((o) => (!ids || ids.has(o.id)) && (which.upTo === undefined || o.id <= which.upTo));
  for (const { id } of asked) {
    // Read again: the one before may have changed what the history says
    const [op] = liveOperations(db, [id]);
    if (!op) continue;
    const b = await inspect(db, context(db), op);
    if (!b) {
      // Asked for by hand: what namarr put there is not what lies there now
      if (ids) stays(op.fromPath, "changed");
      continue;
    }
    // Duplicates and removed subtitles never go by themselves
    if (before !== undefined && (b.aside || b.at.getTime() > before)) continue;
    if (!b.replaced) {
      stays(b.file, b.why!);
      continue;
    }
    try {
      for (const f of b.along) await fs.rm(f, { force: true });
      await fs.unlink(b.path);
      // Moved aside by hand: the history only learns that there is nothing to go back to
      if (b.aside) setOperation(db, id, { removed: { audio: 0, subtitles: 0, forGood: true } });
      else forgetBackup(db, id);
      if (b.deleted) await tidyFolder(db, b.path);
      result.deleted++;
      result.bytes += b.frees;
    } catch {
      stays(b.file, "busy");
    }
  }
  return result;
}
