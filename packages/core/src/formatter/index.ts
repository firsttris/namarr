import { splitExtension } from "../parser/index.ts";
import type { AlbumTrack, EpisodeInfo, MediaCandidate, Parsed } from "../types.ts";
import { type SanitizeOptions, sanitizePath } from "./sanitize.ts";
import { render, tokensOf, type Values } from "./template.ts";

export * from "./sanitize.ts";
export * from "./template.ts";

/**
 * `album` is the template of one music file. `{disc}` is only set for albums on several discs, so
 * `{?disc}…{/}` is where a server's disc layout goes: Jellyfin and Emby read `Disc 1` folders, Plex wants
 * the disc number in front of the track (`101 - Title`), Navidrome reads tags only and keeps all discs
 * in one folder (`1-01 - Title`).
 */
export type Preset = { id: string; label: string; movie: string; episode: string; album: string };

export const PRESETS: Record<string, Preset> = {
  plex: {
    id: "plex",
    label: "Plex",
    movie: "{n} ({y})/{n} ({y}){?edition} \\{edition-{edition}\\}{/}{?part} - pt{part}{/}",
    episode: "{n} ({y})/Season {s00}/{n} ({y}) - {s00e00}{?t} - {t}{/}{?part} - pt{part}{/}",
    album: "{albumartist}/{album}{?y} ({y}){/}/{?disc}{disc}{/}{track} - {title}",
  },
  jellyfin: {
    id: "jellyfin",
    label: "Jellyfin",
    movie: "{n} ({y})/{n} ({y}){?edition} [{edition}]{/}{?part} - part{part}{/}",
    episode: "{n} ({y})/Season {s00}/{n} ({y}) - {s00e00}{?t} - {t}{/}{?part} - part{part}{/}",
    album: "{albumartist}/{album}{?y} ({y}){/}/{?disc}Disc {disc}/{/}{track} - {title}",
  },
  emby: {
    id: "emby",
    label: "Emby",
    movie: "{n} ({y})/{n} ({y}){?edition} - {edition}{/}{?part} - part{part}{/}",
    episode: "{n} ({y})/Season {s00}/{n} ({y}) - {s00e00}{?t} - {t}{/}{?part} - part{part}{/}",
    album: "{albumartist}/{album}{?y} ({y}){/}/{?disc}Disc {disc}/{/}{track} - {title}",
  },
  kodi: {
    id: "kodi",
    label: "Kodi",
    movie: "{n} ({y})/{n} ({y}){?part} - cd{part}{/}",
    episode: "{n}/Season {s}/{n} - {sxe}{?t} - {t}{/}{?part} - cd{part}{/}",
    album: "{albumartist}/{album}{?y} ({y}){/}/{?disc}{disc}-{/}{track} - {title}",
  },
};

/** Servers that only play music: they have an album format and nothing for movies or series. */
export const MUSIC_PRESETS: Record<string, { id: string; label: string; album: string }> = {
  navidrome: {
    id: "navidrome",
    label: "Navidrome",
    // Navidrome reads tags, not names; one folder per album keeps the discs together (`1-01 - Title`).
    album: "{albumartist}/{album}{?y} ({y}){/}/{?disc}{disc}-{/}{track} - {title}",
  },
};

export type FormatInput = {
  parsed: Parsed;
  match?: MediaCandidate;
  episodes?: EpisodeInfo[];
  /** Music: the track of the release this file is. */
  track?: AlbumTrack;
  /** Original file name, for `{orig}` and the extension. */
  original: string;
};

const pad = (n: number | undefined, width = 2) => (n === undefined ? undefined : String(n).padStart(width, "0"));

/** The token values for one file. Provider data wins over the parsed name. */
export function buildValues({ parsed, match, episodes = [], track, original }: FormatInput): Values {
  if (match?.kind === "album") return albumValues(parsed, match, track, original);
  const first = episodes[0];
  const season = first?.season ?? parsed.season;
  const numbers = episodes.length ? episodes.map((e) => e.episode) : parsed.episodes;
  const firstEp = numbers[0];
  const lastEp = numbers.at(-1);
  const multi = numbers.length > 1;
  const s00 = pad(season);
  const e00 = pad(firstEp);

  let s00e00: string | undefined;
  let sxe: string | undefined;
  if (s00 !== undefined && e00 !== undefined) {
    s00e00 = `S${s00}E${e00}${multi ? `-E${pad(lastEp)}` : ""}`;
    sxe = `${season}x${e00}${multi ? `-${pad(lastEp)}` : ""}`;
  }
  const titles = episodes.map((e) => e.title).filter((t): t is string => Boolean(t));
  const { stem, suffix } = splitExtension(original);
  const absolute = first?.absolute ?? parsed.absolute;

  return {
    n: match?.title ?? parsed.title,
    y: match?.year ?? parsed.year,
    s: season,
    e: firstEp,
    s00,
    e00,
    s00e00,
    sxe,
    t: [...new Set(titles)].join(" & ") || undefined,
    absolute,
    abs: pad(absolute, 2),
    d: first?.airDate ?? parsed.date,
    vf: parsed.release.resolution,
    vc: parsed.release.videoCodec,
    ac: parsed.release.audioCodec,
    af: parsed.release.audioChannels,
    hdr: parsed.release.hdr,
    source: parsed.release.source,
    group: parsed.release.group,
    lang: parsed.release.languages.join(", ") || undefined,
    edition: parsed.edition,
    ext: suffix.replace(/^\./, "") || undefined,
    part: parsed.part,
    id: match?.id,
    provider: match?.provider,
    imdb: match?.ids?.imdb ?? parsed.ids?.imdb,
    tmdb: match?.provider === "tmdb" ? match.id : (match?.ids?.tmdb ?? parsed.ids?.tmdb),
    tvdb: match?.provider === "tvdb" ? match.id : (match?.ids?.tvdb ?? parsed.ids?.tvdb),
    rating: match?.rating ? match.rating.toFixed(1) : undefined,
    collection: match?.details?.collection,
    genre: match?.details?.genres?.[0],
    genres: match?.details?.genres?.join(", ") || undefined,
    director: match?.details?.directors?.[0],
    certification: match?.details?.certification,
    network: match?.details?.network,
    orig: stem,
    kind: parsed.kind.value,
  };
}

/** The token values of a music file: the release gives album, artist, year, disc count; the track its title and position. */
function albumValues(parsed: Parsed, match: MediaCandidate, track: AlbumTrack | undefined, original: string): Values {
  const { stem, suffix } = splitExtension(original);
  const tags = parsed.music?.tags;
  const names = parsed.music?.names;
  const multi = (match.discCount ?? 1) > 1;
  const disc = track?.disc ?? tags?.disc ?? names?.disc;
  const position = track?.position ?? tags?.track ?? names?.track;
  return {
    n: match.title,
    y: match.year,
    artist: track?.artist ?? tags?.artist ?? match.artist,
    albumartist: match.artist ?? tags?.albumArtist ?? tags?.artist,
    album: match.title,
    track: pad(position),
    disc: multi ? disc : undefined,
    discs: multi ? match.discCount : undefined,
    title: track?.title || tags?.title || names?.title || stem,
    edition: match.edition,
    ext: suffix.replace(/^\./, "") || undefined,
    id: match.id,
    provider: match.provider,
    mbid: match.ids?.musicbrainz ?? parsed.ids?.musicbrainz,
    orig: stem,
    kind: "track",
  };
}

/** Marks the place of a missing value; no file name has this character. */
const MISSING = "\uE000";

export type FormatOptions = SanitizeOptions;

const ID_TOKENS = ["imdb", "tmdb", "tvdb"] as const;
const DETAIL_TOKENS = {
  movie: ["collection", "genre", "genres", "director", "certification"],
  series: ["genre", "genres", "certification", "network"],
};

/** Empty IDs alone are no answer: earlier versions stored them after an error too. */
export const idsLoaded = (c: MediaCandidate) => Boolean(c.detailsLoaded || (c.ids && Object.keys(c.ids).length));

/**
 * What a template names that only the details of a title carry and that was not loaded for this one:
 * `full` for a collection, genre and the like, `ids` for IDs in other databases. `known`: IDs from the file's folder.
 */
export function missingDetails(template: string, match: MediaCandidate, known: Parsed["ids"] = {}): "full" | "ids" | undefined {
  if (match.kind === "album") return undefined;
  const used = tokensOf(template);
  if (!match.details && DETAIL_TOKENS[match.kind].some((t) => used.has(t))) return "full";
  return !idsLoaded(match) && ID_TOKENS.some((t) => used.has(t) && match.provider !== t && !known[t]) ? "ids" : undefined;
}

/**
 * Renders the template for one file and appends its full extension suffix
 * (`.mkv`, `.de.forced.srt`). Returns a sanitized relative path.
 */
export function formatPath(template: string, input: FormatInput, options: FormatOptions = {}): string {
  // A value the source does not have leaves no empty brackets: "Frieren ()". An album called "( )" keeps its own.
  const rendered = render(template, buildValues(input), MISSING)
    .replace(
      new RegExp(`\\s*(?:\\([\\s${MISSING}]*${MISSING}[\\s${MISSING}]*\\)|\\[[\\s${MISSING}]*${MISSING}[\\s${MISSING}]*\\])`, "g"),
      "",
    )
    .replaceAll(MISSING, "");
  const { suffix } = splitExtension(input.original);
  return sanitizePath(rendered + suffix, options);
}

export function presetTemplate(presetId: string, kind: Parsed["kind"]["value"]): string {
  if (kind === "track") return (PRESETS[presetId] ?? MUSIC_PRESETS[presetId] ?? PRESETS.jellyfin!).album;
  const preset = PRESETS[presetId] ?? PRESETS.jellyfin!;
  return kind === "episode" ? preset.episode : preset.movie;
}
