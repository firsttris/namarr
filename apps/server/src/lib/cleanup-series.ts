/**
 * "Clean up", series: one row per series with its seasons. Filtering, sorting and ticking happen in the page, over what
 * the server sent; nothing here touches a file.
 */
import type { LeftOut, Years } from "./cleanup.ts";

/** Why a season cannot be ticked, the weightiest first. */
export const LOCKS = ["favorite", "started", "partial", "running", "shared"] as const;
export type Lock = (typeof LOCKS)[number];

export type CleanupSeason = {
  season: number;
  episodes: number;
  files: number[];
  size: number;
  quality?: string;
  codec?: string;
  rank?: number;
  old: boolean;
  /** What converting is estimated to save, and of which files; waiting ones are left out. */
  savings?: number;
  shrink: number[];
  /** When somebody watched it last; only where the server says so. */
  lastPlayed?: number;
  /** What the servers say for sure: nobody played it, or somebody did. Unset: not known. */
  played?: boolean;
  /** Only where the media server says so for sure, with the fixed periods. */
  watch?: "never" | "long";
  lock?: Lock;
  fresh?: boolean;
  recent?: boolean;
  unsure?: boolean;
  undated?: boolean;
  coming?: boolean;
  kept?: boolean;
  /** The files and what is known about watching, as shown: deleting refuses when it changed since. */
  mark: string;
};

export type CleanupSeries = {
  id: number;
  title: string;
  year: number | null;
  genres: string[];
  poster: string | null;
  rating?: number;
  seasons: CleanupSeason[];
};

export const seasonKey = (id: number, season: number) => `${id}:${season}`;

export const seasonsSize = (seasons: CleanupSeason[]) => seasons.reduce((n, s) => n + s.size, 0);

export const SERIES_NOTES = ["never", "long", "old", "kept"] as const;
export type SeriesNote = (typeof SERIES_NOTES)[number];
export type SeriesFilters = { genre?: string; years?: Years; note?: SeriesNote };

/** A series as a filter shows it: the seasons that match, of so many that are there. */
export type ShownSeries = { series: CleanupSeries; seasons: CleanupSeason[]; of: number };

const HAS: Record<Exclude<SeriesNote, "kept">, (s: CleanupSeason) => boolean> = {
  never: (s) => s.watch === "never",
  long: (s) => s.watch === "long",
  old: (s) => s.old,
};

/** With a note only the seasons that match and may go; what is kept is only shown when asked for. */
export function filterSeries(list: CleanupSeries[], { genre, years, note }: SeriesFilters): ShownSeries[] {
  return list.flatMap((series): ShownSeries[] => {
    if (genre && !series.genres.includes(genre)) return [];
    if (years && (series.year === null || series.year < years[0] || series.year > years[1])) return [];
    const there = series.seasons.filter((s) => Boolean(s.kept) === (note === "kept"));
    const seasons = note && note !== "kept" ? there.filter((s) => !s.lock && HAS[note](s)) : there;
    return seasons.length ? [{ series, seasons, of: there.length }] : [];
  });
}

export const SERIES_COLUMNS = ["name", "seen", "rating", "quality", "size"] as const;
export type SeriesColumn = (typeof SERIES_COLUMNS)[number];
export type SeriesSort = { column: SeriesColumn; direction: "asc" | "desc" };

const FIRST: Record<SeriesColumn, SeriesSort["direction"]> = { name: "asc", seen: "asc", rating: "asc", quality: "asc", size: "desc" };
export const DEFAULT_SERIES_SORT: SeriesSort = { column: "size", direction: "desc" };

export const nextSeriesSort = (now: SeriesSort, column: SeriesColumn): SeriesSort =>
  now.column === column ? { column, direction: now.direction === "asc" ? "desc" : "asc" } : { column, direction: FIRST[column] };

export const seriesSortParam = ({ column, direction }: SeriesSort) =>
  column === DEFAULT_SERIES_SORT.column && direction === DEFAULT_SERIES_SORT.direction ? undefined : `${column}:${direction}`;

export function seriesSortOf(param: string | undefined): SeriesSort {
  const [column, direction] = param?.split(":") ?? [];
  const known = SERIES_COLUMNS.find((c) => c === column);
  return known && (direction === "asc" || direction === "desc") ? { column: known, direction } : DEFAULT_SERIES_SORT;
}

/** The latest anybody watched of these; 0: the server says nobody did; unset: not known for all of them. */
export function lastSeenOf(seasons: CleanupSeason[]): number | undefined {
  const last = Math.max(0, ...seasons.map((s) => s.lastPlayed ?? 0));
  if (last) return last;
  return seasons.every((s) => s.played === false) ? 0 : undefined;
}

/** The largest season's: what most of the series looks like. */
export const mainSeason = (seasons: CleanupSeason[]) => seasons.reduce((a, b) => (b.size > a.size ? b : a));

const VALUES: Record<Exclude<SeriesColumn, "name">, (s: ShownSeries) => number | undefined> = {
  seen: (s) => lastSeenOf(s.seasons),
  rating: (s) => s.series.rating,
  quality: (s) => mainSeason(s.seasons).rank,
  size: (s) => seasonsSize(s.seasons),
};

/** A series without the value goes to the end, whichever way round. Ties by size. */
export function sortSeries(list: ShownSeries[], { column, direction }: SeriesSort, locale: string): ShownSeries[] {
  const turn = direction === "asc" ? 1 : -1;
  if (column === "name") {
    const names = new Intl.Collator(locale);
    return [...list].sort((a, b) => turn * names.compare(a.series.title, b.series.title));
  }
  const values = new Map(list.map((s) => [s, VALUES[column](s)]));
  const sizes = new Map(list.map((s) => [s, seasonsSize(s.seasons)]));
  return [...list].sort((a, b) => {
    const [x, y] = [values.get(a), values.get(b)];
    if (x === undefined || y === undefined) return Number(x === undefined) - Number(y === undefined) || sizes.get(b)! - sizes.get(a)!;
    return turn * (x - y) || sizes.get(b)! - sizes.get(a)!;
  });
}

/** Why "select all" leaves a season out; a locked one cannot be ticked anyway. */
const whyNot = (s: CleanupSeason): LeftOut | undefined => (["recent", "unsure", "undated", "fresh"] as const).find((why) => s[why]);

export const tickable = (seasons: CleanupSeason[]) => seasons.filter((s) => !s.lock);
export const selectableSeasons = (seasons: CleanupSeason[]) => tickable(seasons).filter((s) => !whyNot(s));

/** How many of the listed seasons "select all" leaves out for a reason of its own, locked ones not counted. */
export function leftOutSeasons(seasons: CleanupSeason[]): [LeftOut, number][] {
  const why = tickable(seasons).map(whyNot);
  return (["recent", "unsure", "undated", "fresh"] as const).flatMap((reason): [LeftOut, number][] => {
    const n = why.filter((w) => w === reason).length;
    return n ? [[reason, n]] : [];
  });
}

export type ChosenSeason = { series: CleanupSeries; season: CleanupSeason };

/** What the ticks (season keys) mean for these series; a tick on a season that is locked or gone counts for nothing. */
export function seasonSelection(list: CleanupSeries[], ticks: ReadonlyMap<string, string>): ChosenSeason[] {
  return list.flatMap((series) =>
    tickable(series.seasons).flatMap((season) => (ticks.has(seasonKey(series.id, season.season)) ? [{ series, season }] : [])),
  );
}
