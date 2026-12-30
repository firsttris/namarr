/**
 * `GET /api/library/lookup/:kind/:imdbId` of the library API: what namarr shows of a title, for one it may not have.
 * A title of the library answers with what is stored. For any other TMDB is asked, in the language of the settings, and
 * OMDb for the ratings where critics' ratings are on.
 */
import type { MediaCandidate } from "@namarr/core";
import { type Db, getSettings, listLibraryTitles } from "@namarr/db";
import type { ProviderError } from "@namarr/providers";
import { tmdbRating } from "./film-info.server.ts";
import { type ApiRatings, etagged, hasTheme, titleDetail, within } from "./library-api.server.ts";
import type { OmdbLookup } from "./omdb.server.ts";
import type { Runtime } from "./runtime.server.ts";
import { heldRatings } from "./title-ratings.server.ts";

type Kind = "movie" | "series";

export type ApiLookup = {
  /** Set when the library has the title after all. */
  titleId: number | null;
  kind: Kind;
  title: string;
  year: number | null;
  overview: string | null;
  genres: string[];
  runtime: number | null;
  poster: string | null;
  backdrop: string | null;
  trailer: string | null;
  ratings: ApiRatings;
  /** Only a title of the library can have a theme song: `GET /api/library/titles/:titleId/theme`. */
  theme: boolean;
};

/** What the sources said about a title. */
type Found = { candidate: MediaCandidate; reviews: OmdbLookup | undefined };

const IMDB_ID = /^tt\d{7,10}$/;
const MAX_ENTRIES = 500;
const KEEP_MS = 24 * 3600_000;
/** With a source that did not answer. */
const KEEP_PARTIAL_MS = 5 * 60_000;
/** Longer than this nobody waits for the ratings. */
const OMDB_WAIT_MS = 8000;

type Cache = {
  entries: Map<string, { found: Found; until: number }>;
  /** Requests on their way: who asks for the same meanwhile gets the same answer. */
  loading: Map<string, Promise<Found | undefined>>;
};
const caches = new WeakMap<Db, Cache>();

/** Undefined: TMDB does not know the ID. Throws when TMDB cannot be asked. */
async function ask(rt: Pick<Runtime, "db" | "provider" | "omdb">, kind: Kind, imdbId: string, language: string) {
  const provider = rt.provider(kind === "movie" ? { movies: "tmdb" } : { series: "tmdb" })!;
  const hit = await provider.findById!(kind, { imdb: imdbId }, { language });
  if (!hit) return undefined;
  // The library has it under its TMDB ID: nothing more to ask, and nothing to keep
  if (inLibrary(rt.db, kind, imdbId, hit.id)) return { found: { candidate: hit, reviews: undefined }, keep: 0 };
  const [details, reviews] = await Promise.all([
    provider.details(kind, hit.id, { language, full: true }).catch(() => undefined),
    within(rt.omdb.lookup(imdbId), OMDB_WAIT_MS),
  ]);
  const found: Found = { candidate: details ?? hit, reviews };
  const complete = details !== undefined && reviews !== undefined && reviews !== "failed";
  return { found, keep: complete ? KEEP_MS : KEEP_PARTIAL_MS };
}

function load(rt: Pick<Runtime, "db" | "provider" | "omdb">, kind: Kind, imdbId: string): Promise<Found | undefined> {
  const { language, critics, omdbApiKey } = getSettings(rt.db);
  let cache = caches.get(rt.db);
  if (!cache) {
    cache = { entries: new Map(), loading: new Map() };
    caches.set(rt.db, cache);
  }
  const { entries, loading } = cache;
  // With OMDb turned on or another key, what was asked before is not the whole answer
  const key = JSON.stringify([kind, imdbId, language, critics?.enabled ? omdbApiKey : null]);
  const held = entries.get(key);
  if (held && held.until > Date.now()) return Promise.resolve(held.found);
  let running = loading.get(key);
  if (!running) {
    running = ask(rt, kind, imdbId, language)
      .then((answer) => {
        entries.delete(key);
        if (!answer) return undefined;
        if (answer.keep) entries.set(key, { found: answer.found, until: Date.now() + answer.keep });
        // The oldest goes
        if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
        return answer.found;
      })
      .finally(() => loading.delete(key));
    loading.set(key, running);
  }
  return running;
}

/** The title of the library with this IMDb ID, else with this TMDB or TheTVDB ID. */
function inLibrary(db: Db, kind: Kind, imdbId: string, tmdbId?: string, tvdbId?: string): (ApiLookup & { titleId: number }) | undefined {
  for (const t of listLibraryTitles(db)) {
    const same =
      t.imdbId === imdbId ||
      (tmdbId !== undefined && (t.provider === "tmdb" ? t.externalId : t.tmdbId) === tmdbId) ||
      (tvdbId !== undefined && (t.provider === "tvdb" ? t.externalId : t.tvdbId) === tvdbId);
    const stored = t.kind === kind && same ? titleDetail(db, t.id) : undefined;
    if (!stored) continue;
    const { title, year, overview, genres, runtime, poster, backdrop, trailer, ratings } = stored;
    return { titleId: t.id, kind, title, year, overview, genres, runtime, poster, backdrop, trailer, ratings, theme: false };
  }
  return undefined;
}

function answerOf(db: Db, kind: Kind, imdbId: string, { candidate, reviews }: Found): ApiLookup {
  const { details } = candidate;
  const rated = tmdbRating(candidate);
  const ratings = heldRatings(db, { imdbId, tmdbRating: rated?.rating ?? null, tmdbVotes: rated?.votes ?? null });
  const omdb = getSettings(db).critics?.enabled && typeof reviews === "object" ? reviews : undefined;
  return {
    titleId: null,
    kind,
    title: candidate.title,
    year: candidate.year ?? null,
    overview: details?.overview ?? null,
    genres: details?.genres ?? [],
    runtime: details?.runtime ?? null,
    poster: candidate.poster ?? null,
    backdrop: details?.backdrop ?? null,
    trailer: details?.trailerUrl ?? null,
    ratings: {
      ...ratings,
      imdb: ratings.imdb ?? omdb?.imdb ?? null,
      rottenTomatoes: omdb ? omdb.tomatoes : ratings.rottenTomatoes,
      metacritic: omdb ? omdb.metascore : ratings.metacritic,
    },
    theme: false,
  };
}

export async function lookupResponse(
  rt: Pick<Runtime, "db" | "provider" | "omdb">,
  headers: Headers,
  kind: string,
  imdbId: string,
): Promise<Response> {
  const fail = (status: number, error: string) => Response.json({ error }, { status });
  if ((kind !== "movie" && kind !== "series") || !IMDB_ID.test(imdbId)) return fail(400, "bad-request");
  const stored = inLibrary(rt.db, kind, imdbId);
  const own = async (known: ApiLookup & { titleId: number }) => etagged({ ...known, theme: await hasTheme(rt.db, known.titleId) }, headers);
  if (stored) return own(stored);
  if (!getSettings(rt.db).tmdbApiKey) return fail(503, "not-set-up");
  let found: Found | undefined;
  try {
    found = await load(rt, kind, imdbId);
  } catch (err) {
    // By name: the provider may come from server.ts's copy of the module. SyntaxError: an answer that is no JSON
    const { name, status } = err as ProviderError;
    if (name !== "ProviderError" && name !== "SyntaxError") throw err;
    return fail(502, status === 401 ? "access-refused" : "unavailable");
  }
  if (!found) return fail(404, "not-found");
  // Also a title whose IMDb ID is not known yet
  const { id, ids } = found.candidate;
  const late = inLibrary(rt.db, kind, imdbId, id, ids?.tvdb);
  return late ? own(late) : etagged(answerOf(rt.db, kind, imdbId, found), headers);
}
