import type { Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { DEFAULT_JUNK } from "../fileops/index.ts";
import { AUDIO_EXTENSIONS, VIDEO_EXTENSIONS } from "../parser/index.ts";
import { albumFolder } from "./hints.ts";

// The files next to the tracks of an album: pictures, rip and text files.

/** Pictures, rip logs, playlists and booklets. Lyrics belong to their track (`attachSidecars`). */
const EXTRA = /\.(jpe?g|png|gif|webp|bmp|tiff?|cue|log|m3u8?|nfo|txt|pdf)$/i;
/** Names the tracks inside, so it points nowhere once they have other names. */
export const isPlaylist = (file: string) => /\.(cue|m3u8?)$/i.test(file);
/** Folders of an album that hold its pictures; other folders stay. */
const PICTURES = /^(?:scans?|art|artwork|covers?|booklet|images?)$/i;
const ARCHIVE = /\.(rar|zip|7z|r\d\d)$/i;
/** Still being written by a download client. */
const UNFINISHED = /\.(part|!qb|tmp|crdownload|partial|aria2)$/i;

export const isDiscFolder = (name: string) => albumFolder(`${name}/x`).disc !== undefined;

export type AlbumExtra = {
  path: string;
  /** The disc folder it lies in. */
  disc?: string;
  /** Below the album folder, or below its disc folder. */
  relative: string;
};

export type AlbumListing = {
  /** Every music file below the folder. */
  audio: string[];
  extras: AlbumExtra[];
  /** Something is in there that no album has, or one that is still arriving: nothing is to be taken. */
  blocked: boolean;
};

/**
 * Reads an album folder with its disc folders. Links are not followed and not taken: what they point to belongs to
 * somebody else. Junk is not listed; it goes with the emptied folder as always.
 */
export async function listAlbumFolder(folder: string): Promise<AlbumListing> {
  const listing: AlbumListing = { audio: [], extras: [], blocked: false };
  if ((await fs.lstat(folder).catch(() => undefined))?.isDirectory() !== true) return { ...listing, blocked: true };

  /** `take`: undefined for a folder that stays as it is and is only looked through. */
  const walk = async (dir: string, take: { disc?: string; relative: string } | undefined, top: boolean, disc: boolean) => {
    // Nothing more to learn: whatever else is in there, the files stay
    if (listing.blocked) return;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      listing.blocked = true;
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
    // Files first: of two covers for one place, the one of the album comes before that of a disc
    for (const entry of entries.filter((e) => !e.isDirectory())) {
      const { name } = entry;
      const file = path.join(dir, name);
      const ext = path.extname(name).slice(1).toLowerCase();
      if (UNFINISHED.test(name)) listing.blocked = true;
      if (name.startsWith(".") || !entry.isFile()) continue;
      if (AUDIO_EXTENSIONS.includes(ext)) listing.audio.push(file);
      else if (VIDEO_EXTENSIONS.includes(ext) || ARCHIVE.test(name)) listing.blocked = true;
      else if (take && EXTRA.test(name) && !DEFAULT_JUNK.some((j) => j.test(name)))
        listing.extras.push({ path: file, disc: take.disc, relative: path.join(take.relative, name) });
    }
    for (const entry of entries.filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "@eaDir")) {
      const { name } = entry;
      const sub = path.join(dir, name);
      if (top && isDiscFolder(name)) await walk(sub, { disc: name, relative: "" }, false, true);
      else if (take && (PICTURES.test(name) || (!top && !disc)))
        await walk(sub, { ...take, relative: path.join(take.relative, name) }, false, false);
      else await walk(sub, undefined, false, false);
    }
  };
  await walk(folder, { relative: "" }, true, false);
  return listing;
}
