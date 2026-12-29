import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type Choice,
  choiceKey,
  conversionPartOf,
  convertVideo,
  encodeArgs,
  endOrphanedConversion,
  exists,
  FORMATS,
  inspectVideo,
  isInside,
  lookToConvert,
  mapLimit,
  msg,
  type OperationRecord,
  Pause,
  probeVerdict,
  QUALITIES,
  recoverReplace,
  removeConversionLeftovers,
  resolveInRoots,
  runFfmpeg,
  targetOf,
  type VideoSource,
} from "@namarr/core";
import {
  addConversion,
  allowedRoots,
  type Conversion,
  conversionOperation,
  convertLeftovers,
  type Db,
  getConversion,
  getLibraryFileById,
  getLibraryFileByPath,
  getSettings,
  insertOperation,
  isBeingHandled,
  isConversionOpen,
  isConvertPaused,
  type LibraryFileRow,
  listConversions,
  listEncodeSpeeds,
  moveLibraryFilePath,
  noteConvertLeftover,
  removeConversions,
  removeLibraryFileByPath,
  saveEncodeSpeed,
  setConversion,
  setConvertPaused,
  setFileSize,
} from "@namarr/db";
import { convertSeconds, resolutionClass, type Speed } from "~/lib/encode-speed";
import { convertedSize, convertRefusal } from "~/lib/library-savings";
import type { EventBus } from "./events.server.ts";
import { isThere } from "./job-recovery.server.ts";

/**
 * Converting whole videos: a queue in the database, one file at a time. Only what the user queued. The new file is
 * written next to the old one; only the exchange of the two runs in the file queue of the jobs, so that renames do not
 * wait for hours.
 */

export type ConvertDeps = {
  db: Db;
  bus: EventBus;
  log: { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
  ffmpeg: string;
  ffprobe: string;
  inFileQueue: <T>(work: () => Promise<T>) => Promise<T>;
  settleFirst?: () => Promise<void>;
  /** The titles whose files changed: they are looked into again. */
  changed: (titleIds: number[]) => void;
  /** Tells the media servers. */
  refresh: () => Promise<void>;
  /** Somebody watches, or a sample runs: nothing is measured then. */
  busy?: () => boolean;
  pollMs?: number;
  /** How long the exchange of the files waits before it asks again whether a job still has the file. */
  busyMs?: number;
  freeSpace?: (dir: string) => Promise<number | undefined>;
};

export type ConvertEstimate = { size?: number; seconds?: number };

export type ConvertEstimates = {
  name: string;
  size: number;
  /** Another name holds the file (a seeding download): deleting the backup frees nothing. */
  hardlinked: boolean;
  /** Not Matroska: the new file gets this name. */
  newName?: string;
  /** Why it is not converted, as far as the library knows (`msg`). */
  refused?: string;
  /** By `choiceKey`. */
  choices: Record<string, ConvertEstimate>;
};

export type PreviewFile = {
  fileId: number;
  file: string;
  /** Now. */
  size: number;
  /** About, after converting. */
  estimate?: number;
  seconds?: number;
  /** The same for every choice, by `choiceKey`: each can be offered with its size. */
  choices: Record<string, ConvertEstimate>;
  hardlinked: boolean;
  /** Left out, and why (`msg`). */
  skip?: string;
  /** Left out because it cannot be converted, not only because that is of no use. */
  blocked?: boolean;
  /** Left out because it is in the queue already. */
  queued?: boolean;
};

export type QueueItem = {
  id: number;
  fileId: number;
  file: string;
  choice: Choice;
  state: Conversion["state"];
  progress: number;
  reason?: string;
  size: number;
  newSize?: number;
  /** About, for the running one. */
  remaining?: number;
  /** While the old file of a finished one is still there. `shared`: another name holds it, deleting frees nothing. */
  original?: { operationId: number; shared: boolean };
  /** Finished and taken back since. */
  undone: boolean;
};

export type QueueState = {
  items: QueueItem[];
  /** Why nothing is being converted although something waits. */
  waiting?: "paused";
};

/** Leaves one processor to the rest of the machine. */
const threads = () => Math.max(1, os.availableParallelism() - 1);
/** Smaller by less than this is not worth it (the same as the conversion itself decides). */
const WORTH_SHARE = 0.9;
const TICK_MS = 30_000;
const BUSY_MS = 30_000;
const REPORT_MS = 1000;
/** A few seconds: two seconds of 720p, with some grain, which takes about as long as a film. */
const BENCH = { width: 1280, height: 720, frames: 48 };

const STOP = new Error("stopping");
const CANCEL = new Error("cancelled");

const REFUSALS = {
  damaged: () => msg("sample_refused_damaged"),
  dolbyVision: () => msg("sample_refused_dolbyVision"),
  hdr10plus: () => msg("sample_refused_hdr10plus"),
  duration: () => msg("sample_refused_duration"),
};

const refusalOf = (row: LibraryFileRow) => {
  const why = convertRefusal(row);
  // Not read at all: nothing to estimate, and converting reads the file itself
  return why && why !== "unread" ? REFUSALS[why]() : undefined;
};

type Current = {
  id: number;
  abort: AbortController;
  pause: Pause;
  done: Promise<void>;
  since: number;
  worked: number;
  /** Converted, and waiting for its turn to exchange the files. */
  waitsToSwap?: boolean;
};

const filled = async (dir: string) => (await fs.readdir(dir).catch(() => [])).length > 0;

export class ConvertService {
  private current?: Current;
  private stopped = false;
  private measuring?: Promise<void>;
  private readonly unmeasurable = new Set<string>();
  private timer?: ReturnType<typeof setInterval>;

  constructor(private readonly deps: ConvertDeps) {}

  private emit() {
    this.deps.bus.emit({ type: "convert.progress" });
  }

  get active(): boolean {
    return Boolean(this.current && !this.current.pause.paused);
  }

  /**
   * At the start of namarr: what a stop left half done is settled, then the queue goes on. `delayMs`: not at once, a
   * drive may still be mounting.
   */
  async start(delayMs = 0): Promise<void> {
    this.stopped = false;
    await this.recover();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    if (delayMs) setTimeout(() => void this.tick(), delayMs).unref();
    else await this.tick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    this.current?.abort.abort(STOP);
    await this.current?.done;
    await this.measuring;
  }

  // ---------- what a conversion would do ----------

  private speeds(): Speed[] {
    return listEncodeSpeeds(this.deps.db) as Speed[];
  }

  private estimateOf(row: LibraryFileRow, choice: Choice, speeds: Speed[]): ConvertEstimate {
    return { size: convertedSize(row, choice), seconds: convertSeconds(row.media, choice, speeds) };
  }

  private allChoices(row: LibraryFileRow, speeds: Speed[]): Record<string, ConvertEstimate> {
    const choices = FORMATS.flatMap((format) => QUALITIES.map((quality) => ({ format, quality })));
    return Object.fromEntries(choices.map((c) => [choiceKey(c), this.estimateOf(row, c, speeds)]));
  }

  private readonly looked = new Map<string, string | undefined>();
  /** What was read of files the library has not looked into yet, so that the list knows it too. */
  private readonly inspected = new Map<string, NonNullable<LibraryFileRow["media"]>>();

  /** Why the file itself says no (interlaced and the like), remembered while it is the same: the preview asks again. */
  private async refusedBy(file: string, seen: string, choice: Choice): Promise<string | undefined> {
    const key = `${choice.format}:${seen}:${file}`;
    if (this.looked.has(key)) return this.looked.get(key);
    const refused = await lookToConvert(file, choice, this.deps.ffprobe).then(
      () => undefined,
      (e: Error) => e.message,
    );
    // What may be different next time is asked again
    if (!refused?.includes("fileops_error_targetExistsAt")) this.looked.set(key, refused);
    for (const old of [...this.looked.keys()].slice(0, -500)) this.looked.delete(old);
    return refused;
  }

  /** A file the library has not looked into yet is looked into here, so that it can be estimated. */
  private async known(row: LibraryFileRow): Promise<LibraryFileRow> {
    if (row.media) return row;
    const media = (await inspectVideo(row.path, (file) => probeVerdict(file, this.deps.ffprobe))) ?? null;
    if (media) this.inspected.set(`${row.size}:${row.path}`, media);
    for (const old of [...this.inspected.keys()].slice(0, -5000)) this.inspected.delete(old);
    return { ...row, media };
  }

  /** For the dialog: at once, from what the library knows. Measuring the speed goes on behind it. */
  async estimates(fileId: number): Promise<ConvertEstimates> {
    const listed = getLibraryFileById(this.deps.db, fileId);
    if (!listed) throw new Error(msg("common_notFound"));
    const row = await this.known(listed);
    void this.benchmark();
    const to = targetOf(row.path);
    const stat = await fs.lstat(row.path).catch(() => undefined);
    return {
      name: path.basename(row.path),
      size: row.size,
      hardlinked: Boolean(stat && stat.nlink > 1),
      newName: to === row.path ? undefined : path.basename(to),
      refused: refusalOf(row),
      choices: this.allChoices(row, this.speeds()),
    };
  }

  /**
   * Whether the drive of the file is there. A missing file next to others is gone; a missing folder, or one with
   * nothing at all in it (what an unmounted drive leaves behind), is waited for.
   */
  private async reachable(file: string): Promise<boolean> {
    if ((await isThere(path.dirname(file))) !== true) return false;
    if ((await isThere(file)) === true) return true;
    const root = this.rootOf(file);
    return (await filled(path.dirname(file))) && (!root || (await filled(root)));
  }

  /**
   * A file that is gone for sure although its folder is empty now: the folder is there, and the library folder around
   * it has something in it. An empty or missing library folder is a drive that is not mounted; in doubt it is not gone.
   */
  private async deleted(file: string): Promise<boolean> {
    if ((await isThere(path.dirname(file))) !== true || (await isThere(file)) !== false) return false;
    const root = this.rootOf(file);
    return root !== undefined && root !== path.dirname(file) && (await filled(root));
  }

  /** The innermost allowed folder around the file. */
  private rootOf(file: string): string | undefined {
    return allowedRoots(getSettings(this.deps.db))
      .filter((r) => isInside(file, r))
      .sort((a, b) => b.length - a.length)[0];
  }

  /** Whether a queued file is to be taken up: it is there, or it has been deleted and its row has to say so. */
  private async due(file: string): Promise<boolean> {
    return (await this.reachable(file)) || (await this.deleted(file));
  }

  /** The files of the library that have a row in the queue which is not over. */
  private openFiles(): Set<number> {
    return new Set(
      listConversions(this.deps.db)
        // Also one whose exchange of the files is still to be settled
        .filter((c) => c.state === "queued" || c.state === "running" || Boolean(c.step))
        .map((c) => c.fileId),
    );
  }

  /** What the library knows of the files, at once: nothing is read. `preview` looks at them, a few at a time. */
  listed(fileIds: number[], choice: Choice): { files: PreviewFile[] } {
    void this.benchmark();
    const speeds = this.speeds();
    const open = this.openFiles();
    const files = fileIds.map((id) => {
      const row = getLibraryFileById(this.deps.db, id);
      const read = row && !row.media ? this.inspected.get(`${row.size}:${row.path}`) : undefined;
      return this.listedFile(id, choice, speeds, open, row && read ? { ...row, media: read } : row);
    });
    return { files };
  }

  private listedFile(fileId: number, choice: Choice, speeds: Speed[], open: Set<number>, row: LibraryFileRow | undefined): PreviewFile {
    if (!row) {
      return { fileId, file: "", size: 0, hardlinked: false, choices: {}, skip: msg("common_notFound"), blocked: true };
    }
    const estimate = this.estimateOf(row, choice, speeds);
    const found: PreviewFile = {
      fileId,
      file: path.basename(row.path),
      hardlinked: false,
      seconds: estimate.seconds,
      estimate: estimate.size,
      size: row.size,
      choices: this.allChoices(row, speeds),
    };
    if (open.has(fileId)) return { ...found, skip: msg("convert_skip_queued"), queued: true };
    const refused = refusalOf(row);
    if (refused) return { ...found, skip: refused, blocked: true };
    if (found.estimate !== undefined && found.estimate >= row.size * WORTH_SHARE) return { ...found, skip: msg("convert_skip_small") };
    return found;
  }

  /** Every file with what it would become, and what is left out. Reads the files, changes nothing. */
  async preview(fileIds: number[], choice: Choice): Promise<{ files: PreviewFile[] }> {
    void this.benchmark();
    const speeds = this.speeds();
    const open = this.openFiles();
    const files = await mapLimit(fileIds, 2, async (fileId): Promise<PreviewFile> => {
      const listed = getLibraryFileById(this.deps.db, fileId);
      const row = listed && (await this.known(listed));
      const found = this.listedFile(fileId, choice, speeds, open, row);
      if (!row || found.queued || found.blocked) return found;
      const stat = await this.reach(row.path).catch((e: Error) => e);
      if (stat instanceof Error) return { ...found, skip: stat.message, blocked: true };
      found.hardlinked = stat.nlink > 1;
      found.size = stat.size;
      // Interlaced and the like show only in the file itself
      const own = await this.refusedBy(row.path, `${stat.size}:${Math.round(stat.mtimeMs)}`, choice);
      return own ? { ...found, skip: own, blocked: true } : found;
    });
    return { files };
  }

  // ---------- the queue ----------

  /** Inside a library folder that is there, and a file; throws with the reason. */
  private async reach(file: string) {
    const gone = () => new Error(msg("sample_refused_missing"));
    if ((await isThere(path.dirname(file))) !== true) throw new Error(msg("convert_error_unreachable"));
    await resolveInRoots(file, allowedRoots(getSettings(this.deps.db)));
    const stat = await fs.lstat(file).catch(() => undefined);
    if (!stat) throw gone();
    return stat;
  }

  async add(fileIds: number[], choice: Choice): Promise<{ queued: number; skipped: { fileId: number; file: string; reason: string }[] }> {
    const skipped: { fileId: number; file: string; reason: string }[] = [];
    let queued = 0;
    for (const fileId of new Set(fileIds)) {
      const row = getLibraryFileById(this.deps.db, fileId);
      const file = row ? path.basename(row.path) : "";
      try {
        if (!row) throw new Error(msg("common_notFound"));
        const refused = refusalOf(row);
        if (refused) throw new Error(refused);
        const stat = await this.reach(row.path);
        // Asked here, after the waiting: two clicks queue it once
        if (isConversionOpen(this.deps.db, fileId)) throw new Error(msg("convert_skip_queued"));
        addConversion(this.deps.db, { fileId, path: row.path, size: stat.size, mtime: Math.round(stat.mtimeMs), ...choice });
        queued++;
      } catch (e) {
        skipped.push({ fileId, file, reason: (e as Error).message });
      }
    }
    this.emit();
    void this.tick();
    return { queued, skipped };
  }

  /** What became of the old file of a finished conversion. */
  private async originalOf(c: Conversion): Promise<Pick<QueueItem, "original" | "undone">> {
    const found = c.state === "done" ? conversionOperation(this.deps.db, c.path) : undefined;
    if (!found?.backupPath || found.undoneAt) return { undone: Boolean(found?.undoneAt) };
    // A drive that hangs says nothing for now
    if ((await isThere(found.backupPath)) !== true) return { undone: false };
    const stat = await fs.lstat(found.backupPath).catch(() => undefined);
    return { undone: false, original: stat && { operationId: found.id, shared: stat.nlink > 1 } };
  }

  async list(): Promise<QueueState> {
    const items = await mapLimit(listConversions(this.deps.db), 4, async (c): Promise<QueueItem> => {
      const original = await this.originalOf(c);
      const running = this.current?.id === c.id ? this.current : undefined;
      const progress = c.state === "running" ? c.progress : c.state === "done" || c.state === "kept" ? 1 : 0;
      const worked = running ? running.worked + (running.pause.paused ? 0 : (Date.now() - running.since) / 1000) : 0;
      return {
        ...original,
        id: c.id,
        fileId: c.fileId,
        file: path.basename(c.path),
        choice: { format: c.format, quality: c.quality },
        state: c.state,
        progress,
        reason: c.reason ?? undefined,
        size: c.size,
        newSize: c.newSize ?? undefined,
        // From what it has done so far; too little of it says nothing
        remaining: running && progress > 0.02 ? Math.round((worked / progress) * (1 - progress)) : undefined,
      };
    });
    const open = items.some((i) => i.state === "queued" || i.state === "running");
    return { items, waiting: open && isConvertPaused(this.deps.db) ? "paused" : undefined };
  }

  /** Stops or continues the running one as the settings say, and begins the next where nothing runs. */
  async tick(): Promise<void> {
    if (this.stopped) return;
    const held = isConvertPaused(this.deps.db);
    const current = this.current;
    if (current) {
      if (current.pause.paused === held) return;
      if (held) current.worked += (Date.now() - current.since) / 1000;
      else current.since = Date.now();
      current.pause.set(held);
      this.emit();
      return;
    }
    // Left from a drive that was away
    if (convertLeftovers(this.deps.db).length || listConversions(this.deps.db).some((c) => c.step)) await this.recover();
    if (held) return;
    // The first whose drive is there: one that is away keeps waiting and holds up nothing
    let next: Conversion | undefined;
    for (const row of listConversions(this.deps.db)) {
      if (row.state !== "queued" || row.step) continue;
      if (await this.due(getLibraryFileById(this.deps.db, row.fileId)?.path ?? row.path)) {
        next = row;
        break;
      }
    }
    // Asked after all the waiting: two ticks start one
    if (!next || this.current || this.stopped || getConversion(this.deps.db, next.id)?.state !== "queued") return;
    const running: Current = {
      id: next.id,
      abort: new AbortController(),
      pause: new Pause(),
      done: Promise.resolve(),
      since: Date.now(),
      worked: 0,
    };
    this.current = running;
    running.done = this.run(next, running)
      .catch((err) => this.deps.log.error({ err, file: next.path }, "A conversion could not be finished"))
      .finally(() => {
        this.current = undefined;
        this.emit();
        void this.tick();
      });
  }

  pause(): void {
    setConvertPaused(this.deps.db, true);
    void this.tick();
    this.emit();
  }

  resume(): void {
    setConvertPaused(this.deps.db, false);
    void this.tick();
    this.emit();
  }

  /** All that wait or run, or these. The running one stops at once; its file stays as it was. */
  async cancel(ids?: number[]): Promise<void> {
    const chosen = (id: number) => !ids || ids.includes(id);
    for (const c of listConversions(this.deps.db)) {
      if (c.state === "queued" && chosen(c.id)) setConversion(this.deps.db, c.id, { state: "cancelled", finishedAt: new Date() });
    }
    const current = this.current;
    if (current && chosen(current.id)) {
      current.abort.abort(CANCEL);
      // Behind a long copy its turn comes much later: said now, and nothing is exchanged then
      if (current.waitsToSwap) setConversion(this.deps.db, current.id, { state: "cancelled", finishedAt: new Date() });
      else await current.done;
    }
    this.emit();
  }

  /** Finished ones leave the list. One with an open exchange only once it is seen that none of its files is left. */
  async hide(ids: number[]): Promise<void> {
    for (const row of listConversions(this.deps.db)) {
      if (!ids.includes(row.id) || row.state !== "failed" || !row.step || !(await this.reachable(row.step.file))) continue;
      const { file, part, backup, to } = row.step;
      const left = await Promise.all([file, part, backup, to ?? file].map(exists));
      if (!left.some(Boolean)) setConversion(this.deps.db, row.id, { step: null });
    }
    removeConversions(this.deps.db, ids);
    this.emit();
  }

  private async run(row: Conversion, current: Current): Promise<void> {
    const { db, log } = this.deps;
    setConversion(db, row.id, { state: "running", progress: 0, reason: null });
    this.emit();
    let file = row.path;
    let reported = 0;
    try {
      await this.measuring;
      const found = getLibraryFileById(db, row.fileId);
      if (!found) throw new Error(msg("sample_refused_missing"));
      // Renamed by namarr meanwhile: the same file under its new name
      file = found.path;
      // The drive went since it was picked
      if (!(await this.due(file))) {
        setConversion(db, row.id, { state: "queued" });
        return;
      }
      const stat = await this.reach(file);
      if (stat.size !== row.size || Math.round(stat.mtimeMs) !== row.mtime) throw new Error(msg("tracks_refused_changed"));
      if (isBeingHandled(db, file)) throw new Error(msg("tracks_refused_busy"));
      setConversion(db, row.id, { path: file });
      const choice = { format: row.format, quality: row.quality };
      const result = await convertVideo(file, {
        choice,
        tools: { ffmpeg: this.deps.ffmpeg, ffprobe: this.deps.ffprobe },
        threads: threads(),
        signal: current.abort.signal,
        pause: current.pause,
        pollMs: this.deps.pollMs,
        freeSpace: this.deps.freeSpace,
        expected: convertedSize(found, choice),
        onPart: () => noteConvertLeftover(db, file, true),
        onStep: (step) => setConversion(db, row.id, { step }),
        onProgress: (progress) => {
          if (Date.now() - reported < REPORT_MS) return;
          reported = Date.now();
          setConversion(db, row.id, { progress });
          this.emit();
        },
        swap: (work) => this.exchange(row, file, current, work),
      });
      if (result.kept) {
        setConversion(db, row.id, { state: "kept", reason: result.reason, progress: 1, finishedAt: new Date() });
        return;
      }
      const media = found.media;
      if (media?.width && media.height) this.measured(choice, [media.width, media.height], result.pixels, result.seconds, "conversion");
      log.info({ file: result.record.to, saved: row.size - result.record.size }, "Video converted");
      this.deps.changed([found.titleId]);
      void this.deps.refresh().catch((err) => log.error({ err }, "Refresh failed"));
    } catch (e) {
      if (current.abort.signal.reason === STOP) {
        // For the next start
        if (!getConversion(db, row.id)?.step) setConversion(db, row.id, { state: "queued", progress: 0 });
        return;
      }
      const cancelled = current.abort.signal.reason === CANCEL;
      setConversion(db, row.id, {
        state: cancelled ? "cancelled" : "failed",
        reason: cancelled ? null : (e as Error).message,
        progress: 0,
        finishedAt: new Date(),
      });
      if (!cancelled) log.warn({ file, error: (e as Error).message }, "Conversion failed");
      // Whatever is left of the exchange is settled, and a finished one gets into the history
      if (getConversion(db, row.id)?.step) await this.recover().catch((err) => log.error({ err }, "Left over of a conversion stays"));
    } finally {
      await this.settleLeftover(file);
    }
  }

  /**
   * The exchange of the two files, where nothing else moves files, and into the history before anything else gets its
   * turn. While a job has the file it waits: hours of work are not thrown away for that.
   */
  private async exchange(row: Conversion, file: string, current: Current, work: () => Promise<OperationRecord>): Promise<OperationRecord> {
    for (;;) {
      current.abort.signal.throwIfAborted();
      current.waitsToSwap = true;
      const record = await this.deps.inFileQueue(async () => {
        current.waitsToSwap = false;
        await this.deps.settleFirst?.();
        if (isBeingHandled(this.deps.db, file)) return undefined;
        const made = await work();
        this.commit(row, made);
        return made;
      });
      if (record) return record;
      current.waitsToSwap = true;
      await sleep(this.deps.busyMs ?? BUSY_MS, undefined, { signal: current.abort.signal });
    }
  }

  /** Forgets the file once it is seen that nothing of a conversion lies next to it. */
  private async settleLeftover(file: string): Promise<void> {
    if (!convertLeftovers(this.deps.db).includes(file) || !(await this.reachable(file))) return;
    if (!(await exists(conversionPartOf(file)))) noteConvertLeftover(this.deps.db, file, false);
  }

  /** The new file into the history and the library, all at once. */
  private commit(row: Conversion, record: OperationRecord): void {
    const { db } = this.deps;
    db.transaction(() => {
      insertOperation(db, {
        action: "convert",
        fromPath: record.from,
        toPath: record.to,
        size: record.size,
        inode: record.inode,
        mtime: record.mtime === undefined ? null : Math.floor(record.mtime),
        backupPath: record.backup ?? null,
        removed: { audio: 0, subtitles: 0, size: row.size },
        createdDirs: [],
        executedAt: new Date(),
      });
      if (record.from !== record.to) {
        // An entry under the new name says nothing: no file was there
        const wrong = getLibraryFileByPath(db, record.from)?.wrongTarget;
        removeLibraryFileByPath(db, record.to);
        // What was known of a wrong name stays known
        const next = wrong ? targetOf(wrong) : null;
        moveLibraryFilePath(db, record.from, record.to, next === record.to ? null : next);
      }
      setFileSize(db, record.to, record.size);
      setConversion(db, row.id, { state: "done", reason: null, newSize: record.size, step: null, progress: 1, finishedAt: new Date() });
    });
  }

  private recovering?: Promise<void>;

  /** After a crash, a full or a lost drive: the half file goes, a finished exchange gets into the history. */
  private recover(): Promise<void> {
    // One at a time: two would put the same exchange into the history twice
    this.recovering ??= this.settleAll().finally(() => {
      this.recovering = undefined;
    });
    return this.recovering;
  }

  private async settleAll(): Promise<void> {
    const { db, log } = this.deps;
    const busy = () => (this.current ? getConversion(db, this.current.id) : undefined);
    for (const { id } of listConversions(db)) {
      const row = getConversion(db, id);
      if (!row || this.current?.id === id || (row.state !== "running" && !row.step)) continue;
      try {
        // Whatever the drive says now: something may lie there, and the row waits for its turn again
        if (row.state === "running") {
          noteConvertLeftover(db, row.path, true);
          setConversion(db, id, { state: "queued", progress: 0 });
        }
        // A drive that hangs or is not there: it waits
        if (!row.step || !(await this.reachable(row.path))) continue;
        await this.deps.inFileQueue(async () => {
          const now = getConversion(db, id);
          if (!now?.step) return;
          await endOrphanedConversion(now.path);
          const { done, record } = await recoverReplace(now.step);
          if (record) return this.commit(now, record);
          if (done) setConversion(db, id, { step: null });
          // Not found by this look: what was noted stays, a later one may find it
          else if (now.state === "queued") setConversion(db, id, { state: "failed", reason: msg("sample_refused_missing") });
        });
      } catch (err) {
        log.error({ err, file: row.path }, "Left over of a conversion could not be tidied up");
      }
    }
    for (const file of convertLeftovers(db)) {
      // What the running one writes, and what an open exchange may still need, stays
      if (busy()?.path === file || listConversions(db).some((c) => c.step && c.path === file)) continue;
      try {
        if (!(await this.reachable(file))) continue;
        await this.deps.inFileQueue(async () => {
          await endOrphanedConversion(file);
          await removeConversionLeftovers(file);
          noteConvertLeftover(db, file, false);
        });
      } catch (err) {
        log.error({ err, file }, "Left over of a conversion could not be tidied up");
      }
    }
  }

  // ---------- the speed of this machine ----------

  /** Keeps how fast something really was: a whole file says more than a sample, both more than the benchmark. */
  measured(choice: Choice, [width, height]: [number, number], pixels: number, seconds: number, source: Speed["source"]): void {
    if (!(pixels > 0 && seconds > 0)) return;
    const resolution = resolutionClass(width, height);
    const before = this.speeds().find((s) => s.format === choice.format && s.quality === choice.quality && s.resolution === resolution);
    const rank = { benchmark: 0, sample: 1, conversion: 2 };
    if (before && rank[before.source] > rank[source]) return;
    const speed = pixels / seconds;
    saveEncodeSpeed(this.deps.db, {
      ...choice,
      resolution,
      source,
      pixelsPerSecond: before?.source === source ? (before.pixelsPerSecond + speed) / 2 : speed,
    });
  }

  /** Once per format, while nothing is measured: a few seconds with low priority, never next to something else. */
  benchmark(): Promise<void> {
    if (this.measuring) return this.measuring;
    if (this.stopped || this.current || this.deps.busy?.()) return Promise.resolve();
    const known = new Set(this.speeds().map((s) => s.format));
    const missing = FORMATS.filter((f) => !known.has(f) && !this.unmeasurable.has(f));
    if (!missing.length) return Promise.resolve();
    this.measuring = (async () => {
      for (const format of missing) {
        if (this.stopped || this.deps.busy?.()) return;
        const choice = { format, quality: "balanced" as const };
        const picture = { tenBit: false, color: {} } as unknown as VideoSource;
        const began = performance.now();
        try {
          await runFfmpeg(
            [
              ...["-f", "lavfi", "-i", `testsrc2=size=${BENCH.width}x${BENCH.height}:rate=24,noise=alls=3:allf=t`],
              ...["-frames:v", `${BENCH.frames}`],
              ...encodeArgs(picture, choice, threads()),
              ...["-f", "null", "-"],
            ],
            { ffmpeg: this.deps.ffmpeg, signal: AbortSignal.timeout(120_000) },
          );
          const size: [number, number] = [BENCH.width, BENCH.height];
          this.measured(choice, size, BENCH.width * BENCH.height * BENCH.frames, (performance.now() - began) / 1000, "benchmark");
          this.emit();
        } catch (err) {
          // No such encoder, or no ffmpeg: not asked again until the next start
          this.unmeasurable.add(format);
          this.deps.log.info({ format, error: (err as Error).message }, "The speed could not be measured");
        }
      }
    })().finally(() => {
      this.measuring = undefined;
    });
    return this.measuring;
  }
}
