import type { DownloadStep, ReplaceStep } from "@namarr/core/fileops";
import { WATCH_ACTIONS, type WatchAction } from "@namarr/core/fileops";
import { msg } from "@namarr/core/i18n";
import type { TagUndo } from "@namarr/core/tags";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  max,
  ne,
  notInArray,
  notLike,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { followOperation, followUndo } from "./checksums.ts";
import { jobTargetRoots, type LibraryFolder, migrateFolders } from "./folders.ts";
import { type NameFormat, newFormatId } from "./formats.ts";
import { episodesOfFile, seasonsOfFile } from "./library.ts";
import type { RuleSet } from "./rule-sets.ts";
import type * as schema from "./schema.ts";
import {
  type FileVersion,
  ITEM_STATES,
  inbox,
  type JobConfig,
  type JobKind,
  type JobStep,
  jobItems,
  jobs,
  libraryTitles,
  type MovieProvider,
  matchOverrides,
  operations,
  profiles,
  providerCache,
  type SeriesProvider,
  settings,
  watchFolders,
} from "./schema.ts";

export type AnyDb = BunSQLiteDatabase<typeof schema>;

export type WatchFolder = typeof watchFolders.$inferSelect;
export type NewWatchFolder = typeof watchFolders.$inferInsert;
export type Job = typeof jobs.$inferSelect;
export type JobItem = typeof jobItems.$inferSelect;
export type NewJobItem = typeof jobItems.$inferInsert;
export type Operation = typeof operations.$inferSelect;
export type NewOperation = typeof operations.$inferInsert;
export type MatchOverrideRow = typeof matchOverrides.$inferSelect;
export type ItemStateName = (typeof ITEM_STATES)[number];

// ---------- settings ----------

/** What the queue of conversions keeps (`conversions.ts`): no settings of the user. */
export const CONVERT_PAUSED = "convertPaused";
export const CONVERT_LEFTOVERS = "convertLeftovers";

export type Settings = {
  tmdbApiKey?: string;
  tvdbApiKey?: string;
  /** Subscriber PIN for a user-supported TheTVDB key. */
  tvdbPin?: string;
  /** Client registered at anidb.net, with its version. */
  anidbClient?: string;
  anidbClientVersion?: string;
  seriesProvider?: SeriesProvider;
  movieProvider?: MovieProvider;
  language: string;
  /** Every folder namarr may read and write; some of them are library folders for movies or series. */
  folders: LibraryFolder[];
  /** Own naming formats; the built-in ones come from the presets. */
  formats: NameFormat[];
  /** The format per kind used unless a job or watch folder picks another (ids; unset: Jellyfin). */
  defaultFormats: { movie?: string; series?: string; album?: string };
  /** Named rule stacks: loaded in the workbench, applied after the match by watch folders. */
  ruleSets: RuleSet[];
  notifications: NotificationTarget[];
  /** Address namarr is reached at from outside (e.g. https://namarr.example); notifications link to it. */
  publicUrl?: string;
  /** Chat programs may sign in to the MCP endpoint (OAuth); off unless turned on. */
  connectors?: boolean;
  libraryRefresh: { kind: "jellyfin" | "plex" | "emby"; url: string; token: string }[];
  /** Fetch missing subtitles from OpenSubtitles, with the user's own key and account. */
  subtitles: SubtitleSettings;
  /** "Can go": whose watched state counts, and whether all of them or one must have seen it. */
  watched?: { users: string[]; mode: "all" | "any"; known?: string[] };
  /** Set once profiles were taken over into formats and watch folders. */
  profilesMigrated?: boolean;
  /** The first steps on the start page were hidden. */
  firstStepsHidden?: boolean;
  /** Files replaced by a better one are deleted after this many days; unset: kept until the user deletes them. */
  backupDays?: number;
  /** Stored under "Sort out"; "Clean up" still reads the languages. */
  sortOut?: {
    minRating?: number;
    minVotes?: number;
    seenYears?: number;
    neverYears?: number;
    off?: string[];
    languages?: string[];
    criticBelow?: number;
    metaBelow?: number;
    goodRating?: number;
    apart?: number;
  };
  /** Critics' ratings, off unless turned on; and what namarr asked OMDb. */
  critics?: {
    enabled: boolean;
    /** The day (UTC) of `used`, and how many requests went to OMDb on it. */
    day?: string;
    used?: number;
    error?: string;
    /** OMDb turned the key down: nothing is asked until it changes or somebody says to try again. */
    rejected?: boolean;
    /** Films or series were left without an answer: worth looking again without the page being open. */
    titlesPending?: boolean;
    /** When OMDb last failed to answer. */
    failedAt?: number;
  };
  /** The user's own key for OMDb; only for critics' ratings. */
  omdbApiKey?: string;
  /** AcoustID, for music that neither tags nor names tell: the keys of an application and of the user, only together. */
  acoustidApiKey?: string;
  acoustidUserKey?: string;
  /** Fetch missing theme songs (ThemerrDB, YouTube) by itself; off unless turned on. */
  themeDownload?: boolean;
  /** IMDb's daily dataset, downloaded only when turned on. */
  imdb?: {
    enabled: boolean;
    checkedAt?: number;
    /** When the ratings held were last confirmed. */
    at?: number;
    modified?: string;
    etag?: string;
    error?: string;
  };
  /** IntroDB's open data about intros and credits, downloaded only when turned on. */
  introdb?: {
    enabled: boolean;
    checkedAt?: number;
    /** When the times held were last confirmed. */
    at?: number;
    /** Of the file they were read from. */
    sha256?: string;
    error?: string;
  };
  /** Audio and subtitle languages (`de`) that are never suggested for removal; unset or empty: nothing is suggested. */
  keepLanguages?: string[];
  /** Reading a part of the library every night to notice files that changed on their own; unset: off. */
  checksums?: ChecksumSettings;
  /** Automatic rescan interval for library folders in hours; 0 or unset = manual only. */
  libraryScanHours?: number;
  /** Optional Quasarr connection for searching and grabbing missing episodes/movies; unset = off. */
  quasarr?: QuasarrSettings;
};

/** `from` and `to` are the server's time (`HH:MM`); the same twice means the whole day. */
export type ChecksumSettings = {
  enabled: boolean;
  from: string;
  to: string;
  /** How long one round through the library may take. */
  days: number;
  /** Reading speed of the nights in MB/s; unset: as fast as the disk. */
  mbPerSec?: number;
};

/** The night that is on or was last, and what the service keeps across restarts. */
export type ChecksumRun = {
  /** When its window began (ms). */
  night: number;
  /** Bytes it may still begin files with; negative after a large file, then nights are left out. */
  owed: number;
  /** When the last file of it was read. */
  lastAt?: number;
  files: number;
  bytes: number;
  /** How many files the night found broken or shaky. */
  findings: number;
  /** Read errors in a row, by library folder. */
  errors?: Record<string, number>;
  /** Folders with so many of them that the night leaves them alone. */
  stopped?: string[];
  /** When the night tried to tell what it found. */
  toldAt?: number;
  /** Bytes per second the disk gave, measured. */
  rate?: number;
};

export type QuasarrSettings = {
  url: string;
  apiKey: string;
  /** Path mappings from Quasarr's downloader path to namarr's path (`[from, to]`). */
  pathMap?: [string, string][];
  /** What to do with a finished Quasarr entry after import: keep it, remove entry only (`delete_data=false`), or remove with files. */
  afterImport?: "keep" | "remove" | "delete";
};

/** `languages`: as OpenSubtitles writes them (`de`, `pt-br`), the most wanted first. */
export type SubtitleSettings = {
  /** Check the times of a downloaded subtitle and correct them when that is sure; off unless set. */
  adjust?: boolean;
  enabled: boolean;
  languages: string[];
  apiKey: string;
  user: string;
  password: string;
  /** Look videos up by their checksum when the name does not do; needs only the key. */
  identify?: boolean;
};

/** job: summary after a job ran; inbox: files that wait for approval; damage: what a night of the file check found. */
export const NOTIFICATION_EVENTS = ["job", "inbox", "damage"] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

export type NotificationTarget = {
  kind: "ntfy" | "gotify" | "telegram" | "discord" | "webhook";
  url: string;
  token?: string;
  /** Which events go to this target; unset: all of them. */
  events?: NotificationEvent[];
};

/** Whether `target` wants `event`; targets from before the event choice get everything. */
export const wantsEvent = (target: Pick<NotificationTarget, "events">, event: NotificationEvent) =>
  (target.events ?? NOTIFICATION_EVENTS).includes(event);

export const DEFAULT_SETTINGS: Settings = {
  language: "de-DE",
  seriesProvider: "tmdb",
  movieProvider: "tmdb",
  folders: [],
  formats: [],
  defaultFormats: {},
  ruleSets: [],
  notifications: [],
  libraryRefresh: [],
  subtitles: { enabled: false, languages: [], apiKey: "", user: "", password: "" },
};

export function getSettings(db: AnyDb): Settings {
  const rows = db.select().from(settings).all();
  const {
    roots,
    defaultTargetRoot,
    [PAUSE]: _,
    [TRACK_STEPS]: __,
    [CHECKSUM_RUN]: ___,
    [CONVERT_PAUSED]: ____,
    [CONVERT_LEFTOVERS]: _____,
    ...stored
  } = Object.fromEntries(rows.map((r) => [r.key, r.valueJson])) as Record<string, unknown>;
  const result = { ...DEFAULT_SETTINGS, ...stored } as Settings;
  if (!stored.folders) result.folders = migrateFolders(roots as string[] | undefined, defaultTargetRoot as string | undefined);
  return result;
}

export function setSettings(db: AnyDb, patch: Partial<Settings>): Settings {
  db.transaction((tx) => {
    // With a first TMDB key, TheTVDB titles without its rating are asked again (film-info.server.ts)
    if (patch.tmdbApiKey && !getSettings(tx).tmdbApiKey)
      tx.update(libraryTitles)
        .set({ infoAt: null })
        .where(and(eq(libraryTitles.provider, "tvdb"), isNull(libraryTitles.tmdbRating)))
        .run();
    // Folders replace the old keys; once they are saved, the old ones go.
    if (patch.folders)
      tx.delete(settings)
        .where(inArray(settings.key, ["roots", "defaultTargetRoot"]))
        .run();
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) {
        tx.delete(settings).where(eq(settings.key, key)).run();
        continue;
      }
      tx.insert(settings)
        .values({ key, valueJson: value })
        .onConflictDoUpdate({ target: settings.key, set: { valueJson: value } })
        .run();
    }
  });
  return getSettings(db);
}

// ---------- profiles (taken over into formats and watch folders) ----------

/**
 * Profiles are gone: their own templates become naming formats (named after the profile), and
 * watch folders that used a profile get its formats, series source, action and targets. Runs once.
 * Returns what could not be taken over (rule stacks), for the log.
 */
export function migrateProfiles(db: AnyDb): { skippedRules: string[] } {
  const skippedRules: string[] = [];
  if (getSettings(db).profilesMigrated) return { skippedRules };
  db.transaction((tx) => {
    const s = getSettings(tx as unknown as AnyDb);
    const formats = [...s.formats];
    const byProfile = new Map<number, { movie?: string; series?: string }>();
    for (const p of tx.select().from(profiles).all()) {
      if (p.rulesJson.length) skippedRules.push(p.name);
      const ids: { movie?: string; series?: string } = {};
      for (const [kind, key] of [
        ["movie", "movie"],
        ["series", "episode"],
      ] as const) {
        const template = p.template[key]?.trim();
        if (template) {
          const id = newFormatId();
          formats.push({ id, name: p.name, kind, template });
          ids[kind] = id;
        } else if (p.preset && p.preset !== "jellyfin") ids[kind] = p.preset;
      }
      byProfile.set(p.id, ids);
      for (const w of tx.select().from(watchFolders).where(eq(watchFolders.profileId, p.id)).all()) {
        tx.update(watchFolders)
          .set({
            options: {
              ...w.options,
              formats: ids,
              provider: p.provider ?? undefined,
              // Links are gone: copying leaves the download in place, like a link did.
              action: (WATCH_ACTIONS as readonly string[]).includes(p.action) ? (p.action as WatchAction) : "copy",
              conflictPolicy: p.conflictPolicy,
            },
            targets: { ...p.targets, ...w.targets },
            profileId: null,
          })
          .where(eq(watchFolders.id, w.id))
          .run();
      }
    }
    tx.insert(settings)
      .values({ key: "formats", valueJson: formats })
      .onConflictDoUpdate({ target: settings.key, set: { valueJson: formats } })
      .run();
    tx.insert(settings).values({ key: "profilesMigrated", valueJson: true }).onConflictDoNothing().run();
  });
  return { skippedRules };
}

// ---------- watch folders ----------

export const listWatchFolders = (db: AnyDb) => db.select().from(watchFolders).orderBy(asc(watchFolders.name)).all();
export const getWatchFolder = (db: AnyDb, id: number) => db.select().from(watchFolders).where(eq(watchFolders.id, id)).get();
export const createWatchFolder = (db: AnyDb, values: NewWatchFolder) => db.insert(watchFolders).values(values).returning().get();
export const updateWatchFolder = (db: AnyDb, id: number, values: Partial<NewWatchFolder>) =>
  db.update(watchFolders).set(values).where(eq(watchFolders.id, id)).returning().get();
/** What its jobs still have waiting stays in the inbox, but runs only when approved. */
export function deleteWatchFolder(db: AnyDb, id: number) {
  return db.transaction((tx) => {
    tx.update(jobs)
      .set({ config: sql`json_set(${jobs.config}, '$.alwaysReview', json('true'))` })
      .where(eq(jobs.watchFolderId, id))
      .run();
    return tx.delete(watchFolders).where(eq(watchFolders.id, id)).run();
  });
}

// ---------- jobs ----------

export function createJob(
  db: AnyDb,
  values: { kind?: JobKind; profileId?: number | null; watchFolderId?: number | null; sourcePaths: string[]; config: JobConfig },
): Job {
  return db.insert(jobs).values(values).returning().get();
}

export const getJob = (db: AnyDb, id: number) => db.select().from(jobs).where(eq(jobs.id, id)).get();

export function listJobs(db: AnyDb, limit = 20): Job[] {
  return db.select().from(jobs).orderBy(desc(jobs.id)).limit(limit).all();
}

export function updateJob(db: AnyDb, id: number, values: Partial<typeof jobs.$inferInsert>): Job | undefined {
  return db.update(jobs).set(values).where(eq(jobs.id, id)).returning().get();
}

/**
 * The operation that is being done right now. There is only one at a time, so it needs no place in its job,
 * whose config can be large.
 */
export function setStep(db: AnyDb, step: JobStep | undefined): void {
  if (!step) {
    db.delete(settings).where(eq(settings.key, STEP)).run();
    return;
  }
  // On the disk before the file changes, or a power cut could lose just this note
  db.run(sql`PRAGMA synchronous = FULL`);
  try {
    db.insert(settings)
      .values({ key: STEP, valueJson: step })
      .onConflictDoUpdate({ target: settings.key, set: { valueJson: step } })
      .run();
  } finally {
    db.run(sql`PRAGMA synchronous = NORMAL`);
  }
}
const STEP = "step";

export type InterruptedJob = { id: number; status: NonNullable<JobConfig["interrupted"]> };

/**
 * Jobs a crash or restart left mid-flight are marked failed; their items stay untouched. What each was doing
 * is kept in the job until `JobService.resume` has dealt with it, over further restarts, too. Returns those.
 */
export function failInterruptedJobs(db: AnyDb): InterruptedJob[] {
  return db.transaction((tx) => {
    const step = tx.select().from(settings).where(eq(settings.key, STEP)).get()?.valueJson as JobStep | undefined;
    const busy = tx
      .select()
      .from(jobs)
      .where(inArray(jobs.status, ["pending", "scanning", "matching", "previewing", "executing"]))
      .all();
    for (const { id, kind, status, config } of busy) {
      const next: JobConfig = { ...config };
      // A preview in the workbench has nothing to tidy up and does not go on
      if (kind !== "manual" || status === "executing") next.interrupted ??= status as InterruptedJob["status"];
      if (step?.jobId === id) next.step = step;
      if (status === "executing") next.running ??= runBefore(tx, id);
      tx.update(jobs)
        .set({ status: "failed", error: msg("jobs_error_serverStopped"), finishedAt: new Date(), config: next })
        .where(eq(jobs.id, id))
        .run();
    }
    setStep(tx, undefined);
    return tx
      .select({ id: jobs.id, status: sql<InterruptedJob["status"]>`json_extract(${jobs.config}, '$.interrupted')` })
      .from(jobs)
      .where(sql`json_extract(${jobs.config}, '$.interrupted') is not null`)
      .orderBy(asc(jobs.id))
      .all();
  });
}

/** Which files a run had, interrupted under a version that did not store them. Decided before anyone approves more. */
function runBefore(db: AnyDb, jobId: number): number[] {
  const ready = db
    .select({ id: jobItems.id, approved: jobItems.approved, waits: inbox.jobItemId })
    .from(jobItems)
    .leftJoin(inbox, eq(inbox.jobItemId, jobItems.id))
    .where(and(eq(jobItems.jobId, jobId), eq(jobItems.state, "ready")))
    .all();
  // Approved files in the inbox were a run of their own
  const approved = ready.filter((i) => i.approved && i.waits !== null);
  return (approved.length ? approved : ready.filter((i) => i.waits === null)).map((i) => i.id);
}

/** A backup that is in the history; any other `.namarr-bak-…` comes from a crash. */
export const isRecordedBackup = (db: AnyDb, file: string): boolean =>
  Boolean(db.select({ id: operations.id }).from(operations).where(eq(operations.backupPath, file)).limit(1).get());

/** What was done for an item and is still in place: its file and the companions. */
export const operationsOfItem = (db: AnyDb, itemId: number): Operation[] =>
  db
    .select()
    .from(operations)
    .where(and(eq(operations.jobItemId, itemId), isNull(operations.undoneAt)))
    .all();

// ---------- info files (part of the history) ----------

const NFO_ACTIONS = ["nfo", "nfo-renew"];

/** Info files that are noted and not yet known to be on the disk. */
export const openNfoOperations = (db: AnyDb): Operation[] =>
  db
    .select()
    .from(operations)
    .where(and(eq(operations.undoneAt, OPEN), inArray(operations.action, NFO_ACTIONS)))
    .all();

/** Whether namarr wrote any info file at all: else there is none of its own to look after. */
export const hasNfoWrites = (db: AnyDb): boolean =>
  Boolean(db.select({ id: operations.id }).from(operations).where(inArray(operations.action, NFO_ACTIONS)).limit(1).get());

/** Whether namarr ever wrote an info file with this content, wherever it lies now and taken back or not. */
export const wroteNfo = (db: AnyDb, digest: string): boolean =>
  Boolean(
    db
      .select({ id: operations.id })
      .from(operations)
      .where(and(inArray(operations.action, NFO_ACTIONS), eq(operations.digest, digest)))
      .limit(1)
      .get(),
  );

/** Whether namarr ever wrote an info file to this path. */
export const wroteNfoAt = (db: AnyDb, file: string): boolean =>
  Boolean(
    db
      .select({ id: operations.id })
      .from(operations)
      .where(and(eq(operations.toPath, file), inArray(operations.action, NFO_ACTIONS)))
      .limit(1)
      .get(),
  );

/** The history's live writings of info files at this path, the latest first. */
export const nfoWritingsAt = (db: AnyDb, file: string): Operation[] =>
  db
    .select()
    .from(operations)
    .where(and(eq(operations.toPath, file), inArray(operations.action, NFO_ACTIONS), isNull(operations.undoneAt)))
    .orderBy(desc(operations.id))
    .all();

// ---------- job items ----------

export function insertItems(db: AnyDb, items: NewJobItem[]): JobItem[] {
  if (!items.length) return [];
  return db.transaction((tx) => {
    const out: JobItem[] = [];
    // SQLite caps bound variables; insert in chunks.
    for (let i = 0; i < items.length; i += 200) {
      out.push(
        ...tx
          .insert(jobItems)
          .values(items.slice(i, i + 200))
          .returning()
          .all(),
      );
    }
    return out;
  });
}

export const deleteItems = (db: AnyDb, jobId: number) => db.delete(jobItems).where(eq(jobItems.jobId, jobId)).run();

export const getItem = (db: AnyDb, id: number) => db.select().from(jobItems).where(eq(jobItems.id, id)).get();

export type ItemFilter = { states?: ItemStateName[]; search?: string };

/** Cursor paging by id: stable while the job keeps changing. */
export function listItems(
  db: AnyDb,
  jobId: number,
  options: { filter?: ItemFilter; cursor?: number; limit?: number } = {},
): { items: JobItem[]; nextCursor?: number } {
  const limit = Math.min(options.limit ?? 500, 5000);
  const where: SQL[] = [eq(jobItems.jobId, jobId)];
  if (options.cursor) where.push(gt(jobItems.id, options.cursor));
  if (options.filter?.states?.length) where.push(inArray(jobItems.state, options.filter.states));
  if (options.filter?.search) {
    const q = `%${options.filter.search.replace(/[%_]/g, "\\$&")}%`;
    where.push(or(sql`${jobItems.sourcePath} LIKE ${q} ESCAPE '\\'`, sql`${jobItems.targetPath} LIKE ${q} ESCAPE '\\'`)!);
  }
  const rows = db
    .select()
    .from(jobItems)
    .where(and(...where))
    .orderBy(asc(jobItems.id))
    .limit(limit + 1)
    .all();
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items.at(-1)!.id : undefined };
}

export function allItems(db: AnyDb, jobId: number): JobItem[] {
  return db.select().from(jobItems).where(eq(jobItems.jobId, jobId)).orderBy(asc(jobItems.id)).all();
}

/**
 * Source paths below `dir` that some job already took (renamed, skipped or still pending). A preview in the
 * workbench takes nothing: there, only what was excluded counts, and all files of a job that was run, also
 * those a crash, a cancel or the user's choice left where they are.
 */
export const knownSourcePaths = (db: AnyDb, dir: string): Set<string> => new Set(knownFiles(db, dir).map((f) => f.path));

/** Which files of a job count as taken by it. A library check only looks: what it saw is still new to a watch folder. */
const takenItem = () =>
  or(
    eq(jobItems.state, "done"),
    and(
      sql`json_extract(${jobs.config}, '$.check') is null`,
      or(
        ne(jobs.kind, "manual"),
        eq(jobItems.excluded, true),
        inArray(jobItems.state, ["undone", "failed"]),
        and(
          inArray(jobs.status, ["executing", "done", "failed", "cancelled", "undone"]),
          // Stopped before there was a preview: not a run
          notInArray(jobItems.state, ["parsed", "matched"]),
        ),
      ),
    ),
  );

/** The same with the sizes the files had, and when their jobs began. */
export function knownFiles(db: AnyDb, dir: string): { path: string; size: number; since: Date }[] {
  // A range instead of LIKE 'dir/%', so the index on source_path is used: "0" follows "/".
  const base = dir.replace(/\/+$/, "");
  return db
    .select({ path: jobItems.sourcePath, size: jobItems.size, since: jobs.createdAt })
    .from(jobItems)
    .innerJoin(jobs, eq(jobItems.jobId, jobs.id))
    .where(and(gte(jobItems.sourcePath, `${base}/`), lt(jobItems.sourcePath, `${base}0`), takenItem()))
    .all();
}

/**
 * Whether a job has dealt with this archive, or failed at it, as it is now (`signature`). Repaired, completed or
 * replaced, it is new.
 */
export function archiveSeen(db: AnyDb, archive: string, signature: string): boolean {
  const inside = and(gte(jobItems.sourcePath, `${archive}!//`), lt(jobItems.sourcePath, `${archive}!/0`), takenItem());
  const failedAt = and(eq(jobItems.sourcePath, archive), isNull(jobItems.parsedJson), ne(jobs.kind, "manual"));
  return db
    .selectDistinct({ config: jobs.config })
    .from(jobItems)
    .innerJoin(jobs, eq(jobItems.jobId, jobs.id))
    .where(or(inside, failedAt))
    .all()
    .some((j) => j.config.archives?.[archive] === signature);
}

/** An archive is looked at anew: what earlier jobs of watch folders and the hook said about it is over. */
export function dropArchiveNotes(db: AnyDb, archive: string): number[] {
  const old = db
    .select({ id: jobItems.id })
    .from(jobItems)
    .innerJoin(inbox, eq(inbox.jobItemId, jobItems.id))
    .where(and(eq(jobItems.sourcePath, archive), isNull(jobItems.parsedJson)))
    .all()
    .map((i) => i.id);
  for (const id of old) {
    updateItem(db, id, { state: "skipped" });
    removeFromInbox(db, id);
  }
  return old;
}

/** Sources of jobs that have not listed their files yet: whether they take a file shows only afterwards. */
export const unlistedSources = (db: AnyDb): Set<string> =>
  new Set(
    db
      .select({ paths: jobs.sourcePaths })
      .from(jobs)
      .where(inArray(jobs.status, ["pending", "scanning"]))
      .all()
      .flatMap((j) => j.paths),
  );

/** What jobs the server stopped at again and again were to take, and since when: what comes later is new. */
export const abandonedSources = (db: AnyDb): Map<string, number> =>
  new Map(
    db
      .select({ paths: jobs.sourcePaths, config: jobs.config, finishedAt: jobs.finishedAt })
      .from(jobs)
      .where(sql`json_extract(${jobs.config}, '$.abandoned') = 1`)
      .orderBy(asc(jobs.id))
      .all()
      .flatMap((j) => (j.config.files ?? j.paths).map((p): [string, number] => [p, j.finishedAt?.getTime() ?? 0])),
  );

/** Files that a job is working on without a click, or that the user runs in the workbench right now. */
export function isBeingHandled(db: AnyDb, file: string): boolean {
  const busy = db
    .select({ id: jobs.id, kind: jobs.kind, status: jobs.status, paths: jobs.sourcePaths })
    .from(jobs)
    .where(inArray(jobs.status, ["pending", "scanning", "matching", "previewing", "executing"]))
    .all()
    .filter((j) => j.kind !== "manual" || j.status === "executing");
  if (busy.some((j) => (j.status === "pending" || j.status === "scanning") && j.paths.some((p) => file === p || file.startsWith(`${p}/`))))
    return true;
  const ids = busy.map((j) => j.id);
  return (
    ids.length > 0 &&
    Boolean(
      db
        .select({ id: jobItems.id })
        .from(jobItems)
        .where(and(eq(jobItems.sourcePath, file), inArray(jobItems.jobId, ids), notInArray(jobItems.state, ["done", "failed", "skipped"])))
        .limit(1)
        .get(),
    )
  );
}

/** Whether the file was renamed or put into the inbox since then. */
export const handledSince = (db: AnyDb, file: string, since: number): boolean =>
  Boolean(
    db
      .select({ id: operations.id })
      .from(operations)
      .where(and(eq(operations.fromPath, file), isNull(operations.undoneAt), gte(operations.executedAt, new Date(since))))
      .limit(1)
      .get() ??
      db
        .select({ id: inbox.jobItemId })
        .from(inbox)
        .innerJoin(jobItems, eq(inbox.jobItemId, jobItems.id))
        // The inbox knows only whole seconds
        .where(and(eq(jobItems.sourcePath, file), gte(inbox.createdAt, new Date(Math.floor(since / 1000) * 1000))))
        .limit(1)
        .get(),
  );

/** Whether a later watch or hook job has this file. */
export const inNewerJob = (db: AnyDb, item: Pick<JobItem, "jobId" | "sourcePath">): boolean =>
  Boolean(
    db
      .select({ id: jobItems.id })
      .from(jobItems)
      .innerJoin(jobs, eq(jobItems.jobId, jobs.id))
      .where(and(eq(jobItems.sourcePath, item.sourcePath), gt(jobs.id, item.jobId), ne(jobs.kind, "manual")))
      .limit(1)
      .get(),
  );

/** The latest check of a whole library folder; that of one title does not count. */
export const lastCheck = (db: AnyDb, dir: string): Job | undefined =>
  db
    .select()
    .from(jobs)
    .where(and(sql`json_extract(${jobs.config}, '$.check') = ${dir}`, sql`json_extract(${jobs.config}, '$.titleCheck') is null`))
    .orderBy(desc(jobs.id))
    .limit(1)
    .get();

/** Statuses of a check whose folder was read to the end; `executing` and later: renamed from in the workbench. */
const READ = ["ready", "executing", "done", "undone"] as const;

/** The latest check of a folder that read it to the end: what the library's time and counts are from. */
export const lastDoneCheck = (db: AnyDb, dir: string): Job | undefined =>
  db
    .select()
    .from(jobs)
    .where(
      and(
        sql`json_extract(${jobs.config}, '$.check') = ${dir}`,
        sql`json_extract(${jobs.config}, '$.titleCheck') is null`,
        inArray(jobs.status, [...READ]),
      ),
    )
    .orderBy(desc(jobs.id))
    .limit(1)
    .get();

/**
 * Deletes jobs nobody needs any more: library checks but the latest of each folder (and the latest that succeeded), and previews of the workbench
 * that were left undecided (`previewsBefore`). A job that touched a file, or whose files a watch folder or the
 * inbox still knows about, stays.
 */
export function pruneJobs(db: AnyDb, previewsBefore: Date): number {
  const check = sql`json_extract(${jobs.config}, '$.check')`;
  const latest = db
    .select({ id: max(jobs.id) })
    .from(jobs)
    .where(sql`${check} is not null`)
    // A check of one title does not replace the one of its folder
    .groupBy(check, sql`json_extract(${jobs.config}, '$.titleCheck')`)
    .all();
  latest.push(
    ...db
      .select({ id: max(jobs.id) })
      .from(jobs)
      .where(and(sql`${check} is not null`, inArray(jobs.status, [...READ])))
      .groupBy(check, sql`json_extract(${jobs.config}, '$.titleCheck')`)
      .all(),
  );
  const used = db
    .select({ id: jobItems.jobId })
    .from(jobItems)
    .where(or(inArray(jobItems.state, ["done", "undone", "failed"]), eq(jobItems.excluded, true)));
  const waiting = db.select({ id: jobItems.jobId }).from(inbox).innerJoin(jobItems, eq(inbox.jobItemId, jobItems.id));
  const recorded = db.select({ id: operations.jobId }).from(operations).where(isNotNull(operations.jobId));
  const old = db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.kind, "manual"),
        or(
          and(
            sql`${check} is not null`,
            inArray(jobs.status, ["ready", "done", "failed", "cancelled"]),
            notInArray(jobs.id, latest.map((l) => l.id!)), // biome-ignore format: one condition
          ),
          and(sql`${check} is null`, eq(jobs.status, "ready"), lt(jobs.createdAt, previewsBefore)),
        ),
        notInArray(jobs.id, used),
        notInArray(jobs.id, waiting),
        notInArray(jobs.id, recorded),
      ),
    )
    .all();
  for (const { id } of old) db.delete(jobs).where(eq(jobs.id, id)).run();
  return old.length;
}

/** Whether a job other than a library check ever ran. */
export const hasJobs = (db: AnyDb): boolean =>
  Boolean(db.select({ id: jobs.id }).from(jobs).where(sql`json_extract(${jobs.config}, '$.check') is null`).limit(1).get());

/** Operations that still hold a replaced file, newest first. */
export const operationsWithBackup = (db: AnyDb): Operation[] =>
  db
    .select()
    .from(operations)
    .where(and(isNotNull(operations.backupPath), isNull(operations.undoneAt)))
    .orderBy(desc(operations.id))
    .all();

/**
 * Files moved aside by hand (a duplicate, a subtitle): a `move` to the file's own name plus `.namarr-bak-<time>`.
 * They hold no `backupPath`: undo moves them back, and nothing replaced them.
 */
export const operationsSetAside = (db: AnyDb): Operation[] =>
  db
    .select()
    .from(operations)
    .where(
      and(
        eq(operations.action, "move"),
        isNull(operations.backupPath),
        isNull(operations.undoneAt),
        sql`instr(${operations.toPath}, ${operations.fromPath} || '.namarr-bak-') = 1`,
      ),
    )
    .orderBy(desc(operations.id))
    .all();

/** The links namarr made to `source` (the action "symlink") that are not taken back. */
export const symlinksTo = (db: AnyDb, source: string): Operation[] =>
  db
    .select()
    .from(operations)
    .where(and(eq(operations.action, "symlink"), eq(operations.fromPath, source), isNull(operations.undoneAt)))
    .all();

/** Where the file at `file` went since: later renames that are still in place, and the last of them. */
export function movedOn(db: AnyDb, file: string, afterId: number): { path: string; last?: Operation } {
  let last: Operation | undefined;
  for (let at = file, id = afterId; ; ) {
    const next = db
      .select()
      .from(operations)
      .where(
        and(
          eq(operations.fromPath, at),
          gt(operations.id, id),
          isNull(operations.undoneAt),
          // A conversion that changed the container renamed the file too
          or(
            inArray(operations.action, ["move", "rename"]),
            and(eq(operations.action, "convert"), ne(operations.fromPath, operations.toPath)),
          ),
        ),
      )
      .orderBy(operations.id)
      .limit(1)
      .get();
    if (!next) return { path: at, last };
    // A conversion changes the name and not the title: whose file it is says the last real rename
    if (next.action !== "convert") last = next;
    [at, id] = [next.toPath, next.id];
  }
}

/** The deletions ("Can go", not brought back) of a file of this name after that operation. */
export const deletionsOf = (db: AnyDb, file: string, afterId: number): Operation[] =>
  db
    .select()
    .from(operations)
    .where(
      and(
        eq(operations.action, "delete"),
        eq(operations.fromPath, file),
        gt(operations.id, afterId),
        isNull(operations.undoneAt),
        // One that is only noted has not happened yet
        gt(operations.executedAt, OPEN),
      ),
    )
    .all();

/** The later operation that set aside what lay there to put another file in its place. */
export const replacedBy = (db: AnyDb, file: string, afterId: number): Operation | undefined =>
  db
    .select()
    .from(operations)
    .where(and(eq(operations.toPath, file), gt(operations.id, afterId), isNull(operations.undoneAt), isNotNull(operations.backupPath)))
    .orderBy(operations.id)
    .limit(1)
    .get();

/**
 * What was deleted on purpose ("Can go"), so nobody reports it as missing: films by TMDB id, seasons per title
 * (`provider:externalId`). It ends with an undo, and for good once a file of it is in the library again.
 */
export function deletedOnPurpose(db: AnyDb): { films: Set<string>; seasons: Map<string, Map<number, Deleted>> } {
  const films = new Set<string>();
  const seasons = new Map<string, Map<number, Deleted>>();
  const rows = db
    .select({ restore: operations.restore, at: operations.executedAt })
    .from(operations)
    .where(and(eq(operations.action, "delete"), isNull(operations.undoneAt)))
    .all();
  for (const { restore, at } of rows) {
    if (!restore || restore.wanted) continue;
    const { title, file } = restore;
    if (title.kind === "movie") {
      const id = title.provider === "tmdb" ? title.externalId : title.tmdbId;
      if (id) films.add(id);
      continue;
    }
    const key = `${title.provider}:${title.externalId}`;
    const of = seasons.get(key) ?? new Map<number, Deleted>();
    seasons.set(key, of);
    const day = at.toISOString().slice(0, 10);
    for (const n of seasonsOfFile(file)) {
      const season = of.get(n) ?? { until: day, episodes: new Set<string>() };
      of.set(n, season);
      if (day > season.until) season.until = day;
      for (const e of episodesOfFile(file)) season.episodes.add(e);
    }
  }
  return { films, seasons };
}

/** A season that was deleted: what had aired by then, and the episodes that were there. */
export type Deleted = { until: string; episodes: Set<string> };

export function forgetBackup(db: AnyDb, operationId: number) {
  db.update(operations).set({ backupPath: null, along: null }).where(eq(operations.id, operationId)).run();
}

/** Whether a later operation put another file there. */
export const isReplaced = (db: AnyDb, file: string, afterId: number): boolean =>
  Boolean(
    db
      .select({ id: operations.id })
      .from(operations)
      .where(and(eq(operations.toPath, file), gt(operations.id, afterId), isNull(operations.undoneAt)))
      .limit(1)
      .get(),
  );

/** Whether a later operation put a file aside with the video it was made for. */
export const isSetAside = (db: AnyDb, file: string, afterId: number): boolean =>
  db.all(sql`
    select 1 from ${operations} o, json_each(o.along_json) a
    where o.along_json is not null and o.undone_at is null and o.id > ${afterId}
      and substr(a.value, 1, ${file.length + 12}) = ${`${file}.namarr-bak-`} limit 1`).length > 0;

/** Whether these are one file in one state. */
export const isSameState = (a: FileVersion, b: FileVersion): boolean =>
  a.size === b.size &&
  a.inode === b.inode &&
  (a.mtime === null || b.mtime === null || a.mtime === b.mtime) &&
  (!a.digest || !b.digest || a.digest === b.digest);

/** Whether this change of times was made on the file that operation left behind. */
const madeOn = (retime: Operation, of: FileVersion) => Boolean(retime.shift?.before && isSameState(retime.shift.before, of));

/** The download that brought a file, also when it moved along with its video since. */
export function downloadOf(db: AnyDb, file: string): Operation | undefined {
  let op = broughtBy(db, file);
  // With its times changed it is still that download, with another content since
  let digest: string | null = null;
  while (op?.action === "move" || op?.action === "rename" || op?.action === "retime") {
    const older = broughtBy(db, op.fromPath, op.id);
    if (op.action === "retime") {
      digest ??= op.digest;
      // Of another file of that name: put there by hand
      if (older && !madeOn(op, older)) return undefined;
    }
    op = older;
  }
  return op?.action === "download" ? { ...op, digest: digest ?? op.digest } : undefined;
}

/** What any job did that left a file under this name, as far as it is not undone. */
export const operationsTo = (db: AnyDb, file: string): Operation[] =>
  db
    .select()
    .from(operations)
    .where(and(eq(operations.toPath, file), isNull(operations.undoneAt)))
    .all();

/** New tags written onto the file this operation left behind, still in place, the last first. */
export const tagsSince = (db: AnyDb, op: Operation): Operation[] =>
  db
    .select()
    .from(operations)
    .where(and(eq(operations.toPath, op.toPath), eq(operations.action, "tags"), gt(operations.id, op.id), isNull(operations.undoneAt)))
    .orderBy(desc(operations.id))
    .all();

/** Later changes of the times of this file that are still in place, the last first. */
export const retimesOf = (db: AnyDb, file: string, afterId: number): Operation[] =>
  db
    .select()
    .from(operations)
    .where(and(eq(operations.toPath, file), eq(operations.action, "retime"), gt(operations.id, afterId), isNull(operations.undoneAt)))
    .orderBy(desc(operations.id))
    .all();

/**
 * The changes of times made one on the other to the file this operation left behind, the first first. Those of another
 * file that had the name later are not among them.
 */
export function retimesSince(db: AnyDb, op: Operation): Operation[] {
  let now: FileVersion = op;
  return retimesOf(db, op.toPath, op.id)
    .reverse()
    .filter((r) => {
      if (!madeOn(r, now)) return false;
      now = r;
      return true;
    });
}

/** Downloads in the history that were not undone. */
export const listDownloads = (db: AnyDb): Operation[] =>
  db
    .select()
    .from(operations)
    .where(and(eq(operations.action, "download"), isNull(operations.undoneAt)))
    .all();

/** Inbox entries for files below `dir` (a watch folder), counted in the database. */
export function inboxCountUnder(db: AnyDb, dir: string): number {
  const base = dir.replace(/\/+$/, "");
  return (
    db
      .select({ n: count() })
      .from(inbox)
      .innerJoin(jobItems, eq(inbox.jobItemId, jobItems.id))
      .where(and(gte(jobItems.sourcePath, `${base}/`), lt(jobItems.sourcePath, `${base}0`)))
      .get()?.n ?? 0
  );
}

/** The item whose file now lives at `targetPath`: its parsed name still knows source and quality. */
export function findDoneItemByTarget(db: AnyDb, targetPath: string): JobItem | undefined {
  const items = db
    .select()
    .from(jobItems)
    .where(and(eq(jobItems.targetPath, targetPath), eq(jobItems.state, "done")))
    .orderBy(desc(jobItems.id))
    .all();
  if (items.length < 2) return items[0];
  // The last one put there need not be from the newest job.
  const last = findItemByOperation(db, targetPath);
  return items.find((i) => i.id === last?.id) ?? items[0];
}

/**
 * For every file namarr put somewhere: what the name it had before said its source is, and that name. The latest run
 * wins. One query for the whole library, where `findDoneItemByTarget` asks for one file.
 */
export function listNamesBefore(db: AnyDb): Map<string, { from: string; source: string | null }> {
  const rows = db
    .select({
      to: jobItems.targetPath,
      from: jobItems.sourcePath,
      source: sql<string | null>`json_extract(${jobItems.parsedJson}, '$.release.source')`,
    })
    .from(jobItems)
    .where(and(eq(jobItems.state, "done"), isNotNull(jobItems.targetPath)))
    .orderBy(jobItems.id)
    .all();
  return new Map(rows.map((r) => [r.to!, { from: r.from, source: r.source }]));
}

/** The file whose run put this one there, also as its companion (a subtitle). */
export function findItemByOperation(db: AnyDb, toPath: string): JobItem | undefined {
  return db
    .select({ item: jobItems })
    .from(operations)
    .innerJoin(jobItems, eq(operations.jobItemId, jobItems.id))
    .where(and(eq(operations.toPath, toPath), isNull(operations.undoneAt)))
    .orderBy(desc(operations.id))
    .get()?.item;
}

export function updateItem(db: AnyDb, id: number, values: Partial<NewJobItem>): JobItem | undefined {
  return db.update(jobItems).set(values).where(eq(jobItems.id, id)).returning().get();
}

/** What a preview computes for an item. */
export type ItemPreview = Pick<JobItem, "targetPath" | "state" | "confidence" | "reasons" | "conflict" | "companions">;

/** Writes many previews at once; `updateItem` one by one takes seconds for thousands of files. */
export function updatePreviews(db: AnyDb, previews: { id: number; values: ItemPreview }[]): void {
  const value = sql.placeholder;
  const update = db
    .update(jobItems)
    .set({
      targetPath: sql`${value("targetPath")}`,
      state: sql`${value("state")}`,
      confidence: sql`${value("confidence")}`,
      reasons: sql`${value("reasons")}`,
      conflict: sql`${value("conflict")}`,
      companions: sql`${value("companions")}`,
    })
    .where(eq(jobItems.id, value("id")))
    .prepare();
  for (const { id, values } of previews)
    update.run({ ...values, id, reasons: JSON.stringify(values.reasons), companions: JSON.stringify(values.companions) });
}

/** Files of a job in a state; `done`, renamed, is final. */
export const itemsIn = (db: AnyDb, jobId: number, state: ItemStateName): Set<number> =>
  new Set(
    db
      .select({ id: jobItems.id })
      .from(jobItems)
      .where(and(eq(jobItems.jobId, jobId), eq(jobItems.state, state)))
      .all()
      .map((i) => i.id),
  );

export function countItemsByState(db: AnyDb, jobId: number): Record<ItemStateName, number> {
  const rows = db
    .select({ state: jobItems.state, n: count() })
    .from(jobItems)
    .where(eq(jobItems.jobId, jobId))
    .groupBy(jobItems.state)
    .all();
  const out = Object.fromEntries(ITEM_STATES.map((s) => [s, 0])) as Record<ItemStateName, number>;
  for (const r of rows) out[r.state] = r.n;
  return out;
}

// ---------- operations (history) ----------

export function insertOperation(db: AnyDb, values: NewOperation) {
  const row = db.insert(operations).values(values).returning().get();
  // One that is only noted has not happened yet (`setOperation`)
  if (row.undoneAt?.getTime() !== OPEN.getTime()) followOperation(db, row);
  return row;
}

export function listOperations(
  db: AnyDb,
  options: { jobId?: number; search?: string; before?: number; limit?: number; includeUndone?: boolean; until?: Date } = {},
): Operation[] {
  const where: SQL[] = [];
  if (options.jobId) where.push(eq(operations.jobId, options.jobId));
  if (options.before) where.push(lt(operations.id, options.before));
  if (!options.includeUndone) where.push(isNull(operations.undoneAt));
  else where.push(or(isNull(operations.undoneAt), ne(operations.undoneAt, OPEN))!);
  if (options.until) where.push(gte(operations.executedAt, options.until));
  if (options.search) {
    const q = `%${options.search}%`;
    where.push(or(like(operations.fromPath, q), like(operations.toPath, q))!);
  }
  return db
    .select()
    .from(operations)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(operations.id))
    .limit(options.limit ?? 100)
    .all();
}

export function markUndone(db: AnyDb, ids: number[]): void {
  if (!ids.length) return;
  // Newest first, as it is taken back: a file that moved twice goes the whole way
  const rows = db.select().from(operations).where(inArray(operations.id, ids)).orderBy(desc(operations.id)).all();
  db.update(operations).set({ undoneAt: new Date() }).where(inArray(operations.id, ids)).run();
  for (const row of rows) {
    const undoneBefore = row.undoneAt && row.undoneAt.getTime() !== OPEN.getTime();
    // Noted and never run: there is nothing to take back
    if (!undoneBefore && row.executedAt.getTime() !== OPEN.getTime()) followUndo(db, row);
  }
}

// ---------- moves noted before they happen ----------

/**
 * `undoneAt` of a move that is noted and not yet known to have happened, or one that is being undone: neither done nor
 * undone, so no query takes it for either. A move that was never done yet has it as `executedAt` too. What the disk says
 * closes it.
 */
export const OPEN = new Date(0);

export const openOperations = (db: AnyDb, jobId: number): Operation[] =>
  db
    .select()
    .from(operations)
    .where(and(eq(operations.jobId, jobId), eq(operations.undoneAt, OPEN)))
    .orderBy(desc(operations.id))
    .all();

export function setOperation(db: AnyDb, id: number, values: Partial<NewOperation>): void {
  db.update(operations).set(values).where(eq(operations.id, id)).run();
  // A noted move that turned out to have happened; `executedAt` is only set then, not for a refused undo
  if (values.undoneAt !== null || !values.executedAt) return;
  const row = db.select().from(operations).where(eq(operations.id, id)).get();
  if (row) followOperation(db, row);
}

export const dropOperation = (db: AnyDb, id: number): void => void db.delete(operations).where(eq(operations.id, id)).run();

/** What namarr did with files and has not taken back, oldest first: where each one came from and when. */
export const fileArrivals = (db: AnyDb): Pick<Operation, "fromPath" | "toPath" | "executedAt">[] =>
  db
    .select({ fromPath: operations.fromPath, toPath: operations.toPath, executedAt: operations.executedAt })
    .from(operations)
    .where(and(isNull(operations.undoneAt), notInArray(operations.action, ["delete", "tracks", "chapters", "convert", "retime", "tags"])))
    .orderBy(asc(operations.id))
    .all();

/** Deletions that were noted and may not have happened yet: a stop or a lost drive in between. */
export const openDeletes = (db: AnyDb): Operation[] =>
  db
    .select()
    .from(operations)
    .where(and(eq(operations.action, "delete"), eq(operations.undoneAt, OPEN)))
    .all();

/** The jobs whose files are on their way, or were when something stopped them. */
export const unsettledJobs = (db: AnyDb): number[] =>
  db
    .select({ id: jobs.id })
    .from(jobs)
    .where(sql`json_extract(${jobs.config}, '$.unsettled') is not null`)
    .all()
    .map((j) => j.id);

// ---------- inbox ----------

export function addToInbox(db: AnyDb, jobItemId: number, reason: string): void {
  db.insert(inbox).values({ jobItemId, reason }).onConflictDoUpdate({ target: inbox.jobItemId, set: { reason } }).run();
}

/** Jobs with inbox files whose metadata source did not answer, for the match or the details; they are looked up again. */
export function jobsWithFailedSource(db: AnyDb): number[] {
  return db
    .selectDistinct({ id: jobItems.jobId })
    .from(inbox)
    .innerJoin(jobItems, eq(inbox.jobItemId, jobItems.id))
    .where(
      sql`json_extract(${jobItems.matchJson}, '$.sourceFailed') = 1 or (${jobItems.targetPath} is null and json_extract(${jobItems.matchJson}, '$.detailsFailed') is not null)`,
    )
    .orderBy(jobItems.jobId)
    .all()
    .map((r) => r.id);
}

export const removeFromInbox = (db: AnyDb, jobItemId: number) => db.delete(inbox).where(eq(inbox.jobItemId, jobItemId)).run();

/** What waits together: the files of one season, movie or album; without a match, of one title as read from the names. */
export type InboxGroup = {
  key: string;
  matched: boolean;
  title: string | null;
  year: number | null;
  poster: string | null;
  kind: "movie" | "series" | "album" | null;
  season: number | null;
  /** Why they wait, when it is the same for all of them. */
  reason: string | null;
  /** The lowest confidence in the group. */
  confidence: number;
  itemIds: number[];
  /** The files that have a target, so they can be approved. */
  ready: number[];
};

/**
 * The whole inbox in groups, newest first, across jobs: a series that arrives one episode at a time is one
 * group. Reads only the few fields a group needs; the files come from `inboxItems` when they are shown.
 */
export function inboxGroups(db: AnyDb, sureFrom: number): { total: number; sure: number; groups: InboxGroup[] } {
  const match = <T>(field: string) => sql<T | null>`json_extract(${jobItems.matchJson}, ${`$.${field}`})`;
  const parsed = <T>(field: string) => sql<T | null>`json_extract(${jobItems.parsedJson}, ${`$.${field}`})`;
  const rows = db
    .select({
      id: jobItems.id,
      confidence: jobItems.confidence,
      ready: sql<number>`${jobItems.targetPath} is not null`,
      provider: match<string>("best.provider"),
      externalId: match<string | number>("best.id"),
      title: match<string>("best.title"),
      year: match<number>("best.year"),
      poster: match<string>("best.poster"),
      kind: match<"movie" | "series" | "album">("best.kind"),
      season: match<number>("episodes[0].season"),
      parsedKind: parsed<string>("kind.value"),
      parsedTitle: parsed<string>("title"),
      parsedYear: parsed<number>("year"),
      parsedSeason: parsed<number>("season"),
      folder: parsed<string>("music.folder"),
      loose: parsed<number>("music.loose"),
      reason: inbox.reason,
      doubted: sql<number>`${jobItems.reasons} like '%jobs_doubt_%'`,
    })
    .from(inbox)
    .innerJoin(jobItems, eq(inbox.jobItemId, jobItems.id))
    .orderBy(desc(inbox.createdAt), desc(inbox.jobItemId))
    .all();
  const groups = new Map<string, InboxGroup>();
  let sure = 0;
  for (const r of rows) {
    const matched = r.externalId !== null;
    const kind = r.kind ?? ({ episode: "series", movie: "movie", track: "album" } as const)[r.parsedKind ?? ""] ?? null;
    const season = kind === "series" ? (r.season ?? r.parsedSeason) : null;
    const title = matched ? r.title : r.parsedTitle;
    const year = matched ? r.year : r.parsedYear;
    // Without anything readable in the name there is nothing to group by: the file stands alone. So does a music
    // file given on its own; an album folder is one release, whatever year each track carries.
    const album = r.loose ? [r.id] : r.folder ? [r.folder] : undefined;
    const name = matched ? [r.provider, r.externalId] : (album ?? (title ? [title.toLowerCase(), year] : [r.id]));
    const key = JSON.stringify([matched, kind, ...name, season]);
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        matched,
        title,
        year,
        poster: r.poster,
        kind,
        season,
        reason: r.reason,
        confidence: r.confidence,
        itemIds: [],
        ready: [],
      };
      groups.set(key, group);
    }
    group.itemIds.push(r.id);
    if (group.reason !== r.reason) group.reason = null;
    group.confidence = Math.min(group.confidence, r.confidence);
    if (r.ready) {
      group.ready.push(r.id);
      if (r.confidence >= sureFrom && !r.doubted) sure++;
    }
  }
  // Within a group in the order the files were found: E01, E02, …
  for (const g of groups.values()) {
    g.itemIds.sort((a, b) => a - b);
    g.ready.sort((a, b) => a - b);
  }
  return { total: rows.length, sure, groups: [...groups.values()] };
}

/** Inbox entries by file, in the order asked for; files no longer in the inbox are left out. */
export function inboxItems(db: AnyDb, itemIds: number[]) {
  const found = new Map<number, InboxEntryRow>();
  for (let i = 0; i < itemIds.length; i += 500) {
    for (const e of inboxQuery(db)
      .where(inArray(inbox.jobItemId, itemIds.slice(i, i + 500)))
      .all())
      found.set(e.item.id, withRoots(e));
  }
  return itemIds.flatMap((id) => found.get(id) ?? []);
}

/** The files at or above a confidence. A doubtful season is never approved by a threshold, however sure. */
export function inboxIdsFrom(db: AnyDb, minConfidence: number, { doubted = true } = {}): number[] {
  return db
    .select({ id: inbox.jobItemId })
    .from(inbox)
    .innerJoin(jobItems, eq(inbox.jobItemId, jobItems.id))
    .where(and(gte(jobItems.confidence, minConfidence), doubted ? undefined : notLike(jobItems.reasons, "%jobs_doubt_%")))
    .all()
    .map((r) => r.id);
}

const inboxQuery = (db: AnyDb) =>
  db
    .select({
      reason: inbox.reason,
      createdAt: inbox.createdAt,
      item: jobItems,
      config: jobs.config,
    })
    .from(inbox)
    .innerJoin(jobItems, eq(inbox.jobItemId, jobItems.id))
    .innerJoin(jobs, eq(jobItems.jobId, jobs.id))
    .$dynamic();
const withRoots = <T extends { config: JobConfig }>({ config, ...row }: T) => ({ ...row, targetRoots: jobTargetRoots(config) });
type InboxEntryRow = ReturnType<typeof listInbox>[number];

export function listInbox(db: AnyDb, limit = 100) {
  return inboxQuery(db).orderBy(desc(inbox.createdAt), desc(inbox.jobItemId)).limit(limit).all().map(withRoots);
}

// ---------- overrides ----------

export const listOverrides = (db: AnyDb) => db.select().from(matchOverrides).orderBy(desc(matchOverrides.id)).all();

export const deleteOverride = (db: AnyDb, id: number) => db.delete(matchOverrides).where(eq(matchOverrides.id, id)).run();

export function saveOverride(
  db: AnyDb,
  values: { pattern: string; provider: string; externalId: string; title?: string | null; seasonOffset?: number },
) {
  const existing = db
    .select()
    .from(matchOverrides)
    .where(and(eq(matchOverrides.pattern, values.pattern), eq(matchOverrides.provider, values.provider)))
    .get();
  if (existing) {
    return db.update(matchOverrides).set(values).where(eq(matchOverrides.id, existing.id)).returning().get();
  }
  return db.insert(matchOverrides).values(values).returning().get();
}

// ---------- provider cache ----------

/** `ProviderCache` backed by SQLite, so lookups survive restarts. */
export class SqliteProviderCache {
  constructor(
    private readonly db: AnyDb,
    private readonly now: () => number = Date.now,
  ) {}

  async get(provider: string, key: string): Promise<unknown | undefined> {
    const row = this.db
      .select()
      .from(providerCache)
      .where(and(eq(providerCache.provider, provider), eq(providerCache.key, key)))
      .get();
    if (!row) return undefined;
    if (row.fetchedAt.getTime() + row.ttl * 1000 <= this.now()) return undefined;
    return JSON.parse(row.responseJson);
  }

  async set(provider: string, key: string, value: unknown, ttlSeconds: number): Promise<void> {
    const values = { provider, key, responseJson: JSON.stringify(value), fetchedAt: new Date(this.now()), ttl: ttlSeconds };
    this.db
      .insert(providerCache)
      .values(values)
      .onConflictDoUpdate({ target: [providerCache.provider, providerCache.key], set: values })
      .run();
  }

  /** Drops expired entries. */
  prune(): number {
    return this.db
      .delete(providerCache)
      .where(sql`${providerCache.fetchedAt} + ${providerCache.ttl} * 1000 <= ${this.now()}`)
      .returning({ key: providerCache.key })
      .all().length;
  }
}

/** The clock of a NAS may be a little off, and undoing a large job takes a moment. */
const UNDO_SLACK_MS = 60_000;

/**
 * Whether an undo put this file back: the last operation that took it from there was undone, the size is
 * the same and the file has not changed since (`ctime` is the moment it came back). The same release
 * downloaded again later is a new file.
 */
export function restoredByUndo(db: AnyDb, file: string, st: { size: number; ctimeMs: number }): boolean {
  const last = db.select().from(operations).where(eq(operations.fromPath, file)).orderBy(desc(operations.id)).limit(1).get();
  if (last?.undoneAt && last.size === st.size && st.ctimeMs <= last.undoneAt.getTime() + UNDO_SLACK_MS) return true;
  // The file an operation had replaced has its name back
  const over = db.select().from(operations).where(eq(operations.toPath, file)).orderBy(desc(operations.id)).limit(1).get();
  // Tags put back after the trash was emptied leave no backup behind
  const gaveBack = over?.backupPath || over?.action === "tags";
  return Boolean(over?.undoneAt && gaveBack && st.ctimeMs <= over.undoneAt.getTime() + UNDO_SLACK_MS);
}

/** Network drives round the times they give back. */
const MTIME_SLACK_MS = 2_000;

const currentStep = (db: AnyDb) => db.select().from(settings).where(eq(settings.key, STEP)).get()?.valueJson as JobStep | undefined;

/**
 * A music file whose tags are being swapped in (or back, `restore`), noted before it happens, or a cover being saved:
 * after a crash the history gets it from here.
 */
export type TagStep = { jobId: number | null; itemId: number | null } & (
  | { kind: "tags" | "restore"; file: string; replace: ReplaceStep; undo?: TagUndo; inode: number; operationId?: number }
  | { kind: "cover"; file: string; download: DownloadStep }
);
const TAG_STEPS = "tagSteps";

export const tagSteps = (db: AnyDb): TagStep[] =>
  (db.select().from(settings).where(eq(settings.key, TAG_STEPS)).get()?.valueJson as TagStep[] | undefined) ?? [];

/** Replaces what was noted about this file; `step` undefined: nothing is left of it. */
export function setTagStep(db: AnyDb, file: string, step: TagStep | undefined): void {
  const steps = [...tagSteps(db).filter((s) => s.file !== file), ...(step ? [step] : [])];
  db.insert(settings)
    .values({ key: TAG_STEPS, valueJson: steps })
    .onConflictDoUpdate({ target: settings.key, set: { valueJson: steps } })
    .run();
}

/** New versions of videos that are being written; more than one only while a drive is away. */
export type TrackStep = { file: string; part: string; backup?: string; size?: number; chapters?: boolean };
const TRACK_STEPS = "trackSteps";

export const trackSteps = (db: AnyDb): TrackStep[] =>
  (db.select().from(settings).where(eq(settings.key, TRACK_STEPS)).get()?.valueJson as TrackStep[] | undefined) ?? [];

/** Replaces what was noted about this file; `step` undefined: nothing is left of it. */
export function setTrackStep(db: AnyDb, file: string, step: TrackStep | undefined): void {
  const steps = [...trackSteps(db).filter((s) => s.file !== file), ...(step ? [step] : [])];
  db.insert(settings)
    .values({ key: TRACK_STEPS, valueJson: steps })
    .onConflictDoUpdate({ target: settings.key, set: { valueJson: steps } })
    .run();
}

const PAUSE = "subtitlePause";
/** A limit lasts until tomorrow. A longer pause comes from a clock that was wrong, and does not count. */
export const MAX_PAUSE_MS = 25 * 3_600_000;
/** The source of the subtitles gives nothing; `nextAt` null: until the user acts. */
export type SubtitlePause = { state: "limit" | "waiting"; reason: string | null; nextAt: number | null };

export function setSubtitlePause(db: AnyDb, pause: SubtitlePause | undefined): void {
  if (!pause) db.delete(settings).where(eq(settings.key, PAUSE)).run();
  else
    db.insert(settings)
      .values({ key: PAUSE, valueJson: pause })
      .onConflictDoUpdate({ target: settings.key, set: { valueJson: pause } })
      .run();
}

export function subtitlePause(db: AnyDb, now: Date): SubtitlePause | undefined {
  const pause = db.select().from(settings).where(eq(settings.key, PAUSE)).get()?.valueJson as SubtitlePause | undefined;
  if (!pause || pause.nextAt === null) return pause;
  const left = pause.nextAt - now.getTime();
  return left > 0 && left <= MAX_PAUSE_MS ? pause : undefined;
}

/** Right now: the file has its name, the history not yet. */
export const isBeingPlaced = (db: AnyDb, file: string): boolean =>
  currentStep(db)?.to === file || tagSteps(db).some((s) => s.file === file);

/**
 * Whether a file lies where namarr itself put it, so it is no new download. A file the user has edited or replaced
 * since is one again. Told apart by size and modification time: inodes change when some drives are mounted anew.
 * A history without the time (older versions) goes by the size alone.
 *
 * For a watch folder (`watchFolderId`), what another one put there is new, once: folders can be chained.
 */
export function placedByNamarr(
  db: AnyDb,
  file: string,
  st: { size: number; mtimeMs: number },
  watchFolderId: number | null = null,
): boolean {
  if (isBeingPlaced(db, file)) return true;
  const last = broughtBy(db, file);
  if (!last || last.size !== st.size || (last.mtime !== null && Math.abs(last.mtime - st.mtimeMs) > MTIME_SLACK_MS)) return false;
  const by = watchFolderOf(db, last.jobId);
  if (watchFolderId === null || by === null || by === watchFolderId) return true;
  return handledBefore(db, last, watchFolderId);
}

/** The operation that put the file there, looking back from `before`; none if it was moved away since: another one now. */
export function broughtBy(db: AnyDb, file: string, before = Number.MAX_SAFE_INTEGER): Operation | undefined {
  // An undone operation that had replaced a file gave it back
  const done = and(lt(operations.id, before), isNull(operations.undoneAt));
  const last = (where: SQL | undefined) => db.select().from(operations).where(and(done, where)).orderBy(desc(operations.id)).limit(1).get();
  const brought = last(eq(operations.toPath, file));
  if (!brought) return undefined;
  const away = last(and(eq(operations.fromPath, file), inArray(operations.action, ["move", "rename", "delete"])));
  return away && away.id > brought.id ? undefined : brought;
}

const watchFolderOf = (db: AnyDb, jobId: number | null): number | null =>
  jobId === null ? null : (db.select({ id: jobs.watchFolderId }).from(jobs).where(eq(jobs.id, jobId)).get()?.id ?? null);

/** Whether the watch folder had the file `op` brought: where it lies now, or on its way there (two that feed each other). */
function handledBefore(db: AnyDb, op: Operation, watchFolderId: number): boolean {
  const here = db
    .select({ id: jobItems.id })
    .from(jobItems)
    .innerJoin(jobs, eq(jobItems.jobId, jobs.id))
    .where(and(eq(jobItems.sourcePath, op.toPath), eq(jobs.watchFolderId, watchFolderId), gt(jobs.id, op.jobId ?? 0), takenItem()))
    .limit(1)
    .get();
  if (here) return true;
  for (let at = broughtBy(db, op.fromPath, op.id); at; at = broughtBy(db, at.fromPath, at.id))
    if (watchFolderOf(db, at.jobId) === watchFolderId) return true;
  return false;
}

/** Whether another job already moved this item's file. `archive`: it lies in this one, which may be another by now. */
export function takenByOtherJob(db: AnyDb, item: Pick<JobItem, "jobId" | "sourcePath">, archive?: string): boolean {
  const others = db
    .select({ jobId: operations.jobId })
    .from(operations)
    .where(and(eq(operations.fromPath, item.sourcePath), isNull(operations.undoneAt)))
    .all()
    .filter((o) => o.jobId !== item.jobId);
  if (!archive) return others.length > 0;
  const signature = (id: number | null) => (id === null ? undefined : getJob(db, id)?.config.archives?.[archive]);
  return others.some((o) => signature(o.jobId) === signature(item.jobId));
}

// ---------- the nightly file check ----------

const CHECKSUM_RUN = "checksumRun";

export const getChecksumRun = (db: AnyDb): ChecksumRun | undefined =>
  db.select().from(settings).where(eq(settings.key, CHECKSUM_RUN)).get()?.valueJson as ChecksumRun | undefined;

export function setChecksumRun(db: AnyDb, run: ChecksumRun): void {
  db.insert(settings)
    .values({ key: CHECKSUM_RUN, valueJson: run })
    .onConflictDoUpdate({ target: settings.key, set: { valueJson: run } })
    .run();
}

/** The newest renamed files of one kind, with what namarr knew about each when it named it. */
export function renamedFiles(db: AnyDb, kind: "movie" | "series" | "album", limit: number): JobItem[] {
  return db
    .select()
    .from(jobItems)
    .where(and(eq(jobItems.state, "done"), sql`json_extract(${jobItems.matchJson}, '$.best.kind') = ${kind}`))
    .orderBy(desc(jobItems.id))
    .limit(limit)
    .all();
}
