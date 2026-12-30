import { mapLimit } from "../concurrency.ts";
import { idsLoaded } from "../formatter/index.ts";
import { msg } from "../i18n.ts";
import { type AlbumFile, type AlbumMatch, hasNoTitle, isNoAlbumOfThem, isPileOfSingles, type Listen, matchAlbum } from "../music/match.ts";
import { pacer } from "../pace.ts";
import { behindGroup, isExactlyShort, isShortFor, joined, withoutTail } from "../parser/index.ts";
import type {
  AlbumTrack,
  EpisodeInfo,
  EpisodeOrder,
  FolderHint,
  MediaCandidate,
  MetadataProvider,
  MusicProvider,
  Parsed,
} from "../types.ts";
import { normalizeTitle, titleSimilarity } from "./similarity.ts";

export * from "./similarity.ts";

export const NO_MATCH = msg("matcher_reason_noMatch");
/** The source did not answer; files of watch folders and the hook are looked up again later. */
export const SOURCE_FAILED = msg("matcher_reason_sourceFailed");
export const DOUBLE_EPISODE = msg("matcher_reason_doubleEpisode");
export const EPISODE_NOT_FOUND = msg("matcher_reason_episodeNotFound");
export const ID_FROM_FOLDER = msg("matcher_reason_idFromFolder");
/** Requests for details at once; the source's own limiter keeps its rate. */
const DETAILS_CONCURRENCY = 8;
/** The highest confidence of a match that rests on an assumption: a suggestion, never automatic. */
export const ASSUMED = 0.85;
/** The episode was counted through, not read: which one it is stays an assumption. */
export const COUNTED = msg("matcher_reason_absoluteNumber");
export const TITLE_FROM_FOLDER = msg("matcher_reason_titleFromFolder");
/** Several entries are called like that, and the one people know was taken. */
export const KNOWN_TITLE = msg("matcher_reason_knownTitle");
export const FOLDER_SHARED = msg("matcher_reason_folderShared");

export const AUTO_THRESHOLD = 0.9;
export const SUGGEST_THRESHOLD = 0.6;

export type MatchDecision = "auto" | "suggest" | "manual";

/** Ab 0,9 automatisch, 0,6 bis 0,9 Vorschlag, darunter manuelle Auswahl. */
export function classify(confidence: number, auto = AUTO_THRESHOLD, suggest = SUGGEST_THRESHOLD): MatchDecision {
  if (confidence >= auto) return "auto";
  if (confidence >= suggest) return "suggest";
  return "manual";
}

export type ScoredCandidate = { candidate: MediaCandidate; score: number };

export type MatchResult = {
  best?: MediaCandidate;
  episodes: EpisodeInfo[];
  alternatives: ScoredCandidate[];
  confidence: number;
  reasons: string[];
  overridden?: boolean;
  /** Albums: the track of the release this file is. */
  track?: AlbumTrack;
  /** Albums: the file is on no track of the release (a hidden or bonus track); `track` holds its own numbering. */
  extraTrack?: boolean;
  /** Music: its folder is no album, the file was looked up on its own; a choice for it holds for it alone. */
  alone?: boolean;
  /** Music: the recordings the file sounds like (AcoustID) and how sure that is, for choosing another release later. */
  heard?: Record<string, number>;
  /** Series: how many episodes the source lists for the season of this file. */
  seasonSize?: number;
  /** Series: the name carries the title of another episode of the season. */
  otherTitle?: boolean;
  /** The source did not answer for this title (network, limit, key): not "no match", but "not known yet". */
  sourceFailed?: boolean;
  /** The template needs details of the title that the source did not give yet, or that nobody is there to ask for. */
  detailsFailed?: "noAnswer" | "noSource";
};

/** A learned manual decision: "this release group / title is always this series". */
export type MatchOverride = {
  pattern: string;
  provider: string;
  externalId: string;
  seasonOffset?: number;
};

export type MatchInput = { key: string; parsed: Parsed /** Path of the file, for what its name says beyond `parsed`. */; file?: string };

export type MatchOptions = {
  language?: string;
  order?: EpisodeOrder;
  overrides?: MatchOverride[];
  /** Called after each group, for progress reporting. */
  onProgress?: (done: number, total: number) => void;
  /** A title whose lookup failed; its files get `sourceFailed`, the other titles go on. */
  onError?: (error: unknown, title: string) => void;
  /** Music: what a file sounds like, asked only about those that would wait otherwise. */
  listen?: Listen;
};

/** "2nd Season", "Season 2", "Staffel 2", "II", a trailing "2": which season a title names. */
export function seasonOfTitle(title: string): number | undefined {
  const t = title.toLowerCase().trim();
  const m = /\b(\d+)(?:st|nd|rd|th) season\b/.exec(t) ?? /\b(?:season|staffel|part|cour)\s*(\d+)\b/.exec(t) ?? /[\s:]+(\d)$/.exec(t);
  if (m) return Number(m[1]);
  const roman = /\s(ii|iii|iv|v)$/.exec(t);
  return roman ? { ii: 2, iii: 3, iv: 4, v: 5 }[roman[1] as "ii"] : undefined;
}

const COUNTRIES: Record<string, string> = { us: "US", uk: "GB", gb: "GB", au: "AU", nz: "NZ", ca: "CA" };

/** "The Office US", "Ghosts (UK)": the title without the country, and which one it names. */
export function countryOfTitle(title: string): { title: string; country: string } | undefined {
  const m = /^(.*\S)\s+\(?(us|uk|gb|au|nz|ca)\)?$/i.exec(title);
  return m ? { title: m[1]!, country: COUNTRIES[m[2]!.toLowerCase()]! } : undefined;
}

const titlesOf = (c: MediaCandidate) => [c.title, c.originalTitle, ...(c.aliases ?? [])].filter((t): t is string => Boolean(t));

/** How well the name fits one of the candidate's titles, 0 to 1. */
function nameScore(parsed: Parsed, candidate: MediaCandidate): number {
  const titles = titlesOf(candidate);
  const best = (name: string) => Math.max(...titles.map((t) => titleSimilarity(name, t)));
  const scores = [parsed.title!, ...(parsed.altTitles ?? [])].map(best);
  // The country counts only when the source confirms it; "This Is Us" is its own title above.
  const named = candidate.kind === "series" ? countryOfTitle(parsed.title!) : undefined;
  if (named) scores.push(best(named.title) * (candidate.countries?.includes(named.country) ? 1 : 0.85));
  return Math.max(...scores);
}

/** Score from title similarity and year. Year off by one is common (festival vs. release). */
export function scoreCandidate(parsed: Parsed, candidate: MediaCandidate): number {
  if (!parsed.title) return 0;
  const titles = titlesOf(candidate);
  const sim = nameScore(parsed, candidate);
  let score: number;
  if (parsed.year !== undefined && candidate.year !== undefined) {
    const diff = Math.abs(parsed.year - candidate.year);
    score = 0.75 * sim + 0.25 * (diff === 0 ? 1 : diff === 1 ? 0.6 : 0);
  } else if (parsed.year !== undefined) {
    score = sim * 0.9;
  } else {
    score = sim * 0.95;
  }
  const episode = parsed.absolute ?? parsed.episodes.at(-1);
  if (episode !== undefined && candidate.episodeCount !== undefined && episode > candidate.episodeCount) {
    score *= 0.8;
  }
  // One entry per season (AniDB): S02 files belong to the entry whose title names season 2.
  if (candidate.seasonsAsEntries && parsed.season !== undefined && parsed.season > 0) {
    const named = Math.max(1, ...titles.map((t) => seasonOfTitle(t) ?? 1));
    if (named !== parsed.season) score *= 0.85;
  }
  return score;
}

/** Votes that make a title known, and how many times those of a namesake it needs to be the one meant. */
const KNOWN_VOTES = 100;
const KNOWN_FACTOR = 20;
/** So much better known that it is meant even when the namesake is of the very year in the name ("Mulan" 1998). */
const FAMOUS_VOTES = 1000;
const FAMOUS_FACTOR = 100;
/** With fewer votes a title is so obscure that the file is more likely something else of that name. */
const OBSCURE_VOTES = 5;
/** A show this many years old can still be gathering votes. */
const NEW_YEARS = 3;

export const isNamed = (title: string | undefined, c: MediaCandidate) => titlesOf(c).some((t) => titleSimilarity(title ?? "", t) === 1);

/**
 * Whether `known` is meant although `other` has the same (or nearly the same) title: "Silo" is the
 * series with 3000 votes, not the one with none. Two known titles stay a question ("The Office"), and so
 * does a film without a year: nothing else in its name could tell that the guess is wrong.
 */
function outshines(parsed: Parsed, known: MediaCandidate, other: MediaCandidate): boolean {
  if (known.votes === undefined || other.votes === undefined || other.votes >= KNOWN_VOTES) return false;
  if (known.votes < KNOWN_VOTES || known.votes < KNOWN_FACTOR * other.votes) return false;
  // "The.Good.German": the other one is called like the title with the word that was taken for a language.
  if (parsed.altTitles?.some((t) => isNamed(t, other))) return false;
  if (parsed.year !== undefined) return true;
  if (known.kind === "movie") return false;
  if (other.year === undefined) return true;
  // Without a year in the name it can be the remake that just came out and has no votes yet.
  const thisYear = new Date().getFullYear();
  // After a year or more with next to no votes it never will ("SHErlock" 2023).
  const since = other.votes < OBSCURE_VOTES ? thisYear - 1 : thisYear - NEW_YEARS;
  const isNew = other.year >= since && other.year <= thisYear;
  return !(isNew && other.year > (known.year ?? 0));
}

/** The known title among those named exactly like the file, with its year or one off, goes first. */
function knownFirst(parsed: Parsed, ranked: ScoredCandidate[]): ScoredCandidate[] {
  const [first] = ranked;
  const isNamesake = ({ candidate: c }: ScoredCandidate) =>
    isNamed(parsed.title, c) && (parsed.year === undefined || (c.year !== undefined && Math.abs(c.year - parsed.year) <= 1));
  if (!first || !isNamesake(first)) return ranked;
  const known = ranked.find((r) => r !== first && isNamesake(r) && outshines(parsed, r.candidate, first.candidate));
  return known ? [known, ...ranked.filter((r) => r !== known)] : ranked;
}

/** Two candidates whose scores are nearer than this could both be meant. */
const CLOSE = 0.05;

/** Ranks candidates and derives a confidence that drops when the top two are close. */
export function rank(parsed: Parsed, candidates: MediaCandidate[]): { ranked: ScoredCandidate[]; confidence: number; reasons: string[] } {
  const scored = candidates.map((candidate) => ({ candidate, score: scoreCandidate(parsed, candidate) })).sort((a, b) => b.score - a.score);
  const ranked = knownFirst(parsed, scored);
  const reasons: string[] = [];
  const [first, ...others] = ranked;
  if (!first || first.score < 0.5) return { ranked, confidence: 0, reasons: [NO_MATCH] };
  let confidence = first.score;
  const exact = isNamed(parsed.title, first.candidate);
  const outshone = others.filter((o) => exact && outshines(parsed, first.candidate, o.candidate));
  const second = others.find((o) => !outshone.includes(o));
  if (outshone.some((o) => first.score - o.score < CLOSE)) reasons.push(KNOWN_TITLE);
  // The year in the name is only the other one's: votes alone never decide against what the name says. Is it that of
  // both, the known one has to be famous.
  const isFamous = (o: MediaCandidate) =>
    first.candidate.year === parsed.year && first.candidate.votes! >= Math.max(FAMOUS_VOTES, FAMOUS_FACTOR * o.votes!);
  if (outshone.some((o) => o.score > first.score || (parsed.year !== undefined && o.score === first.score && !isFamous(o.candidate))))
    confidence = Math.min(confidence, ASSUMED);
  if (second) {
    const gap = Math.max(0, first.score - second.score);
    if (gap < CLOSE) {
      confidence *= 0.75 + 5 * gap;
      reasons.push(
        normalizeTitle(first.candidate.title) === normalizeTitle(second.candidate.title)
          ? msg("matcher_reason_sameTitle")
          : msg("matcher_reason_closeScores"),
      );
    }
  }
  // A show is confirmed by its episode, or waits without one: a brand-new one has no votes either.
  if (first.candidate.kind === "movie" && (first.candidate.votes ?? OBSCURE_VOTES) < OBSCURE_VOTES) {
    confidence = Math.min(confidence, ASSUMED);
    reasons.push(msg("matcher_reason_obscure"));
  }
  if (parsed.year === undefined && parsed.kind.value === "movie") reasons.push(msg("matcher_reason_noYear"));
  return { ranked, confidence: Math.min(1, confidence), reasons };
}

/**
 * How sure the parser is about a file's structure weighs into its match confidence, unless the
 * match settles it (`confirmed`): a movie whose exact year and title the source knows, an episode
 * that is in the list of its season. Otherwise "Dune (2021).mkv" could never run on its own.
 */
export function withParserConfidence(confidence: number, parsed: Parsed, confirmed = false): number {
  if (confirmed) return confidence;
  return confidence * (0.4 + 0.6 * Math.max(parsed.kind.confidence, 0.5));
}

/** Titles looked up at the same time by matchAll. */
const GROUP_CONCURRENCY = 4;

/** Below this, a file's structure stays doubtful even when its episode exists ("severance.203"). */
export const SURE_STRUCTURE = 0.75;

type Group = { kind: "movie" | "series" | "album"; title: string; year?: number; season?: number; items: MatchInput[] };

/** Files of the same series (or the same movie) share one lookup. */
export function groupInputs(inputs: MatchInput[]): Group[] {
  const groups = new Map<string, Group>();
  for (const input of inputs) addToGroup(groups, input);
  return joinGroups(groups);
}

function addToGroup(groups: Map<string, Group>, input: MatchInput): void {
  const { parsed } = input;
  if (parsed.kind.value === "track" && parsed.music) {
    // The files of an album folder are one release; a file passed in on its own is a release of its own.
    // Tracks of different albums in one folder (a pile of singles) are told apart by their album tag.
    const tag = parsed.music.tags.album ? normalizeTitle(parsed.music.tags.album) : "";
    const key = parsed.music.loose ? `album|loose|${input.key}` : `album|${parsed.music.folder}|${tag}`;
    let group = groups.get(key);
    if (!group) {
      group = { kind: "album", title: parsed.title ?? "", year: parsed.year, items: [] };
      groups.set(key, group);
    }
    group.title ||= parsed.title ?? "";
    group.year ??= parsed.year;
    group.items.push(input);
    return;
  }
  if (!parsed.title || parsed.kind.value === "unknown") return;
  const kind = parsed.kind.value === "episode" ? "series" : "movie";
  // Series with different years are different shows ("The.Office.2005" and "The.Office.2001").
  // A title with its season ("Oshi no Ko 2nd Season") is a title of its own: one entry per season at AniDB.
  const key = `${kind}|${normalizeTitle(parsed.altTitles?.[0] ?? parsed.title)}|${parsed.year ?? parsed.yearGuess ?? ""}`;
  let group = groups.get(key);
  if (!group) {
    group = { kind, title: parsed.title, year: parsed.year, items: [] };
    groups.set(key, group);
  }
  group.year ??= parsed.year;
  group.items.push(input);
}

/** Puts groups together that are one title after all. */
function joinGroups(groups: Map<string, Group>): Group[] {
  // By the key without its last part (album tag, year): the same folder, the same show.
  const sameTitle = new Map<string, [string, Group][]>();
  for (const [key, group] of groups) {
    const base = key.slice(0, key.lastIndexOf("|") + 1);
    const list = sameTitle.get(base);
    if (list) list.push([key, group]);
    else sameTitle.set(base, [[key, group]]);
  }
  const others = (key: string) => (sameTitle.get(key) ?? []).filter(([k]) => k !== key);
  // "Dark.Matter.German.S01E02" has the language in its other title, but is the show of "Dark.Matter.2024".
  const plainKey = ({ title, items }: Group) => {
    const alt = items[0]!.parsed.altTitles?.[0];
    return alt && seasonOfTitle(alt) === undefined ? `series|${normalizeTitle(title)}|` : undefined;
  };
  // Tracks without an album tag belong to the folder's album when the others agree on one.
  for (const [key, group] of groups) {
    if (group.kind !== "album" || !key.endsWith("|") || key.startsWith("album|loose|")) continue;
    const tagged = others(key);
    if (tagged.length === 1) {
      tagged[0]![1].items.push(...group.items);
      groups.delete(key);
    }
  }
  // Episodes without a year join their show when only one year of it is in the job.
  for (const [key, group] of groups) {
    if (group.kind !== "series" || group.year !== undefined) continue;
    // The key ends with "|" here: "series|dark|" must not take "series|dark matter|2015".
    const undated = `${key.slice(0, key.lastIndexOf("|"))}|`;
    const dated = [...others(undated), ...others(plainKey(group) ?? undated)].filter(
      ([k, g], i, all) => k !== key && g.year !== undefined && all.findIndex(([o]) => o === k) === i,
    );
    if (dated.length === 1) {
      dated[0]![1].items.push(...group.items);
      groups.delete(key);
    }
  }
  return [...groups.values()];
}

/** What a learned decision is remembered by: the title, and its year when the name has one. */
export function overridePattern(parsed: Parsed): string | undefined {
  const title = rememberedTitle(parsed);
  if (!title) return undefined;
  return parsed.year ? `${title} (${parsed.year})` : title;
}

/**
 * Albums are remembered with their artist: "Greatest Hits" alone would hold for every band.
 * Compilations go by the album artist ("Various Artists"), not by the artist of one track.
 */
function rememberedTitle(parsed: Parsed): string | undefined {
  if (!parsed.title || parsed.kind.value !== "track" || !parsed.music) return parsed.title;
  const { tags, names } = parsed.music;
  const artist = tags.albumArtist ?? names.artist ?? tags.artist;
  return artist ? `${artist} - ${parsed.title}` : parsed.title;
}

/**
 * A learned decision for this file. "Doctor Who (2005)" applies to files of 2005 or without a year,
 * never to "Doctor.Who.1963"; an exact year wins over one learned without a year.
 */
function findOverride(parsed: Parsed, overrides: MatchOverride[] | undefined, provider: string) {
  if (!overrides?.length || !parsed.title) return undefined;
  const title = normalizeTitle(parsed.title);
  const group = parsed.release.group?.toLowerCase();
  const fitting = overrides.filter((o) => {
    if (o.provider !== provider) return false;
    const pattern = o.pattern.toLowerCase();
    if (pattern.startsWith("group:")) return group === pattern.slice(6).trim();
    const withYear = /^(.*) \((\d{4})\)$/.exec(o.pattern);
    if (!withYear) return normalizeTitle(o.pattern) === title;
    return normalizeTitle(withYear[1]!) === title && (parsed.year === undefined || parsed.year === Number(withYear[2]));
  });
  return fitting.find((o) => parsed.year !== undefined && o.pattern.endsWith(`(${parsed.year})`)) ?? fitting[0];
}

/** AniDB and co.: the entry is the season, so S02E05 is episode 5 of whatever entry was chosen. */
export function entryParsed(candidate: MediaCandidate, parsed: Parsed): Parsed {
  const season = parsed.season;
  return candidate.seasonsAsEntries && season !== undefined && season > 1 ? { ...parsed, season: 1 } : parsed;
}

/** Episodes by absolute number; without absolute numbers from the source, counted through all regular seasons. */
function byAbsolute(numbers: number[], all: EpisodeInfo[], count: boolean): EpisodeInfo[] {
  const regular = count ? all.filter((e) => e.season > 0).sort((a, b) => a.season - b.season || a.episode - b.episode) : [];
  return numbers.map((n) => all.find((e) => e.absolute === n) ?? regular[n - 1]).filter((e): e is EpisodeInfo => e !== undefined);
}

/** This many times the length of its season, and an episode number counts through the whole show. */
const FAR_BEYOND = 1.5;

/**
 * Maps the parsed numbering onto the source's episode list; `assumed`: the season is a guess. `together`: the numbers
 * all files of the job have in this season.
 */
function locateEpisodes(
  parsed: Parsed,
  all: EpisodeInfo[],
  seasonOffset = 0,
  together = parsed.episodes,
): { episodes: EpisodeInfo[]; assumed: boolean } {
  if (parsed.date) return { episodes: all.filter((e) => e.airDate === parsed.date), assumed: false };
  if (parsed.absolute !== undefined && parsed.season === undefined)
    return { episodes: byAbsolute(parsed.episodes.length ? parsed.episodes : [parsed.absolute], all, true), assumed: true };
  const season = (parsed.season ?? 1) + seasonOffset;
  const inSeason = parsed.episodes
    .map((n) => all.find((e) => e.season === season && e.episode === n))
    .filter((e): e is EpisodeInfo => e !== undefined);
  if (season < 1 || seasonOffset || !parsed.episodes.length) return { episodes: inSeason, assumed: false };
  // Long-running shows count through: "One.Piece.E1071", "S21E1071", "Season 21/One Piece - 1071". With
  // a season in the name the counted episode has to be in it.
  // "S02E30" of a season with 29 is more likely an episode the source lacks than the 30th of the show (S02E04). When
  // all numbers of the job are beyond the season and some far, they count on: S02E25 to S02E47.
  const inFull = all.filter((e) => e.season === season).length;
  const countsOn =
    parsed.season === undefined ||
    parsed.absolute !== undefined ||
    (together.every((n) => n > inFull) && together.some((n) => n > FAR_BEYOND * inFull));
  const counted = byAbsolute(countsOn ? parsed.episodes : [], all, parsed.season === undefined).filter(
    (e) => parsed.season === undefined || e.season === season,
  );
  if (!inSeason.length && counted.length === parsed.episodes.length) return { episodes: counted, assumed: true };
  // "Season 2/Show - 15" can be both the 15th of the season and the 15th of the show.
  const other = parsed.absolute !== undefined && counted[0] !== undefined && counted[0].episode !== inSeason[0]?.episode;
  return { episodes: inSeason, assumed: other };
}

/** A title shorter than this is too often just a word of a release name. */
const TELLING_TITLE = 8;
const AFTER_NUMBER = /(?:s\d{1,2}[ ._-]?e\d{1,3}(?:[ ._-]?-?e\d{1,3})*|\b\d{1,2}x\d{2,3}\b)(.*)$/i;

const plainTitles = new WeakMap<EpisodeInfo, string>();

/** What the season of a file says about its number and name, however its title was found. */
export function seasonFacts(
  parsed: Parsed,
  own: EpisodeInfo[],
  all: EpisodeInfo[],
  file?: string,
): Pick<MatchResult, "seasonSize" | "otherTitle"> {
  const season = own[0]?.season ?? parsed.season;
  const listed = all.filter((e) => e.season === season);
  return {
    ...(listed.length ? { seasonSize: listed.length } : {}),
    ...(file && namesAnother(file, own, listed) ? { otherTitle: true } : {}),
  };
}

/** Whether what follows the number in the name is the title of another episode of the season, not of its own. */
export function namesAnother(file: string, own: EpisodeInfo[], season: EpisodeInfo[]): boolean {
  const rest = AFTER_NUMBER.exec(file.slice(file.lastIndexOf("/") + 1))?.[1];
  if (!rest || !own.length) return false;
  const words = ` ${normalizeTitle(rest)} `;
  const named = (e: EpisodeInfo) => {
    // A long-running show has hundreds of titles, asked for by every file
    let title = plainTitles.get(e);
    if (title === undefined) {
      title = e.title ? normalizeTitle(e.title) : "";
      plainTitles.set(e, title);
    }
    return title.length >= TELLING_TITLE && words.includes(` ${title} `);
  };
  return !own.some(named) && season.some((e) => !own.some((o) => o.episode === e.episode) && named(e));
}

/** Maps the parsed numbering onto the provider's episode list. */
export function resolveEpisodes(parsed: Parsed, all: EpisodeInfo[], seasonOffset = 0): EpisodeInfo[] {
  return locateEpisodes(parsed, all, seasonOffset).episodes;
}

/** Entries whose year is looked up for one title (AniDB answers one question in 2.5 s). */
const MAX_YEAR_LOOKUPS = 4;

/** Below this no candidate is called like the file: worth another search under another name. */
const GOOD_SCORE = 0.9;
/** Called exactly like the file: "Der Verdachte" or "Harry Potter und der Orden des Phönix" are near a title, but not it. */
const EXACT_TITLE = 1;

/** Release names are plain ASCII: "traegt" is "trägt". Only a guess ("Abenteuer" is none), so for a search without hits. */
function withUmlauts(title: string): string | undefined {
  const umlauts: Record<string, string> = { ae: "ä", oe: "ö", ue: "ü", Ae: "Ä", Oe: "Ö", Ue: "Ü" };
  const changed = title.replace(/[ao]e|(?<![aeq])ue/gi, (m) => umlauts[m] ?? m);
  return changed === title ? undefined : changed;
}

/**
 * Searches by the title, and by its other readings as long as nothing fits well. The source answers in the
 * language set for naming; a release in another one ("Der.Pate.1972.German") is compared with the titles in
 * that language too. Those only count for matching: names stay in the language that is set.
 * `unsure`: that comparison failed, so another one may be called exactly like the file.
 */
async function searchVideo(group: Group, parsed: Parsed, provider: MetadataProvider, language?: string) {
  const search = group.kind === "series" ? provider.searchSeries : provider.searchMovie;
  const own = language?.slice(0, 2).toLowerCase();
  const languages = new Set(group.items.flatMap((i) => i.parsed.release.languages));
  // The English titles are among those the source adds itself.
  const foreign = [...languages].filter((l) => l !== own && l !== "en");
  const find = (title: string, aliases = true) => search.call(provider, title, { year: group.year, language, aliases });
  // For the searches that only add to an answer: one less is no reason to have the file wait for the source.
  const none = () => [] as MediaCandidate[];
  let query = group.title;
  let candidates = await find(query, !foreign.length);
  const umlauts = !candidates.length && (own === "de" || languages.has("de")) ? withUmlauts(query) : undefined;
  if (umlauts) {
    query = umlauts;
    candidates = await find(query, !foreign.length);
  }
  const found = (score = GOOD_SCORE) => candidates.some((c) => nameScore(parsed, c) >= score && !elsewhere(parsed, c));
  const addTitles = (others: MediaCandidate[]) => {
    const byId = new Map(others.map((c) => [c.id, c]));
    candidates = candidates.map((c) => {
      const known = titlesOf(c);
      const fresh = byId.has(c.id) ? titlesOf(byId.get(c.id)!).filter((t) => !known.includes(t)) : [];
      return fresh.length ? { ...c, aliases: [...(c.aliases ?? []), ...fresh] } : c;
    });
  };
  let unsure = false;
  for (const lang of foreign) {
    if (!candidates.length || found(EXACT_TITLE)) break;
    const others = await search.call(provider, query, { year: group.year, language: lang }).catch(() => undefined);
    if (others) addTitles(others);
    else unsure = true;
  }
  if (foreign.length && candidates.length && !found()) addTitles(await find(query).catch(none));
  const others = [...(parsed.altTitles ?? []), group.kind === "series" ? countryOfTitle(group.title)?.title : undefined];
  for (const title of others) {
    if (!title || found()) continue;
    for (const c of await find(title).catch(none)) if (!candidates.some((k) => k.id === c.id)) candidates.push(c);
  }
  return { candidates, unsure: unsure && !found(EXACT_TITLE) };
}

/** One entry per season (AniDB), and this one is another season than the file's. */
const elsewhere = (parsed: Parsed, c: MediaCandidate) =>
  Boolean(c.seasonsAsEntries && (parsed.season ?? 0) > 1 && !titlesOf(c).some((t) => seasonOfTitle(t) === parsed.season));

/** The entry is called like the file, season included: "Oshi no Ko 2nd Season". Nothing is guessed then. */
const namesSeason = (parsed: Parsed, c: MediaCandidate) =>
  !elsewhere(parsed, c) && Boolean(parsed.altTitles?.some((alt) => titlesOf(c).some((t) => titleSimilarity(alt, t) >= 0.98)));

/** The file as its release folder names it; the file's own numbering stays when the folder has none. */
export function readAsFolder(parsed: Parsed): Parsed | undefined {
  const { folder } = parsed;
  if (!folder || parsed.sample || parsed.extra || parsed.kind.value === "track") return undefined;
  const { name: _, group: __, kind, ...named } = folder;
  const base: Parsed = { ...parsed, title: folder.title, altTitles: undefined, year: folder.year, folder: undefined };
  if (kind.value !== "episode") {
    // "Movie.2012.1080p-GRP/grp-movie-301.mkv": the folder decides, unless the file is surely an episode.
    if (parsed.kind.value === "episode" && parsed.kind.confidence >= kind.confidence) return base;
    return { ...base, ...named, kind };
  }
  const ownNumber = parsed.episodes.length > 0 || parsed.absolute !== undefined || parsed.date !== undefined;
  const folderNumber = folder.episodes.length > 0 || folder.absolute !== undefined || folder.date !== undefined;
  if (folderNumber && (!ownNumber || numberAgrees(parsed))) return { ...base, ...named, kind };
  return { ...base, season: parsed.season ?? folder.season, kind: ownNumber ? parsed.kind : kind };
}

const numberAgrees = ({ folder, season, episodes }: Parsed) =>
  episodes.length > 0 && season === folder?.season && episodes.join() === folder?.episodes.join();

/**
 * The file confirms its folder: the same episode, or the season in a file that starts with the release
 * group. Not when it names another title: every show has an S01E01.
 */
function confirmsFolder(parsed: Parsed): boolean {
  const { name, group, season, ownTitle } = parsed.folder!;
  const prefix = /^([a-z0-9]+)-/i.exec(ownTitle ?? "")?.[1]?.toLowerCase();
  // "-iNTERNAL" at the end of the folder is read as a flag, but files start with it like with a group.
  const ofGroup = prefix !== undefined && (prefix === group?.toLowerCase() || name.toLowerCase().endsWith(`-${prefix}`));
  const isShort = ownTitle !== undefined && isShortFor(ownTitle, parsed.folder!);
  if ((ofGroup || isShort) && parsed.season !== undefined && parsed.season === season) return true;
  return numberAgrees(parsed) && (ofGroup || !ownTitle || isShort);
}

/** The folder has the German title, the file exactly the one of the film that was found: `gma-itendswithus`. */
function namesFilm({ folder, year }: Parsed, film: MediaCandidate): boolean {
  if (!folder?.ownTitle || film.kind !== "movie") return false;
  const own = withoutTail(folder.ownTitle);
  const names = [own, behindGroup(own, folder.group)].flatMap((n) => (n ? [joined(n)] : []));
  return titlesOf(film)
    .map(joined)
    .some((t) => t && (names.includes(t) || (year !== undefined && names.includes(`${t}${year}`))));
}

/**
 * The only one of the files that is called exactly like their folder, in full or by its initials: "grp-tdwp"
 * next to "grp-tdwp.bonusfilm". None when another one counts on from it: "grp-dune" and "grp-dune2" can be two halves.
 */
function namedLikeFolder(folders: FolderHint[]): number | undefined {
  const exact = folders.flatMap(({ ownTitle, title }, i) => (ownTitle && isExactlyShort(ownTitle, title) ? [i] : []));
  const name = exact.length === 1 && folders[exact[0]!]!.ownTitle?.toLowerCase();
  if (!name) return undefined;
  const countsOn = ({ ownTitle = "" }: FolderHint) =>
    ownTitle.toLowerCase().startsWith(name) && /^[ ._-]?[a-d2-9]$/i.test(ownTitle.slice(name.length));
  return folders.some(countsOn) ? undefined : exact[0];
}

/** Files whose folder's name fits several of them, without the one that surely is it; numbered halves are told apart. */
async function sharedInputs(inputs: MatchInput[], breathe: () => Promise<void>): Promise<Set<string>> {
  const byTarget = new Map<string, MatchInput[]>();
  for (const input of inputs) {
    await breathe();
    const { parsed } = input;
    const p = readAsFolder(parsed);
    if (!p) continue;
    const numbers = p.kind.value === "episode" ? [p.season, p.episodes.join(), p.absolute, p.date] : [];
    const target = [parsed.folder!.name, ...numbers, p.part].join("|");
    const files = byTarget.get(target);
    if (files) files.push(input);
    else byTarget.set(target, [input]);
  }
  const shared = new Set<string>();
  for (const files of byTarget.values()) {
    if (files.length < 2) continue;
    await breathe();
    const own = namedLikeFolder(files.map((f) => f.parsed.folder!));
    files.forEach((file, i) => {
      if (i !== own) shared.add(file.key);
    });
  }
  return shared;
}

/** Files that found nothing (or nothing likely) by their own name, read by their folder's name. */
function folderInputs(inputs: MatchInput[], results: Map<string, MatchResult>): MatchInput[] {
  return inputs.flatMap(({ key, parsed }) => {
    const own = results.get(key)!;
    // A source that did not answer is asked again later, by the file's own name.
    if (own.overridden || own.sourceFailed || own.confidence >= SUGGEST_THRESHOLD) return [];
    const named = readAsFolder(parsed);
    if (!named || overridePattern(named)?.toLowerCase() === overridePattern(parsed)?.toLowerCase()) return [];
    return [{ key, parsed: named }];
  });
}

/**
 * Matches parsed files against a provider. A file whose own name leads nowhere is tried once more
 * by the name of its release folder.
 */
export async function matchAll(
  inputs: MatchInput[],
  provider: MetadataProvider,
  options: MatchOptions = {},
): Promise<Map<string, MatchResult>> {
  const results = await matchByName(inputs, provider, options);
  const retry = new Set<string>();
  const byFolder = folderInputs(inputs, results);
  if (byFolder.length) {
    for (const [key, match] of await matchByName(byFolder, provider, { ...options, onProgress: undefined })) {
      if (!match.sourceFailed && (!match.best || match.confidence <= results.get(key)!.confidence)) continue;
      results.set(key, match);
      if (match.best) retry.add(key);
    }
  }
  const breathe = pacer();
  const shared = await sharedInputs(inputs, breathe);
  for (const { key, parsed } of inputs) {
    await breathe();
    const match = results.get(key)!;
    if (!match.best || match.overridden || parsed.ids || !(retry.has(key) || (parsed.fromFolder && parsed.folder))) continue;
    if (retry.has(key) || !parsed.folderGuess) match.reasons.push(TITLE_FROM_FOLDER);
    if (retry.has(key) && !confirmsFolder(parsed)) match.confidence = Math.min(match.confidence, ASSUMED);
    // One of them is the movie or the episode, but which?
    if (shared.has(key)) {
      match.confidence = Math.min(match.confidence, 0.7);
      match.reasons.unshift(FOLDER_SHARED);
    }
  }
  return results;
}

/** The same question is asked once: singles of one artist often lie on the same releases. */
function remembering(music: MusicProvider): MusicProvider {
  const answers = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, ask: () => Promise<T>): Promise<T> => {
    const known = answers.get(key) as Promise<T> | undefined;
    if (known) return known;
    const answer = ask();
    answers.set(key, answer);
    return answer;
  };
  return {
    name: music.name,
    findById: music.findById && ((ids) => music.findById!(ids)),
    searchAlbum: (query) => music.searchAlbum(query),
    searchTrack: (title, artist) => once(JSON.stringify([title, artist]), () => music.searchTrack(title, artist)),
    album: (id) => once(id, () => music.album(id)),
    releasesOf: music.releasesOf && ((id) => once(`recording|${id}`, () => music.releasesOf!(id))),
  };
}

/**
 * One pass over the files by their parsed names. Series are looked up once per group and their
 * episode lists once per series.
 */
async function matchByName(
  inputs: MatchInput[],
  provider: MetadataProvider,
  options: MatchOptions = {},
): Promise<Map<string, MatchResult>> {
  const results = new Map<string, MatchResult>();
  for (const input of inputs) {
    results.set(input.key, { episodes: [], alternatives: [], confidence: 0, reasons: [msg("matcher_reason_noTitle")] });
  }
  // Thousands of files hold the server otherwise: between two answers from the cache nothing else gets a turn.
  const breathe = pacer();
  const grouped = new Map<string, Group>();
  for (const input of inputs) {
    addToGroup(grouped, input);
    await breathe();
  }
  const groups = joinGroups(grouped);
  const episodeCache = new Map<string, Promise<EpisodeInfo[]>>();
  const loadSeason = (id: string, season?: number) => {
    const key = season === undefined ? id : `${id}|${season}`;
    let promise = episodeCache.get(key);
    if (!promise) {
      promise = provider.episodes(id, { language: options.language, order: options.order, season });
      episodeCache.set(key, promise);
    }
    return promise;
  };
  /** Only the seasons the files name (a 30-season show is 30 requests otherwise); all when unsure. */
  const loadEpisodes = async (id: string, seasons?: Set<number>) => {
    if (!seasons) return loadSeason(id);
    const lists = await Promise.all([...seasons].map((n) => loadSeason(id, n)));
    // A source that ignores `season` returns everything each time: once is enough.
    const seen = new Set<string>();
    return lists.flat().filter((e) => {
      const key = `${e.season}x${e.episode}`;
      return !seen.has(key) && Boolean(seen.add(key));
    });
  };

  const matchAlbumGroup = async (group: Group) => {
    const files: AlbumFile[] = group.items.map((i) => ({ key: i.key, music: i.parsed.music! }));
    const music = provider.music;
    if (!music) {
      for (const f of files)
        results.set(f.key, { episodes: [], alternatives: [], confidence: 0, reasons: [msg("matcher_reason_noMusicSource")] });
      return;
    }
    const first = group.items[0]!.parsed;
    const override = group.title
      ? findOverride(
          { ...first, title: rememberedTitle({ ...first, title: group.title }), year: group.year },
          options.overrides,
          music.name,
        )
      : undefined;
    const ids = group.items.find((i) => i.parsed.ids?.musicbrainz)?.parsed.ids;
    const source = remembering(music);
    const isPile = !override && !ids && isPileOfSingles(files);
    // Singles are listened to one by one; "Track 01" and so on without any title may still be an album
    const listen = !isPile || files.every(hasNoTitle) ? options.listen : undefined;
    const match = await matchAlbum(files, source, { overrideId: override?.externalId, ids, listen });
    // A folder of single tracks, not an album: one file after the other.
    if (isPile && isNoAlbumOfThem(match)) return matchSingles(group, files, source);
    setAlbumResults(group.items, match, override !== undefined);
  };

  const matchSingles = async (group: Group, files: AlbumFile[], source: MusicProvider) => {
    for (const [i, file] of files.entries()) {
      const item = group.items[i]!;
      try {
        const match = await matchAlbum([file], source, { byTitle: true, listen: options.listen });
        if (match.best) {
          match.confidence = Math.min(match.confidence, ASSUMED);
          match.reasons.push(msg("matcher_reason_singleFile"));
        }
        setAlbumResults([item], match, false);
        results.get(item.key)!.alone = true;
      } catch (e) {
        // What is found stays; this file and the ones after it are asked for again later.
        options.onError?.(e, group.title);
        for (const rest of group.items.slice(i))
          results.set(rest.key, {
            episodes: [],
            alternatives: [],
            confidence: 0,
            reasons: [SOURCE_FAILED],
            sourceFailed: true,
            alone: true,
          });
        return;
      }
    }
  };

  const setAlbumResults = (items: MatchInput[], match: AlbumMatch, overridden: boolean) => {
    const byKey = new Map(match.assignments.map((a) => [a.file.key, a]));
    for (const item of items) {
      const assignment = byKey.get(item.key);
      const heard = match.heard?.get(item.key);
      const result: MatchResult = {
        best: match.best,
        episodes: [],
        alternatives: match.alternatives.map((a) => ({ candidate: a.candidate, score: a.score })),
        confidence: match.confidence,
        reasons: [...match.reasons, ...(match.note ? [match.note] : [])],
        overridden,
        ...(heard ? { heard: Object.fromEntries(heard) } : {}),
        track: assignment?.track,
        extraTrack: assignment?.extra || undefined,
      };
      if (assignment?.extra) {
        result.confidence = Math.min(result.confidence, 0.7);
        result.reasons.push(msg("matcher_reason_extraTrack"));
      } else if (assignment && assignment.fit < 0.4 && !overridden && !match.byId) {
        result.confidence = Math.min(result.confidence, 0.7);
        result.reasons.push(msg("matcher_reason_trackUnsure"));
      }
      results.set(item.key, result);
    }
  };

  const matchVideoGroup = async (group: Group, kind: "movie" | "series") => {
    const first = group.items[0]!.parsed;
    const override = findOverride(first, options.overrides, provider.nameFor?.(kind) ?? provider.name);
    const ids = group.items.find((i) => i.parsed.ids)?.parsed.ids;
    const byId = !override && ids && provider.findById ? await provider.findById(kind, ids, { language: options.language }) : undefined;
    let best: MediaCandidate | undefined;
    let alternatives: ScoredCandidate[] = [];
    let confidence = 0;
    let reasons: string[] = [];
    if (override) {
      best = await provider.details(kind, override.externalId, { language: options.language });
      confidence = 1;
      reasons = [msg("matcher_reason_savedDecision")];
    } else if (byId) {
      best = byId;
      confidence = 1;
      reasons = [ID_FROM_FOLDER];
    } else {
      const parsed = { ...first, year: group.year ?? first.year };
      const search = await searchVideo(group, parsed, provider, options.language);
      let { candidates } = search;
      // "Dark.Matter.S01E01.2024": the year decides when there are several shows called like that.
      const named = parsed.year === undefined && parsed.yearGuess ? candidates.filter((c) => nameScore(parsed, c) >= GOOD_SCORE) : [];
      if (named.length > 1 && named.some((c) => c.year === parsed.yearGuess)) parsed.year = parsed.yearGuess;
      let ranked = rank(parsed, candidates);
      // AniDB's title list has no years; its entries, needed for the episodes anyway, have. With the year of
      // the first the next one can come out on top.
      const asked = new Set<string>();
      const undatedTop = () => {
        const top = ranked.confidence > 0 ? ranked.ranked[0]!.candidate : undefined;
        return top?.seasonsAsEntries && top.year === undefined && !asked.has(top.id) ? top : undefined;
      };
      for (let top = undatedTop(); top && asked.size < MAX_YEAR_LOOKUPS; top = undatedTop()) {
        const { id, poster } = top;
        asked.add(id);
        const known = await provider.details(kind, id, { language: options.language }).catch((e: { status?: number }) => {
          if (e.status === 404) return undefined;
          throw e;
        });
        if (!known) continue;
        const full = { ...top, year: known.year, episodeCount: known.episodeCount, poster: poster ?? known.poster };
        candidates = candidates.map((c) => (c.id === id ? full : c));
        ranked = rank(parsed, candidates);
      }
      // The name has a year, and nobody could say whether it is this one's.
      if (parsed.year !== undefined && ranked.ranked[0]?.candidate.seasonsAsEntries && ranked.ranked[0].candidate.year === undefined)
        ranked = { ...ranked, confidence: Math.min(ranked.confidence, ASSUMED) };
      if (search.unsure && ranked.confidence > ASSUMED)
        ranked = { ...ranked, confidence: ASSUMED, reasons: [...ranked.reasons, SOURCE_FAILED] };
      best = ranked.confidence > 0 ? ranked.ranked[0]?.candidate : undefined;
      alternatives = ranked.ranked.slice(best ? 1 : 0, 6);
      confidence = ranked.confidence;
      reasons = ranked.reasons;
    }

    // Files without a season (absolute numbers, dates), a learned season offset or one entry per
    // season (AniDB) need every season.
    const seasons =
      override?.seasonOffset ||
      best?.seasonsAsEntries ||
      group.items.some((i) => i.parsed.season === undefined || i.parsed.absolute !== undefined)
        ? undefined
        : new Set(group.items.map((i) => i.parsed.season!));
    const episodes = best && kind === "series" ? await loadEpisodes(best.id, seasons) : [];
    const together = new Map<number | undefined, number[]>();
    for (const { parsed } of group.items) {
      const numbers = together.get(parsed.season);
      if (numbers) numbers.push(...parsed.episodes);
      else together.set(parsed.season, [...parsed.episodes]);
    }
    for (const item of group.items) {
      await breathe();
      const movieConfirmed = kind === "movie" && item.parsed.year !== undefined && best?.year === item.parsed.year && confidence >= 0.95;
      const result: MatchResult = {
        best,
        episodes: [],
        alternatives,
        confidence: override || byId ? confidence : withParserConfidence(confidence, item.parsed, movieConfirmed),
        reasons: [...reasons],
        overridden: Boolean(override),
      };
      if (best && kind === "series") {
        const parsed = entryParsed(best, item.parsed);
        const located = locateEpisodes(parsed, episodes, override?.seasonOffset, together.get(item.parsed.season));
        result.episodes = located.episodes;
        const ownEntry = parsed !== item.parsed && namesSeason(item.parsed, best);
        if (parsed !== item.parsed && !ownEntry) {
          result.reasons.push(msg("matcher_reason_seasonAsEntry", { season: item.parsed.season ?? "" }));
          if (!override && !byId) result.confidence = Math.min(result.confidence, 0.7);
        }
        const wanted = item.parsed.date ? 1 : Math.max(1, item.parsed.episodes.length);
        // The episode is in the list of its season: the match confirms what the parser read.
        if (
          !override &&
          !byId &&
          (parsed === item.parsed || ownEntry) &&
          item.parsed.kind.confidence >= SURE_STRUCTURE &&
          result.episodes.length >= wanted
        ) {
          result.confidence = withParserConfidence(confidence, item.parsed, true);
        }
        if (result.episodes.length < wanted) {
          result.confidence *= item.parsed.episodes.length === 0 && !item.parsed.date ? 0.5 : 0.7;
          result.reasons.push(item.parsed.episodes.length === 0 ? msg("matcher_reason_noEpisode") : EPISODE_NOT_FOUND);
        }
        // With one entry per season (AniDB) the absolute number is exact, nothing is estimated.
        if (located.assumed && !best.seasonsAsEntries) {
          result.reasons.push(COUNTED);
          result.confidence = Math.min(result.confidence, ASSUMED);
        }
        if (item.parsed.episodes.length > 1) result.reasons.push(DOUBLE_EPISODE);
        Object.assign(result, seasonFacts(parsed, result.episodes, episodes, item.file));
      }
      if (item.parsed.folderGuess && !override && !byId) {
        const isSure = best !== undefined && namesFilm(item.parsed, best);
        result.reasons.push(isSure ? TITLE_FROM_FOLDER : msg("matcher_reason_fromFolder"));
        if (!isSure) result.confidence = Math.min(result.confidence, ASSUMED);
      }
      results.set(item.key, result);
    }
  };

  let done = 0;
  // A few titles at once: each source's own limiter keeps its rate (AniDB one at a time).
  await mapLimit(groups, GROUP_CONCURRENCY, async (group) => {
    try {
      await (group.kind === "album" ? matchAlbumGroup(group) : matchVideoGroup(group, group.kind));
    } catch (e) {
      options.onError?.(e, group.title);
      for (const item of group.items)
        results.set(item.key, { episodes: [], alternatives: [], confidence: 0, reasons: [SOURCE_FAILED], sourceFailed: true });
    }
    options.onProgress?.(++done, groups.length);
    await breathe();
  });
  return results;
}

/** This long without any answer of the source, and the titles still open are given up for now: a preview is waiting. */
const STALLED_MS = 5000;

/**
 * What comes only with the details of a title, not with search results: IDs in other databases (`{imdb}`), with
 * `full` also its collection, genres and the like. Looked up once per title for the matches that lack it and set on
 * `best` in place (empty when the source has none, so it is not asked again). A title that was not answered gets
 * `detailsFailed` instead and is asked for again the next time. Returns the matches that changed.
 */
export async function loadDetails(
  matches: MatchResult[],
  provider: MetadataProvider,
  options: {
    language?: string;
    full?: boolean;
    stalledMs?: number;
    onError?: (error: unknown, title: string) => void;
    onProgress?: (done: number, total: number) => void;
  } = {},
): Promise<MatchResult[]> {
  const { language, full, stalledMs = STALLED_MS, onError, onProgress } = options;
  const byTitle = new Map<string, MatchResult[]>();
  for (const m of matches) {
    // Albums: MusicBrainz answers with everything right away
    if (!m.best || m.best.kind === "album" || (full ? m.best.details : idsLoaded(m.best))) continue;
    const key = `${m.best.kind}:${m.best.id}`;
    byTitle.set(key, [...(byTitle.get(key) ?? []), m]);
  }
  if (!byTitle.size) return [];
  const totalMatches = [...byTitle.values()].reduce((sum, list) => sum + list.length, 0);
  let doneMatches = 0;
  const open = new Set(byTitle.values());
  let giveUp = () => {};
  const stalled = new Promise<void>((resolve) => (giveUp = resolve));
  let timer = setTimeout(giveUp, stalledMs);
  let until = 0;
  const alive = (waitMs = 0) => {
    // An answer to one request does not shorten the pause another one was asked for
    until = Math.max(until, Date.now() + stalledMs + waitMs);
    clearTimeout(timer);
    timer = setTimeout(giveUp, until - Date.now());
  };
  const stopListening = provider.onAnswer?.(alive);
  let failures = 0;
  const load = async (same: MatchResult[]) => {
    // Nobody answers: the others would only wait for the same
    if (failures >= 3 || !open.size) return;
    const best = same[0]!.best as MediaCandidate & { kind: "movie" | "series" };
    // Its ID is another title at another source
    if (best.provider !== (provider.nameFor?.(best.kind) ?? provider.name)) return;
    let found: MediaCandidate | undefined;
    try {
      found = await provider.details(best.kind, best.id, { language, full });
      failures = 0;
    } catch (e) {
      // 404: the source has no such entry any more, and that is an answer
      if ((e as { status?: number }).status !== 404) {
        failures++;
        onError?.(e, best.title);
        return;
      }
    }
    if (!open.delete(same)) return;
    alive();
    for (const m of same) {
      if (!idsLoaded(m.best!)) m.best!.ids = found?.ids ?? {};
      m.best!.detailsLoaded = true;
      if (full) m.best!.details = found?.details ?? {};
      delete m.detailsFailed;
    }
    doneMatches += same.length;
    onProgress?.(doneMatches, totalMatches);
  };
  await Promise.race([mapLimit([...open], DETAILS_CONCURRENCY, load), stalled]);
  stopListening?.();
  clearTimeout(timer);
  for (const same of open) for (const m of same) m.detailsFailed = "noAnswer";
  // Answers that still come are for the next preview, from the cache
  open.clear();
  return [...byTitle.values()].flat();
}
