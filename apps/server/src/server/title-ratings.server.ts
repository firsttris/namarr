/**
 * Which ratings a title has: the one place for it, for the page of a film or series, the library API and the MCP
 * tools. The page adds where each one leads, and names each after whoever gave it.
 */
import {
  type Db,
  getImdbRating,
  getOmdbRating,
  getSettings,
  type ImdbRating,
  type LibraryTitleRow,
  listImdbRatings,
  type OmdbRating,
} from "@namarr/db";
import type { MissingRatings, TitleRating, TitleRatings } from "~/lib/ratings";
import type { WatchedService } from "./watched.server.ts";

/** How long the page of a film waits for the media servers; the answer is kept for the next time. */
const PATIENCE_MS = 500;

/** What is stored about a title, and as "Clean up" nothing of a source that is turned off; null: no value. */
export type HeldRatings = {
  imdb: { value: number; votes: number } | null;
  rottenTomatoes: number | null;
  metacritic: number | null;
  tmdb: { value: number; votes: number } | null;
};

type Rated = Pick<LibraryTitleRow, "imdbId" | "tmdbRating" | "tmdbVotes">;

export function heldRatings(db: Db, title: Rated): HeldRatings {
  const { imdb, critics } = getSettings(db);
  const voted = imdb?.enabled && title.imdbId ? getImdbRating(db, title.imdbId) : undefined;
  const reviewed = critics?.enabled && title.imdbId ? getOmdbRating(db, title.imdbId) : undefined;
  return ratingsOf(title, voted, reviewed);
}

/** For a list: the one rating of each title, IMDb's, else TMDB's. What is stored is read once, not per title. */
export function headlineRatings(db: Db): (title: Rated) => number | null {
  const voted = new Map(getSettings(db).imdb?.enabled ? listImdbRatings(db).map((r) => [r.imdbId, r]) : []);
  return (title) => {
    const { imdb, tmdb } = ratingsOf(title, title.imdbId ? voted.get(title.imdbId) : undefined);
    return (imdb ?? tmdb)?.value ?? null;
  };
}

function ratingsOf(title: Rated, voted?: ImdbRating, reviewed?: OmdbRating): HeldRatings {
  const rated = (value: number | null | undefined, votes: number | null | undefined) => (value != null && votes ? { value, votes } : null);
  return {
    imdb: rated(voted?.rating, voted?.votes),
    rottenTomatoes: reviewed?.tomatoes ?? null,
    metacritic: reviewed?.metascore ?? null,
    tmdb: rated(title.tmdbRating, title.tmdbVotes),
  };
}

type Input = {
  title: Pick<LibraryTitleRow, "provider" | "kind" | "externalId" | "imdbId" | "tmdbId" | "title">;
  /** Which of the optional sources are turned on; `key`: there is one for OMDb. */
  on: { imdb: boolean; critics: boolean; key: boolean };
  held?: HeldRatings;
  /** The rating of the title's own source as it just said it; TMDB's counts only while none is stored. */
  own?: { rating?: number; votes?: number };
  /** What a media server has stored; only where OMDb has nothing, as under "Clean up". */
  critic?: { percent: number; server: "plex" | "jellyfin" | "emby" };
};

function ownUrl({ provider, externalId }: Input["title"]): string | undefined {
  if (!/^\d+$/.test(externalId)) return;
  if (provider === "tvmaze") return `https://www.tvmaze.com/shows/${externalId}`;
  if (provider === "anidb") return `https://anidb.net/anime/${externalId}`;
}

/** The TMDB page of a title, also of one from another source that knows its TMDB ID. */
function tmdbUrl({ provider, kind, externalId, tmdbId }: Input["title"]): string | undefined {
  const id = provider === "tmdb" ? externalId : tmdbId;
  if (id && /^\d+$/.test(id)) return `https://www.themoviedb.org/${kind === "movie" ? "movie" : "tv"}/${id}`;
}

/**
 * Their pages' addresses are not held: their public search for the title, as one segment of the path, so no "/" in it.
 * Not checked against the live sites when written.
 */
function search(site: "tomatoes" | "metacritic", title: string) {
  const query = encodeURIComponent(title.replaceAll("/", " "));
  const url = site === "tomatoes" ? `https://www.rottentomatoes.com/search?search=${query}` : `https://www.metacritic.com/search/${query}/`;
  return { url, search: true };
}

const present = (value: number | null | undefined): value is number => typeof value === "number";

export function titleRatings({ title, on, held, own, critic }: Input): TitleRatings {
  const list: TitleRating[] = [];
  const imdbId = title.imdbId && /^tt\d+$/.test(title.imdbId) ? title.imdbId : undefined;
  if (on.imdb && held?.imdb)
    list.push({ source: "imdb", ...held.imdb, ...(imdbId ? { url: `https://www.imdb.com/title/${imdbId}/` } : {}) });
  if (on.critics) {
    const tomatoes = held?.rottenTomatoes;
    const metascore = held?.metacritic;
    // Plex keeps Rotten Tomatoes' share, the other servers a number out of 100
    if (present(tomatoes)) list.push({ source: "tomatoes", value: tomatoes, ...search("tomatoes", title.title) });
    else if (critic?.server === "plex")
      list.push({ source: "tomatoes", value: critic.percent, server: "plex", ...search("tomatoes", title.title) });
    if (present(metascore)) list.push({ source: "metacritic", value: metascore, ...search("metacritic", title.title) });
    else if (critic && critic.server !== "plex") list.push({ source: "server", value: critic.percent, server: critic.server });
  }
  const fresh = own?.rating ? { value: own.rating, ...(own.votes ? { votes: own.votes } : {}) } : undefined;
  const tmdb = held?.tmdb ?? (title.provider === "tmdb" ? fresh : undefined);
  const link = (url: string | undefined) => (url ? { url } : {});
  if (tmdb) list.push({ source: "tmdb", ...tmdb, ...link(tmdbUrl(title)) });
  if (title.provider !== "tmdb" && fresh) list.push({ source: title.provider, ...fresh, ...link(ownUrl(title)) });
  // Without an ID neither could say anything about this title
  const critics = !on.critics ? "off" : !on.key ? "key" : undefined;
  const missing: MissingRatings | undefined = !imdbId
    ? undefined
    : !on.imdb
      ? critics
        ? "both"
        : "imdb"
      : critics === "off"
        ? "critics"
        : critics;
  return { list, ...(missing ? { missing } : {}) };
}

/** A film's critics' rating as a media server has it; nothing where the server takes its time or does not answer. */
async function serverCritic(watched: Pick<WatchedService, "read" | "films">, titleId: number, patience: number) {
  let timer: Parameters<typeof clearTimeout>[0];
  try {
    const state = await Promise.race([
      watched.read(false),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(resolve, patience);
      }),
    ]);
    return state && watched.films(state).get(titleId)?.critic;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** The ratings of one title, from what namarr holds. Nobody is asked but the media servers. */
export async function ratingsFor(
  { db, watched, patience = PATIENCE_MS }: { db: Db; watched: Pick<WatchedService, "read" | "films">; patience?: number },
  title: LibraryTitleRow,
  own?: Input["own"],
): Promise<TitleRatings> {
  const settings = getSettings(db);
  const on = {
    imdb: Boolean(settings.imdb?.enabled),
    critics: Boolean(settings.critics?.enabled),
    key: Boolean(settings.omdbApiKey),
  };
  const held = heldRatings(db, title);
  const asksServer =
    on.critics &&
    title.kind === "movie" &&
    settings.libraryRefresh.length > 0 &&
    (held.metacritic === null || held.rottenTomatoes === null);
  return titleRatings({
    title,
    on,
    own,
    held,
    critic: asksServer ? await serverCritic(watched, title.id, patience) : undefined,
  });
}
