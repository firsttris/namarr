/**
 * The theme songs of a folder, as media servers keep them: `theme.<ext>` (Plex: `theme.mp3`) and the files of a
 * `theme-music` folder (Jellyfin, Emby). Only the formats a browser plays.
 * https://jellyfin.org/docs/general/server/media/movies/
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";

/** By extension, in the order one is preferred when there are several. */
export const THEME_TYPES: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
};

const ORDER = Object.keys(THEME_TYPES);
const rank = (name: string) => ORDER.indexOf(path.extname(name).toLowerCase());
const isAudio = (name: string) => rank(name) >= 0 && !name.startsWith(".");
const byName = new Intl.Collator("en", { numeric: true });

/**
 * The theme songs of a folder, the one to play first. `links`: symlinks count too. A folder that is not there or
 * cannot be read has none.
 */
export async function themeFiles(folder: string, { links = false } = {}): Promise<string[]> {
  const list = (dir: string) => fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const counts = (e: { name: string; isFile(): boolean; isSymbolicLink(): boolean }) =>
    isAudio(e.name) && (e.isFile() || (links && e.isSymbolicLink()));
  const entries = await list(folder);
  const own = entries
    .filter((e) => counts(e) && path.parse(e.name).name.toLowerCase() === "theme")
    .sort((a, b) => rank(a.name) - rank(b.name) || byName.compare(a.name, b.name))
    .map((e) => path.join(folder, e.name));
  const more: string[] = [];
  for (const dir of entries.filter((e) => e.isDirectory() && e.name.toLowerCase() === "theme-music")) {
    const at = path.join(folder, dir.name);
    const names = (await list(at)).filter(counts).map((e) => e.name);
    more.push(...names.sort(byName.compare).map((n) => path.join(at, n)));
  }
  return [...own, ...more];
}
