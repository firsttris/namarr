/** What the overview of the library shows: narrowing, counting and sorting of titles and of series of films. */
import type { OverviewFilter } from "~/lib/library-health";
import { type Search, searchEnum, searchNumber } from "~/lib/search";

export const KINDS = ["all", "movie", "series", "collections", "music"] as const;
export type Kind = (typeof KINDS)[number];
export const TITLE_SORTS = ["az", "year", "added", "rating", "issues"] as const;
export type TitleSort = (typeof TITLE_SORTS)[number];
export const COLLECTION_SORTS = ["az", "near", "newest"] as const;
export type CollectionSort = (typeof COLLECTION_SORTS)[number];
export const ALBUM_SORTS = ["az", "artist", "year", "added", "issues"] as const;
export type AlbumSort = (typeof ALBUM_SORTS)[number];
export type Sort = TitleSort | CollectionSort | AlbumSort;
/** "State" of albums: what is amiss with their files. */
export const ALBUM_LACKS = ["cover", "tags", "damaged"] as const;
export type AlbumLack = (typeof ALBUM_LACKS)[number];
/** "all": every one that is not ignored. A missing filter in the address still means the incomplete ones. */
export const COLLECTION_STATES = ["all", "incomplete", "complete", "ignored"] as const;
export type CollectionState = (typeof COLLECTION_STATES)[number];

/** A year, or with `until` a period. */
export type Years = { year?: number; until?: number };

/**
 * The overview's names in the address. Not `q`, `kind`, `genre`, `year` or `sort`: those are of "Could be better" and
 * "Clean up", which share it.
 */
export type Listed = {
  find?: string;
  show?: Kind;
  topic?: string;
  since?: number;
  until?: number;
  rank?: Sort;
  lack?: AlbumLack;
};

const searchKind = searchEnum(KINDS);
const searchSort = searchEnum([...TITLE_SORTS, "near", "newest", "artist"] as const);
const searchLack = searchEnum(ALBUM_LACKS);

/** The part of the address that says what is listed. Only what is set is there. */
export function listedSearch(s: Search): Listed {
  // A search like "1917" comes parsed as a number
  const text = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "") || undefined;
  // The tab of the series of films is a kind now
  const show = s.tab === "series" ? "collections" : searchKind(s.show);
  const since = searchNumber(s.since);
  const found: Listed = {
    find: text(s.find),
    show,
    topic: text(s.topic),
    since,
    until: since === undefined ? undefined : searchNumber(s.until),
    rank: searchSort(s.rank),
    lack: searchLack(s.lack),
  };
  return Object.fromEntries(Object.entries(found).filter(([, v]) => v !== undefined));
}

const ARTICLES: Record<string, string[]> = { de: ["der", "die", "das", "the"], en: ["the", "a", "an"] };
/** English titles that begin with "Die" and are kept under that name in German. */
const AFTER_DIE = new Set(["another", "hard", "hart", "my", "trying", "young"]);

/**
 * The title as it is sorted: without its leading article, by the language of the titles. Limits: only German and English
 * articles ("The" in every language), and an English "Die …" is only known by the word after it (`AFTER_DIE`).
 */
export function sortKey(title: string, language: string): string {
  const [, first, rest] = /^\s*(\S+)\s+(.*)$/.exec(title) ?? [];
  if (!first || !rest || !/[\p{L}\p{N}]/u.test(rest)) return title;
  const article = first.toLowerCase();
  if (!(ARTICLES[language] ?? ["the"]).includes(article)) return title;
  if (article === "die" && AFTER_DIE.has(rest.toLowerCase().match(/^\p{L}+/u)?.[0] ?? "")) return title;
  return rest;
}

export const ALPHABET = ["#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("")] as const;

export function letterOf(title: string, language: string): string {
  const ch = sortKey(title, language)
    .trim()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .charAt(0)
    .toUpperCase();
  return /^[A-Z]$/.test(ch) ? ch : "#";
}

/** By the name without its article; the keys are made once, not at every comparison. */
function sorted<T>(list: T[], name: (item: T) => string, language: string, before: (a: T, b: T) => number = () => 0): T[] {
  const collator = new Intl.Collator();
  return list
    .map((item) => ({ item, key: sortKey(name(item), language) }))
    .sort((a, b) => before(a.item, b.item) || collator.compare(a.key, b.key))
    .map(({ item }) => item);
}

/** The largest first; what is unknown comes last. */
const down = (a: number | undefined | null, b: number | undefined | null) => (b ?? -Infinity) - (a ?? -Infinity) || 0;

export type ListedHealth = {
  inspected: number;
  damaged: number;
  audio: { languages: string[]; files: number }[];
  subtitles: { languages: string[]; files: number }[];
  resolutions: { resolution: string; files: number }[];
  formats: { codec: string; files: number }[];
};

export type ListedTitle = {
  id: number;
  kind: "movie" | "series";
  title: string;
  year: number | null;
  genres?: string[];
  /** When the oldest of its files was written, in ms. */
  added?: number;
  rating?: number;
  ignored: boolean;
  missingCount: number;
  duplicateCount: number;
  wrongNameCount: number;
  health: ListedHealth;
};

const inYears = (of: number | null | undefined, { year, until }: Years) =>
  year === undefined || (of != null && of >= year && of <= (until ?? year));

const matches = (q: string | undefined) => {
  const needle = q?.trim().toLowerCase();
  return (text: string) => !needle || text.toLowerCase().includes(needle);
};

export type TitleNarrowing<T = ListedTitle> = Years & {
  q?: string;
  kind?: Kind;
  genre?: string;
  /** A condition of the files, as `affected` counts it. */
  affects?: (t: T) => boolean;
  format?: string;
  language: string;
};

/** Everything but the state: the states count within this. */
export function narrowTitles<T extends ListedTitle>(titles: T[], by: TitleNarrowing<T>): T[] {
  const found = matches(by.q);
  return titles.filter(
    (t) =>
      (!by.kind || by.kind === "all" || t.kind === by.kind) &&
      (!by.genre || t.genres?.includes(by.genre)) &&
      inYears(t.year, by) &&
      (!by.affects || by.affects(t)) &&
      (!by.format || t.health.formats.some((f) => f.codec === by.format && f.files > 0)) &&
      found(t.title),
  );
}

/** `held`: asked for a format; what holds it is listed, ignored or not, as the storage page counts it. */
export function withStatus<T extends ListedTitle>(titles: T[], status: OverviewFilter | CollectionState, held: boolean): T[] {
  return titles.filter((t) => {
    if (status === "incomplete") return !t.ignored && t.missingCount > 0;
    if (status === "duplicates") return t.duplicateCount > 0;
    if (status === "wrong") return t.wrongNameCount > 0;
    if (status === "ignored") return t.ignored;
    return held || !t.ignored;
  });
}

export function countTitles(titles: ListedTitle[], held: boolean): Record<OverviewFilter, number> {
  const count = (status: OverviewFilter) => withStatus(titles, status, held).length;
  return {
    all: count("all"),
    incomplete: count("incomplete"),
    duplicates: count("duplicates"),
    wrong: count("wrong"),
    ignored: count("ignored"),
  };
}

const issueScore = (t: ListedTitle) => t.health.damaged * 5 + t.wrongNameCount * 4 + t.duplicateCount * 3 + t.missingCount;

export function sortTitles<T extends ListedTitle>(titles: T[], sort: TitleSort, language: string): T[] {
  const before: Record<TitleSort, (a: T, b: T) => number> = {
    az: () => 0,
    year: (a, b) => down(a.year, b.year),
    added: (a, b) => down(a.added, b.added),
    rating: (a, b) => down(a.rating, b.rating),
    issues: (a, b) => issueScore(b) - issueScore(a),
  };
  return sorted(titles, (t) => t.title, language, before[sort]);
}

export type ListedCollection = {
  id: string;
  name: string;
  ignored: boolean;
  films: { id: string; title: string; year?: number; titleId?: number }[];
  missing: number;
};

export const stateOf = (c: ListedCollection): CollectionState => (c.ignored ? "ignored" : c.missing ? "incomplete" : "complete");

/** `genres`: of the films the library has, by their title; a series of films has none of its own. */
export function narrowCollections<T extends ListedCollection>(
  series: T[],
  by: Years & { q?: string; genre?: string },
  genres: Map<number, string[]>,
): T[] {
  const found = matches(by.q);
  return series.filter(
    (s) =>
      (found(s.name) || s.films.some((f) => found(f.title))) &&
      (by.year === undefined || s.films.some((f) => inYears(f.year, by))) &&
      (!by.genre || s.films.some((f) => f.titleId !== undefined && genres.get(f.titleId)?.includes(by.genre!))),
  );
}

const newest = (c: ListedCollection) => Math.max(0, ...c.films.map((f) => f.year ?? 0));

export function sortCollections<T extends ListedCollection>(series: T[], sort: CollectionSort, language: string): T[] {
  const before: Record<CollectionSort, (a: T, b: T) => number> = {
    az: () => 0,
    near: (a, b) => a.missing - b.missing || b.films.length - a.films.length,
    newest: (a, b) => newest(b) - newest(a),
  };
  return sorted(series, (s) => s.name, language, before[sort]);
}
