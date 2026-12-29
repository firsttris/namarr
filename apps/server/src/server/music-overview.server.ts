/** What the pages show of the music library, and the pictures they show. */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isInside, parsedMusic, realpathOrName, songsOf, tagsMissing } from "@namarr/core";
import { embeddedPicture, pictureType } from "@namarr/core/tags";
import {
  type Db,
  getAlbum,
  getSettings,
  type LibraryAlbumListRow,
  type LibraryAlbumRow,
  type LibraryTrackRow,
  listAlbums,
  tracksOfAlbum,
} from "@namarr/db";
import { musicRoots } from "./music-library.server.ts";

/** A picture above this is not shown. */
export const MAX_PICTURE = 10 * 1024 * 1024;

export type AlbumSummary = {
  id: number;
  title: string;
  artist: string | null;
  year: number | null;
  /** Songs there; `total`: of the release, when it is surely this album. */
  songs: number;
  total: number | null;
  missing: number;
  duplicates: number;
  wrongNames: number;
  tagsMissing: number;
  damaged: number;
  cover: boolean;
  formats: string[];
  ignored: boolean;
  added: number;
  rootFolder: string;
  /** The song titles, one a line, for the search. */
  titles: string;
  /** The version of its picture: another one is loaded anew. */
  version: number;
};

const summary = (a: LibraryAlbumListRow): AlbumSummary => ({
  id: a.id,
  title: a.title,
  artist: a.artist,
  year: a.year,
  songs: a.songs,
  total: a.total,
  missing: a.ignored ? 0 : a.missing,
  duplicates: a.duplicates,
  wrongNames: a.wrongNames,
  tagsMissing: a.tagsMissing,
  damaged: a.damaged,
  cover: Boolean(a.coverFile) || a.embedded,
  formats: a.formats,
  ignored: a.ignored,
  added: a.addedAt?.getTime() ?? 0,
  rootFolder: a.rootFolder,
  titles: a.titles,
  version: a.updatedAt.getTime(),
});

const rootsOf = (db: Db) => musicRoots(getSettings(db)).map((r) => r.path);

export const albumOverview = (db: Db): AlbumSummary[] => listAlbums(db, rootsOf(db)).map(summary);

export type SongState = "ok" | "copies" | "wrong" | "tags" | "damaged" | "missing";

export type Song = {
  disc: number | null;
  number: number | null;
  title: string;
  /** Seconds. */
  length: number | null;
  files: string[];
  state: SongState;
};

export type AlbumDetail = AlbumSummary & {
  folders: string[];
  size: number;
  sure: boolean;
  releaseId: string | null;
  songList: Song[];
};

const stateOf = (files: LibraryTrackRow[]): SongState => {
  if (files.some((f) => f.damaged)) return "damaged";
  if (files.length > 1) return "copies";
  if (files.some((f) => f.wrongTarget)) return "wrong";
  return files.some((f) => tagsMissing({ path: f.path, tags: f.tags ?? undefined })) ? "tags" : "ok";
};

const titleOf = (f: LibraryTrackRow) => {
  const { tags, names } = parsedMusic({ path: f.path, tags: f.tags ?? undefined }).music!;
  return { disc: tags.disc ?? names.disc ?? null, number: tags.track ?? names.track ?? null, title: tags.title ?? names.title ?? "" };
};

const fileSong = (files: LibraryTrackRow[]): Song => {
  const first = files[0]!;
  const { disc, number, title } = titleOf(first);
  return {
    disc,
    number,
    title: title || path.basename(first.path),
    length: first.duration,
    files: files.map((f) => f.path),
    state: stateOf(files),
  };
};

const byNumber = (a: Song, b: Song) =>
  (a.disc ?? 1) - (b.disc ?? 1) || (a.number ?? 999) - (b.number ?? 999) || a.title.localeCompare(b.title);

/** With a sure release every song of it, there or not; then what else the folder has. */
function songList(album: LibraryAlbumRow, tracks: LibraryTrackRow[]): Song[] {
  const release = album.sure ? album.release?.tracks : undefined;
  const rest = new Set(tracks);
  const listed: Song[] = (release ?? []).map((t) => {
    const files = tracks.filter((f) => f.disc === t.disc && f.position === t.position);
    for (const f of files) rest.delete(f);
    const own = files.length ? fileSong(files) : undefined;
    return {
      disc: t.disc,
      number: t.position,
      title: t.title,
      length: own?.length ?? (t.lengthMs === undefined ? null : t.lengthMs / 1000),
      files: own?.files ?? [],
      state: own?.state ?? "missing",
    };
  });
  const byPath = new Map([...rest].map((t) => [t.path, t]));
  const extra = songsOf([...rest].map((t) => ({ path: t.path, tags: t.tags ?? undefined }))).map((s) =>
    fileSong(s.map((f) => byPath.get(f.path)!)),
  );
  return [...listed, ...extra.sort(byNumber)];
}

export function albumDetail(db: Db, id: number): AlbumDetail | null {
  const album = getAlbum(db, id);
  if (!album || !rootsOf(db).includes(album.rootFolder)) return null;
  const tracks = tracksOfAlbum(db, id);
  return {
    ...summary(album),
    folders: album.folders,
    size: album.size,
    sure: album.sure,
    releaseId: album.releaseId,
    songList: songList(album, tracks),
  };
}

export type Picture = { type: string; data: Buffer; tag: string };

/**
 * The cover of an album the library knows: its picture file, else the one inside a music file. No path comes from the
 * outside, and what is read must still lie in the music folder.
 */
export async function albumCover(db: Db, id: number): Promise<Picture | undefined> {
  const album = getAlbum(db, id);
  if (!album || !rootsOf(db).includes(album.rootFolder)) return undefined;
  const root = await realpathOrName(album.rootFolder);
  // A link that leads out of the music folder is not followed
  const inside = async (file: string) => isInside(await realpathOrName(file), root);
  if (album.coverFile && (await inside(album.coverFile))) {
    const stat = await fs.lstat(album.coverFile).catch(() => undefined);
    if (stat?.isFile() && stat.size <= MAX_PICTURE) {
      const data = await fs.readFile(album.coverFile);
      const type = pictureType(data);
      if (type) return { type, data, tag: `${stat.size}-${Math.floor(stat.mtimeMs)}` };
    }
  }
  if (!album.embedded) return undefined;
  const tracks = tracksOfAlbum(db, id).filter((t) => t.embedded);
  for (const track of tracks.slice(0, 3)) {
    if (!(await inside(track.path))) continue;
    const found = await embeddedPicture(track.path).catch(() => undefined);
    if (!found || found.length > MAX_PICTURE) continue;
    const handle = await fs.open(track.path, "r");
    try {
      const data = Buffer.alloc(found.length);
      const { bytesRead } = await handle.read(data, 0, found.length, found.start);
      if (bytesRead === found.length) return { type: found.type, data, tag: `${found.start}-${track.mtime}` };
    } finally {
      await handle.close();
    }
  }
  return undefined;
}

/** The paths a job over these albums needs: their files, and the music folders they lie in. */
export async function albumFiles(db: Db, ids: number[]): Promise<{ root: string; files: string[] }[]> {
  const byRoot = new Map<string, string[]>();
  const roots = rootsOf(db);
  for (const id of ids) {
    const album = getAlbum(db, id);
    if (!album || !roots.includes(album.rootFolder)) continue;
    const files = tracksOfAlbum(db, id).map((t) => t.path);
    byRoot.set(album.rootFolder, [...(byRoot.get(album.rootFolder) ?? []), ...files]);
  }
  return [...byRoot].map(([root, files]) => ({ root, files }));
}
