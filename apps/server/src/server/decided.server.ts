/**
 * Renaming with decided names (check of the content): files take each other's places and shift along, so a move that
 * nobody noted leaves a file that passes for another. Every rename is noted before it happens (`OPEN`), the disk closes
 * the note, and `settle` brings history, items and library in line after anything that stopped a run or an undo.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type ExecuteOptions,
  executeOperation,
  exists,
  freeName,
  isNewVersion,
  isParked,
  msg,
  type OperationResult,
  type PlannedOperation,
  type UndoResult,
  undoOperation,
} from "@namarr/core";
import {
  allItems,
  type Db,
  dropOperation,
  followOperation,
  getChecksum,
  getJob,
  getLibraryFileByPath,
  insertOperation,
  type JobConfig,
  type JobItem,
  listOperations,
  listOperationsForPaths,
  markUndone,
  OPEN,
  type Operation,
  openOperations,
  removeLibraryFileByPath,
  setFileSize,
  setOperation,
  unsettledJobs,
  updateItem,
  updateJob,
  upsertLibraryFile,
} from "@namarr/db";
import { isVideo, movesOf, toRecord } from "./job-common.server.ts";

const lstatOf = (file: string) => fs.lstat(file).catch(() => undefined);

export const itemMoves = (i: JobItem) => movesOf({ source: i.sourcePath, target: i.targetPath ?? undefined, companions: i.companions });

/** Whether the file of this move lies under this name. */
async function holds(file: string, { inode, size }: Pick<Operation, "inode" | "size">): Promise<boolean> {
  const stat = await lstatOf(file);
  return stat?.ino === inode && (stat.isSymbolicLink() || stat.size === size);
}

/** One file under two spellings (macOS, SMB): which of them it has, the folder tells. */
async function namedSo(file: string): Promise<boolean> {
  return (await fs.readdir(path.dirname(file)).catch((): string[] => [])).includes(path.basename(file));
}

/**
 * Closes a note by what the disk says. done: the file is where the move was to bring it. not: it is where it was; a new
 * move is dropped, one being undone stays done. open: it is at neither, or the drive is not there. Nothing is guessed.
 */
export async function settleRow(db: Db, row: Operation): Promise<"done" | "not" | "open"> {
  const undoing = row.executedAt.getTime() !== OPEN.getTime();
  const caseOnly = row.fromPath.toLowerCase() === row.toPath.toLowerCase();
  const at = async (file: string) => (await holds(file, row)) && (!caseOnly || (await namedSo(file)));
  if (await at(row.toPath)) {
    setOperation(db, row.id, { undoneAt: null, ...(undoing ? {} : { executedAt: new Date() }) });
    // Moved forward again after an undo had taken the checksum back with it
    if (undoing && getChecksum(db, row.fromPath)?.inode === row.inode) followOperation(db, row);
    return undoing ? "not" : "done";
  }
  if (await at(row.fromPath)) {
    if (undoing) markUndone(db, [row.id]);
    else dropOperation(db, row.id);
    return undoing ? "done" : "not";
  }
  return "open";
}

/** A rename that is noted before it happens. */
export async function moveNoted(
  db: Db,
  { jobId, itemId }: { jobId: number; itemId: number },
  op: PlannedOperation,
  options: ExecuteOptions = {},
): Promise<OperationResult> {
  const [from, to] = [path.resolve(op.from), path.resolve(op.to)];
  const file = from === to ? undefined : await lstatOf(from);
  if (!file) return executeOperation(op, options);
  const row = insertOperation(db, {
    jobId,
    jobItemId: itemId,
    action: op.action,
    fromPath: from,
    toPath: to,
    size: file.size,
    inode: file.ino,
    mtime: Math.floor(file.mtimeMs),
    createdDirs: [],
    executedAt: OPEN,
    undoneAt: OPEN,
  });
  const result = await executeOperation(op, {
    ...options,
    // The names it really goes by: another one, or a file of the library goes aside
    onStep: (step) => {
      setOperation(db, row.id, { toPath: step.to, backupPath: step.backup ?? null, along: step.along ?? null });
      options.onStep?.(step);
    },
  });
  if (result.status === "done") {
    const { record } = result;
    setOperation(db, row.id, {
      action: record.action,
      toPath: record.to,
      size: record.size,
      inode: record.inode,
      mtime: record.mtime === undefined ? null : Math.floor(record.mtime),
      backupPath: record.backup ?? null,
      along: record.along ?? null,
      createdDirs: record.createdDirs,
      executedAt: new Date(),
      undoneAt: null,
    });
    return result;
  }
  const noted = openOperations(db, jobId).find((o) => o.id === row.id)!;
  const state = await settleRow(db, noted);
  // The drive failed after the rename: it happened all the same
  if (state === "done") return { status: "done", record: toRecord(noted) };
  if (state === "open") return { status: "failed", error: msg("jobs_error_open", { file: from, to }) };
  return result;
}

/** Takes one move back, noted before it happens like the move itself. */
export async function undoNoted(
  db: Db,
  op: Operation,
  undo: () => Promise<UndoResult> = () => undoOperation(toRecord(op)),
): Promise<UndoResult> {
  // A later step of this file is not known yet: it is looked at first, or this one would be told wrong
  for (const later of openOperations(db, op.jobId!))
    if (later.inode === op.inode && later.id > op.id && (await settleRow(db, later)) === "open")
      return { status: "failed", reason: msg("jobs_error_open", { file: later.fromPath, to: later.toPath }) };
  // It is back already
  if ((await holds(op.fromPath, op)) && !(await holds(op.toPath, op))) {
    markUndone(db, [op.id]);
    return { status: "undone" };
  }
  const before = await lstatOf(op.toPath);
  setOperation(db, op.id, { undoneAt: OPEN });
  const result = await undo();
  if (result.status === "undone") {
    markUndone(db, [op.id]);
    return result;
  }
  const state = await settleRow(db, { ...op, undoneAt: OPEN });
  // Refused, and what lay at the new name still does: nothing moved, so no note stays that nobody could close
  const after = await lstatOf(op.toPath);
  if (state === "open" && !isParked(op.toPath) && after?.ino === before?.ino && after?.size === before?.size)
    setOperation(db, op.id, { undoneAt: null });
  return state === "done" ? { status: "undone" } : result;
}

/** Closes what can be told by the disk, before another file may take one of these names. Moves nothing. */
export async function closeNoted(db: Db): Promise<void> {
  for (const jobId of jobsToSettle(db)) for (const row of openOperations(db, jobId)) await settleRow(db, row);
}

/** Does a move again that was taken back: the other files of its circle could not go. */
export async function redoNoted(db: Db, op: Operation): Promise<void> {
  // Not where the step back left it: that one failed, and nothing is noted that cannot happen
  if (!(await holds(op.fromPath, op))) return;
  setOperation(db, op.id, { undoneAt: OPEN });
  await executeOperation({ from: op.fromPath, to: op.toPath, action: "move" });
  await settleRow(db, { ...op, undoneAt: OPEN });
}

/** The moves of a job's files, those not undone unless asked for. A downloaded subtitle is none: it takes no other file's place. */
export const movesOfJob = (db: Db, jobId: number, includeUndone = false) =>
  listOperations(db, { jobId, limit: 100_000, includeUndone }).filter(
    (o) => o.action !== "download" && o.action !== "tags" && o.action !== "cover",
  );

/**
 * The jobs to look at: those on their way, and those whose history leaves a file under a parked name. Read from the
 * database alone, a finished one costs no access to the disk.
 */
export function jobsToSettle(db: Db): number[] {
  const parks = listOperations(db, { search: "namarr-swap-", limit: 100_000 });
  const gone = new Set(parks.filter((o) => isParked(o.fromPath)).map((o) => `${o.jobId} ${o.fromPath}`));
  const parked = parks.filter((o) => isParked(o.toPath) && !gone.has(`${o.jobId} ${o.toPath}`));
  return [...new Set([...unsettledJobs(db), ...parked.flatMap((o) => o.jobId ?? [])])];
}

/** Each circle among these moves, complete and newest first: what shares a name or an item with a parked one. */
export function circlesIn(ops: Operation[]): Operation[][] {
  const circles: Operation[][] = [];
  const seen = new Set<number>();
  for (const park of ops.filter((o) => isParked(o.toPath))) {
    if (seen.has(park.id)) continue;
    const found = new Set([park.id]);
    const names = new Set([park.fromPath, park.toPath]);
    const items = new Set([park.jobItemId]);
    for (let size = 0; size !== found.size; ) {
      size = found.size;
      for (const o of ops)
        if (!found.has(o.id) && (names.has(o.fromPath) || names.has(o.toPath) || items.has(o.jobItemId))) {
          found.add(o.id);
          names.add(o.fromPath).add(o.toPath);
          items.add(o.jobItemId);
        }
    }
    for (const id of found) seen.add(id);
    circles.push(ops.filter((o) => found.has(o.id)).sort((a, b) => b.id - a.id));
  }
  return circles;
}

/** What lies under the parked names of these moves, ours or not: nothing may stay there. */
export async function parkedFiles(ops: Operation[]): Promise<Operation[]> {
  const found: Operation[] = [];
  for (const op of ops) if (isParked(op.toPath) && (await lstatOf(op.toPath))) found.push(op);
  return found;
}

/** A file under a parked name that no note explains: it gets a name that is seen. Returns that name. */
async function unhide({ fromPath, toPath }: Operation): Promise<string | undefined> {
  const [parked, own] = isParked(toPath) ? [toPath, fromPath] : [fromPath, toPath];
  if (!isParked(parked) || !(await lstatOf(parked))) return undefined;
  const to = (await exists(own)) ? await freeName(own) : own;
  return (await executeOperation({ from: parked, to, action: "move" })).status === "done" ? to : undefined;
}

/** done: at its new name. back: where it was. half: on the way or set aside. gone: at none of the names it had. */
type Place = "done" | "back" | "half" | "gone";

/** Whether the name holds a newer version of this file: "Remove tracks" wrote it anew after it came there. */
async function holdsVersion(db: Db, file: Operation, name: string): Promise<boolean> {
  const [version, ...before] = listOperationsForPaths(db, [name])
    .filter((o) => o.toPath === name && !o.undoneAt)
    .sort((a, b) => b.id - a.id);
  if (!version || !isNewVersion(version.action) || !(await holds(name, version))) return false;
  return before.find((o) => !isNewVersion(o.action))?.inode === file.inode;
}

/** Whether this file lies under the name, as any note of it describes it. */
async function holdsAt(db: Db, own: Operation[], file: Operation, name: string): Promise<boolean> {
  for (const o of own) if (o.inode === file.inode && (o.toPath === name || o.fromPath === name) && (await holds(name, o))) return true;
  return (await holds(name, file)) || holdsVersion(db, file, name);
}

/** Where each file of the item is, the video first, by all that was noted of it. */
async function placesOf(db: Db, ops: Operation[], item: JobItem, unclear: Operation[] = []): Promise<Place[]> {
  const own = ops.filter((o) => o.jobItemId === item.id);
  const places: Place[] = [];
  for (const { from, to } of itemMoves(item)) {
    if (from === to || unclear.some((o) => o.jobItemId === item.id && (o.fromPath === from || o.toPath === to))) continue;
    // Newest first: what an earlier run noted of it is history
    const op = own.find((o) => o.fromPath === from);
    if (!op) places.push("back");
    else if (await holdsAt(db, own, op, to)) places.push("done");
    else if (await holdsAt(db, own, op, from)) places.push("back");
    else {
      let half = false;
      for (const o of own) half ||= o.inode === op.inode && (await holds(o.toPath, o));
      places.push(half ? "half" : "gone");
    }
  }
  return places;
}

/**
 * Where files that belong together stand: a circle of names, or else one video with what goes with it. A file that
 * somebody else deleted or replaced does not count. gone: none can be found.
 */
export async function stateOfMoves(db: Db, ops: Operation[], items: JobItem[], unclear?: Operation[]): Promise<Place> {
  const seen = new Set<Place>();
  for (const item of items) for (const place of await placesOf(db, ops, item, unclear)) seen.add(place);
  if (seen.has("gone") && seen.size > 1) seen.delete("gone");
  return seen.size === 1 ? [...seen][0]! : "half";
}

/** What could not go back: why, whether the video keeps its new name, and whether it is worth another try. */
type Stuck = { error: string; stays: boolean; again: boolean };

/**
 * Takes back what was moved, newest first. Nothing is left under a parked name: if its own is taken by now, it gets a
 * free one next to it. Returns what could not go back, by item.
 */
async function rollBack(db: Db, ops: Operation[]) {
  const left = new Map<number, Stuck>();
  const tell = (id: number, error: string, stays: boolean, again = false) => {
    const before = left.get(id);
    left.set(id, {
      error: before ? `${before.error}; ${error}` : error,
      stays: stays || Boolean(before?.stays),
      again: again || Boolean(before?.again),
    });
  };
  for (const op of [...ops].sort((a, b) => b.id - a.id)) {
    if (op.undoneAt) continue;
    let result = await undoNoted(db, op);
    // Its place is free: a passing fault of the drive, tried once more before anything gets another name
    if (result.status !== "undone" && !(await exists(op.fromPath))) result = await undoNoted(db, op);
    if (result.status === "undone") continue;
    const there = await holds(op.toPath, op);
    if (!isParked(op.toPath)) {
      // An item keeps its new name if its video does; a subtitle that stays behind is only told
      tell(op.jobItemId!, result.reason, there && isVideo(op.toPath), there && !(await exists(op.fromPath)));
      continue;
    }
    const visible = (await exists(op.toPath)) ? await showAs(db, op) : undefined;
    const error = visible ? msg("jobs_error_parkedElsewhere", { file: visible }) : msg("jobs_error_parked", { file: op.toPath });
    tell(op.jobItemId!, error, false);
  }
  return left;
}

/** A parked file that cannot go back (somebody else has the name, or the file) gets a name that is seen. */
async function showAs(db: Db, op: Operation): Promise<string | undefined> {
  const to = (await exists(op.fromPath)) ? await freeName(op.fromPath) : op.fromPath;
  const result = await moveNoted(db, { jobId: op.jobId!, itemId: op.jobItemId! }, { from: op.toPath, to, action: "move" });
  if (result.status !== "done") return undefined;
  // Back under its own name after all: there is nothing left to undo
  if (to === op.fromPath)
    markUndone(
      db,
      movesOfJob(db, op.jobId!)
        .filter((o) => o.inode === op.inode && (o.id === op.id || o.fromPath === op.toPath))
        .map((o) => o.id),
    );
  return to;
}

export type SettleDeps = {
  db: Db;
  /** Whether the drive of this file is there: its library folder is, with something in it. */
  driveThere: (file: string) => Promise<boolean>;
  renamed: (itemIds: number[]) => void;
};

/**
 * Brings a job with decided names in order, by its notes and the disk. A circle is done or goes back as a whole; a video
 * and what goes with it too, unless its run came to the end of it. Items and library are made to match what is there.
 * `failed`: the circle a run gives up right now, and why. Returns the items that cannot be told or put right yet.
 */
export async function settle(deps: SettleDeps, jobId: number, failed?: { itemIds: number[]; why: string }): Promise<Set<number>> {
  const { db } = deps;
  const undoing = getJob(db, jobId)?.config.unsettled === "undo";
  for (const row of openOperations(db, jobId)) await settleRow(db, row);
  const open = openOperations(db, jobId);
  const all = movesOfJob(db, jobId, true);
  const items = allItems(db, jobId);
  const itemsOf = (ids: (number | null)[]) => items.filter((i) => ids.includes(i.id));

  const circles = circlesIn(all).map((ops) => ({ circle: true, items: itemsOf(ops.map((o) => o.jobItemId)) }));
  const inCircle = new Set(circles.flatMap((c) => c.items.map((i) => i.id)));
  const touched = new Set([...all, ...open].map((o) => o.jobItemId));
  let units = [...circles, ...itemsOf([...touched]).flatMap((i) => (inCircle.has(i.id) ? [] : [{ circle: false, items: [i] }]))];
  // The run gives up one circle: the others have their own turn
  if (failed) units = [{ circle: true, items: itemsOf(failed.itemIds) }];

  const waiting = new Set<number>();
  const settled: JobItem[] = [];
  for (const { circle, items: unit } of units) {
    const ids = unit.map((i) => i.id);
    const unclear = open.filter((o) => ids.includes(o.jobItemId!));
    // An item is told by its video: where that one is unclear, nothing is said of the item
    const lost = new Set(unclear.filter((o) => isVideo(o.fromPath) || isVideo(o.toPath)).map((o) => o.jobItemId!));
    const there = await deps.driveThere(unit[0]!.sourcePath);
    for (const o of unclear) {
      updateItem(db, o.jobItemId!, { error: msg("jobs_error_open", { file: o.fromPath, to: o.toPath }) });
      waiting.add(o.jobItemId!);
    }
    // Without the drive nothing is known of any of them
    if (unclear.length && !there) {
      for (const id of ids) waiting.add(id);
      continue;
    }
    // Where it is there, the others are put right; what lies under a parked name of a lost one is made visible
    for (const o of unclear) {
      if (lost.has(o.jobItemId!)) updateItem(db, o.jobItemId!, { state: "failed" });
      const shown = await unhide(o);
      if (shown) updateItem(db, o.jobItemId!, { error: msg("jobs_error_parkedElsewhere", { file: shown }) });
    }
    const known = unit.filter((i) => !lost.has(i.id));
    const noted = () => movesOfJob(db, jobId, true).filter((o) => ids.includes(o.jobItemId!));
    let ops = noted();
    const live = () => ops.filter((o) => !o.undoneAt);
    let state = await stateOfMoves(db, ops, known, unclear);
    // None of its files is to be found: unless the drive is there and they are gone for good, this waits
    if (state === "gone" && !there) {
      for (const id of ids) waiting.add(id);
      continue;
    }
    const half = state === "half" && (circle || undoing || unit[0]!.state !== "done");
    let left = new Map<number, Stuck>();
    if (failed || half || (await parkedFiles(live())).length) {
      if (state !== "done" || (await parkedFiles(live())).length) left = await rollBack(db, live());
      ops = noted();
      state = await stateOfMoves(db, ops, known, unclear);
    }
    const places = new Map<number, Place | undefined>();
    for (const item of known) places.set(item.id, (await placesOf(db, ops, item, unclear))[0]);
    // The drive may have gone since it was asked: what is not to be seen then says nothing
    const vanished = [...places.values()].includes("gone") && !(await deps.driveThere(unit[0]!.sourcePath));
    const unfinished =
      vanished ||
      openOperations(db, jobId).some((o) => ids.includes(o.jobItemId!) && !unclear.some((u) => u.id === o.id)) ||
      (await parkedFiles(live())).length > 0 ||
      [...left.values()].some((s) => s.again);
    for (const item of known) {
      const stuck = left.get(item.id);
      const video = places.get(item.id);
      if (unfinished) {
        waiting.add(item.id);
        if (stuck) updateItem(db, item.id, { error: stuck.error });
        if (!failed) continue;
      }
      if (video === "done") {
        updateItem(db, item.id, { state: "done", error: stuck?.error ?? (item.state === "done" ? item.error : null) });
      } else if (failed) updateItem(db, item.id, { state: "failed", error: stuck?.error ?? item.error ?? failed.why });
      else if (video === "back" && ops.some((o) => o.jobItemId === item.id)) {
        if (item.state === "done")
          updateItem(db, item.id, { state: undoing ? "undone" : "ready", approved: false, error: stuck?.error ?? null });
        else if (stuck) updateItem(db, item.id, { error: stuck.error });
      } else if (video === "half") updateItem(db, item.id, { state: "failed", error: stuck?.error ?? item.error });
      if (!unfinished) settled.push(item);
    }
    settled.push(...unit.filter((i) => lost.has(i.id)));
  }
  await followDisk(deps, jobId, settled);
  // Gone while the library was told: it is told again when the drive is back
  for (const item of settled) if (!(await deps.driveThere(item.sourcePath))) waiting.add(item.id);
  if (undoing && !waiting.size) {
    const back = new Set(allItems(db, jobId).flatMap((i) => (i.state === "undone" ? [i.id] : [])));
    if (back.size && listOperations(db, { jobId, limit: 100_000 }).every((o) => back.has(o.jobItemId!)))
      updateJob(db, jobId, { status: "undone" });
  }
  if (!failed && !waiting.size) unsettled(db, jobId, undefined);
  return waiting;
}

/** The library as the files of these items lie now: a row where one is, none where nothing is. */
async function followDisk({ db, renamed, driveThere }: SettleDeps, jobId: number, settled: JobItem[]) {
  if (!settled.length) return;
  const all = movesOfJob(db, jobId, true);
  const items = allItems(db, jobId).filter((i) => settled.some((s) => s.id === i.id));
  const paths = new Set<string>();
  const found: { item: JobItem; at: string }[] = [];
  for (const item of items) {
    if (!item.targetPath) continue;
    const own = all.filter((o) => o.jobItemId === item.id && (o.fromPath === item.sourcePath || isParked(o.fromPath)));
    const names = [item.sourcePath, item.targetPath, ...own.map((o) => o.toPath)];
    for (const name of names) if (!isParked(name)) paths.add(name);
    const op = own.findLast((o) => o.fromPath === item.sourcePath);
    if (!op) continue;
    for (const name of names)
      if (await holdsAt(db, own, op, name)) {
        found.push({ item, at: name });
        break;
      }
  }
  // The title these files are of, before any row goes
  const titles = [...paths].flatMap((p) => getLibraryFileByPath(db, p)?.titleId ?? []);
  const titleId = titles[0];
  // All together: told of one of them alone, the library would take away the row under its old name, which is another's
  renamed(found.filter((f) => f.at === f.item.targetPath && getLibraryFileByPath(db, f.at)?.jobItemId !== f.item.id).map((f) => f.item.id));
  // The library was told the size the item had: a new version has its own
  for (const { at } of found) {
    const stat = await lstatOf(at);
    if (stat) setFileSize(db, at, stat.size);
  }
  const ofJob = new Set(allItems(db, jobId).map((i) => i.id));
  for (const { item, at } of found) {
    const row = getLibraryFileByPath(db, at);
    if (at === item.targetPath || titleId === undefined || (row && !(row.jobItemId && ofJob.has(row.jobItemId)))) continue;
    const parsed = item.parsedJson;
    upsertLibraryFile(db, {
      titleId: row?.titleId ?? titleId,
      path: at,
      size: item.size,
      season: parsed?.season ?? null,
      episode: parsed?.episodes[0] ?? null,
      episodeEnd: parsed && parsed.episodes.length > 1 ? parsed.episodes.at(-1)! : null,
      quality: parsed?.release.resolution ?? null,
      jobItemId: null,
    });
  }
  // A drive that is not there has nothing: that is no reason to forget what is on it
  for (const p of paths) if (!(await lstatOf(p)) && (await driveThere(p))) removeLibraryFileByPath(db, p);
}

/** While set, files of the job are on their way, forth or back: it is looked at again until all is true. */
export function unsettled(db: Db, jobId: number, value: JobConfig["unsettled"]) {
  const config = getJob(db, jobId)?.config;
  if (!config) return;
  const { unsettled: _, ...rest } = config;
  updateJob(db, jobId, { config: value ? { ...rest, unsettled: value } : rest });
}
