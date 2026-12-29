/** The albums of the music library and their files (`library_albums`, `library_tracks`). */
import { and, asc, eq, getTableColumns, inArray, notInArray, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import type * as schema from "./schema.ts";
import { libraryAlbums, libraryMusicFolders, libraryTracks } from "./schema.ts";

type AnyDb = BunSQLiteDatabase<typeof schema>;

export type LibraryAlbumRow = typeof libraryAlbums.$inferSelect;
export type LibraryTrackRow = typeof libraryTracks.$inferSelect;
export type MusicFolderRow = typeof libraryMusicFolders.$inferSelect;

/** Without the releases: whole tracklists, which no list needs. */
export type LibraryAlbumListRow = Omit<LibraryAlbumRow, "release">;

const { release: _release, ...listed } = getTableColumns(libraryAlbums);

export const listAlbums = (db: AnyDb, roots: string[]): LibraryAlbumListRow[] =>
  db.select(listed).from(libraryAlbums).where(inArray(libraryAlbums.rootFolder, roots)).all();

export const getAlbum = (db: AnyDb, id: number): LibraryAlbumRow | undefined =>
  db.select().from(libraryAlbums).where(eq(libraryAlbums.id, id)).get();

export const albumByKey = (db: AnyDb, key: string): LibraryAlbumRow | undefined =>
  db.select().from(libraryAlbums).where(eq(libraryAlbums.key, key)).get() ??
  db.select().from(libraryAlbums).where(sql`exists (select 1 from json_each(${libraryAlbums.aliases}) where value = ${key})`).get();

export const albumByRelease = (db: AnyDb, releaseId: string, notId: number): LibraryAlbumRow | undefined =>
  db
    .select()
    .from(libraryAlbums)
    .where(and(eq(libraryAlbums.releaseId, releaseId), eq(libraryAlbums.sure, true), sql`${libraryAlbums.id} != ${notId}`))
    .orderBy(asc(libraryAlbums.id))
    .get();

export const insertAlbum = (db: AnyDb, values: typeof libraryAlbums.$inferInsert): LibraryAlbumRow =>
  db.insert(libraryAlbums).values(values).returning().get();

export const updateAlbum = (db: AnyDb, id: number, patch: Partial<typeof libraryAlbums.$inferInsert>): void =>
  void db
    .update(libraryAlbums)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(libraryAlbums.id, id))
    .run();

export const deleteAlbum = (db: AnyDb, id: number): void => void db.delete(libraryAlbums).where(eq(libraryAlbums.id, id)).run();

export const tracksOfAlbum = (db: AnyDb, albumId: number): LibraryTrackRow[] =>
  db.select().from(libraryTracks).where(eq(libraryTracks.albumId, albumId)).orderBy(asc(libraryTracks.path)).all();

export const trackByPath = (db: AnyDb, path: string): LibraryTrackRow | undefined =>
  db.select().from(libraryTracks).where(eq(libraryTracks.path, path)).get();

/** What a scan needs to know of the files it has read before: below `root`, whatever album they are in. */
export const tracksBelow = (db: AnyDb, root: string): LibraryTrackRow[] => {
  const prefix = `${root.replace(/\/+$/, "")}/`;
  return db.select().from(libraryTracks).where(sql`substr(${libraryTracks.path}, 1, ${prefix.length}) = ${prefix}`).all();
};

export function upsertTrack(db: AnyDb, values: typeof libraryTracks.$inferInsert): void {
  const { path: _, ...set } = values;
  db.insert(libraryTracks).values(values).onConflictDoUpdate({ target: libraryTracks.path, set }).run();
}

export const updateTrack = (db: AnyDb, id: number, patch: Partial<typeof libraryTracks.$inferInsert>): void =>
  void db.update(libraryTracks).set(patch).where(eq(libraryTracks.id, id)).run();

export const deleteTracks = (db: AnyDb, ids: number[]): void => {
  for (let i = 0; i < ids.length; i += 500)
    db.delete(libraryTracks)
      .where(inArray(libraryTracks.id, ids.slice(i, i + 500)))
      .run();
};

/** Albums of which no file is left. */
export const deleteEmptyAlbums = (db: AnyDb): void =>
  void db.run(sql`delete from library_albums where not exists (select 1 from library_tracks where album_id = library_albums.id)`);

/** Of folders that are no music folder (any more): their albums go, the files stay where they are. */
export const deleteAlbumsOutside = (db: AnyDb, roots: string[]): void => {
  db.delete(libraryAlbums)
    .where(roots.length ? notInArray(libraryAlbums.rootFolder, roots) : undefined)
    .run();
};

export function musicFolder(db: AnyDb, path: string): MusicFolderRow {
  db.insert(libraryMusicFolders).values({ path }).onConflictDoNothing().run();
  return db.select().from(libraryMusicFolders).where(eq(libraryMusicFolders.path, path)).get()!;
}

export const musicFolderById = (db: AnyDb, id: number): MusicFolderRow | undefined =>
  db.select().from(libraryMusicFolders).where(eq(libraryMusicFolders.id, id)).get();

export const updateMusicFolder = (db: AnyDb, id: number, patch: Partial<typeof libraryMusicFolders.$inferInsert>): void =>
  void db.update(libraryMusicFolders).set(patch).where(eq(libraryMusicFolders.id, id)).run();
