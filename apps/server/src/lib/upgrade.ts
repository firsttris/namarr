import { type Search, searchBoolean, searchEnum, searchString } from "~/lib/search";

/** What "could be better" can be listed by; kept in the address of the library. */
export const THRESHOLDS = ["2160p", "1080p", "720p"] as const;
export type Threshold = (typeof THRESHOLDS)[number];
export const REASONS = ["resolution", "language", "damaged"] as const;
export type Reason = (typeof REASONS)[number];
export const UPGRADE_SORTS = ["title", "most"] as const;
export type UpgradeSort = (typeof UPGRADE_SORTS)[number];
/** Films and series shown at once. */
export const UPGRADE_PAGE = 50;

const below = searchEnum(THRESHOLDS);
const reason = searchEnum(REASONS);
const sort = searchEnum(UPGRADE_SORTS);

export type UpgradeSearch = {
  below?: Threshold;
  wanted?: string;
  reason?: Reason;
  q?: string;
  order?: UpgradeSort;
  kept?: boolean;
};
export const upgradeSearch = (s: Search): UpgradeSearch => ({
  below: below(s.below),
  wanted: searchString(s.wanted),
  reason: reason(s.reason),
  q: searchString(s.q),
  order: sort(s.order),
  kept: searchBoolean(s.kept),
});
