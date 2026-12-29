import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  type Choice,
  choiceKey,
  convertVideo,
  encodeArgs,
  FORMATS,
  inspectVideo,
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
  type ConvertSchedule,
  conversionOperation,
  type Db,
  getConversion,
  getConvertSchedule,
  getLibraryFileById,
  getSettings,
  insertOperation,
  isBeingHandled,
  type LibraryFileRow,
  listConversions,
  listEncodeSpeeds,
  moveLibraryFilePath,
  nextConversion,
  removeConversions,
  saveEncodeSpeed,
  setConversion,
  setConvertSchedule,
  setFileSize,
} from "@namarr/db";
import { convertSeconds, resolutionClass, type Speed } from "~/lib/encode-speed";
import { convertedSize, convertRefusal } from "~/lib/library-savings";
import { windowAt } from "~/lib/night";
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
  now?: () => Date;
  pollMs?: number;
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
  paused: boolean;
  night: ConvertSchedule["night"];
  /** Why nothing is being converted although something waits. */
  waiting?: "paused" | "night";
};

/** Leaves one processor to the rest of the machine. */
const threads = () => Math.max(1, os.availableParallelism() - 1);
/** Smaller by less than this is not worth it (the same as the conversion itself decides). */
const WORTH_SHARE = 0.9;
const TICK_MS = 30_000;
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

type Current = { id: number; abort: AbortController; pause: Pause; done: Promise<void>; since: number; worked: number };

export class ConvertService {
  private current?: Current;
  private stopped = false;
  private measuring?: Promise<void>;
  private readonly unmeasurable = new Set<string>();
  private timer?: ReturnType<typeof setInterval>;

  constructor(private readonly deps: ConvertDeps) {}

  private now() {
    return this.deps.now?.() ?? new Date();
  }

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
    return { ...row, media: (await inspectVideo(row.path, (file) => probeVerdict(file, this.deps.ffprobe))) ?? null };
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

  private isOpen(fileId: number): boolean {
    return listConversions(this.deps.db).some((c) => c.fileId === fileId && (c.state === "queued" || c.state === "running"));
  }

  /** Every file with what it would become, and what is left out. Reads the files, changes nothing. */
  async preview(fileIds: number[], choice: Choice): Promise<{ files: PreviewFile[] }> {
    void this.benchmark();
    const speeds = this.speeds();
    const files = await mapLimit(fileIds, 2, async (fileId): Promise<PreviewFile> => {
      const listed = getLibraryFileById(this.deps.db, fileId);
      const row = listed && (await this.known(listed));
      if (!row) return { fileId, file: "", size: 0, hardlinked: false, choices: {}, skip: msg("common_notFound") };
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
      if (this.isOpen(fileId)) return { ...found, skip: msg("convert_skip_queued") };
      const refused = refusalOf(row);
      if (refused) return { ...found, skip: refused, blocked: true };
      const stat = await this.reach(row.path).catch((e: Error) => e);
      if (stat instanceof Error) return { ...found, skip: stat.message, blocked: true };
      found.hardlinked = stat.nlink > 1;
      found.size = stat.size;
      const own = await this.refusedBy(row.path, `${stat.size}:${Math.round(stat.mtimeMs)}`, choice);
      if (own) return { ...found, skip: own, blocked: true };
      if (found.estimate !== undefined && found.estimate >= row.size * WORTH_SHARE) return { ...found, skip: msg("convert_skip_small") };
      return found;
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
      const listed = getLibraryFileById(this.deps.db, fileId);
      const row = listed && (await this.known(listed));
      const file = row ? path.basename(row.path) : "";
      try {
        if (!row) throw new Error(msg("common_notFound"));
        const refused = refusalOf(row);
        if (refused) throw new Error(refused);
        const stat = await this.reach(row.path);
        // Asked here, after the waiting: two clicks queue it once
        if (this.isOpen(fileId)) throw new Error(msg("convert_skip_queued"));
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

  private waiting(): "paused" | "night" | undefined {
    const { paused, night } = getConvertSchedule(this.deps.db);
    if (paused) return "paused";
    return night.enabled && !windowAt(this.now(), night).open ? "night" : undefined;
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
    const { paused, night } = getConvertSchedule(this.deps.db);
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
    return { items, paused, night, waiting: open ? this.waiting() : undefined };
  }

  /** Stops or continues the running one as the settings say, and begins the next where nothing runs. */
  async tick(): Promise<void> {
    if (this.stopped) return;
    const held = Boolean(this.waiting());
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
    if (listConversions(this.deps.db).some((c) => c.step && c.state !== "queued")) await this.recover();
    if (held || this.current || this.stopped) return;
    const next = nextConversion(this.deps.db);
    if (!next) return;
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
    setConvertSchedule(this.deps.db, { paused: true });
    void this.tick();
    this.emit();
  }

  resume(): void {
    setConvertSchedule(this.deps.db, { paused: false });
    void this.tick();
    this.emit();
  }

  setNight(night: ConvertSchedule["night"]): void {
    setConvertSchedule(this.deps.db, { night });
    void this.tick();
    this.emit();
  }

  /** All that wait or run, or these. The running one stops at once; its file stays as it was. */
  async cancel(ids?: number[]): Promise<void> {
    const chosen = (id: number) => !ids || ids.includes(id);
    for (const c of listConversions(this.deps.db)) {
      if (c.state === "queued" && chosen(c.id)) setConversion(this.deps.db, c.id, { state: "cancelled", finishedAt: new Date() });
    }
    if (this.current && chosen(this.current.id)) {
      this.current.abort.abort(CANCEL);
      await this.current.done;
    }
    this.emit();
  }

  /** Finished ones leave the list. */
  hide(ids: number[]): void {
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
        onStep: (step) => setConversion(db, row.id, { step }),
        onProgress: (progress) => {
          if (Date.now() - reported < REPORT_MS) return;
          reported = Date.now();
          setConversion(db, row.id, { progress });
          this.emit();
        },
        // Into the history before anything else gets its turn
        swap: (work) =>
          this.deps.inFileQueue(async () => {
            await this.deps.settleFirst?.();
            if (isBeingHandled(db, file)) throw new Error(msg("tracks_refused_busy"));
            const record = await work();
            this.commit(row, record);
            return record;
          }),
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
    }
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
      if (record.from !== record.to) moveLibraryFilePath(db, record.from, record.to);
      setFileSize(db, record.to, record.size);
      setConversion(db, row.id, { state: "done", reason: null, newSize: record.size, step: null, progress: 1, finishedAt: new Date() });
    });
  }

  /** After a crash, a full or a lost drive: the half file goes, a finished exchange gets into the history. */
  private async recover(): Promise<void> {
    const { db, log } = this.deps;
    for (const row of listConversions(db)) {
      if (this.current?.id === row.id || (row.state !== "running" && !row.step)) continue;
      try {
        // A drive that hangs or is not there: it waits
        if ((await isThere(path.dirname(row.path))) !== true) {
          if (row.state === "running") setConversion(db, row.id, { state: "failed", reason: msg("convert_error_unreachable") });
          continue;
        }
        await this.deps.inFileQueue(async () => {
          if (row.step) {
            const { done, record } = await recoverReplace(row.step);
            if (record) return this.commit(row, record);
            if (!done) {
              // The folder is there, the files are not: nothing runs, and the row can be cleared away
              if (row.state === "running") setConversion(db, row.id, { state: "failed", reason: msg("sample_refused_missing") });
              return;
            }
          }
          await removeConversionLeftovers(row.path);
          setConversion(db, row.id, {
            step: null,
            ...(row.state === "running" ? { state: "queued" as const, progress: 0 } : {}),
          });
        });
      } catch (err) {
        log.error({ err, file: row.path }, "Left over of a conversion could not be tidied up");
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
