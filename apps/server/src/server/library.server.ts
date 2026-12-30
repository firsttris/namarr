import { existsSync, statSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type ChecksumState,
  isParked,
  type MatchResult,
  mapLimit,
  originalOf,
  type Parsed,
  resolveInRoots,
  titleSimilarity,
} from "@namarr/core";
import {
  allItems,
  allowedRoots,
  brokenFiles,
  checksumsOf,
  type Db,
  deletedOnPurpose,
  getJob,
  getLibraryFileByPath,
  getLibraryTitle,
  getSettings,
  INFO_VERSION,
  insertOperation,
  type Job,
  type JobItem,
  type LibraryEpisodeRow,
  type LibraryFileRow,
  type LibraryRestore,
  type LibraryTitleRow,
  lastCheck,
  listCollections,
  listImdbRatings,
  listLibraryEpisodes,
  listLibraryFiles,
  listLibraryTitles,
  listSeriesDueForRefresh,
  listUpcomingEpisodes,
  moveLibraryFilePath,
  operationsOfItem,
  pruneLibraryFolder,
  type Replacement,
  removeLibraryFileByPath,
  type SeriesProvider,
  setEpisodeIgnored,
  setFilmInfo,
  setSeasonIgnored,
  setSeasonPosters,
  setTitleIgnored,
  syncLibraryEpisodes,
  type UpcomingEpisodeRow,
  updateJob,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { AUTO_APPROVE } from "~/lib/constants";
import { deletedEpisode, episodeKey, episodesOf, isBroken, isExtra, isSpare } from "~/lib/library-copies";
import type { EventBus } from "./events.server.ts";
import { GIVE_UP, tmdbRating } from "./film-info.server.ts";
import { isDoubtReason } from "./job-common.server.ts";
import type { JobService } from "./jobs.server.ts";
import { checkTallies, startCheck } from "./library-check.server.ts";
import {
  doubtfulSeasons,
  type FilmSeries,
  filmSeries,
  type LibraryHealth,
  libraryHealth,
  longFiles,
  runningTimes,
  type SeasonHint,
  spareFiles,
  tooShort,
} from "./library-health.server.ts";
import type { ProviderChoice } from "./providers.server.ts";
import type { Runtime } from "./runtime.server.ts";

export const libraryFolders = (s: { folders: { path: string; kind: string }[] }) => {
  const media = s.folders.filter((f) => f.kind === "movies" || f.kind === "series");
  return media.length ? media : s.folders;
};

export type LibraryTitleSummary = {
  id: number;
  provider: SeriesProvider;
  externalId: string;
  kind: "movie" | "series";
  title: string;
  year: number | null;
  poster: string | null;
  /** As far as they were asked for. */
  genres?: string[];
  /** When it came, in ms; where nobody noted that, when the oldest of its files was written. */
  added?: number;
  /** IMDb's, while its ratings are loaded. */
  rating?: number;
  imdbId: string | null;
  tmdbId: string | null;
  tvdbId: string | null;
  rootFolder: string;
  ignored: boolean;
  fileCount: number;
  haveEpisodes: number;
  totalEpisodes: number;
  missingCount: number;
  upcomingCount: number;
  duplicateCount: number;
  wrongNameCount: number;
  health: LibraryHealth;
};

export type EpisodeChanges = { added: number; removed: number; titled: number; dated: number };

/** What a reload of an episode list changed. Specials are not on the title page and not counted. */
export function episodeChanges(before: LibraryEpisodeRow[], after: LibraryEpisodeRow[]): EpisodeChanges {
  const byNumber = (rows: LibraryEpisodeRow[]) => new Map(rows.filter((e) => e.season > 0).map((e) => [`${e.season}x${e.episode}`, e]));
  const old = byNumber(before);
  const now = byNumber(after);
  const kept = [...now].flatMap(([key, e]) => (old.has(key) ? [[old.get(key)!, e] as const] : []));
  return {
    added: now.size - kept.length,
    removed: old.size - kept.length,
    titled: kept.filter(([a, b]) => a.title !== b.title).length,
    dated: kept.filter(([a, b]) => a.airDate !== b.airDate).length,
  };
}

export type EpisodeDetail = {
  season: number;
  episode: number;
  absolute: number | null;
  title: string | null;
  airDate: string | null;
  /** A picture of the episode (URL). */
  still: string | null;
  ignored: boolean;
  status: "have" | "missing" | "upcoming" | "ignored";
  files: CheckedFile[];
};

export type SeasonDetail = {
  season: number;
  ignored: boolean;
  haveCount: number;
  totalAiredCount: number;
  missingCount: number;
  episodes: EpisodeDetail[];
};

export type LibraryTitleDetail = {
  title: LibraryTitleRow;
  files: CheckedFile[];
  seasons: SeasonDetail[];
  duplicateCount: number;
  wrongNameCount: number;
  /** Files (ids) that run much shorter than they should, with the seconds expected. */
  tooShort: Record<number, number>;
  /** Seasons whose files do not fit the running times of their episodes. */
  doubtful: SeasonHint[];
  /** Files (ids) that run a multiple of their episodes' time. */
  long: number[];
};

type Deps = {
  db: Db;
  bus: EventBus;
  jobs: Pick<JobService, "create">;
  provider: (choice?: ProviderChoice) => ReturnType<import("./providers.server.ts").ProviderFactory>;
  log: { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
  /** Titles whose files changed; unset: any. They are looked into in the background. */
  changed?: (titleIds?: number[]) => void;
};

const editionOf = (sourcePath: string, parsed: Parsed | null) =>
  (/\{edition-([^}]+)\}/i.exec(sourcePath)?.[1] ?? parsed?.edition)?.toLowerCase() ?? null;

/** The name a check proposes for a file; none that is in doubt is offered as the right one. */
export const proposedName = (item: JobItem) => (item.approved || !item.reasons.some(isDoubtReason) ? item.targetPath : null);

/**
 * Puts the file of a checked item into the library, unless it is an extra of a film.
 * `keepTitle`: an entry that exists stays as it is.
 */
/** `first`: the folder is checked for the first time, so what it holds did not just arrive. */
export function addFromCheck(db: Db, job: Job, item: JobItem, root: string, now: Date, keepTitle = false, first = false) {
  const match = item.matchJson as MatchResult;
  const best = match.best!;
  if (best.kind !== "movie" && best.kind !== "series") return undefined;
  if (best.kind === "movie" && isExtra(item.sourcePath)) return undefined;

  const parsed = item.parsedJson as Parsed | null;
  const currentPath = item.state === "done" && item.targetPath ? item.targetPath : item.sourcePath;
  const proposed = item.state !== "done" ? proposedName(item) : null;
  const wrongTarget = proposed && proposed !== item.sourcePath ? proposed : null;

  const known = keepTitle
    ? listLibraryTitles(db).find((t) => t.provider === best.provider && t.kind === best.kind && t.externalId === best.id)
    : undefined;
  const titleRow =
    known ??
    upsertLibraryTitle(
      db,
      {
        provider: best.provider as SeriesProvider,
        externalId: best.id,
        kind: best.kind,
        title: best.title,
        year: best.year ?? null,
        poster: best.poster ?? null,
        imdbId: best.ids?.imdb ?? null,
        tmdbId: best.ids?.tmdb ?? (best.provider === "tmdb" ? best.id : null),
        tvdbId: best.ids?.tvdb ?? (best.provider === "tvdb" ? best.id : null),
        order: job.config.order ?? "aired",
        seasonsAsEntries: Boolean(best.seasonsAsEntries),
        rootFolder: root,
        addedAt: first ? null : now,
      },
      now,
    );

  const eps = best.kind === "series" ? match.episodes : [];
  const firstEp = eps[0];
  const lastEp = eps[eps.length - 1];
  const season = best.kind === "series" ? (best.seasonsAsEntries ? (parsed?.season ?? 1) : (firstEp?.season ?? null)) : null;

  upsertLibraryFile(
    db,
    {
      titleId: titleRow.id,
      path: currentPath,
      size: item.size,
      season,
      episode: firstEp?.episode ?? null,
      episodeEnd: lastEp && firstEp && lastEp.episode > firstEp.episode ? lastEp.episode : null,
      episodes: eps.length > 1 ? eps.map((e) => episodeKey(best.seasonsAsEntries ? season : e.season, e.episode)) : null,
      quality: parsed?.release.resolution ?? null,
      edition: editionOf(currentPath, parsed),
      part: parsed?.part ?? null,
      wrongTarget,
      jobItemId: item.id,
    },
    now,
  );
  return { title: titleRow, path: currentPath };
}

export const isSureItem = (i: JobItem) => {
  const best = i.matchJson?.best;
  return Boolean(best && (best.kind === "movie" || best.kind === "series") && (i.approved || i.confidence >= AUTO_APPROVE));
};

/** Whether this file of a title can go as a copy of the others: what the button on its page asks. */
export function isSpareCopy(db: Db, titleId: number, file: LibraryFileRow, files: LibraryFileRow[]): boolean {
  const long = longFiles(files, listLibraryEpisodes(db, titleId));
  return isSpare(
    file,
    files,
    [...long].map((f) => f.id),
  );
}

/** Puts a copy of a file aside as `.namarr-bak-<ts>`, noted in the history. Refuses the last copy, and any doubt. */
export function archiveDuplicate(rt: Pick<Runtime, "db" | "jobs" | "bus" | "log">, titleId: number, fileId: number) {
  return rt.jobs.inFileQueue(async () => {
    const title = getLibraryTitle(rt.db, titleId);
    if (!title) throw new Error("Title not found");
    const known = listLibraryFiles(rt.db, title.id);
    const target = known.find((f) => f.id === fileId);
    if (!target) throw new Error("File not found");
    // Deleted since the last check: then this one may be the last
    const isThere = await Promise.all(
      known.map((f) =>
        fs.stat(f.path).then(
          (s) => s.isFile(),
          () => false,
        ),
      ),
    );
    const files = withChecks(
      rt.db,
      known.filter((_, i) => isThere[i]),
    );

    const checked = files.find((f) => f.id === target.id) ?? target;
    if ((title.kind === "series" && target.episode === null) || !isSpareCopy(rt.db, title.id, checked, files)) {
      throw new Error("Cannot remove the last remaining copy");
    }

    const settings = getSettings(rt.db);
    const resolved = await resolveInRoots(target.path, allowedRoots(settings));
    const st = await fs.lstat(resolved);
    const backupPath = `${resolved}.namarr-bak-${Date.now()}`;
    await fs.rename(resolved, backupPath);

    insertOperation(rt.db, {
      jobId: null,
      jobItemId: target.jobItemId ?? null,
      // What it was, for the trash: the job that added it may be gone by then. Undo puts the entry back, too
      restore: restoreOf(title, target),
      action: "move",
      fromPath: resolved,
      toPath: backupPath,
      size: st.size,
      inode: st.ino,
      mtime: Math.round(st.mtimeMs),
      backupPath: null,
      createdDirs: [],
    });

    removeLibraryFileByPath(rt.db, target.path);
    rt.bus.emit({ type: "library.updated" });
    rt.log.info({ from: resolved, to: backupPath }, "Duplicate library file moved to backup");
    return { ok: true, backupPath };
  });
}

/** The library entry of a file that is set aside. */
function restoreOf(title: LibraryTitleRow, file: LibraryFileRow): LibraryRestore {
  const { provider, externalId, kind, year, poster, imdbId, tmdbId, tvdbId, order, seasonsAsEntries, rootFolder } = title;
  const { path, size, season, episode, episodeEnd, episodes, quality, edition, part, wrongTarget } = file;
  const { ignored, ignoredSeasons } = title;
  return {
    title: {
      provider,
      externalId,
      kind,
      title: title.title,
      year,
      poster,
      imdbId,
      tmdbId,
      tvdbId,
      order,
      seasonsAsEntries,
      rootFolder,
      ignored,
      ignoredSeasons,
    },
    file: {
      path,
      size,
      season,
      episode,
      episodeEnd,
      episodes,
      quality,
      edition,
      part,
      wrongTarget,
    },
  };
}

const todayIsoOf = (d: Date) => d.toISOString().slice(0, 10);

/** What the file check knows of a file, for its title's page. */
export type FileCheck = {
  state: ChecksumState | null;
  /** Times in ms; null: not yet, or nothing of that kind. */
  firstAt: number | null;
  checkedAt: number | null;
  changedAt: number | null;
  foundAt: number | null;
};

export type CheckedFile = LibraryFileRow & { check?: FileCheck };

export function withChecks(db: Db, files: LibraryFileRow[]): CheckedFile[] {
  const rows = checksumsOf(
    db,
    files.map((f) => f.path),
  );
  return files.map((f) => {
    const row = rows.get(f.path);
    // Only a part was read so far: there is nothing to tell
    if (!row || (!row.value && !row.state)) return f;
    const at = (d: Date | null) => d?.getTime() ?? null;
    const check = {
      state: row.state,
      firstAt: at(row.firstAt),
      checkedAt: at(row.checkedAt),
      changedAt: at(row.changedAt),
      foundAt: at(row.foundAt),
    };
    return { ...f, check };
  });
}

/** The same movie or episode in several files; parts and editions are no copies of each other. */
export function duplicateGroups(title: LibraryTitleRow, files: LibraryFileRow[]): LibraryFileRow[][] {
  const groups = new Map<string, LibraryFileRow[]>();
  for (const f of files) {
    if (title.kind === "movie" && isExtra(f.path)) continue;
    const epKey = f.season !== null && f.episode !== null ? `${f.season}x${f.episode}` : "";
    const key = [epKey, f.part ?? "", f.edition ?? ""].join("|");
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}

/** The spare copies of a title, and how many movies or episodes have one: what the filter for duplicates is about. */
function duplicatesOf(title: LibraryTitleRow, files: LibraryFileRow[], broken: Set<string>, long: Set<LibraryFileRow>) {
  // Without a number nobody knows whether two files of a series are the same, and none of them can be removed as a copy
  const known = title.kind === "movie" ? files : files.filter((f) => f.episode !== null);
  const spare = spareFiles(known, runningTimes(title, files, long), broken, long);
  const groups = duplicateGroups(title, files);
  const grouped = new Set(groups.flat());
  // An episode next to a double one that holds it is in no group of its own
  const count = groups.filter((g) => g.some((f) => spare.has(f))).length + [...spare].filter((f) => !grouped.has(f)).length;
  return { spare, count };
}

function coveredEpisodeKeys(files: LibraryFileRow[]): Set<string> {
  const have = new Set<string>();
  for (const f of files) {
    if (f.season === null || f.episode === null) continue;
    for (const ep of episodesOf(f)) have.add(ep);
  }
  return have;
}

/** Finds the configured library folder that contains `filePath`, if any. */
function owningRoot(db: Db, filePath: string): string | undefined {
  const folders = libraryFolders(getSettings(db));
  const sorted = [...folders].sort((a, b) => b.path.length - a.path.length);
  return sorted.find((f) => filePath === f.path || filePath.startsWith(`${f.path}/`))?.path;
}

/**
 * Whether a season of the same number at two sources is the same: their counts of episodes differ by two at most, or by
 * a tenth. The specials are collected differently everywhere, so they only need to be there at both.
 */
const sameSeason = (season: number, here: number, there: number) =>
  season === 0 || Math.abs(here - there) <= Math.max(2, Math.max(here, there) / 10);

export class LibraryService {
  /** By check job: what it left open. Reading all its files each time the page asks would block the server. */
  private readonly left = new Map<number, ReturnType<typeof checkTallies>>();

  constructor(private readonly deps: Deps) {
    deps.bus.subscribe((e) => {
      if (e.type === "item.updated" || e.type === "job.progress") this.left.delete(e.jobId);
    });
  }

  tallies(jobId: number): ReturnType<typeof checkTallies> {
    const tallies = this.left.get(jobId) ?? checkTallies(this.deps, jobId);
    this.left.set(jobId, tallies);
    return tallies;
  }

  /** Populates or updates the persistent library from a finished library-check job. */
  async syncFromCheckJob(jobId: number): Promise<void> {
    const { db } = this.deps;
    const job = getJob(db, jobId);
    // The check of one title is applied by TitleChecks: pruning by what it saw would empty the folder
    if (!job?.config.check || job.config.titleCheck !== undefined) return;
    if (["pending", "scanning", "matching", "previewing"].includes(job.status)) return;
    const root = job.sourcePaths[0];
    if (!root) return;

    const items = allItems(db, jobId);
    if (job.status === "cancelled" && !items.some((i) => i.matchJson)) return;

    const sure = items.filter(isSureItem);
    const presentPaths = new Set<string>();
    const seriesToSync = new Map<number, LibraryTitleRow>();
    const now = new Date();

    const inRoot = (p: string) => p === root || p.startsWith(`${root.replace(/\/+$/, "")}/`);
    const before = new Set(listLibraryFiles(db).flatMap((f) => (inRoot(f.path) ? [f.path] : [])));

    const first = !listLibraryTitles(db).some((t) => t.rootFolder === root);
    for (const item of sure) {
      const added = addFromCheck(db, job, item, root, now, false, first);
      if (!added) continue;
      presentPaths.add(added.path);
      if (added.title.kind === "series") seriesToSync.set(added.title.id, added.title);
    }

    const whole = job.status !== "cancelled" && job.status !== "failed";
    if (whole) pruneLibraryFolder(db, root, presentPaths);
    // With the job: the panel and the line say it also after a restart. Read again, the job may have changed
    updateJob(db, jobId, {
      config: {
        ...getJob(db, jobId)!.config,
        changes: {
          added: [...presentPaths].filter((p) => !before.has(p)).length,
          // Only what is really missing: a file that is there but was not recognized for sure is named as that
          gone: whole ? [...before].filter((p) => !presentPaths.has(p) && !existsSync(p)).length : 0,
          empty: items.length === 0 && before.size > 0,
        },
      },
    });

    // Not after the episode lists: those can take a while
    this.deps.changed?.();

    // Fetch episode lists and missing external IDs (e.g. IMDb ID) for series in this check
    const failed = new Map<SeriesProvider, number>();
    await mapLimit([...seriesToSync.values()], 4, async (series) => {
      await this.refreshSeries(series.id, job.config.language, false, failed).catch((err) => {
        this.deps.log.warn({ err, title: series.title }, "Library episode refresh failed");
      });
    });

    this.deps.bus.emit({ type: "library.updated" });
  }

  /** Updates the persistent library immediately after namarr places or moves files. */
  async syncRenamedItems(itemIds: number[]): Promise<void> {
    if (!itemIds.length) return;
    const { db } = this.deps;
    const now = new Date();
    const touchedSeries = new Set<number>();
    const touched = new Set<number>();
    // Where this run put a file: with swapped names it is the old name of another one, which stays
    const placed = new Set<string>();

    const allByJob = new Map<number, JobItem[]>();
    // Look up items via DB directly
    for (const id of itemIds) {
      const row = db.$client.query("SELECT job_id FROM job_items WHERE id = ?").get(id) as { job_id: number } | null;
      if (!row) continue;
      if (!allByJob.has(row.job_id)) allByJob.set(row.job_id, allItems(db, row.job_id));
      const item = allByJob.get(row.job_id)?.find((i) => i.id === id);
      if (!item?.targetPath || !item.matchJson?.best) continue;
      const best = item.matchJson.best;
      if (best.kind !== "movie" && best.kind !== "series") continue;

      const root = owningRoot(db, item.targetPath);
      if (!root) {
        if (item.sourcePath !== item.targetPath) removeLibraryFileByPath(db, item.sourcePath);
        continue;
      }

      const parsed = item.parsedJson as Parsed | null;
      const titleRow = upsertLibraryTitle(
        db,
        {
          provider: best.provider as SeriesProvider,
          externalId: best.id,
          kind: best.kind,
          title: best.title,
          year: best.year ?? null,
          poster: best.poster ?? null,
          imdbId: best.ids?.imdb ?? null,
          tmdbId: best.ids?.tmdb ?? (best.provider === "tmdb" ? best.id : null),
          tvdbId: best.ids?.tvdb ?? (best.provider === "tvdb" ? best.id : null),
          seasonsAsEntries: Boolean(best.seasonsAsEntries),
          rootFolder: root,
        },
        now,
      );

      const eps = best.kind === "series" ? item.matchJson.episodes : [];
      const firstEp = eps[0];
      const lastEp = eps[eps.length - 1];
      const season = best.kind === "series" ? (best.seasonsAsEntries ? (parsed?.season ?? 1) : (firstEp?.season ?? null)) : null;

      touched.add(titleRow.id);

      // Upsert the new path BEFORE removing the old path so single-file titles are never deleted & cascaded.
      upsertLibraryFile(
        db,
        {
          titleId: titleRow.id,
          path: item.targetPath,
          size: item.size,
          season,
          episode: firstEp?.episode ?? null,
          episodeEnd: lastEp && firstEp && lastEp.episode > firstEp.episode ? lastEp.episode : null,
          episodes: eps.length > 1 ? eps.map((e) => episodeKey(best.seasonsAsEntries ? season : e.season, e.episode)) : null,
          quality: parsed?.release.resolution ?? null,
          edition: editionOf(item.targetPath, parsed),
          part: parsed?.part ?? null,
          wrongTarget: null,
          jobItemId: item.id,
        },
        now,
      );

      placed.add(item.targetPath);
      // A file it replaced under another name left the library with it
      for (const op of operationsOfItem(db, item.id)) {
        const old = op.backupPath && originalOf(op.backupPath);
        if (old && old !== item.targetPath && !placed.has(old)) removeLibraryFileByPath(db, old);
      }
      if (item.sourcePath !== item.targetPath && !placed.has(item.sourcePath)) {
        removeLibraryFileByPath(db, item.sourcePath);
      }

      if (titleRow.kind === "series" && !titleRow.episodesRefreshedAt) {
        touchedSeries.add(titleRow.id);
      }
    }

    if (touched.size) this.deps.changed?.([...touched]);

    const failed = new Map<SeriesProvider, number>();
    for (const titleId of touchedSeries) {
      await this.refreshSeries(titleId, undefined, false, failed).catch((err) => {
        this.deps.log.warn({ err, titleId }, "Library episode refresh after rename failed");
      });
    }

    this.deps.bus.emit({ type: "library.updated" });
  }

  /** Updates the persistent library immediately after an undo restores files. */
  syncUndoneOperations(
    ops: {
      fromPath: string;
      toPath: string;
      restore?: LibraryRestore | null;
      restored?: string;
      entry?: Replacement["entry"];
      /** A conversion that changed the container: the same file, not a rename to take back. */
      converted?: boolean;
    }[],
  ): void {
    if (!ops.length) return;
    // Deleted videos are back: their entries too, and the episode list of a series that had gone with them
    const series = new Set<number>();
    for (const { restore } of ops) {
      if (!restore) continue;
      const gone = !listLibraryTitles(this.deps.db).some(
        (t) => t.provider === restore.title.provider && t.kind === restore.title.kind && t.externalId === restore.title.externalId,
      );
      // It was here before: not one that just arrived
      const title = upsertLibraryTitle(this.deps.db, { ...restore.title, addedAt: null });
      // What the user had ignored of a title that had gone with its last file
      if (gone && restore.title.ignored) setTitleIgnored(this.deps.db, title.id, true);
      if (gone) for (const s of restore.title.ignoredSeasons) setSeasonIgnored(this.deps.db, title.id, s, true);
      upsertLibraryFile(this.deps.db, { ...restore.file, titleId: title.id });
      if (title.kind === "series" && !title.episodesRefreshedAt) series.add(title.id);
    }
    for (const id of series) void this.refreshSeries(id).catch((err) => this.deps.log.warn({ err }, "Library episode refresh failed"));
    // Where a file was before it was parked for a swap: a parked name is nothing a file should be called
    const before = new Map<string, string>();
    for (const op of ops) {
      if (op.restore) continue;
      if (op.converted) {
        this.putContainerBack(op.fromPath, op.toPath);
        continue;
      }
      // A replaced file is back: it takes the entry of the one that leaves the library
      if (op.restored && op.entry && !owningRoot(this.deps.db, op.fromPath) && this.putBack(op.toPath, op.restored, op.entry)) continue;
      if (isParked(op.fromPath)) before.set(op.fromPath, op.toPath);
      const expected = (isParked(op.toPath) && before.get(op.toPath)) || op.toPath;
      if (op.fromPath !== op.toPath && owningRoot(this.deps.db, op.fromPath)) {
        if (!moveLibraryFilePath(this.deps.db, op.toPath, op.fromPath, expected)) {
          removeLibraryFileByPath(this.deps.db, op.toPath);
        }
      } else {
        removeLibraryFileByPath(this.deps.db, op.toPath);
      }
    }
    this.deps.bus.emit({ type: "library.updated" });
  }

  /** What was known of a wrong name stays known, with the old extension again. */
  private putContainerBack(from: string, to: string): void {
    const { db } = this.deps;
    const there = getLibraryFileByPath(db, to);
    if (!there) return;
    const wrong = there.wrongTarget && `${there.wrongTarget.slice(0, -path.extname(to).length)}${path.extname(from)}`;
    // Listed under the old name although it was gone: that entry says nothing
    removeLibraryFileByPath(db, from);
    moveLibraryFilePath(db, to, from, wrong === from ? null : wrong);
  }

  private putBack(gone: string, back: string, entry: Replacement["entry"]): boolean {
    const { db } = this.deps;
    const size = statSync(back, { throwIfNoEntry: false })?.size;
    const there = getLibraryFileByPath(db, gone);
    if (size === undefined || !there) return false;
    // In before the other goes: a title without files would be dropped
    upsertLibraryFile(db, { titleId: there.titleId, path: back, size, ...entry });
    if (gone !== back) removeLibraryFileByPath(db, gone);
    this.deps.changed?.([there.titleId]);
    return true;
  }

  /**
   * Refreshes episodes (and external IDs like IMDb ID if missing) for a single series.
   * Tells what became different; undefined: there is no source to ask.
   * `failed`: of a run over many series, how often in a row a source did not answer.
   */
  async refreshSeries(
    titleId: number,
    languageOverride?: string,
    fresh = false,
    failed?: Map<SeriesProvider, number>,
  ): Promise<EpisodeChanges | undefined> {
    const { db } = this.deps;
    const title = getLibraryTitle(db, titleId);
    if (title?.kind !== "series") return;

    const settings = getSettings(db);
    const language = languageOverride ?? settings.language;
    const provider = this.deps.provider({ series: title.provider });
    if (!provider) return;

    // Enrich missing IMDb/TMDB/TVDB IDs via details()
    let imdbId = title.imdbId;
    let tmdbId = title.tmdbId;
    let tvdbId = title.tvdbId;
    let resolvedTitle = title.title;
    let resolvedYear = title.year;
    let resolvedPoster = title.poster;

    if (!imdbId || !resolvedPoster) {
      const details = await provider.details("series", title.externalId, { language, full: true }).catch(() => undefined);
      if (details) {
        const { genres, overview, backdrop, trailerUrl } = details.details ?? {};
        // TMDB is still to be asked for a TheTVDB title (film-info.server.ts)
        const asked = title.infoAt && title.infoVersion === INFO_VERSION && title.infoLanguage === language;
        const incomplete = title.provider === "tvdb" && !asked;
        const tmdb = title.provider === "tmdb" ? tmdbRating(details) : undefined;
        if (genres?.length) setFilmInfo(db, title, { genres, overview, backdrop, language, trailerUrl, tmdb, incomplete });
        resolvedTitle = details.title || resolvedTitle;
        resolvedYear = details.year ?? resolvedYear;
        resolvedPoster = details.poster ?? resolvedPoster;
        imdbId = details.ids?.imdb ?? imdbId;
        tmdbId = details.ids?.tmdb ?? tmdbId;
        tvdbId = details.ids?.tvdb ?? tvdbId;
      }
    }

    // Fallback for sources without IMDb IDs (e.g. AniDB): look up a sure match on TMDB.
    if (!imdbId && title.provider !== "tmdb") {
      const tmdb = this.deps.provider({ series: "tmdb" });
      if (tmdb && tmdb.name === "tmdb") {
        const candidates = await tmdb.searchSeries(resolvedTitle, { year: resolvedYear ?? undefined, language: "en-US" }).catch(() => []);
        const best = candidates.find(
          (c) => titleSimilarity(c.title, resolvedTitle) >= 0.85 && (!resolvedYear || !c.year || Math.abs(c.year - resolvedYear) <= 1),
        );
        if (best) {
          const tmdbDetails = await tmdb.details("series", best.id, { language: "en-US" }).catch(() => undefined);
          if (tmdbDetails?.ids?.imdb) {
            imdbId = tmdbDetails.ids.imdb;
            tmdbId = tmdbDetails.ids.tmdb ?? best.id;
            tvdbId = tmdbDetails.ids.tvdb ?? tvdbId;
            resolvedPoster = resolvedPoster ?? tmdbDetails.poster ?? null;
          }
        }
      }
    }

    if (imdbId !== title.imdbId || tmdbId !== title.tmdbId || tvdbId !== title.tvdbId || resolvedPoster !== title.poster) {
      upsertLibraryTitle(db, {
        provider: title.provider,
        externalId: title.externalId,
        kind: "series",
        title: resolvedTitle,
        year: resolvedYear,
        poster: resolvedPoster,
        imdbId,
        tmdbId,
        tvdbId,
        order: title.order,
        seasonsAsEntries: title.seasonsAsEntries,
        rootFolder: title.rootFolder,
      });
    }

    const episodes = await provider.episodes(title.externalId, { language, order: title.order, fresh });
    const before = listLibraryEpisodes(db, title.id);
    syncLibraryEpisodes(
      db,
      title.id,
      episodes.map((e) => ({
        runtime: e.runtime ?? null,
        season: e.season,
        episode: e.episode,
        absolute: e.absolute ?? null,
        title: e.title ?? null,
        airDate: e.airDate ?? null,
        overview: e.overview ?? null,
        still: e.still ?? null,
      })),
    );
    const changes = episodeChanges(before, listLibraryEpisodes(db, title.id));
    // After the list is stored: a TMDB that is slow or silent does not hold it up
    const posters = await this.seasonPosters(title, tmdbId, episodes, { language, fresh }, failed);
    if (posters !== undefined) setSeasonPosters(db, title.id, posters);
    return changes;
  }

  /**
   * The posters of the seasons, which TMDB has: of its own series, and by the TMDB ID of another source's. Those may
   * number their seasons differently, so a season only gets one where both count about the same episodes. It keeps it
   * after that, as answers of different age can disagree; another TMDB ID or order starts over (`upsertLibraryTitle`).
   * Undefined: TMDB cannot be asked now, what is stored stays.
   */
  private async seasonPosters(
    title: LibraryTitleRow,
    tmdbId: string | null,
    episodes: { season: number }[],
    opts: { language: string; fresh: boolean },
    failed?: Map<SeriesProvider, number>,
  ): Promise<Record<number, string> | null | undefined> {
    // A DVD or absolute order, and a season that is an entry of its own, number other seasons than TMDB does
    if (title.order !== "aired" || title.seasonsAsEntries) return null;
    const own = title.provider === "tmdb";
    const id = own ? title.externalId : tmdbId;
    if (!id) return null;
    if (!own && !getSettings(this.deps.db).tmdbApiKey) return undefined;
    if ((failed?.get("tmdb") ?? 0) >= GIVE_UP) return undefined;
    try {
      const found = await this.deps.provider({ series: "tmdb" })?.seasonPosters?.(id, opts);
      if (!found) return undefined;
      failed?.set("tmdb", 0);
      // Read again: gone if the ID or the order changed
      const held = getLibraryTitle(this.deps.db, title.id)?.seasonPosters;
      const stored = new Map<number, number>();
      for (const { season } of episodes) stored.set(season, (stored.get(season) ?? 0) + 1);
      return Object.fromEntries(
        Object.entries(found).flatMap(([season, { poster, episodes: there }]) => {
          const here = stored.get(Number(season));
          return here && (own || held?.[Number(season)] || sameSeason(Number(season), here, there)) ? [[season, poster]] : [];
        }),
      );
    } catch (err) {
      if ((err as { status?: number }).status === 404) return null;
      failed?.set("tmdb", (failed.get("tmdb") ?? 0) + 1);
      this.deps.log.warn({ err, title: title.title }, "Season posters could not be read from TMDB");
      return undefined;
    }
  }

  /** "Reload episode list": asks the source, not the cache. */
  reloadEpisodes(titleId: number): Promise<EpisodeChanges | undefined> {
    return this.refreshSeries(titleId, undefined, true);
  }

  /** Periodically refreshes series whose episode lists are stale (within source rate limits). */
  async refreshDueSeries(maxAgeHours = 24, limit = 5): Promise<number> {
    const cutoff = new Date(Date.now() - maxAgeHours * 3600_000);
    const due = listSeriesDueForRefresh(this.deps.db, cutoff, limit);
    if (!due.length) return 0;
    let refreshed = 0;
    const failed = new Map<SeriesProvider, number>();
    await mapLimit(due, 2, async (series) => {
      try {
        await this.refreshSeries(series.id, undefined, false, failed);
        refreshed++;
      } catch (err) {
        this.deps.log.warn({ err, title: series.title }, "Scheduled episode refresh failed");
      }
    });
    if (refreshed) this.deps.bus.emit({ type: "library.updated" });
    return refreshed;
  }

  /** Starts a library check for folders that have not been checked within `settings.libraryScanHours`. */
  async runScheduledRescan(): Promise<number> {
    const settings = getSettings(this.deps.db);
    const hours = settings.libraryScanHours ?? 0;
    if (hours <= 0) return 0;
    const cutoff = Date.now() - hours * 3600_000;
    const folders = libraryFolders(settings);
    let started = 0;
    for (const folder of folders) {
      const last = lastCheck(this.deps.db, folder.path);
      if (last && ["pending", "scanning", "matching", "previewing"].includes(last.status)) continue;
      if (last && (last.finishedAt ?? last.createdAt).getTime() > cutoff) continue;
      try {
        await startCheck({ db: this.deps.db, jobs: this.deps.jobs as JobService }, folder.path);
        started++;
      } catch (err) {
        this.deps.log.warn({ err, folder: folder.path }, "Scheduled library rescan failed");
      }
    }
    return started;
  }

  /** Overview of all titles in the persistent library with episode counts, duplicates, and wrong names. */
  listOverview(today = new Date()): LibraryTitleSummary[] {
    const { db } = this.deps;
    const titles = listLibraryTitles(db);
    const allFiles = listLibraryFiles(db);
    const allEpisodes = listLibraryEpisodes(db);
    const todayIso = todayIsoOf(today);
    const keep = getSettings(db).keepLanguages ?? [];
    const broken = brokenFiles(db);
    const gone = deletedOnPurpose(db).seasons;
    const ratings = new Map(listImdbRatings(db).map((r) => [r.imdbId, r.rating]));

    const filesByTitle = new Map<number, LibraryFileRow[]>();
    for (const f of allFiles) {
      const list = filesByTitle.get(f.titleId) ?? [];
      list.push(f);
      filesByTitle.set(f.titleId, list);
    }

    const epsByTitle = new Map<number, LibraryEpisodeRow[]>();
    for (const e of allEpisodes) {
      const list = epsByTitle.get(e.titleId) ?? [];
      list.push(e);
      epsByTitle.set(e.titleId, list);
    }

    return titles.map((t) => {
      const files = filesByTitle.get(t.id) ?? [];
      const eps = epsByTitle.get(t.id) ?? [];
      const haveKeys = coveredEpisodeKeys(files);
      const ignoredSeasons = new Set(t.ignoredSeasons ?? []);

      let totalEpisodes = 0;
      let haveEpisodes = 0;
      let upcomingCount = 0;

      if (t.kind === "series") {
        for (const ep of eps) {
          if (ep.season <= 0) continue;
          if (ep.ignored || ignoredSeasons.has(ep.season)) continue;
          if (!haveKeys.has(`${ep.season}x${ep.episode}`) && deletedEpisode(gone, t, ep)) continue;
          if (ep.airDate && ep.airDate > todayIso) {
            upcomingCount++;
            continue;
          }
          totalEpisodes++;
          if (haveKeys.has(`${ep.season}x${ep.episode}`)) haveEpisodes++;
        }
      }

      const missingCount = t.ignored ? 0 : Math.max(0, totalEpisodes - haveEpisodes);
      const long = longFiles(files, eps);
      const duplicates = duplicatesOf(t, files, broken, long);
      const wrongNameCount = files.filter((f) => Boolean(f.wrongTarget)).length;
      const added = t.addedAt?.getTime() ?? files.reduce((oldest, f) => Math.min(oldest, f.media?.mtime ?? oldest), Infinity);
      const rating = (t.imdbId && ratings.get(t.imdbId)) || undefined;

      return {
        id: t.id,
        provider: t.provider,
        externalId: t.externalId,
        kind: t.kind,
        title: t.title,
        year: t.year,
        poster: t.poster,
        genres: t.genres?.length ? t.genres : undefined,
        added: Number.isFinite(added) ? added : undefined,
        rating,
        imdbId: t.imdbId,
        tmdbId: t.tmdbId,
        tvdbId: t.tvdbId,
        rootFolder: t.rootFolder,
        ignored: t.ignored,
        fileCount: files.length,
        haveEpisodes,
        totalEpisodes,
        missingCount,
        upcomingCount,
        duplicateCount: duplicates.count,
        wrongNameCount,
        health: libraryHealth(t, files, duplicates.spare, keep, broken, long),
      };
    });
  }

  /** Series of films of which the library has at least one. */
  listFilmSeries(today = new Date()): FilmSeries[] {
    const { db } = this.deps;
    return filmSeries(listCollections(db), listLibraryTitles(db), todayIsoOf(today), deletedOnPurpose(db).films);
  }

  /** Detailed view for a single movie or series, with seasons and episodes grouped. */
  getTitleDetail(titleId: number, today = new Date()): LibraryTitleDetail | null {
    const { db } = this.deps;
    const title = getLibraryTitle(db, titleId);
    if (!title) return null;
    const files = withChecks(db, listLibraryFiles(db, titleId));
    const broken = new Set(files.filter(isBroken).map((f) => f.path));
    const episodes = listLibraryEpisodes(db, titleId);
    const todayIso = todayIsoOf(today);
    const ignoredSeasons = new Set(title.ignoredSeasons ?? []);
    const gone = deletedOnPurpose(db).seasons;

    const long = longFiles(files, episodes);
    const filesByEp = new Map<string, CheckedFile[]>();
    for (const f of files) {
      if (f.season === null || f.episode === null) continue;
      for (const key of episodesOf(f)) {
        const list = filesByEp.get(key) ?? [];
        list.push(f);
        filesByEp.set(key, list);
      }
    }

    const seasonMap = new Map<number, EpisodeDetail[]>();
    for (const ep of episodes) {
      if (ep.season <= 0) continue;
      const epFiles = filesByEp.get(`${ep.season}x${ep.episode}`) ?? [];
      const isIgnored = title.ignored || ignoredSeasons.has(ep.season) || ep.ignored || deletedEpisode(gone, title, ep);
      const isUpcoming = Boolean(ep.airDate && ep.airDate > todayIso);
      const status: EpisodeDetail["status"] = epFiles.length ? "have" : isIgnored ? "ignored" : isUpcoming ? "upcoming" : "missing";

      const list = seasonMap.get(ep.season) ?? [];
      list.push({
        season: ep.season,
        episode: ep.episode,
        absolute: ep.absolute,
        title: ep.title,
        airDate: ep.airDate,
        still: ep.still,
        ignored: ep.ignored,
        status,
        files: epFiles,
      });
      seasonMap.set(ep.season, list);
    }

    const seasons: SeasonDetail[] = [...seasonMap.entries()]
      .sort(([a], [b]) => a - b)
      .map(([season, eps]) => {
        const seasonIgnored = ignoredSeasons.has(season);
        const aired = eps.filter((e) => e.status !== "upcoming" && e.status !== "ignored");
        const haveCount = eps.filter((e) => e.status === "have").length;
        const missingCount = eps.filter((e) => e.status === "missing").length;
        return {
          season,
          ignored: seasonIgnored,
          haveCount,
          totalAiredCount: aired.length,
          missingCount,
          episodes: eps,
        };
      });

    return {
      title,
      files,
      seasons,
      duplicateCount: duplicatesOf(title, files, broken, long).count,
      wrongNameCount: files.filter((f) => Boolean(f.wrongTarget)).length,
      doubtful: doubtfulSeasons(files, episodes),
      long: [...long].map((f) => f.id),
      tooShort: Object.fromEntries(
        [...runningTimes(title, files, long)].filter(([f, expected]) => tooShort(f, expected)).map(([f, e]) => [f.id, e]),
      ),
    };
  }

  /** Upcoming episodes across all non-ignored series, sorted by air date. */
  listUpcoming(today = new Date(), limit = 100): UpcomingEpisodeRow[] {
    return listUpcomingEpisodes(this.deps.db, todayIsoOf(today), limit);
  }

  setTitleIgnored(titleId: number, ignored: boolean): void {
    setTitleIgnored(this.deps.db, titleId, ignored);
    this.deps.bus.emit({ type: "library.updated" });
  }

  setSeasonIgnored(titleId: number, season: number, ignored: boolean): void {
    setSeasonIgnored(this.deps.db, titleId, season, ignored);
    this.deps.bus.emit({ type: "library.updated" });
  }

  setEpisodeIgnored(titleId: number, season: number, episode: number, ignored: boolean): void {
    setEpisodeIgnored(this.deps.db, titleId, season, episode, ignored);
    this.deps.bus.emit({ type: "library.updated" });
  }
}
