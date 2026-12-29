import { splitExtension } from "../parser/index.ts";
import type { AlbumTrack, EpisodeInfo, MediaCandidate, Parsed } from "../types.ts";
import { dropMissing, type Part } from "./empty.ts";
import { concat, type Rich, rich } from "./rich.ts";
import { type SanitizeOptions, sanitizeRichPath } from "./sanitize.ts";
import { parseOnce, tokensOf, type Values, walk } from "./template.ts";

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

/**
 * Where a value was taken from: the metadata source, what the parser made of the file (its name, its folders, what
 * was read from inside it), or the file itself (its name, its extension).
 */
export type Origin = "source" | "parsed" | "file";

export type TracedValues = { values: Values; origins: Record<string, Origin> };

/** The first of the candidates that has a value, and where it came from. */
function chooser() {
  const origins: Record<string, Origin> = {};
  const pick = <T>(token: string, ...candidates: [T | undefined, Origin][]): T | undefined => {
    const found = candidates.find(([value]) => value !== undefined && value !== "");
    if (!found) return undefined;
    origins[token] = found[1];
    return found[0];
  };
  return { origins, pick };
}

/** The token values for one file. Provider data wins over the parsed name. */
export const buildValues = (input: FormatInput): Values => traceValues(input).values;

/** {@link buildValues} with the origin of each value. */
export function traceValues({ parsed, match, episodes = [], track, original }: FormatInput): TracedValues {
  if (match?.kind === "album") return albumValues(parsed, match, track, original);
  const { origins, pick } = chooser();
  const first = episodes[0];
  // A number the source only repeats was read from the file.
  const numbered = <T>(token: string, fromSource: T | undefined, fromFile: T | undefined) =>
    fromSource !== undefined && fromSource !== fromFile
      ? pick(token, [fromSource, "source"])
      : pick(token, [fromFile, "parsed"], [fromSource, "source"]);
  const season = numbered("s", first?.season, parsed.season);
  const firstEp = numbered("e", first?.episode, parsed.episodes[0]);
  const lastEp = episodes.length ? episodes.at(-1)!.episode : parsed.episodes.at(-1);
  const multi = (episodes.length || parsed.episodes.length) > 1;
  const s00 = pad(season);
  const e00 = pad(firstEp);

  let s00e00: string | undefined;
  let sxe: string | undefined;
  if (s00 !== undefined && e00 !== undefined) {
    s00e00 = `S${s00}E${e00}${multi ? `-E${pad(lastEp)}` : ""}`;
    sxe = `${season}x${e00}${multi ? `-${pad(lastEp)}` : ""}`;
    const both: Origin = origins.s === "source" || origins.e === "source" ? "source" : "parsed";
    origins.s00e00 = both;
    origins.sxe = both;
  }
  if (s00 !== undefined) origins.s00 = origins.s!;
  if (e00 !== undefined) origins.e00 = origins.e!;
  const titles = episodes.map((e) => e.title).filter((t): t is string => Boolean(t));
  const { stem, suffix } = splitExtension(original);
  const absolute = numbered("absolute", first?.absolute, parsed.absolute);
  if (absolute !== undefined) origins.abs = origins.absolute!;
  const release = <T>(token: string, value: T | undefined) => pick(token, [value, "parsed"]);
  const details = <T>(token: string, value: T | undefined) => pick(token, [value, "source"]);
  const otherId = (token: "tmdb" | "tvdb") =>
    pick<string>(
      token,
      [match?.provider === token ? match.id : match?.ids?.[token], "source"],
      [match?.provider === token ? undefined : parsed.ids?.[token], "parsed"],
    );

  const values: Values = {
    n: pick("n", [match?.title, "source"], [parsed.title, "parsed"]),
    y: pick("y", [match?.year, "source"], [parsed.year, "parsed"]),
    s: season,
    e: firstEp,
    s00,
    e00,
    s00e00,
    sxe,
    t: details("t", [...new Set(titles)].join(" & ") || undefined),
    absolute,
    abs: pad(absolute, 2),
    d: numbered("d", first?.airDate, parsed.date),
    vf: release("vf", parsed.release.resolution),
    vc: release("vc", parsed.release.videoCodec),
    ac: release("ac", parsed.release.audioCodec),
    af: release("af", parsed.release.audioChannels),
    hdr: release("hdr", parsed.release.hdr),
    source: release("source", parsed.release.source),
    group: release("group", parsed.release.group),
    lang: release("lang", parsed.release.languages.join(", ") || undefined),
    edition: release("edition", parsed.edition),
    ext: pick("ext", [suffix.replace(/^\./, "") || undefined, "file"]),
    part: release("part", parsed.part),
    id: details("id", match?.id),
    provider: details("provider", match?.provider),
    imdb: pick("imdb", [match?.ids?.imdb, "source"], [parsed.ids?.imdb, "parsed"]),
    tmdb: otherId("tmdb"),
    tvdb: otherId("tvdb"),
    rating: details("rating", match?.rating ? match.rating.toFixed(1) : undefined),
    collection: details("collection", match?.details?.collection),
    genre: details("genre", match?.details?.genres?.[0]),
    genres: details("genres", match?.details?.genres?.join(", ") || undefined),
    director: details("director", match?.details?.directors?.[0]),
    certification: details("certification", match?.details?.certification),
    network: details("network", match?.details?.network),
    orig: pick("orig", [stem, "file"]),
    kind: pick("kind", [parsed.kind.value, "file"]),
  };
  return { values, origins };
}

/** The token values of a music file: the release gives album, artist, year, disc count; the track its title and position. */
function albumValues(parsed: Parsed, match: MediaCandidate, track: AlbumTrack | undefined, original: string): TracedValues {
  const { origins, pick } = chooser();
  const { stem, suffix } = splitExtension(original);
  const tags = parsed.music?.tags;
  const names = parsed.music?.names;
  const multi = (match.discCount ?? 1) > 1;
  const disc = pick("disc", [track?.disc, "source"], [tags?.disc ?? names?.disc, "parsed"]);
  const position = pick("track", [track?.position, "source"], [tags?.track ?? names?.track, "parsed"]);
  const values: Values = {
    n: pick("n", [match.title, "source"]),
    y: pick("y", [match.year, "source"]),
    artist: pick("artist", [track?.artist, "source"], [tags?.artist, "parsed"], [match.artist, "source"]),
    albumartist: pick("albumartist", [match.artist, "source"], [tags?.albumArtist ?? tags?.artist, "parsed"]),
    album: pick("album", [match.title, "source"]),
    track: pad(position),
    disc: multi ? disc : undefined,
    discs: pick("discs", [multi ? match.discCount : undefined, "source"]),
    title: pick("title", [track?.title, "source"], [tags?.title ?? names?.title, "parsed"], [stem, "file"]),
    edition: pick("edition", [match.edition, "source"]),
    ext: pick("ext", [suffix.replace(/^\./, "") || undefined, "file"]),
    id: pick("id", [match.id, "source"]),
    provider: pick("provider", [match.provider, "source"]),
    mbid: pick("mbid", [match.ids?.musicbrainz, "source"], [parsed.ids?.musicbrainz, "parsed"]),
    orig: pick("orig", [stem, "file"]),
    kind: "track",
  };
  origins.kind = "file";
  return { values, origins };
}

export type FormatOptions = SanitizeOptions;

const ID_TOKENS = ["imdb", "tmdb", "tvdb"] as const;
const DETAIL_TOKENS = {
  movie: ["collection", "genre", "genres", "director", "certification"],
  series: ["genre", "genres", "certification", "network"],
};

/** Empty IDs alone are no answer: earlier versions stored them after an error too. */
export const idsLoaded = (c: MediaCandidate) => Boolean(c.detailsLoaded || (c.ids && Object.keys(c.ids).length));

/** The tokens without a value only because the details of the title were never loaded. */
export function unloadedTokens(match: MediaCandidate, known: Parsed["ids"] = {}): string[] {
  if (match.kind === "album") return [];
  return [
    ...(match.details ? [] : DETAIL_TOKENS[match.kind]),
    ...(idsLoaded(match) ? [] : ID_TOKENS.filter((t) => match.provider !== t && !known[t])),
  ];
}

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
 * Renders the template for one file, with its full extension suffix (`.mkv`, `.de.forced.srt`), as a sanitized
 * relative path. Every character carries the position of the part of the template that wrote it (-1: the extension).
 */
export function formatRich(template: string, input: FormatInput, values: Values, options: FormatOptions = {}): Rich {
  const parts: Part[] = [];
  walk(parseOnce(template), values, {
    text: (node) => parts.push({ kind: "text", text: rich(node.value, node.start) }),
    token: (node, value) => parts.push(value ? { kind: "value", text: rich(value, node.start) } : { kind: "missing", text: rich("") }),
  });
  // A value the source does not have leaves no empty brackets and no separator: "Frieren ()", "[720p, ]".
  const rendered = dropMissing(parts);
  return sanitizeRichPath(concat(rendered, rich(splitExtension(input.original).suffix)), options);
}

/** The relative path the template gives one file. */
export const formatPath = (template: string, input: FormatInput, options: FormatOptions = {}): string =>
  formatRich(template, input, buildValues(input), options).s;

export function presetTemplate(presetId: string, kind: Parsed["kind"]["value"]): string {
  if (kind === "track") return (PRESETS[presetId] ?? MUSIC_PRESETS[presetId] ?? PRESETS.jellyfin!).album;
  const preset = PRESETS[presetId] ?? PRESETS.jellyfin!;
  return kind === "episode" ? preset.episode : preset.movie;
}
