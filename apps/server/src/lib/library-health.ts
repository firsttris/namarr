import { isBroken } from "~/lib/library-copies";
import { type Listed, listedSearch } from "~/lib/library-list";
import { type Search, searchEnum, searchString } from "~/lib/search";
import type { LibraryHealth } from "~/server/library-health.server";

export const HEALTH_FILTERS = ["audio", "subtitles", "untagged", "lowres", "damaged"] as const;
export type HealthFilter = (typeof HEALTH_FILTERS)[number];

const searchHealth = searchEnum(HEALTH_FILTERS);
export const OVERVIEW_FILTERS = ["all", "incomplete", "duplicates", "wrong", "ignored"] as const;
export type OverviewFilter = (typeof OVERVIEW_FILTERS)[number];
/** `complete` is a state of the series of films only. */
const searchFilter = searchEnum([...OVERVIEW_FILTERS, "complete"] as const);

export type Filtered = Listed & { filter?: OverviewFilter | "complete"; health?: HealthFilter; language?: string; format?: string };
/** What was filtered for, in the address of the library and of a title opened from there. A language belongs to a condition. */
export const filteredSearch = (s: Search): Filtered => {
  const health = searchHealth(s.health);
  return {
    ...listedSearch(s),
    filter: searchFilter(s.filter),
    health,
    language: health && searchString(s.language),
    format: searchString(s.format),
  };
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

export type Health = {
  quality: string | null;
  check?: { state: string | null } | null;
  sidecars: string[] | null;
  media: {
    problem?: string;
    resolution?: string;
    videoCodec?: string;
    audio: { language?: string }[];
    subtitles: { language?: string; forced?: boolean }[];
  } | null;
};

/** Whether the filter is about this file; the counts of a title (`affected`) follow the same rules. */
export function fileMatches(f: Health, filter: HealthFilter, language: string, short: boolean): boolean {
  if (filter === "lowres") return LOW.has(f.media?.resolution ?? f.quality ?? "");
  if (filter === "damaged") return Boolean(f.media?.problem) || short || isBroken(f);
  if (!f.media) return false;
  const audio = f.media.audio.map((a) => a.language ?? "und");
  if (filter === "subtitles") {
    if (f.media.problem && !audio.length && !f.media.videoCodec) return false;
    return lacks([...f.media.subtitles.filter((s) => !s.forced).map((s) => s.language ?? "und"), ...(f.sidecars ?? [])], language);
  }
  return audio.length > 0 && (filter === "untagged" ? audio.includes("und") : lacks(audio, language));
}

/** `de` → "Deutsch"; a code nobody knows stays as it is. */
export function languageName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames(locale, { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * Whether numbers next to the filters say something: a file was looked into, and none is still waiting for its first
 * look. Reading old ones again changes nothing about what is already counted.
 */
export function countsAreTelling(
  inspection: { available: boolean; running: boolean; unread: number },
  titles: { fileCount: number; health: { inspected: number } }[],
): boolean {
  if (!inspection.available || !titles.some((t) => t.health.inspected > 0)) return false;
  return !inspection.running || !inspection.unread;
}
