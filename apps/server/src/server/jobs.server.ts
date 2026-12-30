import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type Action,
  type AlbumFile,
  ASSUMED,
  assignParts,
  assignTracks,
  buildPreviewPaced,
  type ConflictPolicy,
  circleBreakers,
  circleGroups,
  cleanupEmptyDirs,
  DOUBLE_EPISODE,
  EPISODE_NOT_FOUND,
  type ExecuteOptions,
  entryParsed,
  executeOperation,
  exists,
  type FileMeta,
  folderOf,
  isInside,
  isNewVersion,
  isNfoWrite,
  isParked,
  isUnchanged,
  type MatchResult,
  type MetadataProvider,
  mapLimit,
  matchAll,
  msg,
  needsMetadata,
  type OperationRecord,
  type OperationResult,
  type OperationStep,
  onDisk,
  orderMoves,
  originalOf,
  overridePattern,
  type Parsed,
  type PlannedOperation,
  pacer,
  packedIn,
  parkedName,
  parse,
  parseTrack,
  pathKey,
  putBack,
  type RuleError,
  realpathOrName,
  resolveEpisodes,
  resolveInRoots,
  type ScannedFile,
  scan,
  seasonFacts,
  type UnpackSource,
  undoOperation,
} from "@namarr/core";
import {
  addToInbox,
  allItems,
  allowedRoots,
  broughtBy,
  countItemsByState,
  createJob,
  type Db,
  deleteItems,
  type FileVersion,
  findRuleSet,
  getItem,
  getJob,
  getLibraryTitle,
  getSettings,
  type InterruptedJob,
  inboxItems,
  inNewerJob,
  insertItems,
  insertOperation,
  isSameState,
  isSetAside,
  itemsIn,
  type Job,
  type JobConfig,
  type JobItem,
  type JobKind,
  jobsWithFailedSource,
  knownFiles,
  listDownloads,
  listOperations,
  listOverrides,
  listWatchFolders,
  liveOperations,
  markQuasarrDownloadImported,
  markUndone,
  movedOn,
  nfoWritingsAt,
  type Operation,
  openOperations,
  operationsOfItem,
  placedByNamarr,
  type QuasarrDownloadRow,
  type Replacement,
  removeFromInbox,
  resolveTargets,
  retimesOf,
  retimesSince,
  saveOverride,
  setStep,
  tagsSince,
  takenByOtherJob,
  updateItem,
  updateJob,
  updatePreviews,
} from "@namarr/db";
import { deleteBackups } from "./backups.server.ts";
import { decidedMatches } from "./content-check.server.ts";
import {
  circlesIn,
  closeNoted,
  itemMoves,
  jobsToSettle,
  moveNoted,
  movesOfJob,
  parkedFiles,
  redoNoted,
  type SettleDeps,
  settle,
  stateOfMoves,
  undoNoted,
  unsettled,
} from "./decided.server.ts";
import { friendlyError } from "./friendly-error.server.ts";
import { AlbumCache, albumsDue, planAlbums } from "./job-album.server.ts";
import {
  ALWAYS_REVIEW,
  BUSY,
  CHOSEN,
  cleanupStop,
  driveThere,
  FS_CONCURRENCY,
  fetchedFor,
  hasTwin,
  inboxEntry,
  isDoubtReason,
  isNote,
  isNoteReason,
  isOtherPartReason,
  isSubtitleOf,
  isVideo,
  JOB_BUSY,
  JOB_NOT_FOUND,
  JOB_WAITS,
  JobError,
  type JobServiceDeps,
  Leaving,
  movesOf,
  NO_MATCH,
  NO_PROVIDER,
  recordOperation,
  replacesFiles,
  type StoredMatch,
  type TargetPatch,
  titleOf,
  toRecord,
} from "./job-common.server.ts";
import { judged, markDoubts, measureRunningTimes, NUMBERED, seasonAround, type Unread } from "./job-doubts.server.ts";
import { askFiles } from "./job-evidence.server.ts";
import { listener } from "./job-listen.server.ts";
import { probeMissing, probeMusic, probeOnce, qualityOfFile } from "./job-media.server.ts";
import {
  isOfOtherPart,
  isOtherPart,
  loadDetailsFor,
  loadMetadata,
  markExisting,
  markOtherParts,
  previewConfig,
  resolveTargetFolders,
  toInput,
} from "./job-preview.server.ts";
import {
  isReachable,
  isThere,
  MAX_RESUMES,
  missingLibrary,
  openFiles,
  openRun,
  startsOver,
  takenWhileWaiting,
  tidyUp,
  watchOff,
} from "./job-recovery.server.ts";
import { loadCovers, previewTags, recoverTags, restoreFromHistory, wantsTags, writeItemTags } from "./job-tags.server.ts";
import { planThemes, themesDue } from "./job-theme.server.ts";
import { type ArchiveNote, EMPTY_ARCHIVE, packedFiles } from "./job-unpack.server.ts";
import { afterExecution, afterInbox, afterUndo, type InboxEntry, type JobSummary } from "./notify.server.ts";
import { fileContradictsHint } from "./quasarr.server.ts";
import { ruleError } from "./rule-problem.server.ts";
import { byteReporter } from "./transfer.server.ts";
import { downloadHint, wishClaims } from "./wishes.server.ts";

export {
  cleanupStop,
  inboxEntry,
  JOB_BUSY,
  JOB_NOT_FOUND,
  JOB_WAITS,
  JobError,
  NO_PROVIDER,
  type TargetPatch,
} from "./job-common.server.ts";

/** How often a watch job whose files could not be read is tried again: for about half an hour. */
const MAX_RETRIES = 6;
const RETRY_AFTER_MS = 30_000;

/** How often a preview starts again because something changed under it. */
const MAX_ROUNDS = 20;

/** Counts every row written so far. */
const writes = (db: Db) => (db.$client.query("SELECT total_changes() AS n").get() as { n: number }).n;

/** What a file was taken to be when the user agreed to replace another with it. */
const matchKey = (item: JobItem) => {
  const match = item.matchJson;
  return [match?.best?.provider, match?.best?.id, ...(match?.episodes.map((e) => `${e.season}x${e.episode}`) ?? [])].join("|");
};

const holds = (consent: Replacement, item: JobItem) =>
  item.sourcePath === consent.from && matchKey(item) === consent.match && item.overrideTarget === consent.target && !item.excluded;

/** What the name of a file rests on besides the settings of its job. */
const choices = (i: JobItem) => JSON.stringify([i.matchJson, i.overrideTarget, i.excluded, i.approved]);

type Queue = "analysis" | "files" | "archives";

/** Files written to the database in one go. */
const CHUNK = 500;

type UndoTarget = {
  jobId?: number;
  itemIds?: number[];
  operationIds?: number[];
  since?: Date;
  /**
   * With `operationIds`: nothing else is touched but `along`, what belongs to those files (`belongingTo`). What would
   * take anything else is refused.
   */
  only?: boolean;
  along?: number[];
};
/** By operation: how the unpacked file looked, and the result (`Unpacker.compare`). */
type Compared = Map<number, { before: string; unchanged: Error | (() => Promise<void>) }>;

const stateOf = (file: string): Promise<string | undefined> =>
  fs.lstat(file).then(
    (st) => [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(),
    () => undefined,
  );

/** Nothing of a download is still needed where it was: skipped, failed and waiting files are, samples are not. */
const isAllPlaced = (items: JobItem[]) => {
  const isPlaced = (i: JobItem) => i.state === "done" && !i.error;
  const nameOf = (file: string) => path.basename(file).normalize("NFC").toLowerCase();
  const placed = items.filter(isPlaced);
  // An archive that lay unpacked next to it: this very video was taken, complete, and with it what belongs to it
  const isTaken = (i: JobItem) =>
    i.reasons.includes(msg("unpack_reason_present")) &&
    placed.some(
      (p) =>
        p.size === i.size &&
        nameOf(p.sourcePath) === nameOf(i.sourcePath) &&
        i.companions.every((c) => p.companions.some((own) => own.to && nameOf(own.from) === nameOf(c.from))),
    );
  return (
    placed.length > 0 &&
    items.every((i) => isPlaced(i) || (i.state === "skipped" && ((i.parsedJson as Parsed | null)?.sample || isTaken(i))))
  );
};

/** Whether a finished file still lies in the download, renamed where it was: it would go when the download is deleted. */
async function isResultInside(sources: string[], items: JobItem[]): Promise<boolean> {
  const files = new Set(items.flatMap((i) => [i.sourcePath, ...i.companions.map((c) => c.from)].map(onDisk)));
  // A download that is a single file: whatever is next to it may belong to it
  const folders = await Promise.all(sources.map((s) => realpathOrName(files.has(s) ? path.dirname(s) : s)));
  const done = items.filter((i) => i.state === "done");
  for (const to of done.flatMap((i) => [i.targetPath, ...i.companions.map((c) => c.to)])) {
    if (!to) continue;
    const real = await realpathOrName(to);
    if (folders.some((f) => isInside(real, f))) return true;
  }
  return false;
}

/**
 * Runs the job pipeline (scan → parse → match → preview → execute → undo) in the server process.
 * Long work never runs inside a server function: functions enqueue and return the job id.
 * Two queues, one job at a time in each: file operations on the same disks gain nothing from
 * parallelism, but a preview need not wait until a large film is copied.
 */
export class JobService {
  private queues: Record<Queue, Promise<unknown>> = {
    analysis: Promise.resolve(),
    files: Promise.resolve(),
    archives: Promise.resolve(),
  };
  private readonly stopping = new AbortController();
  private readonly aborts = new Map<number, AbortController>();
  private readonly metaCache = new Map<string, FileMeta>();
  /** Work on files that runs or waits. */
  private changing = 0;
  /** Files whose running time could not be read, by item. */
  private readonly unread = new Map<number, Unread>();
  private readonly albumCache = new AlbumCache();

  constructor(private readonly deps: JobServiceDeps) {}

  private settings() {
    return getSettings(this.deps.db);
  }

  /** `files`: everything that changes files, one after another. `analysis`: scan and match. `archives`: see `undo`. */
  private serial<T>(queue: Queue, work: () => Promise<T>): Promise<T> {
    const run = this.queues[queue].then(work);
    if (queue !== "analysis") {
      this.changing++;
      const done = () => void this.changing--;
      void run.then(done, done);
    }
    this.queues[queue] = run.catch((e) => this.deps.log.error({ err: e }, "Job failed"));
    return run;
  }

  /** A rename, copy, undo or other change of files is under way. */
  busy(): boolean {
    return this.changing > 0;
  }

  /** For what changes files outside of a job. */
  inFileQueue<T>(work: () => Promise<T>): Promise<T> {
    return this.serial("files", work);
  }

  private enqueue<T>(queue: "analysis" | "files", jobId: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    this.aborts.set(jobId, controller);
    return this.serial(queue, () => work(controller.signal)).finally(() => {
      // The analysis of a watch job hands over to the file queue: that run has a controller of its own.
      if (this.aborts.get(jobId) === controller) this.aborts.delete(jobId);
    });
  }

  /** Previews and items of a job that is scanning, matching or executing are not editable. */
  private assertIdle(job: Job) {
    if (BUSY.includes(job.status)) throw new JobError(JOB_BUSY);
  }

  /**
   * After waiting for a metadata source: a retry that only started leaves the user's choice alone, but a file
   * that got another match, is being renamed or already is, must not be changed any more.
   */
  private assertUnchanged(item: JobItem) {
    const now = getItem(this.deps.db, item.id);
    const running = getJob(this.deps.db, item.jobId)?.status === "executing";
    const other = now?.state === "done" || now?.excluded !== item.excluded;
    if (running || other || JSON.stringify(now?.matchJson) !== JSON.stringify(item.matchJson)) throw new JobError(JOB_BUSY);
  }

  /** Waits until everything queued so far has finished (tests, shutdown). */
  async idle(): Promise<void> {
    let seen: typeof this.queues;
    do {
      seen = { ...this.queues };
      await Promise.all(Object.values(seen));
      // An analysis may have queued its files meanwhile
    } while ((Object.keys(seen) as Queue[]).some((q) => seen[q] !== this.queues[q]));
  }

  /** The server stops: nothing is tried again, and no undo goes on comparing a large file. */
  stop() {
    this.stopping.abort();
  }

  cancel(jobId: number): boolean {
    const c = this.aborts.get(jobId);
    c?.abort();
    return Boolean(c);
  }

  private notifyLog = (text: string, detail?: string) => this.deps.log.error(detail ? { detail } : {}, text);

  /** Nobody waits for it, and a rejection nobody catches would end the process. */
  private inBackground(work: Promise<unknown>) {
    work.catch((err) => this.deps.log.error({ err }, "Notification failed"));
  }

  private progress(job: Pick<Job, "id">, status: Job["status"], done: number, total: number) {
    updateJob(this.deps.db, job.id, { status, progressDone: done, progressTotal: total });
    this.deps.bus.emit({ type: "job.progress", jobId: job.id, status, done, total });
  }

  // ---------- after a restart ----------

  /** Jobs that found out only while they went on that their library is not there. */
  private late: InterruptedJob[] = [];

  /**
   * Goes on with what a restart interrupted, before the watch folders start. Every job first gets its half
   * done file tidied up; watch and hook jobs then continue, a job of the workbench waits for its user.
   * Returns the jobs whose files or library cannot be reached yet (a drive that is mounted later), to try again.
   */
  async resume(interrupted: InterruptedJob[]): Promise<InterruptedJob[]> {
    const { db, log } = this.deps;
    const waiting: InterruptedJob[] = [];
    const reachable: InterruptedJob[] = [];
    for (const old of [...interrupted, ...this.late.splice(0)]) {
      const job = getJob(db, old.id);
      // Dealt with when the user started it
      if (!job?.config.interrupted) continue;
      // It may be the very job the server stops at. Marked before any wait: the watch folders look for this
      if (job.kind !== "manual" && !job.config.abandoned && (job.config.resumed ?? 0) >= MAX_RESUMES) {
        updateJob(db, job.id, { config: { ...job.config, abandoned: true } });
        log.error({ jobId: job.id }, "Interrupted again and again, not continued");
      }
      (!BUSY.includes(job.status) && (await isReachable(this.deps, job)) ? reachable : waiting).push(old);
    }
    // In the file queue, and all before the first one goes on: nothing may be tidied up under a running job
    await this.serial("files", async () => {
      await recoverTags(this.deps);
      for (const old of reachable) {
        const job = getJob(db, old.id);
        if (!job?.config.interrupted) continue;
        if (BUSY.includes(job.status)) {
          waiting.push(old);
          continue;
        }
        try {
          await tidyUp(this.deps, job);
          if (job.kind !== "manual" && !job.config.abandoned) this.resumeJob(job.id, job.config.interrupted);
        } catch (err) {
          log.error({ err, jobId: old.id }, "Interrupted job could not continue");
        }
      }
      await this.takeBack();
      for (const { id } of waiting) {
        const job = getJob(db, id);
        const step = job?.config.step;
        // The old file of the library does not have to wait for the drive of the downloads
        if (!step || BUSY.includes(job.status) || !(await isThere(path.dirname(step.to)))) continue;
        const back = await putBack(step).catch((err) => log.error({ err, jobId: id }, "Replaced file could not be put back"));
        if (back) log.info({ to: step.to }, "File that was being replaced put back");
      }
    });
    return waiting;
  }

  /** Interrupted files that do not run along go into the inbox. Returns those that are moved already: they are only finished. */
  private leftOver(job: Job, chosen: number[]): number[] {
    const { interrupted, running = [] } = job.config;
    if (interrupted !== "executing") return [];
    const open = allItems(this.deps.db, job.id).filter(
      (i) => i.state === "ready" && !i.excluded && i.targetPath && running.includes(i.id) && !chosen.includes(i.id),
    );
    const moved = open.filter((i) => operationsOfItem(this.deps.db, i.id).length);
    const parked = open.filter((i) => !moved.includes(i) && !takenWhileWaiting(this.deps, i));
    for (const item of parked) this.park(item, job);
    if (parked.length) this.deps.bus.emit({ type: "inbox.added", itemIds: parked.map((i) => i.id) });
    return moved.map((i) => i.id);
  }

  private resumeJob(id: number, was: InterruptedJob["status"]) {
    const { db, log } = this.deps;
    const job = getJob(db, id)!;
    const { running = [], ...rest } = job.config;
    const config: JobConfig = { ...rest, resumed: (rest.resumed ?? 0) + 1, alwaysReview: rest.alwaysReview || watchOff(this.deps, job) };
    const items = allItems(db, id);
    const inInbox = new Set(
      inboxItems(
        db,
        items.map((i) => i.id),
      ).map((e) => e.item.id),
    );
    const again = { config, error: null, finishedAt: null };
    log.info({ jobId: id }, "Interrupted job continues");

    if (was !== "executing" && !inInbox.size && !items.some((i) => i.state === "done")) {
      deleteItems(db, id);
      updateJob(db, id, { ...again, status: "pending", progressDone: 0, progressTotal: 0 });
      void this.enqueue("analysis", id, (signal) => this.analyze(id, signal)).catch(() => {});
      return;
    }
    const run: number[] = [];
    const parked: number[] = [];
    for (const item of items) {
      if (item.state !== "ready" || item.excluded || !item.targetPath) continue;
      if (takenWhileWaiting(this.deps, item)) continue;
      const chosen = was === "executing" && running.includes(item.id);
      const moved = operationsOfItem(db, item.id).length > 0;
      if (moved || (chosen && (item.approved || !config.alwaysReview))) run.push(item.id);
      else if (chosen || inInbox.has(item.id)) {
        this.park(item, { ...job, config });
        parked.push(item.id);
      }
    }
    updateJob(db, id, { ...again, status: items.some((i) => i.state === "done") ? "done" : "ready" });
    if (parked.length) this.deps.bus.emit({ type: "inbox.added", itemIds: parked });
    if (run.length) this.runQueued(id, run);
  }

  // ---------- create & analyze ----------

  /** Creates a job and queues scan + match. Returns immediately. */
  async create(input: { paths: string[]; config: JobConfig; kind?: JobKind; watchFolderId?: number | null }): Promise<Job> {
    const settings = this.settings();
    const resolved: string[] = [];
    // A copy: the caller's config object stays as it was.
    const config: JobConfig = { ...input.config };
    for (const p of input.paths) {
      const real = await resolveInRoots(p, allowedRoots(settings));
      resolved.push(real);
      // The scan finds them below the real folder, a watch folder may have seen them through a link
      config.files = config.files?.map((f) => (f === p || f.startsWith(p + path.sep) ? real + f.slice(p.length) : f));
    }
    if (config.targetRoot) config.targetRoot = await resolveInRoots(config.targetRoot, allowedRoots(settings));
    config.targets = await resolveTargetFolders(config.targets, allowedRoots(settings));
    const job = createJob(this.deps.db, {
      sourcePaths: resolved,
      config,
      kind: input.kind ?? "manual",
      watchFolderId: input.watchFolderId ?? null,
    });
    void this.enqueue("analysis", job.id, (signal) => this.analyze(job.id, signal)).catch(() => {});
    return job;
  }

  /** Nobody reports the files of a watch job a second time, and a drive can be gone for a moment. */
  private tryAgain(jobId: number) {
    const { db, log, retryAfterMs = RETRY_AFTER_MS } = this.deps;
    const retried = getJob(db, jobId)?.config.retried ?? 0;
    if (retried >= MAX_RETRIES || this.stopping.signal.aborted) return;
    // Now: they would count as taken after a restart
    deleteItems(db, jobId);
    setTimeout(
      () => {
        const job = getJob(db, jobId);
        if (this.stopping.signal.aborted || job?.status !== "failed" || watchOff(this.deps, job)) return;
        log.info({ jobId }, "Watch job is tried again");
        const config: JobConfig = { ...job.config, retried: retried + 1 };
        updateJob(db, jobId, { config, status: "pending", error: null, finishedAt: null, progressDone: 0, progressTotal: 0 });
        void this.enqueue("analysis", jobId, (signal) => this.analyze(jobId, signal)).catch(() => {});
      },
      retryAfterMs * 2 ** retried,
    ).unref();
  }

  private async analyze(jobId: number, signal: AbortSignal): Promise<void> {
    const { db } = this.deps;
    const job = getJob(db, jobId);
    if (!job) return;
    try {
      this.progress(job, "scanning", 0, 0);
      const mode = job.config.mode;
      const music = mode !== "rules" && job.config.media === "music";
      const files: ScannedFile[] = [];
      const probe = probeOnce(this.deps.probe);
      const parsed: Parsed[] = [];
      const loose = new Set<string>();
      const notes: ArchiveNote[] = [];
      const only = job.config.files && new Set(job.config.files);
      const breathe = pacer();
      // What a download is to replace waits to be compared: the download client's hook and watch folders leave it
      const claim =
        (job.kind === "watch" || job.kind === "hook") && !job.config.wish ? await wishClaims(db, this.deps.mapQuasarrPath) : undefined;
      const asked: QuasarrDownloadRow[] = [];
      const held = async (file: string) => {
        const found = await claim?.(file);
        if (found?.kind === "ask") asked.push(found.download);
        return found?.kind === "hold";
      };
      for (const root of job.sourcePaths) {
        const result = await scan(root, {
          mode: mode === "rules" ? "all" : "media",
          media: music ? "music" : "video",
          recursive: job.config.recursive ?? true,
          signal,
        });
        const rootIsFile = (await fs.stat(root)).isFile();
        // A watch folder can flush a release folder twice while its files finish one by one: the
        // second job takes only what no job has yet (with copy the first files are still there).
        const known = new Map<string, number>();
        if (job.kind === "watch" && !rootIsFile)
          for (const f of knownFiles(db, root)) known.set(f.path, Math.max(known.get(f.path) ?? 0, f.since.getTime()));
        // Named by the watch folder and another file since then: the same release loaded once more. Jobs have whole seconds.
        const isNewer = async (file: string, since: number) =>
          only !== undefined && ((await fs.stat(file).catch(() => undefined))?.ctimeMs ?? 0) > since + 1000;
        for (const f of result.files) {
          // Still being written, for all the watch folder knows; it reports the file when it is complete
          if (only && !only.has(f.path)) continue;
          const since = known.get(f.path);
          if (since !== undefined && !(await isNewer(f.path, since))) continue;
          // What an earlier run put into this folder; a file that was named itself is meant
          if (
            job.kind !== "manual" &&
            !rootIsFile &&
            placedByNamarr(db, f.path, { size: f.size, mtimeMs: f.mtime.getTime() }, job.watchFolderId)
          )
            continue;
          await breathe();
          // While this job waited for its drive, a watch folder took the file
          if ((job.config.resumed || job.config.retried) && inNewerJob(db, { jobId, sourcePath: f.path })) continue;
          if (await held(f.path)) continue;
          files.push(f);
          if (music) {
            // A file given on its own is a release of one track; the tags are read below, with ffprobe.
            if (rootIsFile) loose.add(f.path);
            parsed.push(parseTrack(f.path, { loose: rootIsFile }));
            continue;
          }
          // The source folder's own name is context too: "Severance.S02.German.DL-GRP/204.mkv".
          // The check of one title names its files one by one: read them as the check of their folder would
          const folder = job.config.titleCheck === undefined ? undefined : job.config.targets?.movie;
          parsed.push(
            parse(
              folder
                ? path.join(path.basename(folder), path.relative(folder, f.path))
                : rootIsFile
                  ? path.join(path.basename(path.dirname(f.path)), f.relative)
                  : path.join(path.basename(root), f.relative),
            ),
          );
        }
        if (!job.config.unpack || mode === "rules" || signal.aborted) continue;
        const packed = await packedFiles(this.deps, job, root, signal);
        for (const { file, parsed: name } of packed.files) {
          if (await held(file.path)) continue;
          files.push(file);
          parsed.push(name);
        }
        notes.push(...packed.notes);
      }
      // Said only when there is nothing else to show
      const empty = files.length || job.kind === "watch";
      const shown = notes.filter((n) => !empty || n.reasons[0] !== EMPTY_ARCHIVE);
      if (signal.aborted) return this.finishCancelled(job);
      const scanProgress = (done: number, total: number) => this.progress(job, "scanning", done, total);
      if (asked.length) this.waitForUser(job, asked, files);
      if (music) await probeMusic(this.deps, files, parsed, loose, { signal, onProgress: scanProgress });
      else if (mode !== "rules") {
        assignParts(parsed);
        await probeMissing({ ...this.deps, probe }, files, parsed, { signal, onProgress: scanProgress });
      }
      if (signal.aborted) return this.finishCancelled(job);

      const rows: JobItem[] = [];
      for (let from = 0; from < files.length; from += CHUNK) {
        const chunk = files.slice(from, from + CHUNK).map((f, i) => ({
          jobId,
          sourcePath: f.path,
          size: f.size,
          parsedJson: parsed[from + i],
          companions: f.companions.map((c) => ({ from: c.path, to: "", suffix: c.suffix })),
          state: "parsed" as const,
        }));
        rows.push(...insertItems(db, chunk));
        await breathe();
      }
      insertItems(
        db,
        shown.map((n) => ({ jobId, ...n })),
      );

      let matches = new Map<string, MatchResult>();
      if (mode !== "rules") {
        this.progress(job, "matching", 0, files.length);
        const { results, error } = await this.match(
          job,
          rows.map((r, i) => ({ key: String(r.id), parsed: parsed[i]!, file: r.sourcePath })),
          { signal, probe },
          (done, total) => this.progress(job, "matching", Math.round((done / total) * files.length), files.length),
        );
        matches = results;
        // In the workbench someone is looking: a source that answers nothing at all is shown as the error.
        if (job.kind === "manual" && error !== undefined && [...results.values()].every((r) => r.sourceFailed)) throw error;
        if (signal.aborted) return this.finishCancelled(job);
        for (let from = 0; from < rows.length; from += CHUNK) {
          db.transaction(() => {
            for (const r of rows.slice(from, from + CHUNK))
              updateItem(db, r.id, { matchJson: matches.get(String(r.id)) ?? null, state: "matched" });
          });
          await breathe();
        }
        if (signal.aborted) return this.finishCancelled(job);
      }

      this.progress(job, "previewing", 0, files.length);
      await this.computePreview(
        jobId,
        undefined,
        undefined,
        1,
        (done, total) => {
          // 100 % is only reached when the job transitions to "ready"
          const capped = total > 0 ? Math.min(done, total - 1) : 0;
          this.progress(job, "previewing", capped, total);
        },
        probe,
      );
      // The source may have taken its time for the details
      if (signal.aborted) return this.finishCancelled(job);
      const counts = countItemsByState(db, jobId);
      this.progress(job, "ready", files.length, files.length);
      this.deps.log.info({ jobId, files: files.length, counts }, "Job analysed");
      if (job.config.check) this.deps.onCheckDone?.(jobId);

      // Watch folders, download-client hooks and Quasarr imports run on their own: sure matches go through.
      // What is to replace a file of the library waits for the user to compare the two.
      if (job.kind !== "manual" && !job.config.wish) this.autoProcess(jobId);
    } catch (e) {
      // A rule that cannot run: nobody is looking, so say which one. Trying again would only say it again.
      const ruled = job.kind !== "manual" && (e as Error).name === "RuleError" ? (e as RuleError) : undefined;
      const error = ruled ? ruleError(this.ruleNameOf(job), ruled.ruleIndex + 1, ruled.message) : (e as Error).message;
      updateJob(db, jobId, { status: "failed", error, finishedAt: new Date() });
      this.deps.bus.emit({ type: "job.progress", jobId, status: "failed", done: 0, total: 0 });
      if (job.kind === "watch" && !signal.aborted && !ruled) this.tryAgain(jobId);
      throw e;
    }
  }

  private ruleNameOf(job: Job): string {
    const folder = listWatchFolders(this.deps.db).find((w) => w.id === job.watchFolderId);
    return findRuleSet(this.settings(), folder?.options.ruleSet)?.name ?? "–";
  }

  /** Matches files with the job's source; `error` is the first one of a source that did not answer. */
  private async match(
    job: Job,
    inputs: { key: string; parsed: Parsed; file: string }[],
    asking: { signal: AbortSignal; probe: JobServiceDeps["probe"] },
    onProgress?: (done: number, total: number) => void,
  ) {
    const settings = this.settings();
    const hint = job.config.hint;
    const provider = this.deps.provider(settings, {
      series: hint?.kind === "series" ? hint.provider : job.config.provider,
      movies: hint?.kind === "movie" ? hint.provider : undefined,
      media: job.config.media,
    });
    if (!provider) {
      if (job.kind === "manual") throw new JobError(NO_PROVIDER);
      // Nobody is looking at a watch job: its files wait in the inbox until a key is set.
      const none: MatchResult = { episodes: [], alternatives: [], confidence: 0, reasons: [NO_PROVIDER], sourceFailed: true };
      return { results: new Map(inputs.map((i) => [i.key, { ...none }])), error: undefined };
    }

    // Stage 4: Quasarr import jobs carry the searched title/episode so matching does not depend on the filename.
    // If the filename clearly contradicts the hint, the file is routed to the inbox (low confidence).
    if (hint) {
      const language = job.config.language ?? settings.language;
      const hintedCandidate = await provider.details(hint.kind, hint.externalId, { language }).catch(() => undefined);
      if (hintedCandidate) {
        const allEpisodes =
          hint.kind === "series" ? await provider.episodes(hint.externalId, { language, order: job.config.order }).catch(() => []) : [];
        const results = new Map<string, MatchResult>();
        for (const input of inputs) {
          const contradicts = fileContradictsHint(input.file, hint);
          let matchedEpisodes: import("@namarr/core").EpisodeInfo[] = [];
          if (hint.kind === "series") {
            const season = input.parsed.season ?? hint.season;
            const epNums = input.parsed.episodes.length ? input.parsed.episodes : hint.episode !== undefined ? [hint.episode] : [];
            if (season !== undefined && epNums.length) {
              matchedEpisodes = epNums.map(
                (ep) =>
                  allEpisodes.find((e) => e.season === season && e.episode === ep) ?? {
                    season,
                    episode: ep,
                  },
              );
            }
          }
          results.set(input.key, {
            best: hintedCandidate,
            episodes: matchedEpisodes,
            ...(hint.kind === "series" ? seasonFacts(input.parsed, matchedEpisodes, allEpisodes, input.file) : {}),
            alternatives: [],
            confidence: contradicts ? 0.4 : 0.95,
            reasons: contradicts ? ["Filename contradicts expected Quasarr download"] : [],
          });
        }
        onProgress?.(inputs.length, inputs.length);
        return { results, error: undefined };
      }
    }

    let error: unknown;
    const { decided } = job.config;
    // Decided before the job began: nothing to match
    const open = decided ? inputs.filter((i) => !decided[i.file]) : inputs;
    const results = await matchAll(open, provider, {
      language: job.config.language ?? settings.language,
      order: job.config.order,
      overrides: listOverrides(this.deps.db),
      listen: job.config.media === "music" ? listener(this.deps, job, new Map(open.map((i) => [i.key, i.file])), asking.signal) : undefined,
      onProgress,
      onError: (e, title) => {
        error ??= e;
        this.deps.log.error({ err: e, jobId: job.id, title }, "Metadata source did not answer");
      },
    });
    if (job.config.media !== "music") await askFiles({ ...this.deps, probe: asking.probe }, job, open, results, provider, asking.signal);
    if (decided) {
      const language = job.config.language ?? settings.language;
      const chosen = await decidedMatches(this.deps, settings, inputs, decided, { language, order: job.config.order });
      for (const [key, match] of chosen) results.set(key, match);
    }
    return { results, error };
  }

  /**
   * Looks up the inbox files again whose source did not answer (`sourceFailed`, `detailsFailed`); sure matches then run
   * like after the first analysis. Returns how many still wait for the source.
   */
  async retryUnavailable(): Promise<number> {
    const { db } = this.deps;
    let waiting = 0;
    for (const jobId of jobsWithFailedSource(db)) {
      const job = getJob(db, jobId);
      if (!job || BUSY.includes(job.status) || job.config.interrupted) continue;
      const count = await this.enqueue("analysis", jobId, (signal) => this.rematch(jobId, signal)).catch(() => undefined);
      waiting += count ?? 0;
    }
    return waiting;
  }

  private async rematch(jobId: number, signal: AbortSignal): Promise<number> {
    const { db, bus } = this.deps;
    const job = getJob(db, jobId);
    // Meanwhile approved, changed or running: leave it alone.
    if (!job || BUSY.includes(job.status) || job.config.interrupted) return 0;
    // The user switched the watch folder off: its files wait for them.
    if (job.watchFolderId && !listWatchFolders(db).find((w) => w.id === job.watchFolderId)?.enabled) return 0;
    const waiting = () => allItems(db, jobId).filter((i) => i.state === "needs_review");
    const open = () => waiting().filter((i) => (i.matchJson as StoredMatch | null)?.sourceFailed);
    const noDetails = () => waiting().filter((i) => !i.targetPath && (i.matchJson as StoredMatch | null)?.detailsFailed);
    const items = open();
    // Their match stands, perhaps chosen by hand: only the preview asks for the details again
    const matched = noDetails().map((i) => i.id);
    const total = items.length + matched.length;
    if (!total) return 0;
    const { status, progressDone, progressTotal } = job;
    // Busy meanwhile, so that nobody changes a file under the new match.
    this.progress(job, "matching", 0, total);
    let answered: number[] = [];
    try {
      const inputs = items.map((i) => ({ key: String(i.id), parsed: i.parsedJson as Parsed, file: i.sourcePath }));
      const asking = { signal, probe: probeOnce(this.deps.probe) };
      const results = inputs.length ? (await this.match(job, inputs, asking)).results : new Map<string, MatchResult>();
      if (signal.aborted) return total;
      // The source took its time: the folder may be paused or deleted by now.
      const now = getJob(db, jobId)!;
      if (now.watchFolderId && !listWatchFolders(db).find((w) => w.id === now.watchFolderId)?.enabled) return 0;
      job.config = now.config;
      // Only what still waits: meanwhile the user may have chosen a match by hand.
      for (const item of open()) {
        const match = results.get(String(item.id));
        if (!match || match.sourceFailed) continue;
        // An approval given without a match does not count for this one.
        updateItem(db, item.id, { matchJson: match, approved: false });
        answered.push(item.id);
      }
      const again = new Set([...answered, ...matched]);
      if (again.size) await this.computePreview(jobId, undefined, again);
      const still = new Set(noDetails().map((i) => i.id));
      for (const id of answered) if (still.has(id)) this.park(getItem(db, id)!, job);
      answered = [...again].filter((id) => !still.has(id));
    } finally {
      // Unless an undo set another status meanwhile
      if (getJob(db, jobId)?.status === "matching") this.progress(job, status, progressDone, progressTotal);
    }
    const run: number[] = [];
    for (const id of answered) {
      const item = getItem(db, id)!;
      const byHand = (item.matchJson as StoredMatch | null)?.reasons.includes(CHOSEN) && !item.approved;
      if (item.state === "ready" && !job.config.alwaysReview && !signal.aborted && !byHand) {
        run.push(id);
        removeFromInbox(db, id);
      } else this.park(item, job);
    }
    if (answered.length) bus.emit({ type: "inbox.added", itemIds: answered });
    if (run.length) this.runQueued(jobId, run);
    return total - answered.length;
  }

  /** Why a file waits, as the inbox says it. */
  private inboxReason(reasons: string[], job: Job): string {
    // Without any match, that AcoustID could not help comes first on purpose
    const first = reasons.includes(NO_MATCH) ? reasons[0] : reasons.find((r) => !isNoteReason(r));
    const reason = first ?? msg("jobs_reason_belowThreshold");
    return job.config.alwaysReview ? (first ? `${ALWAYS_REVIEW}: ${reason}` : ALWAYS_REVIEW) : reason;
  }

  /** A doubt comes and goes with the other files of the season: the inbox must not keep saying an old one. */
  private refreshInbox(job: Job, items: JobItem[], updates: { id: number; values: { reasons?: string[] } }[]) {
    const { db } = this.deps;
    const before = new Map(items.map((i) => [i.id, i]));
    const changed = updates.filter(({ id, values }) => [...(values.reasons ?? []), ...before.get(id)!.reasons].some(isDoubtReason));
    const waiting = new Set(
      inboxItems(
        db,
        changed.map((c) => c.id),
      ).map((e) => e.item.id),
    );
    for (const { id, values } of changed) if (waiting.has(id)) addToInbox(db, id, this.inboxReason(values.reasons!, job));
  }

  /** Puts a file into the inbox and returns the reason shown there. */
  private park(item: JobItem, job: Job): string {
    const shown = this.inboxReason(item.reasons, job);
    addToInbox(this.deps.db, item.id, shown);
    updateItem(this.deps.db, item.id, { state: "needs_review" });
    return shown;
  }

  /** Hands sure matches to the file queue without waiting for them; errors end up in the log and the job. */
  private runQueued(jobId: number, itemIds?: number[]) {
    void this.executeNow(jobId, { itemIds, auto: true }).catch(() => {});
  }

  private finishCancelled(job: Job) {
    updateJob(this.deps.db, job.id, { status: "cancelled", finishedAt: new Date() });
    this.deps.bus.emit({ type: "job.progress", jobId: job.id, status: "cancelled", done: 0, total: 0 });
  }

  /**
   * Files of a wish that nothing else would show: never silently left out, and never moved by themselves. A download
   * that did not get through and was never read joins the comparison; anything else waits for approval.
   */
  private waitForUser(job: Job, asked: QuasarrDownloadRow[], files: ScannedFile[]) {
    const { db, log } = this.deps;
    const dl = asked[0]!;
    const hint = downloadHint(dl, (dl.titleId ? getLibraryTitle(db, dl.titleId) : undefined) ?? dl.wish!);
    // Another film next to it is no file of that download: then nothing joins the comparison
    const compare =
      !dl.importedJobId &&
      !dl.wish!.dismissed &&
      asked.length === files.length &&
      asked.every((d) => d.id === dl.id) &&
      !files.some((f) => fileContradictsHint(f.path, hint));
    job.config = {
      ...job.config,
      autoThreshold: undefined,
      alwaysReview: true,
      ...(compare ? { wish: { downloadId: dl.id }, conflictPolicy: "skip", hint } : {}),
    };
    updateJob(db, job.id, { config: job.config });
    if (compare) markQuasarrDownloadImported(db, dl.id, job.id);
    const where = compare ? "shown for comparison in 'could be better'" : "waits for approval";
    log.info({ jobId: job.id, downloadId: dl.id }, `Files of a download asked for in 'could be better': nothing runs, ${where}`);
  }

  /** Watch jobs: sure matches go through, the rest waits in the inbox. */
  private autoProcess(jobId: number) {
    const { db } = this.deps;
    const job = getJob(db, jobId)!;
    const always = job.config.alwaysReview === true;
    const review: number[] = [];
    const entries: InboxEntry[] = [];
    let ready = 0;
    for (const item of allItems(db, jobId)) {
      if (item.state === "ready" && !always) {
        ready++;
        continue;
      }
      if (item.state !== "needs_review" && item.state !== "ready") continue;
      const inboxReason = this.park(item, job);
      review.push(item.id);
      entries.push(inboxEntry(item, inboxReason));
    }
    if (review.length) {
      this.deps.bus.emit({ type: "inbox.added", itemIds: review });
      const notify = this.deps.notifyInbox ?? ((s, sum) => afterInbox(s, sum, this.notifyLog));
      this.inBackground(notify(getSettings(db), { jobId, source: job.sourcePaths.join(", "), items: entries }));
    }
    if (ready) this.runQueued(jobId);
  }

  // ---------- preview ----------

  /** Recomputes targets from stored parse and match results, without matching again. */
  async recompute(jobId: number, patch?: TargetPatch) {
    const job = getJob(this.deps.db, jobId);
    if (!job) throw new JobError(JOB_NOT_FOUND);
    this.assertIdle(job);
    // Asked for the preview as such, not for a change of it: what could not be read is read again
    if (!patch) {
      for (const { id } of allItems(this.deps.db, jobId)) this.unread.delete(id);
      this.albumCache.forget(jobId);
    }
    return this.computePreview(jobId, patch && { ...patch, order: ++this.patches });
  }

  /** Counts the changes of template, rules and target, in the order they were asked for. */
  private patches = 0;
  /** Per job, which change set a key last. */
  private readonly patchedBy = new Map<number, Map<string, number>>();

  /** After a change of these files by hand. */
  private previewAfter(jobId: number, itemIds: Iterable<number>) {
    return this.computePreview(jobId, undefined, undefined, 1, undefined, undefined, new Set(itemIds));
  }

  private async computePreview(
    jobId: number,
    change?: TargetPatch & { order: number },
    only?: Set<number>,
    round = 1,
    onProgress?: (done: number, total: number) => void,
    /** What the analysis read already is not read again. */
    probe = this.deps.probe,
    /**
     * A change of these files by hand: a failed one among the others that keeps its names stays failed, with its
     * reason. Without it the preview is computed anew for all of them, and a failed file has its turn again.
     */
    acted?: ReadonlySet<number>,
  ): Promise<ReturnType<typeof countItemsByState>> {
    const { db } = this.deps;
    let job = getJob(db, jobId);
    if (!job) throw new JobError(JOB_NOT_FOUND);
    const again = () => {
      if (round >= MAX_ROUNDS) throw new JobError(JOB_BUSY);
      return this.computePreview(jobId, change, only, round + 1, onProgress, probe, acted);
    };
    job = this.dropStaleConsent(job);
    const { order = 0, ...asked } = change ?? {};
    // An older change that waited for the source does not undo a newer one
    const patch: TargetPatch | undefined =
      change && Object.fromEntries(Object.entries(asked).filter(([key]) => (this.patchedBy.get(jobId)?.get(key) ?? 0) < order));
    const stored = JSON.stringify(job.config);
    if (patch) {
      const { targetRoot, targets, ...rest } = patch;
      const config: JobConfig = { ...job.config, ...rest };
      const settings = this.settings();
      if (targetRoot === null) delete config.targetRoot;
      else if (targetRoot !== undefined) config.targetRoot = await resolveInRoots(targetRoot, allowedRoots(settings));
      // "library": the library folders by kind (the watch folder's, else the defaults); null: none, in place.
      if (targets === null) delete config.targets;
      else if (targets === "library") {
        const watchId = job.watchFolderId;
        const watch = watchId ? listWatchFolders(db).find((w) => w.id === watchId) : undefined;
        const { movie, series, music } = resolveTargets(settings, watch?.targets);
        config.targets = await resolveTargetFolders({ movie, series, music }, allowedRoots(settings));
      }
      // Saved with the names it gives, below: a broken template must not stand next to the names of the last one
      job = { ...job, config };
    }
    // Undone files are back at their source and can be renamed again.
    const open = () => allItems(db, jobId).filter((i) => i.state !== "done" && !isNote(i));
    let items = open();
    const total = items.length;
    let detailsRan = false;
    if (job.config.mode !== "rules") {
      const loaded = await loadDetailsFor(
        this.deps,
        job,
        items,
        onProgress && total
          ? (done, detailTotal) => {
              detailsRan = true;
              onProgress(Math.round((done / detailTotal) * total * 0.7), total);
            }
          : undefined,
      );
      // A match chosen meanwhile has details of its own
      if (loaded?.changed) return again();
      if (loaded) {
        detailsRan = true;
        const before = new Map(items.map((i) => [i.id, i]));
        items = open();
        // Taken in again meanwhile: nobody asked for its details
        if (items.some((i) => before.get(i.id)?.excluded !== i.excluded || before.get(i.id)?.overrideTarget !== i.overrideTarget))
          return again();
      }
    }
    // Reading takes up to half of what is left of the way
    const from = detailsRan ? 0.7 : 0;
    let read = false;
    if (judged(job))
      await measureRunningTimes({ db, probe }, allItems(db, jobId), {
        failed: this.unread,
        // The analysis that runs; there is none for a change by hand
        signal: this.aborts.get(jobId)?.signal,
        onProgress:
          onProgress && total
            ? (done, n) => {
                read = true;
                onProgress(Math.round((from + ((1 - from) / 2) * (done / n)) * total), total);
              }
            : undefined,
      });
    // Read anew: the running times are with the files now
    const wanted = new Set(items.map((i) => i.id));
    items = open().filter((i) => wanted.has(i.id));
    const written = writes(db);
    const inputs = await mapLimit(items, FS_CONCURRENCY, (i) => toInput(i));
    if (job.config.mode !== "media" && needsMetadata(job.config.rules ?? [])) await loadMetadata(this.deps, this.metaCache, inputs);
    const base = Math.round(total * (read ? from + (1 - from) / 2 : from));
    const span = total - base;
    const preview = await buildPreviewPaced(
      inputs,
      previewConfig(job.config),
      onProgress && total ? (done, n) => onProgress(base + Math.round((done / n) * span), total) : undefined,
    );
    await markExisting(preview, job.config.action, Boolean(job.config.decided));
    const outdated = markDoubts(job, preview, items, allItems(db, jobId), this.unread);
    if (replacesFiles(job.config.conflictPolicy)) for (const id of await markOtherParts(db, preview, items)) outdated.add(id);
    const changed: number[] = [];
    const current = db.transaction(() => {
      // Other rules or another target meanwhile: these names belong to neither
      const now = getJob(db, jobId);
      // A run that began meanwhile takes the names that were on screen at the click
      if (now?.status === "executing") throw new JobError(JOB_BUSY);
      if (JSON.stringify(now?.config) !== stored) return false;
      // The same for a file that was changed by hand. Reading them all again is only needed when anything was written.
      if (writes(db) !== written) {
        const fresh = new Map(allItems(db, jobId).map((i) => [i.id, i]));
        if (items.some((i) => fresh.has(i.id) && fresh.get(i.id)!.state !== "done" && choices(fresh.get(i.id)!) !== choices(i)))
          return false;
      }
      if (patch) {
        updateJob(db, jobId, { config: job.config });
        const by = this.patchedBy.get(jobId) ?? new Map<string, number>();
        for (const key of Object.keys(patch)) by.set(key, order);
        this.patchedBy.set(jobId, by);
      }
      // Renamed since the look at the disk began: that is final.
      const done = itemsIn(db, jobId, "done");
      const updates: Parameters<typeof updatePreviews>[1] = [];
      preview.forEach((p, i) => {
        const item = items[i]!;
        if ((only && !only.has(item.id)) || done.has(item.id)) return;
        if (outdated.has(item.id)) updateItem(db, item.id, { approved: false });
        const own = item.companions.filter((c) => !c.album);
        const next = {
          targetPath: p.target ?? null,
          state: p.state === "parsed" ? ("needs_review" as const) : p.state,
          confidence: p.confidence,
          reasons: [...p.reasons, ...item.reasons.filter((r) => r.includes('"jobs_reason_playlistNames"'))],
          conflict: p.conflict ?? null,
          companions: [...p.companions.map((c, k) => ({ ...c, suffix: own[k]?.suffix })), ...item.companions.filter((c) => c.album)],
        };
        // Every template keystroke in the workbench recomputes: write and announce only what moved.
        const before = {
          targetPath: item.targetPath,
          state: item.state,
          confidence: item.confidence,
          reasons: item.reasons,
          conflict: item.conflict,
          companions: item.companions,
        };
        const names = (v: typeof before) => JSON.stringify([v.targetPath, v.companions.map((c) => c.to)]);
        if (acted && !acted.has(item.id) && item.state === "failed" && names(next) === names(before)) next.state = "failed";
        if (JSON.stringify(next) === JSON.stringify(before)) return;
        updates.push({ id: item.id, values: next });
        changed.push(item.id);
      });
      updatePreviews(db, updates);
      this.refreshInbox(job, items, updates);
      return true;
    });
    if (!current) return again();
    changed.push(...(await planAlbums(db, jobId, this.settings(), { cache: this.albumCache, preview: true })));
    changed.push(...(await planThemes(db, jobId, this.settings(), { preview: true })));
    if (changed.length) this.deps.bus.emit({ type: "item.updated", jobId, itemIds: changed });
    return countItemsByState(db, jobId);
  }

  /**
   * What the rules of the files of a preview can read: dates, and with `meta` what lies inside them (EXIF, tags).
   * The page that edits a rule shows the new names from this while typing.
   */
  async fileFacts(jobId: number, { meta, limit }: { meta?: boolean; limit?: number } = {}) {
    const { db } = this.deps;
    if (!getJob(db, jobId)) throw new JobError(JOB_NOT_FOUND);
    const items = allItems(db, jobId)
      .filter((i) => i.state !== "done" && !isNote(i) && !i.excluded)
      .slice(0, limit);
    const inputs = await mapLimit(items, FS_CONCURRENCY, (i) => toInput(i));
    if (meta) await loadMetadata(this.deps, this.metaCache, inputs);
    return inputs.map((input, i) => ({
      id: items[i]!.id,
      path: items[i]!.sourcePath,
      mtime: input.file.mtime,
      birthtime: input.file.birthtime,
      meta: input.meta,
    }));
  }

  // ---------- manual corrections ----------

  /** Choose another match, set a target by hand, or exclude the file. */
  async updateItem(
    itemId: number,
    change: {
      match?: { id: string; kind: "movie" | "series" | "album" };
      targetPath?: string | null;
      excluded?: boolean;
      remember?: boolean;
      approve?: boolean;
      /** Other episodes of the series the file is matched with. */
      episodes?: { season: number; episode: number }[];
    },
  ) {
    const { db } = this.deps;
    const item = getItem(db, itemId);
    if (!item) throw new JobError(msg("jobs_error_fileNotFound"));
    if (item.state === "done") throw new JobError(msg("jobs_error_alreadyRenamed"));
    const job = getJob(db, item.jobId)!;
    this.assertIdle(job);
    const values: Parameters<typeof updateItem>[2] = {};
    if (isNote(item)) {
      if (change.excluded === undefined) throw new JobError(item.reasons[0] ?? msg("unpack_error_damaged"));
      return updateItem(db, itemId, { excluded: change.excluded, state: change.excluded ? "skipped" : "needs_review" })!;
    }

    if (change.match) {
      const settings = this.settings();
      const provider = this.deps.provider(settings, {
        series: job.config.provider,
        media: change.match.kind === "album" ? "music" : undefined,
      });
      if (!provider) throw new JobError(NO_PROVIDER);
      if (change.match.kind === "album") {
        if (!(item.parsedJson as Parsed | null)?.music) throw new JobError(msg("jobs_error_notMusic"));
        return this.chooseAlbum(item, job, provider, change.match.id, change);
      }
      const matchFor = await this.chosenMatch(provider, { ...change.match, kind: change.match.kind }, settings.language, job.config.order);
      const parsed = item.parsedJson as Parsed;
      const match = matchFor(item);
      const best = match.best!;
      values.matchJson = match;
      const pattern = overridePattern(parsed);
      if (change.remember && pattern) {
        saveOverride(db, { pattern, provider: best.provider, externalId: best.id, title: titleOf(best), seasonOffset: 0 });
      }
    }
    if (change.episodes) {
      values.matchJson = await this.chosenEpisodes(item, job, change.episodes);
      // Said by hand, like a title chosen by hand
      values.approved = true;
    }
    Object.assign(values, await this.itemChanges(item, job, change));
    this.assertUnchanged(item);
    updateItem(db, itemId, values);
    await this.previewAfter(item.jobId, [itemId]);
    return getItem(db, itemId)!;
  }

  /** The match the user chose, for any file of that title: details and episodes are loaded once. */
  private async chosenMatch(
    provider: MetadataProvider,
    chosen: { id: string; kind: "movie" | "series" },
    language: string,
    order: JobConfig["order"],
  ) {
    const best = await provider.details(chosen.kind, chosen.id, { language });
    const list = best.kind === "series" ? await provider.episodes(best.id, { language, order }) : [];
    return (item: JobItem): StoredMatch => {
      const parsed = entryParsed(best, item.parsedJson as Parsed);
      const episodes = best.kind === "series" ? resolveEpisodes(parsed, list) : [];
      // Chosen by hand is the title; what the numbers and names say about it stays as doubtful as before
      const unlisted = best.kind === "series" && episodes.length < parsed.episodes.length;
      return {
        best,
        episodes,
        ...(best.kind === "series" ? seasonFacts(parsed, episodes, list, item.sourcePath) : {}),
        alternatives: (item.matchJson as StoredMatch | null)?.alternatives ?? [],
        confidence: 1,
        reasons: unlisted ? [CHOSEN, EPISODE_NOT_FOUND] : [CHOSEN],
        overridden: true,
      };
    };
  }

  /** The match of the file with these episodes of its series, as the source names them. */
  private async chosenEpisodes(item: JobItem, job: Job, chosen: { season: number; episode: number }[]): Promise<StoredMatch> {
    const match = item.matchJson as StoredMatch | null;
    const best = match?.best;
    if (!match || best?.kind !== "series") throw new JobError(msg("jobs_error_fileNotFound"));
    const settings = this.settings();
    const provider = this.deps.provider(settings, { series: best.provider as JobConfig["provider"] });
    if (!provider) throw new JobError(NO_PROVIDER);
    const list = await provider.episodes(best.id, { language: job.config.language ?? settings.language, order: job.config.order });
    const episodes = chosen.map((c) => {
      const found = list.find((e) => e.season === c.season && e.episode === c.episode);
      if (!found) throw new JobError(msg("jobs_error_episodeUnknown"));
      return found;
    });
    return { ...match, episodes, confidence: 1, reasons: [CHOSEN], otherTitle: undefined, overridden: true };
  }

  /**
   * One title for several files of a preview, chosen at their group. They are approved: the user just said what
   * they are. `remember` keeps the choice for these file names.
   */
  async chooseMatch(
    jobId: number,
    itemIds: number[],
    chosen: { id: string; kind: "movie" | "series" | "album" },
    remember?: boolean,
  ): Promise<void> {
    const { db } = this.deps;
    const job = getJob(db, jobId);
    if (!job) throw new JobError(JOB_NOT_FOUND);
    this.assertIdle(job);
    const asked = new Set(itemIds);
    const items = allItems(db, jobId).filter((i) => asked.has(i.id) && i.state !== "done" && !isNote(i));
    if (!items.length) return;
    const settings = this.settings();
    const provider = this.deps.provider(settings, {
      series: job.config.provider,
      media: chosen.kind === "album" ? "music" : undefined,
    });
    if (!provider) throw new JobError(NO_PROVIDER);
    if (chosen.kind === "album") {
      // One file stands for its album folder
      const folders = new Map<string, JobItem>();
      for (const item of items) {
        const music = (item.parsedJson as Parsed | null)?.music;
        if (!music) throw new JobError(msg("jobs_error_notMusic"));
        const alone = music.loose || (item.matchJson as StoredMatch | null)?.alone;
        folders.set(alone ? `#${item.id}` : (music.folder ?? `#${item.id}`), item);
      }
      for (const item of folders.values())
        await this.chooseAlbum(item, job, provider, chosen.id, { remember, approve: true, excluded: false });
      return;
    }
    const matchFor = await this.chosenMatch(provider, { id: chosen.id, kind: chosen.kind }, settings.language, job.config.order);
    for (const item of items) this.assertUnchanged(item);
    db.transaction(() => {
      for (const item of items) updateItem(db, item.id, { matchJson: matchFor(item), approved: true, overrideTarget: null });
    });
    const pattern = overridePattern(items[0]!.parsedJson as Parsed);
    const best = matchFor(items[0]!).best!;
    if (remember && pattern)
      saveOverride(db, { pattern, provider: best.provider, externalId: best.id, title: titleOf(best), seasonOffset: 0 });
    await this.previewAfter(jobId, asked);
  }

  /**
   * Numbers a season whose files each hold as many episodes, in their order: file 1 is E01E02, file 2 E03E04. A proposal
   * in the preview, which the user approves like any other doubtful match.
   */
  async numberInOrder(jobId: number, itemId: number): Promise<void> {
    const { db } = this.deps;
    const job = getJob(db, jobId);
    if (!job) throw new JobError(JOB_NOT_FOUND);
    this.assertIdle(job);
    const season = seasonAround(db, jobId, itemId);
    const times = season?.times;
    if (!season || !times) throw new JobError(msg("jobs_error_changed"));
    const settings = this.settings();
    const { best } = season.items[0]!.match;
    const provider = this.deps.provider(settings, { series: best.provider as JobConfig["provider"] });
    if (!provider) throw new JobError(NO_PROVIDER);
    const list = (
      await provider.episodes(best.id, {
        season: season.season,
        language: job.config.language ?? settings.language,
        order: job.config.order,
      })
    )
      .filter((e) => e.season === season.season)
      .sort((a, b) => a.episode - b.episode);
    if (list.length !== times * season.items.length) throw new JobError(msg("jobs_error_changed"));
    const ordered = [...season.items].sort(
      (a, b) =>
        a.parsed.episodes[0]! - b.parsed.episodes[0]! || a.item.sourcePath.localeCompare(b.item.sourcePath, undefined, { numeric: true }),
    );
    for (const { item } of ordered) this.assertUnchanged(item);
    db.transaction(() => {
      ordered.forEach(({ item, match }, i) => {
        updateItem(db, item.id, {
          approved: false,
          matchJson: {
            ...match,
            episodes: list.slice(i * times, (i + 1) * times),
            confidence: Math.min(match.confidence, ASSUMED),
            reasons: [NUMBERED, DOUBLE_EPISODE],
            otherTitle: undefined,
            overridden: true,
          },
        });
      });
    });
    await this.previewAfter(
      jobId,
      ordered.map((o) => o.item.id),
    );
  }

  /** Inbox files by job, without the ones already renamed; throws when one of the jobs is busy. */
  private byIdleJob(itemIds: number[]): Map<Job, JobItem[]> {
    const { db } = this.deps;
    const jobs = new Map<number, Job>();
    const out = new Map<Job, JobItem[]>();
    for (const id of itemIds) {
      const item = getItem(db, id);
      if (!item || item.state === "done") continue;
      let job = jobs.get(item.jobId);
      if (!job) {
        job = getJob(db, item.jobId)!;
        this.assertIdle(job);
        jobs.set(job.id, job);
        out.set(job, []);
      }
      out.get(job)!.push(item);
    }
    return out;
  }

  /** One chosen match for several inbox files; they stay there with their new names until approved. */
  async assign(itemIds: number[], chosen: { id: string; kind: "movie" | "series" | "album" }, remember?: boolean): Promise<void> {
    const { db } = this.deps;
    const settings = this.settings();
    // Ignored meanwhile (another tab): that decision stays.
    const waiting = new Set(inboxItems(db, itemIds).map((e) => e.item.id));
    for (const [job, all] of this.byIdleJob(itemIds)) {
      const items = all.filter((i) => waiting.has(i.id) && !i.excluded && !isNote(i));
      if (!items.length) continue;
      // Right after its own change: while the next folder waits for the source, these may be approved and renamed.
      const parkAgain = (changed: JobItem[]) => {
        const still = inboxItems(
          db,
          changed.map((c) => c.id),
        );
        for (const { id } of still.map((e) => e.item)) {
          const now = getItem(db, id)!;
          if (now.state !== "done" && !now.excluded) this.park(now, { ...job, config: { ...job.config, alwaysReview: false } });
        }
      };
      const provider = this.deps.provider(settings, {
        series: job.config.provider,
        media: chosen.kind === "album" ? "music" : undefined,
      });
      if (!provider) throw new JobError(NO_PROVIDER);
      if (chosen.kind === "album") {
        // One file stands for its album folder.
        const folders = new Map<string, JobItem[]>();
        for (const item of items) {
          const music = (item.parsedJson as Parsed | null)?.music;
          if (!music) throw new JobError(msg("jobs_error_notMusic"));
          const alone = music.loose || (item.matchJson as StoredMatch | null)?.alone;
          const folder = alone ? `#${item.id}` : (music.folder ?? `#${item.id}`);
          folders.set(folder, [...(folders.get(folder) ?? []), item]);
        }
        for (const files of folders.values()) {
          await this.chooseAlbum(files[0]!, job, provider, chosen.id, { remember });
          parkAgain(files);
        }
      } else {
        const matchFor = await this.chosenMatch(provider, { id: chosen.id, kind: chosen.kind }, settings.language, job.config.order);
        for (const item of items) this.assertUnchanged(item);
        db.transaction(() => {
          for (const item of items) updateItem(db, item.id, { matchJson: matchFor(item), overrideTarget: null });
        });
        const pattern = overridePattern(items[0]!.parsedJson as Parsed);
        const best = matchFor(items[0]!).best!;
        if (remember && pattern)
          saveOverride(db, { pattern, provider: best.provider, externalId: best.id, title: titleOf(best), seasonOffset: 0 });
        await this.previewAfter(
          job.id,
          items.map((i) => i.id),
        );
        parkAgain(items);
      }
    }
    this.deps.bus.emit({ type: "inbox.added", itemIds });
  }

  /** Takes files out of the inbox and leaves them where they are, or puts ignored ones back. */
  async ignore(itemIds: number[], ignored: boolean): Promise<number> {
    const { db } = this.deps;
    const waiting = new Set(inboxItems(db, itemIds).map((e) => e.item.id));
    const chosen = [...this.byIdleJob(itemIds)]
      .map(([job, all]) => ({ job, items: all.filter((i) => (ignored ? waiting.has(i.id) : i.excluded && !waiting.has(i.id))) }))
      .filter(({ items }) => items.length);
    // All jobs at once, before the first preview: until its turn came, a later job could start and move the files.
    db.transaction(() => {
      for (const item of chosen.flatMap((c) => c.items)) {
        updateItem(db, item.id, ignored ? { excluded: true, state: "skipped" } : { excluded: false });
        if (ignored) removeFromInbox(db, item.id);
      }
    });
    let changed = 0;
    for (const { job, items } of chosen) {
      await this.previewAfter(
        job.id,
        items.map((i) => i.id),
      );
      if (!ignored) for (const { id } of items) this.park(getItem(db, id)!, job);
      changed += items.length;
    }
    if (changed) this.deps.bus.emit({ type: "inbox.added", itemIds });
    return changed;
  }

  /**
   * Another release for an album: it holds for every file of the album folder (they are one release),
   * so the tracks are assigned again to the new tracklist. A file given on its own changes alone.
   */
  private async chooseAlbum(
    item: JobItem,
    job: Job,
    provider: MetadataProvider,
    id: string,
    change: { targetPath?: string | null; excluded?: boolean; remember?: boolean; approve?: boolean },
  ) {
    const { db } = this.deps;
    if (!provider.music) throw new JobError(msg("matcher_reason_noMusicSource"));
    const best = await provider.music.album(id);
    const parsed = item.parsedJson as Parsed;
    const folder = parsed.music?.folder;
    const alone = (i: JobItem) => (i.matchJson as StoredMatch | null)?.alone;
    const siblings = allItems(db, job.id).filter(
      (i) =>
        i.id === item.id ||
        (!parsed.music?.loose &&
          !alone(item) &&
          !alone(i) &&
          folder !== undefined &&
          (i.parsedJson as Parsed | null)?.music?.folder === folder &&
          !(i.parsedJson as Parsed).music?.loose),
    );
    const heardIn = (i: JobItem) => (i.matchJson as StoredMatch | null)?.heard;
    const files: AlbumFile[] = siblings.map((i) => ({
      key: String(i.id),
      music: (i.parsedJson as Parsed).music!,
      heard: new Map(Object.entries(heardIn(i) ?? {})),
    }));
    const { assignments } = assignTracks(files, best.tracks ?? []);
    const byKey = new Map(assignments.map((a) => [a.file.key, a]));
    const previous = item.matchJson as StoredMatch | null;
    const own = await this.itemChanges(item, job, change);
    this.assertUnchanged(item);
    db.transaction(() => {
      for (const sibling of siblings) {
        const a = byKey.get(String(sibling.id));
        const match: StoredMatch = {
          best,
          episodes: [],
          alternatives: previous?.alternatives ?? [],
          confidence: 1,
          reasons: [CHOSEN],
          overridden: true,
          track: a?.track,
          extraTrack: a?.extra || undefined,
          alone: alone(sibling),
          heard: heardIn(sibling),
        };
        // Choosing the release decides for the whole album: its other tracks are approved with it.
        updateItem(db, sibling.id, { matchJson: match, ...(sibling.id === item.id ? own : change.approve ? { approved: true } : {}) });
      }
    });
    // A file looked up on its own: what would be remembered (artist and folder name) covers its whole folder
    const pattern = alone(item) ? undefined : overridePattern(parsed);
    if (change.remember && pattern)
      saveOverride(db, { pattern, provider: best.provider, externalId: best.id, title: titleOf(best), seasonOffset: 0 });
    await this.previewAfter(
      item.jobId,
      siblings.map((i) => i.id),
    );
    return getItem(db, item.id)!;
  }

  /** Target, exclusion and approval of one file, as `updateItem` stores them. */
  private async itemChanges(item: JobItem, job: Job, change: { targetPath?: string | null; excluded?: boolean; approve?: boolean }) {
    const values: Parameters<typeof updateItem>[2] = {};
    if (change.targetPath !== undefined) {
      if (change.targetPath) {
        const root = job.config.targetRoot ?? folderOf(item.sourcePath);
        const absolute = path.isAbsolute(change.targetPath) ? change.targetPath : path.join(root, change.targetPath);
        values.overrideTarget = await resolveInRoots(absolute, allowedRoots(this.settings()));
      } else values.overrideTarget = null;
    }
    if (change.excluded !== undefined) values.excluded = change.excluded;
    if (change.approve) values.approved = true;
    return values;
  }

  /** Approves several files at once; each job's preview is recomputed once. Files of a busy job go into `busy`, if given. */
  async approve(itemIds: number[], busy?: number[]): Promise<Map<number, number[]>> {
    const { db } = this.deps;
    const byJob = new Map<number, number[]>();
    for (const id of itemIds) {
      const item = getItem(db, id);
      if (!item || item.state === "done") continue;
      byJob.set(item.jobId, [...(byJob.get(item.jobId) ?? []), id]);
    }
    const ready = new Map<number, number[]>();
    for (const [jobId, ids] of byJob) {
      const job = getJob(db, jobId)!;
      if (busy && BUSY.includes(job.status)) {
        busy.push(...ids);
        continue;
      }
      this.assertIdle(job);
      db.transaction(() => {
        for (const id of ids) updateItem(db, id, { approved: true });
      });
      await this.previewAfter(jobId, ids);
      ready.set(
        jobId,
        ids.filter((id) => getItem(db, id)?.state === "ready"),
      );
    }
    return ready;
  }

  // ---------- replace ----------

  /**
   * Runs files of a wish (`config.wish`) after the user compared them. Each takes the place of the old file, under its
   * name with the new ending; `old` null: the library has no such file yet, it goes where the format says.
   */
  async replace(
    jobId: number,
    picks: { itemId: number; old: Replacement["old"] | null; source: Replacement["source"]; entry: Replacement["entry"] | null }[],
  ) {
    const { db } = this.deps;
    const job = getJob(db, jobId);
    if (!job?.config.wish) throw new JobError(JOB_NOT_FOUND);
    this.assertIdle(job);
    const replace = { ...job.config.replace };
    db.transaction(() => {
      for (const { itemId, old, source, entry } of picks) {
        const item = getItem(db, itemId);
        if (item?.jobId !== jobId || item.state === "done") throw new JobError(msg("jobs_error_fileNotFound"));
        const target = old && path.join(path.dirname(old.file), path.parse(old.file).name + path.extname(item.sourcePath));
        updateItem(db, itemId, { overrideTarget: target, approved: true, excluded: false });
        if (old && target && entry) replace[itemId] = { old, source, target, entry, from: item.sourcePath, match: matchKey(item) };
        else delete replace[itemId];
      }
      updateJob(db, jobId, { config: { ...job.config, replace } });
    });
    await this.previewAfter(
      jobId,
      picks.map((p) => p.itemId),
    );
    void this.executeNow(jobId, { itemIds: picks.map((p) => p.itemId), action: "move" }).catch((err) =>
      this.deps.log.error({ err, jobId }, "Replacing did not run"),
    );
  }

  /** Forgets that these files may replace one of the library, and the old file's name they were to take. */
  private dropConsent(jobId: number, itemIds: number[]) {
    const { db } = this.deps;
    const job = getJob(db, jobId);
    const replace = { ...job?.config.replace };
    const held = itemIds.filter((id) => replace[id]);
    if (!job || !held.length) return;
    db.transaction(() => {
      for (const id of held) {
        const item = getItem(db, id);
        if (item && item.overrideTarget === replace[id]!.target) updateItem(db, id, { overrideTarget: null, approved: false });
        delete replace[id];
      }
      updateJob(db, jobId, { config: { ...job.config, replace } });
    });
  }

  /** Another file, match, target or exclusion by now: the user agreed to none of that. */
  private dropStaleConsent(job: Job): Job {
    const { db } = this.deps;
    const stale = Object.entries(job.config.replace ?? {}).flatMap(([id, consent]) => {
      const item = getItem(db, Number(id));
      // A renamed one is history: undo needs what it was agreed with
      return item?.state === "done" || (item && holds(consent, item)) ? [] : [Number(id)];
    });
    if (!stale.length) return job;
    this.dropConsent(job.id, stale);
    return getJob(db, job.id)!;
  }

  // ---------- execute ----------

  /**
   * Queues the execution. Validation errors throw synchronously, so a caller that does not
   * wait for the result still learns that the job is busy or missing.
   */
  executeNow(
    jobId: number,
    options: { action?: Action; conflictPolicy?: ConflictPolicy; itemIds?: number[]; auto?: boolean; tags?: boolean; cover?: boolean } = {},
  ) {
    const { db } = this.deps;
    const job = getJob(db, jobId);
    if (!job) throw new JobError(JOB_NOT_FOUND);
    this.assertIdle(job);
    if (startsOver(this.deps, job)) throw new JobError(JOB_WAITS);
    // What a restart interrupted runs along: after this run nobody would think of it any more
    const itemIds = options.itemIds && [...new Set([...options.itemIds, ...openRun(this.deps, job)])];
    const openBefore = job.config.interrupted === "executing" ? (job.config.running ?? []) : [];
    const ready = () => allItems(db, jobId).filter((i) => i.state === "ready" && !i.excluded && i.targetPath);
    updateJob(db, jobId, {
      config: {
        ...job.config,
        action: options.action ?? job.config.action,
        conflictPolicy: options.conflictPolicy ?? job.config.conflictPolicy,
        tags: options.tags ?? job.config.tags,
        cover: options.cover ?? job.config.cover,
        // With the interrupted ones that do not run along: `execute` puts them into the inbox
        running: itemIds ? [...new Set([...itemIds, ...openBefore])] : ready().map((i) => i.id),
      },
    });
    // Busy from the click on: while it waits behind another job, the preview must not change
    // under it (a late recompute or an edited target would run instead of what was shown).
    this.progress(job, "executing", 0, 0);
    return this.enqueue("files", jobId, (signal) => this.execute(jobId, signal, itemIds, options.auto)).catch((err) => {
      const now = getJob(db, jobId);
      if (now?.status === "executing") this.progress(job, now.config.interrupted ? "failed" : "ready", 0, 0);
      throw err;
    });
  }

  private async execute(jobId: number, signal: AbortSignal, onlyItems?: number[], auto = false) {
    const { db, bus } = this.deps;
    const before = getJob(db, jobId)!;
    // Started by the user before `resume` got to it
    if (before.config.interrupted) {
      // Without a step a job of the workbench has nothing to finish, and its library folder may be a new one
      if ((before.kind !== "manual" || before.config.step) && !(await isReachable(this.deps, before))) throw new JobError(JOB_WAITS);
      await tidyUp(this.deps, before);
      if (before.kind !== "manual" && onlyItems) onlyItems = [...onlyItems, ...this.leftOver(before, onlyItems)];
    } else if (auto && before.config.resumed && (await missingLibrary(before, openFiles(this.deps, before)))) {
      // It went on by itself, and only its analysis told where the files go: wait like the others
      const config: JobConfig = { ...before.config, interrupted: "executing", resumed: before.config.resumed - 1 };
      updateJob(db, jobId, { status: "failed", error: JOB_WAITS, finishedAt: new Date(), config });
      this.late.push({ id: jobId, status: "executing" });
      throw new JobError(JOB_WAITS);
    }
    // What an earlier run left half done goes back first: a circle is done completely or not at all
    // A circle that could not be put in order waits: its files are not where the items say
    // Other jobs first: what this one replaces could not be told of them afterwards
    await this.settleFirst();
    const halfDone = await this.takeBack(jobId);
    const job = getJob(db, jobId)!;
    const settings = this.settings();
    const action = job.config.action;
    const conflict = job.config.conflictPolicy;
    const chosen = onlyItems && new Set(onlyItems);
    const all = allItems(db, jobId);
    const wanted = all.filter(
      (i) => i.state === "ready" && !halfDone.has(i.id) && !i.excluded && i.targetPath && (!chosen || chosen.has(i.id)),
    );
    // Files that take each other's places run together, and one of each circle waits under a name of its own
    // With names decided every rename is noted before it happens (`decided.server.ts`)
    const noted = Boolean(job.config.decided) && (action === "move" || action === "rename");
    // Asked before anything moves: by its turn the name of a file that another job took may be another file's
    const blocked = new Set<number>();
    const taken = new Set<number>();
    for (const item of job.config.decided ? wanted : []) {
      if (packedIn(item.sourcePath)) continue;
      const file = await fs.lstat(item.sourcePath).catch(() => undefined);
      const seen = job.config.decided?.[item.sourcePath]?.file;
      if (!file) {
        if (takenByOtherJob(db, item)) taken.add(item.id);
      } else if (
        seen &&
        !operationsOfItem(db, item.id).some((o) => o.fromPath === item.sourcePath) &&
        (file.ino !== seen.inode || file.size !== seen.size || Math.floor(file.mtimeMs) !== seen.mtime)
      ) {
        updateItem(db, item.id, { state: "failed", error: msg("jobs_error_changed") });
        blocked.add(item.id);
      }
    }
    const circles = planCircles(
      job.config.decided && action !== "copy" ? wanted.filter((i) => !taken.has(i.id) && !blocked.has(i.id)) : [],
    );
    const items = together(
      orderMoves(
        wanted.filter((i) => !blocked.has(i.id)),
        (i) => movesOf(circles.plan(i)),
      ),
      circles.groups,
    );
    // Files of this job that still are where they were, whether they run now or not: nothing may take their place
    const waiting = new Map<string, Map<string, number>>();
    for (const i of all.filter((i) => i.state !== "done"))
      for (const f of [i.sourcePath, ...i.companions.map((c) => c.from)])
        waiting.set(pathKey(f), (waiting.get(pathKey(f)) ?? new Map()).set(f, i.id));
    const moved = (file: string) => waiting.get(pathKey(file))?.delete(file);
    const isWaiting = async (file: string, item: JobItem) =>
      [...(waiting.get(pathKey(file))?.values() ?? [])].some((id) => id !== item.id) && (await exists(file));
    // In a test run: the names that would be free by then
    const leaving = new Leaving();
    const replaces = replacesFiles(conflict);
    const folders = settings.folders.map((f) => f.path);
    const friendly = (item: JobItem, error: string) => friendlyError(error, { from: item.sourcePath, to: item.targetPath! }, folders);
    const summary: JobSummary = { jobId, done: 0, failed: 0, skipped: 0, source: job.sourcePaths.join(", ") };
    this.progress(job, "executing", 0, items.length);
    // A single large file between two disks takes minutes; the file count alone would sit at 0 / 1.
    const reportBytes = byteReporter(
      (e) => bus.emit(e),
      jobId,
      items.reduce((sum, i) => sum + i.size, 0),
    );
    let bytesBefore = 0;
    let reported = 0;
    const renamed: number[] = [];

    // The circle that runs, and by the name a file had: where it waits
    let circle: Circle | undefined;
    let open = false;
    const parked = new Map<string, string>();
    if (noted && items.length) unsettled(db, jobId, "run");
    for (const [index, item] of items.entries()) {
      const group = circles.groups.get(item.id);
      // A circle that is begun is finished
      if (signal.aborted && !(group && group === circle)) break;
      const abort = group ? undefined : signal;
      if (group && group !== circle) {
        circle = group;
        // A test run parks nothing, but says what would happen
        if (action === "test") {
          for (const i of group.items) if (!i.conflict) for (const m of itemMoves(i)) leaving.add(m.from);
        } else {
          group.before = { ...summary };
          // One that could not move aside: the others must not move, its name is not free
          if (!(await this.parkCircle(jobId, group, circles.aside, parked))) open = !(await this.giveUp(jobId, group, summary)) || open;
        }
      }
      // Given up: what failed took the others back with it
      if (group?.failed) continue;
      if (group && !group.before) group.before = { ...summary };
      const name = path.basename(item.sourcePath);
      const note = (step: OperationStep) => setStep(db, { ...step, jobId, itemId: item.id });
      if (action !== "test") reportBytes(name, bytesBefore, true);
      // Every way out of here comes by the end of the circle
      // biome-ignore lint/suspicious/noConfusingLabels: two skips leave early, the end of the circle comes after
      attempt: try {
        // The user agreed to replace a file of the library with this one
        const swap = job.config.replace?.[item.id];
        const policy = swap ? "overwrite" : conflict;
        const overwrites = replaces || Boolean(swap);
        // Reported twice (hook and watch folder): another job has already moved it.
        // A crash after the file and before its companions: only those are left to do.
        // With names decided, a file set aside under a free name is not renamed
        const planned =
          job.config.decided && [item.targetPath!, ...item.companions.flatMap((c) => c.to ?? [])].map((f) => path.basename(f));
        const before = operationsOfItem(db, item.id).filter(
          (o) => !isParked(o.toPath) && (!planned || planned.includes(path.basename(o.toPath))),
        );
        const from = parked.get(item.sourcePath) ?? item.sourcePath;
        const earlier = before.find((o) => o.fromPath === from);
        const packed = packedIn(item.sourcePath);
        // An archive stays, so it is still there: only somebody in the workbench may want it twice.
        const gone = packed ? job.kind !== "manual" : !(await exists(from));
        if (taken.has(item.id) || (!earlier && gone && takenByOtherJob(db, item, packed?.archive))) {
          updateItem(db, item.id, { state: "skipped", reasons: [msg("jobs_reason_takenByOtherJob")] });
          summary.skipped++;
          break attempt;
        }
        const target = await resolveInRoots(item.targetPath!, allowedRoots(settings));
        if (swap && !earlier && action !== "test") {
          if (!holds(swap, item) || item.targetPath !== swap.target) throw new JobError(msg("jobs_error_changed"));
          const now = await fs.stat(from).catch(() => undefined);
          if (now?.size !== swap.source.size || Math.floor(now.mtimeMs) !== swap.source.mtime)
            throw new JobError(msg("jobs_error_changed"));
          await resolveInRoots(swap.old.file, allowedRoots(settings));
        }
        if (overwrites && action !== "test")
          for (const t of [target, ...item.companions.filter((c) => !c.album).map((c) => c.to)])
            if (t && (await isWaiting(t, item))) throw new JobError(msg("jobs_error_nameInUse"));
        // Not in the preview yet: the policy was chosen with the click, or the other part came just now
        const other = overwrites && action !== "test" && !earlier ? isOtherPart(db, target, item.parsedJson) : undefined;
        // After a crash the new file is at the target already, and what was approved is only in the reasons
        const seen =
          item.approved && (earlier ? item.reasons.some(isOtherPartReason) : other !== undefined && item.reasons.includes(other));
        if (other && !seen && (await exists(target))) {
          const waits = {
            state: "needs_review" as const,
            approved: false,
            reasons: [other, ...item.reasons.filter((r) => !isOtherPartReason(r))],
          };
          updateItem(db, item.id, waits);
          this.dropConsent(jobId, [item.id]);
          bus.emit({ type: "item.updated", jobId, itemIds: [item.id] });
          if (job.kind !== "manual") {
            this.park({ ...item, ...waits }, job);
            bus.emit({ type: "inbox.added", itemIds: [item.id] });
          }
          summary.skipped++;
          break attempt;
        }
        const quality =
          conflict === "keep-better"
            ? (file: string, role: string) => qualityOfFile(this.deps, file, role === "incoming" ? item : undefined)
            : undefined;
        // A file that is at its place already gets its tags all the same
        // So does its album get its cover, which waits for every track to be done
        const inPlace =
          !earlier &&
          action !== "test" &&
          from === target &&
          job.config.media === "music" &&
          (Boolean(job.config.cover) || (wantsTags(job) && (await this.hasNewTags(item, from))));
        const result: OperationResult = earlier
          ? { status: "done", record: toRecord(earlier) }
          : inPlace
            ? { status: "done", record: { action, from, to: target, size: item.size, inode: 0, createdDirs: [] } }
            : await this.moveOf(
                { jobId, itemId: item.id, noted },
                { from, to: target, action },
                {
                  unpack: packed ? await this.unpackSource(item.sourcePath, item.size, action) : undefined,
                  conflict: policy,
                  replaces: swap?.old,
                  quality,
                  // Made for the old file
                  along: (old) => fetchedFor(db, old),
                  abort,
                  onStep: note,
                  onBytes: (done) => reportBytes(name, bytesBefore + done),
                },
              );
        // Cancelled inside the copy: the file is where it was, so the item stays ready.
        if (result.status === "failed" && abort?.aborted) break;
        if (result.status === "done") {
          if (action !== "copy" && !packed) moved(item.sourcePath);
          // Companions follow their main file with the same action. Subtitles of a replaced
          // worse file belong to it, so they are replaced too instead of compared by size; when
          // the main file replaced nothing, an existing subtitle is not this release's to replace.
          // Subtitles of the old file that namarr fetched are in its backup by now: what is left there is the user's
          const companionConflict = swap ? "skip" : policy === "keep-better" ? (result.record.backup ? "overwrite" : "skip") : policy;
          const companionErrors: string[] = [];
          let stopped = false;
          // The files of an album wait for all of its tracks (`moveAlbumFiles`)
          for (const companion of item.companions.filter((c) => !c.album)) {
            const c = { to: companion.to, from: parked.get(companion.from) ?? companion.from };
            if (!c.to || c.to === c.from || before.some((o) => o.fromPath === c.from)) continue;
            const to = await resolveInRoots(c.to, allowedRoots(settings));
            // "Teil 2.mkv" next to "Teil 1.avi": the names of the videos are free, those of the subtitles are not
            const ofOther = companionConflict === "overwrite" && !seen ? isOfOtherPart(db, to, item.parsedJson) : undefined;
            if (ofOther && (await exists(to))) {
              companionErrors.push(`${path.basename(c.from)}: ${ofOther}`);
              continue;
            }
            // Where the drive was, an empty folder of the system disk may be left: nothing is put in there
            if (!earlier && !(await exists(result.record.to))) {
              companionErrors.push(`${path.basename(c.from)}: ${msg("jobs_error_driveGone")}`);
              continue;
            }
            const unpack = packed ? await this.unpackSource(c.from, undefined, action).catch((e: Error) => e) : undefined;
            const cr: OperationResult =
              unpack instanceof Error
                ? { status: "failed", error: unpack.message }
                : await this.moveOf(
                    { jobId, itemId: item.id, noted },
                    { from: c.from, to, action },
                    { unpack, conflict: companionConflict, onStep: note, abort: packed ? abort : undefined },
                  );
            // As after a crash there: the item stays ready, and the next run fetches only what is left
            if (packed && cr.status === "failed" && abort?.aborted) {
              stopped = true;
              break;
            }
            if (cr.status === "done") {
              if (action !== "copy" && !packed) moved(companion.from);
            } else if (cr.status === "failed") companionErrors.push(`${path.basename(c.from)}: ${cr.error}`);
            else if (cr.status === "skipped") companionErrors.push(`${path.basename(c.from)}: ${cr.reason}`);
          }
          if (stopped) break;
          // Last: what fails here leaves the file where it belongs
          const tagError =
            wantsTags(job) && action !== "test" ? await writeItemTags(this.deps, jobId, item.id, result.record.to) : undefined;
          if (tagError) companionErrors.push(tagError);
          updateItem(db, item.id, {
            state: "done",
            targetPath: result.record.to,
            error: companionErrors.join("; ") || null,
            ...(result.note ? { reasons: [...item.reasons, result.note] } : {}),
          });
          removeFromInbox(db, item.id);
          summary.done++;
          (group?.renamed ?? renamed).push(item.id);
          if (action === "move" && !packed)
            await cleanupStop(job, item.sourcePath, settings)
              .then((stop) => cleanupEmptyDirs(path.dirname(item.sourcePath), stop))
              .catch(() => []);
        } else if (result.status === "tested") {
          const taken = result.conflict && !(await leaving.has(target));
          if (!taken) leaving.add(item.sourcePath);
          updateItem(db, item.id, {
            reasons: [...item.reasons, taken ? msg("jobs_test_targetExists") : msg("jobs_test_ok")],
          });
          // In a wish job a skipped file is one that did not replace anything: it keeps being shown, with the reason
        } else if (result.status === "skipped" && !job.config.wish) {
          updateItem(db, item.id, { state: "skipped", reasons: [...item.reasons, result.reason] });
          summary.skipped++;
        } else {
          const error = result.status === "failed" ? result.error : result.reason;
          updateItem(db, item.id, { state: "failed", error: friendly(item, error) });
          this.dropConsent(jobId, [item.id]);
          summary.failed++;
        }
      } catch (e) {
        updateItem(db, item.id, { state: "failed", error: friendly(item, (e as Error).message) });
        this.dropConsent(jobId, [item.id]);
        summary.failed++;
      }
      if (group && action !== "test") {
        const now = getItem(db, item.id)!;
        if (now.state !== "done" || now.error) open = !(await this.giveUp(jobId, group, summary)) || open;
        else if (items[index + 1] === undefined || circles.groups.get(items[index + 1]!.id) !== group) renamed.push(...group.renamed);
      }
      bytesBefore += item.size;
      if (action !== "test") reportBytes(name, bytesBefore, true);
      bus.emit({ type: "item.updated", jobId, itemIds: [item.id] });
      // Small files take a millisecond each: writing and announcing every one would take longer than moving them
      if (index + 1 === items.length || Date.now() - reported >= 200) {
        reported = Date.now();
        this.progress(job, "executing", index + 1, items.length);
      }
    }

    // A file that an earlier run had to set aside is still not with its video: the entry keeps saying so
    for (const { id } of job.config.decided && action !== "test" ? items : []) {
      const item = getItem(db, id)!;
      if (item.state !== "done" || item.error) continue;
      const planned = [item.targetPath!, ...item.companions.flatMap((c) => c.to ?? [])];
      for (const o of operationsOfItem(db, id))
        if (isParked(o.fromPath) && !planned.includes(o.toPath) && (await exists(o.toPath)))
          updateItem(db, id, { error: msg("jobs_error_parkedElsewhere", { file: o.toPath }) });
    }

    if (action !== "test") {
      await this.moveAlbumFiles(job, { signal, ids: chosen ?? new Set(all.map((i) => i.id)) });
      await loadCovers(this.deps, getJob(db, jobId)!, chosen ?? new Set(all.map((i) => i.id)), settings, signal);
      // What did not go along is offered to a track that still waits
      const ids = [...(await planAlbums(db, jobId, settings, { cache: this.albumCache })), ...(await planThemes(db, jobId, settings))];
      if (ids.length) bus.emit({ type: "item.updated", jobId, itemIds: ids });
    }

    const status = action === "test" ? "ready" : signal.aborted ? "cancelled" : summary.failed && !summary.done ? "failed" : "done";
    setStep(db, undefined);
    const { running: _, resumed: __, abandoned: ___, ...rest } = getJob(db, jobId)!.config;
    if (!open && !halfDone.size && rest.unsettled === "run" && !openOperations(db, jobId).length) delete rest.unsettled;
    updateJob(db, jobId, { status, finishedAt: new Date(), config: rest });
    bus.emit({ type: "job.progress", jobId, status, done: items.length, total: items.length });
    if (action !== "test") {
      const notify = this.deps.notify ?? ((s, sum) => afterExecution(s, sum, this.notifyLog));
      this.inBackground(notify(settings, summary));
      this.wantSubtitles(renamed);
      const quasarrId = rest.quasarrDownloadId ?? rest.hint?.quasarrDownloadId;
      const all = quasarrId && status === "done" ? allItems(db, jobId) : [];
      if (quasarrId && isAllPlaced(all) && !(await isResultInside(job.sourcePaths, all))) this.deps.onQuasarrJobDone?.(quasarrId);
    }
    return summary;
  }

  /**
   * The files of the albums whose tracks are all through, and the theme songs whose videos are, last of all. A stop between two of them leaves the others
   * where they are; each is moved like any file, and undone with the track that carries it.
   */
  private async moveAlbumFiles(job: Job, { signal, ids }: { signal: AbortSignal; ids: ReadonlySet<number> }) {
    const { db, bus } = this.deps;
    const settings = this.settings();
    const action = job.config.action;
    const policy = job.config.conflictPolicy;
    const folders = settings.folders.map((f) => f.path);
    const albums = await albumsDue(db, job.id, settings, ids);
    const themes = job.config.media === "music" ? [] : await themesDue(db, job.id, settings);
    for (const { carrier, moves, replaced, placed } of [...albums, ...themes]) {
      // Two covers cannot be compared: the old one gives way where a track of the album did. A theme song never does
      const conflict = job.config.media !== "music" ? "skip" : policy === "keep-better" ? (replaced ? "overwrite" : "skip") : policy;
      const errors: string[] = [];
      for (const { from, to } of moves) {
        if (signal.aborted) break;
        const failed = (why: string) => errors.push(`${path.basename(from)}: ${friendlyError(why, { from, to }, folders)}`);
        try {
          const target = await resolveInRoots(to, allowedRoots(settings));
          // Where the drive was, an empty folder of the system disk may be left: nothing is put in there
          if (!(await exists(carrier.targetPath!))) {
            failed(msg("jobs_error_driveGone"));
            continue;
          }
          // Two of the album for one name: replaced, the first would be in the trash and soon gone. "suffix" keeps both
          const taken = replacesFiles(conflict) && placed.has(pathKey(target));
          const result = await this.moveOf(
            { jobId: job.id, itemId: carrier.id, noted: false },
            { from, to: target, action },
            {
              conflict: taken ? "skip" : conflict,
              abort: signal,
              onStep: (step) => setStep(db, { ...step, jobId: job.id, itemId: carrier.id }),
            },
          );
          if (result.status === "failed" && !signal.aborted) failed(result.error);
          else if (result.status === "skipped") failed(result.reason);
          if (result.status === "done") placed.add(pathKey(result.record.to));
          if (result.status === "done" && action === "move")
            await cleanupStop(job, from, settings)
              .then((stop) => cleanupEmptyDirs(path.dirname(from), stop))
              .catch(() => []);
        } catch (e) {
          failed((e as Error).message);
        }
      }
      if (errors.length) {
        const before = getItem(db, carrier.id)!.error;
        updateItem(db, carrier.id, { error: [before, ...errors].filter(Boolean).join("; ") });
      }
      bus.emit({ type: "item.updated", jobId: job.id, itemIds: [carrier.id] });
    }
  }

  // ---------- files that take each other's places ----------

  /** Whether the release says anything this file does not have yet. */
  private async hasNewTags(item: JobItem, file: string): Promise<boolean> {
    // A file that cannot be read says why when it is written
    return previewTags(item, file).then(
      ({ diff }) => diff.length > 0,
      () => true,
    );
  }

  /** A rename of a run; with names decided it is noted before it happens. */
  private async moveOf(
    { jobId, itemId, noted }: { jobId: number; itemId: number; noted: boolean },
    op: PlannedOperation,
    options: ExecuteOptions,
  ): Promise<OperationResult> {
    if (noted) {
      const result = await moveNoted(this.deps.db, { jobId, itemId }, op, options);
      setStep(this.deps.db, undefined);
      return result;
    }
    const result = await executeOperation(op, options);
    if (result.status === "done") this.record(jobId, itemId, result.record);
    return result;
  }

  /** Moves the files of one item of the circle aside, noted like any move. */
  private async parkCircle(jobId: number, { breakers }: Circle, aside: Map<string, string>, parked: Map<string, string>) {
    for (const item of breakers)
      for (const { from } of itemMoves(item).filter((m) => m.from !== m.to)) {
        const to = aside.get(from)!;
        const result = await this.moveOf(
          { jobId, itemId: item.id, noted: true },
          { from, to, action: "move" },
          { onStep: (step) => setStep(this.deps.db, { ...step, jobId, itemId: item.id }) },
        );
        if (result.status !== "done") {
          updateItem(this.deps.db, item.id, { state: "failed", error: result.status === "failed" ? result.error : null });
          return false;
        }
        parked.set(from, to);
      }
    return true;
  }

  /** One file of the circle could not move: the others go back to where they were. False: that is not done yet. */
  private async giveUp(jobId: number, circle: Circle, summary: JobSummary): Promise<boolean> {
    const { db, bus } = this.deps;
    circle.failed = true;
    const items = circle.items.map((i) => getItem(db, i.id)!);
    const why = items.map((i) => i.error ?? (i.state === "skipped" ? i.reasons.at(-1) : undefined)).find(Boolean) ?? "";
    const ids = items.map((i) => i.id);
    const waiting = await settle(this.settleDeps(), jobId, { itemIds: ids, why: msg("jobs_error_circle", { why }) });
    const done = ids.filter((id) => getItem(db, id)!.state === "done").length;
    Object.assign(summary, circle.before, { done: circle.before!.done + done, failed: circle.before!.failed + ids.length - done });
    bus.emit({ type: "item.updated", jobId, itemIds: ids });
    bus.emit({ type: "library.updated" });
    return !waiting.size;
  }

  private settleDeps(): SettleDeps {
    return {
      db: this.deps.db,
      driveThere: (file) => driveThere(this.settings(), file),
      renamed: (ids) => this.wantSubtitles(ids),
    };
  }

  /** Before files are replaced, in the file queue: what was left half done is settled while the disk still tells. */
  async settleFirst(): Promise<void> {
    await recoverTags(this.deps);
    await this.takeBack();
    // Jobs that wait for their turn are left to it, but their notes are closed now
    await closeNoted(this.deps.db);
  }

  /**
   * Settles what a stop, or a drive that went away, left half done. `only`: the job that is about to run or be undone;
   * without it every job that is at rest. Returns the items that cannot be put right yet.
   */
  private async takeBack(only?: number) {
    const { db, log, bus } = this.deps;
    const halfDone = new Set<number>();
    const due = jobsToSettle(db);
    for (const jobId of only === undefined ? due : due.filter((id) => id === only)) {
      const job = getJob(db, jobId);
      // A busy job does it itself, and a step that was interrupted is tidied up first
      if (!job || (only === undefined && (BUSY.includes(job.status) || job.config.step))) continue;
      if (!job.config.unsettled) unsettled(db, jobId, "run");
      const waiting = await settle(this.settleDeps(), jobId);
      for (const id of waiting) halfDone.add(id);
      if (!waiting.size) log.info({ jobId }, "Renamed files are in order again");
      bus.emit({ type: "item.updated", jobId, itemIds: allItems(db, jobId).map((i) => i.id) });
      bus.emit({ type: "library.updated" });
    }
    return halfDone;
  }

  private wantSubtitles(itemIds: number[]) {
    try {
      if (itemIds.length) this.deps.renamed?.(itemIds);
    } catch (err) {
      this.deps.log.error({ err }, "Subtitles could not be looked for");
    }
  }

  /** A test writes nothing, so it needs no 7-Zip either. */
  private async unpackSource(file: string, size: number | undefined, action: Action): Promise<UnpackSource> {
    if (action === "test") return { size: size ?? 0, write: async () => {} };
    if (!this.deps.unpacker) throw new JobError(msg("unpack_error_noTool"));
    return this.deps.unpacker.source(file, size);
  }

  private record(jobId: number, jobItemId: number, r: OperationRecord) {
    recordOperation(this.deps, jobId, jobItemId, r);
  }

  // ---------- backups ----------

  /** In the file queue: an undo must not find a backup half gone. */
  deleteBackups(which: { operationIds?: number[]; olderThanDays?: number; upTo?: number }) {
    // The time of the click: what jobs before it in the queue still replace was not confirmed
    const now = Date.now();
    return this.serial("files", () => deleteBackups(this.deps.db, which, now));
  }

  // ---------- undo ----------

  /**
   * Undo a whole job, some of its files, or single operations. Newest first, in the file queue. Comparing unpacked
   * files with their archives can take minutes and changes nothing, so that is done before: no other job has to wait.
   */
  async undo(target: UndoTarget) {
    const compared: Compared = new Map();
    const now = this.operationsOf(target);
    const unpacked = now.filter((o) => o.action === "unpack");
    if (unpacked.length) {
      // Files the same job renames while this one compares were not meant; the subtitles of the others are
      const itemIds = [...new Set(now.map((o) => o.jobItemId).filter((i): i is number => i !== null))];
      if (!target.operationIds) target = { ...target, itemIds };
      await this.serial("archives", async () => {
        for (const op of unpacked) {
          const before = await stateOf(op.toPath);
          // Not there yet, or no longer: that shows when it is its turn
          if (!before) continue;
          const unchanged = await this.compare(op.fromPath, op.toPath).catch((e: Error) => e);
          compared.set(op.id, { before, unchanged });
        }
      });
    }
    return this.serial("files", () => this.undoNow(target, compared));
  }

  private async compare(packed: string, copy: string) {
    if (!this.deps.unpacker) throw new JobError(msg("unpack_error_noTool"));
    return this.deps.unpacker.compare(packed, copy, this.stopping.signal);
  }

  private operationsOf(target: UndoTarget): Operation[] {
    if (target.only) {
      // As chosen, however old. Changes of times that belong to them are not on their own: their file takes them back
      const chosen = new Set(target.operationIds);
      return liveOperations(this.deps.db, [...chosen, ...(target.along ?? [])]).filter((o) => chosen.has(o.id) || o.action !== "retime");
    }
    let ops = listOperations(this.deps.db, { jobId: target.jobId, limit: 100_000, until: target.since });
    if (target.itemIds) ops = ops.filter((o) => o.jobItemId !== null && target.itemIds!.includes(o.jobItemId));
    if (target.operationIds) ops = ops.filter((o) => target.operationIds!.includes(o.id));
    return this.withCircle(ops);
  }

  /** The downloads by their folder, for `subtitlesOf`. */
  private downloadsByFolder() {
    return grouped(listDownloads(this.deps.db), (d) => path.dirname(d.toPath));
  }

  /** The subtitles downloaded for the video of this operation since: they go when it goes back. */
  private subtitlesOf(op: Operation, downloads: Map<string, Operation[]>, settled: Set<number> = new Set()): Operation[] {
    // A new version of a video is still the same video: its subtitles stay
    return (isVideo(op.toPath) && !isNewVersion(op.action) ? (downloads.get(path.dirname(op.toPath)) ?? []) : []).filter(
      (d) => d.id > op.id && !settled.has(d.id) && isSubtitleOf(op.toPath, d.toPath),
    );
  }

  /** What belongs to the files of these operations and goes back with them: downloaded subtitles, changed times. */
  belongingTo(operationIds: number[]): number[] {
    const chosen = new Set(operationIds);
    const downloads = this.downloadsByFolder();
    const found = new Set<number>();
    const queue = liveOperations(this.deps.db, operationIds);
    for (const op of queue) {
      const times = op.action !== "retime" && !isVideo(op.toPath) ? retimesSince(this.deps.db, op) : [];
      const own = [...times, ...(op.action !== "tags" ? tagsSince(this.deps.db, op) : [])];
      for (const o of [...own, ...this.subtitlesOf(op, downloads)]) {
        if (chosen.has(o.id) || found.has(o.id)) continue;
        found.add(o.id);
        queue.push(o);
      }
    }
    return [...found];
  }

  /** Files that swapped names go back together: one half alone would find its name taken. */
  private withCircle(chosen: Operation[]): Operation[] {
    const all = new Map(chosen.map((o) => [o.id, o]));
    for (const circle of this.circlesOf(chosen)) for (const o of circle) all.set(o.id, o);
    return [...all.values()].sort((a, b) => b.id - a.id);
  }

  /** The circles these operations belong to, each complete and newest first. */
  private circlesOf(chosen: Operation[]): Operation[][] {
    const ids = new Set(chosen.map((o) => o.id));
    return [...new Set(chosen.map((o) => o.jobId))]
      .flatMap((jobId) => (jobId === null ? [] : circlesIn(movesOfJob(this.deps.db, jobId))))
      .filter((circle) => circle.some((o) => ids.has(o.id)));
  }

  /** Why the circle cannot go back as a whole, as the disk would be after each step. */
  private async cannotUndo(
    circle: Operation[],
    disk = new Map<string, { ino: number; size: number } | undefined>(),
  ): Promise<string | undefined> {
    const at = async (file: string) => {
      if (!disk.has(file)) disk.set(file, await fs.lstat(file).catch(() => undefined));
      return disk.get(file);
    };
    for (const { fromPath, toPath, size, inode } of circle) {
      const file = await at(toPath);
      if (!file) return msg("fileops_undo_targetMissing", { path: toPath });
      if (file.size !== size || file.ino !== inode) return msg("fileops_undo_targetChanged");
      if (await at(fromPath)) return msg("fileops_undo_sourceExists", { path: fromPath });
      disk.set(fromPath, file);
      disk.set(toPath, undefined);
    }
  }

  /** `cannotUndo` for a circle whose subtitles have new times, which are taken back first. */
  private async cannotUndoTimes(circle: Operation[], later: Operation[][]): Promise<string | undefined> {
    /** The files as they will be once their earlier times are back. */
    const then = new Map<string, { ino: number; size: number }>();
    for (const retimes of later) {
      for (const r of retimes) if (!r.backupPath || !(await exists(r.backupPath))) return msg("fileops_undo_noBackup");
      const [first, last] = [retimes[0], retimes.at(-1)];
      if (!first || !last) continue;
      if (!last.digest || !(await isUnchanged(last.toPath, last.digest))) return msg("fileops_undo_targetChanged");
      then.set(first.toPath, { ino: first.shift!.before!.inode!, size: first.shift!.before!.size });
    }
    return this.cannotUndo(circle, then);
  }

  private async undoNow(target: UndoTarget, compared: Compared) {
    const { db, bus } = this.deps;
    await this.settleFirst();
    if (target.jobId !== undefined) await this.takeBack(target.jobId);
    let ops = this.operationsOf(target);
    /** `only`: those asked for that are tried, each told as undone or refused, and what was there to go with them. */
    let asked: number[] = [];
    let withThem: number[] = [];
    const downloads = this.downloadsByFolder();
    const settled = new Set<number>();
    const subtitlesOf = (op: Operation) => this.subtitlesOf(op, downloads, settled);
    const failed: { id: number; reason: string }[] = [];
    if (target.only) {
      const chosen = new Set(target.operationIds);
      const allowed = new Set([...chosen, ...(target.along ?? [])]);
      const refused = new Set<number>();
      // A swap of names goes back as a whole or not at all, and nothing that came since the question is taken along.
      // The swaps are worked out once: each look reads all moves of the job
      const swaps = new Map(this.circlesOf(ops).flatMap((c) => c.map((o) => [o.id, c] as const)));
      const takesMore = (op: Operation) =>
        (swaps.get(op.id) ?? []).some((o) => !chosen.has(o.id) || refused.has(o.id)) ||
        (op.action !== "retime" && !isVideo(op.toPath) && retimesSince(db, op).some((o) => !allowed.has(o.id))) ||
        (op.action !== "tags" && tagsSince(db, op).some((o) => !allowed.has(o.id))) ||
        subtitlesOf(op).some((o) => !allowed.has(o.id) || refused.has(o.id));
      for (let size = -1; size !== refused.size; ) {
        size = refused.size;
        for (const op of ops) if (!refused.has(op.id) && takesMore(op)) refused.add(op.id);
      }
      failed.push(
        ...ops.filter((o) => chosen.has(o.id) && refused.has(o.id)).map((o) => ({ id: o.id, reason: msg("history_error_outside") })),
      );
      const going = ops.filter((o) => chosen.has(o.id) && !refused.has(o.id));
      // What only belongs to one of these goes with it, not on its own
      const along = new Set(going.flatMap(subtitlesOf).map((o) => o.id));
      ops = ops.filter((o) => going.includes(o) || (!chosen.has(o.id) && along.has(o.id)));
      asked = going.map((o) => o.id);
      withThem = liveOperations(db, target.along ?? []).map((o) => o.id);
    }
    // A subtitle goes with its video, whichever job it belongs to, and only once that is back
    const withVideo = new Set(ops.flatMap(subtitlesOf).map((d) => d.id));
    const touched = [...ops];
    const undone: number[] = [];
    // With names decided each step is noted before it happens, and `settle` makes items and library true afterwards
    const decided = new Set<number>();
    for (const jobId of new Set(ops.map((o) => o.jobId))) {
      if (jobId === null || !getJob(db, jobId)?.config.decided) continue;
      decided.add(jobId);
      unsettled(db, jobId, "undo");
    }
    const isNoted = (o: Operation) => o.jobId !== null && decided.has(o.jobId) && (o.action === "move" || o.action === "rename");
    const undoOne = async (op: Operation): Promise<void> => {
      // A subtitle goes back with its earlier times: what was done to them since is taken back first.
      // Read again: putting tags back may have changed what is known of the file
      let record = toRecord(liveOperations(db, [op.id])[0] ?? op);
      /** Changes of its times without a backup: they stay, and the file goes back as it is. */
      let kept: number[] = [];
      // New tags written onto it since go back first: the file is then the one that was moved there
      if (op.action !== "tags")
        for (const tags of tagsSince(db, op)) {
          if (undone.includes(tags.id)) continue;
          touched.push(tags);
          await undoOne(tags);
          if (!undone.includes(tags.id)) return void failed.push({ id: op.id, reason: failed.find((f) => f.id === tags.id)!.reason });
          record = toRecord(liveOperations(db, [op.id])[0] ?? op);
        }
      if (op.action !== "retime" && !isVideo(op.toPath)) {
        const later = retimesSince(db, op);
        let last = later.at(-1);
        while (last?.backupPath && (await exists(last.backupPath))) {
          touched.push(last);
          await undoOne(last);
          if (!undone.includes(last.id)) break;
          later.pop();
          last = later.at(-1);
        }
        // A backup is gone: the file keeps its times. It may still move back, but it is never deleted
        if (last && !(last.backupPath && (await exists(last.backupPath))) && (await exists(op.toPath))) {
          if (op.action !== "move" && op.action !== "rename") return void failed.push({ id: op.id, reason: msg("fileops_undo_timesKept") });
          const { size, inode, mtime, digest } = toRecord(last);
          record = { ...record, size, inode, mtime, digest };
          kept = later.map((o) => o.id);
        }
      }
      const compare = async (packed: string, copy: string) => {
        const done = compared.get(op.id);
        // Another file by now, or none before: compared here
        if (!done || done.before !== (await stateOf(copy))) return this.compare(packed, copy);
        if (done.unchanged instanceof Error) throw done.unchanged;
        return done.unchanged;
      };
      const whenBack = async () => {
        const near = subtitlesOf(op);
        // The other one may have been what they were fetched for
        if (near.length && (await hasTwin(op.toPath))) return;
        for (const d of near) {
          settled.add(d.id);
          const moved = await this.moveBack(d, op);
          if (moved) downloads.set(path.dirname(moved.toPath), [...(downloads.get(path.dirname(moved.toPath)) ?? []), moved]);
          else {
            touched.push(d);
            await undoOne(d);
          }
        }
      };
      // Deleted from the trash: there is nothing to go back to, which says more than a missing file
      if ((op.action === "delete" && !op.backupPath) || op.removed?.forGood)
        return void failed.push({ id: op.id, reason: msg("trash_undo_gone") });
      // A download that is gone counts as undone, but this one is only somewhere else
      // The trash is emptied: the history still knows the old tags
      if (op.action === "tags" && !(record.backup && (await exists(record.backup)))) {
        const reason = await restoreFromHistory(this.deps, op);
        if (reason) failed.push({ id: op.id, reason });
        else undone.push(op.id);
        return;
      }
      const result =
        (op.action === "download" || op.action === "cover" || isNfoWrite(op.action)) && (await this.isElsewhere(op))
          ? { status: "failed" as const, reason: msg("fileops_undo_laterFirst") }
          : isNoted(op)
            ? await undoNoted(db, op, () => undoOperation(record, compare, whenBack))
            : await undoOperation(record, compare, whenBack);
      if (result.status === "undone") {
        undone.push(op.id);
        // At once: the next file may take minutes, and the watch folder already sees this one.
        if (!isNoted(op)) markUndone(db, [op.id]);
        markUndone(db, kept);
      } else failed.push({ id: op.id, reason: result.reason });
    };
    const circles = new Map(this.circlesOf(ops).flatMap((c) => c.map((o) => [o.id, c] as const)));
    // All of a circle or nothing of it: a half that went back alone would be left under a parked name
    const undoCircle = async (circle: Operation[]) => {
      const reason = await this.cannotUndo(circle);
      if (reason) return void failed.push(...circle.map((o) => ({ id: o.id, reason })));
      const back: Operation[] = [];
      for (const op of circle) {
        await undoOne(op);
        // Its subtitle's download may have failed: that does not stop the circle
        if (!undone.includes(op.id)) break;
        back.push(op);
      }
      if (back.length === circle.length) return;
      let why = failed.find((f) => f.id === circle[back.length]!.id)!.reason;
      for (const op of [...back].reverse()) await redoNoted(db, op);
      for (const op of back) undone.splice(undone.indexOf(op.id), 1);
      const items = [...new Set(circle.map((o) => o.jobItemId!))].flatMap((id) => getItem(db, id) ?? []);
      const away = (await stateOfMoves(db, circle, items)) === "gone";
      const parked = away ? circle.filter((o) => isParked(o.toPath)) : await parkedFiles(circle);
      for (const op of parked) {
        why = `${why}; ${msg("jobs_error_parked", { file: op.toPath })}`;
        updateItem(db, op.jobItemId!, {
          error: parked
            .filter((o) => o.jobItemId === op.jobItemId)
            .map((o) => msg("jobs_error_parked", { file: o.toPath }))
            .join("; "),
        });
      }
      const ids = new Set(circle.map((o) => o.id));
      failed.splice(0, failed.length, ...failed.filter((f) => !ids.has(f.id)), ...circle.map((o) => ({ id: o.id, reason: why })));
    };
    const handled = new Set<Operation[]>();
    /** New versions already taken back, ahead of their turn. */
    const early = new Set<number>();
    for (const op of ops) {
      if (early.has(op.id)) continue;
      const circle = circles.get(op.id);
      if (!circle) {
        if (undone.includes(op.id)) continue;
        if (withVideo.has(op.id)) continue;
        // A subtitle stays with its video where that cannot go back
        const video =
          isNoted(op) && !isVideo(op.toPath) && ops.find((o) => o.jobItemId === op.jobItemId && isNoted(o) && isVideo(o.toPath));
        const reason = video && (await this.cannotUndo([video]));
        if (reason) failed.push({ id: op.id, reason });
        else await undoOne(op);
      } else if (!handled.has(circle)) {
        handled.add(circle);
        // Tracks removed from a file of the circle after it got there: that goes back first, or the circle cannot
        const names = new Set(circle.map((o) => o.toPath));
        const first = Math.min(...circle.map((o) => o.id));
        for (const version of ops) {
          if (!isNewVersion(version.action) || version.id < first || !names.has(version.toPath)) continue;
          const stat = await fs.lstat(version.toPath).catch(() => undefined);
          if (stat?.ino !== version.inode || stat.size !== version.size) continue;
          early.add(version.id);
          await undoOne(version);
        }
        // Times changed after it got there, too: but only when the whole circle can go back after that
        const later = circle.map((member) => retimesSince(db, member));
        const reason = later.some((l) => l.length) ? await this.cannotUndoTimes(circle, later) : undefined;
        if (reason) {
          failed.push(...circle.map((o) => ({ id: o.id, reason })));
          continue;
        }
        for (const retimed of later.flatMap((l) => l.reverse())) {
          early.add(retimed.id);
          touched.push(retimed);
          await undoOne(retimed);
        }
        await undoCircle(circle);
      }
    }
    const done = new Set(undone);
    // Read before the consent goes with the undo: the library gets its entry of the old file back from it
    const entryOf = (o: Operation) => {
      const consent = o.jobId !== null && o.jobItemId !== null ? getJob(db, o.jobId)?.config.replace?.[o.jobItemId] : undefined;
      return consent && o.backupPath && consent.old.file === originalOf(o.backupPath) ? consent : undefined;
    };
    const replaced = new Map(touched.filter((o) => done.has(o.id)).flatMap((o) => (entryOf(o) ? [[o.id, entryOf(o)!] as const] : [])));
    const jobIds = [...new Set(touched.map((o) => o.jobId).filter((j): j is number => j !== null))];
    for (const jobId of jobIds) {
      const itemIds = [...new Set(touched.filter((o) => o.jobId === jobId && done.has(o.id) && o.jobItemId).map((o) => o.jobItemId!))];
      const { applied, gone } = await this.stillApplied(jobId, itemIds);
      db.transaction(() => {
        markUndone(db, gone);
        const renamed = itemsIn(db, jobId, "done");
        for (const id of itemIds) if (!applied.has(id) && renamed.has(id)) updateItem(db, id, { state: "undone", approved: false });
      });
      const back = itemsIn(db, jobId, "undone");
      this.dropConsent(
        jobId,
        itemIds.filter((id) => back.has(id)),
      );
      const left = listOperations(db, { jobId, limit: 100_000 });
      if (left.every((o) => o.jobItemId !== null && back.has(o.jobItemId))) updateJob(db, jobId, { status: "undone" });
      bus.emit({ type: "item.updated", jobId, itemIds });
    }
    for (const jobId of decided) {
      await settle(this.settleDeps(), jobId);
      // Where it cannot be told whether a file moved, that is said
      for (const o of openOperations(db, jobId))
        if (!target.operationIds || target.operationIds.includes(o.id))
          failed.push({ id: o.id, reason: msg("jobs_error_open", { file: o.fromPath, to: o.toPath }) });
      bus.emit({ type: "library.updated" });
    }
    if (undone.length) {
      this.inBackground(afterUndo(this.settings(), this.notifyLog));
      const back = touched.filter((o) => done.has(o.id) && !decided.has(o.jobId!));
      this.deps.onUndone?.(
        back
          // A converted file of another container has its old name again: the library follows like after a rename
          .filter((o) => (!isNewVersion(o.action) || o.fromPath !== o.toPath) && o.action !== "retime")
          .map((o) => ({
            fromPath: o.fromPath,
            toPath: o.toPath,
            restore: o.restore,
            ...(o.action === "convert" ? { converted: true } : {}),
            ...(replaced.has(o.id) ? { restored: replaced.get(o.id)!.old.file, entry: replaced.get(o.id)!.entry } : {}),
          })),
      );
      const versions = back.filter((o) => isNewVersion(o.action)).map((o) => o.fromPath);
      if (versions.length) this.deps.onVersionsRestored?.(versions);
      // An open check of subtitle times shows them as they were again
      if (back.some((o) => o.action === "retime")) bus.emit({ type: "subsync.progress" });
    }
    // Why a swap whose info files were written again stays: such a file is not the one the renaming put there
    const rewritten = ops.some(
      (o) => !undone.includes(o.id) && nfoWritingsAt(db, o.toPath).some((w) => w.action === "nfo-renew" && w.id > o.id),
    );
    // A subtitle that goes with its video says nothing by itself when that video stays, or takes it along
    const refusedIds = new Set(failed.map((f) => f.id));
    for (const { id } of liveOperations(db, asked))
      if (!refusedIds.has(id))
        failed.push({ id, reason: settled.has(id) ? msg("history_error_movedAlong") : msg("history_error_withVideo") });
    // Counted as asked: an entry that moved along got a new one in the history, which is not a second action
    const gone = (ids: number[]) => ids.length - liveOperations(db, ids).length;
    return {
      undone: target.only ? gone([...asked, ...withThem]) : undone.length,
      failed: rewritten ? failed.map((f) => ({ ...f, reason: `${f.reason}; ${msg("nfo_undo_written")}` })) : failed,
    };
  }

  /**
   * A video that goes back to an earlier place in the library takes its downloaded subtitle along, which from then on
   * belongs to the run that brought the video there. Undefined: the subtitle has to be undone instead.
   */
  private async moveBack(download: Operation, video: Operation): Promise<Operation | undefined> {
    const { db } = this.deps;
    // A parked name is no place for a subtitle
    const moves = (video.action === "move" || video.action === "rename") && !isParked(video.fromPath);
    const owner = moves ? broughtBy(db, video.fromPath, video.id) : undefined;
    if (!owner) return undefined;
    const from = download.toPath;
    const suffix = from.slice(video.toPath.length - path.extname(video.toPath).length);
    const to = video.fromPath.slice(0, video.fromPath.length - path.extname(video.fromPath).length) + suffix;
    // As it lies before the move: the history of this very file is told by it
    const source = await fs.lstat(from).catch(() => undefined);
    const result = await executeOperation({ from, to, action: "move" });
    if (result.status !== "done" || !source) return undefined;
    // Times changed since come along with their backups, so that they can still be taken back at the new place
    const at = { inode: result.record.inode, mtime: result.record.mtime === undefined ? null : Math.floor(result.record.mtime) };
    // Walked back from the file as it was: the changes that made it, the last first
    const chain: Operation[] = [];
    let earlier: FileVersion = { size: source.size, inode: source.ino, mtime: Math.floor(source.mtimeMs) };
    for (const r of retimesOf(db, from, download.id)) {
      if (!r.shift?.before || !isSameState(r, earlier)) continue;
      chain.push(r);
      earlier = r.shift.before;
    }
    let now = { ...at, size: source.size };
    const again: (typeof chain)[number][] = [];
    for (const r of chain) {
      const backupPath = r.backupPath?.startsWith(from) ? to + r.backupPath.slice(from.length) : r.backupPath;
      let before = r.shift!.before!;
      if (
        r.backupPath &&
        backupPath &&
        (await executeOperation({ from: r.backupPath, to: backupPath, action: "move" })).status === "done"
      ) {
        const st = await fs.lstat(backupPath);
        before = { ...before, size: st.size, inode: st.ino, mtime: Math.floor(st.mtimeMs) };
      }
      again.unshift({ ...r, ...now, size: r.size, toPath: to, fromPath: to, backupPath, shift: { ...r.shift!, before } });
      now = { size: before.size, inode: before.inode!, mtime: before.mtime };
    }
    const { id: _, ...rest } = download;
    // Only the download itself keeps what namarr knows of it; a file of the user's own is never taken for it
    const own = chain.length > 0 && earlier.size === download.size && (!earlier.digest || earlier.digest === download.digest);
    const { inode, mtime } = own ? now : at;
    return db.transaction(() => {
      markUndone(db, [download.id, ...chain.map((o) => o.id)]);
      const { jobId, jobItemId } = owner;
      const moved = insertOperation(db, { ...rest, jobId, jobItemId, toPath: to, inode, mtime });
      for (const { id: __, undoneAt: ___, ...retimed } of again) insertOperation(db, retimed);
      return moved;
    });
  }

  /** Not deleted: a later run moved it on, or put it aside with the video it was made for. */
  private async isElsewhere(op: Operation): Promise<boolean> {
    const { path: now, last } = movedOn(this.deps.db, op.toPath, op.id);
    return (last !== undefined && (await exists(now))) || isSetAside(this.deps.db, now, (last ?? op).id);
  }

  /**
   * Which of these files are not back yet: the file itself, or a companion that could not go. A subtitle that was
   * downloaded and edited since stays, but is no part of the renaming. `gone`: companions the user deleted.
   */
  private async stillApplied(jobId: number, itemIds: number[]): Promise<{ applied: Set<number>; gone: number[] }> {
    const { db } = this.deps;
    const left = grouped(listOperations(db, { jobId, limit: 100_000 }), (o) => o.jobItemId);
    const applied = new Set<number>();
    const gone: number[] = [];
    for (const id of itemIds) {
      const ops = left.get(id) ?? [];
      const source = ops.length ? getItem(db, id)?.sourcePath : undefined;
      if (ops.some((o) => o.fromPath === source)) applied.add(id);
      else
        for (const o of ops) {
          if ((await exists(o.toPath)) || (await this.isElsewhere(o))) {
            if (o.action !== "download" && o.action !== "cover") applied.add(id);
          } else if (!o.backupPath) gone.push(o.id);
        }
    }
    return { applied, gone };
  }
}

function grouped<T, K>(all: T[], keyOf: (one: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const one of all) if (!groups.get(keyOf(one))?.push(one)) groups.set(keyOf(one), [one]);
  return groups;
}

/** What runs together in a circle of names, and what is known of it while it runs. */
type Circle = { items: JobItem[]; breakers: Set<JobItem>; renamed: number[]; before?: JobSummary; failed?: boolean };

/** The circles among these items, and by which names they will move once one of each has been parked. */
function planCircles(wanted: JobItem[]) {
  const groups = new Map<number, Circle>();
  const aside = new Map<string, string>();
  for (const items of circleGroups(wanted, itemMoves)) {
    const circle: Circle = { items, breakers: circleBreakers(items, itemMoves), renamed: [] };
    for (const i of items) groups.set(i.id, circle);
    for (const item of circle.breakers)
      for (const [k, { from }] of itemMoves(item)
        .filter((m) => m.from !== m.to)
        .entries())
        aside.set(from, parkedName(from, `${item.id}-${k}`));
  }
  const at = (file: string) => aside.get(file) ?? file;
  const plan = (i: JobItem) => ({
    source: at(i.sourcePath),
    target: i.targetPath ?? undefined,
    // The files of an album move after all of this
    companions: i.companions.filter((c) => !c.album).map((c) => ({ from: at(c.from), to: c.to })),
  });
  return { groups, aside, plan };
}

/** The items of a circle one after the other, so that a stop can wait for its end. */
function together(items: JobItem[], groups: Map<number, Circle>): JobItem[] {
  const placed = new Set<Circle>();
  return items.flatMap((item) => {
    const group = groups.get(item.id);
    if (!group) return [item];
    if (placed.has(group)) return [];
    placed.add(group);
    return items.filter((i) => groups.get(i.id) === group);
  });
}
