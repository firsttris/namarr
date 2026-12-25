import { titleSimilarity } from "../matcher/similarity.ts";
import type { ExternalIds, Parsed } from "../types.ts";
import { groupRule, numberingStart, type ParseContext, RULES, resolvePending } from "./rules.ts";

export * from "./rules.ts";

/** `iso`: disc images count as movies by their name; ffprobe cannot read them, so quality comes from the name only. */
export const VIDEO_EXTENSIONS = ["mkv", "mp4", "avi", "m4v", "mov", "wmv", "ts", "m2ts", "webm", "mpg", "mpeg", "flv", "iso"];
export const SUBTITLE_EXTENSIONS = ["srt", "ass", "ssa", "sub", "idx", "sup", "vtt"];
/** Music files; `lrc` (synced lyrics) travels with its track as a sidecar. */
export const AUDIO_EXTENSIONS = ["flac", "mp3", "m4a", "aac", "ogg", "opus", "wav", "wma", "aiff", "aif", "ape", "wv", "alac"];
export const SIDECAR_EXTENSIONS = [...SUBTITLE_EXTENSIONS, "nfo", "jpg", "jpeg", "png", "txt", "lrc"];
const KNOWN_EXTENSIONS = new Set([...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS, ...SIDECAR_EXTENSIONS]);

/** Tags between the base name and a subtitle extension: Movie.de.forced.srt */
const SUBTITLE_TAG = /^(?:[a-z]{2,3}(?:-[a-z]{2})?|forced|sdh|cc|hi|default)$/i;

export type SplitName = { stem: string; extension?: string; suffix: string };

/** Splits `name.de.forced.srt` into stem `name`, extension `srt` and suffix `.de.forced.srt`. */
export function splitExtension(fileName: string): SplitName {
  const parts = fileName.split(".");
  const ext = parts.length > 1 ? parts.at(-1)!.toLowerCase() : undefined;
  if (!ext || !KNOWN_EXTENSIONS.has(ext)) return { stem: fileName, suffix: "" };
  let cut = parts.length - 1;
  if (SUBTITLE_EXTENSIONS.includes(ext)) {
    while (cut > 1 && SUBTITLE_TAG.test(parts[cut - 1]!) && parts.length - cut < 3) cut--;
  }
  return { stem: parts.slice(0, cut).join("."), extension: ext, suffix: `.${parts.slice(cut).join(".")}` };
}

/**
 * `[tvdbid-72073]`, `{tvdb-72073}`, `[tmdbid=1399]`, `{imdb-tt0106145}`, `[anidb-17617]`, and for
 * music the MusicBrainz release: `[mbid-2d1b1a0c-…]`.
 */
const ID_TAG =
  /\s*[[{]\s*(tmdb|tvdb|imdb|anidb|mbid|musicbrainz)(?:id)?\s*[-=:]\s*(tt\d+|\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s*[\]}]/gi;

/** Reads external IDs from a name and returns the name without them. */
export function extractIds(name: string): { ids?: ExternalIds; rest: string } {
  let ids: ExternalIds | undefined;
  const rest = name.replace(ID_TAG, (_, source: string, id: string) => {
    const key = /^(mbid|musicbrainz)$/i.test(source) ? "musicbrainz" : (source.toLowerCase() as keyof ExternalIds);
    ids = { ...ids, [key]: id.toLowerCase() };
    return "";
  });
  return { ids, rest };
}

function emptyParsed(): Parsed {
  return { kind: { value: "unknown", confidence: 0 }, episodes: [], release: { languages: [] } };
}

const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX"];

function cleanTitle(raw: string): string | undefined {
  const title = raw
    .replace(/[._]+/g, " ")
    .replace(/\(\s*\)|\[\s*\]/g, " ")
    .replace(/[\s\-–([{]+$/g, "")
    .replace(/^[\s\-–)\]}]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    // The databases number these films in Roman.
    .replace(/^(star wars episode )([1-9])(?!\d)/i, (_, films: string, n: string) => films + ROMAN[Number(n)]);
  return title || undefined;
}

/** Parses a single name (no folders). */
export function parseName(fileName: string): Parsed {
  const { stem, extension } = splitExtension(fileName);
  const out = emptyParsed();
  if (extension) out.extension = extension;

  const { ids, rest } = extractIds(stem);
  if (ids) out.ids = ids;
  let name = rest.trim();
  let bracketGroup = false;
  const lead = /^\[([^\]]+)\]\s*/.exec(name);
  if (lead) {
    out.release.group = lead[1]!.trim();
    name = name.slice(lead[0].length);
    bracketGroup = true;
  }
  // CRC checksums: [A1B2C3D4]
  name = name.replace(/\s*\[[0-9a-f]{8}\]/gi, "");

  const ctx: ParseContext = { name, out, hits: [], pending: [], episodeConfidence: 0, bracketGroup };
  for (const rule of RULES) rule.apply(ctx);
  resolvePending(ctx);
  groupRule.apply(ctx);

  const titleEnd = Math.min(name.length, ...ctx.hits.filter((h) => h.boundsTitle).map((h) => h.start));
  const title = cleanTitle(name.slice(0, titleEnd));
  if (title) out.title = title;
  const alt = title && altTitle(ctx, titleEnd);
  if (alt) out.altTitles = [alt];

  out.kind = guessKind(out, ctx.episodeConfidence, ctx.futureYear);
  return out;
}

/** The title together with the season or language that ended it, when that word may belong to it. */
function altTitle(ctx: ParseContext, titleEnd: number): string | undefined {
  const last = ctx.hits.find((h) => h.start === titleEnd && h.boundsTitle);
  if (last?.rule === "ordinalSeason") return cleanTitle(ctx.name.slice(0, last.end));
  if (last?.rule !== "language") return undefined;
  // Only right in front of the year or the episode: "The.Good.German.2006", not "Inception.German.1080p".
  const next = Math.min(numberingStart(ctx), ctx.hits.find((h) => h.rule === "year")?.start ?? Number.POSITIVE_INFINITY);
  return /^[ ._([-]*$/.test(ctx.name.slice(last.end, next)) && next <= ctx.name.length
    ? cleanTitle(ctx.name.slice(0, last.end))
    : undefined;
}

function guessKind(out: Parsed, episodeConfidence: number, futureYear = false): Parsed["kind"] {
  if (out.episodes.length > 0 || out.absolute !== undefined || out.date !== undefined) {
    return { value: "episode", confidence: episodeConfidence };
  }
  if (out.season !== undefined) return { value: "episode", confidence: 0.7 };
  const hasRelease = Boolean(out.release.resolution || out.release.source || out.release.videoCodec);
  if (out.year !== undefined) return { value: "movie", confidence: hasRelease ? 0.85 : 0.6 };
  if ((hasRelease || futureYear) && out.title) return { value: "movie", confidence: 0.4 };
  return { value: "unknown", confidence: 0 };
}

const RELEASE_TAIL = "(?=$|[ ._\\-([{])(.*)$";
/** `Staffel 2`, `S02`, `Season 02 [1080p]`, `Staffel 2 (2019)`. */
const SEASON_DIR = new RegExp(`^(?:season|staffel|s)[ ._-]*(\\d{1,2})${RELEASE_TAIL}`, "i");
/** `Series 2 (2005)`, but not "Series 7 The Contenders". */
const SERIES_DIR = /^series[ ._-]*(\d{1,2})\s*(?:[([].*)?$/i;
/** `2. Staffel`, `2nd Season`. */
const ORDINAL_DIR = new RegExp(`^(\\d{1,2})(?:\\.|st|nd|rd|th)[ ._-]*(?:staffel|season)${RELEASE_TAIL}`, "i");
const SPECIALS_DIR = /^(?:specials|extras)$/i;
const EXTRAS_DIR =
  /^(?:trailers?|featurettes?|extras|bonus|making[ ._-]of|behind[ ._-]the[ ._-]scenes|deleted[ ._-]scenes|interviews|scenes|clips|shorts)$/i;
const EXTRA_WORDS = /\b(?:making of|behind the scenes|deleted scenes?|featurettes?|trailer|teaser|bonus|outtakes|interviews?)\b/i;
const SAMPLE_DIR = /^(?:samples?|proof)$/i;
const DISC_DIR = /^(?:cd|disc|disk|dvd)[ ._-]*(\d{1,2})$/i;
const BARE_EPISODE = /^(?:e|ep|episode|folge)?[ ._-]*(\d{1,3})(?:[ ._-]+-?[ ._-]*(.+))?$/i;
/** Names a player or ripper gives: they say nothing about the film. */
const GENERIC_NAME = /^(?:movie|film|video|main|title[ _]?t?\d+|vts(?: \d+)+)$/i;

/** `Staffel 2` → 2, `Specials` → 0; undefined for every other folder. */
function seasonOfDir(name: string): number | undefined {
  if (SPECIALS_DIR.test(name)) return 0;
  const m = SEASON_DIR.exec(name) ?? SERIES_DIR.exec(name) ?? ORDINAL_DIR.exec(name);
  return m ? Number(m[1]) : undefined;
}

type FolderContext = {
  season?: number;
  /** The season folder's own release tags. */
  seasonDir?: Parsed;
  /** The nearest folder that names something: series, movie or release. */
  parent?: Parsed;
  disc?: number;
  extras: boolean;
  sample: boolean;
};

/** Reads the folders from the file upwards: disc, extras and sample folders, then the season, then the title. */
function folderContext(dirs: string[]): FolderContext {
  const rest = [...dirs];
  const ctx: FolderContext = { extras: false, sample: false };
  for (let dir = rest.at(-1); dir; dir = rest.at(-1)) {
    const disc = DISC_DIR.exec(dir);
    const sample = SAMPLE_DIR.test(dir);
    if (!disc && !sample && !EXTRAS_DIR.test(dir)) break;
    if (disc) ctx.disc = Number(disc[1]);
    else if (sample) ctx.sample = true;
    else ctx.extras = true;
    rest.pop();
    if (SPECIALS_DIR.test(dir)) {
      ctx.season = 0;
      break;
    }
  }
  const dir = rest.at(-1);
  const season = dir === undefined ? undefined : seasonOfDir(dir);
  if (season !== undefined) {
    // "Staffel 2/Extras/01.mkv" is still a special of the show, not of season 2.
    ctx.season ??= season;
    ctx.seasonDir = parseName(dir!);
    rest.pop();
  }
  const name = rest.at(-1);
  if (name) ctx.parent = parseName(name);
  return ctx;
}

const sameTitle = (a: string, b: string) => titleSimilarity(a, b) === 1;

/** "The Big Bang Theory" → "tbbt", as release groups shorten it. */
function initials(title: string): string {
  const words = title.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.length < 3 ? "" : words.map((w) => (/^\d+$/.test(w) ? w : w[0])).join("");
}

/** `grp-inception`, `grp-inc1080p`, `grp`, `tbbt`: the folder's title as scene groups shorten it. */
function isShortFor(name: string, folder: Parsed): boolean {
  const title = folder.title!;
  const m = /^([a-z0-9]{2,12})(?:-(?=\p{L})|$)/iu.exec(name);
  const rest = m ? name.slice(m[0].length) : name;
  const short = initials(title);
  if (short && (sameTitle(name, short) || sameTitle(rest, short))) return true;
  if (m && rest && sameTitle(rest, title)) return true;
  if (!m || m[1]!.toLowerCase() !== folder.release.group?.toLowerCase()) return false;
  // Behind the group's own name the start of the title is enough, but not "grp-making of".
  const letters = /^[a-z]{2,}(?=\d*[a-z]?\d*$|\d+p$)/i.exec(rest)?.[0].toLowerCase();
  return (
    !rest ||
    (letters !== undefined &&
      title
        .toLowerCase()
        .replace(/[^a-z]/g, "")
        .startsWith(letters))
  );
}

/** One word of mixed letters and digits, as Usenet posts have it: `a8f7d6b5c3`. */
const isObfuscated = (title: string) => /^(?=.*\d)(?=.*[a-z])[a-z0-9]{8,}$/i.test(title) && (title.match(/\d+/g)?.length ?? 0) > 1;

/**
 * What the file's title says next to the folder's: `same` title, a `short` form of it (group prefix,
 * initials), `nothing` (no title, a generic or scrambled name), or something `else`.
 */
function compareTitles(file: Parsed, folder: Parsed): "same" | "short" | "nothing" | "else" {
  if (!file.title) return "nothing";
  if (!folder.title) return "else";
  if (sameTitle(file.title, folder.title)) return "same";
  if (isShortFor(file.title, folder)) return "short";
  return isObfuscated(file.title) || GENERIC_NAME.test(file.title) ? "nothing" : "else";
}

/** A folder named like a release, not like a shelf: "Inception.2010.German.1080p.BluRay-GRP". */
const isRelease = (p: Parsed) =>
  Boolean((p.release.resolution || p.release.source || p.release.videoCodec) && (p.year || p.episodes.length));

/**
 * File and folder each know a part: whoever knows more about title, year and episode decides. The one
 * place where the two are weighed; `out` is the file.
 */
function mergeFolder(out: Parsed, parent: Parsed): void {
  const relation = compareTitles(out, parent);
  const fileKnows = out.kind.value === "episode" || out.year !== undefined;
  // A whole season does not say which episode the file is.
  const parentKnows =
    parent.date !== undefined || parent.episodes.length > 0 || (parent.kind.value === "movie" && parent.year !== undefined);

  // "Inception.2010…/making.of.inception.mkv": next to a film these words are no title.
  if (relation === "else" && !fileKnows && parentKnows && EXTRA_WORDS.test(out.title!)) {
    out.extra = true;
    return;
  }

  if (relation === "same" || !out.title) {
    // The folder writes the title as people do, but the file's stays: it is what a remembered decision goes by.
    out.title ??= parent.title;
    out.year ??= parent.year;
    if (parent.kind.value !== "episode" || !fileKnows) out.edition ??= parent.edition;
    if (out.kind.value !== "episode" && parentKnows) adoptKind(out, parent);
    else if (out.kind.value === "unknown" && parent.kind.value !== "unknown") out.kind = parent.kind;
  } else if (relation === "short" && (fileKnows || parentKnows)) {
    out.title = parent.title;
    out.year ??= parent.year;
    out.edition ??= parent.edition;
    if (!fileKnows) adoptKind(out, parent);
  } else if (!fileKnows && parentKnows && (isRelease(parent) || relation === "nothing")) {
    // The release folder names a film, the file something else: probably it, but the user should look.
    if (relation === "else" || !isRelease(parent) || GENERIC_NAME.test(out.title!)) out.folderGuess = true;
    out.title = parent.title;
    out.year = parent.year;
    out.edition ??= parent.edition;
    adoptKind(out, parent);
  }

  // "grp-dark.103" in "Dark.S01…": the folder confirms the season the file's number was read as. Not for
  // "204-205": the span stays doubtful.
  if (parent.season !== undefined && out.season === parent.season && out.episodes.length === 1 && out.absolute === undefined) {
    out.kind = { value: "episode", confidence: Math.max(out.kind.confidence, 0.8) };
  }
}

/** Kind and numbering of the folder for a file that has none. */
function adoptKind(out: Parsed, parent: Parsed): void {
  out.kind = parent.kind;
  if (parent.kind.value !== "episode") return;
  out.season = parent.season;
  out.episodes = [...parent.episodes];
  out.absolute = parent.absolute;
  out.date = parent.date;
}

function adoptRelease(out: Parsed, from: Parsed): void {
  out.release.group ||= from.release.group;
  for (const lang of from.release.languages) if (!out.release.languages.includes(lang)) out.release.languages.push(lang);
  out.release.resolution ??= from.release.resolution;
  out.release.source ??= from.release.source;
}

/** The number of a file in a season folder: `03`, `E03 - Titel`, `Dark 03`. */
function bareEpisode(stem: string, series: string | undefined): number | undefined {
  if (/^\d{4}$/.test(stem)) return undefined;
  const plain = stem.replace(/[._]+/g, " ").trim();
  const words = series?.replace(/[._]+/g, " ").trim();
  const named = words && plain.toLowerCase().startsWith(`${words.toLowerCase()} `) ? plain.slice(words.length).trim() : undefined;
  const m = BARE_EPISODE.exec(stem) ?? (named ? BARE_EPISODE.exec(named) : null);
  return m ? Number(m[1]) : undefined;
}

/**
 * Parses a path: the file name plus its folders as context.
 * `Serie/Staffel 2/03.mkv` yields title, season and episode.
 */
export function parse(path: string): Parsed {
  const segments = path.split(/[\\/]+/).filter(Boolean);
  const fileName = segments.pop() ?? "";
  const out = parseName(fileName);
  const { season: seasonFromDir, seasonDir, parent, disc, extras, sample } = folderContext(segments);

  if (sample) out.sample = true;
  const inSeries = seasonFromDir !== undefined || parent?.season !== undefined;
  const oneEpisode = seasonFromDir === undefined && (parent?.episodes.length ?? 0) > 0;
  if (inSeries && !oneEpisode && out.episodes.length === 0 && !out.date && !out.extra) {
    const number = bareEpisode(splitExtension(fileName).stem, parent?.title);
    if (number !== undefined) {
      out.episodes = [number];
      out.title = undefined;
      out.year = undefined;
      out.kind = { value: "episode", confidence: 0.8 };
    }
  }
  // "Movie (2010)/Extras/Interview.mkv"; a special has a number, a film of its own a year.
  if (extras && !out.episodes.length && !out.date && out.year === undefined) out.extra = true;

  if (out.season === undefined && out.kind.value === "episode") {
    const season = seasonFromDir ?? parent?.season;
    if (season !== undefined) {
      out.season = season;
      // "Dark/Staffel 2/Dark - 03": the folder makes the number an episode of the season. It stays known
      // as absolute, for shows whose files count through ("Season 21/One Piece - 1071").
      out.kind = { value: "episode", confidence: Math.max(out.kind.confidence, 0.8) };
    }
  }

  if (seasonDir) adoptRelease(out, seasonDir);
  if (parent) {
    mergeFolder(out, parent);
    adoptRelease(out, parent);
  }
  if (disc !== undefined && out.kind.value === "movie") out.part ??= disc;

  // IDs from any folder above: "Serie (1993) [tvdbid-72073]/Season 01/…"; the nearest wins.
  const own = out.ids;
  for (const dir of segments) {
    const { ids } = extractIds(dir);
    if (ids) out.ids = { ...out.ids, ...ids };
  }
  if (own) out.ids = { ...out.ids, ...own };
  return out;
}
