import { type Search, searchBoolean, searchEnum, searchString } from "~/lib/search";

/** What "could be better" can be listed by; kept in the address of the library. */
export const THRESHOLDS = ["2160p", "1080p", "720p"] as const;
export type Threshold = (typeof THRESHOLDS)[number];
/** The worst first: in this order they stand in a row, and in this order rows are sorted by what is wrong. */
export const REASONS = ["damaged", "cam", "language", "resolution", "compressed"] as const;
export type Reason = (typeof REASONS)[number];
export const KINDS = ["movie", "series"] as const;
export type Kind = (typeof KINDS)[number];
export const UPGRADE_SORTS = ["name", "why", "quality", "size", "imdb"] as const;
export type UpgradeSort = (typeof UPGRADE_SORTS)[number];
export const DIRECTIONS = ["asc", "desc"] as const;
export type Direction = (typeof DIRECTIONS)[number];
/** The worst quality first, what is wrong with it from the top. */
export const DEFAULT_SORT: UpgradeSort = "quality";
/** Which way a column sorts when it is chosen: the largest and the best rated first, everything else from the bottom. */
export const firstDirection = (sort: UpgradeSort): Direction => (sort === "size" || sort === "imdb" ? "desc" : "asc");
/** Films or seasons shown at once. */
export const UPGRADE_PAGE = 50;

const below = searchEnum(THRESHOLDS);
const reason = searchEnum(REASONS);
const kind = searchEnum(KINDS);
const sort = searchEnum(UPGRADE_SORTS);
const dir = searchEnum(DIRECTIONS);

/**
 * Clearly better, nothing lost and nothing open: the one case in which the click on the card is the whole question.
 * The page and the server both go by this.
 */
export const isClearlyBetter = (c: {
  judgement?: { verdict: string; losses: unknown[]; doubts?: unknown[] } | "new";
  deleted?: boolean;
  label?: string;
}) =>
  c.judgement !== "new" &&
  c.judgement?.verdict === "better" &&
  !c.judgement.losses.length &&
  !c.judgement.doubts?.length &&
  !c.deleted &&
  !c.label;

export type UpgradeSearch = {
  below?: Threshold;
  wanted?: string;
  reason?: Reason;
  q?: string;
  /** Films or series; unset: the one that has something. */
  kind?: Kind;
  sort?: UpgradeSort;
  dir?: Direction;
  kept?: boolean;
};
// `order`, which older addresses carry, is not read: what it named is gone
export const upgradeSearch = (s: Search): UpgradeSearch => ({
  below: below(s.below),
  wanted: searchString(s.wanted),
  reason: reason(s.reason),
  q: searchString(s.q),
  kind: kind(s.kind),
  sort: sort(s.sort),
  dir: dir(s.dir),
  kept: searchBoolean(s.kept),
});
