import * as fs from "node:fs/promises";
import * as path from "node:path";
import { exists, isInside, isParked, onDisk, realpathOrName, recoverStep, removePartial, restoreInterrupted } from "@namarr/core";

import {
  allItems,
  getItem,
  getJob,
  inboxItems,
  inNewerJob,
  isRecordedBackup,
  type Job,
  type JobItem,
  jobTargetRoots,
  listWatchFolders,
  type Operation,
  openOperations,
  operationsOfItem,
  setOperation,
  updateItem,
  updateJob,
} from "@namarr/db";
import { unsettled } from "./decided.server.ts";
import { type JobServiceDeps, recordOperation } from "./job-common.server.ts";

// Jobs that a stop of the server interrupted: what is left of them, and what can go on.

/** How often a start goes on with the same job. */
export const MAX_RESUMES = 3;

const asked = new Map<string, Promise<boolean>>();
/**
 * Whether a file or folder is there; undefined: a dead network mount, which does not answer at all. Such a
 * question keeps a thread busy, so it is not asked again before it is answered.
 */
export async function isThere(file: string): Promise<boolean | undefined> {
  let answer = asked.get(file);
  if (!answer) {
    answer = exists(file)
      .catch(() => false)
      .finally(() => asked.delete(file));
    asked.set(file, answer);
  }
  return Promise.race([answer, new Promise<undefined>((resolve) => setTimeout(resolve, 2_000, undefined).unref())]);
}

/** What was still open: every file with a target, and its companions. */
export function openFiles(deps: JobServiceDeps, job: Job): { from: string; to: string }[] {
  return allItems(deps.db, job.id)
    .filter((i) => i.state === "ready" && !i.excluded && i.targetPath)
    .flatMap((i) => [{ from: i.sourcePath, to: i.targetPath! }, ...i.companions.filter((c) => c.to)]);
}

export async function isReachable(deps: JobServiceDeps, job: Job): Promise<boolean> {
  const { interrupted, step } = job.config;
  const running = interrupted === "executing";
  const files = running ? openFiles(deps, job) : [];
  if (await missingLibrary(job, files)) return false;
  for (const dir of new Set(files.map((f) => path.dirname(f.to)))) if ((await isThere(dir)) === undefined) return false;
  const sources = running ? files.map((f) => onDisk(f.from)) : job.sourcePaths;
  for (const file of sources) {
    const there = await isThere(file);
    if (there !== false) return there === true;
  }
  // Every source is gone: perhaps the last one was just moved
  if (!sources.length || (step && (await isThere(step.to)))) return true;
  // Deleted, or is their drive missing? An empty folder may be where it belongs
  for (const dir of new Set([...job.sourcePaths, ...sources.map((f) => path.dirname(f))]))
    if ((await isThere(dir)) && (await fs.readdir(dir).catch(() => [])).length) return true;
  return false;
}

/** Whether a library folder these files go to is not there. Which one a job needs is known once it is analysed. */
export async function missingLibrary(job: Job, files: { to: string }[]): Promise<boolean> {
  for (const root of jobTargetRoots(job.config)) if (files.some((f) => isInside(f.to, root)) && !(await isThere(root))) return true;
  return false;
}

/** Whether `resume` starts this job over: it had no result yet that a user could have worked with. */
export function startsOver(deps: JobServiceDeps, job: Job): boolean {
  const { interrupted, abandoned } = job.config;
  if (!interrupted || interrupted === "executing" || abandoned || job.kind === "manual") return false;
  const items = allItems(deps.db, job.id);
  const ids = items.map((i) => i.id);
  return !items.some((i) => i.state === "done") && !inboxItems(deps.db, ids).length;
}

/** Completes or takes back the file the server stopped at. */
export async function tidyUp(deps: JobServiceDeps, job: Job) {
  const { db, log } = deps;
  const { interrupted, step } = job.config;
  if (step) {
    const record = await recoverStep(step);
    const item = getItem(db, step.itemId);
    // All at once: a crash in between would add the file a second time
    db.transaction(() => {
      if (record && item) {
        // With names decided the move was noted before it happened: that note is closed, or `settle` looks at the disk
        const decided = Boolean(job.config.decided);
        const note = (o: Operation) => o.fromPath === record.from && o.toPath === record.to;
        const open = decided ? openOperations(db, job.id).find(note) : undefined;
        if (open) {
          const mtime = record.mtime === undefined ? null : Math.floor(record.mtime);
          setOperation(db, open.id, { inode: record.inode, size: record.size, mtime, executedAt: new Date(), undoneAt: null });
        } else if (!decided || !operationsOfItem(db, item.id).some(note)) recordOperation(deps, job.id, item.id, record);
        if (decided) unsettled(db, job.id, job.config.unsettled ?? "run");
        else if (job.kind === "manual" && !isParked(record.to) && !item.companions.some((c) => c.to))
          updateItem(db, item.id, { state: "done", targetPath: record.to });
      }
      tidied(deps, job.id);
    });
    if (record && item) log.info({ to: record.to }, "File of the last run added to the history");
    return;
  }
  if (interrupted === "executing") {
    // Interrupted under a version that did not note its steps
    for (const { from, to } of openFiles(deps, job)) {
      const target = path.join(await realpathOrName(path.dirname(to)), path.basename(to));
      if (await removePartial(from, target)) log.info({ to }, "Partial copy of the last run removed");
      const restored = await restoreInterrupted(from, target, (b) => isRecordedBackup(db, b));
      if (restored) log.info({ to }, "File that was being replaced put back");
    }
  }
  tidied(deps, job.id);
}

export function tidied(deps: JobServiceDeps, jobId: number) {
  const { interrupted: _, step: __, ...config } = getJob(deps.db, jobId)!.config;
  updateJob(deps.db, jobId, { config });
}

/** The files of an interrupted run that go on by themselves; undefined: there was none. */
export function openRun(deps: JobServiceDeps, job: Job): number[] {
  const { interrupted, running = [], alwaysReview, abandoned } = job.config;
  if (interrupted !== "executing" || job.kind === "manual" || abandoned || watchOff(deps, job)) return [];
  return allItems(deps.db, job.id)
    .filter((i) => running.includes(i.id) && (i.approved || !alwaysReview) && !takenWhileWaiting(deps, i))
    .map((i) => i.id);
}

/** The user switched the watch folder off: its files wait for them. */
export function watchOff(deps: JobServiceDeps, job: Job): boolean {
  return Boolean(job.watchFolderId && !listWatchFolders(deps.db).find((w) => w.id === job.watchFolderId)?.enabled);
}

/** While its job waited for a drive, a watch folder took the file. One that is moved already is only finished here. */
export function takenWhileWaiting(deps: JobServiceDeps, item: JobItem): boolean {
  return inNewerJob(deps.db, item) && !operationsOfItem(deps.db, item.id).length;
}
