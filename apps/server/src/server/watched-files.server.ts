/**
 * Every file that goes when a film, one of its versions or a season is deleted: the videos, what the scanner counts to them (subtitles,
 * NFO, artwork) and, where the folder holds nothing else, its extras and theme songs. What may belong to something else stays.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isMainFile, isParked, resolveInRoots, SUBTITLE_EXTENSIONS, scan } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import { isExtra } from "~/lib/library-copies";
import { themeFiles } from "./theme-files.server.ts";

export type UnitFile = {
  path: string;
  kind: "video" | "subtitle" | "extra";
  size: number;
  mtime: number;
  inode: number;
  device: number;
  links: number;
  symlink: boolean;
};

const EXTRA_DIR = /^(?:trailers|samples?|scenes|clips|interviews|behind the scenes|deleted scenes|featurettes|shorts|extras|bonus)$/i;
/** Art and information named after nothing but the folder. */
const FOLDER_ART =
  /^(?:(?:poster|folder|fanart|backdrop|banner|clearlogo|clearart|logo|thumb|landscape|disc|movie)\.(?:jpe?g|png|webp|nfo))$/i;
export const SEASON_DIR = /^(?:(?:season|staffel|series|s)[ ._-]?\d{1,3}|specials)$/i;
const EXTRA_FILE = /\.(?:mkv|mp4|m4v|avi|mov|wmv|ts|webm|mpg|mpeg|iso|srt|ass|ssa|sub|idx|vtt|sup|nfo|jpe?g|png|webp|mp3|flac)$/i;

const ext = (file: string) => path.extname(file).slice(1).toLowerCase();
const under = (dir: string, file: string) => file.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

async function walk(dir: string, out: string[] = []): Promise<string[]> {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.name.startsWith(".")) continue;
    if (e.isDirectory()) await walk(full, out);
    else if (EXTRA_FILE.test(e.name)) out.push(full);
  }
  return out;
}

/** The video and its companions. */
async function withCompanions(video: string): Promise<string[]> {
  const found = (await scan(video)).files[0];
  return [video, ...(found?.companions.map((c) => c.path) ?? [])];
}

export type UnitSource = {
  kind: "movie" | "series";
  /** Real paths of the videos that go. */
  videos: string[];
  /** Every video of the library that is not one of these: a folder with one of them is shared. */
  others: string[];
  /** The library folders: never a folder whose extras go. */
  roots: string[];
};

/** Whether a video lies here or below that is neither one of these nor an extra: then the folder is its too. */
export async function otherVideo(dir: string, own: Set<string>): Promise<boolean> {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.name.startsWith(".")) continue;
    if (e.isDirectory()) {
      if (!EXTRA_DIR.test(e.name) && (await otherVideo(full, own))) return true;
    } else if (isMainFile(full) && !own.has(full) && !isExtra(full)) return true;
  }
  return false;
}

/**
 * The folders that hold these videos and nothing else: never a library folder, for a series only a season folder (art
 * in the folder of the series belongs to all seasons), never one another film, version or episode shares.
 */
async function ownFolders({ kind, videos, others, roots }: UnitSource): Promise<Set<string>> {
  const out = new Set<string>();
  const own = new Set(videos);
  for (const dir of new Set(videos.map((v) => path.dirname(v)))) {
    if (roots.includes(dir) || (kind === "series" && !SEASON_DIR.test(path.basename(dir)))) continue;
    if (!others.some((o) => under(dir, o)) && !(await otherVideo(dir, own))) out.add(dir);
  }
  return out;
}

/** Folder art, theme songs, extra videos and extras folders of the folders that are this one's alone. */
async function extrasOf(videos: string[], folders: Set<string>): Promise<string[]> {
  const out: string[] = [];
  const own = new Set(videos);
  for (const dir of folders) {
    out.push(...(await themeFiles(dir, { links: true })));
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      const file = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (EXTRA_DIR.test(e.name)) await walk(file, out);
      } else if (FOLDER_ART.test(e.name)) out.push(file);
      else if (isMainFile(file) && !own.has(file)) out.push(...(await withCompanions(file)));
    }
  }
  return out;
}

/** Whether a file is named after the video: "Film.de.srt", "Film-poster.jpg". */
const namedAfter = (video: string, file: string) => {
  const stem = path.parse(video).name.toLowerCase();
  const name = path.basename(file).toLowerCase();
  return name.startsWith(stem) && /^[.-]/.test(name.slice(stem.length));
};

/**
 * Whether another video in the folder has the better claim on a file: "Film.1080p.de.srt" is named after "Film" too,
 * but belongs to "Film.1080p".
 */
async function claimed(video: string, file: string, own: Set<string>): Promise<boolean> {
  const stem = path.parse(video).name.length;
  const entries = await fs.readdir(path.dirname(video), { withFileTypes: true });
  return entries.some((e) => {
    const other = path.join(path.dirname(video), e.name);
    return !e.isDirectory() && isMainFile(other) && !own.has(other) && path.parse(other).name.length >= stem && namedAfter(other, file);
  });
}

/** The files as they are on the disk right now. Throws when one of the videos is not there. */
export async function filesOf(source: UnitSource): Promise<UnitFile[]> {
  const paths = new Set<string>();
  const folders = await ownFolders(source);
  const own = new Set(source.videos);
  for (const video of source.videos) {
    // In a folder of others, only what is named after the video, and after none of them more closely, goes with it
    const alone = folders.has(path.dirname(video));
    for (const f of await withCompanions(video))
      if (alone || f === video || (namedAfter(video, f) && !(await claimed(video, f, own)))) paths.add(f);
  }
  for (const f of await extrasOf(source.videos, folders)) paths.add(f);
  const videos = new Set(source.videos);
  const files: UnitFile[] = [];
  for (const file of [...paths].sort()) {
    if (isParked(file)) throw new Error(msg("gone_skip_busy"));
    const st = await fs.lstat(file);
    if (!st.isFile() && !st.isSymbolicLink()) throw new Error(msg("gone_skip_notFile", { path: file }));
    // A link out of the library folders is not touched
    await resolveInRoots(path.dirname(file), source.roots);
    files.push({
      path: file,
      kind: videos.has(file) ? "video" : SUBTITLE_EXTENSIONS.includes(ext(file)) ? "subtitle" : "extra",
      size: st.size,
      mtime: Math.floor(st.mtimeMs),
      inode: st.ino,
      device: st.dev,
      links: st.nlink,
      symlink: st.isSymbolicLink(),
    });
  }
  return files;
}

export const signatureOf = (files: UnitFile[]): string =>
  createHash("sha256")
    .update(files.map((f) => `${f.path}\0${f.size}\0${f.mtime}\0${f.inode}`).join("\n"))
    .digest("hex")
    .slice(0, 32);

/**
 * Which files free nothing when deleted: symlinks, and files with another name outside these (a download that is
 * still seeding).
 */
export function linked(files: UnitFile[]): Set<string> {
  const inode = (f: UnitFile) => `${f.device}:${f.inode}`;
  const names = new Map<string, number>();
  for (const f of files) names.set(inode(f), (names.get(inode(f)) ?? 0) + 1);
  return new Set(files.filter((f) => f.symlink || f.links > names.get(inode(f))!).map((f) => f.path));
}

/** Bytes that are free once the files are deleted for good; a file with two names counts once. */
export function freedBytes(files: UnitFile[]): number {
  const held = linked(files);
  const once = new Map(files.filter((f) => !held.has(f.path)).map((f) => [`${f.device}:${f.inode}`, f.size]));
  return [...once.values()].reduce((a, b) => a + b, 0);
}
