/** The ratings of a film or series, as its page shows them. */
import type { SeriesProvider } from "@namarr/db";

export type RatingSource = "imdb" | "tomatoes" | "metacritic" | "server" | SeriesProvider;

export type TitleRating = {
  source: RatingSource;
  value: number;
  votes?: number;
  /** The title's page at the source, where its address is known; else its search there. */
  url?: string;
  /** `url` is a search for the title. */
  search?: boolean;
  /** Not from OMDb: what this media server has stored. */
  server?: "plex" | "jellyfin" | "emby";
};

/** What could be turned on for more ratings; `key`: critics are on, but there is no key for OMDb. */
export type MissingRatings = "imdb" | "critics" | "key" | "both";

export type TitleRatings = { list: TitleRating[]; missing?: MissingRatings };
