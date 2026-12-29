import { jaroWinkler, normalizeTitle, titleSimilarity } from "../matcher/similarity.ts";
import type { ExternalIds, FolderHint, Parsed } from "../types.ts";
import { DOUBTFUL, episodeSpan, groupRule, numberingStart, type ParseContext, RULES, resolvePending } from "./rules.ts";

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

/** A stretch of a name that says a value; `start` and `end` are positions in the name as given. */
export type Mark = { field: TracedField; start: number; end: number };

export type TracedField =
  | "title"
  | "year"
  | "season"
  | "episode"
  | "absolute"
  | "date"
  | "resolution"
  | "source"
  | "videoCodec"
  | "audioCodec"
  | "audioChannels"
  | "hdr"
  | "languages"
  | "edition"
  | "group"
  | "part"
  | "ids";

const FIELDS: Record<string, TracedField[]> = {
  year: ["year"],
  seasonEpisode: ["season", "episode"],
  crossEpisode: ["season", "episode"],
  verboseEpisode: ["season", "episode"],
  compactEpisode: ["season", "episode"],
  ordinalSeason: ["season"],
  seasonPack: ["season"],
  absoluteEpisode: ["absolute", "episode"],
  date: ["date"],
  resolution: ["resolution"],
  source: ["source"],
  videoCodec: ["videoCodec"],
  hdr: ["hdr"],
  language: ["languages"],
  edition: ["edition"],
  group: ["group"],
  part: ["part"],
};

/** Takes every match of `pattern` out of a text, keeping the position each remaining character had. */
function takeOut(text: string, at: number[], pattern: RegExp): { text: string; at: number[] } {
  const kept: number[] = [];
  let out = "";
  let from = 0;
  for (const m of text.matchAll(pattern)) {
    out += text.slice(from, m.index);
    kept.push(...at.slice(from, m.index));
    from = m.index + m[0].length;
  }
  return { text: out + text.slice(from), at: [...kept, ...at.slice(from)] };
}

/** Where the parser found what it read in one name (no folders), for explaining a new name. */
export function traceName(fileName: string): { parsed: Parsed; marks: Mark[] } {
  const { out, marks } = readName(fileName);
  return { parsed: out, marks };
}

/** Parses a single name (no folders). */
export const parseName = (fileName: string): Parsed => readName(fileName).out;

/** The rules that guess a number without a marker to be an episode. */
const UNMARKED = new Set(["absoluteEpisode", "compactEpisode"]);
const MARKED = new Set(["seasonEpisode", "crossEpisode", "verboseEpisode"]);

/**
 * `showFolder`: the name of a folder with seasons in it, where a number belongs to the title ("Room 104").
 * `explicit`: the episode is written as one (S01E06, 1x06, Folge 6), so no folder knows better.
 */
function readName(
  fileName: string,
  showFolder = false,
): { out: Parsed; explicit: boolean; marks: Mark[] } & Pick<ParseContext, "extraBy" | "looseSeason"> {
  const { stem, extension } = splitExtension(fileName);
  const out = emptyParsed();
  if (extension) out.extension = extension;

  const marks: Mark[] = [];
  const { ids } = extractIds(stem);
  if (ids) out.ids = ids;
  for (const m of stem.matchAll(ID_TAG)) marks.push({ field: "ids", start: m.index + m[0].search(/\S/), end: m.index + m[0].length });
  let rest = takeOut(
    stem,
    Array.from({ length: stem.length }, (_, i) => i),
    ID_TAG,
  );
  rest = takeOut(rest.text, rest.at, /^\s+|\s+$/g);
  let bracketGroup = false;
  const lead = /^\[([^\]]+)\]\s*/.exec(rest.text);
  if (lead) {
    out.release.group = lead[1]!.trim();
    marks.push({ field: "group", start: rest.at[1]!, end: rest.at[lead[1]!.length]! + 1 });
    rest = { text: rest.text.slice(lead[0].length), at: rest.at.slice(lead[0].length) };
    bracketGroup = true;
  }
  // CRC checksums: [A1B2C3D4]
  rest = takeOut(rest.text, rest.at, /\s*\[[0-9a-f]{8}\]/gi);
  const { text: name, at } = rest;

  const ctx: ParseContext = { name, out, hits: [], pending: [], episodeConfidence: 0, bracketGroup };
  for (const rule of RULES) if (!showFolder || !UNMARKED.has(rule.name)) rule.apply(ctx);
  resolvePending(ctx);
  groupRule.apply(ctx);

  const titleEnd = Math.min(name.length, ...ctx.hits.filter((h) => h.boundsTitle).map((h) => h.start));
  const title = cleanTitle(name.slice(0, titleEnd));
  if (title) out.title = title;
  const alt = title && altTitle(ctx, titleEnd);
  if (alt) out.altTitles = [alt];

  out.kind = guessKind(out, ctx.episodeConfidence, ctx.futureYear);

  const mark = (field: TracedField, start: number, end: number) => {
    if (end > start) marks.push({ field, start: at[start]!, end: at[end - 1]! + 1 });
  };
  // Without the separators around them
  const [from, to] = [name.slice(0, titleEnd).search(/[^\s\-–._([{)\]}]/), name.slice(0, titleEnd).replace(/[\s\-–._([{]+$/, "").length];
  if (title && from >= 0) mark("title", from, to);
  for (const h of ctx.hits) {
    for (const field of FIELDS[h.rule] ?? []) mark(field, h.start, h.end);
    if (h.rule !== "audio") continue;
    // The first of them named the codec, the first with numbers the channels
    if (!marks.some((x) => x.field === "audioCodec")) mark("audioCodec", h.start, h.end);
    if (/[1-9][ ._]?[01]$/.test(name.slice(h.start, h.end)) && !marks.some((x) => x.field === "audioChannels"))
      mark("audioChannels", h.start, h.end);
  }
  return {
    out,
    marks,
    explicit: out.episodes.length > 0 && ctx.hits.some((h) => MARKED.has(h.rule)),
    extraBy: ctx.extraBy,
    looseSeason: ctx.looseSeason,
  };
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
const EXTRA_WORDS = /\b(?:making of|behind the scenes|deleted scenes?|featurettes?|trailer|teaser|bonus|outtakes|interviews?|gag reel)\b/i;
/** As likely the name of a shelf: extras only next to a film or show. */
const VAGUE_EXTRAS_DIR = /^(?:shorts|clips|scenes|interviews)$/i;
const SAMPLE_DIR = /^(?:samples?|proof)$/i;
const DISC_DIR = /^(?:cd|disc|disk|dvd)[ ._-]*(\d{1,2})$/i;
/** `05`, `05 - Titel`, `01-02`, `E01-E02`. */
const BARE_EPISODE = /^(?:e|ep|episode|folge)?[ ._-]*(\d{1,3})(?:-e?(\d{1,3})(?=$|[ ._-]))?(?:[ ._-]+-?[ ._-]*(.+))?$/i;
/** Names a player or ripper gives: they say nothing about the film. */
const GENERIC_NAME = /^(?:movie|film|video|main|title[ _]?t?\d+|vts(?: \d+)+)$/i;

/** `Staffel 2` → 2, `Specials` → 0; undefined for every other folder. */
function seasonOfDir(name: string): number | undefined {
  if (SPECIALS_DIR.test(name)) return 0;
  const m = SEASON_DIR.exec(name) ?? SERIES_DIR.exec(name) ?? ORDINAL_DIR.exec(name);
  return m ? Number(m[1]) : undefined;
}

/** `Season 2`, `Specials`, `CD1`: a folder that holds a part of what the folder above it is. */
export const isPartFolder = (name: string): boolean => seasonOfDir(name) !== undefined || DISC_DIR.test(name);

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
function folderContext(dirs: string[], file: Parsed): FolderContext {
  const rest = [...dirs];
  const ctx: FolderContext = { extras: false, sample: false };
  let vague = false;
  for (let dir = rest.at(-1); dir; dir = rest.at(-1)) {
    const disc = DISC_DIR.exec(dir);
    const sample = SAMPLE_DIR.test(dir);
    if (!disc && !sample && !EXTRAS_DIR.test(dir)) break;
    // "Proof/Proof.2005.mkv", "Extras/Extras.S01E01.mkv" are a film and a show of that name.
    if (!disc && file.title && sameTitle(file.title, dir)) break;
    if (disc) ctx.disc = Number(disc[1]);
    else if (sample) ctx.sample = true;
    else if (VAGUE_EXTRAS_DIR.test(dir)) vague = true;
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
  if (name) ctx.parent = readName(name.replace(SITE_BEHIND_GROUP, "$1"), ctx.seasonDir !== undefined).out;
  const known = ctx.season !== undefined || (ctx.parent && (ctx.parent.year ?? ctx.parent.season ?? ctx.parent.date) !== undefined);
  if (vague && known) ctx.extras = true;
  return ctx;
}

/** Some folders have the site they came from behind the group: "…x264-GRP - example org". */
const SITE_BEHIND_GROUP =
  /((?:[xh]\.?26[456]|hevc|avc|av1|xvid|divx|web|web-?rip|blu-?ray|remux)-(?!(?:dl|8bit|10bit) )\w+) - [a-z][\w. ]*$/i;

/** A folder of several seasons: "S01-S03", "Staffel 1-3", "Seasons 1 to 3". */
const SEVERAL_SEASONS =
  /(?<![a-z0-9])(?:s\d{1,2}[ ._]*(?:-|\+|&|to|bis|und)?[ ._]*s\d{1,2}|s\d{1,2}-\d{1,2}|(?:seasons?|staffeln?)[ ._]*\d{1,2}[ ._]*(?:-|\+|&|to|bis|und)[ ._]*\d{1,2})(?![a-z0-9])/i;

const sameTitle = (a: string, b: string) => titleSimilarity(a, b) === 1;

/** "The Big Bang Theory" → "tbbt", as release groups shorten it. */
function initials(title: string): string {
  const words = title.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.length < 3 ? "" : words.map((w) => (/^\d+$/.test(w) ? w : w[0])).join("");
}

/** From here on two names written without spaces differ by a letter or two. */
const SLIP = 0.97;

/** The name without the group in front: `grp-inception`. */
function withoutPrefix(name: string): { m: RegExpExecArray | null; rest: string } {
  const m = /^([a-z0-9]{2,12})(?:-(?=\p{L})|$)/iu.exec(name);
  return { m, rest: m ? name.slice(m[0].length) : name };
}

/** All of the title or its initials, and nothing else: `grp-tdwp`, `tdwp`, `grp-inception`. */
export function isExactlyShort(name: string, title: string): boolean {
  const { m, rest } = withoutPrefix(name);
  const short = initials(title);
  if (short && (sameTitle(name, short) || sameTitle(rest, short))) return true;
  return Boolean(m && rest && sameTitle(rest, title));
}

/** What follows the release group in a name, also when the group is shortened (`r-` for RIPLEY, `itn-` for iNTENTiON). */
export function behindGroup(name: string, group: string | undefined): string | undefined {
  if (!group) return undefined;
  const [short, whole] = [/^([a-z0-9]{1,20})-(?=[\p{L}\p{N}])/iu.exec(name), group.toLowerCase()];
  const spaced = name.toLowerCase().startsWith(`${whole} `) ? name.slice(group.length + 1) : undefined;
  if (!short) return spaced;
  // The letters of the short form are in the group's name in the same order, the first one in front.
  const letters = short[1]!.toLowerCase();
  let found = 0;
  for (const c of whole) if (c === letters[found]) found++;
  return letters[0] === whole[0] && found === letters.length ? name.slice(short[0].length) : spaced;
}

/** Without a resolution that lacks its "p": `grp-needforspeed-1080-de`. Only next to a folder: "One.Piece-1080" is an episode. */
export const withoutTail = (name: string) => name.replace(/-(?:1080|2160)(?:[ -](?:de|dl|en|ger))*$/i, "");

/** Written together: `8mile`. */
export const joined = (title: string) => normalizeTitle(title).replace(/ /g, "");

/** One or more whole words of the title, written together or not: `totoro`, `bigshort`. */
function isWordsOf(name: string, title: string): boolean {
  const plain = joined(name);
  if (!/^\p{L}{4,}$/u.test(plain) || hasExtraWord(name, undefined)) return false;
  const words = normalizeTitle(title).split(" ");
  return words.some((_, from) => words.some((_, to) => to >= from && words.slice(from, to + 1).join("") === plain));
}

/** `grp-inception`, `grp-inc1080p`, `grp`, `tbbt`: the folder's title as scene groups shorten it. */
export function isShortFor(fullName: string, folder: Pick<FolderHint, "title" | "group">): boolean {
  const { title, group } = folder;
  const name = withoutTail(fullName);
  if (isExactlyShort(name, title)) return true;
  const behind = behindGroup(name, group);
  if (behind && (sameTitle(behind, title) || joined(behind) === joined(title) || isWordsOf(behind, title))) return true;
  const { m, rest } = withoutPrefix(name);
  if (!m || m[1]!.toLowerCase() !== group?.toLowerCase()) return false;
  // Behind the group's own name the start of the title is enough, but not "grp-making of".
  const letters = /^[a-z]{2,}(?=\d*[a-z]?\d*$|\d+p$)/i.exec(rest)?.[0].toLowerCase();
  // "endstation-residentevilvedetta": a slip of the pen, but not another number ("…evil2").
  const plain = [rest, title].map((s) => normalizeTitle(s).replace(/ /g, "")) as [string, string];
  const digits = plain.map((s) => s.replace(/\D/g, ""));
  // "grp-dune2" is the next film, or a second one.
  if (plain[0].startsWith(plain[1]) && /^[2-9]$/.test(plain[0].slice(plain[1].length))) return false;
  if (plain[0].length >= 10 && digits[0] === digits[1] && jaroWinkler(...plain) >= SLIP) return true;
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
  if (isShortFor(file.title, { title: folder.title, group: folder.release.group })) return "short";
  return isObfuscated(file.title) || GENERIC_NAME.test(file.title) ? "nothing" : "else";
}

const SHELF =
  /^(?:(?:my|meine|neue?|new|kinder|kids) )?(?:downloads?|movies?|films?|filme|kino|series|serien?|tv|tv ?shows?|shows?|anime|videos?|media|medien|complete|incoming|torrents?|usenet|temp|tmp|unsorted|misc)$/;

/** A folder named like a release, not like a shelf: "Inception.2010.German.1080p.BluRay-GRP". */
const isRelease = (p: Parsed) =>
  Boolean(
    (p.release.resolution || p.release.source || p.release.videoCodec) &&
      (p.year || p.episodes.length) &&
      !SHELF.test(normalizeTitle(p.title ?? "")),
  );

/**
 * The same without a year ("Jack.Reacher.German.1080p.BluRay.x264-RSG"): enough for a suggestion when the file is a short
 * form of it or scrambled. Anything else can be an extra, an episode or another part of a collection.
 */
const isUndatedRelease = (p: Parsed, file: string | undefined) =>
  Boolean(
    file &&
      p.title &&
      (isObfuscated(file) || isShortFor(file, { title: p.title, group: p.release.group })) &&
      p.release.group &&
      p.release.resolution &&
      (p.release.source || p.release.videoCodec) &&
      !p.episodes.length &&
      p.season === undefined &&
      !SHELF.test(normalizeTitle(p.title ?? "")),
  );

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
  if (relation === "else" && !fileKnows && parentKnows && hasExtraWord(out.title!, parent.title)) {
    out.extra = true;
    return;
  }

  if (!fileKnows && parentKnows && !out.title) out.fromFolder = true;
  if (relation === "same" || !out.title) {
    // The folder writes the title as people do, but the file's stays: it is what a remembered decision goes by.
    out.title ??= parent.title;
    out.year ??= parent.year;
    if (parent.kind.value !== "episode" || !fileKnows) out.edition ??= parent.edition;
    if (out.kind.value !== "episode" && parentKnows) adoptKind(out, parent);
    else if (out.kind.value === "unknown" && parent.kind.value !== "unknown") out.kind = parent.kind;
  } else if (relation === "short" && (fileKnows || parentKnows)) {
    out.fromFolder = true;
    out.title = parent.title;
    out.year ??= parent.year;
    out.edition ??= parent.edition;
    if (!fileKnows) adoptKind(out, parent);
  } else if (!fileKnows && parentKnows && (isRelease(parent) || relation === "nothing")) {
    // The release folder names a film, the file something else: probably it, but the user should look.
    if (relation === "else" || !isRelease(parent) || GENERIC_NAME.test(out.title!)) out.folderGuess = true;
    out.fromFolder = true;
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
  if (out.kind.value !== parent.kind.value || out.kind.confidence < parent.kind.confidence) out.kind = parent.kind;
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

/** A word for an extra that the folder's title does not have ("Interview with the Vampire"). */
function hasExtraWord(title: string, folder: string | undefined): boolean {
  const plain = (s: string) => s.toLowerCase().replace(/[._-]+/g, " ");
  const words = plain(title).match(new RegExp(EXTRA_WORDS, "g")) ?? [];
  return words.some((w) => !folder || !plain(folder).includes(w));
}

/** What follows the show's title in a file name: `24 05` → ` 05`; undefined when it does not start with it. */
function behindTitle(stem: string, title: string | undefined): string | undefined {
  const words = title?.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!words?.length) return undefined;
  const m = new RegExp(`^(?:[a-z0-9]{2,12}-)?${words.join("[^\\p{L}\\p{N}]*")}(?![\\p{L}\\p{N}])`, "iu").exec(stem);
  return m ? stem.slice(m[0].length) : undefined;
}

/** The end of the name, or what stands behind an episode number in a release. */
const BEHIND_NUMBER = "(?=$|[ ._-]+(?:\\d{3,4}[pi]|1080|2160|german|web|blu-?ray|[xh]\\.?26[45]|avc|hevc|ac3|dd|dl)(?![a-z]))";
const LONG_NUMBER = new RegExp(`(?<=[ ._-])(\\d{2})(0[1-9]|[1-9]\\d)${BEHIND_NUMBER}`, "gi");

/**
 * "show-1401" in a folder of season 14: the file read with the number written out. Only behind the title of the show and
 * with no words after it ("Mayday 1001 Nacht"); without the folder it could be anything.
 */
function readLongNumber({ stem, suffix }: { stem: string; suffix: string }, file: Parsed, season: number | undefined, parent?: Parsed) {
  if (season === undefined || season < 10 || !parent?.title) return undefined;
  if (file.episodes.length || file.date || file.year !== undefined || file.absolute !== undefined) return undefined;
  const numbers = [...stem.matchAll(LONG_NUMBER)].filter((m) => Number(m[1]) === season && !/^(?:1080|1440|2160)$/.test(m[0]));
  const [m] = numbers;
  if (!m || numbers.length > 1) return undefined;
  const read = readName(`${stem.slice(0, m.index)}S${m[1]}E${m[2]}${stem.slice(m.index + 4)}${suffix}`);
  if (!["same", "short"].includes(compareTitles(read.out, parent)) || !read.out.title) return undefined;
  read.out.kind = { value: "episode", confidence: 0.8 };
  return read;
}

/** The number of a file in a season folder: `03`, `E03 - Titel`, `Dark 03`, `01-02`. */
function bareEpisode(stem: string, season: number | undefined): { episodes: number[]; sure: boolean } | undefined {
  // A date is none: "17.03.2024".
  if (/^\d{4}$|^\d{1,2}[ ._-]\d{1,2}[ ._-]\d{4}(?!\d)/.test(stem)) return undefined;
  const m = BARE_EPISODE.exec(stem);
  if (!m) return undefined;
  const [first, last] = [Number(m[1]), m[2] && Number(m[2])];
  // "13 Reasons Why 05": the number written like an episode is the likelier one.
  const behind = !m[1]!.startsWith("0") && m[3] && /[ ._](0\d)$/.exec(m[3]);
  if (behind) return { episodes: [Number(behind[1])], sure: false };
  // "05-7 Zwerge" is written with fewer digits, so it is a title.
  if (!last || m[2]!.length < m[1]!.length) return { episodes: [first], sure: true };
  // "1-05" is season and episode, or nobody knows.
  if (m[2]!.length > m[1]!.length) return first === season ? { episodes: [last], sure: true } : { episodes: [first], sure: false };
  // "01-02" in season 1 can be read both ways.
  const span = episodeSpan(first, [last], true, false);
  return { ...span, sure: span.sure && first !== season };
}

/**
 * Parses a path: the file name plus its folders as context.
 * `Serie/Staffel 2/03.mkv` yields title, season and episode.
 */
export function parse(path: string): Parsed {
  const segments = path.split(/[\\/]+/).filter(Boolean);
  const fileName = segments.pop() ?? "";
  let read = readName(fileName);
  const { season: seasonFromDir, seasonDir, parent, disc, extras, sample } = folderContext(segments, read.out);
  const inSeries = seasonFromDir !== undefined || parent?.season !== undefined;
  const { stem, suffix } = splitExtension(fileName);
  const rest = inSeries ? behindTitle(stem, parent?.title) : undefined;
  if (rest && /\d/.test(parent!.title!)) {
    // "Room 104/…/room.104.105": what is left of the name once the numbers of the title are gone.
    read = readName(`X${rest}${suffix}`);
    read.out.title = parent!.title;
    read.out.altTitles = undefined;
  }
  // What the folder says about the episode counts more; if the file says another one, the user should look.
  const long = readLongNumber({ stem, suffix }, read.out, seasonFromDir ?? parent?.season, parent);
  if (long && !parent!.episodes.length) read = long;
  const otherEpisode = Boolean(long && parent!.episodes.length && !parent!.episodes.includes(long.out.episodes[0]!));
  const { out } = read;

  if (read.looseSeason && seasonFromDir) out.season = seasonFromDir;
  if (sample) out.sample = true;
  const oneEpisode = seasonFromDir === undefined && (parent?.episodes.length ?? 0) > 0;
  if (inSeries && !oneEpisode && !read.explicit && read.extraBy !== "suffix") {
    // In a season folder the number in front is the episode, whatever its title says: "05 - The 2nd Season".
    const season = seasonFromDir ?? parent!.season;
    // "13 Reasons Why - 05": without a separator behind it the number in front only counts when there is no other.
    const noOther = !out.episodes.length && !out.date && !out.extra;
    const found =
      (rest ? bareEpisode(rest, season) : undefined) ??
      (noOther || /^(?:e|ep|episode|folge)?[ ._-]*\d{1,3}(?:-e?\d{1,3})?(?:$|[ _]*[-–][ _]|\.[ _])/i.test(stem)
        ? bareEpisode(stem, season)
        : undefined);
    // "dark.203" in "Dark.S02": read as season and episode already, and the folder agrees.
    const agrees = out.episodes.length > 0 && out.season === season;
    if (found && !agrees && out.absolute !== found.episodes[0]) {
      out.episodes = found.episodes;
      out.season = season;
      out.absolute = undefined;
      out.date = undefined;
      out.extra = undefined;
      out.title = undefined;
      out.altTitles = undefined;
      out.year = undefined;
      out.yearGuess = undefined;
      out.kind = { value: "episode", confidence: found.sure ? 0.8 : DOUBTFUL };
    }
  }
  if (read.extraBy === "word" && !hasExtraWord(stem, parent?.title)) out.extra = undefined;
  // "Movie (2010)/Extras/Interview.mkv"; a special has a number, a film of its own a year.
  if (extras && !out.episodes.length && !out.date && out.year === undefined) out.extra = true;

  if (out.season === undefined && out.kind.value === "episode") {
    const season = seasonFromDir ?? parent?.season;
    if (season !== undefined) {
      out.season = season;
      // "Dark/Staffel 2/Dark - 03": the folder makes the number an episode of the season. It stays known
      // as absolute, for shows whose files count through ("Season 21/One Piece - 1071").
      out.kind = { value: "episode", confidence: out.episodes.length > 4 ? DOUBTFUL : Math.max(out.kind.confidence, 0.8) };
    }
  }

  if (seasonDir) adoptRelease(out, seasonDir);
  if (parent) {
    const ownTitle = out.title;
    mergeFolder(out, parent);
    // "Fear.the.Walking.Dead.S03…/grp-walkingdead.s02e01": the short form can just as well be another show.
    const otherSeason = Boolean(out.season && parent.season) && out.season !== parent.season && !SEVERAL_SEASONS.test(segments.join("/"));
    if (otherEpisode || (otherSeason && out.fromFolder)) out.folderGuess = true;
    // "Show.S08E20a.German-GRP/grp-show-820.mkv": the folder names the part of this episode.
    const sameEpisode = out.episodes.length === 0 || out.episodes.join() === parent.episodes.join();
    if (parent.episodes.length > 0 && sameEpisode && out.part === undefined) {
      if (parent.part !== undefined) out.part = parent.part;
      else if (parent.partHint !== undefined && out.partHint === undefined) {
        out.partHint = parent.partHint;
        out.partNamed = parent.partNamed;
      }
    }
    adoptRelease(out, parent);
    // Scene files are often abbreviated ("tvs-tmithc-301.mkv"), their folder is not. The matcher falls
    // back to it. Only folders that look like a release: "Downloads" is no title.
    if (
      parent.title &&
      (isRelease(parent) || isUndatedRelease(parent, ownTitle) || (parent.season !== undefined && isRelease({ ...parent, episodes: [0] })))
    ) {
      const { kind, year, season, episodes, absolute, date } = parent;
      out.folder = {
        name: segments.join("/"),
        title: parent.title,
        ownTitle,
        kind,
        year,
        season,
        episodes,
        absolute,
        date,
        group: parent.release.group,
      };
    }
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

/**
 * Turns the hints of split episodes into parts: only when several files are the same episode and
 * their numbers differ. A lone "Teil 2" is the title of its episode.
 */
export function assignParts(files: Parsed[]): void {
  const groups = new Map<string, Parsed[]>();
  for (const p of files) {
    if (p.sample || p.extra || p.kind.value !== "episode" || (p.episodes.length === 0 && !p.date)) continue;
    const key = [normalizeTitle(p.title ?? ""), p.season, p.episodes.join(), p.date].join("|");
    const group = groups.get(key);
    if (group) group.push(p);
    else groups.set(key, [p]);
  }
  for (const group of groups.values()) {
    if (group.some((p) => p.part !== undefined || p.partHint === undefined)) continue;
    if (new Set(group.map((p) => p.partHint)).size < 2) continue;
    for (const p of group) p.part = p.partHint;
  }
}

/** Words releases carry that no rule needs and that say nothing against a file: who streamed it, how it is coded. */
const HARMLESS = new Set(
  "amzn nf dsnp atvp hmax hulu pcok pmtp stan crav itunes ip mubi uhd 10bit 8bit sdr hybrid retail web hd".split(" "),
);

/**
 * The words of a name behind the title that no rule here reads: they may say something about the file that nobody
 * compares. The release group is read, so it is not among them. `titles`: what the film or series and its episode are
 * known by.
 */
export function unreadWords(fileName: string, titles: string[] = []): string[] {
  const { stem } = splitExtension(fileName.split(/[\\/]+/).pop() ?? "");
  let name = extractIds(stem).rest.trim();
  const lead = /^\[([^\]]+)\]\s*/.exec(name);
  if (lead) name = name.slice(lead[0].length);
  name = name.replace(/\s*\[[0-9a-f]{8}\]/gi, "");
  const ctx: ParseContext = { name, out: emptyParsed(), hits: [], pending: [], episodeConfidence: 0, bracketGroup: Boolean(lead) };
  for (const rule of RULES) rule.apply(ctx);
  resolvePending(ctx);
  groupRule.apply(ctx);

  const plain = (w: string) =>
    w
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, "");
  const words = [...name.matchAll(/[^. _()[\]{}+,-]+/g)].map((m) => ({ text: m[0], at: m.index, plain: plain(m[0]) }));
  // The first run of each known title is the title
  const title = new Set<number>();
  for (const known of titles) {
    const parts = known
      .split(/[. _()[\]{}+,-]+/)
      .map(plain)
      .filter(Boolean);
    if (!parts.length) continue;
    const at = words.findIndex((_, i) => !title.has(i) && parts.every((part, j) => words[i + j]?.plain === part));
    if (at >= 0) for (let j = 0; j < parts.length; j++) title.add(at + j);
  }
  const boundaries = ctx.hits.filter((h) => h.boundsTitle).map((h) => h.start);
  // A name without a title we know and without a tag is all title, and a foreign one stands before the first tag
  if (!title.size && !boundaries.length) return [];
  const from = title.size ? 0 : Math.min(...boundaries);
  return (
    words
      // A lone digit is half of a channel count ("7.1")
      .filter((w, i) => !title.has(i) && w.plain && !/^\d$/.test(w.plain) && !HARMLESS.has(w.plain) && w.at >= from)
      .filter((w) => !ctx.hits.some((h) => w.at < h.end && w.at + w.text.length > h.start))
      .map((w) => w.text)
  );
}
