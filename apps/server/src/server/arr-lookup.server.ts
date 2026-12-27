import type { MediaCandidate, MetadataProvider } from "@namarr/core";
import { getSettings } from "@namarr/db";
import type { Runtime } from "./runtime.server.ts";

export type ArrAlternateTitle = {
  title: string;
  languageCode: string;
};

export type ArrLookupRecord = {
  title: string;
  originalTitle?: string;
  year?: number;
  imdbId?: string;
  tmdbId?: number;
  tvdbId?: number;
  remotePoster?: string;
  alternateTitles: ArrAlternateTitle[];
};

export type ArrWantedPage = {
  page: number;
  pageSize: number;
  sortKey: string;
  sortDirection: string;
  totalRecords: number;
  records: never[];
};

const IMDB_ID_RE = /^tt\d+$/i;
const IMDB_PREFIX_RE = /^imdb:(tt\d+)$/i;

const toInt = (v?: string): number | undefined => {
  if (!v || !/^\d+$/.test(v)) return undefined;
  return Number(v);
};

const langCodeOf = (language?: string): string | undefined => {
  const code = language?.slice(0, 2).toLowerCase();
  return code && /^[a-z]{2}$/.test(code) ? code : undefined;
};

/**
 * Formats a namarr `MediaCandidate` into a Sonarr/Radarr v3 lookup record for Quasarr.
 * Includes `alternateTitles` with 2-letter `languageCode` so Quasarr can search German/localized titles.
 */
export function toArrRecord(
  primary: MediaCandidate,
  localized?: { candidate: MediaCandidate; languageCode: string },
  fallbackImdbId?: string,
): ArrLookupRecord {
  const tmdbRaw = primary.ids?.tmdb ?? (primary.provider === "tmdb" ? primary.id : undefined);
  const tvdbRaw = primary.ids?.tvdb ?? (primary.provider === "tvdb" ? primary.id : undefined);
  const imdbId = primary.ids?.imdb ?? fallbackImdbId;

  const alternateTitles: ArrAlternateTitle[] = [];
  const seen = new Set<string>();
  const addAlt = (title: string | undefined, languageCode: string | undefined) => {
    if (!title?.trim() || !languageCode) return;
    const key = `${languageCode}:${title.trim().toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    alternateTitles.push({ title: title.trim(), languageCode });
  };

  addAlt(primary.title, "en");
  if (localized) {
    addAlt(localized.candidate.title, localized.languageCode);
  }

  return {
    title: primary.title,
    ...(primary.originalTitle ? { originalTitle: primary.originalTitle } : {}),
    ...(primary.year !== undefined ? { year: primary.year } : {}),
    ...(imdbId ? { imdbId } : {}),
    ...(toInt(tmdbRaw) !== undefined ? { tmdbId: toInt(tmdbRaw) } : {}),
    ...(toInt(tvdbRaw) !== undefined ? { tvdbId: toInt(tvdbRaw) } : {}),
    ...(primary.poster ? { remotePoster: primary.poster } : {}),
    alternateTitles,
  };
}

/** Prefers TMDB (Quasarr verifies connection using numeric `tmdbId`), falling back to the default provider. */
function lookupProvider(rt: Pick<Runtime, "provider">, kind: "movie" | "series"): MetadataProvider | undefined {
  return rt.provider(kind === "movie" ? { movies: "tmdb" } : { series: "tmdb" }) ?? rt.provider();
}

async function enrichCandidate(
  provider: MetadataProvider,
  kind: "movie" | "series",
  candidate: MediaCandidate,
  configuredLang: string,
  fallbackImdbId?: string,
): Promise<ArrLookupRecord> {
  const configuredCode = langCodeOf(configuredLang);
  const needLocalized = Boolean(configuredCode && configuredCode !== "en");

  const [english, localized] = await Promise.all([
    provider.details(kind, candidate.id, { language: "en-US" }).catch(() => candidate),
    needLocalized ? provider.details(kind, candidate.id, { language: configuredLang }).catch(() => undefined) : Promise.resolve(undefined),
  ]);

  return toArrRecord(
    english,
    localized && configuredCode ? { candidate: localized, languageCode: configuredCode } : undefined,
    fallbackImdbId,
  );
}

/** `GET /api/v3/series/lookup?term=...` (supports `imdb:tt...` and free-text terms). */
export async function lookupSeries(rt: Pick<Runtime, "db" | "provider">, term: string): Promise<ArrLookupRecord[]> {
  const trimmed = term.trim();
  if (!trimmed) return [];
  const provider = lookupProvider(rt, "series");
  if (!provider) return [];
  const configuredLang = getSettings(rt.db).language || "de-DE";

  const imdbMatch = IMDB_PREFIX_RE.exec(trimmed);
  if (imdbMatch) {
    const imdbId = imdbMatch[1]!.toLowerCase();
    const hit = await provider.findById?.("series", { imdb: imdbId }, { language: "en-US" });
    if (!hit) return [];
    return [await enrichCandidate(provider, "series", hit, configuredLang, imdbId)];
  }

  const results = await provider.searchSeries(trimmed, { language: "en-US" });
  const top = results.slice(0, 5);
  return Promise.all(top.map((c) => enrichCandidate(provider, "series", c, configuredLang)));
}

/** `GET /api/v3/movie/lookup/imdb?imdbId=tt...` — returns a single movie object or null. */
export async function lookupMovieByImdb(rt: Pick<Runtime, "db" | "provider">, imdbId: string): Promise<ArrLookupRecord | null> {
  const trimmed = imdbId.trim().toLowerCase();
  if (!IMDB_ID_RE.test(trimmed)) return null;
  const provider = lookupProvider(rt, "movie");
  if (!provider) return null;
  const configuredLang = getSettings(rt.db).language || "de-DE";

  const hit = await provider.findById?.("movie", { imdb: trimmed }, { language: "en-US" });
  if (!hit) return null;
  return enrichCandidate(provider, "movie", hit, configuredLang, trimmed);
}

/** `GET /api/v3/movie/lookup?term=...` (supports `imdb:tt...` and free-text terms). */
export async function lookupMovies(rt: Pick<Runtime, "db" | "provider">, term: string): Promise<ArrLookupRecord[]> {
  const trimmed = term.trim();
  if (!trimmed) return [];
  const imdbMatch = IMDB_PREFIX_RE.exec(trimmed);
  if (imdbMatch) {
    const one = await lookupMovieByImdb(rt, imdbMatch[1]!);
    return one ? [one] : [];
  }
  const provider = lookupProvider(rt, "movie");
  if (!provider) return [];
  const configuredLang = getSettings(rt.db).language || "de-DE";

  const results = await provider.searchMovie(trimmed, { language: "en-US" });
  const top = results.slice(0, 5);
  return Promise.all(top.map((c) => enrichCandidate(provider, "movie", c, configuredLang)));
}

/** Empty page for `/api/v3/wanted/{missing,cutoff}` (Quasarr uses it for feed seeding, not needed here). */
export function emptyWantedPage(url: URL): ArrWantedPage {
  const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
  const pageSize = Math.max(1, Math.min(500, Number(url.searchParams.get("pageSize")) || 50));
  return {
    page,
    pageSize,
    sortKey: url.searchParams.get("sortKey") ?? "airDateUtc",
    sortDirection: url.searchParams.get("sortDirection") ?? "descending",
    totalRecords: 0,
    records: [],
  };
}
