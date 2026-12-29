/**
 * The albums of a music library: which files belong together, which of them are the same song, and what of a release is
 * there. Pure: the files come with what their tags said.
 */
import { formatPath } from "../formatter/index.ts";
import { normalizeTitle } from "../matcher/similarity.ts";
import { extractIds } from "../parser/index.ts";
import type { TagValues } from "../tags/types.ts";
import type { MediaCandidate, Parsed } from "../types.ts";
import { albumFolder, parseTrack } from "./hints.ts";
import { type AlbumFile, albumFacts, assignTracks, pairScore } from "./match.ts";

export type MusicFile = {
  path: string;
  /** Undefined: a format whose tags namarr does not read (WAV, AAC, ...), or a damaged file. */
  tags?: TagValues;
  damaged?: boolean;
  /** Seconds, where asked for. */
  duration?: number;
};

const yearOf = (date: string | undefined) => (date && /^(19|20)\d\d/.test(date) ? Number(date.slice(0, 4)) : undefined);

/** A file as the matcher reads it: what its tags say goes before its names. */
export function parsedMusic(file: MusicFile): Parsed {
  const parsed = parseTrack(file.path);
  const t = file.tags;
  const tags = {
    album: t?.album,
    artist: t?.artist?.join(", "),
    albumArtist: t?.albumArtist?.join(", "),
    title: t?.title,
    track: t?.track,
    trackTotal: t?.trackTotal,
    disc: t?.disc,
    discTotal: t?.discTotal,
    year: yearOf(t?.date),
  };
  const music = { ...parsed.music!, tags, ...(file.duration ? { duration: file.duration } : {}) };
  return { ...parsed, title: tags.album ?? parsed.title, year: tags.year ?? parsed.year, music };
}

export const albumFiles = (files: MusicFile[]): AlbumFile[] => files.map((f) => ({ key: f.path, music: parsedMusic(f).music! }));

export type AlbumUnit = {
  /** What the files say they are; the same key is the same album. */
  key: string;
  folder: string;
  files: MusicFile[];
};

export type AlbumIdentity = { title: string; artist?: string; year?: number; compilation: boolean; trackTotal?: number };

const VARIOUS = "Various Artists";

/** Title, artist and year as the files of an album agree on them. */
export function albumIdentity(files: MusicFile[]): AlbumIdentity {
  const facts = albumFacts(albumFiles(files));
  return {
    title: facts.album ?? albumFolder(files[0]!.path).folder.split("/").at(-1)!,
    artist: facts.artist ?? (facts.compilation ? VARIOUS : undefined),
    year: facts.year,
    compilation: facts.compilation,
    trackTotal: facts.trackTotal,
  };
}

/** The MusicBrainz release the tags or the folder name give, if the files agree. */
export function namedRelease(files: MusicFile[]): string | undefined {
  const counts = new Map<string, number>();
  for (const f of files) if (f.tags?.releaseId) counts.set(f.tags.releaseId, (counts.get(f.tags.releaseId) ?? 0) + 1);
  const [best] = [...counts].sort((a, b) => b[1] - a[1]);
  if (best && best[1] * 2 > files.length) return best[0];
  const folder = albumFolder(files[0]!.path).folder;
  return extractIds(folder.split("/").at(-1) ?? "").ids?.musicbrainz;
}

function keyOf(folder: string, files: MusicFile[], album: string): string {
  const release = namedRelease(files);
  if (release) return `mb:${release.toLowerCase()}`;
  const { artist, year, title } = albumIdentity(files);
  // Only tags say surely enough that two folders hold the same album
  return album && artist ? `t:${normalizeTitle(artist)}|${normalizeTitle(title)}|${year ?? ""}` : `d:${folder}|${album}`;
}

/**
 * The albums of one album folder (with its disc folders). Usually one; files of different album tags are different
 * albums, and files without a tag go with the only one there is. Loose files in the library folder itself are no album.
 */
export function albumUnits(folder: string, files: MusicFile[], root: string): AlbumUnit[] {
  const byTag = new Map<string, MusicFile[]>();
  for (const file of files) {
    const tag = file.tags?.album ? normalizeTitle(file.tags.album) : "";
    byTag.set(tag, [...(byTag.get(tag) ?? []), file]);
  }
  const untagged = byTag.get("") ?? [];
  const tagged = [...byTag].filter(([tag]) => tag);
  if (tagged.length === 1) return [{ key: keyOf(folder, files, tagged[0]![0]), folder, files }];
  const units = tagged.map(([tag, own]) => ({ key: keyOf(folder, own, tag), folder, files: own }));
  if (untagged.length && folder !== root) units.push({ key: keyOf(folder, untagged, ""), folder, files: untagged });
  return units;
}

/** Files that are the same song: the same number on the same disc and the same title. */
export function songsOf(files: MusicFile[]): MusicFile[][] {
  const songs = new Map<string, MusicFile[]>();
  for (const file of files) {
    const { tags, names } = parsedMusic(file).music!;
    const disc = tags.disc ?? names.disc ?? 1;
    const track = tags.track ?? names.track;
    const title = normalizeTitle(tags.title ?? names.title ?? "");
    const key = track === undefined && !title ? file.path : `${disc}|${track ?? ""}|${title}`;
    songs.set(key, [...(songs.get(key) ?? []), file]);
  }
  return [...songs.values()];
}

export const tagsMissing = ({ tags }: MusicFile) =>
  Boolean(tags && !(tags.album && (tags.artist?.length || tags.albumArtist?.length) && tags.title && tags.track));

/** Below this a file is not taken for a track of the release, however free that track is. */
const WEAK_FIT = 0.4;

export type Place = { disc: number; position: number };

export type AlbumStats = {
  /** Songs there; of a release, those that are on it. */
  songs: number;
  /** Songs of the release; undefined without one. */
  total?: number;
  missing: number;
  /** Songs that are there in more than one file. */
  duplicates: number;
  tagsMissing: number;
  damaged: number;
  /** By path: the track of the release a file is. */
  places: Map<string, Place>;
};

/** `release`: only one that is surely this album; nothing is missing from a guess. */
export function albumStats(files: MusicFile[], release?: MediaCandidate): AlbumStats {
  const songs = songsOf(files);
  const stats: AlbumStats = {
    songs: songs.length,
    missing: 0,
    duplicates: songs.filter((s) => s.length > 1).length,
    tagsMissing: songs.filter((s) => s.some(tagsMissing)).length,
    damaged: files.filter((f) => f.damaged).length,
    places: new Map(),
  };
  const tracks = release?.tracks;
  if (!tracks?.length) return stats;
  const hints = albumFiles(songs.map((s) => s[0]!));
  const taken = new Set<number>();
  for (const { file, track, extra } of assignTracks(hints, tracks).assignments) {
    const index = tracks.indexOf(track);
    if (extra || index < 0) continue;
    const fit = pairScore(file.music, track);
    if (fit !== undefined && fit < WEAK_FIT) continue;
    taken.add(index);
    for (const f of songs.find((s) => s[0]!.path === file.key)!) stats.places.set(f.path, { disc: track.disc, position: track.position });
  }
  stats.songs = taken.size;
  stats.total = tracks.length;
  stats.missing = tracks.length - taken.size;
  return stats;
}

/** The name the album format gives a file of a sure release, when that is another one than it has. */
export function wrongName(file: MusicFile, place: Place, release: MediaCandidate, template: string, root: string): string | undefined {
  const track = release.tracks?.find((t) => t.disc === place.disc && t.position === place.position);
  if (!track) return undefined;
  const original = file.path.slice(file.path.lastIndexOf("/") + 1);
  const relative = formatPath(template, { parsed: parsedMusic(file), match: release, track, original });
  const target = `${root.replace(/\/+$/, "")}/${relative}`;
  return target.normalize("NFC") === file.path.normalize("NFC") ? undefined : target;
}
