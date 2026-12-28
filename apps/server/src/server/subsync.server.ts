import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type Cue,
  type Found,
  hasFfmpeg,
  inspectVideo,
  MAX_SUBTITLE_BYTES,
  type MediaInfo,
  msg,
  partialOf,
  probeVerdict,
  RETIMABLE_EXTENSIONS,
  readCues,
  replaceFile,
  resolveInRoots,
  retime,
  type Shift,
  shiftTime,
  splitExtension,
  subtitleLanguage,
  type TimingVerdict,
  toVtt,
  VIDEO_EXTENSIONS,
  VideoSpeech,
} from "@namarr/core";
import {
  allowedRoots,
  type Db,
  getLibraryTitle,
  getSettings,
  isBeingHandled,
  type LibraryFileRow,
  listLibraryFiles,
  setTrackStep,
} from "@namarr/db";
import type { EventBus } from "./events.server.ts";
import { recordNewVersion } from "./tracks.server.ts";
import { mediaOf } from "./transcode.server.ts";

/**
 * "Check subtitles": whether the subtitle files next to the videos of a title fit what is said, and if not, by how
 * much. Looking changes nothing; `apply` rewrites the times of the ticked files, with a backup and undo.
 */

/** Files of one check: reading each video takes a while. */
export const MAX_FILES = 200;
/** Lines shown to compare old and new time. */
const SAMPLES = 4;
/** Checks that are kept after they finished, so of so many titles. */
const KEPT = 5;
const REPORT_MS = 500;

export type SubtitleRow = {
  id: number;
  fileId: number;
  video: string;
  name: string;
  state: "waiting" | "done" | "failed";
  verdict?: TimingVerdict;
  offsetMs: number;
  scale: number;
  changeAtMs?: number;
  /** What it was compared with. */
  reference?: Found["reference"];
  samples: { start: number; text: string }[];
  reason?: string;
  /** Written by `apply`; a failed one says why. */
  applied?: boolean;
  /** Another after every change: a choice made on an older state is refused. */
  revision: number;
};

export type SubtitleState = {
  titleId: number;
  season?: number;
  state: "running" | "done" | "cancelled" | "failed";
  /** Files done of all; `share`: how much of the current video's sound is read. */
  done: number;
  total: number;
  share: number;
  capped: boolean;
  error?: string;
  rows: SubtitleRow[];
};

type Entry = {
  path: string;
  video: string;
  seen: string;
  cues: Cue[];
  /** The file and its row before each change of this run, to notice an undo. */
  before: { seen: string; cues: Cue[]; row: SubtitleRow }[];
};
type Run = SubtitleState & { controller: AbortController; files: Map<number, Entry> };

export type Choice = { id: number; offsetMs: number; scale: number; revision: number };

type Deps = {
  db: Db;
  bus: EventBus;
  log: { info: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
  ffmpeg: string;
  ffprobe: string;
  inFileQueue: <T>(work: () => Promise<T>) => Promise<T>;
  /** Before a file is replaced: what a rename left half done is settled (`JobService.settleFirst`). */
  settleFirst?: () => Promise<void>;
  /** What a crash left half done is settled; in the file queue only (`TracksService.tidy`). */
  tidy: () => Promise<void>;
  refresh: () => Promise<void>;
};

const digestOf = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

const retimable = (name: string) => (RETIMABLE_EXTENSIONS as readonly string[]).includes(path.extname(name).slice(1).toLowerCase());

const isVideo = (name: string) => VIDEO_EXTENSIONS.includes(path.extname(name).slice(1).toLowerCase());

/**
 * The subtitle files lying next to each of these videos: by its name, the longest one where several would do. Every
 * video of the folder counts, so that none takes the file of another.
 */
export async function sidecarsOf(videos: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>(videos.map((v) => [v, []]));
  for (const dir of new Set(videos.map((v) => path.dirname(v)))) {
    const names = await fs.readdir(dir).catch(() => [] as string[]);
    const here = [...new Set([...videos.filter((v) => path.dirname(v) === dir), ...names.filter(isVideo).map((n) => path.join(dir, n))])];
    for (const name of names.sort()) {
      if (!retimable(name)) continue;
      const fold = name.normalize("NFC").toLowerCase();
      const [video] = here
        .filter((v) => fold.startsWith(`${splitExtension(path.basename(v)).stem.normalize("NFC").toLowerCase()}.`))
        .sort((a, b) => path.basename(b).length - path.basename(a).length);
      if (video) out.get(video)?.push(path.join(dir, name));
    }
  }
  return out;
}

export class SubsyncService {
  private readonly runs = new Map<number, Run>();
  private current: Promise<void> = Promise.resolve();
  private reported = 0;
  private revision = 0;
  private readonly stopping = new AbortController();
  /** The video of the last download looked at: its sound serves the next language too. */
  private last?: { key: string; speech: VideoSpeech };

  constructor(private readonly deps: Deps) {}

  private emit(force = true) {
    if (!force && Date.now() - this.reported < REPORT_MS) return;
    this.reported = Date.now();
    this.deps.bus.emit({ type: "subsync.progress" });
  }

  available(): Promise<boolean> {
    return hasFfmpeg(this.deps.ffmpeg);
  }

  get(titleId: number): SubtitleState | undefined {
    const run = this.runs.get(titleId);
    if (!run) return undefined;
    const { controller: _, files: __, ...state } = run;
    return state;
  }

  /** Waits for the running check (tests). */
  idle(): Promise<void> {
    return this.current;
  }

  /** Stops a running check; a finished one is put away. */
  close(titleId: number): void {
    const run = this.runs.get(titleId);
    if (!run) return;
    if (run.state === "running") run.controller.abort(new Error("cancelled"));
    else this.runs.delete(titleId);
    this.emit();
  }

  stop(): void {
    this.stopping.abort(new Error("stopped"));
    for (const run of this.runs.values()) run.controller.abort(new Error("stopped"));
  }

  /**
   * A subtitle namarr just downloaded, before it is written: the same with corrected times, only when that is sure.
   * Undefined: it stays as it is.
   */
  async correct(video: string, data: Uint8Array, language?: string): Promise<{ bytes: Uint8Array; shift: Shift } | undefined> {
    const cues = readCues("x.srt", data);
    if (!cues?.length || !(await this.available())) return undefined;
    // Another file under the same name is heard anew
    const st = await fs.stat(video);
    const key = `${video}|${st.size}|${st.mtimeMs}|${st.ino}`;
    if (this.last?.key !== key) {
      const media = await this.mediaOf({ path: video, media: null });
      this.last = { key, speech: new VideoSpeech(this.deps.ffmpeg, video, media, this.stopping.signal) };
    }
    const found = await this.last.speech.compare(cues, language).catch((e) => {
      this.last = undefined;
      throw e;
    });
    if (found.verdict !== "offset" && found.verdict !== "drift") return undefined;
    const bytes = retime("x.srt", data, found.shift);
    return bytes && { bytes, shift: found.shift };
  }

  private filesOf(titleId: number, only: { season?: number; fileId?: number }): LibraryFileRow[] {
    return listLibraryFiles(this.deps.db, titleId).filter(
      (f) => (only.fileId === undefined || f.id === only.fileId) && (only.season === undefined || f.season === only.season),
    );
  }

  /** Starts in the background; one at a time, because each reads whole videos. */
  async start(titleId: number, only: { season?: number; fileId?: number } = {}): Promise<void> {
    if ([...this.runs.values()].some((r) => r.state === "running")) throw new Error(msg("subsync_error_busy"));
    if (!getLibraryTitle(this.deps.db, titleId)) throw new Error(msg("tracks_refused_gone"));
    const run: Run = {
      titleId,
      season: only.season,
      state: "running",
      done: 0,
      total: 0,
      share: 0,
      capped: false,
      rows: [],
      controller: new AbortController(),
      files: new Map(),
    };
    this.runs.delete(titleId);
    this.runs.set(titleId, run);
    for (const [id, old] of this.runs) if (this.runs.size > KEPT && old.state !== "running") this.runs.delete(id);
    this.current = this.check(run, only)
      .then(() => {
        run.state = run.controller.signal.aborted ? "cancelled" : "done";
      })
      .catch((e) => {
        if (run.controller.signal.aborted) run.state = "cancelled";
        else {
          this.deps.log.error({ err: e, titleId }, "Subtitles could not be checked");
          run.state = "failed";
          run.error = (e as Error).message;
        }
      })
      .finally(() => this.emit());
    this.emit();
  }

  private async check(run: Run, only: { season?: number; fileId?: number }): Promise<void> {
    const { ffmpeg } = this.deps;
    if (!(await this.available())) throw new Error(msg("subsync_error_noFfmpeg"));
    const rows = this.filesOf(run.titleId, only);
    const sidecars = await sidecarsOf(rows.map((r) => r.path));
    let id = 0;
    const todo = rows.flatMap((row) => (sidecars.get(row.path) ?? []).map((file) => ({ row, file, id: ++id })));
    run.capped = todo.length > MAX_FILES;
    todo.length = Math.min(todo.length, MAX_FILES);
    if (!todo.length) throw new Error(msg("subsync_error_none"));
    run.total = todo.length;
    run.rows = todo.map(({ row, file, id }) => ({
      id,
      fileId: row.id,
      video: path.basename(row.path),
      name: path.basename(file),
      state: "waiting" as const,
      offsetMs: 0,
      scale: 1,
      samples: [],
      revision: ++this.revision,
    }));
    this.emit();

    let speech: VideoSpeech | undefined;
    for (const { row, file, id } of todo) {
      const signal = run.controller.signal;
      signal.throwIfAborted();
      const out = run.rows.find((r) => r.id === id)!;
      run.share = 0;
      try {
        const { data, cues } = await this.read(file);
        run.files.set(id, { path: file, video: row.path, seen: digestOf(data), cues, before: [] });
        const step = Math.max(1, Math.floor(cues.length / SAMPLES));
        out.samples = cues
          .filter((c, i) => c.text && i % step === Math.floor(step / 2))
          .slice(0, SAMPLES)
          .map(({ start, text }) => ({ start, text }));
        if (speech?.file !== row.path) {
          const media = await this.mediaOf(row);
          speech = new VideoSpeech(ffmpeg, row.path, media, signal, (share) => {
            run.share = share;
            this.emit(false);
          });
        }
        const found = await speech.compare(cues, subtitleLanguage(out.name.slice(splitExtension(out.video).stem.length)));
        Object.assign(out, {
          state: "done",
          verdict: found.verdict,
          offsetMs: found.shift.offsetMs,
          scale: found.shift.scale,
          changeAtMs: found.changeAtMs,
          reference: found.reference,
        });
        // What is uncertain is only a starting point for the hand, and nothing is shifted on its own
        if (found.verdict === "unknown" || found.verdict === "different" || found.verdict === "varies")
          Object.assign(out, { offsetMs: 0, scale: 1 });
      } catch (e) {
        signal.throwIfAborted();
        Object.assign(out, { state: "failed", reason: (e as Error).message });
      }
      run.done++;
      this.emit();
    }
  }

  private async mediaOf(row: Pick<LibraryFileRow, "path" | "media">): Promise<MediaInfo> {
    const media = await mediaOf(row, (file) => inspectVideo(file, (f) => probeVerdict(f, this.deps.ffprobe)));
    if (!media || media.problem === "unreadable") throw new Error(msg("subsync_error_video"));
    return media;
  }

  /** A real subtitle file of the library, read whole; refused when it is something else. */
  private async read(file: string): Promise<{ data: Buffer; cues: Cue[] }> {
    await resolveInRoots(file, allowedRoots(getSettings(this.deps.db)));
    const st = await fs.lstat(file);
    if (!st.isFile() || st.size > MAX_SUBTITLE_BYTES) throw new Error(msg("subsync_error_format"));
    const data = await fs.readFile(file);
    const cues = readCues(path.basename(file), data);
    if (!cues?.length) throw new Error(msg("subsync_error_format"));
    return { data, cues };
  }

  /** The cues with this shift as WebVTT, for the preview in the player; `from`: where the played stream begins. */
  preview(titleId: number, id: number, shift: Shift, from = 0): string | undefined {
    const entry = this.runs.get(titleId)?.files.get(id);
    return entry && toVtt(entry.cues, shift, from);
  }

  /** A change that was undone in the history: the row is as before it again. */
  async notice(titleId: number): Promise<void> {
    const run = this.runs.get(titleId);
    for (const [id, entry] of run?.files ?? []) {
      if (!entry.before.length) continue;
      const data = await fs.readFile(entry.path).catch(() => undefined);
      if (!data) continue;
      const digest = digestOf(data);
      const at = entry.before.findIndex((b) => b.seen === digest);
      if (at < 0) continue;
      const { seen, cues, row } = entry.before[at]!;
      entry.before.length = at;
      Object.assign(entry, { seen, cues });
      const now = run!.rows.find((r) => r.id === id)!;
      Object.assign(now, { applied: undefined, reason: undefined }, row, { revision: ++this.revision });
    }
  }

  /** Rewrites these files with their shifts, one after another, in the file queue. */
  async apply(titleId: number, choices: Choice[]): Promise<{ applied: number; failed: number }> {
    const run = this.runs.get(titleId);
    if (!run || run.state === "running") throw new Error(msg("subsync_error_outdated"));
    const result = { applied: 0, failed: 0 };
    await this.deps.inFileQueue(async () => {
      await this.deps.tidy().catch(() => {});
      await this.deps.settleFirst?.();
      for (const choice of choices) {
        const row = run.rows.find((r) => r.id === choice.id);
        const entry = run.files.get(choice.id);
        if (!row || !entry) continue;
        if (row.revision !== choice.revision) {
          result.failed++;
          continue;
        }
        try {
          const before = { seen: entry.seen, cues: entry.cues, row: { ...row } };
          if (await this.write(entry, choice)) {
            result.applied++;
            entry.before.push(before);
            row.samples = row.samples.map((s) => ({ ...s, start: shiftTime(s.start, choice) }));
            Object.assign(row, { applied: true, reason: undefined, offsetMs: 0, scale: 1, verdict: "fits", revision: ++this.revision });
          }
        } catch (e) {
          result.failed++;
          row.reason = (e as Error).message;
          this.deps.log.error({ err: e, file: entry.path }, "Subtitle times could not be changed");
        }
      }
    });
    this.emit();
    if (result.applied) void this.deps.refresh().catch((err) => this.deps.log.error({ err }, "Refresh failed"));
    return result;
  }

  /** The new times next to the file, then in its place; the old one stays as a backup. */
  private async write(entry: Entry, { offsetMs, scale }: Choice): Promise<boolean> {
    const { db } = this.deps;
    const file = entry.path;
    if (isBeingHandled(db, file) || isBeingHandled(db, entry.video)) throw new Error(msg("tracks_refused_busy"));
    const changed = msg("subsync_error_changed");
    const before = await fs.lstat(file).catch(() => undefined);
    if (!before?.isFile()) throw new Error(changed);
    await resolveInRoots(file, allowedRoots(getSettings(db)));
    const data = await fs.readFile(file);
    if (digestOf(data) !== entry.seen) throw new Error(changed);
    const next = retime(path.basename(file), data, { offsetMs, scale });
    if (!next) throw new Error(msg("subsync_error_format"));
    if (Buffer.from(next).equals(data)) return false;

    const part = partialOf(file);
    try {
      await fs.rm(part, { force: true });
      await fs.writeFile(part, next, { flag: "wx", flush: true });
      // Not every file system takes them
      await fs.chmod(part, before.mode & 0o7777).catch(() => {});
      await fs.chown(part, before.uid, before.gid).catch(() => {});
      const record = await replaceFile(file, part, {
        expected: before,
        retimed: { digest: digestOf(next), shift: { offsetMs, scale } },
        onStep: (step) => setTrackStep(db, file, step),
        changedMessage: changed,
      });
      recordNewVersion(db, record);
      // The next apply compares with what is there now
      entry.seen = record.digest!;
      entry.cues = readCues(path.basename(file), next)!;
    } catch (e) {
      // The same as after a crash: whatever is left of it goes, and a finished swap gets into the history
      await this.deps.tidy().catch(() => {});
      await fs.rm(part, { force: true }).catch(() => {});
      throw e;
    }
    this.deps.log.info({ file, offsetMs, scale }, "Subtitle times changed");
    return true;
  }
}
