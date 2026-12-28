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
  /** When the media server got the newest of its files. */
  added?: number;
};

const YEAR_MS = 365.25 * 24 * 3600_000;

/** Whether a unit belongs to the list of this category and age. Unknown dates belong to none. */
export function isListed(unit: Pick<Unit, "state" | "lastSeen" | "added">, category: Category, years: number, now: number): boolean {
  if (unit.state !== category) return false;
  const at = category === "seen" ? unit.lastSeen : unit.added;
  return at !== undefined && at < now - years * YEAR_MS;
}
