import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { type ChapterScan, findSegments, msg, resolveInRoots, type Segment, type Stretch, scanChapters } from "@namarr/core";
import {
  allowedRoots,
  type Db,
  episodesOfFile,
  getHeardSegments,
  getLibraryFileById,
  getLibraryTitle,
  getSettings,
  type LibraryFileRow,
  listLibraryFiles,
  listLibraryTitles,
  saveHeardSegments,
} from "@namarr/db";
import { groupBy } from "./cleanup-shared.server.ts";
import { segmentsReader } from "./library-api.server.ts";
import type { ChapterChoice, TracksService, TrackTask } from "./tracks.server.ts";

/**
 * "Find intro": listens to the episodes of one season, or of all that lack a time, on request only. The list to look at
 * is kept until the next search or a restart, the times heard stay in the database for players. Writing the chapters is a
 * new version of each file and goes through `TracksService`.
 */

export type IntroRow = {
  fileId: number;
  file: string;
  season: number;
  episode: number;
  /** Of a file with several episodes: the last one. */
  episodeEnd?: number;
  duration?: number;
  intro?: Segment;
  credits?: Segment;
  /** What the file as it was listened to says, and that it is still that one. */
  scan?: Pick<ChapterScan, "seen" | "size" | "hardlinked" | "starts" | "keptIntro" | "keptCredits">;
  /** Why nothing can be written into it (`msg`). */
  refused?: string;
};

export type IntroState = {
  titleId: number;
  season: number;
  state: "running" | "done" | "cancelled" | "failed";
  /** 0 to 1. */
  progress: number;
  error?: string;
  rows: IntroRow[];
};

/** `times` of a row, ticked by the user: what is written is what was looked at. */
export type IntroPick = { fileId: number; intro?: Stretch; credits?: Stretch };

type Run = IntroState & { controller: AbortController };

/** "Find missing intros": how far it is, or what the last one came to. */
export type IntroAllState = {
  running: boolean;
  cancelled: boolean;
  /** Seasons searched or being searched, of `total`. */
  season: number;
  total: number;
  /** Seasons with a file that could not be listened to. */
  failed: number;
};

type Season = { titleId: number; season: number };

/** One file per episode of the season: of several copies the largest. */
function episodesOf(files: LibraryFileRow[], season: number): LibraryFileRow[] {
  const best = new Map<number, LibraryFileRow>();
  for (const file of files) {
    if (file.season !== season || file.episode === null) continue;
    const before = best.get(file.episode);
    if (!before || file.size > before.size) best.set(file.episode, file);
  }
  return [...best.values()].sort((a, b) => a.episode! - b.episode!);
}

const isMkv = (file: LibraryFileRow) => /\.mkv$/i.test(file.path);

/**
 * The seasons with two MKV episodes to compare, one of them without an intro time from anywhere, and a file that was not
 * listened to yet. What was heard is kept, also when nothing was found, so a search goes on where the last one stopped.
 */
export function seasonsWithoutIntro(db: Db): Season[] {
  const byTitle = groupBy(listLibraryFiles(db), (f) => f.titleId);
  return listLibraryTitles(db).flatMap((title) => {
    const all = byTitle.get(title.id);
    if (title.kind !== "series" || !all) return [];
    const times = segmentsReader(db, title, all);
    return [...new Set(all.flatMap((f) => (f.season === null ? [] : [f.season])))]
      .sort((a, b) => a - b)
      .filter((season) => {
        const files = episodesOf(all, season).filter(isMkv);
        // A file nobody has looked into yet: what it holds, and what was heard of it, is not known
        if (files.length < 2 || files.some((f) => !f.media)) return false;
        return (
          // A file with several episodes is given no times, so none is missing
          files.some((f) => episodesOfFile(f).length === 1 && !times(f).intro) &&
          files.some((f) => !getHeardSegments(db, f.media!.size, f.media!.mtime))
        );
      })
      .map((season) => ({ titleId: title.id, season }));
  });
}

type Deps = {
  db: Db;
  log: { info: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
  ffmpeg: string;
  ffprobe: string;
  tracks: () => TracksService;
};

const kept = (s?: Segment) => (s ? { start: s.start, end: s.end, sure: s.sure } : null);

/** Results kept: a season is small, but nobody looks at twenty of them. */
const KEPT = 10;

export class IntroService {
  private readonly runs = new Map<number, Run>();
  private all: IntroAllState | undefined;
  private allController = new AbortController();

  constructor(private readonly deps: Deps) {}

  get(titleId: number): IntroState | undefined {
    const run = this.runs.get(titleId);
    if (!run) return undefined;
    const { controller: _, ...state } = run;
    return state;
  }

  /** Stops a running search, puts away a finished one. */
  close(titleId: number): void {
    const run = this.runs.get(titleId);
    if (run?.state === "running") {
      run.controller.abort();
      run.state = "cancelled";
    } else this.runs.delete(titleId);
  }

  stop(): void {
    this.cancelAll();
    for (const run of this.runs.values()) run.controller.abort();
  }

  private get tools() {
    return { ffmpeg: this.deps.ffmpeg, ffprobe: this.deps.ffprobe };
  }

  private episodes(titleId: number, season: number): LibraryFileRow[] {
    return episodesOf(listLibraryFiles(this.deps.db, titleId), season);
  }

  private async checkTools(): Promise<void> {
    const runs = (command: string) =>
      new Promise<boolean>((resolve) => execFile(command, ["-version"], { timeout: 30_000 }, (err) => resolve(!err)));
    if (!(await runs(this.deps.ffmpeg))) throw new Error(msg("intro_error_noFfmpeg"));
    if (!(await runs(this.deps.ffprobe))) throw new Error(msg("tracks_error_noFfprobe"));
  }

  /** One search at a time: it decodes and compares for minutes. */
  private checkIdle(): void {
    if (this.all?.running || [...this.runs.values()].some((r) => r.state === "running")) throw new Error(msg("intro_error_busy"));
  }

  private newRun(titleId: number, season: number, files: LibraryFileRow[], controller = new AbortController()): Run {
    return {
      titleId,
      season,
      state: "running",
      progress: 0,
      rows: files.map((f) => ({
        fileId: f.id,
        file: path.basename(f.path),
        season,
        episode: f.episode!,
        episodeEnd: f.episodeEnd ?? undefined,
      })),
      controller,
    };
  }

  /** Throws right away when it cannot begin. */
  async start(titleId: number, season: number): Promise<void> {
    await this.checkTools();
    this.checkIdle();
    if (!getLibraryTitle(this.deps.db, titleId)) throw new Error(msg("common_notFound"));
    const files = this.episodes(titleId, season);
    if (files.filter(isMkv).length < 2) throw new Error(msg("intro_error_few"));
    const run = this.newRun(titleId, season, files);
    this.runs.delete(titleId);
    this.runs.set(titleId, run);
    for (const old of [...this.runs.keys()].slice(0, -KEPT)) this.runs.delete(old);
    // In the background; the page asks how far it is
    void this.search(run, files).then(
      () => {
        if (run.state === "running") run.state = "done";
      },
      (err) => {
        if (run.state !== "running") return;
        this.deps.log.error({ err, titleId }, "The openings could not be searched");
        run.state = "failed";
        run.error = (err as Error).message;
      },
    );
  }

  allStatus(): IntroAllState | null {
    return this.all ? { ...this.all } : null;
  }

  cancelAll(): void {
    this.allController.abort();
    if (this.all?.running) Object.assign(this.all, { running: false, cancelled: true });
  }

  /** Searches every season of `seasonsWithoutIntro`, one after the other, in the background. Only the times are kept. */
  async startAll(): Promise<void> {
    await this.checkTools();
    this.checkIdle();
    const seasons = seasonsWithoutIntro(this.deps.db);
    const controller = new AbortController();
    const all: IntroAllState = { running: seasons.length > 0, cancelled: false, season: 0, total: seasons.length, failed: 0 };
    this.allController = controller;
    this.all = all;
    void this.searchAll(all, seasons, controller);
  }

  private async searchAll(all: IntroAllState, seasons: Season[], controller: AbortController): Promise<void> {
    for (const { titleId, season } of seasons) {
      if (controller.signal.aborted) return;
      all.season++;
      try {
        const files = this.episodes(titleId, season);
        const run = this.newRun(titleId, season, files, controller);
        await this.search(run, files);
        if (run.rows.some((row, i) => row.refused && isMkv(files[i]!))) all.failed++;
      } catch (err) {
        if (controller.signal.aborted) return;
        this.deps.log.error({ err, titleId, season }, "The openings could not be searched");
        all.failed++;
      }
    }
    all.running = false;
  }

  private async scan(row: IntroRow, file: string): Promise<void> {
    await resolveInRoots(file, allowedRoots(getSettings(this.deps.db)));
    const found = await scanChapters(file, this.tools);
    const { seen, size, hardlinked, starts, keptIntro, keptCredits } = found;
    row.scan = { seen, size, hardlinked, starts, keptIntro, keptCredits };
    delete row.refused;
  }

  private async search(run: Run, files: LibraryFileRow[]): Promise<void> {
    const signal = run.controller.signal;
    // Before listening: a file that changes meanwhile is then refused when it is written
    const listen: { row: IntroRow; file: string; size: number; mtime: number }[] = [];
    for (const [i, file] of files.entries()) {
      signal.throwIfAborted();
      const row = run.rows[i]!;
      try {
        await this.scan(row, file.path);
      } catch (e) {
        row.refused = (e as Error).message;
      }
      // What cannot be written is not listened to either: it is no MKV, damaged or gone
      const stat = row.scan && (await fs.stat(file.path).catch(() => undefined));
      if (stat) listen.push({ row, file: file.path, size: stat.size, mtime: Math.round(stat.mtimeMs) });
    }
    if (listen.length < 2) throw new Error(msg("intro_error_few"));
    const found = await findSegments(
      listen.map((l) => l.file),
      {
        ...this.tools,
        signal,
        onProgress: (share) => {
          run.progress = share;
        },
      },
    );
    signal.throwIfAborted();
    for (const [i, { row, size, mtime }] of listen.entries()) {
      const f = found[i]!;
      Object.assign(row, { duration: f.duration, intro: f.intro, credits: f.credits });
      if (f.error) row.refused = f.error;
      // Kept for players, past a restart
      else saveHeardSegments(this.deps.db, { size, mtime, intro: kept(f.intro), credits: kept(f.credits) });
    }
    this.deps.log.info({ titleId: run.titleId, season: run.season, files: listen.length }, "Openings searched");
  }

  /** The files got or lost chapters: what the rows say of them is read again. */
  async reread(fileIds: number[]): Promise<void> {
    for (const run of this.runs.values())
      for (const row of run.rows) {
        if (!fileIds.includes(row.fileId) || !row.scan) continue;
        const file = getLibraryFileById(this.deps.db, row.fileId);
        if (file)
          await this.scan(row, file.path).catch((e) => {
            row.refused = (e as Error).message;
          });
      }
  }

  /** Queues the ticked ones; the times may have been corrected by hand. */
  write(titleId: number, picks: IntroPick[]): TrackTask[] {
    const run = this.runs.get(titleId);
    if (run?.state !== "done") throw new Error(msg("intro_error_gone"));
    const choices = picks.flatMap(({ fileId, intro, credits }): ChapterChoice[] => {
      const row = run.rows.find((r) => r.fileId === fileId);
      if (!row?.scan || (!intro && !credits)) return [];
      return [{ fileId, seen: row.scan.seen, chapters: { intro, credits } }];
    });
    if (!choices.length) throw new Error(msg("intro_refused_nothing"));
    return this.deps.tracks().start(choices);
  }
}
