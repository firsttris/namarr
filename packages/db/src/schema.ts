import type { FileState, FilmCollection, HeardSegment, MediaCandidate, MediaInfo, PartialChecksum } from "@namarr/core";
import { CHECKSUM_STATES } from "@namarr/core/checksum";
import {
  ACTIONS,
  type Action,
  CONFLICT_POLICIES,
  type ConflictPolicy,
  type DownloadStep,
  type OperationStep,
  type WatchAction,
} from "@namarr/core/fileops";
import type { MatchResult } from "@namarr/core/matcher";
import type { Rule } from "@namarr/core/rules";
import type { TagUndo, TagValues } from "@namarr/core/tags";
import type { Parsed } from "@namarr/core/types";
import { sql } from "drizzle-orm";
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { MediaType } from "./folders.ts";

const now = sql`(unixepoch() * 1000)`;
const createdAt = () => integer("created_at", { mode: "timestamp_ms" }).notNull().default(now);

/** Reusable rename setups. */
/** Where series come from; movies come from TMDB or TheTVDB (TVmaze and AniDB have none). */
export const SERIES_PROVIDERS = ["tmdb", "tvdb", "tvmaze", "anidb"] as const;
export const MOVIE_PROVIDERS = ["tmdb", "tvdb"] as const;
export type SeriesProvider = (typeof SERIES_PROVIDERS)[number];
export type MovieProvider = (typeof MOVIE_PROVIDERS)[number];

/**
 * Where a profile or watch folder puts files: a movie and a series folder for media mode, a folder
 * for rule mode. Unset: the default library folder of that kind (settings), or in place for rules.
 */
export type Targets = { movie?: string; series?: string; music?: string; other?: string };

/** How a watch folder renames: formats by kind (ids, unset = default), series source, action. */
export type WatchOptions = {
  /** `music`: the folder holds albums; unset or `video`: movies and series. */
  media?: MediaType;
  /** Music: tags into the files of surely matched albums, and a cover where none is there. */
  tags?: boolean;
  cover?: boolean;
  formats?: { movie?: string; series?: string; album?: string };
  provider?: SeriesProvider;
  action?: WatchAction;
  conflictPolicy?: ConflictPolicy;
  /** A rule set (id) that polishes the matched names, as in the workbench's "both" mode; unset: none. */
  ruleSet?: string;
  /** Look for new files every 30 seconds instead of waiting for the file system to report them; unset: only on network drives. */
  poll?: boolean;
  /** Take videos out of archives, which stay as they are; unset: archives are left alone. */
  unpack?: boolean;
};

/**
 * Replaced by naming formats and watch folder options; read once to take them over
 * (migrateProfiles). It stays until no installation from before 0.1.4 can still need that: SQL
 * migrations run before migrateProfiles, so dropping it would lose profiles not taken over yet.
 */
export const profiles = sqliteTable("profiles", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  mode: text("mode", { enum: ["media", "rules", "both"] })
    .notNull()
    .default("media"),
  preset: text("preset").notNull().default("jellyfin"),
  /** `{ movie?: string; episode?: string }`; empty uses the preset. */
  template: text("template", { mode: "json" }).$type<{ movie?: string; episode?: string }>().notNull().default({}),
  rulesJson: text("rules_json", { mode: "json" }).$type<Rule[]>().notNull().default([]),
  action: text("action", { enum: [...ACTIONS, "hardlink", "symlink"] })
    .notNull()
    .default("test"),
  conflictPolicy: text("conflict_policy", { enum: CONFLICT_POLICIES }).notNull().default("skip"),
  /** Replaced by `targets` (migration 0003), kept so older rows read. */
  targetRoot: text("target_root"),
  targets: text("targets_json", { mode: "json" }).$type<Targets>().notNull().default({}),
  /** Series source for this profile (an anime profile uses AniDB); null = the setting. */
  provider: text("provider", { enum: SERIES_PROVIDERS }),
  createdAt: createdAt(),
});

export const watchFolders = sqliteTable("watch_folders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  path: text("path").notNull(),
  profileId: integer("profile_id").references(() => profiles.id, { onDelete: "set null" }),
  /** Replaced by `targets` (migration 0003), kept so older rows read. */
  targetRoot: text("target_root")
    .notNull()
    .$default(() => ""),
  targets: text("targets_json", { mode: "json" }).$type<Targets>().notNull().default({}),
  options: text("options_json", { mode: "json" }).$type<WatchOptions>().notNull().default({}),
  /** Matches at or above this go through without a click; null = always review. */
  autoThreshold: real("auto_threshold").default(0.9),
  stableSeconds: integer("stable_seconds").notNull().default(30),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  lastEventAt: integer("last_event_at", { mode: "timestamp_ms" }),
  createdAt: createdAt(),
});

export type DecidedMatch = {
  /** The file that was looked at: another one under its name is not renamed. */
  file?: { size: number; mtime: number; inode: number };
  provider: SeriesProvider;
  kind: "movie" | "series";
  id: string;
  episodes: { season: number; episode: number }[];
};

export type JobConfig = {
  mode: "media" | "rules" | "both";
  preset?: string;
  template?: { movie?: string; episode?: string; album?: string };
  /** `music`: scan audio files and match albums; unset: video. */
  media?: MediaType;
  /** Music, chosen with the run: write tags into the files, fetch a cover where an album has none. */
  tags?: boolean;
  cover?: boolean;
  rules?: Rule[];
  action: Action;
  conflictPolicy: ConflictPolicy;
  /** One folder for every file (chosen in the workbench, or the rule-mode target); wins over `targets`. */
  targetRoot?: string;
  /** Library folders by kind for media mode, resolved when the job is created. */
  targets?: { movie?: string; series?: string; music?: string };
  /** The formats `template` came from (ids), for showing which one is in use. */
  formats?: { movie?: string; series?: string; album?: string };
  language?: string;
  order?: "aired" | "dvd" | "absolute";
  /** Series source; unset = the setting. */
  provider?: SeriesProvider;
  autoThreshold?: number;
  /** Watch folders set to "Immer prüfen": nothing runs without approval. */
  alwaysReview?: boolean;
  recursive?: boolean;
  /** Look into archives too: their videos become files of the job (`…/x.rar!//video.mkv`), unpacked when it runs. */
  unpack?: boolean;
  /** Only these files and archives: those a watch folder has seen complete. Others may still be written. Unset: all. */
  files?: string[];
  /** Files of decided names are on their way, forth or back: looked at again until history, items and library are true. */
  unsettled?: "run" | "undo";
  /** What these files are, decided before the job began (check of the content): by path, instead of matching. */
  decided?: Record<string, DecidedMatch>;
  /** The archives the job looked into, and how they looked then: with another content the same path is new. */
  archives?: Record<string, string>;
  /** Started by the library check: the library folder as the settings name it (the source path is the real one). */
  check?: string;
  /** A check of one title only, next to `check`: it is no check of the folder. */
  titleCheck?: number;
  /** A check of a folder: what it changed in the library (see `CheckChanges`), kept until the next one. */
  changes?: { added: number; gone: number; empty: boolean };
  /** The files of the current run: a start after a crash goes on with these only. */
  running?: number[];
  /** What the job was doing when the server stopped, until that is tidied up. */
  interrupted?: "pending" | "scanning" | "matching" | "previewing" | "executing";
  /** The file it stopped at (`takeStep`). */
  step?: JobStep;
  /** How often a start continued this job. */
  resumed?: number;
  /** A watch job whose files could not be read: how often it was tried again. */
  retried?: number;
  /** The server stopped at this job again and again: watch folders leave its files alone, too. */
  abandoned?: boolean;
  /** Quasarr download ID for after-import cleanup, even when no library title hint was attached. */
  quasarrDownloadId?: string;
  /** Downloaded to replace what the library has: nothing runs by itself, the files wait for the comparison. */
  wish?: { downloadId: string };
  /** Files (by item id) the user agreed to replace, each as it was when compared. */
  replace?: Record<number, Replacement>;
  /** Known title/episode from a Quasarr search; contradicting filenames go to the inbox. */
  hint?: {
    kind: "movie" | "series";
    provider: SeriesProvider;
    externalId: string;
    title: string;
    year?: number;
    imdbId?: string;
    season?: number;
    episode?: number;
    quasarrDownloadId?: string;
  };
};

export type Replacement = {
  /** The file of the library that goes into the backup. */
  old: { file: string; size: number; mtime: number; inode: number };
  /** The new file. */
  source: { size: number; mtime: number };
  /** The consent holds for exactly this: the new file, what it was taken to be, and where it goes. */
  from: string;
  match: string;
  target: string;
  /** What the library knew of the old file, for undo. */
  entry: {
    season: number | null;
    episode: number | null;
    episodeEnd: number | null;
    episodes: string[] | null;
    quality: string | null;
    edition: string | null;
    part: number | null;
  };
};

/** The title a download was asked for, kept by the source's ID: the library may drop it before the download is here. */
export type WishOf = {
  provider: SeriesProvider;
  externalId: string;
  kind: "movie" | "series";
  title: string;
  year: number | null;
  imdbId: string | null;
  /** The user put it away: not shown any more, and still nothing of it runs by itself. */
  dismissed?: boolean;
  /** Also taken off the list of downloads: kept only so that its files stay a wish's. */
  unlisted?: boolean;
  /**
   * Not a wish: only what the download was looked for, where the library has no such title yet, so that the import
   * matches it. Stored in the same column; the rows read it as `expected` (`listQuasarrDownloads` and friends).
   */
  expected?: boolean;
};

/** An operation that began and is not in the history yet. */
export type JobStep = OperationStep & { jobId: number; itemId: number };

/** manual: workbench; watch: a watch folder; hook: a download client via POST /api/jobs; quasarr: imported from Quasarr. */
export const JOB_KINDS = ["manual", "watch", "hook", "quasarr"] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export const JOB_STATUSES = [
  "pending",
  "scanning",
  "matching",
  "previewing",
  "ready",
  "executing",
  "done",
  "failed",
  "cancelled",
  "undone",
] as const;

export const jobs = sqliteTable(
  "jobs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    kind: text("kind", { enum: JOB_KINDS }).notNull().default("manual"),
    profileId: integer("profile_id").references(() => profiles.id, { onDelete: "set null" }),
    watchFolderId: integer("watch_folder_id").references(() => watchFolders.id, { onDelete: "set null" }),
    status: text("status", { enum: JOB_STATUSES }).notNull().default("pending"),
    sourcePaths: text("source_paths", { mode: "json" }).$type<string[]>().notNull(),
    config: text("config_json", { mode: "json" }).$type<JobConfig>().notNull(),
    progressDone: integer("progress_done").notNull().default(0),
    progressTotal: integer("progress_total").notNull().default(0),
    error: text("error"),
    createdAt: createdAt(),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("jobs_created_idx").on(t.createdAt)],
);

export const ITEM_STATES = ["parsed", "matched", "needs_review", "ready", "done", "skipped", "failed", "undone"] as const;

export const jobItems = sqliteTable(
  "job_items",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    jobId: integer("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    sourcePath: text("source_path").notNull(),
    size: integer("size").notNull().default(0),
    parsedJson: text("parsed_json", { mode: "json" }).$type<Parsed>(),
    matchJson: text("match_json", { mode: "json" }).$type<MatchResult | null>(),
    confidence: real("confidence").notNull().default(0),
    targetPath: text("target_path"),
    /** Target set by hand in the UI; wins over the template. */
    overrideTarget: text("override_target"),
    excluded: integer("excluded", { mode: "boolean" }).notNull().default(false),
    /** Approved by the user: stays ready when the preview is recomputed. */
    approved: integer("approved", { mode: "boolean" }).notNull().default(false),
    state: text("state", { enum: ITEM_STATES }).notNull().default("parsed"),
    reasons: text("reasons_json", { mode: "json" }).$type<string[]>().notNull().default([]),
    companions: text("companions_json", { mode: "json" })
      .$type<{ from: string; to: string; suffix?: string; album?: boolean }[]>()
      .notNull()
      .default([]),
    conflict: text("conflict"),
    error: text("error"),
  },
  (t) => [
    index("job_items_job_idx").on(t.jobId, t.state),
    // Catch-up of watch folders (knownSourcePaths) and keep-better (findDoneItemByTarget).
    index("job_items_source_idx").on(t.sourcePath),
    index("job_items_target_idx").on(t.targetPath),
  ],
);

export type LibraryRestore = {
  /** A file of it came back since: it is missed again when it goes. */
  wanted?: boolean;
  title: Pick<
    typeof libraryTitles.$inferSelect,
    | "provider"
    | "externalId"
    | "kind"
    | "title"
    | "year"
    | "poster"
    | "imdbId"
    | "tmdbId"
    | "tvdbId"
    | "order"
    | "seasonsAsEntries"
    | "rootFolder"
    | "ignored"
    | "ignoredSeasons"
  >;
  file: Pick<
    typeof libraryFiles.$inferSelect,
    "path" | "size" | "season" | "episode" | "episodeEnd" | "episodes" | "quality" | "edition" | "part" | "wrongTarget"
  >;
};

/** What tells one file from another of the same name. */
export type FileVersion = { size: number; inode: number | null; mtime: number | null; digest?: string | null };

/** History, basis for undo. One row per file touched, companions included. */
export const operations = sqliteTable(
  "operations",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    jobItemId: integer("job_item_id").references(() => jobItems.id, { onDelete: "set null" }),
    jobId: integer("job_id").references(() => jobs.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    fromPath: text("from_path").notNull(),
    toPath: text("to_path").notNull(),
    size: integer("size").notNull(),
    inode: integer("inode").notNull(),
    /** Modification time of the file at `toPath` in ms; null: by a version that did not note it. */
    mtime: integer("mtime"),
    backupPath: text("backup_path"),
    createdDirs: text("created_dirs_json", { mode: "json" }).$type<string[]>().notNull().default([]),
    /** SHA-256 of a downloaded file (`saveDownload`). */
    digest: text("digest"),
    /** Backups of the files that went aside with the one at `backupPath`. */
    along: text("along_json", { mode: "json" }).$type<string[]>(),
    /** Tracks a new version of a video (`tracks`) left out. */
    /** `size`: of the old file, known after its backup is deleted. */
    /** `forGood`: of a file set aside by hand, deleted from the trash since. */
    removed: text("removed_json", { mode: "json" }).$type<{ audio: number; subtitles: number; size?: number; forGood?: boolean }>(),
    /** How the times of a subtitle were changed: rewritten (`retime`) or corrected while it was downloaded. */
    /** `before`: the file a `retime` was made on. Only that file's history takes it back. */
    shift: text("shift_json", { mode: "json" }).$type<{ offsetMs: number; scale: number; before?: FileVersion }>(),
    /** New tags (`tags`): how to get the old ones back without the backup, and the inode the file had. */
    tags: text("tags_json", { mode: "json" }).$type<{ undo: TagUndo; inode: number }>(),
    /** A deleted video (`delete`): the library entry to put back on undo. */
    restore: text("restore_json", { mode: "json" }).$type<LibraryRestore>(),
    executedAt: integer("executed_at", { mode: "timestamp_ms" }).notNull().default(now),
    undoneAt: integer("undone_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("operations_action_idx").on(t.action),
    index("operations_executed_idx").on(t.executedAt),
    index("operations_job_idx").on(t.jobId),
    // Nearly every history query asks for "not undone".
    index("operations_undone_idx").on(t.undoneAt),
    // Watch folders ask for each file whether namarr put it there (placedByNamarr)
    index("operations_to_idx").on(t.toPath),
    // ... and whether it was taken from there (restoredByUndo, handledSince)
    index("operations_from_idx").on(t.fromPath),
  ],
);

/**
 * open: not looked for yet; missing: there is none (yet); limit: the source gives nothing more before `nextAt`;
 * waiting: the source did not answer or refused the account; failed: this file cannot get it.
 */
export const SUBTITLE_STATES = ["open", "missing", "limit", "waiting", "failed"] as const;
export type SubtitleState = (typeof SUBTITLE_STATES)[number];

/** Subtitles still to be fetched for a renamed video, one row per language; gone once there is one. */
export const subtitleWishes = sqliteTable(
  "subtitle_wishes",
  {
    jobItemId: integer("job_item_id")
      .notNull()
      .references(() => jobItems.id, { onDelete: "cascade" }),
    language: text("language").notNull(),
    state: text("state", { enum: SUBTITLE_STATES }).notNull().default("open"),
    reason: text("reason"),
    tries: integer("tries").notNull().default(0),
    /** When it is looked for again; null: only when the user asks. */
    nextAt: integer("next_at", { mode: "timestamp_ms" }),
    /** The file being written right now: after a crash the history gets it from here. */
    saving: text("saving_json", { mode: "json" }).$type<DownloadStep>(),
  },
  (t) => [primaryKey({ columns: [t.jobItemId, t.language] }), index("subtitle_wishes_next_idx").on(t.nextAt)],
);

/** Uncertain matches waiting for approval. */
export const inbox = sqliteTable(
  "inbox",
  {
    jobItemId: integer("job_item_id")
      .primaryKey()
      .references(() => jobItems.id, { onDelete: "cascade" }),
    reason: text("reason").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("inbox_created_idx").on(t.createdAt)],
);

/** Learned manual decisions. */
export const matchOverrides = sqliteTable("match_overrides", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  pattern: text("pattern").notNull(),
  provider: text("provider").notNull(),
  externalId: text("external_id").notNull(),
  /** What the match is called, for the list in the settings; null: remembered before it was kept. */
  title: text("title"),
  seasonOffset: integer("season_offset").notNull().default(0),
  createdAt: createdAt(),
});

export const providerCache = sqliteTable(
  "provider_cache",
  {
    provider: text("provider").notNull(),
    key: text("key").notNull(),
    responseJson: text("response_json").notNull(),
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }).notNull(),
    ttl: integer("ttl").notNull(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.key] })],
);

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  valueJson: text("value_json", { mode: "json" }).$type<unknown>().notNull(),
});

/**
 * The account of a server installation: one user (setup on the first start, or NAMARR_USER and
 * NAMARR_PASSWORD). The desktop app has none: its window signs in with the token of the run.
 */
export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().unique(),
  /** `Bun.password` (argon2id), never the password itself. */
  passwordHash: text("password_hash").notNull(),
  createdAt: createdAt(),
});

/** Browser sessions: only the SHA-256 of the cookie value is stored, so a copy of the database signs nobody in. */
export const sessions = sqliteTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_expires_idx").on(t.expiresAt)],
);

export const TOKEN_SCOPES = ["all", "jobs", "lookup", "library"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

/**
 * API tokens made in the settings, one per program, so that each can be removed on its own.
 * NAMARR_TOKEN is not among them. Only the SHA-256 is stored; `display` is the start of the token.
 */
export const apiTokens = sqliteTable("api_tokens", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  display: text("display").notNull(),
  /** `jobs`: hook only; `lookup`: Arr-compatible metadata lookup only (Quasarr); `library`: reading and playing the library. */
  scope: text("scope", { enum: TOKEN_SCOPES }).notNull().default("all"),
  createdAt: createdAt(),
  lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
});

// ---------- OAuth for chat programs (the storage contract of @speicherstadt/mcp/oauth) ----------
// Times are Unix milliseconds, hashes SHA-256 in hex: no secret is stored.

export const oauthClients = sqliteTable("oauth_clients", {
  id: text("id").primaryKey(),
  /** What the program calls itself: untrusted text. */
  name: text("name").notNull(),
  redirectUris: text("redirect_uris_json", { mode: "json" }).$type<string[]>().notNull(),
  scopes: text("scopes_json", { mode: "json" }).$type<string[]>().notNull(),
  method: text("method", { enum: ["none", "client_secret_basic", "client_secret_post"] }).notNull(),
  secretHash: text("secret_hash"),
  refresh: integer("refresh", { mode: "boolean" }).notNull(),
  createdAt: integer("created_at").notNull(),
});

/** One consent: a connection once its code was exchanged. */
export const oauthGrants = sqliteTable(
  "oauth_grants",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    codeHash: text("code_hash").notNull().unique(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.id, { onDelete: "cascade" }),
    subject: text("subject").notNull(),
    resource: text("resource").notNull(),
    scopes: text("scopes_json", { mode: "json" }).$type<string[]>().notNull(),
    redirectUri: text("redirect_uri").notNull(),
    challenge: text("challenge").notNull(),
    codeExpiresAt: integer("code_expires_at").notNull(),
    accessHash: text("access_hash").unique(),
    accessExpiresAt: integer("access_expires_at"),
    refreshHash: text("refresh_hash"),
    expiresAt: integer("expires_at"),
    /** Why the connection was ended by the protocol; it stays until the grant would have ended anyway. */
    revokedReason: text("revoked_reason"),
    createdAt: integer("created_at").notNull(),
    lastUsedAt: integer("last_used_at"),
  },
  (t) => [index("oauth_grants_client_idx").on(t.clientId)],
);

/** Every refresh digest a grant ever had: a spent one that comes back ends the connection. */
export const oauthRefreshTokens = sqliteTable(
  "oauth_refresh_tokens",
  {
    hash: text("hash").primaryKey(),
    codeHash: text("code_hash")
      .notNull()
      .references(() => oauthGrants.codeHash, { onDelete: "cascade" }),
  },
  (t) => [index("oauth_refresh_tokens_grant_idx").on(t.codeHash)],
);

/** Persistent library: movies and series recognized in library folders. */
export const libraryTitles = sqliteTable(
  "library_titles",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    provider: text("provider", { enum: SERIES_PROVIDERS }).notNull(),
    externalId: text("external_id").notNull(),
    kind: text("kind", { enum: ["movie", "series"] }).notNull(),
    title: text("title").notNull(),
    year: integer("year"),
    poster: text("poster"),
    backdrop: text("backdrop"),
    imdbId: text("imdb_id"),
    tmdbId: text("tmdb_id"),
    tvdbId: text("tvdb_id"),
    /** Episode ordering used for this series (aired, dvd, absolute). */
    order: text("order", { enum: ["aired", "dvd", "absolute"] })
      .notNull()
      .default("aired"),
    seasonsAsEntries: integer("seasons_as_entries", { mode: "boolean" }).notNull().default(false),
    /** Series: the address of each season's poster, by its number; null: not read, or the source has none. */
    seasonPosters: text("season_posters_json", { mode: "json" }).$type<Record<number, string>>(),
    rootFolder: text("root_folder").notNull(),
    ignored: integer("ignored", { mode: "boolean" }).notNull().default(false),
    ignoredSeasons: text("ignored_seasons_json", { mode: "json" }).$type<number[]>().notNull().default([]),
    episodesRefreshedAt: integer("episodes_refreshed_at", { mode: "timestamp_ms" }),
    /** What the stored episode list holds (`EPISODES_VERSION`); older: it is read once more. */
    episodesVersion: integer("episodes_version"),
    /** Movies: how long the source says it runs, in minutes. */
    runtime: integer("runtime"),
    /** Movies: the series of films it belongs to (`library_collections`). */
    collectionId: text("collection_id"),
    /** When `runtime` and `collectionId` were looked up; null: not yet. */
    detailsRefreshedAt: integer("details_refreshed_at", { mode: "timestamp_ms" }),
    /** Genres and plot as the source writes them, and when they were asked for. */
    genres: text("genres_json", { mode: "json" }).$type<string[]>(),
    overview: text("overview"),
    /** A YouTube watch link; null: the source has none, or it was not asked yet. */
    trailerUrl: text("trailer_url"),
    /** What TMDB's users gave it, 0-10, and how many of them; null: none, or TMDB was not asked. */
    tmdbRating: real("tmdb_rating"),
    tmdbVotes: integer("tmdb_votes"),
    infoAt: integer("info_at", { mode: "timestamp_ms" }),
    /** The language genres and plot were asked in. */
    infoLanguage: text("info_language"),
    /** What was taken from that answer (`INFO_VERSION`); older: it is asked once more. */
    infoVersion: integer("info_version"),
    /** What became of fetching a theme song: no entry in ThemerrDB, video gone, failed, fetched; null: never asked. */
    themeState: text("theme_state", { enum: ["none", "gone", "failed", "done"] }),
    themeAt: integer("theme_at", { mode: "timestamp_ms" }),
    /** When namarr took the title in; null: not known, then the date of its oldest file stands for it. */
    addedAt: integer("added_at", { mode: "timestamp_ms" }),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(now),
  },
  (t) => [
    uniqueIndex("library_titles_provider_kind_ext_uidx").on(t.provider, t.kind, t.externalId),
    index("library_titles_root_idx").on(t.rootFolder),
  ],
);

/** Known episodes of series in the persistent library (both aired and upcoming). */
export const libraryEpisodes = sqliteTable(
  "library_episodes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    titleId: integer("title_id")
      .notNull()
      .references(() => libraryTitles.id, { onDelete: "cascade" }),
    season: integer("season").notNull(),
    episode: integer("episode").notNull(),
    absolute: integer("absolute"),
    title: text("title"),
    /** ISO date `YYYY-MM-DD`, when known from the metadata source. */
    airDate: text("air_date"),
    /** Minutes, as the source says; null: it does not, or the list was read before this column. */
    runtime: integer("runtime"),
    /** What happens, and a picture of it (URL); null: the source has none, or it was not read yet. */
    overview: text("overview"),
    still: text("still"),
    ignored: integer("ignored", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [
    uniqueIndex("library_episodes_title_se_uidx").on(t.titleId, t.season, t.episode),
    index("library_episodes_air_date_idx").on(t.airDate),
  ],
);

/** Files on disk that belong to a library title. */
export const libraryFiles = sqliteTable(
  "library_files",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    titleId: integer("title_id")
      .notNull()
      .references(() => libraryTitles.id, { onDelete: "cascade" }),
    path: text("path").notNull().unique(),
    size: integer("size").notNull().default(0),
    season: integer("season"),
    episode: integer("episode"),
    /** End episode number for multi-episode files (e.g. S01E01E02). */
    episodeEnd: integer("episode_end"),
    /** Every episode of a multi-episode file, as "1x9", "2x1": it can have gaps and cross a season. Null: only one, or stored before this column. */
    episodes: text("episodes_json", { mode: "json" }).$type<string[]>(),
    quality: text("quality"),
    edition: text("edition"),
    part: integer("part"),
    /** Expected path when the file's current name does not match the naming format. */
    wrongTarget: text("wrong_target"),
    jobItemId: integer("job_item_id"),
    /** What ffprobe and the container say; null: not looked at yet. */
    media: text("media_json", { mode: "json" }).$type<MediaInfo>(),
    /** Languages of the subtitle files next to it (`und`: names none). */
    sidecars: text("sidecars_json", { mode: "json" }).$type<string[]>(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(now),
  },
  (t) => [index("library_files_title_idx").on(t.titleId)],
);

/**
 * How far something was watched, one state for the whole installation. By title and episode, not by file, so that it
 * holds when a file is replaced by a better one or scanned again; it goes with its title.
 */
export const watchProgress = sqliteTable(
  "watch_progress",
  {
    titleId: integer("title_id")
      .notNull()
      .references(() => libraryTitles.id, { onDelete: "cascade" }),
    /** -1 for a movie, as is `episode`. */
    season: integer("season").notNull(),
    episode: integer("episode").notNull(),
    /** The file the position and duration belong to; no reference: it may be gone by now. */
    fileId: integer("file_id").notNull(),
    /** Seconds; null: watched, or nothing to resume. */
    position: real("position"),
    /** Seconds; null: marked by hand and the file's was not known. */
    duration: real("duration"),
    watched: integer("watched", { mode: "boolean" }).notNull().default(false),
    /** When it was watched, as the player says. */
    at: integer("at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.titleId, t.season, t.episode] })],
);

/** Series of films that a movie of the library belongs to, with every film in them. The IDs are TMDB's. */
export const libraryCollections = sqliteTable("library_collections", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  poster: text("poster"),
  parts: text("parts_json", { mode: "json" }).$type<FilmCollection["parts"]>().notNull(),
  ignored: integer("ignored", { mode: "boolean" }).notNull().default(false),
  refreshedAt: integer("refreshed_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * Films and seasons the user wants left as they are: not listed as "could be better". By the source's ID, so that it
 * holds when a title leaves the library and comes back.
 */
export const libraryKept = sqliteTable(
  "library_kept",
  {
    provider: text("provider", { enum: SERIES_PROVIDERS }).notNull(),
    externalId: text("external_id").notNull(),
    kind: text("kind", { enum: ["movie", "series"] }).notNull(),
    /** -1 for a movie. */
    season: integer("season").notNull(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.kind, t.externalId, t.season] })],
);

/** Downloads handed over to Quasarr, tracked until imported or removed. */
export const quasarrDownloads = sqliteTable(
  "quasarr_downloads",
  {
    id: text("id").primaryKey(),
    releaseId: text("release_id").notNull(),
    title: text("title").notNull(),
    category: text("category").notNull(),
    titleId: integer("title_id").references(() => libraryTitles.id, { onDelete: "set null" }),
    season: integer("season"),
    episode: integer("episode"),
    state: text("state").notNull().default("queued"),
    stage: text("stage"),
    progressPercent: real("progress_percent"),
    interactionUrl: text("interaction_url"),
    outputPath: text("output_path"),
    importReady: integer("import_ready", { mode: "boolean" }).notNull().default(false),
    importedJobId: integer("imported_job_id").references(() => jobs.id, { onDelete: "set null" }),
    error: text("error"),
    /** Asked for to replace a file of the library; empty once the user is done with it. */
    wish: text("wish_json", { mode: "json" }).$type<WishOf>(),
    createdAt: createdAt(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(now),
  },
  (t) => [index("quasarr_downloads_state_idx").on(t.state)],
);

/**
 * What namarr last read of a file of the library, by path: it goes with the file through namarr's own renames,
 * moves, backups and undo (`followOperation`).
 */
export const fileChecksums = sqliteTable(
  "file_checksums",
  {
    path: text("path").primaryKey(),
    algorithm: text("algorithm"),
    /** The confirmed content; null: never read to its end. */
    value: text("value"),
    size: integer("size").notNull().default(0),
    mtime: integer("mtime").notNull().default(0),
    inode: integer("inode").notNull().default(0),
    firstAt: integer("first_at", { mode: "timestamp_ms" }),
    /** Last time the content was found as it should be. */
    checkedAt: integer("checked_at", { mode: "timestamp_ms" }),
    /** Last time it was really read and judged. */
    readAt: integer("read_at", { mode: "timestamp_ms" }),
    /** Last try, whatever came of it: the order of the nights. */
    triedAt: integer("tried_at", { mode: "timestamp_ms" }),
    /** Found broken or shaky and not yet told. */
    untold: integer("untold", { mode: "boolean" }).notNull().default(false),
    /** Since when the path is not in the library, as far as a night has noticed. */
    goneAt: integer("gone_at", { mode: "timestamp_ms" }),
    /** Somebody else changed the file; what it holds since is the new content. */
    changedAt: integer("changed_at", { mode: "timestamp_ms" }),
    state: text("state", { enum: CHECKSUM_STATES }),
    foundAt: integer("found_at", { mode: "timestamp_ms" }),
    /** What was read instead. */
    found: text("found_json", { mode: "json" }).$type<FileState & { value?: string }>(),
    /** The segments read of a file that was not read to its end. */
    partial: text("partial_json", { mode: "json" }).$type<PartialChecksum>(),
  },
  (t) => [index("file_checksums_state_idx").on(t.state), index("file_checksums_tried_idx").on(t.triedAt)],
);

/** Films and seasons the user keeps: never suggested for deleting again. */
export const libraryKeeps = sqliteTable(
  "library_keeps",
  {
    provider: text("provider", { enum: SERIES_PROVIDERS }).notNull(),
    kind: text("kind", { enum: ["movie", "series"] }).notNull(),
    externalId: text("external_id").notNull(),
    /** -1 for a film. */
    season: integer("season").notNull(),
    title: text("title").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.kind, t.externalId, t.season] })],
);

export type ChoiceBefore = { choice: "keep" | "go" | "later"; mark: string | null; before: ChoiceBefore | null };

/**
 * What the user chose while sorting out, the latest last. `keep` also stands in `library_keeps`; `go` is only a
 * note until the files are deleted after a preview.
 */
export const libraryChoices = sqliteTable(
  "library_choices",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    provider: text("provider", { enum: SERIES_PROVIDERS }).notNull(),
    kind: text("kind", { enum: ["movie", "series"] }).notNull(),
    externalId: text("external_id").notNull(),
    /** -1 for a film. */
    season: integer("season").notNull(),
    choice: text("choice", { enum: ["keep", "go", "later"] }).notNull(),
    /** `go` and `later`: the files and what was known about watching when chosen; the choice ends with that. */
    mark: text("mark"),
    /** What this choice replaced, for taking it back. */
    before: text("before_json", { mode: "json" }).$type<ChoiceBefore>(),
  },
  (t) => [uniqueIndex("library_choices_unit_uidx").on(t.provider, t.kind, t.externalId, t.season)],
);

/** IMDb's dataset, only the titles of the library; a null rating: the dataset does not have it. */
export const imdbRatings = sqliteTable("imdb_ratings", {
  imdbId: text("imdb_id").primaryKey(),
  rating: real("rating"),
  votes: integer("votes"),
});

/**
 * IntroDB's open data, only the titles of the library; season and episode -1: a film. A title it has nothing about has
 * one row with an empty segment, so that it is not asked for again soon.
 */
export const introdbSegments = sqliteTable(
  "introdb_segments",
  {
    imdbId: text("imdb_id").notNull(),
    season: integer("season").notNull(),
    episode: integer("episode").notNull(),
    segment: text("segment").notNull(),
    startMs: integer("start_ms").notNull(),
    endMs: integer("end_ms"),
  },
  (t) => [index("introdb_segments_imdb_idx").on(t.imdbId)],
);

/**
 * What the sound comparison of a season heard in a file, in seconds. By size and time of the file, not by its path: it
 * holds through renames and moves, and not once the content changes.
 */
export const heardSegments = sqliteTable(
  "heard_segments",
  {
    size: integer("size").notNull(),
    mtime: integer("mtime").notNull(),
    intro: text("intro_json", { mode: "json" }).$type<HeardSegment>(),
    credits: text("credits_json", { mode: "json" }).$type<HeardSegment>(),
  },
  (t) => [primaryKey({ columns: [t.size, t.mtime] })],
);

/** What OMDb said about a film's critics; both null: it has nothing. Kept, so it is not asked again soon. */
export const omdbRatings = sqliteTable("omdb_ratings", {
  imdbId: text("imdb_id").primaryKey(),
  /** Rotten Tomatoes' share of positive reviews in percent. */
  tomatoes: integer("tomatoes"),
  metascore: integer("metascore"),
  fetchedAt: integer("fetched_at").notNull(),
});

/**
 * Videos the user queued to be converted, one at a time. `size` and `mtime`: the file as it was then; another one is
 * left alone. No reference to the library entry: what became of a file stays listed when the entry goes.
 */
export const conversions = sqliteTable(
  "conversions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    fileId: integer("file_id").notNull(),
    path: text("path").notNull(),
    size: integer("size").notNull(),
    mtime: integer("mtime").notNull(),
    format: text("format", { enum: ["h265", "av1"] }).notNull(),
    quality: text("quality", { enum: ["original", "balanced", "small"] }).notNull(),
    /** `kept`: converted, but hardly smaller, so the old file stays. */
    state: text("state", { enum: ["queued", "running", "done", "kept", "failed", "cancelled"] })
      .notNull()
      .default("queued"),
    progress: real("progress").notNull().default(0),
    /** A message (`msg`). */
    reason: text("reason"),
    /** The size of the new file. */
    newSize: integer("new_size"),
    /** The exchange of the two files, noted before it happens (`recoverReplace`). */
    step: text("step_json", { mode: "json" }).$type<{ file: string; part: string; backup: string; size: number; to?: string }>(),
    createdAt: createdAt(),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("conversions_state_idx").on(t.state)],
);

/** How fast this machine encodes, as measured: pixels per second, by format, quality and resolution. */
export const encodeSpeeds = sqliteTable(
  "encode_speeds",
  {
    format: text("format").notNull(),
    quality: text("quality").notNull(),
    /** The height the class goes up to (`resolutionClass`). */
    resolution: integer("resolution").notNull(),
    pixelsPerSecond: real("pixels_per_second").notNull(),
    source: text("source", { enum: ["benchmark", "sample", "conversion"] }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.format, t.quality, t.resolution] })],
);

/** One folder of the music library and what its last scan brought. */
export const libraryMusicFolders = sqliteTable("library_music_folders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  path: text("path").notNull().unique(),
  /** When a scan last read the folder to the end. */
  scannedAt: integer("scanned_at", { mode: "timestamp_ms" }),
  /** Counts the scans: the page tells one result from the next by it. */
  run: integer("run").notNull().default(0),
  added: integer("added").notNull().default(0),
  gone: integer("gone").notNull().default(0),
  files: integer("files").notNull().default(0),
  /** The folder held no music although the library knows some there: nothing was dropped. */
  empty: integer("empty", { mode: "boolean" }).notNull().default(false),
  error: text("error"),
});

/**
 * The albums of the music library, in tables of their own: `library_titles` is movies and series, and all that reads
 * it (storage, ratings, API, MCP, cleanup, ...) must not see albums. An album is what its files agree on; the release of
 * the metadata source stands beside it, and only a sure one says what is missing.
 */
export const libraryAlbums = sqliteTable(
  "library_albums",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** What the files say it is (`albumKey`); `aliases`: other keys that turned out to be this release. */
    key: text("key").notNull().unique(),
    aliases: text("aliases_json", { mode: "json" }).$type<string[]>().notNull().default([]),
    rootFolder: text("root_folder").notNull(),
    /** The album folders its files lie in (disc folders count as their album's). */
    folders: text("folders_json", { mode: "json" }).$type<string[]>().notNull().default([]),
    title: text("title").notNull(),
    artist: text("artist"),
    year: integer("year"),
    compilation: integer("compilation", { mode: "boolean" }).notNull().default(false),
    /** The release at the source, with its tracklist. */
    releaseId: text("release_id"),
    release: text("release_json", { mode: "json" }).$type<MediaCandidate>(),
    sure: integer("sure", { mode: "boolean" }).notNull().default(false),
    /** Chosen by hand: never looked up again. */
    manual: integer("manual", { mode: "boolean" }).notNull().default(false),
    /** What the last lookup went by; another value: the files changed, look again. Null: not looked up. */
    lookedUp: text("looked_up"),
    ignored: integer("ignored", { mode: "boolean" }).notNull().default(false),
    /** Songs there, and of the sure release how many it has. */
    songs: integer("songs").notNull().default(0),
    total: integer("total"),
    missing: integer("missing").notNull().default(0),
    duplicates: integer("duplicates").notNull().default(0),
    wrongNames: integer("wrong_names").notNull().default(0),
    tagsMissing: integer("tags_missing").notNull().default(0),
    damaged: integer("damaged").notNull().default(0),
    /** Another one when the picture is another one: the page loads it anew then. */
    coverVersion: text("cover_version").notNull().default(""),
    /** A picture file in the album folder; `embedded`: a picture inside a music file. */
    coverFile: text("cover_file"),
    embedded: integer("embedded", { mode: "boolean" }).notNull().default(false),
    size: integer("size").notNull().default(0),
    formats: text("formats_json", { mode: "json" }).$type<string[]>().notNull().default([]),
    /** The song titles, for searching the list. */
    titles: text("titles").notNull().default(""),
    addedAt: integer("added_at", { mode: "timestamp_ms" }),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(now),
  },
  (t) => [index("library_albums_root_idx").on(t.rootFolder), index("library_albums_release_idx").on(t.releaseId)],
);

/** The music files of the library, with what their tags said when they were last read. */
export const libraryTracks = sqliteTable(
  "library_tracks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** Null: a loose file of no album, noted so that it is not read again. */
    albumId: integer("album_id").references(() => libraryAlbums.id, { onDelete: "cascade" }),
    path: text("path").notNull().unique(),
    size: integer("size").notNull().default(0),
    mtime: integer("mtime").notNull().default(0),
    /** `flac`, `mp3`, ...: by the content where the tags could be read, else by the name. */
    format: text("format").notNull(),
    /** Null: a format whose tags namarr does not read. */
    tags: text("tags_json", { mode: "json" }).$type<TagValues>(),
    damaged: integer("damaged", { mode: "boolean" }).notNull().default(false),
    embedded: integer("embedded", { mode: "boolean" }).notNull().default(false),
    /** Seconds; only asked for when the album is looked up. */
    duration: real("duration"),
    /** Where the album's release has this file; null: not on it, or no sure release. */
    disc: integer("disc"),
    position: integer("position"),
    /** The name the album format would give it; null: it is right, or nobody knows. */
    wrongTarget: text("wrong_target"),
  },
  (t) => [index("library_tracks_album_idx").on(t.albumId)],
);
