/**
 * Looking for releases at Quasarr and loading one: what the title page and the MCP tools share. The tools hand out
 * handles of their own instead of Quasarr's ids, so that a model can only load what a search of this server found,
 * with the title, season and episode of that search, and no address from outside is ever named to it.
 */
import { createHash } from "node:crypto";
import { msg } from "@namarr/core/i18n";
import {
  getLibraryTitle,
  getSettings,
  type LibraryTitleRow,
  listCollections,
  listLibraryEpisodes,
  listLibraryTitles,
  type SeriesProvider,
  type WishOf,
} from "@namarr/db";
import type { QuasarrSearchResult, SearchContext } from "./quasarr.server.ts";
import type { Runtime } from "./runtime.server.ts";

export type TitleSearch = {
  titleId: number;
  season?: number;
  episode?: number;
  absoluteEpisode?: number;
  airDate?: string;
  preferredLanguage?: string;
};

/** Releases for a title of the library, by its IMDb id. */
export async function searchTitleReleases(rt: Runtime, data: TitleSearch): Promise<QuasarrSearchResult> {
  const title = getLibraryTitle(rt.db, data.titleId);
  if (!title) throw new Error("Title not found in library");
  if (!title.imdbId) throw new Error(msg("quasarr_error_noImdb"));
  return rt.quasarr.search({ ...contextOf(title), ...data });
}

const contextOf = (title: LibraryTitleRow): SearchContext => ({ kind: title.kind, title: title.title, imdbId: title.imdbId! });

/** The absolute number of an episode of a series that is ordered by it; unset for every other. */
export function absoluteOf(rt: Pick<Runtime, "db">, title: LibraryTitleRow, season: number, episode: number): number | undefined {
  if (title.order !== "absolute") return undefined;
  return listLibraryEpisodes(rt.db, title.id).find((e) => e.season === season && e.episode === episode)?.absolute ?? undefined;
}

/** A film of a series of films, which the library need not have. */
export async function searchFilmReleases(rt: Runtime, filmId: string, preferredLanguage?: string) {
  const film = listCollections(rt.db)
    .flatMap((c) => c.parts)
    .find((p) => p.id === filmId);
  if (!film) throw new Error("Film not found");
  const found = await rt.provider({ movies: "tmdb" })?.details("movie", film.id, { language: getSettings(rt.db).language });
  if (!found?.ids?.imdb) throw new Error(msg("quasarr_error_noImdb"));
  const result = await rt.quasarr.search({ kind: "movie", title: film.title, imdbId: found.ids.imdb, preferredLanguage });
  const expected: WishOf = {
    provider: "tmdb",
    externalId: film.id,
    kind: "movie",
    title: film.title,
    year: film.year ?? null,
    imdbId: found.ids.imdb,
  };
  return { result, expected };
}

/** A movie or series as the metadata source knows it, whether the library has it or not. */
export async function externalTitle(rt: Runtime, ref: { provider: SeriesProvider; kind: "movie" | "series"; id: string }) {
  const provider = rt.provider(ref.kind === "movie" ? { movies: ref.provider } : { series: ref.provider });
  if (!provider) throw new Error(msg("jobs_error_noProvider"));
  const found = await provider.details(ref.kind, ref.id, { language: getSettings(rt.db).language });
  const imdbId = found.ids?.imdb ?? null;
  const expected: WishOf = {
    provider: ref.provider,
    externalId: found.id,
    kind: ref.kind,
    title: found.title,
    year: found.year ?? null,
    imdbId,
  };
  const tmdbId = found.ids?.tmdb ?? (ref.provider === "tmdb" ? found.id : undefined);
  // The same title under the source's id, its IMDb id or its TMDB id
  const known = listLibraryTitles(rt.db).find(
    (t) =>
      t.kind === ref.kind &&
      ((t.provider === ref.provider && t.externalId === found.id) ||
        (imdbId !== null && t.imdbId === imdbId) ||
        (tmdbId !== undefined && t.tmdbId === tmdbId)),
  );
  return { expected, known };
}

// ---------- tickets ----------

/** What a search found one release for: a grab goes by this and by nothing a model says. */
export type Ticket = {
  releaseId: string;
  name: string;
  category: "tv" | "movies";
  titleId?: number;
  season?: number;
  episode?: number;
  expected?: WishOf;
};

const TICKETS = "mcp-release";
export const TICKET_SECONDS = 3600;

/**
 * The handle stands for the whole ticket: two searches that find one release, for another title, season or episode,
 * get two handles, so that the later one does not change what the earlier answer loads.
 */
const ticketId = ({ releaseId, category, titleId, season, episode, expected }: Ticket) =>
  `rel_${createHash("sha256")
    .update(JSON.stringify([releaseId, category, titleId, season, episode, expected]))
    .digest("hex")
    .slice(0, 16)}`;

export async function keepTicket(rt: Pick<Runtime, "cache">, ticket: Ticket): Promise<string> {
  const id = ticketId(ticket);
  await rt.cache.set(TICKETS, id, ticket, TICKET_SECONDS);
  return id;
}

export const ticketOf = async (rt: Pick<Runtime, "cache">, id: string) => (await rt.cache.get(TICKETS, id)) as Ticket | undefined;
