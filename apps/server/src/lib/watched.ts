/** "Can go": what the page and the server share about a film or a season that might be deleted. */

export const WATCHED_MODES = ["all", "any"] as const;
export type WatchedMode = (typeof WATCHED_MODES)[number];

export const CATEGORIES = ["seen", "never"] as const;
export type Category = (typeof CATEGORIES)[number];

/** How long ago, in years. The first of each is offered as the default. */
export const SEEN_YEARS = [1, 0.5, 2, 3, 5] as const;
export const NEVER_YEARS = [2, 1, 3, 5] as const;

export const yearsOf = (category: Category, years: number | undefined): number => {
  const offered: readonly number[] = category === "seen" ? SEEN_YEARS : NEVER_YEARS;
  return offered.includes(years!) ? years! : offered[0]!;
};

export type Unit = {
  key: string;
  titleId: number;
  kind: "movie" | "series";
  title: string;
  year: number | null;
  /** Null for a film. */
  season: number | null;
  files: number;
  /** Of the videos, as the library knows them; subtitles and extras come in the preview. */
  size: number;
  /** `seen`: by the chosen people; `never`: by none of them, not even started. */
  state: Category;
  /** The latest time one of them watched it; unset: the server does not say. */
  lastSeen?: number;
  /** The newest date of its files as the media server has it (Jellyfin: when the file was made). */
  added?: number;
  /** `never`: from when on it counts as unwatched: not before the file was there, nor before the server's first sign of life. */
  since?: number;
};

const YEAR_MS = 365.25 * 24 * 3600_000;

/** Whether a unit belongs to the list of this category and age. Unknown dates belong to none. */
export function isListed(
  unit: Pick<Unit, "state" | "lastSeen" | "added" | "since">,
  category: Category,
  years: number,
  now: number,
): boolean {
  if (unit.state !== category) return false;
  const before = now - years * YEAR_MS;
  // What was watched long ago and fetched again since is new
  const dates = category === "seen" ? [unit.lastSeen, unit.added] : [unit.since];
  return dates.every((at) => at !== undefined && at < before);
}
