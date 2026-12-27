import { type Search, searchEnum, searchString } from "~/lib/search";
import type { LibraryHealth } from "~/server/library-health.server";

export const HEALTH_FILTERS = ["audio", "subtitles", "untagged", "lowres", "damaged"] as const;
export type HealthFilter = (typeof HEALTH_FILTERS)[number];

const searchHealth = searchEnum(HEALTH_FILTERS);
export const OVERVIEW_FILTERS = ["all", "incomplete", "duplicates", "wrong", "ignored"] as const;
export type OverviewFilter = (typeof OVERVIEW_FILTERS)[number];
const searchFilter = searchEnum(OVERVIEW_FILTERS);

export type Filtered = { filter?: OverviewFilter; health?: HealthFilter; language?: string };
/** What was filtered for, in the address of the library and of a title opened from there. A language belongs to a condition. */
export const filteredSearch = (s: Search): Filtered => {
  const health = searchHealth(s.health);
  return { filter: searchFilter(s.filter), health, language: health && searchString(s.language) };
};

const LOW = new Set(["720p", "576p", "480p", "360p"]);

/** Whether the language is missing for sure: a track that names none may be the one. */
export const lacks = (languages: string[], wanted: string) => !languages.includes(wanted) && !languages.includes("und");

/** How many files of a title the filter is about. */
export function affected(health: LibraryHealth, filter: HealthFilter, language: string): number {
  const sum = (sets: { files: number }[]) => sets.reduce((n, s) => n + s.files, 0);
  switch (filter) {
    case "audio":
      return sum(health.audio.filter((s) => lacks(s.languages, language)));
    case "subtitles":
      return sum(health.subtitles.filter((s) => lacks(s.languages, language)));
    case "untagged":
      return sum(health.audio.filter((s) => s.languages.includes("und")));
    case "lowres":
      return sum(health.resolutions.filter((r) => LOW.has(r.resolution)));
    case "damaged":
      return health.damaged;
  }
}

/** `de` → "Deutsch"; a code nobody knows stays as it is. */
export function languageName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames(locale, { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}
