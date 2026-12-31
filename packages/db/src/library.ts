import type { FilmCollection, MediaInfo } from "@namarr/core";
import { and, asc, between, count, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, notInArray, or, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { OPEN } from "./repo.ts";
import type * as schema from "./schema.ts";
import {
  heardSegments,
  imdbRatings,
  introdbSegments,
  libraryChoices,
  libraryCollections,
  libraryEpisodes,
  libraryFiles,
  libraryKeeps,
  libraryKept,
  libraryTitles,
  omdbRatings,
  operations,
  quasarrDownloads,
  type SeriesProvider,
  type WishOf,
} from "./schema.ts";
import { moveProgress } from "./watch-progress.ts";

type AnyDb = BunSQLiteDatabase<typeof schema>;

export type LibraryTitleRow = typeof libraryTitles.$inferSelect;
export type LibraryEpisodeRow = typeof libraryEpisodes.$inferSelect;
export type LibraryFileRow = typeof libraryFiles.$inferSelect;
export type LibraryCollectionRow = typeof libraryCollections.$inferSelect;
export type QuasarrDownloadRow = typeof quasarrDownloads.$inferSelect & {
  /** The title looked for, where the library had none: a hint for the import, not a wish. */
  expected?: WishOf | null;
};

/** The one column holds a wish or what was looked for; only a wish may act like one. */
const asRow = (row: typeof quasarrDownloads.$inferSelect): QuasarrDownloadRow =>
  row.wish?.expected ? { ...row, wish: null, expected: row.wish } : row;
export type TitleOperationRow = typeof operations.$inferSelect;

export type UpsertLibraryTitleInput = {
  provider: SeriesProvider;
  externalId: string;
  kind: "movie" | "series";
  title: string;
  year?: number | null;
  poster?: string | null;
  imdbId?: string | null;
  tmdbId?: string | null;
  tvdbId?: string | null;
  order?: "aired" | "dvd" | "absolute";
  seasonsAsEntries?: boolean;
  rootFolder: string;
  /** Only for a new title: unset is now, null that it was there before anybody noted it. */
  addedAt?: Date | null;
};

export type UpsertLibraryFileInput = {
  titleId: number;
  path: string;
  size: number;
  season?: number | null;
  episode?: number | null;
  episodeEnd?: number | null;
  episodes?: string[] | null;
  quality?: string | null;
  edition?: string | null;
  part?: number | null;
  wrongTarget?: string | null;
  jobItemId?: number | null;
};

export type UpsertLibraryEpisodeInput = {
  season: number;
  episode: number;
  absolute?: number | null;
  title?: string | null;
  airDate?: string | null;
  runtime?: number | null;
  overview?: string | null;
  still?: string | null;
};

/** Raise when more is taken from a title's details, or from an episode list: rows of an earlier one are read once more. */
export const INFO_VERSION = 2;
export const EPISODES_VERSION = 2;

/** Inserts or updates a library title, preserving user ignore flags and external IDs when not provided. */
export function upsertLibraryTitle(db: AnyDb, input: UpsertLibraryTitleInput, now = new Date()): LibraryTitleRow {
  const existing = db
    .select()
    .from(libraryTitles)
    .where(
      and(eq(libraryTitles.provider, input.provider), eq(libraryTitles.kind, input.kind), eq(libraryTitles.externalId, input.externalId)),
    )
    .get();

  if (existing) {
    // Its trailer and rating are TMDB's to tell (film-info.server.ts)
    const askTmdb = existing.provider === "tvdb" && input.tmdbId && input.tmdbId !== existing.tmdbId;
    return db
      .update(libraryTitles)
      .set({
        title: input.title,
        year: input.year ?? existing.year,
        poster: input.poster ?? existing.poster,
        imdbId: input.imdbId ?? existing.imdbId,
        tmdbId: input.tmdbId ?? existing.tmdbId,
        tvdbId: input.tvdbId ?? existing.tvdbId,
        order: input.order ?? existing.order,
        seasonsAsEntries: input.seasonsAsEntries ?? existing.seasonsAsEntries,
        rootFolder: input.rootFolder,
        ...(askTmdb ? { infoAt: null } : {}),
        // The season posters are those of this TMDB ID and in this order
        ...((input.tmdbId && input.tmdbId !== existing.tmdbId) || (input.order && input.order !== existing.order)
          ? { seasonPosters: null }
          : {}),
        // Another TMDB ID may have a theme song where this one had none
        ...(input.tmdbId && input.tmdbId !== existing.tmdbId && existing.themeState === "none" ? { themeState: null } : {}),
        updatedAt: now,
      })
      .where(eq(libraryTitles.id, existing.id))
      .returning()
      .get();
  }

  return db
    .insert(libraryTitles)
    .values({
      provider: input.provider,
      externalId: input.externalId,
      kind: input.kind,
      title: input.title,
      year: input.year ?? null,
      poster: input.poster ?? null,
      imdbId: input.imdbId ?? null,
      tmdbId: input.tmdbId ?? null,
      tvdbId: input.tvdbId ?? null,
      order: input.order ?? "aired",
      seasonsAsEntries: input.seasonsAsEntries ?? false,
      rootFolder: input.rootFolder,
      addedAt: input.addedAt === undefined ? now : input.addedAt,
      updatedAt: now,
    })
    .returning()
    .get();
}

/** Replaces the episode list for a series while keeping per-episode `ignored` flags. */
export function syncLibraryEpisodes(db: AnyDb, titleId: number, episodes: UpsertLibraryEpisodeInput[], now = new Date()): void {
  db.transaction((tx) => {
    const existing = tx.select().from(libraryEpisodes).where(eq(libraryEpisodes.titleId, titleId)).all();
    const ignoredKeys = new Set(existing.filter((e) => e.ignored).map((e) => `${e.season}x${e.episode}`));
    const incomingKeys = new Set(episodes.map((e) => `${e.season}x${e.episode}`));

    for (const ep of episodes) {
      const ignored = ignoredKeys.has(`${ep.season}x${ep.episode}`);
      tx.insert(libraryEpisodes)
        .values({
          titleId,
          season: ep.season,
          episode: ep.episode,
          absolute: ep.absolute ?? null,
          title: ep.title ?? null,
          airDate: ep.airDate ?? null,
          runtime: ep.runtime ?? null,
          overview: ep.overview ?? null,
          still: ep.still ?? null,
          ignored,
        })
        .onConflictDoUpdate({
          target: [libraryEpisodes.titleId, libraryEpisodes.season, libraryEpisodes.episode],
          set: {
            absolute: ep.absolute ?? null,
            title: ep.title ?? null,
            airDate: ep.airDate ?? null,
            runtime: ep.runtime ?? null,
            overview: ep.overview ?? null,
            still: ep.still ?? null,
          },
        })
        .run();
    }

    const staleIds = existing.filter((e) => !incomingKeys.has(`${e.season}x${e.episode}`)).map((e) => e.id);
    if (staleIds.length) {
      tx.delete(libraryEpisodes).where(inArray(libraryEpisodes.id, staleIds)).run();
    }

    tx.update(libraryTitles)
      .set({ episodesRefreshedAt: now, episodesVersion: EPISODES_VERSION, updatedAt: now })
      .where(eq(libraryTitles.id, titleId))
      .run();
  });
}

export const setSeasonPosters = (db: AnyDb, titleId: number, seasonPosters: Record<number, string> | null): void =>
  void db.update(libraryTitles).set({ seasonPosters }).where(eq(libraryTitles.id, titleId)).run();

/** Notes what the stored episode list holds; null: it is to be read again. */
export const setEpisodesVersion = (db: AnyDb, titleId: number, episodesVersion: number | null): void =>
  void db.update(libraryTitles).set({ episodesVersion }).where(eq(libraryTitles.id, titleId)).run();

type Numbered = { season?: number | null; episode?: number | null; episodeEnd?: number | null; episodes?: string[] | null };

export const episodesOfFile = (f: Numbered): string[] => {
  if (f.episodes) return f.episodes;
  if (f.season == null || f.episode == null) return [];
  const out: string[] = [];
  for (let e = f.episode; e <= (f.episodeEnd ?? f.episode); e++) out.push(`${f.season}x${e}`);
  return out;
};

export const seasonsOfFile = (f: Numbered): number[] => [
  ...new Set(f.episodes?.map((e) => Number(e.split("x")[0])) ?? (f.season == null ? [] : [f.season])),
];

/** The titles the source has now, for episodes the library knows. Nothing else of them changes. */
export function setEpisodeTitles(db: AnyDb, titleId: number, episodes: { season: number; episode: number; title?: string }[]): void {
  for (const e of episodes) {
    if (!e.title) continue;
    db.update(libraryEpisodes)
      .set({ title: e.title })
      .where(and(eq(libraryEpisodes.titleId, titleId), eq(libraryEpisodes.season, e.season), eq(libraryEpisodes.episode, e.episode)))
      .run();
  }
}

/**
 * A file of a film or a season that had been deleted on purpose is there again: it is wanted, and missed when it
 * goes another way.
 */
function wantedAgain(db: AnyDb, titleId: number, file: Numbered): void {
  const deletions = db
    .select({ id: operations.id, restore: operations.restore })
    .from(operations)
    .where(and(eq(operations.action, "delete"), isNull(operations.undoneAt)))
    .all();
  if (!deletions.length) return;
  const title = db.select().from(libraryTitles).where(eq(libraryTitles.id, titleId)).get();
  if (!title) return;
  const seasons = new Set(seasonsOfFile(file));
  for (const { id, restore } of deletions) {
    if (!restore || restore.wanted || restore.title.kind !== title.kind) continue;
    const same =
      (restore.title.provider === title.provider && restore.title.externalId === title.externalId) ||
      (title.kind === "movie" && Boolean(title.tmdbId) && restore.title.tmdbId === title.tmdbId);
    if (!same || (title.kind === "series" && !seasonsOfFile(restore.file).some((s) => seasons.has(s)))) continue;
    db.update(operations)
      .set({ restore: { ...restore, wanted: true } })
      .where(eq(operations.id, id))
      .run();
  }
}

/** Upserts a file in the persistent library (keyed by path). */
export function upsertLibraryFile(db: AnyDb, input: UpsertLibraryFileInput, now = new Date()): LibraryFileRow {
  if (!getLibraryFileByPath(db, input.path)) wantedAgain(db, input.titleId, input);
  return db
    .insert(libraryFiles)
    .values({
      titleId: input.titleId,
      path: input.path,
      size: input.size,
      season: input.season ?? null,
      episode: input.episode ?? null,
      episodeEnd: input.episodeEnd ?? null,
      episodes: input.episodes ?? null,
      quality: input.quality ?? null,
      edition: input.edition ?? null,
      part: input.part ?? null,
      wrongTarget: input.wrongTarget ?? null,
      jobItemId: input.jobItemId ?? null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: libraryFiles.path,
      set: {
        titleId: input.titleId,
        size: input.size,
        season: input.season ?? null,
        episode: input.episode ?? null,
        episodeEnd: input.episodeEnd ?? null,
        episodes: input.episodes ?? null,
        quality: input.quality ?? null,
        edition: input.edition ?? null,
        part: input.part ?? null,
        wrongTarget: input.wrongTarget ?? null,
        jobItemId: input.jobItemId ?? null,
        updatedAt: now,
      },
    })
    .returning()
    .get();
}

/** The entry of a file that was taken out a moment ago, as it was; its title is still there. */
export const putBackLibraryFile = (db: AnyDb, row: LibraryFileRow): void =>
  void db.insert(libraryFiles).values(row).onConflictDoNothing().run();

/** Removes a file from the persistent library by path and drops its title if no files remain. */
export function removeLibraryFileByPath(db: AnyDb, filePath: string): void {
  db.transaction((tx) => {
    const existing = tx.select().from(libraryFiles).where(eq(libraryFiles.path, filePath)).get();
    if (!existing) return;
    tx.delete(libraryFiles).where(eq(libraryFiles.id, existing.id)).run();
    const remaining = tx.select({ id: libraryFiles.id }).from(libraryFiles).where(eq(libraryFiles.titleId, existing.titleId)).get();
    if (!remaining) {
      tx.delete(libraryTitles).where(eq(libraryTitles.id, existing.titleId)).run();
    }
  });
}

/** Moves a tracked library file back to another path inside the library (e.g. on undo), preserving the title. */
export function moveLibraryFilePath(db: AnyDb, oldPath: string, newPath: string, wrongTarget: string | null = null): boolean {
  const existing = db.select().from(libraryFiles).where(eq(libraryFiles.path, oldPath)).get();
  if (!existing) return false;
  db.update(libraryFiles).set({ path: newPath, wrongTarget, updatedAt: new Date() }).where(eq(libraryFiles.id, existing.id)).run();
  return true;
}

/** The titles with a file somewhere below this folder. */
export function titlesBelow(db: AnyDb, folder: string): Pick<LibraryTitleRow, "provider" | "kind" | "externalId">[] {
  const prefix = folder.endsWith("/") ? folder : `${folder}/`;
  // What begins with "folder/" sorts before "folder0" ("0" follows "/"): found by the index on the path, not by
  // reading every file, which counts when this is asked for thousands of folders
  return db
    .selectDistinct({ provider: libraryTitles.provider, kind: libraryTitles.kind, externalId: libraryTitles.externalId })
    .from(libraryFiles)
    .innerJoin(libraryTitles, eq(libraryFiles.titleId, libraryTitles.id))
    .where(and(gte(libraryFiles.path, prefix), lt(libraryFiles.path, `${prefix.slice(0, -1)}0`)))
    .all();
}

/**
 * Removes files whose path lies under `rootFolder` that are no longer in `presentPaths`, and drops
 * any titles that have no remaining files. Files of the same title in other library folders stay untouched.
 */
export function pruneLibraryFolder(db: AnyDb, rootFolder: string, presentPaths: Set<string>): void {
  const root = rootFolder.replace(/\/+$/, "");
  db.transaction((tx) => {
    const allFiles = tx.select().from(libraryFiles).all();
    const inRoot = allFiles.filter((f) => f.path === root || f.path.startsWith(`${root}/`));
    const gone = inRoot.filter((f) => !presentPaths.has(f.path));
    if (!gone.length) return;
    const affectedTitleIds = [...new Set(gone.map((f) => f.titleId))];
    tx.delete(libraryFiles)
      .where(
        inArray(
          libraryFiles.id,
          gone.map((f) => f.id),
        ),
      )
      .run();

    const remainingTitleIds = new Set(
      tx
        .select({ titleId: libraryFiles.titleId })
        .from(libraryFiles)
        .where(inArray(libraryFiles.titleId, affectedTitleIds))
        .all()
        .map((r) => r.titleId),
    );
    const emptyTitles = affectedTitleIds.filter((id) => !remainingTitleIds.has(id));
    if (emptyTitles.length) tx.delete(libraryTitles).where(inArray(libraryTitles.id, emptyTitles)).run();
  });
}

export function listLibraryTitles(db: AnyDb): LibraryTitleRow[] {
  return db.select().from(libraryTitles).orderBy(asc(libraryTitles.title)).all();
}

export const listLibraryTitlesByIds = (db: AnyDb, ids: number[]): LibraryTitleRow[] =>
  db.select().from(libraryTitles).where(inArray(libraryTitles.id, ids)).all();

export function getLibraryTitle(db: AnyDb, id: number): LibraryTitleRow | undefined {
  return db.select().from(libraryTitles).where(eq(libraryTitles.id, id)).get();
}

export function listLibraryEpisodes(db: AnyDb, titleId?: number): LibraryEpisodeRow[] {
  if (titleId !== undefined) {
    return db
      .select()
      .from(libraryEpisodes)
      .where(eq(libraryEpisodes.titleId, titleId))
      .orderBy(asc(libraryEpisodes.season), asc(libraryEpisodes.episode))
      .all();
  }
  return db
    .select()
    .from(libraryEpisodes)
    .orderBy(asc(libraryEpisodes.titleId), asc(libraryEpisodes.season), asc(libraryEpisodes.episode))
    .all();
}

export function listLibraryFiles(db: AnyDb, titleId?: number): LibraryFileRow[] {
  if (titleId !== undefined) {
    return db.select().from(libraryFiles).where(eq(libraryFiles.titleId, titleId)).orderBy(asc(libraryFiles.path)).all();
  }
  return db.select().from(libraryFiles).orderBy(asc(libraryFiles.titleId), asc(libraryFiles.path)).all();
}

/** Of every file only what the list of the API needs: the media details of thousands of files stay where they are. */
export function listLibraryFileRefs(db: AnyDb) {
  return db
    .select({
      titleId: libraryFiles.titleId,
      path: libraryFiles.path,
      quality: libraryFiles.quality,
      resolution: sql<string | null>`json_extract(${libraryFiles.media}, '$.resolution')`,
      season: libraryFiles.season,
      episode: libraryFiles.episode,
      episodeEnd: libraryFiles.episodeEnd,
      episodes: libraryFiles.episodes,
      mtime: sql<number | null>`json_extract(${libraryFiles.media}, '$.mtime')`,
      updatedAt: libraryFiles.updatedAt,
    })
    .from(libraryFiles)
    .all();
}

export function getLibraryFileById(db: AnyDb, id: number): LibraryFileRow | undefined {
  return db.select().from(libraryFiles).where(eq(libraryFiles.id, id)).get();
}

export const getLibraryFileByPath = (db: AnyDb, filePath: string): LibraryFileRow | undefined =>
  db.select().from(libraryFiles).where(eq(libraryFiles.path, filePath)).get();

export function getLibraryFileByJobItem(db: AnyDb, jobItemId: number): LibraryFileRow | undefined {
  return db.select().from(libraryFiles).where(eq(libraryFiles.jobItemId, jobItemId)).get();
}

/** Notes what a file holds, unless it was moved or replaced in the library meanwhile. */
export function setFileMedia(
  db: AnyDb,
  file: Pick<LibraryFileRow, "id" | "path">,
  media: MediaInfo | null,
  sidecars: string[] | null,
): void {
  db.update(libraryFiles)
    .set({ media, sidecars })
    .where(and(eq(libraryFiles.id, file.id), eq(libraryFiles.path, file.path)))
    .run();
}

/** The size of a file whose content was written anew. */
export function setFileSize(db: AnyDb, path: string, size: number): LibraryFileRow | undefined {
  return db.update(libraryFiles).set({ size, updatedAt: new Date() }).where(eq(libraryFiles.path, path)).returning().get();
}

/** Notes what the source says about a movie, unless it was given another title meanwhile. */
export function setMovieDetails(
  db: AnyDb,
  title: Pick<LibraryTitleRow, "id" | "externalId">,
  { imdbId, ...details }: { runtime: number | null; collectionId: string | null; tmdbId: string | null; imdbId?: string },
  now = new Date(),
): void {
  db.update(libraryTitles)
    .set({
      ...details,
      ...(imdbId ? { imdbId } : {}),
      detailsRefreshedAt: now,
      // With another TMDB ID, TMDB is asked for a TheTVDB film's trailer and rating (film-info.server.ts)
      infoAt: sql`iif(${libraryTitles.provider} = 'tvdb' and ${libraryTitles.tmdbId} is not ${details.tmdbId}, null, ${libraryTitles.infoAt})`,
    })
    .where(and(eq(libraryTitles.id, title.id), eq(libraryTitles.externalId, title.externalId)))
    .run();
}

export function saveCollection(db: AnyDb, c: FilmCollection, now = new Date()): void {
  const values = { name: c.name, poster: c.poster ?? null, parts: c.parts, refreshedAt: now };
  db.insert(libraryCollections)
    .values({ id: c.id, ...values })
    .onConflictDoUpdate({ target: libraryCollections.id, set: values })
    .run();
}

export function listCollections(db: AnyDb): LibraryCollectionRow[] {
  return db.select().from(libraryCollections).orderBy(asc(libraryCollections.name)).all();
}

export function setCollectionIgnored(db: AnyDb, id: string, ignored: boolean): void {
  db.update(libraryCollections).set({ ignored }).where(eq(libraryCollections.id, id)).run();
}

export function setTitleIgnored(db: AnyDb, id: number, ignored: boolean): LibraryTitleRow | undefined {
  return db.update(libraryTitles).set({ ignored, updatedAt: new Date() }).where(eq(libraryTitles.id, id)).returning().get();
}

export function setSeasonIgnored(db: AnyDb, titleId: number, season: number, ignored: boolean): LibraryTitleRow | undefined {
  const row = getLibraryTitle(db, titleId);
  if (!row) return undefined;
  const set = new Set(row.ignoredSeasons ?? []);
  if (ignored) set.add(season);
  else set.delete(season);
  const next = [...set].sort((a, b) => a - b);
  return db
    .update(libraryTitles)
    .set({ ignoredSeasons: next, updatedAt: new Date() })
    .where(eq(libraryTitles.id, titleId))
    .returning()
    .get();
}

export function setEpisodeIgnored(db: AnyDb, titleId: number, season: number, episode: number, ignored: boolean): void {
  db.update(libraryEpisodes)
    .set({ ignored })
    .where(and(eq(libraryEpisodes.titleId, titleId), eq(libraryEpisodes.season, season), eq(libraryEpisodes.episode, episode)))
    .run();
}

export function setTitleArtwork(
  db: AnyDb,
  id: number,
  patch: { poster?: string | null; backdrop?: string | null },
): LibraryTitleRow | undefined {
  const values: Partial<typeof libraryTitles.$inferInsert> = { updatedAt: new Date() };
  if (patch.poster !== undefined) values.poster = patch.poster;
  if (patch.backdrop !== undefined) values.backdrop = patch.backdrop;
  return db.update(libraryTitles).set(values).where(eq(libraryTitles.id, id)).returning().get();
}

export type ReassignLibraryTitleInput = {
  provider: SeriesProvider;
  externalId: string;
  title: string;
  year?: number | null;
  poster?: string | null;
  backdrop?: string | null;
  imdbId?: string | null;
  tmdbId?: string | null;
  tvdbId?: string | null;
};

/**
 * Reassigns a library title to another metadata match. If a title row for the target
 * `(provider, kind, externalId)` already exists, merges the files into that row and removes the old one.
 */
export function reassignLibraryTitle(db: AnyDb, id: number, next: ReassignLibraryTitleInput): LibraryTitleRow | undefined {
  return db.transaction((tx) => {
    const current = tx.select().from(libraryTitles).where(eq(libraryTitles.id, id)).get();
    if (!current) return undefined;
    // Genres and plot belong to the old match
    if (next.provider !== current.provider || next.externalId !== current.externalId)
      tx.update(libraryTitles)
        .set({ genres: null, overview: null, trailerUrl: null, tmdbRating: null, tmdbVotes: null, infoAt: null })
        .where(eq(libraryTitles.id, id))
        .run();
    // What is kept or chosen goes with the title
    // "Can go" and "later" were said of the old match; only what is kept moves along
    if (next.provider !== current.provider || next.externalId !== current.externalId) {
      tx.delete(libraryChoices)
        .where(
          and(
            ne(libraryChoices.choice, "keep"),
            eq(libraryChoices.kind, current.kind),
            or(
              and(eq(libraryChoices.provider, current.provider), eq(libraryChoices.externalId, current.externalId)),
              and(eq(libraryChoices.provider, next.provider), eq(libraryChoices.externalId, next.externalId)),
            ),
          ),
        )
        .run();
      tx.update(libraryChoices)
        .set({ provider: next.provider, externalId: next.externalId, before: null })
        .where(
          and(
            eq(libraryChoices.provider, current.provider),
            eq(libraryChoices.kind, current.kind),
            eq(libraryChoices.externalId, current.externalId),
            sql`not exists (select 1 from ${libraryChoices} k where k.provider = ${next.provider} and k.kind = ${current.kind} and k.external_id = ${next.externalId} and k.season = ${libraryChoices.season})`,
          ),
        )
        .run();
    }
    tx.update(libraryKeeps)
      .set({ provider: next.provider, externalId: next.externalId, title: next.title })
      .where(
        and(
          eq(libraryKeeps.provider, current.provider),
          eq(libraryKeeps.kind, current.kind),
          eq(libraryKeeps.externalId, current.externalId),
          sql`not exists (select 1 from ${libraryKeeps} k where k.provider = ${next.provider} and k.kind = ${current.kind} and k.external_id = ${next.externalId} and k.season = ${libraryKeeps.season})`,
        ),
      )
      .run();
    // And what "could be better" leaves alone
    tx.update(libraryKept)
      .set({ provider: next.provider, externalId: next.externalId })
      .where(
        and(
          eq(libraryKept.provider, current.provider),
          eq(libraryKept.kind, current.kind),
          eq(libraryKept.externalId, current.externalId),
          sql`not exists (select 1 from ${libraryKept} k where k.provider = ${next.provider} and k.kind = ${current.kind} and k.external_id = ${next.externalId} and k.season = ${libraryKept.season})`,
        ),
      )
      .run();
    const collision = tx
      .select()
      .from(libraryTitles)
      .where(
        and(eq(libraryTitles.provider, next.provider), eq(libraryTitles.kind, current.kind), eq(libraryTitles.externalId, next.externalId)),
      )
      .get();

    if (collision && collision.id !== current.id) {
      tx.update(libraryFiles).set({ titleId: collision.id, updatedAt: new Date() }).where(eq(libraryFiles.titleId, current.id)).run();
      moveProgress(tx, current.id, collision.id);
      tx.delete(libraryTitles).where(eq(libraryTitles.id, current.id)).run();
      return tx
        .update(libraryTitles)
        .set({
          title: next.title,
          year: next.year ?? collision.year,
          poster: next.poster ?? collision.poster,
          backdrop: next.backdrop ?? collision.backdrop,
          imdbId: next.imdbId ?? collision.imdbId,
          tmdbId: next.tmdbId ?? collision.tmdbId,
          tvdbId: next.tvdbId ?? collision.tvdbId,
          seasonPosters: null,
          // The earlier of the two: it was here since then. Not known means before anybody noted it
          addedAt: collision.addedAt && current.addedAt ? new Date(Math.min(collision.addedAt.getTime(), current.addedAt.getTime())) : null,
          updatedAt: new Date(),
        })
        .where(eq(libraryTitles.id, collision.id))
        .returning()
        .get();
    }

    tx.delete(libraryEpisodes).where(eq(libraryEpisodes.titleId, current.id)).run();
    return tx
      .update(libraryTitles)
      .set({
        provider: next.provider,
        externalId: next.externalId,
        title: next.title,
        year: next.year ?? null,
        poster: next.poster ?? null,
        backdrop: next.backdrop ?? null,
        imdbId: next.imdbId ?? null,
        tmdbId: next.tmdbId ?? null,
        tvdbId: next.tvdbId ?? null,
        seasonPosters: null,
        episodesRefreshedAt: null,
        runtime: null,
        collectionId: null,
        detailsRefreshedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(libraryTitles.id, current.id))
      .returning()
      .get();
  });
}

/** Recent file operations whose fromPath or toPath matches one of the given paths. */
export function listOperationsForPaths(db: AnyDb, paths: string[], limit = 25): TitleOperationRow[] {
  if (paths.length === 0) return [];
  return db
    .select()
    .from(operations)
    .where(
      and(
        or(inArray(operations.fromPath, paths), inArray(operations.toPath, paths)),
        // Not the ones that are only noted
        or(isNull(operations.undoneAt), ne(operations.undoneAt, OPEN)),
      ),
    )
    .orderBy(desc(operations.executedAt), desc(operations.id))
    .limit(limit)
    .all();
}

/** Series with an episode that airs after `day`: more will come. */
export const titlesWithEpisodesAfter = (db: AnyDb, day: string): Set<number> =>
  new Set(
    db
      .selectDistinct({ id: libraryEpisodes.titleId })
      .from(libraryEpisodes)
      .where(gt(libraryEpisodes.airDate, day))
      .all()
      .map((r) => r.id),
  );

export type LibraryKeepRow = typeof libraryKeeps.$inferSelect;
export type LibraryKeepKey = Pick<LibraryKeepRow, "provider" | "kind" | "externalId" | "season">;

export const listKeeps = (db: AnyDb): LibraryKeepRow[] => db.select().from(libraryKeeps).orderBy(asc(libraryKeeps.title)).all();

export const addKeep = (db: AnyDb, keep: LibraryKeepKey & { title: string }): void =>
  void db.insert(libraryKeeps).values(keep).onConflictDoNothing().run();

const sameUnit = (table: typeof libraryKeeps | typeof libraryChoices, k: LibraryKeepKey) =>
  and(eq(table.provider, k.provider), eq(table.kind, k.kind), eq(table.externalId, k.externalId), eq(table.season, k.season));

/** Taken back: the choice made while sorting out goes with it. */
export const removeKeep = (db: AnyDb, k: LibraryKeepKey): void =>
  db.transaction((tx) => {
    tx.delete(libraryKeeps).where(sameUnit(libraryKeeps, k)).run();
    tx.delete(libraryChoices)
      .where(and(sameUnit(libraryChoices, k), eq(libraryChoices.choice, "keep")))
      .run();
  });

/** How many titles a video was asked for since then. */
export function countThemeFetches(db: AnyDb, since: Date): number {
  const asked = and(ne(libraryTitles.themeState, "none"), gt(libraryTitles.themeAt, since));
  return db.select({ n: count() }).from(libraryTitles).where(asked).get()!.n;
}

export function setThemeState(db: AnyDb, id: number, themeState: NonNullable<LibraryTitleRow["themeState"]>, themeAt: Date): void {
  db.update(libraryTitles).set({ themeState, themeAt }).where(eq(libraryTitles.id, id)).run();
}

export function setFilmInfo(
  db: AnyDb,
  title: Pick<LibraryTitleRow, "id" | "externalId">,
  info: {
    genres?: string[];
    overview?: string;
    backdrop?: string;
    imdbId?: string;
    language?: string;
    /** Null: the source has none. Left out: not known, what is stored stays. */
    trailerUrl?: string | null;
    /** TMDB's rating, never another source's. Null and left out as with the trailer. */
    tmdb?: { rating: number; votes: number } | null;
    /** Something could not be asked: the title is not noted as done, and asked once more. */
    incomplete?: boolean;
  },
  now = new Date(),
): void {
  db.update(libraryTitles)
    .set({
      genres: info.genres ?? [],
      overview: info.overview ?? null,
      ...(info.imdbId ? { imdbId: info.imdbId } : {}),
      // Never over a picture that is there: the user may have chosen it
      ...(info.backdrop ? { backdrop: sql`coalesce(${libraryTitles.backdrop}, ${info.backdrop})` } : {}),
      ...(info.trailerUrl !== undefined ? { trailerUrl: info.trailerUrl } : {}),
      ...(info.tmdb !== undefined ? { tmdbRating: info.tmdb?.rating ?? null, tmdbVotes: info.tmdb?.votes ?? null } : {}),
      // Incomplete: not this version, so it stays due. Language and time are noted, or the episodes would be due too
      infoVersion: info.incomplete ? sql`nullif(${libraryTitles.infoVersion}, ${INFO_VERSION})` : INFO_VERSION,
      infoLanguage: info.language ?? null,
      infoAt: now,
    })
    .where(and(eq(libraryTitles.id, title.id), eq(libraryTitles.externalId, title.externalId)))
    .run();
}

export type ImdbRating = typeof imdbRatings.$inferSelect;

export const getImdbRating = (db: AnyDb, imdbId: string): ImdbRating | undefined =>
  db.select().from(imdbRatings).where(eq(imdbRatings.imdbId, imdbId)).get();

export const listImdbRatings = (db: AnyDb): ImdbRating[] => db.select().from(imdbRatings).all();

/** A whole download at once: what was not asked for this time goes. */
export function replaceImdbRatings(db: AnyDb, rows: ImdbRating[]): void {
  db.transaction((tx) => {
    tx.delete(imdbRatings).run();
    for (let i = 0; i < rows.length; i += 500)
      tx.insert(imdbRatings)
        .values(rows.slice(i, i + 500))
        .onConflictDoNothing()
        .run();
  });
}

export type IntroDbSegmentRow = typeof introdbSegments.$inferSelect;

export const listIntroDbSegments = (db: AnyDb, imdbId?: string): IntroDbSegmentRow[] =>
  db
    .select()
    .from(introdbSegments)
    .where(imdbId === undefined ? undefined : eq(introdbSegments.imdbId, imdbId))
    .all();

export const listIntroDbTitles = (db: AnyDb): string[] =>
  db
    .selectDistinct({ imdbId: introdbSegments.imdbId })
    .from(introdbSegments)
    .all()
    .map((r) => r.imdbId);

/** A whole download at once: what was not asked for this time goes. */
export function replaceIntroDbSegments(db: AnyDb, rows: IntroDbSegmentRow[]): void {
  db.transaction((tx) => {
    tx.delete(introdbSegments).run();
    for (let i = 0; i < rows.length; i += 500)
      tx.insert(introdbSegments)
        .values(rows.slice(i, i + 500))
        .run();
  });
}

export type HeardSegmentsRow = typeof heardSegments.$inferSelect;

/** A millisecond off is the same file: a copy sets the time cut to the millisecond, the key is rounded. */
export const getHeardSegments = (db: AnyDb, size: number, mtime: number): HeardSegmentsRow | undefined =>
  db
    .select()
    .from(heardSegments)
    .where(and(eq(heardSegments.size, size), between(heardSegments.mtime, mtime, mtime + 1)))
    .orderBy(sql`abs(${heardSegments.mtime} - ${mtime})`)
    .get();

export const saveHeardSegments = (db: AnyDb, row: HeardSegmentsRow): void =>
  void db
    .insert(heardSegments)
    .values(row)
    .onConflictDoUpdate({ target: [heardSegments.size, heardSegments.mtime], set: { intro: row.intro, credits: row.credits } })
    .run();

export type OmdbRating = typeof omdbRatings.$inferSelect;

export const getOmdbRating = (db: AnyDb, imdbId: string): OmdbRating | undefined =>
  db.select().from(omdbRatings).where(eq(omdbRatings.imdbId, imdbId)).get();

export const listOmdbRatings = (db: AnyDb): OmdbRating[] => db.select().from(omdbRatings).all();

export function saveOmdbRating(db: AnyDb, row: OmdbRating): void {
  db.insert(omdbRatings).values(row).onConflictDoUpdate({ target: omdbRatings.imdbId, set: row }).run();
}

export type UpcomingEpisodeRow = {
  titleId: number;
  seriesTitle: string;
  seriesYear: number | null;
  poster: string | null;
  season: number;
  episode: number;
  episodeTitle: string | null;
  airDate: string;
};

/** Episodes of non-ignored series/seasons/episodes strictly after `todayIso` (`YYYY-MM-DD`), up to and including `until`. */
export function listUpcomingEpisodes(db: AnyDb, todayIso: string, limit = 100, until?: string): UpcomingEpisodeRow[] {
  const rows = db
    .select({
      titleId: libraryTitles.id,
      seriesTitle: libraryTitles.title,
      seriesYear: libraryTitles.year,
      poster: libraryTitles.poster,
      ignoredSeasons: libraryTitles.ignoredSeasons,
      season: libraryEpisodes.season,
      episode: libraryEpisodes.episode,
      episodeTitle: libraryEpisodes.title,
      airDate: libraryEpisodes.airDate,
    })
    .from(libraryEpisodes)
    .innerJoin(libraryTitles, eq(libraryEpisodes.titleId, libraryTitles.id))
    .where(
      and(
        eq(libraryTitles.kind, "series"),
        eq(libraryTitles.ignored, false),
        eq(libraryEpisodes.ignored, false),
        gt(libraryEpisodes.season, 0),
        gt(libraryEpisodes.airDate, todayIso),
        until ? lte(libraryEpisodes.airDate, until) : undefined,
      ),
    )
    .orderBy(asc(libraryEpisodes.airDate), asc(libraryTitles.title), asc(libraryEpisodes.season), asc(libraryEpisodes.episode))
    .all();

  const out: UpcomingEpisodeRow[] = [];
  for (const r of rows) {
    if (!r.airDate) continue;
    if ((r.ignoredSeasons ?? []).includes(r.season)) continue;
    out.push({
      titleId: r.titleId,
      seriesTitle: r.seriesTitle,
      seriesYear: r.seriesYear,
      poster: r.poster,
      season: r.season,
      episode: r.episode,
      episodeTitle: r.episodeTitle,
      airDate: r.airDate,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Series whose episode list has not been refreshed since `olderThan` (for periodic refresh of running series). */
export function listSeriesDueForRefresh(db: AnyDb, olderThan: Date, limit = 10): LibraryTitleRow[] {
  return db
    .select()
    .from(libraryTitles)
    .where(and(eq(libraryTitles.kind, "series"), eq(libraryTitles.ignored, false)))
    .orderBy(asc(libraryTitles.episodesRefreshedAt))
    .all()
    .filter((t) => !t.episodesRefreshedAt || t.episodesRefreshedAt <= olderThan)
    .slice(0, limit);
}

// ---------- left as they are ----------

export type KeptRow = typeof libraryKept.$inferSelect;

export const listKept = (db: AnyDb): KeptRow[] => db.select().from(libraryKept).all();

export function setKept(db: AnyDb, row: KeptRow, kept: boolean): void {
  if (kept) db.insert(libraryKept).values(row).onConflictDoNothing().run();
  else
    db.delete(libraryKept)
      .where(
        and(
          eq(libraryKept.provider, row.provider),
          eq(libraryKept.kind, row.kind),
          eq(libraryKept.externalId, row.externalId),
          eq(libraryKept.season, row.season),
        ),
      )
      .run();
}

// ---------- Quasarr downloads ----------

export function upsertQuasarrDownload(
  db: AnyDb,
  row: {
    id: string;
    releaseId: string;
    title: string;
    category: string;
    titleId?: number | null;
    season?: number | null;
    episode?: number | null;
    state: string;
    stage?: string | null;
    progressPercent?: number | null;
    interactionUrl?: string | null;
    outputPath?: string | null;
    importReady?: boolean;
    importedJobId?: number | null;
    error?: string | null;
    /** True: asked for in "could be better", for the title of `titleId`. A row's own value changes nothing. */
    wish?: boolean | WishOf | null;
    /** The title looked for, where the library has none (`expected` of the row). */
    expected?: WishOf | null;
  },
  now = new Date(),
): QuasarrDownloadRow {
  const title = row.wish === true && row.titleId ? getLibraryTitle(db, row.titleId) : undefined;
  const wish = title
    ? {
        provider: title.provider,
        externalId: title.externalId,
        kind: title.kind,
        title: title.title,
        year: title.year,
        imdbId: title.imdbId,
      }
    : null;
  // Loaded again by a click after it was taken off the list: a new download, and it is shown again
  const again = row.wish === false && getQuasarrDownload(db, row.id)?.wish?.unlisted;
  const stored = wish ?? (row.expected ? { ...row.expected, expected: true } : null);
  const saved = db
    .insert(quasarrDownloads)
    .values({
      id: row.id,
      releaseId: row.releaseId,
      title: row.title,
      category: row.category,
      titleId: row.titleId ?? null,
      season: row.season ?? null,
      episode: row.episode ?? null,
      state: row.state,
      stage: row.stage ?? null,
      progressPercent: row.progressPercent ?? null,
      interactionUrl: row.interactionUrl ?? null,
      outputPath: row.outputPath ?? null,
      importReady: row.importReady ?? false,
      importedJobId: row.importedJobId ?? null,
      error: row.error ?? null,
      wish: stored,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: quasarrDownloads.id,
      set: {
        state: row.state,
        stage: row.stage ?? null,
        progressPercent: row.progressPercent ?? null,
        interactionUrl: row.interactionUrl ?? null,
        outputPath: row.outputPath ?? null,
        importReady: row.importReady ?? false,
        ...(row.importedJobId !== undefined ? { importedJobId: row.importedJobId } : {}),
        // A click in the list turns a download into a wish; the polls leave it as it is
        ...(stored ? { wish: stored } : {}),
        ...(again ? { wish: stored, importedJobId: null } : {}),
        error: row.error ?? null,
        updatedAt: now,
      },
    })
    .returning()
    .get();
  return asRow(saved);
}

/** What the page lists; `all`: also what was taken off the list and is only remembered. */
export function listQuasarrDownloads(db: AnyDb, { all = false } = {}): QuasarrDownloadRow[] {
  const rows = db.select().from(quasarrDownloads).orderBy(desc(quasarrDownloads.createdAt)).all().map(asRow);
  return all ? rows : rows.filter((r) => !r.wish?.unlisted);
}

export function listActiveQuasarrDownloads(db: AnyDb): QuasarrDownloadRow[] {
  return db
    .select()
    .from(quasarrDownloads)
    .where(and(isNull(quasarrDownloads.importedJobId), notInArray(quasarrDownloads.state, ["removed"])))
    .orderBy(desc(quasarrDownloads.createdAt))
    .all()
    .map(asRow);
}

export function getQuasarrDownload(db: AnyDb, id: string): QuasarrDownloadRow | undefined {
  const row = db.select().from(quasarrDownloads).where(eq(quasarrDownloads.id, id)).get();
  return row && asRow(row);
}

export function markQuasarrDownloadImported(db: AnyDb, id: string, jobId: number): void {
  db.update(quasarrDownloads).set({ importedJobId: jobId, error: null, updatedAt: new Date() }).where(eq(quasarrDownloads.id, id)).run();
}

export function unlistQuasarrWish(db: AnyDb, id: string): void {
  const wish = getQuasarrDownload(db, id)?.wish;
  if (!wish) return;
  db.update(quasarrDownloads)
    // "removed": nothing polls or imports it, and watch folders do not wait for it
    .set({ wish: { ...wish, dismissed: true, unlisted: true }, state: "removed", importReady: false, updatedAt: new Date() })
    .where(eq(quasarrDownloads.id, id))
    .run();
}

/**
 * The user is done comparing: the download and its files stay as they are. It stays marked as a wish, so that it
 * never runs by itself.
 */
export function dismissQuasarrWish(db: AnyDb, id: string): void {
  const wish = getQuasarrDownload(db, id)?.wish;
  if (!wish) return;
  db.update(quasarrDownloads)
    .set({ wish: { ...wish, dismissed: true }, updatedAt: new Date() })
    .where(eq(quasarrDownloads.id, id))
    .run();
}

export function deleteQuasarrDownloadRow(db: AnyDb, id: string): void {
  db.delete(quasarrDownloads).where(eq(quasarrDownloads.id, id)).run();
}

/** Whether any active (not-yet-imported) Quasarr download owns `filePath` (prevents watch folders from taking it twice). */
export function isQuasarrManagedPath(db: AnyDb, filePath: string, mapFn: (p: string) => string = (p) => p): boolean {
  const rows = db
    .select({ outputPath: quasarrDownloads.outputPath })
    .from(quasarrDownloads)
    .where(and(isNull(quasarrDownloads.importedJobId), notInArray(quasarrDownloads.state, ["failed", "removed"])))
    .all();
  for (const r of rows) {
    if (!r.outputPath) continue;
    const mapped = mapFn(r.outputPath).replace(/\/+$/, "");
    if (!mapped) continue;
    if (filePath === mapped || filePath.startsWith(`${mapped}/`)) return true;
  }
  return false;
}

/** The newest files of the library with their titles, for showing what a naming format makes of them. */
export function recentLibraryFiles(
  db: AnyDb,
  kind: "movie" | "series",
  limit: number,
  options: { multi?: boolean } = {},
): { file: LibraryFileRow; title: LibraryTitleRow }[] {
  return db
    .select({ file: libraryFiles, title: libraryTitles })
    .from(libraryFiles)
    .innerJoin(libraryTitles, eq(libraryFiles.titleId, libraryTitles.id))
    .where(and(eq(libraryTitles.kind, kind), options.multi ? isNotNull(libraryFiles.episodeEnd) : undefined))
    .orderBy(desc(libraryFiles.id))
    .limit(limit)
    .all();
}
