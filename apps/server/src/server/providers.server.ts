import type { MetadataProvider } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import type { MediaType, SeriesProvider, Settings, SubtitleSettings } from "@namarr/db";
import {
  AnidbProvider,
  DemoMusicProvider,
  DemoProvider,
  demoOpenSubtitles,
  MusicBrainzProvider,
  MusicOnlyProvider,
  OpenSubtitles,
  type ProviderCache,
  ProviderError,
  RoutedProvider,
  TmdbProvider,
  TvdbProvider,
  TvmazeProvider,
} from "@namarr/providers";
import { APP_VERSION } from "~/lib/version";

export const MISSING = {
  tmdb: msg("settings_missing_tmdb"),
  tvdb: msg("settings_missing_tvdb"),
  anidb: msg("settings_missing_anidb"),
};

/** Stands in for a source without credentials; says what is missing as soon as it is used. */
class Unavailable implements MetadataProvider {
  constructor(
    readonly name: string,
    private readonly message: string,
  ) {}
  private fail(): never {
    throw new ProviderError(this.message);
  }
  searchMovie = async () => this.fail();
  searchSeries = async () => this.fail();
  episodes = async () => this.fail();
  details = async () => this.fail();
}

export type SubtitleSource = (access: Pick<SubtitleSettings, "apiKey" | "user" | "password">) => OpenSubtitles;

/** One client while the access stays the same: it keeps the login. */
export function subtitleSource(demo: boolean): SubtitleSource {
  let last: { key: string; client: OpenSubtitles } | undefined;
  return ({ apiKey, user, password }) => {
    const key = JSON.stringify([apiKey, user, password]);
    if (last?.key !== key) {
      const options = { apiKey, user, password, version: APP_VERSION, ...(demo ? { fetch: demoOpenSubtitles } : {}) };
      last = { key, client: new OpenSubtitles(options) };
    }
    return last.client;
  };
}

/** `series`: the job's series source; `media: "music"`: the music source alone, no TMDB or TheTVDB key needed. */
/** `movies`: the source for films instead of the one from the settings. */
export type ProviderChoice = { series?: SeriesProvider; movies?: SeriesProvider; media?: MediaType };
export type ProviderFactory = (settings: Settings, choice?: ProviderChoice) => MetadataProvider | undefined;

/**
 * Builds the provider for a job: series from the job's (or profile's, or settings') source,
 * movies from the movie source. One client per source and credentials, so rate limits and
 * logins hold across jobs. Undefined when neither side is usable.
 */
export function providerFactory(cache: ProviderCache, demo: boolean): ProviderFactory {
  const clients = new Map<string, MetadataProvider>();
  const client = (key: string, make: () => MetadataProvider) => {
    let c = clients.get(key);
    if (!c) {
      c = make();
      clients.set(key, c);
    }
    return c;
  };
  const demoProvider = new DemoProvider();
  // One MusicBrainz client for everything: its limiter is what keeps namarr at one request per second.
  const music = demo ? new DemoMusicProvider() : new MusicBrainzProvider({ cache, version: APP_VERSION });
  const musicProvider = new MusicOnlyProvider(music);

  const build = (name: SeriesProvider, s: Settings): MetadataProvider => {
    switch (name) {
      case "tmdb":
        if (!s.tmdbApiKey) return demo ? demoProvider : new Unavailable("tmdb", MISSING.tmdb);
        return client(`tmdb|${s.tmdbApiKey}|${s.language}`, () => new TmdbProvider({ apiKey: s.tmdbApiKey!, language: s.language, cache }));
      case "tvdb":
        if (!s.tvdbApiKey) return new Unavailable("tvdb", MISSING.tvdb);
        return client(
          `tvdb|${s.tvdbApiKey}|${s.tvdbPin ?? ""}|${s.language}`,
          () => new TvdbProvider({ apiKey: s.tvdbApiKey!, pin: s.tvdbPin, language: s.language, cache }),
        );
      case "tvmaze":
        return client("tvmaze", () => new TvmazeProvider({ cache }));
      case "anidb":
        if (!s.anidbClient) return new Unavailable("anidb", MISSING.anidb);
        return client(
          `anidb|${s.anidbClient}|${s.anidbClientVersion ?? "1"}|${s.language}`,
          () => new AnidbProvider({ client: s.anidbClient!, clientVersion: s.anidbClientVersion ?? "1", language: s.language, cache }),
        );
    }
  };

  return (s, choice) => {
    if (choice?.media === "music") return musicProvider;
    const series = build(choice?.series ?? s.seriesProvider ?? "tmdb", s);
    const movies = build(choice?.movies ?? s.movieProvider ?? "tmdb", s);
    if (series instanceof Unavailable && movies instanceof Unavailable) return undefined;
    return series === movies ? series : new RoutedProvider(movies, series);
  };
}
