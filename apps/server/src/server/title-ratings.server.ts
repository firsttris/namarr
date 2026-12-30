/** What the page of a film or series says about its ratings, each under the name of whoever gave it. */
import { type Db, getImdbRating, getOmdbRating, getSettings, type LibraryTitleRow } from "@namarr/db";
import type { MissingRatings, TitleRating, TitleRatings } from "~/lib/ratings";
import type { WatchedService } from "./watched.server.ts";

/** How long the page of a film waits for the media servers; the answer is kept for the next time. */
const PATIENCE_MS = 500;

type Input = {
  title: Pick<LibraryTitleRow, "provider" | "kind" | "externalId" | "imdbId" | "title">;
  /** Which of the optional sources are turned on; `key`: there is one for OMDb. */
  on: { imdb: boolean; critics: boolean; key: boolean };
  /** The rating of the title's own source. */
  own?: { rating?: number; votes?: number };
  imdb?: { rating: number | null; votes: number | null };
  omdb?: { tomatoes: number | null; metascore: number | null };
  /** What a media server has stored; only where OMDb has nothing, as under "Clean up". */
  critic?: { percent: number; server: "plex" | "jellyfin" | "emby" };
};

function ownUrl({ provider, kind, externalId }: Input["title"]): string | undefined {
  if (!/^\d+$/.test(externalId)) return;
  if (provider === "tmdb") return `https://www.themoviedb.org/${kind === "movie" ? "movie" : "tv"}/${externalId}`;
  if (provider === "tvmaze") return `https://www.tvmaze.com/shows/${externalId}`;
  if (provider === "anidb") return `https://anidb.net/anime/${externalId}`;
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

export function titleRatings({ title, on, own, imdb, omdb, critic }: Input): TitleRatings {
  const list: TitleRating[] = [];
  const imdbId = title.imdbId && /^tt\d+$/.test(title.imdbId) ? title.imdbId : undefined;
  if (on.imdb && present(imdb?.rating))
    list.push({
      source: "imdb",
      value: imdb.rating,
      ...(present(imdb.votes) ? { votes: imdb.votes } : {}),
      ...(imdbId ? { url: `https://www.imdb.com/title/${imdbId}/` } : {}),
    });
  if (on.critics) {
    const tomatoes = omdb?.tomatoes;
    const metascore = omdb?.metascore;
    // Plex keeps Rotten Tomatoes' share, the other servers a number out of 100
    if (present(tomatoes)) list.push({ source: "tomatoes", value: tomatoes, ...search("tomatoes", title.title) });
    else if (critic?.server === "plex")
      list.push({ source: "tomatoes", value: critic.percent, server: "plex", ...search("tomatoes", title.title) });
    if (present(metascore)) list.push({ source: "metacritic", value: metascore, ...search("metacritic", title.title) });
    else if (critic && critic.server !== "plex") list.push({ source: "server", value: critic.percent, server: critic.server });
  }
  if (own?.rating) {
    const url = ownUrl(title);
    list.push({ source: title.provider, value: own.rating, ...(own.votes ? { votes: own.votes } : {}), ...(url ? { url } : {}) });
  }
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
  const omdb = title.imdbId && on.critics ? getOmdbRating(db, title.imdbId) : undefined;
  const asksServer =
    on.critics && title.kind === "movie" && settings.libraryRefresh.length > 0 && (omdb?.metascore == null || omdb.tomatoes == null);
  return titleRatings({
    title,
    on,
    own,
    imdb: title.imdbId && on.imdb ? getImdbRating(db, title.imdbId) : undefined,
    omdb,
    critic: asksServer ? await serverCritic(watched, title.id, patience) : undefined,
  });
}
