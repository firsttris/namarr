import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type Action,
  type AlbumFile,
  assignTracks,
  buildPreviewPaced,
  type ConflictPolicy,
  cleanupEmptyDirs,
  entryParsed,
  executeOperation,
  exists,
  type FileMeta,
  isInside,
  loadIds,
  type MatchResult,
  type MetadataProvider,
  mapLimit,
  matchAll,
  msg,
  needsMetadata,
  type OperationRecord,
  type OperationResult,
  type OperationStep,
  orderMoves,
  overridePattern,
  type Parsed,
  type PreviewConfig,
  type PreviewInput,
  type PreviewItem,
  type ProbeInfo,
  pacer,
  parse,
  parseTrack,
  pathKey,
  putBack,
  type Quality,
  qualityOf,
  type Rule,
  readMetadata,
  realpathOrName,
  recoverStep,
  removePartial,
  resolveEpisodes,
  resolveInRoots,
  restoreInterrupted,
  type ScannedFile,
  scan,
  TARGET_EXISTS,
  undoOperation,
  usesIds,
} from "@namarr/core";
import {
  addToInbox,
  allItems,
  allowedRoots,
  countItemsByState,
  createJob,
  type Db,
  deleteItems,
  doneItems,
  findDoneItemByTarget,
  getItem,
  getJob,
  getSettings,
  type InterruptedJob,
  inboxItems,
  inNewerJob,
  insertItems,
  insertOperation,
  isRecordedBackup,
  type Job,
  type JobConfig,
  type JobItem,
  type JobKind,
  jobsWithFailedSource,
  jobTargetRoots,
  knownSourcePaths,
  listOperations,
  listOverrides,
  listWatchFolders,
  markUndone,
  type Operation,
  operationsOfItem,
  removeFromInbox,
  resolveTargets,
  type Settings,
  saveOverride,
  setStep,
  takenByOtherJob,
  updateItem,
  updateJob,
  updatePreviews,
} from "@namarr/db";
import { deleteBackups } from "./backups.server.ts";
import type { EventBus } from "./events.server.ts";
import { afterExecution, afterInbox, afterUndo, type InboxEntry, type InboxSummary, type JobSummary } from "./notify.server.ts";
import type { ProviderChoice } from "./providers.server.ts";
import { byteReporter } from "./transfer.server.ts";

export type JobServiceDeps = {
  db: Db;
  bus: EventBus;
  /** `series` is the job's series source (unset uses the setting); `media: "music"` the music source. */
  provider: (settings: Settings, choice?: ProviderChoice) => MetadataProvider | undefined;
  log: { info: (o: object | string, msg?: string) => void; error: (o: object | string, msg?: string) => void };
  notify?: (settings: Settings, summary: JobSummary) => Promise<void>;
  /** Files of a watch or hook job went into the inbox. */
  notifyInbox?: (settings: Settings, summary: InboxSummary) => Promise<void>;
  /** Container metadata (ffprobe); undefined when unavailable. */
  probe?: (file: string) => Promise<ProbeInfo | undefined>;
};

export const JOB_BUSY = msg("jobs_error_running");
export const JOB_WAITS = msg("jobs_error_waitingForDrive");
export const JOB_NOT_FOUND = msg("jobs_error_notFound");
export const NO_PROVIDER = msg("jobs_error_noProvider");
export const ALWAYS_REVIEW = msg("jobs_reason_alwaysReview");

/** Thrown for user errors; the message is shown in the UI. */
export class JobError extends Error {
  override name = "JobError";
}

type StoredMatch = MatchResult;

/** The job is being analysed or run: nothing about it may change. */
const BUSY: Job["status"][] = ["pending", "scanning", "matching", "executing"];

/** Changes to a job before its preview is computed again. */
/** File system calls at once over all items: 50 000 at the same time would choke NFS and SMB. */
const FS_CONCURRENCY = 32;

/**
 * Up to where emptied folders go after a move (exclusive). A folder chosen in the workbench stays; a
 * release folder from a watch folder or a download client goes too, or it would stay in the
 * downloads forever. A folder from the settings never goes. Per file: a job can have several sources.
 */
export async function cleanupStop(
  job: Pick<Job, "kind" | "sourcePaths">,
  file: string,
  settings: Pick<Settings, "folders">,
): Promise<string> {
  const source = job.sourcePaths.find((p) => file === p || file.startsWith(p + path.sep));
  if (!source || source === file) return path.dirname(file);
  // By real path, not by name: source paths have their symlinks resolved, the settings keep the name
  // the user gave. On Fedora Atomic /home is a symlink to /var/home, so one folder has two names.
  const roots = await Promise.all(allowedRoots(settings).map(realpathOrName));
  const stop = job.kind === "manual" || roots.includes(await realpathOrName(source)) ? source : path.dirname(source);
  // A folder from the settings between the file and the stop would be emptied and removed too.
  const inner = roots.filter((r) => r !== stop && isInside(r, stop) && isInside(file, r));
  return inner.reduce((deepest, r) => (r.length > deepest.length ? r : deepest), stop);
}

const movesOf = (i: { source: string; target?: string; companions: { from: string; to: string }[] }) => [
  ...(i.target ? [{ from: i.source, to: i.target }] : []),
  ...i.companions.filter((c) => c.to),
];

/** Names that files of a job give up. On most drives of a NAS or a Mac, `e01.mkv` and `E01.mkv` are the same one. */
class Leaving {
  private readonly names = new Map<string, string[]>();

  add(file: string) {
    this.names.set(pathKey(file), [...(this.names.get(pathKey(file)) ?? []), file]);
  }

  async has(target: string): Promise<boolean> {
    for (const file of this.names.get(pathKey(target)) ?? []) {
      if (file === target) return true;
      const [a, b] = await Promise.all([fs.lstat(file).catch(() => undefined), fs.lstat(target).catch(() => undefined)]);
      if (a && b && a.ino === b.ino && a.dev === b.dev) return true;
    }
    return false;
  }
}

/** Files written to the database in one go. */
const CHUNK = 500;

/** How often a start goes on with the same job. */
const MAX_RESUMES = 3;

const asked = new Map<string, Promise<boolean>>();
/**
 * Whether a file or folder is there; undefined: a dead network mount, which does not answer at all. Such a
 * question keeps a thread busy, so it is not asked again before it is answered.
 */
async function isThere(file: string): Promise<boolean | undefined> {
  let answer = asked.get(file);
  if (!answer) {
    answer = exists(file)
      .catch(() => false)
      .finally(() => asked.delete(file));
    asked.set(file, answer);
  }
  return Promise.race([answer, new Promise<undefined>((resolve) => setTimeout(resolve, 2_000, undefined).unref())]);
}

const toRecord = (o: Operation): OperationRecord => ({
  action: o.action as Action,
  from: o.fromPath,
  to: o.toPath,
  size: o.size,
  inode: o.inode,
  backup: o.backupPath ?? undefined,
  createdDirs: o.createdDirs,
});

/** What an inbox notification tells about one file: the match (title, year, episode) and why it waits. */
export function inboxEntry(item: Pick<JobItem, "id" | "sourcePath" | "matchJson" | "parsedJson">, reason: string): InboxEntry {
  const best = item.matchJson?.best;
  const episodes = item.matchJson?.episodes ?? [];
  const pad = (n: number) => String(n).padStart(2, "0");
  // Episode unknown at the provider: the numbers the name gives, like the formatter does.
  const season = episodes[0]?.season ?? item.parsedJson?.season;
  const numbers = episodes.length ? episodes.map((e) => e.episode) : (item.parsedJson?.episodes ?? []);
  const track = item.matchJson?.track;
  const episode =
    best?.kind === "series" && season !== undefined && numbers.length
      ? `S${pad(season)}${numbers.map((n) => `E${pad(n)}`).join("")}`
      : best?.kind === "album" && track
        ? `${(best.discCount ?? 1) > 1 ? `${track.disc}-` : ""}${pad(track.position)}`
        : undefined;
  return {
    itemId: item.id,
    file: path.basename(item.sourcePath),
    ...(best ? { title: best.title, ...(best.year ? { year: best.year } : {}) } : {}),
    ...(episode ? { episode } : {}),
    reason,
  };
}

export type TargetPatch = Partial<Pick<JobConfig, "mode" | "preset" | "template" | "formats" | "rules">> & {
  /** One folder for every file; null: none. */
  targetRoot?: string | null;
  /** "library": the library folders by kind; null: none (renamed in place). */
  targets?: "library" | null;
};

/**
 * Runs the job pipeline (scan → parse → match → preview → execute → undo) in the server process.
 * Long work never runs inside a server function: functions enqueue and return the job id.
 * Two queues, one job at a time in each: file operations on the same disks gain nothing from
 * parallelism, but a preview need not wait until a large film is copied.
 */
export class JobService {
  private queues: Record<"analysis" | "files", Promise<unknown>> = { analysis: Promise.resolve(), files: Promise.resolve() };
  private readonly aborts = new Map<number, AbortController>();
  private readonly metaCache = new Map<string, FileMeta>();

  constructor(private readonly deps: JobServiceDeps) {}

  private settings() {
    return getSettings(this.deps.db);
  }

  /** `files`: everything that changes files, one after another. `analysis`: scan and match. */
  private serial<T>(queue: "analysis" | "files", work: () => Promise<T>): Promise<T> {
    const run = this.queues[queue].then(work);
    this.queues[queue] = run.catch((e) => this.deps.log.error({ err: e }, "Job failed"));
    return run;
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
      await Promise.all([seen.analysis, seen.files]);
      // An analysis may have queued its files meanwhile
    } while (seen.analysis !== this.queues.analysis || seen.files !== this.queues.files);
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
      (!BUSY.includes(job.status) && (await this.reachable(job)) ? reachable : waiting).push(old);
    }
    // In the file queue, and all before the first one goes on: nothing may be tidied up under a running job
    await this.serial("files", async () => {
      for (const old of reachable) {
        const job = getJob(db, old.id);
        if (!job?.config.interrupted) continue;
        if (BUSY.includes(job.status)) {
          waiting.push(old);
          continue;
        }
        try {
          await this.tidyUp(job);
          if (job.kind !== "manual" && !job.config.abandoned) this.resumeJob(job.id, job.config.interrupted);
        } catch (err) {
          log.error({ err, jobId: old.id }, "Interrupted job could not continue");
        }
      }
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

  /** What was still open: every file with a target, and its companions. */
  private openFiles(job: Job): { from: string; to: string }[] {
    return allItems(this.deps.db, job.id)
      .filter((i) => i.state === "ready" && !i.excluded && i.targetPath)
      .flatMap((i) => [{ from: i.sourcePath, to: i.targetPath! }, ...i.companions.filter((c) => c.to)]);
  }

  private async reachable(job: Job): Promise<boolean> {
    const { interrupted, step } = job.config;
    const running = interrupted === "executing";
    const files = running ? this.openFiles(job) : [];
    if (await this.missingLibrary(job, files)) return false;
    for (const dir of new Set(files.map((f) => path.dirname(f.to)))) if ((await isThere(dir)) === undefined) return false;
    const sources = running ? files.map((f) => f.from) : job.sourcePaths;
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
  private async missingLibrary(job: Job, files: { to: string }[]): Promise<boolean> {
    for (const root of jobTargetRoots(job.config)) if (files.some((f) => isInside(f.to, root)) && !(await isThere(root))) return true;
    return false;
  }

  /** Whether `resume` starts this job over: it had no result yet that a user could have worked with. */
  private startsOver(job: Job): boolean {
    const { interrupted, abandoned } = job.config;
    if (!interrupted || interrupted === "executing" || abandoned || job.kind === "manual") return false;
    const items = allItems(this.deps.db, job.id);
    const ids = items.map((i) => i.id);
    return !items.some((i) => i.state === "done") && !inboxItems(this.deps.db, ids).length;
  }

  /** Completes or takes back the file the server stopped at. */
  private async tidyUp(job: Job) {
    const { db, log } = this.deps;
    const { interrupted, step } = job.config;
    if (step) {
      const record = await recoverStep(step);
      const item = getItem(db, step.itemId);
      // All at once: a crash in between would add the file a second time
      db.transaction(() => {
        if (record && item) {
          this.record(job.id, item.id, record);
          if (job.kind === "manual" && !item.companions.some((c) => c.to))
            updateItem(db, item.id, { state: "done", targetPath: record.to });
        }
        this.tidied(job.id);
      });
      if (record && item) log.info({ to: record.to }, "File of the last run added to the history");
      return;
    }
    if (interrupted === "executing") {
      // Interrupted under a version that did not note its steps
      for (const { from, to } of this.openFiles(job)) {
        const target = path.join(await realpathOrName(path.dirname(to)), path.basename(to));
        if (await removePartial(from, target)) log.info({ to }, "Partial copy of the last run removed");
        const restored = await restoreInterrupted(from, target, (b) => isRecordedBackup(db, b));
        if (restored) log.info({ to }, "File that was being replaced put back");
      }
    }
    this.tidied(job.id);
  }

  private tidied(jobId: number) {
    const { interrupted: _, step: __, ...config } = getJob(this.deps.db, jobId)!.config;
    updateJob(this.deps.db, jobId, { config });
  }

  /** The files of an interrupted run that go on by themselves; undefined: there was none. */
  private openRun(job: Job): number[] {
    const { interrupted, running = [], alwaysReview, abandoned } = job.config;
    if (interrupted !== "executing" || job.kind === "manual" || abandoned || this.watchOff(job)) return [];
    return allItems(this.deps.db, job.id)
      .filter((i) => running.includes(i.id) && (i.approved || !alwaysReview) && !this.takenWhileWaiting(i))
      .map((i) => i.id);
  }

  /** Interrupted files that do not run along go into the inbox. Returns those that are moved already: they are only finished. */
  private leftOver(job: Job, chosen: number[]): number[] {
    const { interrupted, running = [] } = job.config;
    if (interrupted !== "executing") return [];
    const open = allItems(this.deps.db, job.id).filter(
      (i) => i.state === "ready" && !i.excluded && i.targetPath && running.includes(i.id) && !chosen.includes(i.id),
    );
    const moved = open.filter((i) => operationsOfItem(this.deps.db, i.id).length);
    const parked = open.filter((i) => !moved.includes(i) && !this.takenWhileWaiting(i));
    for (const item of parked) this.park(item, job);
    if (parked.length) this.deps.bus.emit({ type: "inbox.added", itemIds: parked.map((i) => i.id) });
    return moved.map((i) => i.id);
  }

  /** The user switched the watch folder off: its files wait for them. */
  private watchOff(job: Job): boolean {
    return Boolean(job.watchFolderId && !listWatchFolders(this.deps.db).find((w) => w.id === job.watchFolderId)?.enabled);
  }

  /** While its job waited for a drive, a watch folder took the file. One that is moved already is only finished here. */
  private takenWhileWaiting(item: JobItem): boolean {
    return inNewerJob(this.deps.db, item) && !operationsOfItem(this.deps.db, item.id).length;
  }

  private resumeJob(id: number, was: InterruptedJob["status"]) {
    const { db, log } = this.deps;
    const job = getJob(db, id)!;
    const { running = [], ...rest } = job.config;
    const config: JobConfig = { ...rest, resumed: (rest.resumed ?? 0) + 1, alwaysReview: rest.alwaysReview || this.watchOff(job) };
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
      if (this.takenWhileWaiting(item)) continue;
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
    for (const p of input.paths) resolved.push(await resolveInRoots(p, allowedRoots(settings)));
    // A copy: the caller's config object stays as it was.
    const config: JobConfig = { ...input.config };
    if (config.targetRoot) config.targetRoot = await resolveInRoots(config.targetRoot, allowedRoots(settings));
    config.targets = await this.resolveTargetFolders(config.targets, allowedRoots(settings));
    const job = createJob(this.deps.db, {
      sourcePaths: resolved,
      config,
      kind: input.kind ?? "manual",
      watchFolderId: input.watchFolderId ?? null,
    });
    void this.enqueue("analysis", job.id, (signal) => this.analyze(job.id, signal)).catch(() => {});
    return job;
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
      const parsed: Parsed[] = [];
      const loose = new Set<string>();
      const breathe = pacer();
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
        const known = job.kind === "watch" && !rootIsFile ? knownSourcePaths(db, root) : undefined;
        for (const f of result.files) {
          if (known?.has(f.path)) continue;
          await breathe();
          // While this job waited for its drive, a watch folder took the file
          if (job.config.resumed && inNewerJob(db, { jobId, sourcePath: f.path })) continue;
          files.push(f);
          if (music) {
            // A file given on its own is a release of one track; the tags are read below, with ffprobe.
            if (rootIsFile) loose.add(f.path);
            parsed.push(parseTrack(f.path, { loose: rootIsFile }));
            continue;
          }
          // The source folder's own name is context too: "Severance.S02.German.DL-GRP/204.mkv".
          parsed.push(
            parse(rootIsFile ? path.join(path.basename(path.dirname(f.path)), f.relative) : path.join(path.basename(root), f.relative)),
          );
        }
      }
      if (signal.aborted) return this.finishCancelled(job);
      if (music) await this.probeMusic(files, parsed, loose);
      else if (mode !== "rules") await this.probeMissing(files, parsed);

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

      let matches = new Map<string, MatchResult>();
      if (mode !== "rules") {
        this.progress(job, "matching", 0, files.length);
        const { results, error } = await this.match(
          job,
          rows.map((r, i) => ({ key: String(r.id), parsed: parsed[i]! })),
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

      await this.computePreview(jobId);
      const counts = countItemsByState(db, jobId);
      this.progress(job, "ready", files.length, files.length);
      this.deps.log.info({ jobId, files: files.length, counts }, "Job analysed");

      // Watch folders and download-client hooks run on their own: sure matches go through.
      if (job.kind !== "manual") this.autoProcess(jobId);
    } catch (e) {
      updateJob(db, jobId, { status: "failed", error: (e as Error).message, finishedAt: new Date() });
      this.deps.bus.emit({ type: "job.progress", jobId, status: "failed", done: 0, total: 0 });
      throw e;
    }
  }

  /** Matches files with the job's source; `error` is the first one of a source that did not answer. */
  private async match(job: Job, inputs: { key: string; parsed: Parsed }[], onProgress?: (done: number, total: number) => void) {
    const settings = this.settings();
    const provider = this.deps.provider(settings, { series: job.config.provider, media: job.config.media });
    if (!provider) {
      if (job.kind === "manual") throw new JobError(NO_PROVIDER);
      // Nobody is looking at a watch job: its files wait in the inbox until a key is set.
      const none: MatchResult = { episodes: [], alternatives: [], confidence: 0, reasons: [NO_PROVIDER], sourceFailed: true };
      return { results: new Map(inputs.map((i) => [i.key, { ...none }])), error: undefined };
    }
    let error: unknown;
    const results = await matchAll(inputs, provider, {
      language: job.config.language ?? settings.language,
      order: job.config.order,
      overrides: listOverrides(this.deps.db),
      onProgress,
      onError: (e, title) => {
        error ??= e;
        this.deps.log.error({ err: e, jobId: job.id, title }, "Metadata source did not answer");
      },
    });
    return { results, error };
  }

  /**
   * Looks up the inbox files again whose source did not answer (`sourceFailed`); sure matches then run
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
    const open = () => allItems(db, jobId).filter((i) => i.state === "needs_review" && (i.matchJson as StoredMatch | null)?.sourceFailed);
    const items = open();
    if (!items.length) return 0;
    const { status, progressDone, progressTotal } = job;
    // Busy meanwhile, so that nobody changes a file under the new match.
    this.progress(job, "matching", 0, items.length);
    const answered: number[] = [];
    try {
      const { results } = await this.match(
        job,
        items.map((i) => ({ key: String(i.id), parsed: i.parsedJson as Parsed })),
      );
      if (signal.aborted) return items.length;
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
      if (answered.length) await this.computePreview(jobId, undefined, new Set(answered));
    } finally {
      // Unless an undo set another status meanwhile
      if (getJob(db, jobId)?.status === "matching") this.progress(job, status, progressDone, progressTotal);
    }
    const run: number[] = [];
    for (const id of answered) {
      const item = getItem(db, id)!;
      if (item.state === "ready" && !job.config.alwaysReview && !signal.aborted) {
        run.push(id);
        removeFromInbox(db, id);
      } else this.park(item, job);
    }
    if (answered.length) bus.emit({ type: "inbox.added", itemIds: answered });
    if (run.length) this.runQueued(jobId, run);
    return items.length - answered.length;
  }

  /** Puts a file into the inbox and returns the reason shown there. */
  private park(item: JobItem, job: Job): string {
    const reason = item.reasons[0] ?? msg("jobs_reason_belowThreshold");
    const shown = job.config.alwaysReview ? (item.reasons[0] ? `${ALWAYS_REVIEW}: ${reason}` : ALWAYS_REVIEW) : reason;
    addToInbox(this.deps.db, item.id, shown);
    updateItem(this.deps.db, item.id, { state: "needs_review" });
    return shown;
  }

  /** Hands sure matches to the file queue without waiting for them; errors end up in the log and the job. */
  private runQueued(jobId: number, itemIds?: number[]) {
    void this.executeNow(jobId, { itemIds, auto: true }).catch(() => {});
  }

  /**
   * Names without resolution or codec ("Severance/Staffel 2/06.mkv"): read them from the
   * container with ffprobe, if installed (it is in the Docker image). Four at a time.
   */
  private async probeMissing(files: ScannedFile[], parsed: Parsed[]) {
    const todo = files.map((f, i) => ({ f, p: parsed[i]! })).filter(({ p }) => !p.release.resolution || !p.release.videoCodec);
    for (let i = 0; i < todo.length; i += 4) {
      // Without ffprobe `probe` answers at once (see `prober`): an unreadable first file no longer
      // stops the rest.
      const infos = await Promise.all(todo.slice(i, i + 4).map(({ f }) => this.deps.probe?.(f.path)));
      infos.forEach((info, k) => {
        const { p } = todo[i + k]!;
        if (!info) return;
        p.release.resolution ??= info.resolution;
        p.release.videoCodec ??= info.videoCodec;
      });
    }
  }

  /**
   * Tags and lengths of music files: they decide which album a file is on. Without ffprobe the
   * names have to do (and the match never runs by itself, see the matcher). Four at a time.
   */
  private async probeMusic(files: ScannedFile[], parsed: Parsed[], loose: Set<string>) {
    for (let i = 0; i < files.length; i += 4) {
      const infos = await Promise.all(files.slice(i, i + 4).map((f) => this.deps.probe?.(f.path)));
      infos.forEach((info, k) => {
        const f = files[i + k]!;
        if (info) parsed[i + k] = parseTrack(f.path, { probe: info, loose: loose.has(f.path) });
      });
    }
  }

  /**
   * What keep-better knows about a file: the parsed name (for the existing file the name it
   * had before namarr renamed it, since the new name rarely says "BluRay") plus ffprobe.
   */
  private async quality(file: string, incoming?: JobItem): Promise<Quality> {
    const release = incoming
      ? (incoming.parsedJson?.release ?? parse(file).release)
      : (findDoneItemByTarget(this.deps.db, file)?.parsedJson?.release ?? parse(file).release);
    return qualityOf(release, await this.deps.probe?.(file));
  }

  private finishCancelled(job: Job) {
    updateJob(this.deps.db, job.id, { status: "cancelled", finishedAt: new Date() });
    this.deps.bus.emit({ type: "job.progress", jobId: job.id, status: "cancelled", done: 0, total: 0 });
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

  private async toInput(item: JobItem): Promise<PreviewInput> {
    let mtime = new Date(0);
    let birthtime = new Date(0);
    try {
      const st = await fs.stat(item.sourcePath);
      mtime = st.mtime;
      birthtime = st.birthtime;
    } catch {
      // file vanished; the item fails on execution
    }
    const file: ScannedFile = {
      path: item.sourcePath,
      relative: path.basename(item.sourcePath),
      size: item.size,
      mtime,
      birthtime,
      inode: 0,
      companions: item.companions.map((c) => ({ path: c.from, suffix: c.suffix ?? "" })),
    };
    return {
      file,
      parsed: item.parsedJson as Parsed,
      match: (item.matchJson as StoredMatch | null) ?? undefined,
      targetOverride: item.overrideTarget ?? undefined,
      excluded: item.excluded,
      approved: item.approved,
    };
  }

  /** Library folders must lie inside the allowed folders too, like every other target. */
  private async resolveTargetFolders(targets: JobConfig["targets"], roots: string[]): Promise<JobConfig["targets"]> {
    if (!targets) return undefined;
    const resolve = async (p?: string) => (p ? resolveInRoots(p, roots) : undefined);
    return { movie: await resolve(targets.movie), series: await resolve(targets.series), music: await resolve(targets.music) };
  }

  private previewConfig(config: JobConfig): PreviewConfig {
    return {
      mode: config.mode,
      preset: config.preset,
      template: config.template,
      rules: (config.rules ?? []) as Rule[],
      targetRoot: config.targetRoot,
      targets: config.targets,
      autoThreshold: config.autoThreshold,
    };
  }

  /** Recomputes targets from stored parse and match results, without matching again. */
  async recompute(jobId: number, patch?: TargetPatch) {
    const job = getJob(this.deps.db, jobId);
    if (!job) throw new JobError(JOB_NOT_FOUND);
    this.assertIdle(job);
    return this.computePreview(jobId, patch);
  }

  private async computePreview(jobId: number, patch?: TargetPatch, only?: Set<number>) {
    const { db } = this.deps;
    let job = getJob(db, jobId);
    if (!job) throw new JobError(JOB_NOT_FOUND);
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
        config.targets = await this.resolveTargetFolders({ movie, series, music }, allowedRoots(settings));
      }
      job = updateJob(db, jobId, { config })!;
    }
    // Undone files are back at their source and can be renamed again.
    const items = allItems(db, jobId).filter((i) => i.state !== "done");
    const inputs = await mapLimit(items, FS_CONCURRENCY, (i) => this.toInput(i));
    if (job.config.mode !== "rules") await this.loadIdsFor(job.config, items, inputs);
    if (job.config.mode !== "media" && needsMetadata(job.config.rules ?? [])) await this.loadMetadata(inputs);
    const preview = await buildPreviewPaced(inputs, this.previewConfig(job.config));
    await this.markExisting(preview, job.config.action);
    const changed: number[] = [];
    db.transaction(() => {
      // Renamed since the look at the disk began: that is final.
      const done = doneItems(db, jobId);
      const updates: Parameters<typeof updatePreviews>[1] = [];
      preview.forEach((p, i) => {
        const item = items[i]!;
        if ((only && !only.has(item.id)) || done.has(item.id)) return;
        const next = {
          targetPath: p.target ?? null,
          state: p.state === "parsed" ? ("needs_review" as const) : p.state,
          confidence: p.confidence,
          reasons: p.reasons,
          conflict: p.conflict ?? null,
          companions: p.companions.map((c, k) => ({ ...c, suffix: item.companions[k]?.suffix })),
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
        if (JSON.stringify(next) === JSON.stringify(before)) return;
        updates.push({ id: item.id, values: next });
        changed.push(item.id);
      });
      updatePreviews(db, updates);
    });
    if (changed.length) this.deps.bus.emit({ type: "item.updated", jobId, itemIds: changed });
    return countItemsByState(db, jobId);
  }

  /** `{imdb}` and `{tvdb}` in the template: the matches need the IDs from the details of their title. */
  private async loadIdsFor(config: JobConfig, items: JobItem[], inputs: PreviewInput[]) {
    if (![config.template?.movie, config.template?.episode].some((t) => t && usesIds(t))) return;
    const matches = inputs.map((i) => i.match).filter((m): m is MatchResult => Boolean(m?.best && !m.best.ids));
    if (!matches.length) return;
    const settings = this.settings();
    const provider = this.deps.provider(settings, { series: config.provider, media: config.media });
    if (!provider) return;
    const changed = new Set(await loadIds(matches, provider, { language: config.language ?? settings.language }));
    this.deps.db.transaction(() => {
      inputs.forEach((input, i) => {
        if (input.match && changed.has(input.match)) updateItem(this.deps.db, items[i]!.id, { matchJson: input.match });
      });
    });
  }

  /**
   * EXIF dates and audio tags for metadata rules. The workbench recomputes the preview on every
   * rule change, so results are cached per file version (path, size, mtime). Eight at a time.
   */
  private async loadMetadata(inputs: PreviewInput[]) {
    const key = (f: ScannedFile) => `${f.path}|${f.size}|${f.mtime.getTime()}`;
    const todo = inputs.filter((i) => !this.metaCache.has(key(i.file)));
    for (let i = 0; i < todo.length; i += 8) {
      const metas = await Promise.all(todo.slice(i, i + 8).map((t) => readMetadata(t.file.path, this.deps.probe)));
      for (const [k, m] of metas.entries()) this.metaCache.set(key(todo[i + k]!.file), m);
    }
    for (const input of inputs) input.meta = this.metaCache.get(key(input.file));
    // Keep the cache bounded: drop the oldest entries.
    for (const k of this.metaCache.keys()) {
      if (this.metaCache.size <= 20_000) break;
      this.metaCache.delete(k);
    }
  }

  /** An existing target is a conflict unless the policy resolves it. */
  private async markExisting(items: PreviewItem[], action: Action) {
    const there = new Set<PreviewItem>();
    await mapLimit(items, FS_CONCURRENCY, async (item) => {
      if (item.target && item.target !== item.source && (await exists(item.target))) there.add(item);
    });
    // In the order of the run: a name that another file of the job really gives up is free by then
    const free = new Leaving();
    for (const item of orderMoves(items, movesOf)) {
      if (!item.conflict && there.has(item) && !(await free.has(item.target!))) {
        item.conflict = "exists";
        item.reasons = [...item.reasons, TARGET_EXISTS];
      }
      if (action !== "copy" && item.state === "ready" && !item.conflict)
        for (const { from, to } of movesOf(item)) if (from !== to) free.add(from);
    }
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
    },
  ) {
    const { db } = this.deps;
    const item = getItem(db, itemId);
    if (!item) throw new JobError(msg("jobs_error_fileNotFound"));
    if (item.state === "done") throw new JobError(msg("jobs_error_alreadyRenamed"));
    const job = getJob(db, item.jobId)!;
    this.assertIdle(job);
    const values: Parameters<typeof updateItem>[2] = {};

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
        saveOverride(db, { pattern, provider: best.provider, externalId: best.id, seasonOffset: 0 });
      }
    }
    Object.assign(values, await this.itemChanges(item, job, change));
    this.assertUnchanged(item);
    updateItem(db, itemId, values);
    await this.computePreview(item.jobId);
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
    return (item: JobItem): StoredMatch => ({
      best,
      episodes: best.kind === "series" ? resolveEpisodes(entryParsed(best, item.parsedJson as Parsed), list) : [],
      alternatives: (item.matchJson as StoredMatch | null)?.alternatives ?? [],
      confidence: 1,
      reasons: [msg("jobs_reason_chosenManually")],
      overridden: true,
    });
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
      const items = all.filter((i) => waiting.has(i.id) && !i.excluded);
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
          const folder = music.loose ? `#${item.id}` : (music.folder ?? `#${item.id}`);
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
        if (remember && pattern) saveOverride(db, { pattern, provider: best.provider, externalId: best.id, seasonOffset: 0 });
        await this.computePreview(job.id);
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
      await this.computePreview(job.id);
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
    const siblings = allItems(db, job.id).filter(
      (i) =>
        i.id === item.id ||
        (!parsed.music?.loose &&
          folder !== undefined &&
          (i.parsedJson as Parsed | null)?.music?.folder === folder &&
          !(i.parsedJson as Parsed).music?.loose),
    );
    const files: AlbumFile[] = siblings.map((i) => ({ key: String(i.id), music: (i.parsedJson as Parsed).music! }));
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
          reasons: [msg("jobs_reason_chosenManually")],
          overridden: true,
          track: a?.track,
          extraTrack: a?.extra || undefined,
        };
        // Choosing the release decides for the whole album: its other tracks are approved with it.
        updateItem(db, sibling.id, { matchJson: match, ...(sibling.id === item.id ? own : change.approve ? { approved: true } : {}) });
      }
    });
    const pattern = overridePattern(parsed);
    if (change.remember && pattern) saveOverride(db, { pattern, provider: best.provider, externalId: best.id, seasonOffset: 0 });
    await this.computePreview(item.jobId);
    return getItem(db, item.id)!;
  }

  /** Target, exclusion and approval of one file, as `updateItem` stores them. */
  private async itemChanges(item: JobItem, job: Job, change: { targetPath?: string | null; excluded?: boolean; approve?: boolean }) {
    const values: Parameters<typeof updateItem>[2] = {};
    if (change.targetPath !== undefined) {
      if (change.targetPath) {
        const root = job.config.targetRoot ?? path.dirname(item.sourcePath);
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
      await this.computePreview(jobId);
      ready.set(
        jobId,
        ids.filter((id) => getItem(db, id)?.state === "ready"),
      );
    }
    return ready;
  }

  // ---------- execute ----------

  /**
   * Queues the execution. Validation errors throw synchronously, so a caller that does not
   * wait for the result still learns that the job is busy or missing.
   */
  executeNow(jobId: number, options: { action?: Action; conflictPolicy?: ConflictPolicy; itemIds?: number[]; auto?: boolean } = {}) {
    const { db } = this.deps;
    const job = getJob(db, jobId);
    if (!job) throw new JobError(JOB_NOT_FOUND);
    this.assertIdle(job);
    if (this.startsOver(job)) throw new JobError(JOB_WAITS);
    // What a restart interrupted runs along: after this run nobody would think of it any more
    const itemIds = options.itemIds && [...new Set([...options.itemIds, ...this.openRun(job)])];
    const openBefore = job.config.interrupted === "executing" ? (job.config.running ?? []) : [];
    const ready = () => allItems(db, jobId).filter((i) => i.state === "ready" && !i.excluded && i.targetPath);
    updateJob(db, jobId, {
      config: {
        ...job.config,
        action: options.action ?? job.config.action,
        conflictPolicy: options.conflictPolicy ?? job.config.conflictPolicy,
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
      if ((before.kind !== "manual" || before.config.step) && !(await this.reachable(before))) throw new JobError(JOB_WAITS);
      await this.tidyUp(before);
      if (before.kind !== "manual" && onlyItems) onlyItems = [...onlyItems, ...this.leftOver(before, onlyItems)];
    } else if (auto && before.config.resumed && (await this.missingLibrary(before, this.openFiles(before)))) {
      // It went on by itself, and only its analysis told where the files go: wait like the others
      const config: JobConfig = { ...before.config, interrupted: "executing", resumed: before.config.resumed - 1 };
      updateJob(db, jobId, { status: "failed", error: JOB_WAITS, finishedAt: new Date(), config });
      this.late.push({ id: jobId, status: "executing" });
      throw new JobError(JOB_WAITS);
    }
    const job = getJob(db, jobId)!;
    const settings = this.settings();
    const action = job.config.action;
    const conflict = job.config.conflictPolicy;
    const chosen = onlyItems && new Set(onlyItems);
    const all = allItems(db, jobId);
    const items = orderMoves(
      all.filter((i) => i.state === "ready" && !i.excluded && i.targetPath && (!chosen || chosen.has(i.id))),
      (i) => movesOf({ source: i.sourcePath, target: i.targetPath ?? undefined, companions: i.companions }),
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
    const replaces = conflict === "overwrite" || conflict === "keep-better";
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

    for (const [index, item] of items.entries()) {
      if (signal.aborted) break;
      const name = path.basename(item.sourcePath);
      const note = (step: OperationStep) => setStep(db, { ...step, jobId, itemId: item.id });
      if (action !== "test") reportBytes(name, bytesBefore, true);
      try {
        // Reported twice (hook and watch folder): another job has already moved it.
        // A crash after the file and before its companions: only those are left to do.
        const before = operationsOfItem(db, item.id);
        const earlier = before.find((o) => o.fromPath === item.sourcePath);
        if (!earlier && !(await exists(item.sourcePath)) && takenByOtherJob(db, item)) {
          updateItem(db, item.id, { state: "skipped", reasons: [msg("jobs_reason_takenByOtherJob")] });
          summary.skipped++;
          continue;
        }
        const target = await resolveInRoots(item.targetPath!, allowedRoots(settings));
        if (replaces && action !== "test")
          for (const t of [target, ...item.companions.map((c) => c.to)])
            if (t && (await isWaiting(t, item))) throw new JobError(msg("jobs_error_nameInUse"));
        const quality =
          conflict === "keep-better"
            ? (file: string, role: string) => this.quality(file, role === "incoming" ? item : undefined)
            : undefined;
        const result: OperationResult = earlier
          ? { status: "done", record: toRecord(earlier) }
          : await executeOperation(
              { from: item.sourcePath, to: target, action },
              { conflict, quality, abort: signal, onStep: note, onBytes: (done) => reportBytes(name, bytesBefore + done) },
            );
        // Cancelled inside the copy: the file is where it was, so the item stays ready.
        if (result.status === "failed" && signal.aborted) break;
        if (result.status === "done") {
          if (!earlier) this.record(jobId, item.id, result.record);
          if (action !== "copy") moved(item.sourcePath);
          // Companions follow their main file with the same action. Subtitles of a replaced
          // worse file belong to it, so they are replaced too instead of compared by size; when
          // the main file replaced nothing, an existing subtitle is not this release's to replace.
          const companionConflict = conflict === "keep-better" ? (result.record.backup ? "overwrite" : "skip") : conflict;
          const companionErrors: string[] = [];
          for (const c of item.companions) {
            if (!c.to || before.some((o) => o.fromPath === c.from)) continue;
            const cr = await executeOperation(
              { from: c.from, to: await resolveInRoots(c.to, allowedRoots(settings)), action },
              { conflict: companionConflict, onStep: note },
            );
            if (cr.status === "done") {
              this.record(jobId, item.id, cr.record);
              if (action !== "copy") moved(c.from);
            } else if (cr.status === "failed") companionErrors.push(`${path.basename(c.from)}: ${cr.error}`);
            else if (cr.status === "skipped") companionErrors.push(`${path.basename(c.from)}: ${cr.reason}`);
          }
          updateItem(db, item.id, {
            state: "done",
            targetPath: result.record.to,
            error: companionErrors.join("; ") || null,
            ...(result.note ? { reasons: [...item.reasons, result.note] } : {}),
          });
          removeFromInbox(db, item.id);
          summary.done++;
          if (action === "move")
            await cleanupStop(job, item.sourcePath, settings)
              .then((stop) => cleanupEmptyDirs(path.dirname(item.sourcePath), stop))
              .catch(() => []);
        } else if (result.status === "tested") {
          const taken = result.conflict && !(await leaving.has(target));
          if (!taken) leaving.add(item.sourcePath);
          updateItem(db, item.id, {
            reasons: [...item.reasons, taken ? msg("jobs_test_targetExists") : msg("jobs_test_ok")],
          });
        } else if (result.status === "skipped") {
          updateItem(db, item.id, { state: "skipped", reasons: [...item.reasons, result.reason] });
          summary.skipped++;
        } else {
          updateItem(db, item.id, { state: "failed", error: result.error });
          summary.failed++;
        }
      } catch (e) {
        updateItem(db, item.id, { state: "failed", error: (e as Error).message });
        summary.failed++;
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

    const status = action === "test" ? "ready" : signal.aborted ? "cancelled" : summary.failed && !summary.done ? "failed" : "done";
    setStep(db, undefined);
    const { running: _, resumed: __, abandoned: ___, ...rest } = getJob(db, jobId)!.config;
    updateJob(db, jobId, { status, finishedAt: new Date(), config: rest });
    bus.emit({ type: "job.progress", jobId, status, done: items.length, total: items.length });
    if (action !== "test") {
      const notify = this.deps.notify ?? ((s, sum) => afterExecution(s, sum, this.notifyLog));
      this.inBackground(notify(settings, summary));
    }
    return summary;
  }

  private record(jobId: number, jobItemId: number, r: OperationRecord) {
    const { db } = this.deps;
    db.transaction(() => {
      setStep(db, undefined);
      insertOperation(db, {
        jobId,
        jobItemId,
        action: r.action,
        fromPath: r.from,
        toPath: r.to,
        size: r.size,
        inode: r.inode,
        backupPath: r.backup ?? null,
        createdDirs: r.createdDirs,
        // The default of the column knows only whole seconds
        executedAt: new Date(),
      });
    });
  }

  // ---------- backups ----------

  /** In the file queue: an undo must not find a backup half gone. */
  deleteBackups(which: { operationIds?: number[]; olderThanDays?: number; upTo?: number }) {
    // The time of the click: what jobs before it in the queue still replace was not confirmed
    const now = Date.now();
    return this.serial("files", () => deleteBackups(this.deps.db, which, now));
  }

  // ---------- undo ----------

  /** Undo a whole job, some of its files, or single operations. Newest first, in the file queue. */
  undo(target: { jobId?: number; itemIds?: number[]; operationIds?: number[]; since?: Date }) {
    return this.serial("files", () => this.undoNow(target));
  }

  private async undoNow(target: { jobId?: number; itemIds?: number[]; operationIds?: number[]; since?: Date }) {
    const { db, bus } = this.deps;
    let ops = listOperations(db, { jobId: target.jobId, limit: 100_000, until: target.since });
    if (target.itemIds) ops = ops.filter((o) => o.jobItemId !== null && target.itemIds!.includes(o.jobItemId));
    if (target.operationIds) ops = ops.filter((o) => target.operationIds!.includes(o.id));
    const undone: number[] = [];
    const failed: { id: number; reason: string }[] = [];
    for (const op of ops) {
      const result = await undoOperation(toRecord(op));
      if (result.status === "undone") {
        undone.push(op.id);
        // At once: the next file may take minutes, and the watch folder already sees this one.
        markUndone(db, [op.id]);
      } else failed.push({ id: op.id, reason: result.reason });
    }
    const done = new Set(undone);
    const jobIds = [...new Set(ops.map((o) => o.jobId).filter((j): j is number => j !== null))];
    for (const jobId of jobIds) {
      const remaining = listOperations(db, { jobId, limit: 100_000 });
      const stillApplied = new Set(remaining.map((o) => o.jobItemId));
      const itemIds = [...new Set(ops.filter((o) => o.jobId === jobId && done.has(o.id) && o.jobItemId).map((o) => o.jobItemId!))];
      db.transaction(() => {
        const applied = doneItems(db, jobId);
        // Only when the main file and all its companions went back is the item undone.
        for (const id of itemIds) if (!stillApplied.has(id) && applied.has(id)) updateItem(db, id, { state: "undone", approved: false });
      });
      if (!remaining.length) updateJob(db, jobId, { status: "undone" });
      bus.emit({ type: "item.updated", jobId, itemIds });
    }
    if (undone.length) this.inBackground(afterUndo(this.settings(), this.notifyLog));
    return { undone: undone.length, failed };
  }
}
