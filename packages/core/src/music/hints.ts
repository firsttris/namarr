import * as path from "node:path";
import { extractIds, splitExtension } from "../parser/index.ts";
import type { ProbeInfo } from "../scanner/index.ts";
import type { MusicHints, Parsed } from "../types.ts";

/** `CD 2`, `Disc 02`, `Disk1`, `CD2 - Bonus`: a folder that only splits an album into discs. */
const DISC_DIR = /^(?:cd|disc|disk|dvd)\s*[-_. ]?\s*(\d{1,2})(?:\b.*)?$/i;

/** Quality notes in brackets that are not part of the album's title: `[FLAC]`, `(320 kbps)`, `[WEB]`. */
const QUALITY_NOTE =
  /\s*[[(]\s*(?:flac|mp3|aac|alac|wav|lossless|web|cd|vinyl|\d{2,3}\s*(?:k|kbps)|v0|v2|16\s*bit|24\s*bit|\d{2}[-/]\d{2,3}|cbr|vbr)[^\])]*[\])]/gi;

const first = (tags: Record<string, string>, ...names: string[]) => {
  for (const name of names) {
    const value = tags[name]?.trim();
    if (value) return value;
  }
  return undefined;
};

/** `3`, `3/12` → [3, 12]. `A1` and the like stay unknown. */
function ofTotal(value: string | undefined): [number | undefined, number | undefined] {
  const m = /^\s*(\d+)\s*(?:\/\s*(\d+))?\s*$/.exec(value ?? "");
  if (!m) return [undefined, undefined];
  const number = Number(m[1]);
  const total = m[2] ? Number(m[2]) : undefined;
  return [number > 0 ? number : undefined, total && total > 0 ? total : undefined];
}

function yearOf(value: string | undefined): number | undefined {
  const m = /^\s*(\d{4})/.exec(value ?? "");
  const year = m ? Number(m[1]) : undefined;
  return year && year >= 1900 && year <= 2100 ? year : undefined;
}

const TRUE = /^(1|true|yes)$/i;

/** What the tags say. ffprobe lower-cases their names; ID3, Vorbis and MP4 differ in how they spell them. */
export function tagsFromProbe(info: ProbeInfo | undefined): MusicHints["tags"] {
  const t = info?.tags ?? {};
  const [track, trackOf] = ofTotal(first(t, "track", "tracknumber"));
  const [disc, discOf] = ofTotal(first(t, "disc", "discnumber"));
  const trackTotal = trackOf ?? ofTotal(first(t, "tracktotal", "totaltracks"))[0];
  const discTotal = discOf ?? ofTotal(first(t, "disctotal", "totaldiscs"))[0];
  const compilation = first(t, "compilation", "tcmp", "itunescompilation");
  return {
    album: first(t, "album"),
    artist: first(t, "artist", "performer"),
    albumArtist: first(t, "album_artist", "albumartist", "album artist"),
    title: first(t, "title"),
    track,
    trackTotal,
    disc,
    discTotal,
    year: yearOf(first(t, "date", "year", "originaldate", "originalyear")),
    compilation: compilation === undefined ? undefined : TRUE.test(compilation),
  };
}

/** The album folder of a file: its directory, or the one above when that is a disc folder. */
export function albumFolder(file: string): { folder: string; disc?: number } {
  const dir = path.posix.dirname(file.replace(/\\/g, "/"));
  const m = DISC_DIR.exec(path.posix.basename(dir));
  return m ? { folder: path.posix.dirname(dir), disc: Number(m[1]) } : { folder: dir };
}

/** "Prince - 1999 - Deluxe Edition": what follows is no album, so the number is its title. */
const EDITION_ONLY =
  /^(?:(?:super|deluxe|expanded|extended|special|limited|anniversary|collector'?s|legacy|\d+(?:th|st|nd|rd)|remaster(?:ed)?|edition|version|instrumentals?|single|ep|live|mono|stereo|bonus|tracks?|\d{4})[\s,.-]*)+$/i;

/** `Pink Floyd - The Wall (1979) [FLAC]` → artist, album, year. Without " - " the whole name is the album. */
export function parseAlbumFolder(name: string): { album?: string; artist?: string; year?: number } {
  let rest = extractIds(name).rest.replace(QUALITY_NOTE, "").trim();
  let year: number | undefined;
  const dated = /\s*[[(]\s*((?:19|20)\d{2})\s*[\])]\s*$/.exec(rest) ?? /^[[(]\s*((?:19|20)\d{2})\s*[\])]\s*[-–]?\s*/.exec(rest);
  if (dated) {
    year = Number(dated[1]);
    rest = rest.replace(dated[0], " ").trim();
  }
  rest = rest
    .replace(/_+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!rest || /^(music|unknown|downloads?|new folder)$/i.test(rest)) return { year };
  // "1979 - The Wall", "1979. The Wall", "Pink Floyd - 1979 - The Wall"; "1989" alone is an album.
  const lead = /^((?:.+?\s+[-–—]\s+)?)((?:19|20)\d{2})(?:\s+[-–—]\s+|\.\s+)(\S.*)$/.exec(rest);
  if (lead && !EDITION_ONLY.test(lead[3]!)) {
    year ??= Number(lead[2]);
    rest = lead[1]! + lead[3]!;
  }
  const split = /^(.+?)\s+[-–—]\s+(.+)$/.exec(rest);
  if (split) return { artist: split[1]!.trim(), album: split[2]!.trim(), year };
  return { album: rest, year };
}

/**
 * `01 - Title`, `01. Title`, `1-01 Title` (disc-track), `Artist - 01 - Title`, `Artist - Title`.
 * Three digits (`101`) stay part of the title: they could be a disc and a track or a year.
 */
export function parseTrackName(stem: string): { track?: number; disc?: number; title?: string; artist?: string } {
  const parsed = parseTrackNameRaw(stem);
  // Behind a track number a number is a title: "1-05 1979".
  const named = parsed.track !== undefined && /^\d+$/.test(parsed.title ?? "");
  return parsed.title && !named && GENERIC_TITLE.test(parsed.title) ? { ...parsed, title: undefined } : parsed;
}

/** Names rippers and players give files that never had a title: `Track 03`, `Audio Track 3`, `Unknown`. */
const GENERIC_TITLE = /^(?:(?:audio\s*)?track[\s._-]*[\d\s-]*|titel[\s._-]*[\d\s-]*|unknown(?: track)?|untitled|\d+)$/i;

function parseTrackNameRaw(stem: string): { track?: number; disc?: number; title?: string; artist?: string } {
  let rest = stem.replace(/_/g, " ").trim();
  let artist: string | undefined;
  const withArtist = /^(.+?)\s+[-–]\s+(\d{1,3})(?:\s*[-–.]\s*|\s+)(.+)$/.exec(rest);
  // "01 - 99 Luftballons" has no artist "01", and "Nena - 99 Luftballons" no track 99: few albums are that long.
  if (
    withArtist &&
    !/^\d+$/.test(withArtist[1]!) &&
    ((/^\d\d$/.test(withArtist[2]!) && Number(withArtist[2]) <= 40) || /^.+?\s+[-–]\s+\d{1,3}\s*[-–.]/.test(rest))
  ) {
    artist = withArtist[1]!.trim();
    rest = `${withArtist[2]} ${withArtist[3]}`;
  }
  // The disc stands right in front of the track or a separator follows both: "07. 50 Ways" is track 7.
  const disc =
    /^(\d{1,2})[-.](\d{1,3})\s*(?:[-–.]\s*|\s+)(.+)$/.exec(rest) ??
    /^(\d{1,2})\s*[-.]\s*(\d{1,3})\s*[-–.]\s*(.+)$/.exec(rest) ??
    // "1 - 05 Title"
    /^([1-9])\s+-\s+(0\d)\s+(.+)$/.exec(rest);
  if (disc && Number(disc[2]) > 0) return { disc: Number(disc[1]), track: Number(disc[2]), title: disc[3]!.trim(), artist };
  const numbered = /^(\d{1,3})\s*(?:[-–.)]\s*|\s+)(.+)$/.exec(rest);
  if (numbered && Number(numbered[1]) > 0 && Number(numbered[1]) < 200)
    return { track: Number(numbered[1]), title: numbered[2]!.trim(), artist };
  const bare = /^(\d{1,3})$/.exec(rest);
  if (bare) return { track: Number(bare[1]) };
  if (!artist) {
    const split = /^(.+?)\s+[-–—]\s+(.+)$/.exec(rest);
    if (split) return { artist: split[1]!.trim(), title: split[2]!.trim() };
  }
  return { title: rest || undefined, artist };
}

/** Folders that hold music but name no artist. */
const NO_ARTIST =
  /^(?:.|music|musik|audio|media|medien|albums?|alben|artists?|mp3s?|flac|lossless|downloads?|complete|completed|incoming|sorted|unsorted|library|data|mnt|home|tmp|new|neu|torrents?|usenet|nas|share|\d+)$/i;

/** `Pink Floyd/The Wall (1979)`: the folder above the album, which is the artist's in most collections. */
function artistFolder(folder: string): string | undefined {
  const name = path.posix.basename(path.posix.dirname(folder)).replace(/_+/g, " ").trim();
  return name && !NO_ARTIST.test(name) ? name : undefined;
}

export type MusicParseOptions = {
  /** What ffprobe said about the file. Missing: the names have to do. */
  probe?: ProbeInfo;
  /** A file that was passed in on its own, not found inside an album folder. */
  loose?: boolean;
};

/** A music file as a `Parsed`: kind `track`, with everything it says about its album in `music`. */
export function parseTrack(file: string, options: MusicParseOptions = {}): Parsed {
  const normalized = file.replace(/\\/g, "/");
  const { folder, disc: dirDisc } = albumFolder(normalized);
  const split = splitExtension(path.posix.basename(normalized));
  const fromFile = parseTrackName(split.stem);
  const fromFolder = parseAlbumFolder(path.posix.basename(folder));
  const tags = tagsFromProbe(options.probe);
  const ids = extractIds(path.posix.basename(folder)).ids ?? extractIds(split.stem).ids;
  const hints: MusicHints = {
    folder,
    loose: options.loose,
    duration: options.probe?.duration,
    tags,
    names: {
      album: fromFolder.album,
      artist: fromFolder.artist ?? fromFile.artist,
      year: fromFolder.year,
      title: fromFile.title,
      track: fromFile.track,
      disc: fromFile.disc ?? dirDisc,
      artistFolder: artistFolder(folder),
    },
  };
  return {
    kind: { value: "track", confidence: tags.album || fromFolder.album ? 0.95 : 0.7 },
    title: tags.album ?? fromFolder.album,
    year: tags.year ?? fromFolder.year,
    episodes: [],
    release: { languages: [] },
    extension: split.extension,
    ids,
    music: hints,
  };
}
