import type { FileMeta } from "@namarr/core";
import { previewRules, type Rule, type RuleEntry, RuleError } from "@namarr/core/rules";

/** A file the new names are shown on. */
export type Sample = { path: string; mtime?: Date; birthtime?: Date; meta?: FileMeta };

const toEntries = (samples: Sample[]): RuleEntry[] => samples.map((s) => ({ ...s, path: s.path.slice(s.path.lastIndexOf("/") + 1) }));

/** The names after each step, or what is wrong with one of them. */
export function stepsOf(
  samples: Sample[],
  steps: Rule[],
): { names: string[][]; error?: undefined } | { names?: undefined; error: RuleError } {
  try {
    return { names: previewRules(toEntries(samples), steps) };
  } catch (error) {
    if (error instanceof RuleError) return { error };
    throw error;
  }
}

/** Made-up files of the built-in rules' kinds, for the page under Formats when the library has none. */
export const EXAMPLES: Sample[] = [
  "IMG_4711.JPG",
  "IMG_4712.JPG",
  "scan_2024  (final).PDF",
  "Holiday in Crete - day 1.mp4",
  "Größe & Maß [draft].txt",
].map((path, i) => ({
  path: `/${path}`,
  mtime: new Date(2024, 6, 14, 18, 3, 22 + i),
  meta: {
    taken: new Date(2024, 6, 14, 18, 3, 22 + i),
    tags: {
      artist: "Artist",
      album_artist: "Artist",
      title: "Title",
      album: "Album",
      track: "3/12",
      disc: "1",
      date: "2024",
      genre: "Genre",
    },
  },
}));
