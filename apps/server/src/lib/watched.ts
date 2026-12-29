/** Whose watching counts. */

export const WATCHED_MODES = ["all", "any"] as const;
export type WatchedMode = (typeof WATCHED_MODES)[number];
