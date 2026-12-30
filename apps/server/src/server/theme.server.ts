/** Where the theme song of a title lies: next to it, in a folder that is its own. Read from the disk when asked. */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { realpathOrName, resolveInRoots } from "@namarr/core";
import { allowedRoots, type Db, getLibraryTitle, getSettings, type LibraryTitleRow, listLibraryFiles, titlesBelow } from "@namarr/db";
import { isExtra } from "~/lib/library-copies";
import { THEME_TYPES, themeFiles } from "./theme-files.server.ts";
import { otherVideo, SEASON_DIR } from "./watched-files.server.ts";

/** The folder of the film, or of the series above its season folders. */
export function titleFolderOf(video: string, kind: "movie" | "series"): string {
  const dir = path.dirname(video);
  return kind === "series" && SEASON_DIR.test(path.basename(dir)) ? path.dirname(dir) : dir;
}

/** The folders namarr is given: none of them is one title's alone. */
export async function isRootFolder(folder: string, roots: string[]): Promise<boolean> {
  const real = await realpathOrName(folder);
  for (const root of roots) if ((await realpathOrName(root)) === real) return true;
  return false;
}

/** Whether the library knows another title with a file in this folder. */
export function holdsOtherTitle(db: Db, folder: string, title: Pick<LibraryTitleRow, "provider" | "kind" | "externalId">): boolean {
  return titlesBelow(db, folder).some((t) => t.provider !== title.provider || t.kind !== title.kind || t.externalId !== title.externalId);
}

export type Theme = { path: string; type: string; size: number; mtime: number; inode: number };

/**
 * The folders a theme song of this title may lie in: its own ones. `withSong`: the check of a film's folder reads it
 * through, so it is only made where there is something to find.
 */
export async function* themeFolders(
  db: Db,
  title: Pick<LibraryTitleRow, "id" | "provider" | "kind" | "externalId">,
  roots: string[],
  { withSong = true } = {},
): AsyncGenerator<string> {
  const videos = listLibraryFiles(db, title.id)
    .map((f) => f.path)
    .filter((p) => !isExtra(p));
  const own = new Set(videos);
  for (const folder of new Set(videos.map((v) => titleFolderOf(v, title.kind)))) {
    if ((await isRootFolder(folder, roots)) || holdsOtherTitle(db, folder, title)) continue;
    if (withSong && !(await themeFiles(folder, { links: true })).length) continue;
    // A film's folder holds no other video, known to the library or not; a series may hold episodes nobody knows
    if (title.kind === "movie" && (await otherVideo(folder, own).catch(() => true))) continue;
    yield folder;
  }
}

/**
 * The theme song of a title, or undefined. Only a file that really lies in a library folder: a link that leads out of
 * them is none.
 */
export async function findTheme(db: Db, titleId: number): Promise<Theme | undefined> {
  const title = getLibraryTitle(db, titleId);
  if (!title) return undefined;
  const roots = allowedRoots(getSettings(db));
  for await (const folder of themeFolders(db, title, roots)) {
    const files = await themeFiles(folder, { links: true });
    for (const file of files) {
      try {
        const real = await resolveInRoots(file, roots);
        const type = THEME_TYPES[path.extname(real).toLowerCase()];
        const stat = await fs.stat(real);
        if (type && stat.isFile() && stat.size > 0)
          return { path: real, type, size: stat.size, mtime: Math.floor(stat.mtimeMs), inode: stat.ino };
      } catch {
        // gone, not to be read, or a link out of the library: the next one
      }
    }
  }
  return undefined;
}
