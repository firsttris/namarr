/**
 * Which YouTube video is the theme song of a film or series, as ThemerrDB's volunteers noted it, by TMDB ID. The
 * database is BSD-3-Clause; the videos belong to their owners.
 * https://github.com/Themerr/ThemerrDB#how-to-use-the-database-in-your-own-project
 */
import { youtubeWatchUrl } from "./trailer.ts";

const BASE = "https://themerr.lizardbyte.dev/ThemerrDB";
const TIMEOUT_MS = 15_000;
const MAX_BYTES = 1024 * 1024;

/**
 * The watch link of the theme song, or undefined: there is no entry, or it names no YouTube video. Throws when the
 * database does not answer.
 */
export async function themerrTheme(
  kind: "movie" | "series",
  tmdbId: string,
  fetcher: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<string | undefined> {
  if (!/^\d{1,10}$/.test(tmdbId)) return undefined;
  const type = kind === "movie" ? "movies" : "tv_shows";
  const res = await fetcher(`${BASE}/${type}/themoviedb/${tmdbId}.json`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`ThemerrDB answered ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error("ThemerrDB answered too much");
  const link = (JSON.parse(text) as { youtube_theme_url?: unknown } | null)?.youtube_theme_url;
  return typeof link === "string" ? youtubeWatchUrl(link) : undefined;
}
