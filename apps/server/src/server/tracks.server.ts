import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  exists,
  hasKeptAudio,
  mapLimit,
  msg,
  type OperationRecord,
  type ReplaceStep,
  recoverReplace,
  removeTracks,
  resolveInRoots,
  type Stretch,
  scanTracks,
  suggestRemoval,
  type TrackScan,
  writeChapters,
} from "@namarr/core";
import {
  allowedRoots,
  type Db,
  getLibraryFileById,
  getSettings,
  insertOperation,
  isBeingHandled,
  setFileSize,
  setTrackStep,
  trackSteps,
} from "@namarr/db";
import type { EventBus } from "./events.server.ts";
import { isThere } from "./job-recovery.server.ts";

/** Removes audio and subtitle tracks from videos of the library: one file at a time, in the file queue of the jobs. */

export type TrackPreview = {
  fileId: number;
  file: string;
} & ((Omit<TrackScan, "duration"> & { duration?: number; suggested: number[]; noKept?: boolean }) | { refused: string }); // `noKept`: no sound of the film is in a language to keep, which is why nothing is ticked

export type TrackChoice = { fileId: number; remove: number[]; seen: string };
/** Chapters for the opening and the end credits of a file (`intro.server.ts`): written anew the same way. */
export type ChapterChoice = { fileId: number; seen: string; chapters: { intro?: Stretch; credits?: Stretch } };
export type TaskKind = "tracks" | "chapters";

export type TrackTask = {
  id: number;
  kind: TaskKind;
  /** Counted together: all that was started while the queue was busy. */
  batch: number;
  fileId: number;
  file: string;
  state: "queued" | "running" | "done" | "failed" | "cancelled";
  /** 0 to 1. */
  progress: number;
  reason?: string;
  /** Bytes the new file is smaller; free only once the backup is deleted. */
  saved?: number;
};

type Deps = {
  db: Db;
  bus: EventBus;
  log: { info: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
  ffprobe: string;
  inFileQueue: <T>(work: () => Promise<T>) => Promise<T>;
  /** Before a file is replaced: what a rename left half done is settled (`JobService.settleFirst`). */
  settleFirst?: () => Promise<void>;
  /** The titles whose files changed: they are looked into again. */
  changed: (titleIds: number[]) => void;
  /** Tells the media servers. */
  refresh: () => Promise<void>;
  /** A file has chapters it did not have, or has them no longer (undo). */
  chaptersChanged?: (fileIds: number[]) => Promise<void>;
};

type Choice = TrackChoice | ChapterChoice;
const kindOf = (c: Choice): TaskKind => ("chapters" in c ? "chapters" : "tracks");

/** The credits ticked while the opening of the same file still waits: both are written. */
function joined(waiting: Choice, next: Choice): Choice {
  if (!("chapters" in waiting && "chapters" in next) || waiting.seen !== next.seen) return next;
  const { intro = waiting.chapters.intro, credits = waiting.chapters.credits } = next.chapters;
  return { ...next, chapters: { intro, credits } };
}

/**
 * A new version of a file (`replaceFile`) into the history, its size into the library, and nothing left to tidy up:
 * all at once. Subtitles with new times (`retime`) go this way too.
 */
export function recordNewVersion(db: Db, r: OperationRecord): void {
  db.transaction(() => {
    insertOperation(db, {
      action: r.action,
      fromPath: r.from,
      toPath: r.to,
      size: r.size,
      inode: r.inode,
      mtime: r.mtime === undefined ? null : Math.floor(r.mtime),
      backupPath: r.backup ?? null,
      removed: r.removed ?? null,
      digest: r.digest ?? null,
      shift: r.shift ?? null,
      createdDirs: [],
      executedAt: new Date(),
    });
    setFileSize(db, r.to, r.size);
    setTrackStep(db, r.to, undefined);
  });
}

const runs = (command: string) =>
  new Promise<boolean>((resolve) => execFile(command, ["-version"], { timeout: 30_000 }, (err) => resolve(!err)));

/** Finished files that are still listed. */
const KEEP_DONE = 500;
const REPORT_MS = 500;

export class TracksService {
  private tasks: (TrackTask & { choice: Choice; abort: AbortController })[] = [];
  private lastId = 0;
  private lastBatch = 0;

  constructor(private readonly deps: Deps) {}

  private get tools() {
    return { ffprobe: this.deps.ffprobe };
  }

  /** Only what the library knows, and only while it lies in a folder of the settings. */
  private async fileOf(fileId: number): Promise<{ path: string; titleId: number }> {
    const { db } = this.deps;
    const row = getLibraryFileById(db, fileId);
    if (!row) throw new Error(msg("tracks_refused_gone"));
    await resolveInRoots(row.path, allowedRoots(getSettings(db)));
    if (isBeingHandled(db, row.path)) throw new Error(msg("tracks_refused_busy"));
    return row;
  }

  private found: Promise<boolean> | undefined;

  /** ffprobe is there. Once found it stays; a missing one is looked for again. */
  available(): Promise<boolean> {
    this.found ??= runs(this.deps.ffprobe).then((there) => {
      if (!there) this.found = undefined;
      return there;
    });
    return this.found;
  }

  /** What could be removed from these files, and what is suggested. Changes nothing. */
  preview(fileIds: number[]): Promise<TrackPreview[]> {
    const keep = getSettings(this.deps.db).keepLanguages ?? [];
    return mapLimit(fileIds, 2, async (fileId): Promise<TrackPreview> => {
      // Named even when it is refused
      const row = getLibraryFileById(this.deps.db, fileId);
      const file = row ? path.basename(row.path) : "";
      try {
        const found = await this.fileOf(fileId);
        const scan = await scanTracks(found.path, this.tools);
        const noKept = keep.length > 0 && !hasKeptAudio(scan.tracks, keep);
        return { fileId, file, ...scan, suggested: suggestRemoval(scan.tracks, keep), noKept };
      } catch (e) {
        return { fileId, file, refused: (e as Error).message };
      }
    });
  }

  list(): TrackTask[] {
    return this.tasks.map(({ choice: _, abort: __, ...task }) => task);
  }

  private emit() {
    this.deps.bus.emit({ type: "tracks.progress" });
  }

  /**
   * Queues the files; returns at once. A new choice for one that waits replaces the old one; for the one that is being
   * written it is refused, and says so. What is started while others are open belongs to their batch.
   */
  start(choices: Choice[]): TrackTask[] {
    const open = this.tasks.find((t) => t.state === "queued" || t.state === "running");
    const batch = open?.batch ?? ++this.lastBatch;
    for (const choice of choices) {
      const kind = kindOf(choice);
      const before = this.tasks.find((t) => t.fileId === choice.fileId && (t.state === "queued" || t.state === "running"));
      // One of the other kind stays: what was looked at is not what would come after it
      if (before?.state === "queued" && before.kind === kind) {
        before.choice = joined(before.choice, choice);
        continue;
      }
      const row = getLibraryFileById(this.deps.db, choice.fileId);
      const task = {
        id: ++this.lastId,
        kind,
        batch,
        fileId: choice.fileId,
        file: row ? path.basename(row.path) : "",
        state: "queued" as "queued" | "failed",
        progress: 0,
        choice,
        abort: new AbortController(),
        reason: undefined as string | undefined,
      };
      if (before) {
        Object.assign(task, { state: "failed", reason: msg("tracks_refused_busy") });
        this.tasks.push(task);
        continue;
      }
      this.tasks = this.tasks.filter((t) => t.fileId !== choice.fileId);
      this.tasks.push(task);
      void this.deps.inFileQueue(() => this.run(task)).catch((err) => this.deps.log.error({ err }, "Tracks could not be removed"));
    }
    const finished = this.tasks.filter((t) => t.state !== "queued" && t.state !== "running");
    const old = new Set(finished.slice(0, Math.max(0, finished.length - KEEP_DONE)));
    this.tasks = this.tasks.filter((t) => !old.has(t));
    this.emit();
    return this.list();
  }

  /** Finished ones leave the list, for every page and after a reload too. */
  hide(ids: number[]): void {
    this.tasks = this.tasks.filter((t) => !ids.includes(t.id) || t.state === "queued" || t.state === "running");
    this.emit();
  }

  /** All that wait or run, or these. The running one stops at once; its file stays as it was. */
  cancel(ids?: number[]): void {
    for (const task of this.tasks) {
      if (ids && !ids.includes(task.id)) continue;
      if (task.state === "queued") task.state = "cancelled";
      task.abort.abort();
    }
    this.emit();
  }

  stop(): void {
    this.cancel();
  }

  private async run(task: TracksService["tasks"][number]): Promise<void> {
    if (task.state !== "queued") return;
    const { db, log } = this.deps;
    task.state = "running";
    this.emit();
    let file: string | undefined;
    let reported = 0;
    try {
      await this.tidy();
      await this.deps.settleFirst?.();
      const found = await this.fileOf(task.fileId);
      file = found.path;
      const before = getLibraryFileById(db, task.fileId)!.size;
      const marked = task.kind === "chapters" ? { chapters: true } : {};
      const { choice } = task;
      const options = {
        seen: choice.seen,
        tools: this.tools,
        signal: task.abort.signal,
        onPart: (part: string) => setTrackStep(db, found.path, { file: found.path, part, ...marked }),
        onStep: (step: ReplaceStep) => setTrackStep(db, found.path, { ...step, ...marked }),
        onProgress: (share: number) => {
          task.progress = share;
          if (Date.now() - reported < REPORT_MS) return;
          reported = Date.now();
          this.emit();
        },
      };
      const record =
        "chapters" in choice
          ? await writeChapters(found.path, { ...options, ...choice.chapters })
          : await removeTracks(found.path, { ...options, remove: choice.remove });
      recordNewVersion(this.deps.db, record);
      // Before the page hears that it is done, and asks what the file has now
      if (task.kind === "chapters") await this.deps.chaptersChanged?.([task.fileId]);
      Object.assign(task, { state: "done", progress: 1, saved: before - record.size });
      log.info({ file: record.to, saved: before - record.size }, task.kind === "chapters" ? "Chapters written" : "Tracks removed");
      this.deps.changed([found.titleId]);
    } catch (e) {
      Object.assign(task, { state: task.abort.signal.aborted ? "cancelled" : "failed", reason: (e as Error).message });
      // The same as after a crash: whatever is left of it goes, and a finished swap gets into the history
      if (file) await this.tidy().catch((err) => log.error({ err }, "Left over of a removal stays for now"));
    }
    this.emit();
    // Once for a whole season
    if (!this.tasks.some((t) => t.state === "queued") && this.tasks.some((t) => t.state === "done"))
      void this.deps.refresh().catch((err) => log.error({ err }, "Refresh failed"));
  }

  /** After a crash, a full or a lost drive: see `recoverReplace`. In the file queue only. */
  async tidy(): Promise<void> {
    const { db, log } = this.deps;
    for (const step of trackSteps(db)) {
      // A drive that hangs or is not there: it waits
      if ((await isThere(path.dirname(step.file))) !== true) continue;
      try {
        const { done, record: found } = await recoverReplace(step);
        const record = found && step.chapters ? { ...found, action: "chapters" as const } : found;
        if (record) {
          recordNewVersion(this.deps.db, record);
          log.info({ file: record.to }, "New version from before the stop added to the history");
        } else if (done && !(await exists(step.part))) setTrackStep(db, step.file, undefined);
      } catch (err) {
        log.error({ err, file: step.file }, "Left over of a removal could not be tidied up");
      }
    }
  }

  /** At the start and now and then. */
  recover(): Promise<void> {
    if (!trackSteps(this.deps.db).length) return Promise.resolve();
    return this.deps.inFileQueue(() => this.tidy());
  }

  /** Undo put old versions back: the library reads them again, and no result says they are written anew. */
  async reread(files: string[]): Promise<void> {
    this.tasks = this.tasks.filter((t) => t.state !== "done" || !files.includes(getLibraryFileById(this.deps.db, t.fileId)?.path ?? ""));
    this.emit();
    const titles = new Set<number>();
    const ids: number[] = [];
    for (const file of files) {
      const st = await fs.stat(file).catch(() => undefined);
      const row = st && setFileSize(this.deps.db, file, st.size);
      if (row) titles.add(row.titleId);
      if (row) ids.push(row.id);
    }
    if (titles.size) this.deps.changed([...titles]);
    await this.deps.chaptersChanged?.(ids);
  }
}
